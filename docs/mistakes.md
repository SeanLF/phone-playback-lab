# Mistakes

One row per agent mistake that Sean or a reviewer corrected. On the second occurrence, add a check and link it here.

| Date | Mistake | Count | Check |
|---|---|---|---|
| 2026-12-01 | The harness attributed a dying page's error lines to the next test, so one player looked like it failed 10 of 12 runs. Retracted. | 1 | Run ids on every page, then typed events per test |
| 2026-12-01 | Claimed Safari grants the screen wake lock without a tap; it refused while the page was visible. | 1 | — |
| 2026-12-01 | `sed -i ''` on this Mac's GNU sed changed nothing and reported success. Happened twice. | 2 | AGENTS.md rule (no matcher sees a no-op edit); edit with the editor tool |
| 2026-12-02 | `mise generate git-pre-commit` overwrote the user's global git hook; restored from git. | 1 | lefthook through the global hook's per-repo opt-in |
| 2026-12-02 | Deleted `www/vendor` while cleaning up, which broke the baseline player's E-AC-3 decoding. | 1 | The build copies the vendor files (`copyVendor`) |
| 2026-12-02 | A cleanup glob for old builds (`psv*`) also matched a live page (`psvm`). | 1 | — |
| 2026-12-02 | The live run page counted first picture from when the Mac sent the test, not from when the phone started timing (23 s shown vs 19 s measured). Found by Sean. | 1 | `step-start` events from the phone |
| 2026-12-02 | "Slowest jump" showed an interpolated 90th percentile under a name that promised the maximum. Found by Sean. | 1 | Standings tests use the true maximum |
| 2026-12-02 | The simulated link was described as "300 ± 150 ms"; it adds 300–450 ms, never less. | 1 | — |
| 2026-12-02 | Restarting the lab server with `pkill -f "node serve.ts"` also killed an agent's test server. | 1 | AGENTS.md rule: stop processes by PID |
| 2026-12-02 | A round started after a page reload with no screen wake lock; the phone locked and the test froze mid-jump. Found by Sean. | 1 | Planned: preflight refuses a round unless the phone is awake |
| 2026-12-02 | Stopping that round left the simulated bad link switched on. | 1 | Planned: abort always clears the link |
| 2026-12-02 | The test runner scanned agent worktrees under `.claude/worktrees/` and failed on their files. | 1 | `vitest.config.ts` excludes `.claude/**` |
| 2026-12-02 | An agent wrote to the served pages during a round it had been told to hold for. | 1 | — |
| 2026-12-02 | The first mascot prompts produced a creepy, then a "drunk" character: features the prompt added (blush, tilt, coy pose) rather than the species. Found by Sean. | 1 | — |
| 2026-12-02 | The pre-publish audit searched history for names and hostnames only, and missed data that fingerprints the private file: scene-cut playlists, its codec string, a release-group tag in a file name, and numbers that "scrub" commits replaced in later commits but left in earlier ones. Found by the adversarial review before any push. | 1 | gitleaks `private-media-id`; publish from a squashed history |
| 2026-12-02 | A commit failed on a lint error, but the command filtered its output to the success line, so the failure went unseen and round diag5 ran on pages without the change it was meant to test. | 1 | — |
| 2026-12-02 | The diagnosis of "no picture after jumps" was stated from one pair of tests (tail mode) and then from one round (load-time, audio gap); each was overturned by the next round. | 1 | — |
| 2026-12-02 | For a day of rounds (base1–diag13), "no picture after a jump" was reported and chased as a playback failure on one detector (requestVideoFrameCallback) without checking the screen; the picture was playing and only the callbacks had stopped (diag14 canvas check, a screen mirror in diag16). | 1 | — |
| 2026-12-02 | Removing the phone report deleted the shared `.sr` rule, exposing the comparison caption and probe headings. | 1 | `tools/check-appearance.ts` checks the rendered comparison caption |
| 2026-12-02 | Removing the phone chip left a public `fail` method and a stats stylesheet rule without consumers. | 1 | — |
| 2026-12-02 | The phone report cleanup left stale instructions about its results and player chip. | 1 | — |
| 2026-12-02 | The framed handoff kept its placeholder indefinitely when the matching page failed to load. | 1 | `tools/check-remote-handoff.ts` dispatches a frame error and advances the timeout |
| 2026-12-02 | The frameless handoff sent its module failure to the Mac and left the placeholder on the phone. | 1 | `tools/check-remote-handoff.ts` serves the module with a 404 |
| 2026-12-02 | The framed placeholder omitted the test page's top safe-area inset. | 1 | — |
| 2026-12-02 | Bounded a speculative suffix wait by cancelling the suffix itself, losing its benefit on capped links; the cancellation test could pass on that timer instead of the play's abort. Found in the second #10 review. | 1 | `early.test.ts` releases a suffix after the bound; `startup-lifetime.test.ts` aborts with fake time frozen before the bound |
| 2026-12-02 | Play isolation turned an evicted child's request into HTTP 500 and omitted the options needed to reopen it. Found in the second #10 review. | 1 | `startup-lifetime.test.ts` evicts a play, then follows its original segment URL and verifies the recovered options and log |
| 2026-12-02 | Init track comparison omitted movie metadata, track dimensions, durations and fragment defaults. Found in the second #10 review. | 1 | `differential-init.test.ts` mutates those fields in both box versions; comparison now ignores only creation/modification timestamps |
| 2026-12-02 | Said rounds were banked when the commits never happened: the commit-msg hook rejects a `data:` type, and the lead had filtered the commit's output (`grep -E "ERROR"`) so the refusal never showed. | Commits use an allowed type (`chore(results): …`); the lead no longer filters commit output and checks `git log -1` before reporting anything as banked. |
| 2026-12-02 | Screens stated a fact twice: a Ready pill and a Ready line, "Test" on every timeline row, a line under the panda repeating the pill, a state line under the video repeating the phone's pill ("Jump 2 of 5"). Four times in one day. | 4 | `repeatedPhrases` in the appearance run (`tools/repeated-phrases.ts`, `tools/screen-text.ts`) fails a screen by name and phrase |
