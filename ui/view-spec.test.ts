// Our rules for what the phone may draw, not json-render's: the size cap comes before parsing, and only parts of
// the catalog with props that fit it are accepted. Anything else is refused with a reason for the debug line.
import { describe, expect, it } from 'vitest';
import { MAX_VIEW_BYTES, parseSpec } from './view-spec.ts';

const one = (type: string, props: unknown) =>
  JSON.stringify({ root: 'a', elements: { a: { type, props, children: [] } } });
const mascot = (props: unknown) => one('Mascot', props);

describe('parseSpec', () => {
  it('accepts a Mascot and a Badge', () => {
    expect(parseSpec(mascot({ pose: 'cheer', size: 'small' })).ok).toBe(true);
    expect(parseSpec(one('Badge', { text: 'Ready', status: 'ready' })).ok).toBe(true);
  });

  it('refuses unknown parts, poses and sizes', () => {
    for (const bad of [
      one('Button', { label: 'x' }),
      mascot({ pose: 'dance', size: 'large' }),
      mascot({ pose: 'idle', size: 'huge' }),
    ])
      expect(parseSpec(bad).ok).toBe(false);
  });

  it('refuses a part whose props do not fit, a missing root and a child that names nothing', () => {
    expect(parseSpec(one('Badge', {})).ok).toBe(false);
    expect(parseSpec(one('Badge', { text: 'x', status: 'loud' })).ok).toBe(false);
    const badge = { type: 'Badge', props: { text: 'x', status: 'done' }, children: [] };
    expect(parseSpec(JSON.stringify({ root: 'b', elements: { a: badge } })).ok).toBe(false);
    const stack = { direction: null, gap: null, align: null };
    const dangling = { a: { type: 'Stack', props: stack, children: ['b'] } };
    expect(parseSpec(JSON.stringify({ root: 'a', elements: dangling })).ok).toBe(false);
  });

  it('accepts numbers and text in a table, and refuses other cells', () => {
    const table = (rows: unknown) => one('Table', { caption: 'c', columns: ['a', 'b'], rows });
    expect(parseSpec(table([['x', 1]])).ok).toBe(true);
    expect(parseSpec(table([['x', null]])).ok).toBe(false);
  });

  it('refuses what is not JSON or not a spec, saying which', () => {
    expect(parseSpec('{"root":')).toEqual({ ok: false, why: 'not JSON' });
    expect(parseSpec('[]').ok).toBe(false);
    expect(parseSpec('{"root":"a"}').ok).toBe(false);
  });

  it('refuses more than 64 KB before parsing it, counting bytes, not characters', () => {
    const text = 'x'.repeat(MAX_VIEW_BYTES);
    expect(parseSpec(one('Text', { text, tone: null }))).toEqual({ ok: false, why: 'over 64 KB' });
    // Two-byte characters: under the cap in characters, over it in bytes.
    const wide = 'é'.repeat(MAX_VIEW_BYTES / 2);
    expect(parseSpec(one('Text', { text: wide, tone: null }))).toEqual({ ok: false, why: 'over 64 KB' });
  });
});
