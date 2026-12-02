// Whether a round may start: every check that fails, each with what to do about it. A round started
// with the phone asleep, pages from an old commit, the bad link still on or another round running
// wastes the round or poisons its numbers. Pure: the caller gathers the facts.
import type { Link } from './files.ts';
import type { PhoneState } from './phones.ts';

type Check = 'phone' | 'awake' | 'build' | 'page' | 'link' | 'round';

export interface Refusal {
  check: Check;
  why: string;
}

export interface Facts {
  // The phone the round would run on, by id, and its state (undefined: never connected).
  to: string;
  phone: PhoneState | undefined;
  // The commit checked out, and the build stamp of the pages in www/ (null: none).
  head: string;
  built: string | null;
  link: Link;
  // The round running now, by name.
  running: string | null;
}

const short = (build: string) => build.replace(/^([0-9a-f]{9})[0-9a-f]*/, '$1');

const SCREEN = {
  hidden: "The phone's screen is off, or the remote is not in front.",
  unguarded: "The phone's screen may lock (no wake lock): tap Start on the phone.",
  unknown: "The phone hasn't said whether its screen stays on: reload its remote (phone.reload).",
} as const;

// Each check: why it refuses, or null when it passes. The phone's checks only apply once it is connected.
const CHECKS: Record<Check, (f: Facts, p: PhoneState | undefined) => string | null> = {
  phone: (f, p) => (p ? null : `No phone "${f.to}" is connected: open the remote on it.`),
  awake: (_, p) => (!p || p.screen === 'awake' ? null : SCREEN[p.screen ?? 'unknown']),
  build: (f) => {
    if (f.built === null) return 'The pages in www/ have no build stamp: run `mise run build`.';
    if (f.built === f.head) return null;
    const commit = f.built.endsWith('+dirty') ? 'commit the page sources, then ' : '';
    return `The pages in www/ are built from ${short(f.built)}, HEAD is ${short(f.head)}: ${commit}run \`mise run build\`.`;
  },
  page: (f, p) =>
    !p || f.built === null || p.build === f.built
      ? null
      : `The phone's remote is from ${p.build ? short(p.build) : 'an unknown build'}, www/ is ${short(f.built)}: reload it (phone.reload).`,
  link: (f) => {
    const on = (Object.entries(f.link) as [keyof Link, number][]).filter(([, n]) => n !== 0);
    return on.length
      ? `The bad link is on (${on.map(([k, n]) => `${k} ${n}`).join(', ')}): clear it (link.clear).`
      : null;
  },
  round: (f) => (f.running === null ? null : `Round ${f.running} is running.`),
};

export function preflight(f: Facts): Refusal[] {
  const p = f.phone?.connected ? f.phone : undefined;
  return (Object.keys(CHECKS) as Check[]).flatMap((check) => {
    const why = CHECKS[check](f, p);
    return why === null ? [] : [{ check, why }];
  });
}
