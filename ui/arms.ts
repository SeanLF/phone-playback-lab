// Human names for the variants under test, in one place: the live run page, the comparison page, the
// phone's pill and tools/ all name a variant the same way. One form everywhere. Pure: no DOM.

// Ids stay as stored (current, psv); only the names are human.
const PLAYERS_BY_ARM: Record<string, string> = {
  current: 'playsvideo',
  psv: 'playsvideo',
};
// Safari's player with 2 s segments is the baseline; a name lists only how a variant differs from it.
const DEFAULT_SEG = '2';

// An arm id as the pages report it (sws2xa3bw1.5, current): x = exact byte ranges, t = small index read
// (tail=exact), s = streamed segments, aN = N built ahead, bwF = declared bitrate × F (as ui/sws.ts names it).
const SWS = /^sws(\d+)(x?)(t?)(s?)(?:a(\d+))?(?:bw([\d.]+))?$/;
export function armLabel(arm: string): string {
  const named = PLAYERS_BY_ARM[arm];
  if (named) return named;
  const m = SWS.exec(arm);
  if (!m) return arm;
  const [, seg, exact, tail, stream, ahead, bw] = m;
  const diffs: string[] = [];
  if (seg !== DEFAULT_SEG) diffs.push(`${seg} s segments`);
  if (exact) diffs.push('exact ranges');
  if (tail) diffs.push('small index read');
  if (stream) diffs.push('streamed segments');
  if (ahead) diffs.push(ahead === '2' ? 'builds ahead' : `builds ${ahead} ahead`);
  if (bw) diffs.push(`bitrate ×${bw}`);
  return ['Safari', ...diffs].join(', ');
}

// Query keys that set the arm; anything else a page URL carries is named after the variant.
const ARM_KEYS = new Set(['arm', 'seg', 'ahead', 'bw', 'exact', 'tail', 'stream', 'src', 'seeks', 'r']);

const PAGES: Record<string, (q: URLSearchParams) => string> = {
  // As ui/sws.ts names its arm.
  sws: (q) => {
    const ahead = Number(q.get('ahead') ?? 0);
    const flag = (k: string, c: string) => (q.get(k) === '1' ? c : '');
    const tail = q.get('tail') === 'exact' ? 't' : '';
    return `sws${q.get('seg') ?? 2}${flag('exact', 'x')}${tail}${flag('stream', 's')}${ahead > 0 ? `a${ahead}` : ''}${q.get('bw') ? `bw${q.get('bw')}` : ''}`;
  },
  psvm: () => 'psv',
};

// The arm a test page (sws/index.html?seg=2) will report, as far as its URL tells; its startup event
// has the final word.
export const pageArm = (page: string): string => {
  const url = new URL(page, 'http://lab/');
  const player = url.pathname.split('/')[1] ?? '';
  return url.searchParams.get('arm') ?? PAGES[player]?.(url.searchParams) ?? (player || page);
};

const extras = (page: string): string[] =>
  [...new URL(page, 'http://lab/').searchParams]
    .filter(([k]) => !ARM_KEYS.has(k))
    .map(([k, v]) => (v ? `${k}=${v}` : k));

// A test page in words: its variant, then any query keys no variant name covers.
export const pageLabel = (page: string): string => [armLabel(pageArm(page)), ...extras(page)].join(', ');
