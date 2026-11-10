#!/usr/bin/env python3
"""
Pūrṇam, the film, rendered the original way: every particle's trail drawn as a curve, its light bent exactly by the
black holes (the central one, one in every whirlpool, one in every eddy), as in the stills.

    python film.py                     4K, 3840x2160 at 30 fps, 117 s (3510 frames, and 60 more for the loop's seam),
                                       seven threads. All cores.
    python film.py --m 12              the same with twelve threads each way (its own folder and video)
    python film.py --preset hd         1920x1080 at 30 fps
    python film.py --preset preview    640x360 at 15 fps, for a quick look at the direction
    python film.py --every 30          only every 30th frame, as a contact sheet (sheet.jpg)
    python film.py --workers 12        renderer processes (default: cores - 1, capped by memory, see below)
    python film.py --frames 600:900    only these frames
    python film.py --speed 2           twice as fast: every 2nd frame, a 58.5 s video, in about half the time
                                       (the full film's own frames: run again without --speed to fill in the rest)
    python film.py --encode-only       make the video from the frames already on disk

It prints frames done and frames left, the seconds per frame and the estimated time left as it goes. Frames
already on disk are skipped, and the flow is restarted from its last checkpoint, so it can be stopped and run
again. Memory: each renderer process needs about 1.5 GB at 4K, and each frame in flight needs about 0.9 GB for
the particle trails.

Needs Python 3.9+, numpy, scipy and Pillow (pip install numpy scipy pillow), and ffmpeg on the PATH for the video.
Without ffmpeg the frames are kept and the command to run is printed. A C compiler (cc, gcc, clang or MSVC's cl)
makes the flow about ten times faster; without one it runs in numpy, which is correct but slow.

The direction, 117 s, a loop:
   0-10  The eye. From straight above: the whole, its black hole the pupil, whirlpools rolling.
  10-21  Into the ring. The aim moves to the edge of the black hole's shadow and the lens closes to 2.4°: the photon
         ring, where everything appears again in bands, each about 23 times thinner than the last.
  21-28  Back out.
  28-38  Down to the side, and closer: the egg, its hole, and the bridge (the inner wall through the hole) with its eyes.
  38-56  Round it, half a turn, as the whirlpools roll through the hole and out over the rim.
  56-66  Into one whirlpool: its own black hole, and the eddies on its rim (seven, or twelve), each with its own.
  66-72  Through its eye, past its black hole, into the torus.
  72-82  Inside: the bridge from within, its eyes rolling down through the hole, the central black hole behind them.
  82-88  Through the bridge, below the neck, into the hole: the bridge across it.
  88-100 Slowly up: the neck and the bridge close overhead like a muqarnas vault, the black hole at its crown.
 100-105 Up into the black hole, until all is dark.
 105-117 Out of the pupil, up through the hole, back to the eye: the first frame. The flow's lattice has come round
         exactly (the threads' turning is set for it), and the last two seconds rendered past the end are crossfaded
         into the first two, so the film loops without a seam.
"""
import os, sys, time, argparse, json, math, shutil, subprocess, glob
for _v in ('OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'VECLIB_MAXIMUM_THREADS', 'NUMEXPR_NUM_THREADS'):
    os.environ.setdefault(_v, '1')        # the renderers run one per core; keep their numpy single-threaded
# The flow's threads (OpenMP, in the compiled kernel) share the cores with the renderers. Waiting for each other they
# would spin, taking the renderers' time (with three renderers on four cores the flow used 1.5 cores, needing 0.6).
os.environ.setdefault('OMP_WAIT_POLICY', 'PASSIVE')
import multiprocessing as mp
from multiprocessing import shared_memory
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

PRESETS = {
    'preview': dict(W=640, H=360, fps=15, n=160_000, nf=60_000, trail=24),
    'hd':      dict(W=1920, H=1080, fps=30, n=900_000, nf=300_000, trail=32),
    'uhd':     dict(W=3840, H=2160, fps=30, n=1_600_000, nf=600_000, trail=32),
}
DURATION = 117.0           # the loop's length
OVERLAP = 2.0              # rendered past the end, crossfaded into the opening: the loop's seam
SIM_RATE = 1.08            # flow time per second of film (as the live piece)
STEP = 0.0045              # the flow's step: the smallest eddies turn in about 0.04
WARM = 2.0                 # flow time run before the first frame, so the whirlpools have formed
LIFE, LIFE_FOCUS, JITTER = 1.7, 1.0, 0.22
M_THREADS = 7

# ── the direction ───────────────────────────────────────────────────────────
def clamp01(x): return min(1.0, max(0.0, x))
def ease(x): x = clamp01(x); return x * x * (3 - 2 * x)
def ease2(x): x = clamp01(x); return 4 * x ** 3 if x < 0.5 else 1 - (-2 * x + 2) ** 3 / 2
def lerp(a, b, s): return a + (b - a) * s
def unit(v): v = np.asarray(v, float); return v / np.linalg.norm(v)
def rotate(v, axis, ang):
    axis = unit(axis); v = np.asarray(v, float)
    return v * math.cos(ang) + np.cross(axis, v) * math.sin(ang) + axis * np.dot(axis, v) * (1 - math.cos(ang))
Z = np.array([0.0, 0.0, 1.0])


def loop_alpha_speed(m, T=None):
    """the threads' counter-rotation, set (within a percent of the live piece's 0.10) so that over the film the gaps
    come round exactly to a lattice place: the last frame's flow then matches the first's"""
    T = DURATION if T is None else T
    per = 2 * math.pi / m
    k = max(1, round(0.10 * T * SIM_RATE / per))
    return k * per / (T * SIM_RATE)


def ramp(t, t0, t1, r):
    """0 to 1 across [t0, t1] at a constant pace, easing in and out over r seconds at each end."""
    T = t1 - t0
    if t <= t0: return 0.0
    if t >= t1: return 1.0
    v = 1.0 / (T - r)                               # top speed, so the whole move covers 1
    x = t - t0
    if x < r: return 0.5 * v * x * x / r
    if x > T - r: y = T - x; return 1 - 0.5 * v * y * y / r
    return 0.5 * v * r + v * (x - r)


def orbit(az, el, dist, target=(0, 0, 0)):
    a, e = math.radians(az), math.radians(el)
    eye = np.asarray(target, float) + dist * np.array([math.cos(e) * math.cos(a), math.cos(e) * math.sin(a), math.sin(e)])
    polar = clamp01((abs(el) - 70) / 18)
    over = np.array([-math.cos(a), -math.sin(a), 0.0]) * (1 if el >= 0 else -1)
    up = unit(lerp(np.array([0, 0, 1.0]), over, polar))
    return eye, up


class Direction:
    T_PASS = 69.0                 # through the whirlpool's eye, into the torus

    def __init__(self, F, fps):
        self.F, self.fps = F, fps
        M0 = F.hole0 / (F.C + 1) / (3 * math.sqrt(3))
        d = 3.6
        th = math.asin(3 * math.sqrt(3) * M0 * math.sqrt(1 - 2 * M0 / d) / d)       # the shadow's angular radius
        over = np.array([-math.cos(math.radians(-84)), -math.sin(math.radians(-84)), 0.0])
        self.edge = over * d * math.tan(th * 1.025)                                   # aim: just outside its top edge
        # the whirlpool to dive into: when the dive lands (63 s) it faces the camera's last turntable position
        # from the upper, outer side of the torus; the bigger the better
        t_land = 63.0
        alpha = F.alpha(WARM + t_land * SIM_RATE)
        c, n, ta, tb, rr, u, v = F.sites(alpha)
        q = np.stack([np.cos(u), np.sin(u), 0 * u], 1) * (F.C / (F.C ** 2 - 1))
        nout = n * np.sign(np.einsum('ij,ij->i', c - q, n))[:, None]
        cam_dir = unit(orbit(120, 18, 2.9)[0])
        score = nout @ cam_dir + 0.6 * rr / rr.max() - 2.0 * (nout[:, 2] < 0.15)
        self.j = int(np.argmax(score))
        print(f'  the dive: whirlpool {self.j} (ring {rr[self.j]:.3f})', flush=True)
        # inside: through the whirlpool's eye beside its black hole, to the tube's centre line below it; then across
        # to the bridge, and through it into the hole, below the neck, on the same side
        c, n, ta, tb, rr, u, v = (x[self.j] for x in F.sites(F.alpha(WARM + self.T_PASS * SIM_RATE)))
        self.pass_pt = c + unit(ta) * 0.75 * rr
        self.u_pass = float(u)
        self.uh = np.array([math.cos(u), math.sin(u), 0.0])
        self.th = np.array([-math.sin(u), math.cos(u), 0.0])
        self.q_in = (F.C / (F.C ** 2 - 1)) * self.uh                 # the tube's centre line
        # Heights inside, set by how tall the torus is (s: 0 for the round torus of purnam.html, 1 for the egg
        # stretched √3). The shorter the hole, the nearer the central black hole, so the camera stays lower in it.
        s = (F.S - 1.0) / (math.sqrt(3.0) - 1.0)
        self.q_b = 0.52 * self.uh + 0.05 * self.th - lerp(0.10, 0.18, s) * Z    # close to the bridge, a little below the neck
        self.q_t = lerp(0.15, 0.13, s) * self.uh - lerp(0.30, 0.36, s) * Z      # in the hole, below the neck
        self.q_u = -lerp(0.45, 0.55, s) * Z                                     # on the axis, low in the hole, looking up
        self.fov_up = lerp(80.0, 75.0, s)                                       # the vault's field of view

    def whirlpool(self, t):
        F = self.F
        c, n, ta, tb, rr, u, v = F.sites(F.alpha(WARM + t * SIM_RATE))
        j = self.j
        q = np.array([math.cos(u[j]), math.sin(u[j]), 0.0]) * (F.C / (F.C ** 2 - 1))
        nout = n[j] * np.sign(np.dot(c[j] - q, n[j]))
        return c[j], nout, rr[j], u[j], v[j]

    def dive(self, t, tf_):
        """into one whirlpool, following it as it rolls"""
        c, nout, rr, u, v = self.whirlpool(tf_)
        push = lerp(5.0, 4.2, ease((t - 63) / 9))
        close = c + nout * rr * push
        eyeE, upE = orbit(120, 18, 2.9)
        s = ease2((t - 56) / 7)
        eye = lerp(eyeE, close, s)
        target = lerp(np.zeros(3), c, ease(min(1.0, s * 1.3)))
        look = unit(target - eye)
        zc = Z - look * look[2]
        upC = unit(zc) if np.linalg.norm(zc) > 1e-6 else upE
        up = unit(lerp(upE, upC, s))
        return eye, target, up, lerp(36.0, 46.0, s)

    def roll(self, t):
        return math.radians(35) * ramp(t, 88, 104, 4.0)

    def camera(self, t, t_flow=None):
        """eye, target, up, vertical field of view (degrees), fade, the close-up particles' share, and the distance the
        depth cue is measured against (None: to the target), at film time t (t_flow: the film time the flow is
        actually at, for where the whirlpool has rolled to)"""
        if t >= DURATION:                                              # past the end: the opening again (the seam)
            return self.camera(t - DURATION, None if t_flow is None else t_flow - DURATION)
        tf_ = t if t_flow is None else t_flow
        wf = ease((t - 57.0) / 4.0) * (1 - ease((t - 107.0) / 4.0))
        if t < 10:                                                     # the eye
            s = ease2(t / 10)
            eye, up = orbit(lerp(-90, -84, ease(t / 10)), 90, lerp(4.15, 3.6, s))
            return eye, np.zeros(3), up, 36.0, 1.0, 0.0, None
        if t < 21:                                                     # into the ring
            eye, up = orbit(-84, 90, 3.6)
            s = ease2((t - 10) / 9); st = ease((t - 10) / 7)
            return eye, self.edge * st, up, math.exp(lerp(math.log(36), math.log(2.4), s)), 1.0, 0.0, None
        if t < 28:                                                     # back out
            eye, up = orbit(-84, 90, 3.6)
            s = 1 - ease2((t - 21) / 7); st = 1 - ease((t - 23) / 5)
            return eye, self.edge * st, up, math.exp(lerp(math.log(36), math.log(2.4), s)), 1.0, 0.0, None
        if t < 38:                                                     # down to the side
            s = ease2((t - 28) / 10)
            eye, up = orbit(lerp(-84, -60, s), lerp(90, 18, s), lerp(3.6, 2.9, s))
            return eye, np.zeros(3), up, 36.0, 1.0, 0.0, None
        if t < 56:                                                     # half a turn round it
            s = ramp(t, 38, 56, 3.0)
            eye, up = orbit(lerp(-60, 120, s), 18 + 6 * math.sin(math.pi * ease((t - 38) / 18)), 2.9)   # eased: no kink at 38 or 56 s
            return eye, np.zeros(3), up, 36.0, 1.0, 0.0, None
        if t < 66:                                                     # into one whirlpool
            eye, target, up, vfov = self.dive(t, tf_)
            return eye, target, up, vfov, 1.0, wf, None
        if t < 72:                                                     # through its eye, into the torus
            s = ease((t - 66) / 6)
            # the dive's pose is still moving at 66 s (pushing in, following the whirlpool as it rolls): carry it on and
            # ease it to rest over 2 s, so that the move through the eye does not start with a jolt
            u = clamp01((t - 66.0) / 2.0); g = 2.0 * (u - u ** 3 + 0.5 * u ** 4)
            e0, tg0, up0, fv0 = self.dive(66.0 + g, tf_ - (t - 66.0) + g)
            p1, p2 = self.pass_pt, self.q_in
            pc = 2 * p1 - 0.5 * (e0 + p2)                              # the path passes p1 halfway
            eye = (1 - s) ** 2 * e0 + 2 * s * (1 - s) * pc + s * s * p2
            fa, fb, fc = unit(tg0 - e0), unit(p2 - p1), unit(-p2)
            w1, w2 = ease((s - 0.2) / 0.35), ease((s - 0.55) / 0.45)
            f = unit((1 - w1) * fa + w1 * unit((1 - w2) * fb + w2 * fc))
            up = unit(lerp(up0, Z, ease(s)))
            cue = lerp(float(np.linalg.norm(tg0 - e0)), 1.2, ease((t - 66) / 3))
            return eye, eye + f, up, lerp(fv0, 58.0, s), 1.0, wf, cue
        if t < 82:                                                     # the bridge from within
            s = ease((t - 72) / 10)
            return lerp(self.q_in, self.q_b, s), np.zeros(3), Z, lerp(58.0, 55.0, s), 1.0, wf, 1.2
        if t < 88:                                                     # through it, into the hole
            s = ease((t - 82) / 6)
            eye = lerp(self.q_b, self.q_t, s)
            target = lerp(np.zeros(3), self.q_t - self.uh, ease((t - 83) / 5))
            return eye, target, Z, lerp(55.0, 60.0, s), 1.0, wf, lerp(1.2, 1.0, ease((t - 86) / 4))   # the cue eased, 86-90 s
        if t < 100:                                                    # slowly up: the neck, the vault, its crown
            p = math.radians(90) * ease((t - 88) / 10)
            eye = lerp(self.q_t, self.q_u, ease((t - 88) / 12))
            f = math.cos(p) * (-self.uh) + math.sin(p) * Z
            up = rotate(math.sin(p) * self.uh + math.cos(p) * Z, f, self.roll(t))
            return eye, eye + f, up, lerp(60.0, self.fov_up, ease((t - 88) / 12)), 1.0, wf, lerp(1.2, 1.0, ease((t - 86) / 4))
        if t < 104:                                                    # up into the black hole
            x = clamp01((t - 100) / 4)
            eye = lerp(self.q_u[2], -0.24, x * x) * Z
            up = rotate(self.uh, Z, self.roll(t))
            return eye, eye + Z, up, lerp(self.fov_up, 45.0, ease(x)), 1 - ease((t - 102.8) / 1.2), wf, 1.0
        if t < 105:                                                    # dark
            return -0.24 * Z, np.zeros(3) + 0.1 * Z, self.uh, 45.0, 0.0, wf, 1.0
        # out of the pupil, up through the hole, back to the first frame
        x = clamp01((t - 105) / 12)
        eye = math.exp(lerp(math.log(0.24), math.log(4.15), ease2(x))) * Z
        return eye, np.zeros(3), np.array([0.0, 1.0, 0.0]), lerp(45.0, 36.0, ease(x)), ease((t - 105) / 1.6), wf, None

    def focus_seed(self, t, n, rng):
        """the close-up's particles: near the dive's whirlpool, wherever it has rolled to; then on the bridge round
        where the camera goes in; then all round the inside of the hole"""
        F = self.F
        out_, got = [], 0
        while got < n:
            m = max(n * 2, 1024)
            if t < self.T_PASS + 0.5:
                c, nout, rr, u, v = self.whirlpool(t)
                p = F.surface(u + rng.normal(0, 0.3, m), v + rng.normal(0, 0.3, m)) * (1 + JITTER * (rng.random(m) - 0.5))[:, None]
                p = p[np.linalg.norm(p - c, axis=1) < 4.5 * rr]
            else:
                if t < 82.0:
                    uu = self.u_pass + rng.uniform(-1.0, 1.0, m); vv = -np.pi / 2 + rng.uniform(-0.9, 1.1, m)
                else:
                    uu = rng.uniform(0, 2 * np.pi, m); vv = -np.pi / 2 + rng.uniform(-1.2, 1.2, m)
                p = F.surface(uu, vv) * (1 + JITTER * (rng.random(m) - 0.5))[:, None]
            out_.append(p); got += len(p)
        return np.concatenate(out_)[:n]


# ── the flow ────────────────────────────────────────────────────────────────
class Population:
    """particles, their chirality, ages, and the ring of their last K positions (the trails)."""
    def __init__(self, F, n, K, rng, life, seeder):
        self.F, self.n, self.K, self.life, self.seeder = F, n, K, life, seeder
        self.p = seeder(n)
        self.ch = np.where(rng.random(n) < 0.5, 1.0, -1.0)
        self.age = rng.random(n) * life
        self.lifes = life * (0.35 + 1.3 * rng.random(n))
        self.ring = np.full((K, n, 3), np.nan, np.float32)
        self.head = 0

    def step(self, dt, alpha, t):
        F = self.F
        k1 = F.velocity(self.p, self.ch, alpha, t)
        k2 = F.velocity(self.p + 0.5 * dt * k1, self.ch, alpha, t)
        self.p += dt * k2
        self.age += dt
        dead = (self.age > self.lifes) | (np.linalg.norm(self.p, axis=1) > 12) | ~np.isfinite(self.p).all(1)
        if dead.any():
            self.p[dead] = self.seeder(int(dead.sum()))
            self.age[dead] = 0
            self.ring[:, dead] = np.nan                 # the old trail ends where the particle is reborn
        self.ring[self.head % self.K] = self.p
        self.head += 1

    def trails_into(self, out):
        """the trails in time order, into out (n, K, 3)"""
        idx = (self.head + np.arange(self.K)) % self.K
        np.copyto(out, self.ring[idx].transpose(1, 0, 2))

    def state(self, prefix):
        return {f'{prefix}_{k}': getattr(self, k) for k in ('p', 'ch', 'age', 'lifes', 'ring')} | {f'{prefix}_head': np.array(self.head)}

    def load(self, z, prefix):
        for k in ('p', 'ch', 'age', 'lifes', 'ring'):
            setattr(self, k, z[f'{prefix}_{k}'].copy())
        self.head = int(z[f'{prefix}_head'])


# ── the renderers (separate processes) ──────────────────────────────────────
_W = {}


def _worker_init(cfg):
    import field2, filmrender
    _W['cfg'] = cfg
    _W['F'] = field2.Field(m=cfg['m'], use_kernel=False, quiet=True, stretch=cfg.get('stretch', 1.0))
    _W['tables'] = filmrender.Tables()
    _W['shm'] = {}
    _W['chir'] = {}
    for name, key in ((cfg['chir_main'], 'main'), (cfg['chir_focus'], 'focus')):
        sh = shared_memory.SharedMemory(name=name)
        _W['shm'][name] = sh
        _W['chir'][key] = np.ndarray((cfg['n'] if key == 'main' else cfg['nf'],), np.float64, buffer=sh.buf)


def _slot_views(name):
    cfg = _W['cfg']
    sh = _W['shm'].get(name)
    if sh is None:
        sh = shared_memory.SharedMemory(name=name); _W['shm'][name] = sh
    return slot_views(sh.buf, cfg)


def slot_views(buf, cfg):
    n, nf, K = cfg['n'], cfg['nf'], cfg['trail']
    o = 0
    tm = np.ndarray((n, K, 3), np.float32, buffer=buf, offset=o); o += tm.nbytes
    tf = np.ndarray((nf, K, 3), np.float32, buffer=buf, offset=o); o += tf.nbytes
    om = np.ndarray((n,), np.int32, buffer=buf, offset=o); o += om.nbytes
    of = np.ndarray((nf,), np.int32, buffer=buf, offset=o); o += of.nbytes
    return tm, tf, om, of


def slot_bytes(cfg):
    n, nf, K = cfg['n'], cfg['nf'], cfg['trail']
    return (n + nf) * K * 3 * 4 + (n + nf) * 4


def replace_retry(src, dst):
    """os.replace, retried for a while: on Windows a virus scanner or indexer can hold a just-written file a moment"""
    for _ in range(40):
        try:
            return os.replace(src, dst)
        except PermissionError:
            time.sleep(0.25)
    return os.replace(src, dst)


def _render(task):
    import pr, filmrender
    from PIL import Image
    t0 = time.time()
    cfg = _W['cfg']; F = _W['F']
    tm, tf, om, of = _slot_views(task['slot'])
    if task['fade'] <= 0:                                  # inside the black hole: nothing to draw
        img, exposure = np.zeros((cfg['H'], cfg['W'], 3), np.uint8), 0.0
    else:
        cam = pr.Cam(task['eye'], task['target'], task['up'], task['vfov'], cfg['W'], cfg['H'])
        pops = [(tm, _W['chir']['main'], om, 1.0)]
        if task['wf'] > 0:
            pops.append((tf, _W['chir']['focus'], of, task['wf']))
        img, exposure = filmrender.render_frame(cam, pops, F.holes(task['alpha']), _W['tables'], fade=task['fade'],
                                                blur=cfg['blur'], ring_sub=3, cue=task['cue'])
    tmp = task['path'] + '.tmp.png'
    Image.fromarray(img).save(tmp, compress_level=3)
    replace_retry(tmp, task['path'])
    return task['frame'], task['slot'], float(exposure), time.time() - t0


# ── progress ────────────────────────────────────────────────────────────────
def hms(s):
    s = int(max(0, s)); return f'{s // 3600:d}:{s % 3600 // 60:02d}:{s % 60:02d}'


class Progress:
    def __init__(self, total, already):
        self.total, self.done0, self.done, self.t0 = total, already, already, time.time()
        self.times = []
        self.last = 0

    def add(self, sec):
        self.done += 1; self.times.append((time.time(), sec))

    def show(self, force=False, note=''):
        now = time.time()
        if not force and now - self.last < 60 and self.done == getattr(self, 'shown', -1):
            return
        self.last = now; self.shown = self.done
        left = self.total - self.done
        recent = [t for t in self.times if now - t[0] < 600]
        if len(recent) >= 2:
            rate = (len(recent) - 1) / max(recent[-1][0] - recent[0][0], 1e-6)        # frames per second, all workers
            per = sum(s for _, s in recent) / len(recent)
            eta = left / rate if rate > 0 else float('inf')
            msg = (f'frames {self.done}/{self.total} done, {left} left | {per:.0f} s per frame per renderer, '
                   f'{1 / rate:.1f} s per frame overall | elapsed {hms(now - self.t0)} | time left ~{hms(eta)}')
        else:
            msg = f'frames {self.done}/{self.total} done, {left} left | elapsed {hms(now - self.t0)} | time left: measuring…'
        print(msg + (f'  {note}' if note else ''), flush=True)


# ── the film ────────────────────────────────────────────────────────────────
def total_memory():
    """free memory if it can be told, else the machine's total (bytes)"""
    try:
        import psutil
        return psutil.virtual_memory().available
    except Exception:
        pass
    try:
        if sys.platform == 'win32':
            import ctypes
            class MS(ctypes.Structure):
                _fields_ = [('l', ctypes.c_ulong), ('load', ctypes.c_ulong), ('total', ctypes.c_ulonglong), ('avail', ctypes.c_ulonglong),
                            ('tp', ctypes.c_ulonglong), ('ap', ctypes.c_ulonglong), ('tv', ctypes.c_ulonglong), ('av', ctypes.c_ulonglong), ('x', ctypes.c_ulonglong)]
            m = MS(); m.l = ctypes.sizeof(MS); ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
            return m.avail
        return os.sysconf('SC_PAGE_SIZE') * os.sysconf('SC_PHYS_PAGES') * 0.7
    except Exception:
        return 16 << 30


def frame_path(out, i): return os.path.join(out, 'frames', f'frame_{i:05d}.png')


def seam(out, fps):
    """the loop's seam: the film's first OVERLAP seconds are crossfaded from the frames rendered past its end (the
    same camera, the flow's lattice come round) into its own. The first frames as rendered are kept as opening_*.png,
    so this can be run again."""
    from PIL import Image
    N, L = int(round(DURATION * fps)), int(round(OVERLAP * fps))
    if not all(os.path.exists(frame_path(out, N + i)) for i in range(L)):
        print(f'  the frames past the end ({N}-{N + L - 1}) are not all there: the video will not loop seamlessly', flush=True)
        return
    for i in range(L):
        own, tail = frame_path(out, i), frame_path(out, N + i)
        orig = os.path.join(out, 'frames', f'opening_{i:05d}.png')
        if not os.path.exists(orig):
            os.replace(own, orig)
        w = ease((i + 0.5) / L)
        a = np.asarray(Image.open(tail).convert('RGB'), np.float32); b = np.asarray(Image.open(orig).convert('RGB'), np.float32)
        Image.fromarray((a * (1 - w) + b * w + 0.5).astype(np.uint8)).save(own)


def speed_frames(out, fps, S):
    """for --speed S: every Sth frame of the film, numbered in order in frames_xS (hard links, so no copies), with the
    loop's seam crossfaded in as seam() makes it. The frames themselves are left as they are, so the full film can
    still be finished later. Returns the folder."""
    from PIL import Image
    N, L = int(round(DURATION * fps)), int(round(OVERLAP * fps))
    d = os.path.join(out, f'frames_x{S}')
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    tail = all(os.path.exists(frame_path(out, N + j)) for j in range(0, L, S))
    if not tail:
        print('  the frames past the end are not all there: the video will not loop seamlessly', flush=True)
    for k in range(N // S):
        j, dst = S * k, os.path.join(d, f'frame_{k:05d}.png')
        if j < L and tail and not os.path.exists(os.path.join(out, 'frames', f'opening_{j:05d}.png')):
            w = ease((j + 0.5) / L)                    # the seam (once seam() has run, frame j already has it)
            a = np.asarray(Image.open(frame_path(out, N + j)).convert('RGB'), np.float32)
            b = np.asarray(Image.open(frame_path(out, j)).convert('RGB'), np.float32)
            Image.fromarray((a * (1 - w) + b * w + 0.5).astype(np.uint8)).save(dst)
        else:
            try:
                os.link(frame_path(out, j), dst)
            except OSError:
                shutil.copyfile(frame_path(out, j), dst)
    return d


def encode(out, fps, preset, m=7, speed=1):
    if speed == 1:
        seam(out, fps)
        src = os.path.join(out, 'frames')
    else:
        src = speed_frames(out, fps, speed)
    frames = os.path.join(src, 'frame_%05d.png')
    mp4 = os.path.join(out, f'purnam{"" if m == 7 else m}_{preset}{"" if speed == 1 else f"_x{speed}"}.mp4')
    cap = {'uhd': ['-maxrate', '160M', '-bufsize', '320M'], 'hd': ['-maxrate', '50M', '-bufsize', '100M']}.get(preset, [])
    cmd = ['ffmpeg', '-y', '-framerate', str(fps), '-i', frames, '-frames:v', str(int(round(DURATION * fps)) // speed),
           '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
           '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', *cap, '-pix_fmt', 'yuv420p',
           '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
           '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709', '-movflags', '+faststart', mp4]
    if shutil.which('ffmpeg') is None:
        print('ffmpeg not found. To make the video, run:\n  ' + ' '.join(f'"{c}"' if ' ' in c else c for c in cmd))
        return
    print('encoding:', mp4, flush=True)
    subprocess.run(cmd, check=True)
    if speed > 1:
        shutil.rmtree(src, ignore_errors=True)
    print('video:', mp4)


def contact_sheet(out, frames, cols=6):
    from PIL import Image
    ims = [Image.open(frame_path(out, i)) for i in frames if os.path.exists(frame_path(out, i))]
    if not ims:
        return
    w, h = ims[0].size; s = min(1.0, 1920 / (cols * w))
    tw, th = int(w * s), int(h * s)
    rows = (len(ims) + cols - 1) // cols
    sheet = Image.new('RGB', (cols * tw, rows * th))
    for k, im in enumerate(ims):
        sheet.paste(im.resize((tw, th)), ((k % cols) * tw, (k // cols) * th))
    sheet.save(os.path.join(out, 'sheet.jpg'), quality=90)
    print('contact sheet:', os.path.join(out, 'sheet.jpg'))


def sketch(a, P, F, D, out):
    """a quick look at the direction: N frames, each from its own short run of the flow at that moment"""
    import pr, filmrender
    from PIL import Image
    fps, K = P['fps'], P['trail']
    total = int(round(DURATION * fps))
    frames = [int(round(x)) for x in np.linspace(0, total - 1, a.sketch)]
    if a.frames:                                   # --frames a:b with --sketch: N frames across that stretch
        x, y = a.frames.split(':'); frames = [int(round(v)) for v in np.linspace(int(x or 0), int(y or total) - 1, a.sketch)]
    tables = filmrender.Tables()
    t_all = time.time()
    for k, f in enumerate(frames):
        t = f / fps; st = WARM + t * SIM_RATE
        rng = np.random.default_rng(100 + f)
        warm = 0.35; n_steps = int(warm / STEP)
        pops = []
        def shell(n): return F.seed(n, rng, JITTER)
        def near(n): return D.focus_seed(t, n, rng)
        eye, target, up, vfov, fade, wf, cue = D.camera(t)
        specs = [(P['n'], LIFE, shell, 1.0)] + ([(P['nf'], LIFE_FOCUS, near, wf)] if wf > 0 else [])
        t_sim = time.time()
        for n, life, seeder, w in specs:
            pop = Population(F, n, K, rng, life, seeder)
            tt = st - warm
            for _ in range(n_steps):
                pop.step(STEP, F.alpha(tt), tt); tt += STEP
            alpha = F.alpha(tt)
            tr = np.empty((n, K, 3), np.float32); pop.trails_into(tr)
            pops.append((tr, pop.ch, F.owners(pop.p, alpha), w))
        t_draw = time.time(); t_sim = t_draw - t_sim
        cam = pr.Cam(eye, target, up, vfov, P['W'], P['H'])
        img, ex = filmrender.render_frame(cam, pops, F.holes(F.alpha(st)), tables, fade=max(fade, 0.25), blur=1.0, cue=cue)
        t_draw = time.time() - t_draw
        Image.fromarray(img).save(os.path.join(out, f'sketch_{f:05d}.png'))
        el = time.time() - t_all
        print(f'sketch {k + 1}/{len(frames)} (film {t:4.1f} s, exposure {ex:.3g}; flow {t_sim:.0f} s, drawing {t_draw:.0f} s) | {len(frames) - k - 1} left, '
              f'time left ~{hms(el / (k + 1) * (len(frames) - k - 1))}', flush=True)
    from PIL import Image as I
    ims = [I.open(os.path.join(out, f'sketch_{f:05d}.png')) for f in frames]
    cols = 6; w, h = ims[0].size; rows = (len(ims) + cols - 1) // cols
    sheet = I.new('RGB', (cols * w, rows * h))
    for k, im in enumerate(ims): sheet.paste(im, ((k % cols) * w, (k // cols) * h))
    sheet.save(os.path.join(out, 'sketch.jpg'), quality=90)
    print('sketch:', os.path.join(out, 'sketch.jpg'))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--preset', default='uhd', choices=PRESETS)
    ap.add_argument('--m', type=int, default=7, choices=(7, 12), help='threads each way: 7 (default) or 12')
    ap.add_argument('--out', default=None, help='output folder (default: ../film/<preset>)')
    ap.add_argument('--workers', type=int, default=0, help='renderer processes (default: cores - 1, capped by memory)')
    ap.add_argument('--every', type=int, default=1, help='render only every Nth frame (and make a contact sheet)')
    ap.add_argument('--frames', default='', help='a:b, render only these frames')
    ap.add_argument('--encode-only', action='store_true')
    ap.add_argument('--no-encode', action='store_true')
    ap.add_argument('--particles', type=int, default=0, help='override the particle count')
    ap.add_argument('--stretch', type=float, default=1.0, help="the torus's height along its axis: 1 (default), the round "
                    "torus of purnam.html and purnam12.html; 1.732 the tall egg")
    ap.add_argument('--sketch', type=int, default=0, help='N frames across the film, each from its own short run of the '
                    'flow (not continuous): a quick look at the direction, as sketch.jpg')
    ap.add_argument('--speed', type=int, default=1, help='the film S times faster: only every Sth frame is rendered (about '
                    '1/S of the time) and the video is S times shorter (2: 58.5 s). They are the full film\'s own frames, '
                    'so running again without --speed later renders only the ones in between')
    a = ap.parse_args()
    if sys.platform == 'win32':                   # keep Windows from going to sleep while this runs (undone when it ends)
        try:
            import ctypes
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)   # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
        except Exception:
            pass
    global M_THREADS
    M_THREADS = a.m

    P = dict(PRESETS[a.preset])
    if a.particles:
        P['nf'] = int(P['nf'] * a.particles / P['n']); P['n'] = a.particles
    fps, K = P['fps'], P['trail']
    total = int(round((DURATION + OVERLAP) * fps))          # the film, and the stretch past its end for the seam
    S = a.speed                                             # every Sth frame, so that the loop still closes exactly
    if S < 1 or round(DURATION * fps) % S or round(OVERLAP * fps) % S:
        ap.error(f'--speed at {fps} fps can be ' + ', '.join(str(s) for s in range(1, int(round(OVERLAP * fps)) + 1)
                                                            if round(DURATION * fps) % s == 0 and round(OVERLAP * fps) % s == 0))
    out = os.path.abspath(a.out or os.path.join(HERE, '..', 'film', a.preset + ('' if a.m == 7 else f'_m{a.m}')))
    os.makedirs(os.path.join(out, 'frames'), exist_ok=True)
    if a.encode_only:
        encode(out, fps, a.preset, a.m, S); return
    lo, hi = 0, total
    if a.frames:
        x, y = a.frames.split(':'); lo, hi = int(x or 0), int(y or total)
    wanted = [i for i in range(lo, min(hi, total)) if i % (a.every * S) == 0]
    todo = [i for i in wanted if not os.path.exists(frame_path(out, i))]
    print(f'Pūrṇam film | {a.m} threads, height {a.stretch:g} | {a.preset}: {P["W"]}x{P["H"]} at {fps} fps, {total} frames ({DURATION:.0f} s, a loop, '
          f'+{OVERLAP:.0f} s for its seam) | ' + (f'speed x{S}: one frame in {S}, a {DURATION / S:g} s video | ' if S > 1 else '') +
          f'{P["n"]:,} particles (+{P["nf"]:,} for the close-up) | {len(wanted)} wanted, {len(wanted) - len(todo)} already done',
          flush=True)
    if not todo:
        if a.every > 1: contact_sheet(out, wanted)
        elif not a.no_encode: encode(out, fps, a.preset, a.m, S)
        return

    import field2
    F = field2.Field(m=M_THREADS, alpha_speed=loop_alpha_speed(M_THREADS), stretch=a.stretch)
    D = Direction(F, fps)
    if a.sketch:
        return sketch(a, P, F, D, out)
    rng = np.random.default_rng(11)
    steps_per_frame = max(1, int(math.ceil(SIM_RATE / fps / STEP)))
    dt = SIM_RATE / fps / steps_per_frame
    sim_t = [0.0]

    def shell(k):
        return F.seed(k, rng, JITTER)

    def near_whirlpool(k):
        """for the close-ups: near the dive's whirlpool, then on the bridge, then all round the inside of the hole"""
        return D.focus_seed((sim_t[0] - WARM) / SIM_RATE, k, rng)

    main_pop = Population(F, P['n'], K, rng, LIFE, shell)
    focus_pop = None
    f_focus = int(51.0 * fps)                     # the close-up's particles start 5 s before they are seen

    # resume from the newest checkpoint at or before the first frame still to do. The last three are kept
    # (_checkpoint_<frame>.npz; an older run's _checkpoint.npz counts too): the newest one is often a little ahead of
    # frames that were still being drawn when the run was stopped, and the one before it then is not.
    frame0 = -1
    best = None
    for p in glob.glob(os.path.join(out, '_checkpoint*.npz')):
        try:
            with np.load(p, allow_pickle=False) as z0:
                cf = int(z0['frame'])
        except Exception:
            continue                                         # cut short or unreadable: ignore it
        if cf <= todo[0] and (best is None or cf > best[0]):
            best = (cf, p)
    if best is not None:
        cf, p = best
        z = np.load(p, allow_pickle=False)
        main_pop.load(z, 'main')
        if 'focus_p' in z:
            focus_pop = Population(F, P['nf'], K, rng, LIFE_FOCUS, near_whirlpool); focus_pop.load(z, 'focus')
        rng.bit_generator.state = json.loads(str(z['rng']))
        sim_t[0] = float(z['sim_t']); frame0 = cf
        print(f'  resuming the flow from its checkpoint at frame {cf}', flush=True)
    if frame0 < 0:
        n = int(math.ceil(WARM / STEP)); t0 = time.time()
        print(f'  warming the flow ({n} steps)…', flush=True)
        for s in range(n):
            main_pop.step(WARM / n, F.alpha(sim_t[0]), sim_t[0]); sim_t[0] += WARM / n
            if s % 100 == 99: print(f'    {s + 1}/{n} steps, {time.time() - t0:.0f} s', flush=True)
        sim_t[0] = WARM

    # shared memory: the chiralities once, and a few slots for frames in flight
    cfg = dict(P, m=M_THREADS, blur=1.0, stretch=a.stretch)
    cores = os.cpu_count() or 4
    mem = total_memory()
    per_worker = 1.5e9 * (P['W'] * P['H']) / (3840 * 2160) + 0.3e9 + slot_bytes(cfg)
    workers = a.workers or max(1, min(cores - 1, int(mem * 0.8 // per_worker)))
    print(f'  {workers} renderer processes ({cores} cores; {mem / 2**30:.0f} GB free)', flush=True)
    chm = shared_memory.SharedMemory(create=True, size=max(8, P['n'] * 8))
    chf = shared_memory.SharedMemory(create=True, size=max(8, P['nf'] * 8))
    np.ndarray((P['n'],), np.float64, buffer=chm.buf)[:] = main_pop.ch
    cfg['chir_main'], cfg['chir_focus'] = chm.name, chf.name
    slots = [shared_memory.SharedMemory(create=True, size=slot_bytes(cfg)) for _ in range(workers + 1)]
    free = [s.name for s in slots]
    by_name = {s.name: s for s in slots}

    prog = Progress(len(wanted), len(wanted) - len(todo))
    exposures = {}
    ctx = mp.get_context('spawn')
    pool = ctx.Pool(workers, initializer=_worker_init, initargs=(cfg,))
    pending = []
    todo_set = set(todo)
    last_needed = max(todo)

    def collect(block=False):
        nonlocal pending
        still = []
        for r in pending:
            if r.ready() or block:
                fi, slot, ex, sec = r.get()
                free.append(slot); exposures[fi] = ex; prog.add(sec)
            else:
                still.append(r)
        pending = still

    try:
        for f in range(max(frame0 + 1, 0), last_needed + 1):
            t = f / fps
            # the close-up's particles join 5 s before they are seen
            if f >= f_focus and focus_pop is None:
                focus_pop = Population(F, P['nf'], K, rng, LIFE_FOCUS, near_whirlpool)
                np.ndarray((P['nf'],), np.float64, buffer=chf.buf)[:] = focus_pop.ch
            for _ in range(steps_per_frame):
                al = F.alpha(sim_t[0])
                main_pop.step(dt, al, sim_t[0])
                if focus_pop is not None:
                    focus_pop.step(dt, al, sim_t[0])
                sim_t[0] += dt
            if f in todo_set:
                while not free:
                    collect(); prog.show(); time.sleep(0.05)
                name = free.pop()
                tm, tf, om, of = slot_views(by_name[name].buf, cfg)
                alpha = F.alpha(sim_t[0])
                main_pop.trails_into(tm)
                om[:] = F.owners(main_pop.p, alpha)
                if focus_pop is not None:
                    focus_pop.trails_into(tf); of[:] = F.owners(focus_pop.p, alpha)
                    np.ndarray((P['nf'],), np.float64, buffer=chf.buf)[:] = focus_pop.ch
                eye, target, up, vfov, fade, wf, cue = D.camera(t, (sim_t[0] - WARM) / SIM_RATE)
                task = dict(frame=f, slot=name, eye=eye, target=target, up=up, vfov=vfov, fade=fade, cue=cue,
                            wf=wf if focus_pop is not None else 0.0, alpha=alpha, path=frame_path(out, f))
                pending.append(pool.apply_async(_render, (task,)))
            if f % 60 == 59:                         # a checkpoint for resuming; the last three are kept
                st = main_pop.state('main') | (focus_pop.state('focus') if focus_pop is not None else {})
                ck = os.path.join(out, f'_checkpoint_{f:05d}.npz')
                tmp = os.path.join(out, f'_tmp_checkpoint_{f:05d}.npz')
                np.savez(tmp, frame=np.array(f), sim_t=np.array(sim_t[0]), rng=np.array(json.dumps(rng.bit_generator.state)), **st)
                replace_retry(tmp, ck)
                for old in sorted(glob.glob(os.path.join(out, '_checkpoint_[0-9]*.npz')))[:-3]:
                    try:
                        os.remove(old)
                    except OSError:
                        pass
                print(f'  checkpoint at frame {f}', flush=True)
            collect()
            if f < min(todo):
                if f % 30 == 0 or f == min(todo) - 1:
                    print(f'  running the flow up to frame {min(todo)}: at {f}', flush=True)
            else:
                prog.show(note=f'(flow at frame {f})')
        while pending:
            collect(); prog.show(); time.sleep(0.2)
        prog.show(force=True)
    finally:
        pool.close(); pool.join()
        for s in slots + [chm, chf]:
            s.close(); s.unlink()
    with open(os.path.join(out, 'exposures.json'), 'a') as fh:
        fh.write(json.dumps({str(k): v for k, v in sorted(exposures.items())}) + '\n')
    if a.every > 1:
        contact_sheet(out, wanted)
    elif not a.no_encode and all(os.path.exists(frame_path(out, i)) for i in range(0, total, S)):
        encode(out, fps, a.preset, a.m, S)
    else:
        print('frames rendered; when all are done, run: python film.py --preset', a.preset, '--m', a.m, '--encode-only' +
              (f' --speed {S}' if S > 1 else ''))


if __name__ == '__main__':
    main()
