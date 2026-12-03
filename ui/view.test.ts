import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { View } from './view.ts';

const ok = (x: unknown) => v.safeParse(View, x).success;

describe('View', () => {
  const parts = [
    { part: 'pill', state: 'testing', text: 'Test 2 of 3' },
    { part: 'mascot', pose: 'cheer', size: 'large' },
    { part: 'text', text: 'Ready' },
    { part: 'text', text: 'Oops', tone: 'bad' },
    { part: 'table', caption: 'c', columns: ['a', 'b'], rows: [['x', 1]] },
    { part: 'stack', children: [] },
  ];
  it('accepts each part and a stack nested two levels', () => {
    for (const p of parts) expect(ok(p)).toBe(true);
    const leaves = parts.slice(0, 5);
    expect(ok({ part: 'stack', children: [parts[0], { part: 'stack', children: leaves }] })).toBe(true);
    expect(ok({ part: 'stack', children: [{ part: 'stack', children: [{ part: 'text', text: 'x' }] }] })).toBe(true);
  });
  it('refuses a stack nested three levels deep', () => {
    const text = { part: 'text', text: 'x' };
    expect(ok({ part: 'stack', children: [{ part: 'stack', children: [{ part: 'stack', children: [text] }] }] })).toBe(
      false,
    );
    expect(ok({ part: 'stack', children: [{ part: 'stack', children: [parts[0]] }] })).toBe(true);
    expect(ok({ part: 'stack', children: [{ part: 'stack', children: [{ part: 'stack', children: [] }] }] })).toBe(
      false,
    );
  });
  it('refuses unknown parts, states, poses and tones, also inside a stack', () => {
    for (const bad of [
      { part: 'button', text: 'x' },
      { part: 'pill', state: 'busy', text: 'x' },
      { part: 'mascot', pose: 'dance', size: 'large' },
      { part: 'mascot', pose: 'idle', size: 'huge' },
      { part: 'text', text: 'x', tone: 'loud' },
      { part: 'stack', children: [{ part: 'html', html: '<b>' }] },
    ])
      expect(ok(bad)).toBe(false);
  });
  it('refuses over-long strings, too many children, too many rows and non-finite numbers', () => {
    expect(ok({ part: 'text', text: 'x'.repeat(300) })).toBe(true);
    expect(ok({ part: 'text', text: 'x'.repeat(301) })).toBe(false);
    const text = { part: 'text', text: 'x' };
    expect(ok({ part: 'stack', children: Array(50).fill(text) })).toBe(true);
    expect(ok({ part: 'stack', children: Array(51).fill(text) })).toBe(false);
    const table = (rows: unknown[]) => ({ part: 'table', caption: 'c', columns: ['a'], rows });
    expect(ok(table(Array(200).fill(['x'])))).toBe(true);
    expect(ok(table(Array(201).fill(['x'])))).toBe(false);
    expect(ok(table([[Number.POSITIVE_INFINITY]]))).toBe(false);
  });
});
