import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { armLabel, pageArm, pageLabel, swsArm, testLabel } from './arms.ts';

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
  if (!f.chain) q.set('chain', '0');
  return q;
};
const has = (label: string, part: string) => label.split(', ').includes(part);

describe('arm identity', () => {
  it('names the frame-callback chain: ids and labels differ with and without chain=0', () => {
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

  it('keeps a custom arm name and adds the chain to it, unless chain=0', () => {
    expect(swsArm(new URLSearchParams('arm=mine'))).toBe('mine-chain');
    expect(swsArm(new URLSearchParams('arm=mine&chain=0'))).toBe('mine');
  });

  it('leaves the chain off only for chain=0: a page without the key runs the chain', () => {
    expect(swsArm(new URLSearchParams('seg=2&exact=1'))).toBe('sws2x-chain');
    expect(swsArm(new URLSearchParams('seg=2&exact=1&chain=0'))).toBe('sws2x');
  });

  it('names the chain on the plain index-early page in words, not as a query key', () => {
    const page = 'sws/index.html?seg=2&exact=1&tail=exact&index=early';
    expect(pageLabel(page)).toMatch(/frame-callback chain$/);
    expect(pageLabel(page)).not.toContain('chain=');
  });

  it('names the direct page as the arm it reports, in words', () => {
    expect(pageArm('direct/index.html?src=media/x.mp4&seeks=20,40')).toBe('direct-chain-src.x.mp4');
    expect(pageLabel('direct/index.html?src=media/x.mp4&seeks=20,40')).toBe('direct, frame-callback chain, file x.mp4');
  });

  it('labels a test from its recorded arm id, whatever page it was asked for', () => {
    fc.assert(
      fc.property(flags, fc.webUrl(), (f, page) => {
        const arm = swsArm(params(f), f.frameless);
        expect(testLabel({ page, startup: { arm } })).toBe(armLabel(arm));
      }),
    );
  });

  it('labels a test with no recorded arm by the label its plan recorded, else by its page', () => {
    expect(testLabel({ page: 'sws/index.html?seg=2&exact=1', label: 'Safari, exact ranges', startup: null })).toBe(
      'Safari, exact ranges',
    );
    expect(testLabel({ page: 'sws/index.html?seg=2&exact=1', label: '', startup: null })).toBe(
      pageLabel('sws/index.html?seg=2&exact=1'),
    );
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

describe('a page that plays another file', () => {
  const file = fc.stringMatching(/^[a-z0-9-]{1,20}\.(mkv|mp4)$/);
  const pages = (src: string) => [
    `sws/index.html?seg=2&exact=1&tail=exact&index=early&src=media/${src}`,
    `direct/index.html?src=media/${src}&seeks=20,40`,
  ];
  it('gets an arm id of its own: pages differing only in src never share one', () => {
    fc.assert(
      fc.property(file, file, (a, b) => {
        fc.pre(a !== b);
        for (const i of [0, 1]) expect(pageArm(pages(a)[i] as string)).not.toBe(pageArm(pages(b)[i] as string));
      }),
    );
  });
  it('keeps its id a valid event id and names the file in words', () => {
    fc.assert(
      fc.property(file, (a) => {
        for (const page of pages(a)) {
          expect(pageArm(page)).toMatch(/^[\w.-]{1,64}$/);
          expect(pageLabel(page)).toContain(`file ${a}`);
        }
      }),
    );
  });
  it('leaves the default file, and a page without src, with the ids banked rounds hold', () => {
    expect(pageArm('sws/index.html?seg=2&exact=1&tail=exact&index=early')).toBe('sws2xte-chain');
    expect(pageArm('sws/index.html?seg=2&exact=1&tail=exact&index=early&src=media/long-h264-eac3.mkv')).toBe(
      'sws2xte-chain',
    );
    expect(pageArm('direct/index.html')).toBe('direct-chain');
  });
});
