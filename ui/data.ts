// The results file the Mac writes (server/results.ts) and the comparison page reads.
import type { Device } from './events.ts';

export interface Row {
  time: string;
  arm: string;
  kind: 'start' | 'seek';
  to: number | null;
  ms: number | null;
  failed: boolean;
  why?: string | null;
}
export interface Dataset {
  label: string;
  device?: Device;
  source: string;
  rows: Row[];
}
