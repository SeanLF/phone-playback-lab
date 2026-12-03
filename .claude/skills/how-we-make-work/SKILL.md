---
name: how-we-make-work
description: Use before writing a run brief, starting or closing a GitHub issue on this repo, splitting work into issues, landing a branch, or starting a round on the phone. The seven steps, lanes and conflict zones, the boy scout rule, issue and project states, and the phone protocol.
---

# How we make work

Work lives in GitHub Issues on this repo, tracked in its GitHub Project. Direction and settled findings
live in `PLAN.md`.

Every piece of work goes through these steps, in this order. A run brief (the instructions an agent gets)
answers each one. Skip a step only when it clearly does not apply, and say so.

## 1. Problem

- Whose pain does it solve: watching video from the Mac on the phone tonight, or someone composing the
  Service Worker into their own player? Is it a toy? Say so.
- Is it **compounding** (makes every later round cheaper, safer or better recorded) or an **experiment**
  (one challenger against the current best)? Compounding work goes first.
- What does it cost if we do nothing?

## 2. Prior art

- What do the state of the art and the platform already do (WebKit/Safari behaviour, HLS spec, hls.js,
  Shaka, browser APIs)? Cite sources; probe each claim the plan relies on in this repo before building.
- Which maintained library already does it (Hono, Valibot, oRPC, range-parser, lit-html, worktrunk …)?
  Use it as its docs say. Replacing one with our own code needs Sean's yes.

## 3. What we must build

- Only the part no library covers. Name it.
- Zero-day design: no compatibility shims for our own old names.
- Boy scout rule: every file a run edits is left cleaner than it was found; a bigger cleanup gets its own
  issue.
- A rewrite lists every behaviour of what it replaces and keeps each one or names it as dropped.

## 4. Product and UI/UX

- Plain-language copy, no filler labels; whole milliseconds; native-feeling loading states.
- Show, don't tell: screenshots at 1280 and 390, light and dark (headless Chrome via the DevTools
  protocol), plus the phone when Safari behaviour matters.

## 5. Size and impact

- Size in agent runs (one run = one issue, one branch, one worktree, one agent, one merge).
- Files it changes and the conflict zones it touches (below): one owner at a time.
- What it blocks and what blocks it: set the issue's "blocked by" relations.

## 6. Verification

- Tests where the behaviour lives: pure functions with vitest; the fake remote (`tools/fake-remote.ts`)
  for runner and control behaviour; a phone round only for what only Safari can answer.
- A test that fails without the change.
- `mise run ci` green before the last commit (the pre-commit hook runs it anyway).
- Stop only processes you started, by PID; never by name (`node serve.ts` is also the live lab server).
  Never `git stash` (the stack is shared by every worktree). Never restart the live server on
  :47099/:47100 or drive the phone; the lead does both.
- Nothing about the private test file or where media comes from goes into the repo: public CC media
  only (`mise run media`).

## 7. Ship

- The lead lands a branch with `wt merge --no-squash -y` from its worktree (rebase, every check,
  fast-forward, worktree and branch removed). Never while a round is on the phone: a merge rebuilds
  the pages it is using.
- Close the issue from the commit (`Closes #N`) with what changed; the lead also closes it with
  `gh issue close N` at the merge.
- A finding becomes a new issue with its relations, not a new agent. A settled result goes into
  `PLAN.md` with the round that proves it.
- A `decision` issue waits for Sean's yes. Everything else the lead decides and records.

## Rounds on the phone

- A round is **current best vs one challenger**, alternating, 6 runs each. Tune on the simulated bad
  link; confirm a winner once on Wi-Fi and cellular. Concurrency only on real links, never `--sim`.
- Before a round: phone awake (Auto-Lock → Never, or one Start tap), page sources committed and built
  (`mise run build`; docs-only commits need none), the phone's remote reloaded only if the remote
  changed, link clear, no other round running.
- After a round: the result and what it settles go into `PLAN.md` (later, the results bank).

## Lanes and conflict zones

At most three runs at once, and only on disjoint files.

| Shared thing | Rule |
|---|---|
| `spikes/sw-hls/**` (the Service Worker) | one run at a time |
| `ui/remote-loader.ts`, `ui/remote-app.ts`, `ui/remote-frames.ts`, `www/remote.html`, `server/control.ts`, `server/runner.ts`, `server/preflight.ts`, `tools/run.ts` (phone control and runner) | one run at a time |
| `ui/events.ts`, `ui/round.ts` (event schema and round fold) | one run at a time |
| `ui/run*.ts`, `ui/metro.ts`, `www/run/**` (the live page) | one run at a time |
| `mise.toml`, `knip.json`, `biome.json`, `.dependency-cruiser.mjs`, `lefthook.yml` | small edits; expect a merge conflict and resolve by keeping both sides |
| `PLAN.md`, this skill | lead only |

## Issue states

The repo's GitHub Project holds every issue. Fields: Status (Todo, In Progress, In Review, Done),
Size (runs), Lane (A, B, C), Kind (compounding, experiment, polish). Labels only for `decision` and
`area:*`. The lead moves Status: In Progress when a run starts, In Review when its branch is ready,
Done when it lands.
