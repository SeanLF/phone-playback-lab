import fc from 'fast-check';
import { expect, test } from 'vitest';
import { labelsVariants, sharedLine, variantNames } from './variant-names.ts';

const A = 'Safari, exact ranges, small index read';
const B = 'Safari, exact ranges, small index read, index early';

// Labels of parts from a pool, in any order and with repeats (arms build them ordered and once, but names must
// stay sound for any list).
const POOL = [
  'Safari',
  '2 s segments',
  'exact ranges',
  'small index read',
  'index early',
  'prefetch after header',
  'no iframe',
];
const label = fc.array(fc.constantFrom(...POOL), { minLength: 1, maxLength: 5 }).map((parts) => parts.join(', '));
const rounds = fc.array(label, { minLength: 2, maxLength: 6 });
const partsOf = (l: string) => [...new Set(l.split(', '))];
// A name capitalises its first letter, so compare parts without case.
const lower = (parts: string[]) => parts.map((p) => p.toLowerCase()).sort();

test('the example: two variants share a line, the other is named by what it lacks', () => {
  const { shared, names } = variantNames([A, B]);
  expect(shared).toEqual(['Safari', 'exact ranges', 'small index read']);
  expect(names.get(B)).toBe('Index early');
  expect(names.get(A)).toBe('Without index early');
});

test('with several others, "Without" lists all their distinct parts joined by "or"', () => {
  const C = 'Safari, exact ranges, small index read, prefetch after header';
  expect(variantNames([A, B, C]).names.get(A)).toBe('Without index early or prefetch after header');
});

test('identical labels are one variant', () => {
  expect(variantNames([A, A])).toEqual({ shared: [], names: new Map([[A, A]]) });
});

test('the shared line is omitted when nothing is shared', () => {
  expect(sharedLine([])).toBe('');
  expect(sharedLine(['Safari', 'exact ranges'])).toBe('All tests: Safari, exact ranges');
});

test("every part of every label is in the shared line or in that variant's name, once", () => {
  fc.assert(
    fc.property(rounds, (labels) => {
      const unique = [...new Set(labels)];
      fc.pre(unique.length > 1);
      const { shared, names } = variantNames(labels);
      for (const l of unique) {
        const name = names.get(l) ?? '';
        const parts = partsOf(l);
        if (name === l) continue;
        if (name.startsWith('Without ')) {
          expect(parts.every((p) => shared.includes(p))).toBe(true);
          continue;
        }
        const own = name.split(', ');
        expect(lower(own).some((p) => lower(shared).includes(p))).toBe(false);
        expect(lower([...shared, ...own])).toEqual(lower(parts));
      }
    }),
  );
});

test("shared is exactly the parts every label has, in the first label's order", () => {
  fc.assert(
    fc.property(rounds, (labels) => {
      const unique = [...new Set(labels)];
      fc.pre(unique.length > 1);
      const common = partsOf(unique[0] ?? '').filter((p) => unique.every((l) => partsOf(l).includes(p)));
      expect(variantNames(labels).shared).toEqual(common);
    }),
  );
});

test('distinct labels get distinct names', () => {
  fc.assert(
    fc.property(rounds, (labels) => {
      const { names } = variantNames(labels);
      expect(new Set(names.values()).size).toBe(new Set(labels).size);
    }),
  );
});

test('no name is empty or a bare "Without"', () => {
  fc.assert(
    fc.property(rounds, (labels) => {
      for (const name of variantNames(labels).names.values()) expect(name.replace(/^Without\s*$/, '')).not.toBe('');
    }),
  );
});

test('one label: no shared line, and its full label is its name', () => {
  fc.assert(
    fc.property(label, fc.nat({ max: 3 }), (l, copies) => {
      const { shared, names } = variantNames(Array(copies + 1).fill(l));
      expect(shared).toEqual([]);
      expect(names).toEqual(new Map([[l, l]]));
    }),
  );
});

test('charts label variants only when there are two or more', () => {
  fc.assert(
    fc.property(fc.nat({ max: 50 }), (n) => {
      expect(labelsVariants(n)).toBe(n > 1);
    }),
  );
});
