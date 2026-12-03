# Wiring the progress ring and stats overlay

The prototype runs at `/stats-demo/`. These notes preserve the proposal from #8. The phone test view is the video alone; see the
2026-12-02 entry in `docs/decisions.md` that supersedes the state line.

**spikes/sw-hls/sw.ts**
- `const stats = new BroadcastChannel('sws-stats')`; timestamps `performance.timeOrigin + performance.now()`.
- In `open()`: compute cue positions for every session (today only when exact), segment byte spans from
  them (`offs[i+1] ?? size) - offs[i]`); keep `offs` on the Session.
- When serving the playlist: post `plan` {startsSec, bytes, endSec} and `media-info` {codecs, size}.
- Segment branch: post `segment-request` before `await segment(...)`, `segment-ready` after.
- tap.ts: hooks `bytes(off, got)` (spread over segments by `offs`, at most every 100 ms per segment) and
  `done(ttfb, got, ms)` → `request-timing`.
- On `s.window.abort()` (a jump): post `bytesSoFar: 0` for segments whose bytes were dropped.

**Proposed page hookup** (after mounting the video inside `player`, before assigning its source)
```ts
const model = new LoadProgress(SAFARI_HLS);
attachLoadRing(v, model);
const stats = mountStatsOverlay(v, player, q.get('stats') === '1');
new BroadcastChannel(SW_STATS_CHANNEL).onmessage = (e) => {
  const m = parseSwStat(e.data);
  if (m) { model.feed(m); stats.feed(m); }
};
```
The prototype loads `/sw-stats.css` after `/lab.css`.

Honest only with exact ranges (`?exact=1`): without them the SW reads past each segment's span.
