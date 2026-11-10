# Pūrṇam 12 in 4K at double speed (rendering)

Rendered in a Claude Code cloud session with `python3 purnam12_4k.py --speed 2` (the code is in `kit/`):
3840×2160 at 30 fps, 1.6 million particles (+600,000 for the close-ups), twelve threads, the round torus. Every 2nd
frame of the film, 1,785 frames, a 58.5 s seamless loop.

- `progress.md`: how far the render is.
- `segments/seg_NNN.mp4`: a safety copy made as it goes, one second of the double-speed video each (4K, CRF 12,
  visually lossless). The final video is made from the original PNG frames and is added here when the render is done.
- `tools/backup.py`: makes and pushes the segments. `tools/restore.py`: if the cloud machine is ever lost, turns the
  segments back into frames so the render can carry on after them.
