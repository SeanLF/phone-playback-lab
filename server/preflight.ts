// Whether a round may start: every check that fails, each with what to do about it. A round started
// with the phone asleep, pages built from other sources than the tree's or from uncommitted ones, the bad
// link still on or another round running wastes the round or poisons its numbers. Pure: the caller gathers the facts.

import type { LinkKind } from '../ui/results-data.ts';
import type { Stamp } from './build-stamp.ts';
import type { Link } from './files.ts';
import type { PhoneLink } from './phone-link.ts';
import type { PhoneState, Phones } from './phones.ts';
import type { RunnerDeps, Spec } from './runner-types.ts';

type Check = 'phone' | 'awake' | 'build' | 'source' | 'page' | 'app' | 'link' | 'path' | 'round';

export interface Refusal {
  check: Check;
  why: string;
}

interface Facts {
  // The phone the round would run on, by id, and its state (undefined: never connected).
  to: string;
  desktop?: boolean;
  phone: PhoneState | undefined;
  // The page sources' hash now (server/build-stamp.ts), and the build stamp of the pages in www/ (null:
  // none). Only the page sources count: a commit that leaves them alone needs no rebuild.
  sources: string;
  built: Stamp | null;
  // Whether the page sources have uncommitted changes; null: not asked (git is slow, so only at round.start).
  uncommitted: boolean | null;
  link: Link;
  // The link the round declares, and the network the phone was measured on (server/phone-link.ts); null: not
  // asked (only at round.start, and not for desktop rounds).
  declared: LinkKind;
  path: PhoneLink | null;
  // The round running now, by name.
  running: string | null;
}

const short = (hash: string) => hash.slice(0, 9);

const SCREEN = {
  hidden: "The phone's screen is off, or the remote is not in front.",
  unguarded: "The phone's screen may lock (no wake lock): tap Start on the phone.",
  unknown: "The phone hasn't said whether its screen stays on: reload its remote (phone.reload).",
} as const;

// Each check: why it refuses, or null when it passes. The phone's checks only apply once it is connected.
const CHECKS: Record<Check, (f: Facts, p: PhoneState | undefined) => string | null> = {
  phone: (f, p) => {
    if (f.desktop) return p && p.ua !== 'iPhone' ? null : 'No desktop remote is connected.';
    if (p) return null;
    const quiet = f.phone?.quietMs;
    if (quiet == null) return `No phone "${f.to}" is connected: open the remote on it.`;
    // A stream open but no answer: a remote from before the Mac's pings (#37) never answers them; otherwise
    // its network is gone (asleep, out of range, VPN tunnel suspended).
    const silent = `The phone hasn't answered for ${Math.round(quiet / 1000)} s`;
    if (f.built && f.phone?.shell !== f.built.shell)
      return `${silent}, and its remote is out of date: reload it (phone.reload).`;
    return `${silent}: unlock it and check its network.`;
  },
  awake: (f, p) =>
    !p || p.screen === 'awake'
      ? null
      : f.desktop
        ? 'The desktop remote has not reported that it is visible.'
        : SCREEN[p.screen ?? 'unknown'],
  build: (f) => {
    if (f.built === null) return 'The pages in www/ have no build stamp: run `mise run build`.';
    if (f.built.build === f.sources) return null;
    return `The pages in www/ are built from other page sources (${short(f.built.build)}) than the tree has now (${short(f.sources)}): run \`mise run build\`.`;
  },
  source: (f) => (f.uncommitted ? 'Page sources have uncommitted changes: commit them first.' : null),
  // Only the remote loader's own files: a test page loads fresh for each test and reports its build itself,
  // and the remote's app is swapped in place (the app check). A loader from before needs a reload, and a tap.
  page: (f, p) =>
    !p || f.built === null || p.shell === f.built.shell
      ? null
      : `The ${f.desktop ? 'desktop' : "phone's"} remote (${p.shell ? short(p.shell) : 'unknown'}) is not the one in www/ (${short(f.built.shell)}): reload it (phone.reload).`,
  // The remote's app: the server announces it and the runner waits for the phone to report it (server/runner.ts);
  // what is left is a remote that didn't take it. Not while the loader itself is out of date: that reload fixes both.
  app: (f, p) =>
    !p || f.built === null || p.shell !== f.built.shell || p.app === f.built.app
      ? null
      : `The ${f.desktop ? 'desktop' : "phone's"} remote didn't update: it runs app ${p.app ? short(p.app) : 'unknown'}, www/ has ${short(f.built.app)} (phone.reload).`,
  link: (f) => {
    const on = (Object.entries(f.link) as [keyof Link, number][]).filter(([, n]) => n !== 0);
    return on.length
      ? `The bad link is on (${on.map(([k, n]) => `${k} ${n}`).join(', ')}): clear it (link.clear).`
      : null;
  },
  path: (f) => {
    if (f.path === null) return null;
    if (f.path === 'unknown')
      return "Can't tell which network the phone is on: Tailscale shows it offline, not at all, or with no IPv4 address (several iOS devices: set LAB_PHONE_HOST).";
    if (f.path === 'relay' && f.declared !== 'cellular')
      return "The phone is only reachable through a relay, so the Mac can't tell its network: check its Wi-Fi.";
    if (f.path !== 'wifi' && f.declared !== 'cellular')
      return "The phone isn't on the Mac's Wi-Fi: it reaches the Mac over another network.";
    if (f.path === 'wifi' && f.declared === 'cellular')
      return "The phone is on the Mac's Wi-Fi; turn Wi-Fi off for a cellular round.";
    return null;
  },
  round: (f) => (f.running === null ? null : `Round ${f.running} is running.`),
};

function preflight(f: Facts): Refusal[] {
  const p = f.phone?.connected ? f.phone : undefined;
  return (Object.keys(CHECKS) as Check[]).flatMap((check) => {
    const why = CHECKS[check](f, p);
    return why === null ? [] : [{ check, why }];
  });
}

// The phone's measured network next to the link the round declares; none for a desktop round.
export const measurePath = async (d: RunnerDeps, spec: { link: LinkKind; desktop?: string[] }) =>
  spec.desktop ? undefined : { declared: spec.link, path: await d.phonePath() };

// The spec as the round records it: with the measured network (a refused 'unknown' never gets here).
export const withPath = (spec: Spec, m: Awaited<ReturnType<typeof measurePath>>): Spec =>
  m && m.path !== 'unknown' ? { ...spec, path: m.path === 'wifi' ? 'wifi' : 'other' } : spec;

export function roundPreflight(
  d: RunnerDeps,
  targets: string[],
  running: string | null,
  starting = false,
  desktop = false,
  // The round's declared link and the phone's measured network (round.start only; the caller skips desktop rounds).
  measured?: { declared: LinkKind; path: PhoneLink },
): Refusal[] {
  const facts = {
    sources: d.sources(),
    built: d.built(),
    uncommitted: starting ? d.uncommitted() : null,
    link: d.link,
    declared: measured?.declared ?? 'sim',
    path: measured?.path ?? null,
    running,
  };
  return targets.flatMap((to, i) =>
    preflight({ ...facts, to, desktop, phone: d.phones.get(to) }).flatMap((r) => {
      const remoteCheck = ['phone', 'awake', 'page', 'app'].includes(r.check);
      if (remoteCheck && desktop) return [{ ...r, why: `Desktop remote ${i + 1} (${to}): ${r.why}` }];
      return i === 0 ? [r] : [];
    }),
  );
}

export function lostWhy(p: PhoneState | undefined): string | null {
  if (p?.connected && p.screen === 'hidden') return "The phone's screen went off.";
  if (p?.connected) return null;
  if (p?.quietMs != null) return `Lost the phone: no reply for ${Math.round(p.quietMs / 1000)} s.`;
  return "The phone's remote lost its connection.";
}

export function desktopReady(phones: Phones, ids: string[]): true {
  const i = ids.findIndex((id) => {
    const remote = phones.get(id);
    return !remote?.connected || remote.screen !== 'awake';
  });
  if (i !== -1) throw new Error(`Desktop remote ${i + 1} disconnected or became hidden.`);
  return true;
}

// Pushes the app in www/ to each connected remote whose loader is current but whose app is not, then waits
// until they report it, at most appWaitMs.
export async function updateApps(d: RunnerDeps, remotes: string[]): Promise<void> {
  const built = d.built();
  if (!built) return;
  const stale = remotes.filter((id) => {
    const p = d.phones.get(id);
    return p?.connected && p.shell === built.shell && p.app !== built.app;
  });
  await Promise.all(stale.map((id) => d.phones.announce(id, built.app)));
  const end = Date.now() + d.appWaitMs;
  while (stale.some((id) => d.phones.get(id)?.app !== built.app) && Date.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 50));
}
