#!/usr/bin/env python3
"""
One line on the 4K double-speed render: frames done, the time left, and when it should finish (in Kerala, IST).

The time left weighs each frame by how heavy its shot is: how long the 640x360 quick look (the same moments) took
around it, more for the dive and inside the torus, where the fixed renderer blends more lensing tables. The work done
so far, in those weights, against the time it took, gives the rate.
"""
import os, glob, time, datetime, subprocess
import numpy as np

OUT = '/home/user/film_kit/film/uhd_m12'
Q = '/home/user/film_kit/film/quicklook_sd/frames'
S, N = 2, 1785
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))


def weights():
    t = []
    for r in range(N):
        p = f'{Q}/opening_{r:05d}.png' if r < 30 and os.path.exists(f'{Q}/opening_{r:05d}.png') else f'{Q}/frame_{r:05d}.png'
        t.append(os.path.getmtime(p))
    t = np.array(t)
    c = np.array([(t[min(r + 15, N - 1)] - t[max(r - 15, 0)]) / (min(r + 15, N - 1) - max(r - 15, 0)) for r in range(N)])
    c = np.convolve(np.clip(c, 0.2 * np.median(c), 5 * np.median(c)), np.ones(31) / 31, mode='same')
    film_t = 2 * np.arange(N) / 30
    c *= np.where((film_t >= 56) & (film_t < 66), 1.05, 1.0) * np.where((film_t >= 66) & (film_t < 104), 1.09, 1.0)
    return c


def main():
    files = [f'{OUT}/frames/frame_{S * r:05d}.png' for r in range(N)]
    done = np.array([os.path.exists(f) for f in files])
    n = int(done.sum())
    now = time.time()
    hour = sum(1 for f, d in zip(files, done) if d and now - os.path.getmtime(f) < 3600)
    line = f'{n} of {N} frames ({100 * n / N:.1f} %), {hour} in the last hour'
    idx = np.nonzero(done)[0]
    mt = np.array([os.path.getmtime(files[r]) for r in idx])
    order = np.argsort(mt); idx, mt = idx[order], mt[order]
    # the rate from the latest unbroken run of finished frames (after any restart: a gap over 20 minutes), leaving
    # out its first round (the warm-up, and each renderer's first frame building its lensing tables, look slow)
    gaps = np.nonzero(np.diff(mt) > 1200)[0]
    run = slice(gaps[-1] + 1 if len(gaps) else 0, None)
    ri, rt = idx[run][-40:], mt[run][-40:]
    if len(ri) >= 9 and n < N:
        w = weights()
        rate = w[ri[3:]].sum() / max(rt[-1] - rt[2], 1.0)    # weight per second
        heavy = (w.sum() - w[done].sum()) / rate + 900        # + about 15 minutes to make the video at the end
        pace = (rt[-1] - rt[2]) / (len(ri) - 3)               # seconds per frame lately
        steady = (N - n) * pace + 900
        lo, hi = sorted((steady, heavy))
        e1, e2 = (datetime.datetime.fromtimestamp(now + x, IST) for x in (lo, hi))
        hm = lambda s: f'{int(s // 3600)} h {int(s % 3600 // 60):02d}'
        line += (f' | {pace:.0f} s per frame lately | {hm(steady)} left at this pace, {hm(heavy)} if the later shots are as '
                 f'heavy as in the quick look: done between {e1:%a %d %b %H:%M} and {e2:%a %d %b %H:%M} IST')
    elif n < N:
        line += ' | time left: estimating (after the first rounds)'
    for name, pidf in (('render', 'render_x2.pid'), ('backup', 'backup.pid')):
        try:
            os.kill(int(open(f'{OUT}/{pidf}').read()), 0)
        except Exception:
            line += f' | {name} NOT RUNNING'
    segs = len(glob.glob('/home/user/purnam_render_temp/segments/seg_*.mp4'))
    line += f' | {segs} of 60 one-second clips backed up'
    qa = subprocess.run(['nice', '-n', '10', 'python3', '/home/user/purnam_render_temp/tools/qa.py'],
                        capture_output=True, text=True).stdout.strip()
    if 'stand out' in qa:
        line += ' | ' + qa
    print(line)


if __name__ == '__main__':
    main()
