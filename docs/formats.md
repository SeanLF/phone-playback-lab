# Which formats the iPhone plays, and how (#15)

The question per format: does repackaging alone play it? The worker remuxes every codec into fMP4 HLS and never
transcodes; it assumes AC-3, E-AC-3, Opus and FLAC play natively, untested. The results below are from round
formats2; the picture and sound columns come from that round's events and Safari's media log.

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

The iPhone's Safari exposes no decoded-audio counters: in rounds formats1 and formats2 every row's audio bytes are
`?`. The evidence is Safari's own media log, which `tools/media-log.ts` captures over USB. Each `<video>` element's
lines carry its id; `soundVerdict` (`ui/formats.ts`) reads two kinds of them. An audio track created with its codec
named (`addAudioTrack(…) id: 16, mp4a.40.2`) is sound. A `DecodeError`, a `FormatError` or "not supported" is a failure.

Safari drops audio it cannot decode: DTS and TrueHD in MP4 create no audio track, and the picture plays silently.
Players map to the round's tests by order, one player per test; if the counts differ, the report maps nothing and says so.

## What the words mean for a format

- Native: the MP4 row on `direct/index.html` is `plays`.
- Repackaging alone: the Matroska row through the Service Worker is `plays`.
- Needs decode, or unsupported: the row is anything else in both containers. Which of the two takes a decoder
  that exists for the browser, which this round does not test.

## Results

Round formats2 (`runs/formats2.jsonl`; media log `tools/fixtures/formats2-media-log.jsonl.gz`, captured from the phone
and stripped of its host name). The table is `tools/formats-report.ts`'s output.

Through the worker (Matroska):

- H.264, HEVC, AV1 and VP9 video play; AAC, AC-3, E-AC-3, Opus and FLAC sound tracks are created.
- Vorbis, DTS and TrueHD: decode error, and the whole file fails (no picture either).

Direct (MP4):

- H.264, HEVC and AV1 play; VP9 is not supported.
- AAC, AC-3, E-AC-3, Opus and FLAC sound tracks are created.
- DTS and TrueHD: no audio track, and the picture plays silently.

| File | Verdict | First picture (ms) | Audio bytes | Video bytes | Audio tracks | Muted | Sound (Safari's player) |
|---|---|---|---|---|---|---|---|
| fmt-h264-aac.mkv | unmeasured | 204 | ? | ? | 1 | yes | sound |
| fmt-hevc-aac.mkv | unmeasured | 198 | ? | ? | 1 | yes | sound |
| fmt-av1-aac.mkv | unmeasured | 214 | ? | ? | 1 | yes | sound |
| fmt-vp9-aac.mkv | unmeasured | 210 | ? | ? | 1 | yes | sound |
| fmt-h264-ac3.mkv | unmeasured | 219 | ? | ? | 1 | yes | sound |
| fmt-h264-eac3.mkv | unmeasured | 207 | ? | ? | 1 | yes | sound |
| fmt-h264-opus.mkv | unmeasured | 206 | ? | ? | 1 | yes | sound |
| fmt-h264-vorbis.mkv | fails (video 3 Media failed to decode) | ? | ? | ? | ? | ? | fails |
| fmt-h264-flac.mkv | unmeasured | 245 | ? | ? | 1 | yes | sound |
| fmt-h264-dts.mkv | fails (video 3 Media failed to decode) | ? | ? | ? | ? | ? | fails |
| fmt-h264-truehd.mkv | fails (video 3 Media failed to decode) | ? | ? | ? | ? | ? | fails |
| fmt-h264-aac.mp4 | unmeasured | 180 | ? | ? | 1 | yes | sound |
| fmt-hevc-aac.mp4 | unmeasured | 170 | ? | ? | 1 | yes | sound |
| fmt-av1-aac.mp4 | unmeasured | 176 | ? | ? | 1 | yes | sound |
| fmt-vp9-aac.mp4 | fails (video 4 ) | ? | ? | ? | ? | ? | fails |
| fmt-h264-ac3.mp4 | unmeasured | 171 | ? | ? | 1 | yes | sound |
| fmt-h264-eac3.mp4 | unmeasured | 166 | ? | ? | 1 | yes | sound |
| fmt-h264-opus.mp4 | unmeasured | 159 | ? | ? | 1 | yes | sound |
| fmt-h264-flac.mp4 | unmeasured | 164 | ? | ? | 1 | yes | sound |
| fmt-h264-dts.mp4 | unmeasured | 155 | ? | ? | 0 | yes | no sound track |
| fmt-h264-truehd.mp4 | unmeasured | 184 | ? | ? | 0 | yes | no sound track |
