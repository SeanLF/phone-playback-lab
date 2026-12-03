// What the lab records: one typed event per thing that happened, validated where it enters the
// server (POST /events), stored as JSON lines in runs/events.jsonl and re-broadcast live (GET /events).
// Pure data, no DOM: the pages, the server and tools/ all import it.
import * as v from 'valibot';

// Test, round and arm ids end up in URLs, file names and labels: plain identifiers only.
export const Id = v.pipe(v.string(), v.regex(/^[\w.-]{1,64}$/));
export const Text = v.pipe(v.string(), v.maxLength(300));
export const Device = v.picklist(['iPhone', 'other', 'desktop-webkit']);
export type Device = v.InferOutput<typeof Device>;
export const DESKTOP_REMOTE_ID = /^desktop-[a-f0-9]{12}-\d+$/;
export const MAX_DESKTOP_REMOTES = 32;
const Ms = v.pipe(v.number(), v.finite());
// Which clock timed a frame: the compositor's presentation time, or the frame callback's own time.
const Clock = v.picklist(['presented', 'callback']);

// A build, by content (server/build-stamp.ts): the SHA-256 of the page sources a page was built from, or of
// the remote's own built files.
const Hash = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/));

const PlannedTest = v.object({ test: Id, page: v.pipe(v.string(), v.maxLength(500)), label: Text });

export const LabEvent = v.variant('type', [
  // tools/run.ts, before the first test: the round and its tests, in the order they will run.
  v.object({ type: v.literal('plan'), round: Id, label: Text, tests: v.pipe(v.array(PlannedTest), v.minLength(1)) }),
  // tools/run.ts, as it sends a test page to the phone.
  v.object({ type: v.literal('test-start'), test: Id }),
  // The page, the moment its timer for a step starts (ui/measure.ts's 'load' and 'jump N' marks):
  // the load (to first picture) or jump N (1-based). agoMs: how long before sending the timer started,
  // so the Mac can place the start on its own clock despite the beacon's delay.
  v.object({
    type: v.literal('step-start'),
    test: Id,
    step: v.picklist(['load', 'jump']),
    jump: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
    agoMs: v.optional(v.pipe(Ms, v.minValue(0))),
  }),
  // The page: load call to first picture (null: none within 45 s), and the jumps it will now make.
  v.object({
    type: v.literal('startup'),
    test: Id,
    arm: Id,
    firstFrameMs: v.nullable(Ms),
    clock: Clock,
    duration: Ms,
    jumps: v.array(Ms),
  }),
  // The page, once, after the first 2.5 s of playing: what Safari's decoders have produced, to tell sound
  // from silence (a picture alone does not say the audio decoded). Bytes and tracks are null where the browser has
  // no such counter. muted: the video element's own flag (the pages play muted unless ?muted=0).
  v.object({
    type: v.literal('decode'),
    test: Id,
    arm: Id,
    audioBytes: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
    videoBytes: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
    audioTracks: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
    muted: v.boolean(),
    atSec: Ms,
  }),
  // The page: one jump. ms is to the first picture at the target (null: none), advanceMs to the clock
  // moving past it (null: playback never resumed, so stalled).
  v.object({
    type: v.literal('jump'),
    test: Id,
    arm: Id,
    to: Ms,
    ms: v.nullable(Ms),
    advanceMs: v.nullable(Ms),
    // When the drawn video first changed after the seek (ui/measure.ts); absent before 2026-12-02 rounds.
    canvasMs: v.optional(v.nullable(Ms)),
    landed: Ms,
    stalled: v.boolean(),
    clock: Clock,
    wasPaused: v.boolean(),
    dropped: v.pipe(v.number(), v.integer()),
  }),
  // The server's runner (server/runner.ts): a running test cut short because the phone's screen went off or
  // its remote lost its connection. Not a result: `retry` runs the same page again at the end of the round.
  v.object({ type: v.literal('test-interrupted'), test: Id, reason: Text, retry: Id }),
  // The phone's remote (ui/remote-loader.ts): whether its screen stays on. awake: visible, with a screen wake
  // lock; unguarded: visible without one, so Auto-Lock may turn the screen off; hidden: locked, or
  // another app in front.
  v.object({ type: v.literal('screen'), phone: Id, state: v.picklist(['awake', 'unguarded', 'hidden']) }),
  // The phone's remote, each time its control stream opens: the hash of its loader's built files (shell) and
  // of the app it runs (app).
  v.object({ type: v.literal('remote'), phone: Id, shell: Hash, app: Hash }),
  // A test page, before anything else it sends: the build of the page sources it came from. The runner
  // fails a test whose page is from another build than its round's, or that never says.
  v.object({ type: v.literal('test-build'), test: Id, build: Hash }),
  // The server (server/phones.ts): a phone connected (its control stream opened, or it answered again
  // after going silent), its last stream closed, or it stopped answering the Mac's pings with a stream open.
  v.object({ type: v.literal('connection'), phone: Id, state: v.picklist(['open', 'closed', 'silent']) }),
  // The page finished every jump.
  v.object({ type: v.literal('test-done'), test: Id }),
  // The page threw, or tools/run.ts gave up waiting for it. Jumps it never made count as failed.
  v.object({ type: v.literal('test-failed'), test: Id, reason: Text }),
  // The server (server/files.ts): one request for a video file, timed on the Mac. arrived is its arrival (epoch ms);
  // the other times are ms after it: the simulated link's wait over, the first body byte handed to the socket (null:
  // none) and the response's end. test: the page's ?r, carried on the media URL or in the Referer. Stored and
  // streamed with ?debug=1 only, like debug.
  v.object({
    type: v.literal('request'),
    id: v.pipe(v.number(), v.integer(), v.minValue(1)),
    test: v.optional(Id),
    path: v.pipe(v.string(), v.maxLength(300)),
    range: v.nullable(v.pipe(v.string(), v.maxLength(100))),
    status: v.pipe(v.number(), v.integer()),
    arrived: Ms,
    delayedMs: Ms,
    firstByteMs: v.nullable(Ms),
    endMs: Ms,
    end: v.picklist(['ok', 'aborted', 'failed']),
    bytes: v.pipe(v.number(), v.integer(), v.minValue(0)),
  }),
  // Anything else worth keeping (Service Worker traces, wake lock, visibility); not used for results.
  v.object({
    type: v.literal('debug'),
    src: v.pipe(v.string(), v.regex(/^[\w-]{1,32}$/)),
    test: v.optional(Id),
    line: v.pipe(v.string(), v.maxLength(8192)),
  }),
]);

export type LabEvent = v.InferOutput<typeof LabEvent>;
export type StartupEvent = Extract<LabEvent, { type: 'startup' }>;
export type DecodeEvent = Extract<LabEvent, { type: 'decode' }>;
export type JumpEvent = Extract<LabEvent, { type: 'jump' }>;
// As stored and broadcast: stamped with the server's receive time (ISO 8601).
export type Stored = LabEvent & { at: string; device?: Device };

export type Parsed = { ok: true; event: LabEvent } | { ok: false; error: string };

// Validates one event from untrusted input; the error names the first offending field.
export function parseEvent(input: unknown): Parsed {
  const r = v.safeParse(LabEvent, input);
  if (r.success) return { ok: true, event: r.output };
  const issue = r.issues[0];
  return { ok: false, error: `${v.getDotPath(issue) ?? 'event'}: ${issue.message}` };
}

// Stored events from a JSONL file's text; lines that don't parse are skipped (a torn last line).
export function readStored(text: string): Stored[] {
  const out: Stored[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const raw = JSON.parse(line) as { at?: unknown; device?: unknown };
      const r = parseEvent(raw);
      if (r.ok && typeof raw.at === 'string') {
        const device = v.safeParse(Device, raw.device);
        out.push({ ...r.event, at: raw.at, ...(device.success ? { device: device.output } : {}) });
      }
    } catch {
      /* torn or foreign line */
    }
  }
  return out;
}
