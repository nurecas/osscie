#!/usr/bin/env python3
"""
Backs up the 4K double-speed render as it goes. Every 30 finished frames (one second of the double-speed film)
become a high-quality 4K video segment, segments/seg_NNN.mp4, committed with a progress note to this repo's
render-4k-x2 branch and pushed. Runs until all 60 segments are pushed; if the render stops, it waits for it.

    python3 tools/backup.py        (from the clone; the render's folder and branch are set below)

The segments are a safety copy and a way to watch progress. The final video is made from the PNG frames.
"""
import os, re, sys, time, glob, shutil, subprocess, datetime

OUT = '/home/user/film_kit/film/uhd_m12'          # the render's folder (film.py --out)
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRANCH = 'render-4k-x2'
S, FPS = 2, 30                                     # --speed 2, played at 30 fps
RENDERED = 1785                                    # (3510 + 60) / 2: the film and its seam's tail, every 2nd frame
SEG = 30                                           # rendered frames per segment: one second of video
NSEG = (RENDERED + SEG - 1) // SEG                 # 60
TRAILER = ('\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n'
           'Claude-Session: https://claude.ai/code/session_01FK95K8ysromwRukqxsNdK1\n')


def frame(r):                                      # rendered frame r is the film's frame 2r
    return os.path.join(OUT, 'frames', f'frame_{S * r:05d}.png')


def git(*a):
    return subprocess.run(['git', '-C', REPO, *a], check=True, capture_output=True, text=True).stdout


def log(msg):
    print(datetime.datetime.now().strftime('%Y-%m-%d %H:%M'), msg, flush=True)


def encode(k, dst):
    rs = range(SEG * k, min(SEG * (k + 1), RENDERED))
    tmp = os.path.join(OUT, f'_seg_{k:03d}')
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    for n, r in enumerate(rs):
        os.symlink(frame(r), os.path.join(tmp, f'{n:02d}.png'))
    part = dst + '.part.mp4'
    subprocess.run(['nice', '-n', '10', 'ffmpeg', '-y', '-loglevel', 'error', '-framerate', str(FPS),
                    '-i', os.path.join(tmp, '%02d.png'), '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
                    '-c:v', 'libx264', '-preset', 'medium', '-crf', '12', '-maxrate', '200M', '-bufsize', '400M',
                    '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
                    '-color_range', 'tv', '-threads', '2', '-movflags', '+faststart', part], check=True)
    os.replace(part, dst)
    shutil.rmtree(tmp)


def progress_note():
    line = ''
    try:
        for l in open(os.path.join(OUT, 'log_x2.txt'), encoding='utf-8', errors='replace'):
            if l.startswith('frames '):
                line = l.strip()
    except OSError:
        pass
    done = sum(os.path.exists(frame(r)) for r in range(RENDERED))
    segs = len(glob.glob(os.path.join(REPO, 'segments', 'seg_*.mp4')))
    with open(os.path.join(REPO, 'progress.md'), 'w') as fh:
        fh.write(f'# 4K double-speed render: progress\n\n'
                 f'- Updated: {datetime.datetime.now(datetime.timezone.utc):%Y-%m-%d %H:%M} UTC\n'
                 f'- Frames done: {done} of {RENDERED} ({100 * done / RENDERED:.1f} %)\n'
                 f'- Segments backed up: {segs} of {NSEG} (one second of the double-speed video each)\n'
                 f'- Renderer: `{line}`\n')


def ahead():
    try:
        return int(git('rev-list', '--count', f'origin/{BRANCH}..{BRANCH}').strip())
    except subprocess.CalledProcessError:
        return 1                                   # the branch is not on GitHub yet


def push():
    for wait in (0, 2, 4, 8, 16):
        time.sleep(wait)
        try:
            git('push', '-q', '-u', 'origin', BRANCH)
            return True
        except subprocess.CalledProcessError as e:
            log(f'push failed: {e.stderr.strip()[-200:]}')
    return False


def main():
    os.makedirs(os.path.join(REPO, 'segments'), exist_ok=True)
    while True:
        for k in range(NSEG):
            dst = os.path.join(REPO, 'segments', f'seg_{k:03d}.mp4')
            rs = range(SEG * k, min(SEG * (k + 1), RENDERED))
            if os.path.exists(dst) or not all(os.path.exists(frame(r)) for r in rs):
                continue
            try:
                encode(k, dst)
                progress_note()
                git('add', dst, os.path.join(REPO, 'progress.md'))
                git('commit', '-q', '-m', f'Back up 4K double-speed segment {k + 1} of {NSEG}' + TRAILER)
                log(f'segment {k + 1}/{NSEG}: {os.path.getsize(dst) / 1e6:.1f} MB')
            except (subprocess.CalledProcessError, OSError) as e:
                log(f'segment {k + 1} failed: {e}')
                break
        if ahead():
            push()
        if len(glob.glob(os.path.join(REPO, 'segments', 'seg_*.mp4'))) == NSEG and not ahead():
            log('all segments backed up')
            return
        time.sleep(300)


if __name__ == '__main__':
    main()
