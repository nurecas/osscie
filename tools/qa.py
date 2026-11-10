#!/usr/bin/env python3
"""
Frame-to-frame checks of the 4K double-speed frames as they come in, so that a pop, a jerk or a brightness jump is
caught early. Each new frame is compared with the one before (both seen at 640x360): how much the whole picture
changes, the biggest local change, and the brightness. Prints the frames that stand out from their neighbours.

    python3 tools/qa.py            (incremental: it remembers what it has measured, in the render's folder)
"""
import os, json, numpy as np
from PIL import Image

OUT = '/home/user/film_kit/film/uhd_m12'
STATE = os.path.join(OUT, 'qa_state.json')
S, RENDERED = 2, 1785


def small(r):
    p = os.path.join(OUT, 'frames', f'frame_{S * r:05d}.png')
    if not os.path.exists(p):
        return None
    return np.asarray(Image.open(p).convert('L').reduce(6), np.float32)


def main():
    st = json.load(open(STATE)) if os.path.exists(STATE) else {}
    prev, new = None, 0
    for r in range(RENDERED):
        key = str(r)
        if key in st:
            prev = None
            continue
        cur = small(r)
        if cur is None:
            prev = None
            continue
        if prev is None and r > 0:
            prev = small(r - 1)
        row = {'b': float(cur.mean())}
        if prev is not None:
            lit = (cur + prev) / 2 > 8
            if lit.sum() > 2000 and cur.mean() > 4 and prev.mean() > 4:
                row['d'] = float(np.abs(cur / cur[lit].mean() - prev / prev[lit].mean())[lit].mean())
                row['p'] = float(np.percentile(np.abs(cur - prev), 99.5))
            st[key] = row; new += 1
        prev = cur
    json.dump(st, open(STATE, 'w'))
    rs = sorted(int(k) for k in st)
    flags = []
    for r in rs:
        row = st[str(r)]
        near = [st[str(q)] for q in range(r - 8, r + 9) if q != r and str(q) in st]
        for k, lim, what in (('d', 1.6, 'whole picture'), ('p', 2.0, 'local pop')):
            vals = [q[k] for q in near if k in q]
            if k in row and len(vals) >= 6 and row[k] > lim * max(np.median(vals), 1e-6):
                flags.append(f'{2 * S * r / 60:.2f} s ({what} x{row[k] / np.median(vals):.1f})')
        nb = [st.get(str(r - 1)), st.get(str(r + 1))]
        if all(nb) and min(row['b'], nb[0]['b'], nb[1]['b']) > 6:
            jump = 100 * (np.log(row['b']) - 0.5 * (np.log(nb[0]['b']) + np.log(nb[1]['b'])))
            if abs(jump) > 3:
                flags.append(f'{2 * S * r / 60:.2f} s (brightness {jump:+.1f} %)')
    print(f'qa: {len(rs)} frames measured ({new} new); ' + (('stand out: ' + ', '.join(flags)) if flags else 'nothing stands out'))


if __name__ == '__main__':
    main()
