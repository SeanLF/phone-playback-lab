# Plan

## Goal

Make video from the Mac start and seek fast on the iPhone, in the browser, with the files left exactly
as they arrive. All the work happens in the player; the Mac only serves bytes. Findings flow back into
playsvideo and, possibly later, a reusable "MKV → HLS in a Service Worker" library.

## Settled (don't re-test)

Measured on a private file before the move to CC media; the logs are not in this repo. Re-baseline on
`media/long-h264-eac3.mkv` before comparing new rounds with these numbers.

| Finding | Evidence |
|---|---|
| Safari's native player fed by our Service Worker beats playsvideo on every link | round4 (bad link), wifi5, cell6 |
| Exact byte ranges beat plain Safari: typical jump 2.4 s vs 3.7 s (bad), 511 vs 596 ms (Wi-Fi), 2.8 vs 6.2 s (cellular) | same |
| 1 s and 2 s segments measure the same (keyframes a few seconds apart); building ahead doesn't help | round 3 |
| Safari waits for a slow Service Worker response (80 s held), then resumes; no error | swhold, 2 Dec |
| The simulated bad link (300–450 ms, 15 Mbit/s) predicts cellular jumps well (2.4 vs 2.8 s) | round4 vs cell6 |
| Startup is dominated by a 4 MiB end-of-file read where a few hundred KB is needed | analysis of round4 |
| After a jump, Safari plays once ~4 s of media past the target has arrived (not "target + 2 segments") | 20 jumps replayed from round4; progress-ring work |

Retired variants: plain `sws2`, `sws1`, `sws2a2`. playsvideo (`current`) gets an occasional check-in only.

## How we work

- **A round is current best vs one challenger**, alternating, 6 runs each. Tune on the simulated bad link;
  confirm the winner once on Wi-Fi and cellular.
- **Compounding work before new experiments.** Anything that makes every later round cheaper, safer or
  better recorded goes first.
- **Agents work in worktrees and land with `wt merge`** (rebase, every check, fast-forward, cleanup).
  Small, file-disjoint tasks; nothing lands while a round is on the phone (a merge rebuilds the pages).
- **The phone:** Auto-Lock → Never while testing; one Start tap after a reload. No human in the loop
  beyond that.

## Queue

Compounding first:

1. **Concurrency:** branch ready. Merge after the current round, then validate on Wi-Fi (same 12 tests,
   1 vs 3 at once). If medians agree within noise, it's the default for Wi-Fi/cellular rounds.
2. **Control plane + preflight (oRPC):** typed `phone.status/go/reload`, `link.set/clear`,
   `round.start/status/abort`, replacing server/ctl.ts. Phone state as events (screen, page, connection).
   Preflight refuses a round unless the phone is awake, pages are built from HEAD, the link is clear and
   no round is running. Mid-round screen lock → test "interrupted" and re-queued; abort always clears the
   link and idles the phone. /run/ shows several running tests.
3. **Results bank:** `results/<date>-<round>/{events.jsonl.gz, meta.json}` in git (≈20 KB a round),
   link tag + variants + commit + device in meta; `/results/` page derived at build time (rounds,
   pooled per variant × link, settled findings); `results/FINDINGS.md`. Backfill round4, wifi5, cell6, tail7.

Then experiments, one challenger at a time:

4. **Startup:** small index read (`tail=exact`), round tail7 running now. Next challengers: fetch the
   index alongside the header; prefetch segment 0 from the first Cluster while the index loads.
5. **Pause and resume** after 3 and 10 min (does Safari stop the idle Service Worker?).
6. **Rewind cache** for recently fetched segments.
7. **Parallel range requests** on cellular (only measurable on a real link).

Product polish (in parallel, file-disjoint):

- **Progress ring + stats for nerds:** branch ready (time-left error ~60–220 ms on replayed jumps, exact
  ranges only). Merge, then wire into the SW and test page (~20 lines, notes in the agent report); a
  noise-test variant proves it doesn't skew timings.
- **Framework noise test:** whether a framework re-rendering on the page changes the timings.

## Waiting on Sean

- **WebKit bug reports** (AV1 in fMP4 via MSE on iPhone; MSE `presentationTime` clock): drafts ready.
- **Port the small index read to playsvideo:** it makes the same 4 MiB read today. Currently an
  uncommitted option in a local playsvideo working copy.
