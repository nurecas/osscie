#!/usr/bin/env python3
"""
If the cloud machine is ever lost: turns the backed-up segments back into the render's frames, so that
`python3 purnam12_4k.py --speed 2 --out <folder>` carries on after them (it replays the flow from the start up to the
first missing frame, then renders the rest).

    python3 tools/restore.py /home/user/film_kit/film/uhd_m12
"""
import os, sys, glob, shutil, subprocess, tempfile

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S, SEG = 2, 30
out = sys.argv[1] if len(sys.argv) > 1 else '/home/user/film_kit/film/uhd_m12'
os.makedirs(os.path.join(out, 'frames'), exist_ok=True)
for seg in sorted(glob.glob(os.path.join(REPO, 'segments', 'seg_*.mp4'))):
    k = int(os.path.basename(seg)[4:7])
    tmp = tempfile.mkdtemp()
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', seg, '-vf', 'scale=in_color_matrix=bt709:in_range=tv',
                    '-pix_fmt', 'rgb24', os.path.join(tmp, '%02d.png')], check=True)
    for n, p in enumerate(sorted(glob.glob(os.path.join(tmp, '*.png')))):
        dst = os.path.join(out, 'frames', f'frame_{S * (SEG * k + n):05d}.png')
        if not os.path.exists(dst):
            shutil.move(p, dst)
    shutil.rmtree(tmp)
    print('restored', os.path.basename(seg))
