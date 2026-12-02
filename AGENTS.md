# AGENTS.md

A lab that measures how fast video starts and seeks in iPhone Safari when the Mac only serves the file's
bytes. Direction, settled findings and the queue are in `PLAN.md`; read it before starting work. Before
writing a run brief, starting or closing an issue, landing a branch or starting a round on the phone, load
the `how-we-make-work` skill.

## Rules

- A cause or proof stated in a report, doc or commit names the evidence that shows it (a failing test, an
  event in a round's log, a file); otherwise it says the cause is unknown. [review]
- A number in a report comes from a run whose name is given (`runs/<name>.jsonl`, `/compare/?data=<name>`);
  a single round's medians are not called settled until `PLAN.md` lists the rounds behind them. [review]
- All code is TypeScript: Node runs `.ts` directly; browser code is built by rolldown into `www/`. No new
  `.js` or `.mjs` sources. [review]
- The Mac only serves bytes. Anything that would transcode, remux or index on the server needs Sean's yes. [review]
- UI copy states each fact once, in plain words; durations are whole milliseconds ("2,408 ms"). [review]
- The repo is public: no private media, file names, hostnames or home paths. Test media comes only from
  `mise run media` (CC-licensed). [lint: gitleaks tailnet-host, home-path, release-name]
- Stop only processes you started, by PID. `node serve.ts` is also the live lab server on :47099/:47100,
  which only the lead restarts; only the lead drives the phone. [review]
- Never `git stash`: the stack is shared by every worktree. [review]
- `sed` on this Mac is GNU sed: `sed -i ''` silently does nothing; edit files with the editor tool. [review]

## Decisions and mistakes

- A decision no test can express goes in `docs/decisions.md` as a dated, append-only entry; a changed
  decision is a new entry that supersedes the old one. The why behind a change goes in its commit message. [review]
- Each agent mistake Sean or a reviewer corrects goes in `docs/mistakes.md`. On its second occurrence, add
  a check (a test, a lint rule, a gitleaks rule or a hook) in the same change. [review]
