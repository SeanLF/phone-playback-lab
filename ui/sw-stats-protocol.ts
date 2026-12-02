// Messages the HLS Service Worker posts to its page about what it is fetching, so the page can show an
// honest loading ring (ui/load-ring.ts) and a stats panel (ui/stats-overlay.ts). Pure data, no DOM.
//
// Every message carries `at`: performance.timeOrigin + performance.now() in the sender, in ms. A Service
// Worker's performance.now() counts from its own start, not the page's, so raw now() values from the two
// can't be compared; timeOrigin-based ones can (both are wall-clock based, sub-millisecond).
//
// Byte counts are source bytes: the bytes of the original file the Mac serves, which is what crosses the
// network and what the wait is made of. They are not the size of the remuxed fMP4 segment.
import * as v from 'valibot';

const At = v.pipe(v.number(), v.finite(), v.minValue(0));
const Seg = v.pipe(v.number(), v.integer(), v.minValue(0));
const Bytes = v.pipe(v.number(), v.integer(), v.minValue(0));
const Ms = v.pipe(v.number(), v.finite(), v.minValue(0));
const Codec = v.pipe(v.string(), v.maxLength(64));

export const SwStat = v.variant('type', [
  // Once per session, when the playlist is answered: segment N starts at startsSec[N] and spans bytes[N]
  // source bytes (from the keyframe index's cue positions: next segment's cluster minus this one's);
  // the last segment ends at endSec. With it the page knows, before a jump's first byte, exactly how much
  // must arrive before the player will show a picture, so the ring is determinate from the start.
  v.object({
    type: v.literal('plan'),
    startsSec: v.pipe(v.array(v.pipe(v.number(), v.finite(), v.minValue(0))), v.minLength(1)),
    bytes: v.pipe(v.array(Bytes), v.minLength(1)),
    endSec: v.pipe(v.number(), v.finite(), v.minValue(0)),
    at: At,
  }),
  // The player asked for segment `seg`. A request that doesn't follow the previous one is a jump; the
  // page also learns which segment Safari is waiting on (the stats panel's "fetching").
  v.object({ type: v.literal('segment-request'), seg: Seg, at: At }),
  // Source bytes of segment `seg`'s span the Service Worker now holds (cumulative, never decreasing for a
  // segment while it is wanted). Sent for prefetched segments too: a jump's later segments often arrive
  // inside the first one's read. Throttled by the sender to one per segment per ~100 ms.
  v.object({ type: v.literal('bytes'), seg: Seg, bytesSoFar: Bytes, at: At }),
  // The response for segment `seg` was handed to the player: the only point at which the player can use it.
  v.object({ type: v.literal('segment-ready'), seg: Seg, at: At }),
  // One byte-range read to the Mac finished: time to its first byte, bytes received and total time.
  // TTFB is the fixed cost every new request pays; bytes/ms over completed reads cross-checks throughput.
  v.object({ type: v.literal('request-timing'), ttfbMs: Ms, bytes: Bytes, ms: Ms, at: At }),
  // What is being played, as the Service Worker's demuxer saw it (the video element can't tell codecs).
  v.object({
    type: v.literal('media-info'),
    videoCodec: Codec,
    audioCodec: v.nullable(Codec),
    width: v.pipe(v.number(), v.integer(), v.minValue(0)),
    height: v.pipe(v.number(), v.integer(), v.minValue(0)),
    at: At,
  }),
]);

export type SwStat = v.InferOutput<typeof SwStat>;
export type PlanMsg = Extract<SwStat, { type: 'plan' }>;

// The BroadcastChannel both sides open (a Service Worker can also reach one client with postMessage).
export const SW_STATS_CHANNEL = 'sws-stats';

/** One message from untrusted input (another context), or null when it isn't one of ours. */
export function parseSwStat(input: unknown): SwStat | null {
  const r = v.safeParse(SwStat, input);
  return r.success ? r.output : null;
}
