# phone-playback-lab

Measures how fast a video file on the Mac starts and seeks in iPhone Safari. The Mac only serves the file's
bytes, as any file server would; all player work happens on the phone. Two players are compared:

- **playsvideo** (`www/psvm/`): [playsvideo](https://github.com/kzahel/playsvideo), hls.js over
  MediaSource, built from `~/Developer/playsvideo/.variants/armwin4`.
- **Safari's player** (`www/sws/`): a Service Worker (`spikes/sw-hls/sw.ts`) turns the MKV into HLS on
  the phone, from byte ranges, and Safari's native player plays it. It bundles playsvideo's pipeline
  sources from `~/Developer/playsvideo/.variants/wt-br/src`; page flags (`exact=1`, `tail=exact`,
  `stream=1`, …) are listed at the top of `ui/sws.ts` and `sw.ts`. `tail=exact` needs that checkout's
  `tailMin` option on `RangeSource` (an uncommitted local change).

## Test media

`mise run media` (`tools/media.ts`, needs ffmpeg) downloads three Blender open movies from download.blender.org
into `~/Library/Caches/phone-playback-lab/` (1.47 GB downloaded once, 1.1 GB more unzipped; `LAB_MEDIA_CACHE`
moves it), checks each against
the SHA-256 in `tools/media-recipes.ts`, and encodes the files below into `www/media/` (1.09 GB; git-ignored,
never committed). `media/manifest.json` records each file's sources, licence, changes, encode settings,
duration, size and SHA-256; the encodes are deterministic (same ffmpeg build, same bytes; a rerun warns when
a file no longer matches). Every file is 1280×720 at 24 fps (letterboxed), stereo at 48 kHz.

| File | Container | Video | Audio | Length | Size | Why |
|---|---|---|---|---|---|---|
| `long-h264-eac3.mkv` (default) | Matroska | H.264 | E-AC-3 | 36:59 | 722.4 MB | The seek-test file: all three films back to back, keyframes at most 4 s apart and at scene cuts, Cues at the end; long enough for the 5–25 min jumps |
| `clip-h264-aac.mp4` | MP4, index first | H.264 | AAC | 5:00 | 86.2 MB | The common web MP4 |
| `clip-h264-aac-frag.mp4` | MP4, fragmented | H.264 | AAC | 5:00 | 86.2 MB | No up-front sample index |
| `clip-hevc-ac3.mkv` | Matroska | HEVC | AC-3 | 5:00 | 47.5 MB | The Service Worker path with another codec pair |
| `clip-hevc-eac3.mp4` | MP4, index last | HEVC (`hvc1`) | E-AC-3 | 5:00 | 48.8 MB | Safari plays HEVC in MP4 only as `hvc1`; opening reads the tail |
| `clip-av1-opus.webm` | WebM | AV1 | Opus | 5:00 | 36.9 MB | AV1 and Opus |
| `clip-av1-aac-frag.mp4` | MP4, fragmented | AV1 | AAC | 5:00 | 38.2 MB | AV1 in fragmented MP4, which MediaSource on iPhone fails to play |
| `audio-aac.m4a` | M4A | – | AAC | 5:00 | 6.1 MB | Audio only |
| `audio-eac3.mka` | Matroska audio | – | E-AC-3 | 5:00 | 8.5 MB | Audio a MediaSource player must decode itself |
| `audio-opus.webm` | WebM audio | – | Opus | 5:00 | 4.7 MB | Audio only |
| `audio-mp3.mp3` | MP3 | – | MP3 | 5:00 | 7.2 MB | No container index at all |

The clips are the first 5 minutes of Tears of Steel; the audio-only files, the first 5 minutes of Sintel.
Codecs not listed (VP9, FLAC, DTS) can be added as recipes when a question needs them.

### Attribution

The test media are derived from these films, used under the Creative Commons Attribution 3.0 licence
(<https://creativecommons.org/licenses/by/3.0/>). Changes: excerpted or joined, scaled and letterboxed to
1280×720, sound downmixed to stereo, re-encoded (details per file in `media/manifest.json`). The licensors do
not endorse this project.

- *Sintel*: © copyright Blender Foundation | durian.blender.org
- *Tears of Steel*: (CC) Blender Foundation | mango.blender.org
- *Big Buck Bunny*: (c) copyright 2008, Blender Foundation | www.bigbuckbunny.org

## Pieces

- `serve.ts`: one Hono app on 127.0.0.1:47099 (also answers the control routes on :47100).
  - `server/files.ts`: the files in `www/`, Range support, a simulated bad link on video files
    (`DELAY_MS`, `JITTER_MS`, `SLOW_PCT`, `BW_KBPS` at start; `node tools/ctl.ts link.set '{"delayMs":300}'` live; the
    jitter only adds, so `--sim`'s 300 + 150 means 300–450 ms). Every video request becomes one
    `request` event (`server/request-log.ts`): its test (the page's `?r`, which the players put on the
    media URL), range, arrival, end of the simulated wait, first byte out, end or abort, bytes sent.
  - `server/events.ts`: `POST /events` takes one typed event (schema: `ui/events.ts`, Valibot), appends
    it to `runs/events.jsonl` and re-broadcasts it on `GET /events` (Server-Sent Events; `?debug=1`
    adds debug and request events). `POST /log` still takes the HLS Service Worker's text lines, as debug events.
  - `server/control.ts`: under `/ctl`; the phone's remote page holds `/ctl/events` (`server/phones.ts`),
    and `/ctl/rpc` is an oRPC router: `phone.status/go/reload`, `link.get/set/clear`,
    `round.start/status/abort`. `tools/ctl.ts` calls any of them from the shell
    (`node tools/ctl.ts round.status`). Shell only: browser requests are refused.
  - `server/runner.ts`: runs a round inside the server. `server/preflight.ts` refuses one unless the phone
    is connected with its screen kept on, `www/` is built from the page sources in the tree now (a hash
    of their content in `www/build.json`, `server/build-stamp.ts`; a docs-only commit needs no rebuild),
    the phone's remote is the one in `www/` (a hash of its own built files; only a change to the remote
    needs `phone.reload`), the page sources are committed (asked of git at `round.start` only), the link
    is clear and no round runs. Each test page reports its build first;
    a test whose page is from another build than the round's fails as stale. If the phone's screen goes off or its
    remote disconnects mid-round, the running tests are recorded as interrupted and re-run at the end.
    However a round ends (or `round.abort`), the link is cleared and the phone idled.
- `www/remote.html`: open once on the phone and tap Start (keeps the screen on); tests load inside it. Open it
  at `/sws/remote.html` to run tests without an iframe too (`frame=0` in a test page's URL; `mise run frameless`).
  Its pill shows the round's progress. It reports its own hash and whether its screen stays on as events.
- The screen the phone shows between tests (a pill, the lab's red panda posed by the round's state, and one
  line) is a view the Mac describes (`server/screens.ts`, sent as the control stream's `view` event) and the
  remote draws (`ui/remote-view.ts`, `ui/view-registry.tsx`: json-render's shadcn components styled by Tailwind). `mise run mascot` (`tools/mascot-webp.ts`) makes its WebPs in
  `www/brand/redpanda/` from the PNGs in `~/Developer/phone-playback-lab-brand-archive/redpanda-lab`.
- `www/run/`: the Mac's live view of a round: standings per variant, a metro line of its tests and a
  strip of jump times so far (`ui/run.ts`, `ui/run-view.ts`, `ui/metro.ts`, `ui/strip.ts`, `ui/standings.ts`).
- `ui/arms.ts`: every variant's name, long and short; the live page, the comparison page and the pill use it.
- `ui/`: page code. `measure.ts` times startup and jumps from the compositor's frame times (also as
  User Timing measures), `report.ts` shows the test state and sends measurements and debug lines as events
  for the Mac's `/run/` and `/compare/` pages,
  `round.ts` folds events into a round's state (pill, live page and results share it).
- `tools/run.ts`: starts a round on the iPhone or in headless WebKit, prints the
  preflight's refusals or follows it to the end; Ctrl-C aborts it. The server writes `runs/<name>.jsonl`
  and `www/data/<name>.json` from the round's events; `www/compare/` charts it.
- `tools/fake-remote.ts`: a stand-in for the phone's remote, for checking rounds without the phone.

## Loading ring and stats (Safari's player; not wired in yet)

`ui/sw-stats-protocol.ts` defines what the HLS Service Worker will tell its page (segment plan with exact source
bytes, requests, bytes held, hand-overs, read timings, codecs). `ui/load-progress.ts` turns that into a fraction
and a time left, per player profile: Safari shows a picture once ~4 s of media past the jump target has arrived
(fitted to `runs/round4.jsonl`; hls.js uncalibrated). `ui/load-ring.ts` draws it over the video, `ui/stats-overlay.ts`
is a "stats for nerds" panel (`?stats=1`), styles in `www/sw-stats.css`. `pnpm build:stats-demo` builds
`www/stats-demo/`, which replays five jumps (`ui/fixtures/bad-link-jumps.ts`) into both without a Service Worker.
That fixture is synthetic: the real segment layout of the default test file (from its Cues) with request times
from the bad link's model (`mise run fixture`, `tools/bad-link-fixture.ts`).

## Run

**Not buildable from a plain clone yet.** The build, type check and tests import playsvideo
([kzahel/playsvideo](https://github.com/kzahel/playsvideo)) from a checkout next to this repo
(`../playsvideo/.variants/wt-br`, `../playsvideo-mediabunny`), including a change that playsvideo doesn't
have yet (the small index read). Pinning a public branch is an open issue.

The control port and `/events` refuse browsers from other sites, but any device on your tailnet can call
them with curl. The file server follows symlinks out of `www/`. Run it on a network you trust.

`mise run media` first (see Test media). Pages play `media/long-h264-eac3.mkv` unless given `src=` (any file
under `www/`, so a local file of your own works too, e.g. `src=mine.mkv`; never commit it). Without `seeks=`, a
page jumps to 10, 20, 5, 25 and 15 min in a file of 28 min or more, and to the same fractions of 28 min in a
shorter one (`ui/test-media.ts`).

Tailscale Serve maps `/` to :47099 and `/ctl` to :47100.

```sh
mise run build
node serve.ts &
node tools/run.ts --name round4 --label "Simulated bad link" --sim \
  "sws/index.html?seg=2" "psvm/index.html?src=media/long-h264-eac3.mkv&arm=current"
```

Follow it at `/run/`; `tail -f runs/events.jsonl` shows every event.

### Desktop rounds

Use desktop rounds to iterate on the player and runner while the phone is free. Install Playwright
WebKit with `pnpm exec playwright install webkit`. Build the committed pages and start an isolated
server with test media:

```sh
mise run build
LAB_PORT=47899 LAB_CTL_PORT=47900 node serve.ts
```

In another terminal:

```sh
LAB_PORT=47899 node tools/run.ts --desktop 5 --sim --name desktop-check --label "Simulated bad link" \
  'sws/index.html?seg=2&exact=1&tail=exact&seeks=777' 'sws/index.html?seg=2&seeks=777'
```

`--desktop` defaults to five independent WebKit contexts, each with its own remote. Use
`--desktop 1` for a serial run. Each remote must be connected and visible and report the current
shell. The runner refills each remote as its test ends. The server applies the simulated link
per response. Desktop and iPhone rounds have separate pools on `/results/`.

Keep iPhone rounds serial. The `--concurrency` flag still controls stacked frames in one remote
for real-link checks. A simulated phone round accepts one slot.

To check the scheduling without the phone, run a second server beside the live one and a fake
remote (`tools/fake-remote.ts`; a page's `fake=` query says how long its test takes, or `fail`/`hang`):

```sh
LAB_PORT=47199 LAB_CTL_PORT=47200 node serve.ts &
LAB_PORT=47199 node tools/fake-remote.ts &
LAB_PORT=47199 node tools/run.ts --name fake3 --concurrency 3 \
  "sws/index.html?fake=20000" "sws/index.html?fake=fail" "sws/index.html?fake=hang" "sws/index.html?fake=16000"
```

`mise run ci` runs every check (Biome, tsc, knip, dependency-cruiser, file length, vitest, gitleaks)
and the build; lefthook runs it before each commit.
