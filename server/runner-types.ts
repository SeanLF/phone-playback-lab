// The round runner's shapes (server/runner.ts): what a round asks for, what the runner needs, and the
// rounds it keeps.
import type { Stored } from '../ui/events.ts';
import type { LinkKind, Summary } from '../ui/results-data.ts';
import type { Recorded } from './bank.ts';
import type { Stamp } from './build-stamp.ts';
import type { Events } from './events.ts';
import type { Link } from './files.ts';
import type { PhoneLink } from './phone-link.ts';
import type { Phones } from './phones.ts';
import type { Slots } from './schedule.ts';

export interface Spec {
  name: string;
  label: string;
  pages: { page: string; label: string }[];
  // The simulated bad link (set for the round, then cleared), or the real link the phone is on.
  link: LinkKind;
  // The network the phone was measured on when the round started; absent for a desktop round.
  path?: Exclude<PhoneLink, 'unknown'>;
  concurrency: number;
  staggerMs: number;
  to: string;
  // One independent remote per slot. Phone rounds use slots of one remote instead.
  desktop?: string[];
}

// A round as it ended, for its results: the commit checked out when it started and the phone's device class.
interface Finished {
  spec: Spec;
  events: Stored[];
  aborted: boolean;
  commit: string;
  device: Recorded['device'];
}

export interface RunnerDeps {
  phones: Phones;
  link: Link;
  events: Pick<Events, 'record' | 'subscribe'>;
  // The commit checked out (for the results), the page sources' hash now and the build stamp of www/
  // (null: none), read at each preflight (server/build-stamp.ts).
  head: () => string;
  sources: () => string;
  built: () => Stamp | null;
  // Whether the page sources have uncommitted changes (git), asked at round.start only.
  uncommitted: () => boolean;
  // The network the phone reaches the Mac over now (server/phone-link.ts), asked at round.start only.
  phonePath: () => PhoneLink;
  // Writes the round's results; returns its summary per arm, and where it was banked (or why not).
  save: (round: Finished) => Promise<{ summary: Summary[]; bank: string }>;
  pageTimeoutMs: number;
  // How long round.start waits for a remote to report the app it was pushed.
  appWaitMs: number;
  wakeTimeoutMs: number;
}

type Queued = Spec['pages'][number] & { test: string };

export interface Run {
  id: string;
  spec: Spec;
  // Every test the round will run, in order; a retry is appended. Slots index into it.
  queue: Queued[];
  slots: Slots;
  running: Map<string, { slot: number; deadline: number; reportedDone?: boolean }>;
  events: Stored[];
  // Since when the phone hasn't been ready (connected, screen kept on); null while it is.
  pausedAt: number | null;
  aborted: boolean;
  poke: () => void;
  // How each test that left `running` ended: done, failed: why, or interrupted: why.
  outcomes: Map<string, string>;
  // Stops listening to events: from then on, nothing that happens is this round's.
  unsubscribe: () => void;
  // At its start: its pages' build (www/build.json's), the commit checked out, the phone's device class.
  build: string;
  commit: string;
  device: Finished['device'];
}

export interface Last {
  id: string;
  name: string;
  outcome: 'done' | 'failed' | 'aborted';
  why: string | null;
  summary: Summary[];
  // Where its results were banked (results/<id>), or why they weren't.
  bank: string | null;
}
