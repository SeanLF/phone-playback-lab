// How far a metro track segment is filled, 0..1, while the stop it leads to is measured and when its
// result arrives. Pure: times in ms, velocities per second.
//
// While measuring, the fill creeps: it leaves the last station gently, covers about 60% of the gap
// in the first two seconds, then slows toward 85%. It never gets there and never reaches the station
// on its own: nobody knows how long a jump takes, so only a result may complete the segment.
// When the result arrives, the fill settles into the station on a critically damped spring from
// wherever it is, at the speed it had (no overshoot: a track can't overfill).

// Asymptote of the creep, and its time constant (0.6 of the gap at 2 s).
const REACH = 0.85;
const TAU_MS = 816;

// The creep after `ms` of measuring: REACH · (1 − (1 + x)·e^−x), x = ms / TAU. Starts at rest
// (zero speed), so the fill eases out of the station rather than jumping.
export function creep(ms: number): number {
  const x = Math.max(0, ms) / TAU_MS;
  return REACH * (1 - (1 + x) * Math.exp(-x));
}

// Its speed, per second, at `ms`.
export function creepSpeed(ms: number): number {
  const x = Math.max(0, ms) / TAU_MS;
  return ((REACH * x * Math.exp(-x)) / TAU_MS) * 1000;
}

// Spring response, seconds: an arriving jump settles quickly; a test's first track (the main line to
// its station) covers a whole segment, so it takes a little longer.
export const ARRIVE_S = 0.3;
export const DEPART_S = 0.5;

// A critically damped spring from `from` at speed `speed` (per second) to 1, `ms` later.
export function settle(from: number, speed: number, ms: number, response: number): number {
  const w = (2 * Math.PI) / response;
  const t = Math.max(0, ms) / 1000;
  const a = from - 1;
  const b = speed + w * a;
  return Math.min(1, 1 + (a + b * t) * Math.exp(-w * t));
}

// Close enough to the station to stop animating.
export const settled = (p: number): boolean => p > 0.999;
