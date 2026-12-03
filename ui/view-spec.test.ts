// Our rules for what the phone may draw, not json-render's: the size cap comes before parsing, and only parts of
// the catalog with props that fit it are accepted. Anything else is refused with a reason for the debug line.
import fc from 'fast-check';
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
    const table = (rows: unknown) => one('Table', { caption: 'c', columns: ['a', 'b'], rows, numeric: null });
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

// Element graphs: a tree of Stacks from n0, each node's parent chosen among the nodes before it.
const STACK = { direction: null, gap: null, align: null };
const trees = fc
  .array(fc.nat(), { minLength: 1, maxLength: 40 })
  .map((picks) => picks.map((p, i) => (i === 0 ? -1 : p % i)));
const graph = (parents: number[], extra: [from: number, to: number][] = [], orphans = 0) => {
  const elements: Record<string, unknown> = {};
  const children = parents.map(() => [] as string[]);
  parents.forEach((p, i) => {
    if (p >= 0) children[p]?.push(`n${i}`);
  });
  for (const [from, to] of extra) children[from]?.push(`n${to}`);
  parents.forEach((_, i) => {
    elements[`n${i}`] = { type: 'Stack', props: STACK, children: children[i] };
  });
  for (let i = 0; i < orphans; i++) elements[`o${i}`] = { type: 'Stack', props: STACK, children: [] };
  return JSON.stringify({ root: 'n0', elements });
};

describe('parseSpec on element graphs', () => {
  it('accepts a tree from the root', () => {
    fc.assert(
      fc.property(trees, (parents) => {
        expect(parseSpec(graph(parents)).ok).toBe(true);
      }),
    );
  });

  it('refuses a tree given one more edge: a cycle, a child with two parents or a child listed twice', () => {
    fc.assert(
      fc.property(trees, fc.nat(), fc.nat(), (parents, a, b) => {
        const edge: [number, number] = [a % parents.length, b % parents.length];
        expect(parseSpec(graph(parents, [edge]))).toEqual({ ok: false, why: 'not a tree' });
      }),
    );
  });

  it('refuses a tree with an element nothing reaches', () => {
    fc.assert(
      fc.property(trees, fc.integer({ min: 1, max: 3 }), (parents, orphans) => {
        expect(parseSpec(graph(parents, [], orphans)).ok).toBe(false);
      }),
    );
  });

  it('refuses the fan-out that blows up a renderer, well under the size cap', () => {
    const level = (n: number) => ({
      type: 'Stack',
      props: STACK,
      children: ['b'.repeat(n + 1), 'b'.repeat(n + 1), 'b'.repeat(n + 1)],
    });
    const elements: Record<string, unknown> = {};
    for (let n = 0; n < 12; n++) elements['b'.repeat(n)] = level(n);
    const spec = JSON.stringify({ root: '', elements: { '': level(-1), ...elements } });
    expect(spec.length).toBeLessThan(MAX_VIEW_BYTES);
    expect(parseSpec(spec).ok).toBe(false);
  });
});

describe('Link', () => {
  const link = (href: string) => one('Link', { text: 'x', href });

  it('refuses another host, a scheme and a path the browser would read as another host', () => {
    for (const href of [
      '//evil.example',
      '/\\evil.example',
      'https://evil.example',
      '/\t/evil.example',
      '/\n/evil.example',
    ])
      expect(parseSpec(link(href)).ok, JSON.stringify(href)).toBe(false);
  });

  it('accepts only hrefs that stay on the lab', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (href) => {
        if (parseSpec(link(href)).ok) expect(new URL(href, 'http://lab.test').origin).toBe('http://lab.test');
      }),
      { numRuns: 2000 },
    );
    fc.assert(
      fc.property(fc.constantFrom('/', '/\t', '/\n', '/\r', '/\\'), fc.string(), (start, rest) => {
        const href = start + rest;
        if (parseSpec(link(href)).ok) expect(new URL(href, 'http://lab.test').origin).toBe('http://lab.test');
      }),
      { numRuns: 2000 },
    );
  });
});
