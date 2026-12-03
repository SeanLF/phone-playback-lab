// Human names for the variants under test, in one place: the live run page, the comparison page, the
// phone's pill and tools/ all name a variant the same way. One form everywhere. Pure: no DOM.

import { DEFAULT_SRC } from './test-media.ts';

// A page that plays another file than the default adds it to its arm id, so rounds over different files never blend
// (/compare/, the results): `-src.fmt-hevc-aac.mkv`. Ids allow letters, digits, _ . - only (ui/events.ts Id), at most 64.
const SRC_SUFFIX = /-src\.[\w.-]+$/;
function srcSuffix(q: URLSearchParams): string {
  const src = q.get('src');
  if (!src || src === DEFAULT_SRC) return '';
  const file = (src.split('/').pop() ?? '').replace(/[^\w.-]/g, '_');
  return file ? `-src.${file}`.slice(0, 40) : '';
}

// Ids stay as stored (current, psv); only the names are human.
const PLAYERS_BY_ARM: Record<string, string> = {
  current: 'playsvideo',
  psv: 'playsvideo',
};
// Safari's player with 2 s segments is the baseline; a name lists only how a variant differs from it.
const DEFAULT_SEG = '2';

// An arm id as the pages report it (sws2xa3bw1.5, current): x = exact byte ranges, t = small index read
// (tail=exact), s = streamed segments, e = index fetched with the header (index=early), p = bytes after the header
// prefetched once the header is in (pre0=1), aN = N built ahead, bwF = declared bitrate × F, -frameless = run in
// the remote's own document, not an iframe (frame=0, #34), -chain = jumps timed from one running frame-callback
// chain, the default since 2026-12-02 (#29); no -chain = per-jump frame requests (chain=0), as banked rounds
// before that date record them. swsArm names it.
const SWS = /^sws(\d+)(x?)(t?)(s?)(e?)(p?)(?:a(\d+))?(?:bw([\d.]+))?(-frameless)?(-chain)?$/;
// The suffixes swsArm adds to a custom arm's name (?arm=), in the order it adds them: the same words as the
// sws ids' flags.
const CUSTOM_SUFFIXES: [suffix: string, name: string][] = [
  ['-index-early', 'index early'],
  ['-pre0', 'prefetch after header'],
  ['-frameless', 'no iframe'],
  ['-chain', 'frame-callback chain'],
];
// A custom arm's label: its own name, then the words for its suffixes; null when it has none.
function customLabel(arm: string): string | null {
  const names: string[] = [];
  let base = arm;
  for (let hit = true; hit; ) {
    hit = false;
    for (const [suffix, name] of CUSTOM_SUFFIXES) {
      if (base.length > suffix.length && base.endsWith(suffix)) {
        names.unshift(name);
        base = base.slice(0, -suffix.length);
        hit = true;
        break;
      }
    }
  }
  return names.length ? [base, ...names].join(', ') : null;
}

// An arm id in words: its variant, then the file when the id names one.
export function armLabel(arm: string): string {
  const src = SRC_SUFFIX.exec(arm)?.[0];
  if (!src) return variantLabel(arm);
  return `${variantLabel(arm.slice(0, -src.length))}, file ${src.slice('-src.'.length)}`;
}

function variantLabel(arm: string): string {
  const named = PLAYERS_BY_ARM[arm];
  if (named) return named;
  const m = SWS.exec(arm);
  if (!m) return customLabel(arm) ?? arm;
  const [, seg, exact, tail, stream, early, pre0, ahead, bw, frameless, chain] = m;
  const diffs: string[] = [];
  if (seg !== DEFAULT_SEG) diffs.push(`${seg} s segments`);
  if (exact) diffs.push('exact ranges');
  if (tail) diffs.push('small index read');
  if (stream) diffs.push('streamed segments');
  if (early) diffs.push('index early');
  if (pre0) diffs.push('prefetch after header');
  if (ahead) diffs.push(ahead === '2' ? 'builds ahead' : `builds ${ahead} ahead`);
  if (bw) diffs.push(`bitrate ×${bw}`);
  if (frameless) diffs.push('no iframe');
  if (chain) diffs.push('frame-callback chain');
  return ['Safari', ...diffs].join(', ');
}

// Query keys that set the arm; anything else a page URL carries is named after the variant.
const ARM_KEYS = new Set([
  'arm',
  'seg',
  'ahead',
  'bw',
  'exact',
  'tail',
  'stream',
  'index',
  'pre0',
  'frame',
  'chain',
  'src',
  'seeks',
  'r',
]);

// The Service Worker page's variant from its query (ui/sws.ts reports it); frameless: whether it runs in the
// remote's own document, which the page knows better than its URL.
export function swsArm(q: URLSearchParams, frameless = q.get('frame') === '0'): string {
  const ahead = Number(q.get('ahead') ?? 0);
  const flag = (k: string, c: string) => (q.get(k) === '1' ? c : '');
  const tail = q.get('tail') === 'exact' ? 't' : '';
  const early = q.get('index') === 'early' ? 'e' : '';
  const bw = q.get('bw');
  const chain = q.get('chain') === '0' ? '' : '-chain';
  const custom = q.get('arm');
  const src = srcSuffix(q);
  if (custom)
    return `${custom}${early ? '-index-early' : ''}${q.get('pre0') === '1' ? '-pre0' : ''}${frameless ? '-frameless' : ''}${chain}${src}`;
  return `sws${q.get('seg') ?? 2}${flag('exact', 'x')}${tail}${flag('stream', 's')}${early}${flag('pre0', 'p')}${ahead > 0 ? `a${ahead}` : ''}${bw ? `bw${bw}` : ''}${frameless ? '-frameless' : ''}${chain}${src}`;
}

// The direct page's arm (ui/direct.ts reports it, the page list predicts it).
export const directArm = (q: URLSearchParams): string => `${q.get('arm') || 'direct-chain'}${srcSuffix(q)}`;

const PAGES: Record<string, (q: URLSearchParams) => string> = {
  sws: (q) => swsArm(q),
  psvm: (q) => q.get('arm') || 'psv',
  // ui/direct.ts: the file as it is, timed from the frame-callback chain (a custom arm's words say so).
  direct: directArm,
};

// The arm a test page (sws/index.html?seg=2) will report, as far as its URL tells; its startup event
// has the final word.
export const pageArm = (page: string): string => {
  const url = new URL(page, 'http://lab/');
  const player = url.pathname.split('/')[1] ?? '';
  return PAGES[player]?.(url.searchParams) ?? url.searchParams.get('arm') ?? (player || page);
};

const extras = (page: string): string[] =>
  [...new URL(page, 'http://lab/').searchParams]
    .filter(([k]) => !ARM_KEYS.has(k))
    .map(([k, v]) => (v ? `${k}=${v}` : k));

// A test page in words: its variant, then any query keys no variant name covers.
export const pageLabel = (page: string): string => [armLabel(pageArm(page)), ...extras(page)].join(', ');

// A test in words. What the phone recorded wins: its arm id is what ran, the page's URL only says what was asked
// for. Before its startup, a test has the label the plan recorded for it, or else its page's.
export const testLabel = (t: { page: string; label?: string; startup?: { arm: string } | null }): string =>
  t.startup?.arm ? armLabel(t.startup.arm) : t.label || pageLabel(t.page);
