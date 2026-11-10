#!/usr/bin/env python3
"""
Pūrṇam 12, the full loop at 4K: the film of purnam12.html (twelve threads each way, the round torus, the original
neck). 3840x2160 at 30 fps, 117 s (1:57), a seamless loop.

    python purnam12_4k.py                                 render it all; stop it any time and run it again to go on
    python purnam12_4k.py --workers 16                    more renderer processes, if memory allows
    python purnam12_4k.py --preset preview --sketch 30    a quick look at the direction first
    python purnam12_4k.py --speed 2                       twice as fast: a 58.5 s video in about half the time
                                                          (purnam12_uhd_x2.mp4; run without --speed later for the rest)

It is film.py with these settings (any film.py option given here wins). Progress, the time left, checkpoints, the
loop's seam and the video are film.py's. The frames go to film/uhd_m12/frames, the video to
film/uhd_m12/purnam12_uhd.mp4.
"""
import sys
import film

DEFAULTS = ['--m', '12', '--preset', 'uhd', '--stretch', '1']

if __name__ == '__main__':
    given = {a.split('=')[0] for a in sys.argv[1:] if a.startswith('--')}
    args = []
    for i in range(0, len(DEFAULTS), 2):
        if DEFAULTS[i] not in given:
            args += DEFAULTS[i:i + 2]
    sys.argv = [sys.argv[0]] + args + sys.argv[1:]
    film.main()
