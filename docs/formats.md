# Which formats the iPhone plays, and how (#15)

The question per format: does repackaging alone play it? The worker remuxes every codec into fMP4 HLS and never
transcodes; it assumes AC-3, E-AC-3, Opus and FLAC play natively, untested. This page is where the phone's answer
goes. Nothing in the tables below is measured yet: each row names its run when the phone round has been made.

## The media

`mise run media` builds 60 s of Tears of Steel (CC BY 3.0) in each pair, with the shared recipes
(`tools/media-recipes.ts`; the matrix's own are in `tools/media-formats.ts`) into `www/media/fmt-<video>-<audio>.<mkv|mp4>`
and lists them in `media/manifest.json`. Video codecs each carry AAC; audio codecs each carry H.264 (H.264 with AAC
is the same file on both axes). Matroska has every pair and goes through the Service Worker (current best, two jumps at
20 s and 40 s). MP4 has every pair but Vorbis (ffmpeg's MP4 muxer has no mapping for it) and goes straight to
`<video src>` on `direct/index.html`, with no worker: the comparison.

## The round

```
node tools/formats-round.ts --name formats1 --link wifi
node tools/formats-report.ts runs/formats1.jsonl      # the rows below, as Markdown
```

`tools/formats-round.ts` prints the `tools/run.ts` command it runs (all 21 pages, one at a time on the phone).

## Telling sound from silence

Each matrix page's arm id names its file (`sws2xte-chain-src.fmt-hevc-aac.mkv`, `direct-chain-src.fmt-hevc-aac.mp4`), so /compare/ and the results keep the files apart.

A first picture does not say the audio decoded. Each test page reads Safari's `webkitAudioDecodedByteCount`,
`webkitVideoDecodedByteCount` and `audioTracks.length` once, after the first 2.5 s of play, and sends them as a `decode`
event (`ui/decode-sample.ts`). `classify` (`ui/formats.ts`) turns a test into one word:

| Word | When |
|---|---|
| fails | the test failed with the video's own error (reason starts `video `) |
| hangs | the runner's timeout (`No result within`), or nothing decoded and no failure (no first picture within 45 s), or both decoded but a jump never showed a picture or never resumed |
| not run | the runner never started it (`Not run:`), or the test said nothing |
| picture only | a first picture (or video bytes) and no decoded audio bytes |
| sound only | decoded audio bytes and no picture and no decoded video bytes |
| plays | picture and decoded audio bytes, and every jump resumed |
| (any other failure reason) | the page threw: says nothing about the file, so the evidence decides as for a test that did not fail |
| unmeasured | a picture, and the browser has no audio counter, so nothing says whether the sound decoded |

Desktop WebKit under Playwright has neither counter (`formats-desk1`), so its rows read `unmeasured`: the harness
works there, the sound question can only be answered where the counters exist (the iPhone: unconfirmed until its round).
If they are absent on the phone too, the rule needs another source of audio evidence before the round means anything.
The test pages play muted (autoplay needs it); whether Safari decodes audio for a muted element is open: the `decode` event
records `muted`, and `?muted=0` on either page turns the sound on, to compare, if every row reads `picture only`.

## What the words mean for a format

- Native: the MP4 row on `direct/index.html` is `plays`.
- Repackaging alone: the Matroska row through the Service Worker is `plays`.
- Needs decode, or unsupported: the row is anything else in both containers. Which of the two takes a decoder
  that exists for the browser, which this round does not test.

## Desktop screening (harness only)

Run `formats-desk1` (`results/2026-12-03-formats-desk1`; Playwright WebKit 27.2, simulated bad link, 4 remotes, 126 s) took
all 21 pages end to end: events, jumps, decode events and the report all arrived. It is not the iPhone: desktop WebKit's
codecs differ, and it has no decoded-byte counters, so every row it shows a picture for reads `unmeasured`. Its picture
and failure column, for orientation only: a picture for 18 of 21 files; `fmt-h264-vorbis.mkv` failed with "Media failed to
decode" (video error 3); `fmt-h264-dts.mkv` and `fmt-h264-truehd.mkv` hung with no picture. Nothing from it goes in the tables below.

## Results

Rows are empty until the phone round. Run: the round's name (`runs/<name>.jsonl`, `/compare/?data=<name>`).

### Matroska, through the Service Worker

| File | Video | Audio | Page | Verdict | Run |
|---|---|---|---|---|---|
| `fmt-h264-aac.mkv` | H.264 | AAC | sws |  |  |
| `fmt-hevc-aac.mkv` | HEVC | AAC | sws |  |  |
| `fmt-av1-aac.mkv` | AV1 | AAC | sws |  |  |
| `fmt-vp9-aac.mkv` | VP9 | AAC | sws |  |  |
| `fmt-h264-ac3.mkv` | H.264 | AC-3 | sws |  |  |
| `fmt-h264-eac3.mkv` | H.264 | E-AC-3 | sws |  |  |
| `fmt-h264-opus.mkv` | H.264 | Opus | sws |  |  |
| `fmt-h264-vorbis.mkv` | H.264 | Vorbis | sws |  |  |
| `fmt-h264-flac.mkv` | H.264 | FLAC | sws |  |  |
| `fmt-h264-dts.mkv` | H.264 | DTS | sws |  |  |
| `fmt-h264-truehd.mkv` | H.264 | TrueHD | sws |  |  |

### MP4, as it is

| File | Video | Audio | Page | Verdict | Run |
|---|---|---|---|---|---|
| `fmt-h264-aac.mp4` | H.264 | AAC | direct |  |  |
| `fmt-hevc-aac.mp4` | HEVC | AAC | direct |  |  |
| `fmt-av1-aac.mp4` | AV1 | AAC | direct |  |  |
| `fmt-vp9-aac.mp4` | VP9 | AAC | direct |  |  |
| `fmt-h264-ac3.mp4` | H.264 | AC-3 | direct |  |  |
| `fmt-h264-eac3.mp4` | H.264 | E-AC-3 | direct |  |  |
| `fmt-h264-opus.mp4` | H.264 | Opus | direct |  |  |
| `fmt-h264-flac.mp4` | H.264 | FLAC | direct |  |  |
| `fmt-h264-dts.mp4` | H.264 | DTS | direct |  |  |
| `fmt-h264-truehd.mp4` | H.264 | TrueHD | direct |  |  |
