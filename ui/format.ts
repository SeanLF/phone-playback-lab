// Human formats shared by lab pages.

// Every duration in whole milliseconds, grouped (6,200 ms), so a column never mixes units.
const ms0 = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
export const fmtMs = (ms: number | null): string =>
  ms === null ? '–' : ms < 0 ? 'No frame seen' : `${ms0.format(Math.round(ms))} ms`;
export const fmtClock = (sec: number): string => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    r = s % 60;
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`}:${String(r).padStart(2, '0')}`;
};
