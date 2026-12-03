import { expect, test } from 'vitest';
import { sharedLine, variantNames } from './variant-names.ts';

const A = 'Safari, exact ranges, small index read';
const B = 'Safari, exact ranges, small index read, index early';

test('two variants: shared once, the other is named by what it lacks', () => {
  const { shared, names } = variantNames([A, B]);
  expect(shared).toEqual(['Safari', 'exact ranges', 'small index read']);
  expect(names.get(B)).toBe('Index early');
  expect(names.get(A)).toBe('Without index early');
});

test('three variants: each by its own parts; the bare one lacks all of theirs', () => {
  const C = 'Safari, exact ranges, small index read, prefetch after header';
  const { shared, names } = variantNames([A, B, C]);
  expect(shared).toEqual(['Safari', 'exact ranges', 'small index read']);
  expect([...names.values()]).toEqual([
    'Without index early or prefetch after header',
    'Index early',
    'Prefetch after header',
  ]);
});

test('a variant with several distinct parts joins them', () => {
  const { names } = variantNames(['Safari, a', 'Safari, b, c']);
  expect(names.get('Safari, b, c')).toBe('B, c');
});

test('identical labels are one variant', () => {
  const { shared, names } = variantNames([A, A]);
  expect(shared).toEqual([]);
  expect(names).toEqual(new Map([[A, A]]));
});

test('a single variant keeps its full label and shares nothing', () => {
  const { shared, names } = variantNames([A]);
  expect(shared).toEqual([]);
  expect(names.get(A)).toBe(A);
});

test('a distinct part in the middle of the list', () => {
  const { shared, names } = variantNames(['Safari, exact ranges, index early', 'Safari, index early']);
  expect(shared).toEqual(['Safari', 'index early']);
  expect(names.get('Safari, exact ranges, index early')).toBe('Exact ranges');
  expect(names.get('Safari, index early')).toBe('Without exact ranges');
});

test('the shared line is omitted when nothing is shared', () => {
  expect(sharedLine([])).toBe('');
  expect(sharedLine(['Safari', 'exact ranges'])).toBe('All tests: Safari, exact ranges');
});
