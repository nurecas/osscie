# Pūrṇam 12: quick-look renders

Low-resolution test renders of the Pūrṇam 12 film, made to check the motion before the 4K render.

| File | What it is |
|---|---|
| `purnam12_quicklook_2x.mp4` | Double speed: 58.5 s at 30 fps, 640×360. Moves exactly as the `--speed 2` 4K version would. |
| `purnam12_quicklook_1x.mp4` | Real pace: 1:57 at 15 fps, 640×360 (a little choppy at this frame rate). |

Rendered with `python purnam12_4k.py --preset preview --particles 40000`: 640×360, 15 fps, 40,000 particles
(+15,000 for the close-ups; the 4K uses 1.6 million). Both videos are the same 1,785 frames with the loop's seam
crossfaded in, so both loop seamlessly; the 2× one plays them at 30 fps.
