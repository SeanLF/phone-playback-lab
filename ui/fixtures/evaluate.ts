// Replays a logged test through LoadProgress and compares, at each jump, what the ring would have said
// with when the picture actually came.
import { LoadProgress, type LoadView, type PlayerProfile } from '../load-progress.ts';
import { type LoggedTest, replayMessages } from './replay.ts';

interface Checkpoint {
  /** The fraction crossed (0.25, 0.5, 0.75) and when, relative to the jump (ms). */
  p: number;
  atMs: number;
  /** The estimate shown then, and the time the picture actually took from then. */
  etaMs: number | null;
  actualMs: number;
}
export interface JumpReplay {
  to: number;
  pictureMs: number;
  checkpoints: Checkpoint[];
  /** Every view in order, relative to the jump: for monotonicity and phase checks. */
  views: (LoadView & { atMs: number })[];
}

const MARKS = [0.25, 0.5, 0.75];

export function replayJumps(t: LoggedTest, profile: PlayerProfile): JumpReplay[] {
  const msgs = replayMessages(t);
  const model = new LoadProgress(profile);
  const out: JumpReplay[] = [];
  let i = 0;
  for (const j of t.jumps) {
    if (j.ms === null) continue;
    const pic = j.at + j.ms;
    while (i < msgs.length && (msgs[i]?.at ?? Infinity) < j.at) model.feed(msgs[i++] as (typeof msgs)[number]);
    model.start(j.to, j.at);
    const r: JumpReplay = { to: j.to, pictureMs: j.ms, checkpoints: [], views: [] };
    const look = (at: number) => {
      const v = model.view(at);
      if (!v) return;
      r.views.push({ ...v, atMs: at - j.at });
      for (const p of MARKS)
        if (v.fraction >= p && !r.checkpoints.some((c) => c.p === p))
          r.checkpoints.push({ p, atMs: at - j.at, etaMs: v.etaMs, actualMs: pic - at });
    };
    look(j.at);
    while (i < msgs.length && (msgs[i]?.at ?? Infinity) < pic) {
      const m = msgs[i++] as (typeof msgs)[number];
      model.feed(m);
      look(m.at);
    }
    model.end();
    out.push(r);
  }
  return out;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length === 0 ? Number.NaN : s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

/** Median |eta - actual| per mark over the jumps (checkpoints with no estimate are left out). */
export function etaError(rs: JumpReplay[]): Record<string, { n: number; medianAbsMs: number }> {
  const out: Record<string, { n: number; medianAbsMs: number }> = {};
  for (const p of MARKS) {
    const errs = rs.flatMap((r) =>
      r.checkpoints.filter((c) => c.p === p && c.etaMs !== null).map((c) => Math.abs((c.etaMs ?? 0) - c.actualMs)),
    );
    out[`${p * 100}%`] = { n: errs.length, medianAbsMs: Math.round(median(errs)) };
  }
  return out;
}
