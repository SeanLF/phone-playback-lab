import { describe, expect, it } from 'vitest';
import { ARRIVE_S, creep, creepSpeed, DEPART_S, settle, settled } from './fill.ts';

describe('creep', () => {
  it('starts at the station, at rest', () => {
    expect(creep(0)).toBe(0);
    expect(creepSpeed(0)).toBe(0);
    expect(creep(-500)).toBe(0);
  });
  it('covers about 60% of the gap in the first two seconds', () => {
    expect(creep(2000)).toBeGreaterThan(0.57);
    expect(creep(2000)).toBeLessThan(0.63);
  });
  it('only slows from there, toward 85%', () => {
    let last = 0;
    for (let ms = 0; ms <= 60_000; ms += 250) {
      const p = creep(ms);
      expect(p).toBeGreaterThanOrEqual(last);
      last = p;
    }
    expect(creepSpeed(4000)).toBeLessThan(creepSpeed(1000));
    expect(creep(6000)).toBeGreaterThan(0.8);
  });
  it('never reaches the next station on its own, however long the jump takes', () => {
    for (const ms of [10_000, 60_000, 600_000, 1e9, Number.MAX_VALUE]) expect(creep(ms)).toBeLessThanOrEqual(0.85);
  });
});

describe('settle', () => {
  it('starts where the creep left off', () => {
    expect(settle(0.6, creepSpeed(2000), 0, ARRIVE_S)).toBeCloseTo(0.6, 10);
  });
  it('arrives without overshooting, within a few tenths of a second', () => {
    let last = 0.6;
    for (let ms = 0; ms <= 1000; ms += 8) {
      const p = settle(0.6, creepSpeed(2000), ms, ARRIVE_S);
      expect(p).toBeGreaterThanOrEqual(last - 1e-12);
      expect(p).toBeLessThanOrEqual(1);
      last = p;
    }
    expect(settled(settle(0.6, creepSpeed(2000), 400, ARRIVE_S))).toBe(true);
  });
  it('carries a fast start without overfilling the track', () => {
    for (let ms = 0; ms <= 1000; ms += 8) expect(settle(0.2, 50, ms, ARRIVE_S)).toBeLessThanOrEqual(1);
  });
  it('travels a whole segment from rest a little slower', () => {
    expect(settle(0, 0, 150, DEPART_S)).toBeLessThan(settle(0, 0, 150, ARRIVE_S));
    expect(settled(settle(0, 0, 800, DEPART_S))).toBe(true);
  });
});
