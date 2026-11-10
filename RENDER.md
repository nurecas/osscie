# Pūrṇam 12 in 4K at double speed (rendering)

Rendered in a Claude Code cloud session with `python3 purnam12_4k.py --speed 2` (the code is in `kit/`):
3840×2160 at 30 fps, 1.6 million particles (+600,000 for the close-ups), twelve threads, the round torus. Every 2nd
frame of the film, 1,785 frames, a 58.5 s seamless loop.

- `progress.md`: how far the render is.
- `segments/seg_NNN.mp4`: a safety copy made as it goes, one second of the double-speed video each (4K, CRF 12,
  visually lossless). The final video is made from the original PNG frames and is added here when the render is done.
- `tools/backup.py`: makes and pushes the segments. `tools/qa.py`: checks every new frame against the one before, for
  pops and brightness jumps. `tools/restore.py`: if the cloud machine is ever lost, turns the segments back into
  frames so the render can carry on after them.

## Made smooth for this render

Found by stepping the camera through every frame of the double-speed film and by measuring frame-to-frame changes in
the 640×360 quick look, then fixed in `kit/`:

- **The camera, 66 s.** The dive follows the rolling whirlpool, and the move through its eye started from a dead stop:
  the picture went from 20 px per frame to 0.4 in one frame. The dive's motion is now carried on and eased to rest
  over 2 s.
- **The camera, 38 and 56 s.** The rise and fall of the half turn round the egg started and ended at full speed (a
  kink). Now eased in and out; the same 6° at its height.
- **The depth cue, 88 s.** It stepped from 1.2 to 1.0 in one frame; now eased over 86–90 s.
- **The central black hole's bending.** Its table was for distances 2.5 % apart; with the camera in its throat the
  images jumped by up to hundreds of pixels at each step (seen at 86.8 and 89.2 s). Now an exact table every frame.
- **The whirlpools' and eddies' bending.** Tables 18 % apart made nearby eddies twitch by up to tens of px at each
  step. Within 290 masses of the camera their direct images now blend the two nearest tables, so they move smoothly;
  farther out a step moves them under 1.4 px at 4K (99 % of points), and the images round the far side under 0.3 px
  at any distance, so those keep the nearest table. (The old jump at 400 masses, to one far table, is gone.)
- **The switch to exact bending near the centre** (60 masses) is now a crossfade between 52 and 68.
- **Trails** near the length at which they are cut (streaks at the lens) now fade out instead of vanishing.

Checked: the camera audit finds no sudden changes left; with the particles held still and the camera stepped across
86.8 and 89.2 s, the biggest frame-to-frame change fell from 1.7× and 2.2× the usual to 1.1×; the look of a frame is
unchanged (the same shapes; fine shifts where the old tables were off).
