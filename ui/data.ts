// The results file the Mac writes (server/results.ts) and the comparison page reads.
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
  source: string;
  rows: Row[];
}
