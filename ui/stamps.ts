// The page's User Timing marks and measures (ui/measure.ts); ?off=marks swaps in noTiming, which only subtracts.
export interface Stamps {
  mark(name: string, startTime: number, to?: number): void;
  length(name: string, start: number, end: number): number;
}

export const userTiming: Stamps = {
  mark: (name, startTime, to) => performance.mark(name, { startTime, ...(to === undefined ? {} : { detail: { to } }) }),
  length: (name, start, end) => performance.measure(name, { start, end }).duration,
};

export const noTiming: Stamps = { mark() {}, length: (_name, start, end) => end - start };
