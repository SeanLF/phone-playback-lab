import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { armLabel, pageArm, pageLabel, swsArm } from './arms.ts';

const flags = fc.record({
  seg: fc.constantFrom('1', '2', '4'),
  exact: fc.boolean(),
  tail: fc.boolean(),
  stream: fc.boolean(),
  index: fc.boolean(),
  pre0: fc.boolean(),
  ahead: fc.constantFrom(0, 2, 3),
  frameless: fc.boolean(),
  chain: fc.boolean(),
});
type Flags = typeof flags extends fc.Arbitrary<infer T> ? T : never;
const params = (f: Flags) => {
  const q = new URLSearchParams({ seg: f.seg });
  if (f.exact) q.set('exact', '1');
  if (f.tail) q.set('tail', 'exact');
  if (f.stream) q.set('stream', '1');
  if (f.index) q.set('index', 'early');
  if (f.pre0) q.set('pre0', '1');
  if (f.ahead) q.set('ahead', String(f.ahead));
  if (f.chain) q.set('chain', '1');
  return q;
};
const has = (label: string, part: string) => label.split(', ').includes(part);

describe('arm identity', () => {
  it('names the frame-callback chain: ids and labels differ with and without chain=1', () => {
    fc.assert(
      fc.property(flags, (f) => {
        const on = params({ ...f, chain: true });
        const off = params({ ...f, chain: false });
        expect(swsArm(on, f.frameless)).not.toBe(swsArm(off, f.frameless));
        expect(armLabel(swsArm(on, f.frameless))).not.toBe(armLabel(swsArm(off, f.frameless)));
        expect(pageArm(`sws/index.html?${on}`)).toBe(swsArm(on));
      }),
    );
  });

  it("round-trips an arm id's flags into its label", () => {
    fc.assert(
      fc.property(flags, (f) => {
        const label = armLabel(swsArm(params(f), f.frameless));
        expect(has(label, 'frame-callback chain')).toBe(f.chain);
        expect(has(label, 'no iframe')).toBe(f.frameless);
        expect(has(label, 'exact ranges')).toBe(f.exact);
        expect(has(label, 'small index read')).toBe(f.tail);
        expect(has(label, 'streamed segments')).toBe(f.stream);
        expect(has(label, 'index early')).toBe(f.index);
        expect(has(label, 'prefetch after header')).toBe(f.pre0);
        expect(has(label, `${f.seg} s segments`)).toBe(f.seg !== '2');
      }),
    );
  });

  it('keeps a custom arm name and adds the chain to it', () => {
    expect(swsArm(new URLSearchParams('arm=mine&chain=1'))).toBe('mine-chain');
  });

  it('names the chain on the plain index-early page in words, not as a query key', () => {
    const page = 'sws/index.html?seg=2&exact=1&tail=exact&index=early&chain=1';
    expect(pageLabel(page)).toMatch(/frame-callback chain$/);
    expect(pageLabel(page)).not.toContain('chain=1');
  });

  it('names the flags of a custom arm in words, whatever else the page carries', () => {
    fc.assert(
      fc.property(flags, fc.boolean(), (f, custom) => {
        const q = params(f);
        if (custom) q.set('arm', 'mine');
        if (f.frameless) q.set('frame', '0');
        const label = pageLabel(`sws/index.html?${q}`);
        expect(label).not.toMatch(/[\w]+=[\w]/);
        expect(has(label, 'frame-callback chain')).toBe(f.chain);
        expect(has(label, 'index early')).toBe(f.index);
        expect(has(label, 'prefetch after header')).toBe(f.pre0);
        expect(has(label, 'no iframe')).toBe(f.frameless);
      }),
    );
  });
});
