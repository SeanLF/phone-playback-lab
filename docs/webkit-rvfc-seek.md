# WebKit bug report draft: requestVideoFrameCallback stops after a seek in native HLS

Draft for bugs.webkit.org (component: Media). Issue #29 holds the investigation behind it.

**Not ready to file.** The minimal page below has not yet run on the iPhone, and it does not reproduce the bug in
any desktop engine (results below). The iPhone evidence so far comes from the lab's own player, which differs
from this page (see "How the page differs from the lab"). Run the page on the iPhone first; file only if it
fails there.

**Drawing hides it.** In the lab's rounds diag17 and diag18 (80 jumps), drawing the video onto a canvas on every
animation frame stopped the bug: no callbacks were lost, against about half of tests before. This page draws by
default, which may be why no engine below showed the bug. Run it on the iPhone with `?draw=0` as well, which
judges the picture by the clock instead.

## Title

iOS Safari: requestVideoFrameCallback stops firing after a seek in a native-HLS video while the video keeps
playing

## Summary

On iPhone Safari, after some seeks in a `<video>` playing an fMP4 HLS stream with Safari's own player,
`requestVideoFrameCallback` stops calling back. The video keeps playing. In the lab's player, later seeks in the
same page failed too (diag11), and hiding and showing the video, taking it out of the page and putting it back,
pause then play, and a short seek did not bring callbacks back (the lab's `?nudge=1` rounds, issue #29); this
page tests neither.

## Steps to reproduce

1. Make an fMP4 HLS stream from any long H.264 video (ours: 37 min, 1280×720, 24 fps, E-AC-3 audio, a keyframe
   every 4 s):
   `ffmpeg -i in.mkv -map 0:v:0 -map 0:a:0 -c copy -f hls -hls_time 2 -hls_playlist_type vod -hls_flags independent_segments -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 -hls_segment_filename 'seg-%d.m4s' index.m3u8`
2. Serve it and the page below from any static server.
3. Open `index.html?src=<playlist URL>` in Safari on an iPhone. The page plays the video muted, then seeks to
   35, 70, 20, 90 and 55% of its length (`?seeks=` takes a list of seconds instead).
4. For 3 s after each `seeked` event, the page counts frame callbacks and the changes in a 32×18 canvas the
   video is drawn into on every animation frame, then prints a table and a verdict.

## Expected

After every seek, about one callback per video frame: about 72 in each 3 s window at 24 fps, as in every
desktop run below.

## Actual (iPhone, lab player)

From the lab's rounds on an iPhone with iOS 27.2.1 (issue #29):

- After a failing seek, the video fires `seeking`, `seeked`, `playing` and `canplaythrough`, reports
  `paused=false`, its `buffered` range covers the target and `currentTime` advances 1.00 s per second, but no
  frame callback fires (round diag11, media-event trace).
- The picture is playing: two canvas draws 1 s apart differ after each such seek (round diag14), and a mirror of
  the iPhone's screen showed the film playing two seconds past the target (round diag16).
- The media process keeps displaying frames: its log shows a new decoder session, "Did enqueue first frame" and
  later "enqueued: 49, displayed: 51" for the failing seeks (iPhone syslog during diag11).
- In diag11, all 5 failing tests failed first at the second seek (777 s → 1553 s) and at every later seek.
  Seeking to 1553 s failed in 5 of 6 tests when it came first (diag12). Other files failed at other targets.
- It happens with and without an iframe around the page (diag16: 5 of 6 tests framed, 1 of 6 without).

## The page

`www/rvfc-repro/index.html` and its script, `spikes/rvfc-repro/page.ts` (built unminified into
`www/rvfc-repro/page.js` by `mise run build`; attach the built file). No Service Worker, no library: a plain
`<video src>` with `muted`, `playsinline` and `controls`. One callback chain runs for the whole page, each
callback asking for the next, as the lab does; before each seek the page also asks for one callback of its own
and records whether it fired.

`node tools/rvfc-repro.ts` makes the streams from `www/media/long-h264-eac3.mkv` (`mise run media`), serves them and
the page on 127.0.0.1:47950, and runs the page in a desktop engine (`--engine webkit|chromium|chrome|safari`,
`--stream hls|hls-aac|mp4`, `--runs N`, `--seeks`, `--delay MS` for slow media requests). `--engine none` only
serves, for another device.

## Results on this Mac (2026-12-02)

macOS 27.2.1, Playwright 1.65.2, all headless. Each run: startup plus 5 seeks, 3 s windows. "Stopped" means a
window after a seek with no callbacks while the canvas changed.

| Engine | Stream | Seeks | Runs | Stopped | Log |
|---|---|---|---|---|---|
| Playwright WebKit (Version/27.2) | HLS, E-AC-3 (as the lab) | default | 10 | 0 | `runs/rvfc-repro/webkit-hls.jsonl` |
| Playwright WebKit | HLS, E-AC-3 | 1553, 777, 1553, 777, 1553 | 5 | 0 | `runs/rvfc-repro/webkit-hls-1553-777-1553-777-1553.jsonl` |
| Playwright WebKit | HLS, E-AC-3, 300–450 ms per media request | default | 5 | 0 | `runs/rvfc-repro/webkit-hls-delay300.jsonl` |
| Playwright WebKit | HLS, AAC | default | 5 | 0 | `runs/rvfc-repro/webkit-hls-aac.jsonl` |
| Playwright WebKit | progressive MP4, AAC | default | 5 | 0 | `runs/rvfc-repro/webkit-mp4.jsonl` |
| Playwright Chromium 159 | HLS, AAC | default | 5 | 0 | `runs/rvfc-repro/chromium-hls-aac.jsonl` |
| Playwright Chromium 159 | progressive MP4, AAC | default | 5 | 0 | `runs/rvfc-repro/chromium-mp4.jsonl` |
| Google Chrome 158 | HLS, AAC | default | 5 | 0 | `runs/rvfc-repro/chrome-hls-aac.jsonl` |
| Google Chrome 158 | progressive MP4, AAC | default | 5 | 0 | `runs/rvfc-repro/chrome-mp4.jsonl` |
| Safari 27.2 (safaridriver) | HLS, E-AC-3 | default | 0 (4 attempts, none started) | – | `runs/rvfc-repro/safari-hls.jsonl` (last attempt) |

- All 250 windows after a seek had 58–73 callbacks and 57–73 canvas changes; every one-shot request made before
  a seek fired.
- Chromium and Chrome play HLS natively here but refuse the E-AC-3 stream ("no supported source"), so they ran
  the AAC copy only.
- Safari: `safaridriver -p 47951` started, but every session failed with "Could not create a session: The session
  timed out while connecting to a Safari instance". Safari was already open with the user's windows.
- The startup window shows only 1–3 canvas changes because the default file opens on black; its callbacks are
  normal.

## How the page differs from the lab

- No Service Worker: the lab's playlist and segments come from a worker that remuxes MKV byte ranges; here
  FFmpeg cut them in advance. Segment cuts follow the same rule (first keyframe at or after each 2 s), so they
  should land on the same keyframes (not compared byte by byte), but the bytes inside the fMP4 boxes differ.
- Served from 127.0.0.1 with no delay: seeks finish in 11–45 ms (`seekedMs` in the logs) against hundreds of
  milliseconds on the iPhone over Wi-Fi (jump medians of 267 ms in round base4, with slower outliers). `--delay 300` brings them to 340–910 ms; it still did not stop in WebKit.
- Windows start at `seeked`; the lab's jump timer starts at the seek and waits for a frame near the target.
- The page has no stats overlay, loading ring or report around the video.
- Desktop engines here are headless Playwright builds, not Safari, and none of them is iOS: the iPhone's
  media process and layer hosting are not in the loop.

## Environment (for the report)

- iPhone, iOS 27.2.1, Safari, Wi-Fi.
- Server: any static file server; ours is a small Node server on a Mac.
- Desktop control: macOS 27.2.1, Safari 27.2 (22625.2.8.11.9), Playwright WebKit, Chromium and Chrome as above.
