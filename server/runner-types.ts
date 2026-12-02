// The round runner's public shapes (server/runner.ts): what a round asks for and what the runner needs.
import type { Stored } from '../ui/events.ts';
import type { Events } from './events.ts';
import type { Link } from './files.ts';
import type { Phones } from './phones.ts';
import type { Summary } from './results.ts';

export interface Spec {
  name: string;
  label: string;
  pages: { page: string; label: string }[];
  sim: boolean;
  concurrency: number;
  staggerMs: number;
  to: string;
}

export interface RunnerDeps {
  phones: Phones;
  link: Link;
  events: Pick<Events, 'record' | 'subscribe'>;
  // The commit checked out and the build stamp of www/ (null: none), read at each preflight.
  head: () => string;
  built: () => string | null;
  // Writes the round's results; returns its summary per arm.
  save: (name: string, label: string, events: Stored[]) => Summary[];
  pageTimeoutMs: number;
  wakeTimeoutMs: number;
}
