#!/usr/bin/env python3
"""The double-speed film's soundtrack, built from the score and sound effects generated on Runway (soundtrack/source).

The score is take B (organ and strings). It was asked for at 63 s and came back 135 s long, but its first minute follows
the film's timeline: hushed for the close-up of the ring (8-12 s), the full ensemble back on the zoom-out (12.35 s),
fading into near silence as the picture goes black (51.9 s) and back as the light returns (52.9 s). So it is cut there.

Like the picture, the soundtrack is a loop: the 4 s of music past the film's end (58.5 s) are crossfaded into its
opening, so the last sample flows on into the first. Four sound-design accents land on the camera's big moves, at
times measured from the quick look (purnam12_quicklook_2x.mp4). Each mix is normalised to -14 LUFS, true peak <= -1 dBTP.

  python3 tools/soundtrack.py              # soundtrack/purnam12_x2_soundtrack.{wav,m4a} and ..._music_only.{wav,m4a}
  python3 tools/soundtrack.py --take C     # soundtrack/purnam12_x2_take_C_loop.{wav,m4a}: take C alone, looped
  python3 tools/soundtrack.py --preview    # also the quick look with each mix, in soundtrack/preview/
"""
import argparse, os, re, subprocess
import numpy as np

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC, OUT = os.path.join(REPO, 'soundtrack', 'source'), os.path.join(REPO, 'soundtrack')
SR = 48000
FILM = 58.5                                   # 1755 frames at 30 fps
FADE = 4.0                                    # the loop's crossfade
N, L = int(round(FILM * SR)), int(round(FADE * SR))
TARGET_LUFS, CEILING_DBTP = -14.0, -1.0

# file, which point of it lands on the film time ('peak': its loudest 50 ms; 'end': where it has fallen 20 dB below
# its peak), the film time (s), its peak level against the music around that time (dB), its fade-in (s)
ACCENTS = [
    ('sfx_zoomin.mp3', 'peak', 6.90, -9.0, 0.15),     # the rush into the ring: on its flash
    ('sfx_eye.mp3',    'peak', 34.27, -3.0, 0.10),    # through the whirlpool's eye, into the torus
    ('sfx_hole.mp3',   'end',  51.90, -4.0, 0.80),    # up into the black hole: gone as the picture goes black
    ('sfx_bloom.mp3',  'peak', 55.73, -7.0, 0.05),    # the light bursting back out of the hole
]

# a slow fader ride on the score, (film time s, dB), eased between the points: the score is evenly loud, so lift it
# for the dive and the bright inside of the torus; 0 dB at both ends, so the loop's seam is untouched
RIDE = [(0.0, 0.0), (28.5, 0.0), (33.5, 2.5), (41.0, 2.5), (46.0, 0.0), (FILM, 0.0)]


def decode(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).astype(np.float64)


def env_db(x, hop=0.05):
    """the level in dB of each 50 ms"""
    m = (x ** 2).mean(1); h = int(hop * SR); n = len(m) // h
    return 10 * np.log10(m[:n * h].reshape(n, h).mean(1) + 1e-12)


def level_db(x, t0, t1):
    s = x[int(t0 * SR):int(t1 * SR)]
    return 10 * np.log10((s ** 2).mean() + 1e-12)


def ramp(n):
    """raised cosine from 0 to 1 over n samples"""
    return 0.5 - 0.5 * np.cos(np.pi * (np.arange(n) + 0.5) / n)


def music(name='take_B.mp3', start=0.0, fade=FADE, ride=RIDE):
    """58.5 s of a take from `start`, its following `fade` seconds crossfaded into its opening"""
    a = decode(os.path.join(SRC, name))[int(round(start * SR)):]
    k = int(round(fade * SR))
    assert len(a) >= N + k, 'the take is shorter than the film plus the crossfade'
    out = a[:N].copy()
    x = (np.arange(k) + 0.5) / k                          # equal power: the two are different, uncorrelated sounds
    out[:k] = a[:k] * np.sin(0.5 * np.pi * x)[:, None] + a[N:N + k] * np.cos(0.5 * np.pi * x)[:, None]
    if not ride:
        return out
    t = np.arange(N) / SR; db = np.zeros(N)
    for (t0, g0), (t1, g1) in zip(ride, ride[1:]):
        i = (t >= t0) & (t < t1)
        db[i] = g0 + (g1 - g0) * (0.5 - 0.5 * np.cos(np.pi * (t[i] - t0) / (t1 - t0)))
    return out * (10 ** (db / 20))[:, None]


# take C (electronic ambient), music only. It never repeats itself, so no stretch of it joins up on its own; this is
# the join that suits the loop best: A minor in the music past the end fading over 8 s into C major at the start
# (they share two notes), the same level on both sides, and its loudest stretch on the dive.
TAKE_C_START, TAKE_C_FADE = 25.2, 8.0


def accents(mus):
    mix = np.zeros_like(mus)
    for name, how, at, rel, fade_in in ACCENTS:
        s = decode(os.path.join(SRC, name)); e = env_db(s); k = int(e.argmax())
        if how == 'peak':
            anchor = (k + 0.5) * 0.05
            ref = level_db(mus, at - 0.5, at + 0.5)
        else:
            k_end = k + int(np.argmax(e[k:] < e[k] - 20.0))
            anchor = (k_end + 0.5) * 0.05
            ref = level_db(mus, at - 2.0, at - 1.0)       # the music before it fades with the picture
        g = 10 ** ((ref + rel - e[k]) / 20)
        s = s * g
        s[:int(fade_in * SR)] *= ramp(int(fade_in * SR))[:, None]
        s[-int(0.05 * SR):] *= ramp(int(0.05 * SR))[::-1, None]
        i0 = int(round((at - anchor) * SR))
        j0, j1 = max(i0, 0), min(i0 + len(s), N)
        mix[j0:j1] += s[j0 - i0:j1 - i0]
        print(f'  {name:15s} {at:6.2f} s ({how}), starts {i0 / SR:6.2f} s, {20 * np.log10(g):+.1f} dB')
    return mus + mix


def seam_offset(x, w=96):
    """where the loop's first sample is taken: within 2 ms of the film's first frame, where both channels are nearest
    zero, so that a single play starts without a click. The loop itself is seamless wherever it is cut."""
    k = np.arange(-w, w + 1)
    return int(k[np.argmin(np.abs(x[k % len(x)]).max(1))])


def loudness(path):
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', path, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
                       capture_output=True, text=True).stderr
    summary = r[r.rfind('Summary:'):]
    lufs = float(re.search(r'I:\s+(-?[\d.]+) LUFS', summary).group(1))
    tp = float(re.search(r'Peak:\s+(-?[\d.]+|-inf) dBFS', summary).group(1))
    return lufs, tp


def write(x, stem):
    raw = os.path.join(OUT, stem + '.f32')
    x.astype('<f4').tofile(raw)
    pcm = ['-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', raw]
    tmp = os.path.join(OUT, stem + '.measure.wav')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *pcm, '-c:a', 'pcm_f32le', tmp], check=True)
    lufs, tp = loudness(tmp)
    gain = min(TARGET_LUFS - lufs, CEILING_DBTP - tp)
    os.remove(tmp)
    vol = ['-af', f'volume={gain:.3f}dB']
    wav, m4a = os.path.join(OUT, stem + '.wav'), os.path.join(OUT, stem + '.m4a')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *pcm, *vol, '-c:a', 'pcm_s24le', wav], check=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *pcm, *vol, '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart', m4a],
                   check=True)
    os.remove(raw)
    lufs2, tp2 = loudness(wav)
    print(f'{stem}: {len(x) / SR:.3f} s, {lufs:.1f} LUFS -> {lufs2:.1f} LUFS, true peak {tp2:.1f} dBTP')
    return m4a


def preview(m4a, stem):
    os.makedirs(os.path.join(OUT, 'preview'), exist_ok=True)
    mp4 = os.path.join(OUT, 'preview', stem + '_quicklook.mp4')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', os.path.join(REPO, 'purnam12_quicklook_2x.mp4'), '-i', m4a,
                    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libx264', '-preset', 'slow', '-crf', '21',
                    '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
                    '-color_range', 'tv', '-c:a', 'copy', '-movflags', '+faststart', mp4], check=True)
    print(f'  preview: {mp4} ({os.path.getsize(mp4) / 1e6:.1f} MB)')


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--preview', action='store_true', help='also make the quick look with each mix')
    ap.add_argument('--take', choices=['B', 'C'], default='B',
                    help='B: organ and strings, with and without the accents (default); C: electronic ambient, music only')
    a = ap.parse_args()
    if a.take == 'C':
        mus = music('take_C.mp3', TAKE_C_START, TAKE_C_FADE, ride=None)
        mixes = [(mus, 'purnam12_x2_take_C_loop')]
    else:
        mus = music()
        print('sound-design accents:')
        mixes = [(accents(mus), 'purnam12_x2_soundtrack'), (mus, 'purnam12_x2_music_only')]
    d = seam_offset(mus)
    print(f'loop cut {1000 * d / SR:+.2f} ms from the first frame, where the first sample is {np.abs(mus[d % N]).max():.5f}')
    for x, stem in ((np.roll(x, -d, 0), stem) for x, stem in mixes):
        m4a = write(x, stem)
        if a.preview:
            preview(m4a, stem)


if __name__ == '__main__':
    main()
