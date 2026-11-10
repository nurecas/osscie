Pūrṇam: the film, rendered the original way (Python)
====================================================
Windows: start with README_WINDOWS.txt (the kernel comes ready-built, no compiler needed).

Copy these seven files to the computer that will render, all in one folder:
  purnam12_4k.py  film.py  field2.py  flowkernel2.c  filmrender.py  lens.py  pr.py
(film_kit.zip in this folder holds exactly these.)

1. Install:   Python 3.9 or newer, then:  pip install numpy scipy pillow
              ffmpeg on the PATH (for the video at the end)
              a C compiler: Linux has gcc; macOS: xcode-select --install;
              Windows: MinGW-w64 gcc (e.g. via MSYS2: pacman -S mingw-w64-ucrt-x86_64-gcc, then add its bin
              folder to the PATH), or Visual Studio's cl.
              Without a compiler it still runs, in numpy, but the flow is about ten times slower: days, not hours.

2. Look first (about 15 minutes):   python purnam12_4k.py --preset preview --sketch 30
   -> film/preview_m12/sketch.jpg: 30 moments of the film, each from its own short run.

3. Render the 4K loop of purnam12.html:   python purnam12_4k.py
   (the same as: python film.py --m 12 --preset uhd --stretch 1)
   It prints frames done / left, seconds per frame and the estimated time left. Stop it any time and run
   the same command again: finished frames are kept and the flow restarts from its last checkpoint.
   When every frame is done it crossfades the loop's seam and makes film/uhd_m12/purnam12_uhd.mp4 with ffmpeg.

   Renderer processes: by default, cores - 1, capped so they fit in free memory (about 2.6 GB each at 4K).
   Set them with --workers N.

   Other versions: python film.py (seven threads, purnam.html); --preset hd for 1920x1080;
   --stretch 1.732 for the tall egg.

The video: 3840x2160, 30 fps, 117 s (1:57), H.264, a loop. It renders 2 s past its end (the camera repeating the
opening) and crossfades them into its first 2 s; the first frames as rendered are kept as frames/opening_*.png.
If you re-render any of the first 60 frames, delete those files first.

Time: not yet measured for this direction. The old 72 s film took about 3 minutes per 4K frame in one process on
an M1 MacBook Air, plus about 10 s of flow per frame; a 16-core machine with 40 GB free did its 2160 frames in
roughly 6-8 hours. This one has 3570 frames, and the shots inside the torus bend every point by the central hole
as well. On a 24-core machine with 64 GB, expect roughly 12-18 hours; 1920x1080 takes about a third of that.
The script's own estimate, after the first 20 or so frames, is the one to trust.
