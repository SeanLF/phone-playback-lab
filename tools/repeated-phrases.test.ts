import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { repeatedPhrases } from './repeated-phrases.ts';

// Words of four or more letters: never a unit, never only figures.
const phrase = fc.stringMatching(/^[a-z]{4,10}( [a-z]{4,10}){0,2}$/);
const separator = fc.constantFrom('\n', ' · ', '  \n ');

describe('repeatedPhrases', () => {
  it('reports a phrase inserted twice, across blocks or inside one', () => {
    fc.assert(
      fc.property(phrase, separator, fc.boolean(), (p, sep, sameBlock) => {
        const texts = sameBlock ? [`${p}${sep}${p}`] : [p, `Other${sep}${p.toUpperCase()}`];
        expect(repeatedPhrases(texts)).toContain(p);
      }),
    );
  });

  it('reports nothing for distinct phrases', () => {
    fc.assert(
      fc.property(fc.uniqueArray(phrase, { maxLength: 8 }), separator, (phrases, sep) => {
        expect(repeatedPhrases(phrases)).toEqual([]);
        expect(repeatedPhrases([phrases.join(sep)])).toEqual([]);
      }),
    );
  });

  it('never reports numbers, durations or single characters', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 99_999 }), fc.constantFrom('', ' ms', ' s', '%', ' of 6'), (n, unit) => {
        const text = `${n.toLocaleString('en-US')}${unit}`;
        expect(repeatedPhrases([text, text, `${n}:57`, `${n}:57`, '•', '•', 'a', 'a'])).toEqual([]);
      }),
    );
    expect(repeatedPhrases(['1,303 ms', '1,303 ms', '6 of 6', '6 of 6', '12:57', '12:57'])).toEqual([]);
  });

  it('folds case and whitespace', () => {
    expect(repeatedPhrases(['Ready', '  ready  '])).toEqual(['ready']);
    expect(repeatedPhrases(['Test 2 of 3 · Jump 1 of 1', 'jump  1 of 1'])).toEqual(['jump 1 of 1']);
  });
});
