# Wiring the progress ring and stats overlay

From the agent that built them (branch worktree-agent-a0794885db6f12b3e). About 20 lines.

**spikes/sw-hls/sw.ts**
- `const stats = new BroadcastChannel('sws-stats')`; timestamps `performance.timeOrigin + performance.now()`.
- In `open()`: compute cue positions for every session (today only when exact), segment byte spans from
  them (`offs[i+1] ?? size) - offs[i]`); keep `offs` on the Session.
- When serving the playlist: post `plan` {startsSec, bytes, endSec} and `media-info` {codecs, size}.
- Segment branch: post `segment-request` before `await segment(...)`, `segment-ready` after.
- tap.ts: hooks `bytes(off, got)` (spread over segments by `offs`, at most every 100 ms per segment) and
  `done(ttfb, got, ms)` → `request-timing`.
- On `s.window.abort()` (a jump): post `bytesSoFar: 0` for segments whose bytes were dropped.

**ui/sws.ts** (after `attachPlayerStatus(v)`, before `v.src = …`)
```ts
const model = new LoadProgress(SAFARI_HLS);
attachLoadRing(v, model);
const stats = mountStatsOverlay(v, v.parentElement as HTMLElement, q.get('stats') === '1');
new BroadcastChannel(SW_STATS_CHANNEL).onmessage = (e) => {
  const m = parseSwStat(e.data);
  if (m) { model.feed(m); stats.feed(m); }
};
```
**www/sws/index.html**: `<link rel="stylesheet" href="/sw-stats.css">` after lab.css. Then remove the
`@public` tag on `attachLoadRing`.

Honest only with exact ranges (`?exact=1`): without them the SW reads past each segment's span.
