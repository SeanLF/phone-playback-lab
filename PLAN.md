# Plan

## Goal

Make video from the Mac start and seek fast on the iPhone, in the browser, with the files left exactly
as they arrive. All the work happens in the player; the Mac only serves bytes. Findings flow back into
playsvideo and, possibly later, a reusable "MKV → HLS in a Service Worker" library.

## Direction (from rounds on a private file; re-test on CC media)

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
| Reading the index early (`index=early`, current best since 3 Dec) halves first picture on slow links: 1,074 vs 2,189 ms (bad link), 1,065 vs 1,771 ms (cellular); Wi-Fi unchanged | early-ph1, early-cell1, early-wifi1 |
| After a jump, Safari plays once ~4 s of media past the target has arrived (not "target + 2 segments") | 20 jumps replayed from round4; progress-ring work |

Retired variants: plain `sws2`, `sws1`, `sws2a2`. playsvideo (`current`) gets an occasional check-in only.

## How we work

- **A round is current best vs one challenger**, alternating, 6 runs each. Tune on the simulated bad link;
  confirm the winner once on Wi-Fi and cellular.
- **Compounding work before new experiments.** Anything that makes every later round cheaper, safer or
  better recorded goes first.
- **Agents work in worktrees and land with `wt merge`** (rebase, every check, fast-forward, cleanup).
  Small, file-disjoint tasks; nothing lands while a round is on the phone (a merge rebuilds the pages).
- **Results** are banked in `results/` and listed at `/results/`; every round names its link.
- **The phone:** Auto-Lock → Never while testing; one Start tap after a reload. No human in the loop
  beyond that.

## Queue

The board is the queue: GitHub Project #2, waves from blocked-by links, pinned in #31 (`mise run plan-graph`).
What's ahead, in order:

1. **The library's shape (#46, Sean decides).** Proposed: a small native-first library on upstream
   Mediabunny with playsvideo's MKV index reader, plan and preroll (MIT, credited); playsvideo stays the
   fallback player. Two runs settle it, in parallel:
   - **#15, which codecs repackaging alone covers on the iPhone** (phone round). The worker remuxes every
     codec and never transcodes; it assumes AC-3, E-AC-3, Opus and FLAC play natively, untested.
   - **#45, the worker on upstream Mediabunny** (Mac): segments must stay byte-identical.
2. **Noise floor (#1), then re-baseline on the CC file (#2)**, as desktop rounds first: nothing is
   called settled without them.
3. Experiments, one challenger at a time: parallel ranges on cellular (#13), rewind cache (#12), pause
   and resume (#11).

Jump times are trustworthy again: the lost frames of #29 were the lab's per-jump frame request, and
jumps are timed from one running frame-callback chain since 3 Dec (chain-dsk1, chain-ph2).

iPhone rounds run one test at a time: Safari plays only one of several videos (round conc1, #5).

Product polish runs in parallel, file-disjoint: loading ring and stats (#8), framework noise (#9).

## Waiting on Sean

- **The library's shape (#46)**, once #15 and #45 report.
- **WebKit bug reports** (AV1 in fMP4 via MSE on iPhone; MSE `presentationTime` clock): drafts ready.
- **Port the small index read to playsvideo (#19)** and **lean on the native player first (#21):** playsvideo
  makes the same 4 MiB read today; the option is uncommitted in a local playsvideo working copy.
