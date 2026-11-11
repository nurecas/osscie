# Soundtrack: Pūrṇam 12, double speed (58.5 s)

| File | What it is |
|---|---|
| `purnam12_x2_soundtrack.m4a` / `.wav` | The score with four sound-design accents on the camera's big moves |
| `purnam12_x2_music_only.m4a` / `.wav` | The score alone |
| `purnam12_x2_take_C_loop.m4a` / `.wav` | Take C (electronic ambient) alone, looped for the film: no accents, no fader ride |
| `source/` | What Runway generated: three takes of the score and five sound effects |

Both mixes are exactly 58.5 s, the length of the 1755-frame double-speed film. Both are 48 kHz stereo at −14 LUFS
with true peaks at or below −2 dBTP. The `.m4a` files are AAC at 320 kbps, for putting into the video; the `.wav`
files are 24-bit masters.

Like the picture, the soundtrack is a loop. The 4 s of music past the film's end are crossfaded into its opening, so
the last sample flows on into the first. The cut sits 1.85 ms before the first frame, where the waveform crosses zero,
so a single play starts without a click.

## The take C loop

Take C never repeats itself, so no stretch of it joins up on its own. The loop is the stretch that joins best: from
25.2 s into the take, with the 8 s after it crossfaded into its opening. That fades A minor into C major (they share
two notes) at the same level on both sides. Its loudest stretch falls on the dive (−14 dB), and it settles to about
−20 dB before the loop point, as the picture returns to the opening view. Take C's own 5 s fade-in is left out, since
it would dip at every loop. It is at −14.2 LUFS (held by the −1 dBTP ceiling), and the cut sits 1.19 ms before the
first frame, at a zero crossing. To rebuild it: `python3 tools/soundtrack.py --take C --preview`.

## Putting it into the 4K video

Put the `.m4a` next to the rendered video and run this in that folder (Windows or Linux). It copies the picture as
it is, with no re-encoding, so it takes a few seconds:

```
ffmpeg -i purnam12_uhd_x2.mp4 -i purnam12_x2_soundtrack.m4a -map 0:v:0 -map 1:a:0 -c copy -movflags +faststart purnam12_uhd_x2_with_sound.mp4
```

For the music-only mix, use `purnam12_x2_music_only.m4a` instead.

## Cue sheet (double-speed time)

| Time | Picture | Sound |
|---|---|---|
| 0:00 | The torus from above | Low organ chord on D; the loop's crossfade from the tail runs through 0:04 |
| 0:06.9 | Flash as the camera rushes into the ring | Bright shimmer (accent); the organ fades out over 2 s |
| 0:08–0:12 | Close-up of the black hole's ring | Hush |
| 0:12.4 | Zoom back out | Full organ and strings come back in (in the score itself) |
| 0:13–0:28 | Down to the side, half a turn round it | Cello theme over organ and strings |
| 0:28.5–0:33.5 | The dive into a whirlpool | Fader ride up 2.5 dB |
| 0:34.3 | Through the whirlpool's eye | Deep, soft boom (accent) |
| 0:34–0:41 | Inside the torus: the bridge | Held at +2.5 dB |
| 0:41–0:46 | Through the bridge into the hole | Ride back down |
| 0:49.9–0:51.9 | Up into the black hole | Sub-bass rumble drawn inward (accent); the score fades to near silence |
| 0:51.9–0:52.7 | Black | Near silence |
| 0:52.9 | The light returns | The score comes back |
| 0:53.7–0:56.5 | Bursting out of the hole | Airy bloom (accent), peaking with the burst at 0:55.7 |
| 0:58.5 | Back at the opening | Loops to 0:00 |

The picture times were measured from the quick look: brightness and motion, frame by frame.

## How it was made

The score is ElevenLabs Music v2.5, run through Runway, take B (organ and strings) of three. It was asked for at 63 s
with this timeline and came back 135 s long. Its first minute follows the timeline closely, so it is cut there. Take A
(tanpura and flute) and take C (electronic ambient) are in `source/`; they followed the timeline less well. The accents
are Runway sound effects. `python3 tools/soundtrack.py --preview` rebuilds both mixes and a quick look with each.
