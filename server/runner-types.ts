// The round runner's public shapes (server/runner.ts): what a round asks for and what the runner needs.
import type { Stored } from '../ui/events.ts';
import type { LinkKind, Summary } from '../ui/results-data.ts';
import type { Recorded } from './bank.ts';
import type { Events } from './events.ts';
import type { Link } from './files.ts';
import type { Phones } from './phones.ts';

export interface Spec {
  name: string;
  label: string;
  pages: { page: string; label: string }[];
  // The simulated bad link (set for the round, then cleared), or the real link the phone is on.
  link: LinkKind;
  concurrency: number;
  staggerMs: number;
  to: string;
}

// A round as it ended, for its results: the commit its pages were built from and the phone's device class.
export interface Finished {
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
  // The commit checked out and the build stamp of www/ (null: none), read at each preflight.
  head: () => string;
  built: () => string | null;
  // Writes the round's results; returns its summary per arm, and where it was banked (or why not).
  save: (round: Finished) => Promise<{ summary: Summary[]; bank: string }>;
  pageTimeoutMs: number;
  wakeTimeoutMs: number;
}
