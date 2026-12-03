# Which formats the iPhone plays, and how (#15)

The question per format: does repackaging alone play it? The worker remuxes every codec into fMP4 HLS and never
transcodes; it assumes AC-3, E-AC-3, Opus and FLAC play natively, untested. The results below are from round formats2.

## The media

`mise run media` builds 60 s of Tears of Steel (CC BY 3.0) in each pair, with the shared recipes
(`tools/media-recipes.ts`; the matrix's own are in `tools/media-formats.ts`) into `www/media/fmt-<video>-<audio>.<mkv|mp4>`
and lists them in `media/manifest.json`. Video codecs each carry AAC; audio codecs each carry H.264 (H.264 with AAC
is the same file on both axes). Matroska has every pair and goes through the Service Worker (current best, two jumps at
20 s and 40 s). MP4 has every pair but Vorbis (ffmpeg's MP4 muxer has no mapping for it) and goes straight to
`<video src>` on `direct/index.html`, with no worker: the comparison.

## The round

```
node tools/formats-round.ts --name NAME --link wifi
uvx --from pymobiledevice3 pymobiledevice3 webinspector cdp --port 9333    # the USB bridge, started once
node tools/media-log.ts runs/NAME.media.jsonl                              # during the round; Ctrl-C after
node tools/formats-report.ts runs/NAME.jsonl --media-log runs/NAME.media.jsonl
```

`tools/formats-round.ts` prints the `tools/run.ts` command it runs (all 21 pages, one at a time on the phone).

## Telling sound from silence

The iPhone's Safari exposes no decoded-audio byte counter, and no browser the lab tests does (formats1 and formats2 read
none), so no verdict uses one. Sound comes from two sources, the first when the round has it:

- Safari's media log (`--media-log`). WebKit prints each `<video>` element's lines with its id. An audio track created
  with its codec named (`addAudioTrack(…) id: 16, mp4a.40.2`) is sound. A `DecodeError`, `FormatError` or "not supported"
  line means Safari's player failed the file, so no sound counts (`ui/formats.ts`, `soundVerdict`).
- The audio track count from the test page (`audioTracks.length`, read once after 2.5 s of play, `ui/decode-sample.ts`).
  It needs no USB: zero tracks is no sound.

The two agree on every row of formats2. Safari drops audio it cannot decode: DTS and TrueHD in MP4 create no audio track,
and the picture plays silently.

| Word | When |
|---|---|
| plays | a first picture, a sound track, and every jump resumed |
| picture only | a first picture and no sound track |
| fails | the video's own error (reason starts `video `) |
| hangs | no first picture; or a jump never resumed after a picture with sound; or the runner's timeout (`No result within`) |
| not run | the runner never started it (`Not run:`), or the test said nothing |

## What the words mean for a format

- Native: the MP4 row on `direct/index.html` is `plays`.
- Repackaging alone: the Matroska row through the Service Worker is `plays`.
- Needs decode, or unsupported: any other word, in either container. Which of the two takes a decoder that exists for
  the browser, which this round does not test.

## Results

Round formats2 (`runs/formats2.jsonl`; media log `tools/fixtures/formats2-media-log.jsonl.gz`, captured from the phone
with its host name replaced). The table is `tools/formats-report.ts`'s output.

Through the worker (Matroska):

- H.264, HEVC, AV1 and VP9 video play; AAC, AC-3, E-AC-3, Opus and FLAC sound tracks are created.
- Vorbis, DTS and TrueHD: decode error, and the whole file fails (no picture either).

Direct (MP4):

- H.264, HEVC and AV1 play; VP9 is not supported.
- AAC, AC-3, E-AC-3, Opus and FLAC sound tracks are created.
- DTS and TrueHD: no audio track, and the picture plays silently.

| File | Verdict | Sound evidence | First picture (ms) | Audio tracks | Muted |
|---|---|---|---|---|---|
| fmt-h264-aac.mkv | plays | Safari's media log | 204 | 1 | yes |
| fmt-hevc-aac.mkv | plays | Safari's media log | 198 | 1 | yes |
| fmt-av1-aac.mkv | plays | Safari's media log | 214 | 1 | yes |
| fmt-vp9-aac.mkv | plays | Safari's media log | 210 | 1 | yes |
| fmt-h264-ac3.mkv | plays | Safari's media log | 219 | 1 | yes |
| fmt-h264-eac3.mkv | plays | Safari's media log | 207 | 1 | yes |
| fmt-h264-opus.mkv | plays | Safari's media log | 206 | 1 | yes |
| fmt-h264-vorbis.mkv | fails (video 3 Media failed to decode) | Safari's media log | ? | ? | ? |
| fmt-h264-flac.mkv | plays | Safari's media log | 245 | 1 | yes |
| fmt-h264-dts.mkv | fails (video 3 Media failed to decode) | Safari's media log | ? | ? | ? |
| fmt-h264-truehd.mkv | fails (video 3 Media failed to decode) | Safari's media log | ? | ? | ? |
| fmt-h264-aac.mp4 | plays | Safari's media log | 180 | 1 | yes |
| fmt-hevc-aac.mp4 | plays | Safari's media log | 170 | 1 | yes |
| fmt-av1-aac.mp4 | plays | Safari's media log | 176 | 1 | yes |
| fmt-vp9-aac.mp4 | fails (video 4 ) | Safari's media log | ? | ? | ? |
| fmt-h264-ac3.mp4 | plays | Safari's media log | 171 | 1 | yes |
| fmt-h264-eac3.mp4 | plays | Safari's media log | 166 | 1 | yes |
| fmt-h264-opus.mp4 | plays | Safari's media log | 159 | 1 | yes |
| fmt-h264-flac.mp4 | plays | Safari's media log | 164 | 1 | yes |
| fmt-h264-dts.mp4 | picture only | Safari's media log | 155 | 0 | yes |
| fmt-h264-truehd.mp4 | picture only | Safari's media log | 184 | 0 | yes |
