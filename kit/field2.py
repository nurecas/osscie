# The moving whirlpool field: Tortoise Flow's field on the round Hopf torus, as in the live piece (build/src.html).
#
# Particles move along the fibre tangent of the torus point they sit over. Half run each chirality, so both
# counter-wound streams are present. The gaps between the threads sit on a lattice, gap (s, d) with s and d of
# the same parity, at
#     u = π(s+1)/m,   v = πd/m − α
# As the threads counter-rotate (α grows), every gap moves round the tube: the whirlpools roll through the hole
# and out over the rim, growing where the gaps open (outside) and shrinking through the hole.
#   - Each gap carries a rosette of m petals.
#   - Each petal tip carries a smaller rosette.
#   - A little drifting, divergence-free turbulence keeps it organic.
# At hole ratio 1/3 the two families cross at 60° everywhere on the round torus: six equal neighbours round every
# whirlpool. STRETCH (film.py --stretch) can stretch it along its axis, e.g. √3: rounder, an egg from the side, its
# bridge (the inner wall through the hole) longer. From above nothing changes; the six neighbours stay, and the
# crossings stay 60° at the top and bottom of the tube while on the inner and outer walls they open toward squares.
#
# The work is done by flowkernel2.c, compiled here with whatever compiler the machine has (all cores). If none
# works, the same field runs in numpy: correct, but much slower.
import ctypes, os, platform, shutil, subprocess, sys
import numpy as np

TAU = 2 * np.pi
HERE = os.path.dirname(os.path.abspath(__file__))
BC = 3 * np.sqrt(3.0)
STRETCH = 1.0                   # the height along the axis: 1, the round Hopf torus (purnam/purnam12.html); film.py --stretch


def _build_kernel():
    """compile flowkernel2.c for this machine if needed; return the library path, or None."""
    src = os.path.join(HERE, 'flowkernel2.c')
    sysname = platform.system()
    ext = {'Darwin': '.dylib', 'Windows': '.dll'}.get(sysname, '.so')
    lib = os.path.join(HERE, 'flowkernel2' + ext)
    if os.path.exists(lib) and os.path.getmtime(lib) >= os.path.getmtime(src):
        return lib
    tries = []
    if sysname == 'Darwin':
        tries.append(['cc', '-O3', '-ffast-math', '-shared', '-fPIC', '-o', lib, src])
    elif sysname == 'Windows':
        # -static: a self-contained DLL. Without it the DLL needs MinGW's libgomp-1.dll, which Python 3.8+ will not look
        # for on the PATH, so it would not load.
        tries.append(['gcc', '-O3', '-ffast-math', '-fopenmp', '-shared', '-static', '-o', lib, src])
        tries.append(['cl', '/O2', '/fp:fast', '/openmp', '/LD', src, '/Fe:' + lib])
    else:
        tries.append(['cc', '-O3', '-ffast-math', '-fopenmp', '-shared', '-fPIC', '-o', lib, src, '-lm'])
        tries.append(['gcc', '-O3', '-ffast-math', '-fopenmp', '-shared', '-fPIC', '-o', lib, src, '-lm'])
        tries.append(['cc', '-O3', '-ffast-math', '-shared', '-fPIC', '-o', lib, src, '-lm'])
    new = lib + '.new' + ext                # built beside it, then swapped in: a running render keeps the old one
    for cmd in tries:
        if shutil.which(cmd[0]) is None:
            continue
        cmd = [new if c == lib else ('/Fe:' + new if c == '/Fe:' + lib else c) for c in cmd]
        try:
            subprocess.run(cmd, check=True, capture_output=True, cwd=HERE)
            if os.path.exists(new):
                try:
                    os.replace(new, lib)
                except OSError:                 # Windows: the old one is in use; use the new one under its own name
                    return new
                return lib
        except subprocess.CalledProcessError:
            pass
    return lib if os.path.exists(lib) else None      # no compiler here: use the kernel that came with the kit, if any


class Field:
    def __init__(self, m=7, hole=1 / 3, alpha_speed=0.10, seed=3, use_kernel=True, quiet=False, stretch=STRETCH):
        self.m = m
        self.C = (1 + hole) / (1 - hole)
        self.K = np.sqrt(self.C ** 2 - 1)
        self.S = float(stretch)
        self.tang, self.rosette, self.petal = 1.0, 1.1, 1.0
        self.rosetteR = 0.06 * np.sqrt(7 / m)
        self.gapFill, self.sub, self.subR, self.turb = 1.0, 1.3, 0.3, 0.07
        self.alpha_speed = alpha_speed
        self.hole0, self.hole1, self.hole2 = 0.62, 0.42, 0.40
        self._rr_table()
        rng = np.random.default_rng(seed)
        nk = 14
        k = rng.normal(size=(nk, 3)); k /= np.linalg.norm(k, axis=1)[:, None]
        k *= (1.6 * 2 * (0.6 + 0.8 * rng.random(nk)))[:, None]
        c = np.cross(rng.normal(size=(nk, 3)), k) / np.linalg.norm(k, axis=1)[:, None] / np.sqrt(nk)
        self.tk, self.tc = k, c
        self.tph = rng.random(nk) * TAU
        self.tw = (rng.random(nk) - 0.5) * 0.8
        self.lib = None
        if use_kernel:
            path = _build_kernel()
            if path:
                try:
                    if sys.platform == 'win32' and hasattr(os, 'add_dll_directory'):
                        # a kernel built without -static needs gcc's own DLLs: let Windows find them in gcc's folder
                        w = shutil.which('gcc')
                        self._dll_dirs = [os.add_dll_directory(os.path.dirname(w))] if w else []
                    self.lib = ctypes.CDLL(path)
                    self._setup_ctypes()
                except OSError as e:
                    self.lib = None
                    print(f'  WARNING: the compiled kernel {os.path.basename(path)} would not load: {e}', flush=True)
        if not quiet:
            print(f'  field: m = {m}; {"compiled kernel (" + os.path.basename(path) + ")" if self.lib else "numpy (no compiled kernel: about ten times slower)"}', flush=True)

    # ---- the torus
    def surface(self, u, v):
        D = self.C - np.sin(v)
        return np.stack([np.cos(u) / D, np.sin(u) / D, self.S * np.cos(v) / (self.K * D)], axis=-1)

    def frame(self, u, v):
        D = self.C - np.sin(v)
        du = np.stack([-np.sin(u) / D, np.cos(u) / D, 0 * u], -1)
        dv = np.stack([np.cos(u) * np.cos(v), np.sin(u) * np.cos(v), self.S * (1 - self.C * np.sin(v)) / self.K], -1) / (D * D)[..., None]
        n = np.cross(du, dv); n /= np.linalg.norm(n, axis=-1, keepdims=True)
        ta = np.stack([-np.sin(u), np.cos(u), 0 * u], -1)
        return n, ta, np.cross(n, ta)

    def _rr_table(self, n=256):
        """each whirlpool's ring radius, by where it is round the tube: from the distance to the nearest thread"""
        m = self.m
        h = np.pi / m
        t = np.linspace(0, TAU, 1440, endpoint=False)

        def gap(v):
            us = np.pi / m
            P = self.surface(np.array(us), np.array(v))
            best = np.inf
            for sg, c in ((1, us - v + h), (1, us - v - h), (-1, us + v + h), (-1, us + v - h)):
                q = self.surface(sg * t + c, t)
                best = min(best, np.min(np.sum((q - P) ** 2, axis=1)))
            return np.sqrt(best)
        g = np.array([gap(v) for v in TAU * np.arange(n) / n])
        mean = np.mean([gap(np.pi * d / m) for d in range(2 * m)])
        self.rr = self.rosetteR * (1 + (g / mean - 1) * self.gapFill)

    def rr_at(self, v):
        x = (np.asarray(v) / TAU % 1.0) * len(self.rr)
        i = np.floor(x).astype(int); f = x - i
        return self.rr[i % len(self.rr)] * (1 - f) + self.rr[(i + 1) % len(self.rr)] * f

    def alpha(self, sim_time):
        return self.alpha_speed * sim_time

    # ---- whirlpools and holes at a moment
    def sites(self, alpha):
        """every whirlpool: centre, axis, frame and ring radius. Numbered s·m + t, as the kernel numbers them."""
        m = self.m
        s = np.repeat(np.arange(2 * m), m); t = np.tile(np.arange(m), 2 * m)
        d = (s % 2) + 2 * t
        u = np.pi * (s + 1) / m; v = np.pi * d / m - alpha
        n, ta, tb = self.frame(u, v)
        return self.surface(u, v), n, ta, tb, self.rr_at(v), u, v

    def holes(self, alpha):
        """the holes: centre (0), whirlpools (1..), eddies after; centres, masses, parents."""
        m = self.m
        c, n, ta, tb, rr, _, _ = self.sites(alpha)
        NS = len(c)
        th = TAU * np.arange(m) / m
        pc = c[:, None, :] + rr[:, None, None] * (np.cos(th)[None, :, None] * ta[:, None, :] + np.sin(th)[None, :, None] * tb[:, None, :])
        centres = np.concatenate([np.zeros((1, 3)), c, pc.reshape(-1, 3)])
        mass = np.concatenate([[self.hole0 / (self.C + 1) / BC], self.hole1 * rr / BC, np.repeat(self.hole2 * rr * self.subR / BC, m)])
        parent = np.concatenate([[-1], np.zeros(NS, int), 1 + np.repeat(np.arange(NS), m)])
        return centres, mass, parent

    # ---- the compiled kernel
    def _setup_ctypes(self):
        D = ctypes.POINTER(ctypes.c_double)

        class Params(ctypes.Structure):
            _fields_ = [(n, ctypes.c_double) for n in ('C', 'K', 'S', 'tang', 'petal', 'm', 'turb', 'gain1', 'gain2', 'alpha', 'subR', 'time')] + \
                       [('nk', ctypes.c_int), ('tk', D), ('tc', D), ('tph', D), ('tw', D), ('rrn', ctypes.c_int), ('rr', D),
                        ('p', D), ('chir', D), ('vel', D), ('N', ctypes.c_long), ('owner', ctypes.POINTER(ctypes.c_int))]
        self._keep = [np.ascontiguousarray(a, np.float64) for a in (self.tk, self.tc, self.tph, self.tw, self.rr)]
        P = Params()
        P.C, P.K, P.S, P.tang, P.petal, P.m, P.turb = self.C, self.K, self.S, self.tang, self.petal, float(self.m), self.turb
        P.gain1, P.gain2, P.subR = self.rosette, self.sub, self.subR
        P.nk = len(self.tph)
        P.tk, P.tc, P.tph, P.tw, P.rr = (a.ctypes.data_as(D) for a in self._keep)
        P.rrn = len(self.rr)
        self._P, self._D = P, D
        self.lib.velocity.argtypes = [ctypes.POINTER(Params)]
        self.lib.owners.argtypes = [ctypes.POINTER(Params)]

    def velocity(self, p, chir, alpha, time):
        if self.lib is None:
            return self.velocity_numpy(p, chir, alpha, time)
        p = np.ascontiguousarray(p, np.float64); chir = np.ascontiguousarray(chir, np.float64)
        vel = np.empty_like(p)
        P = self._P
        P.alpha, P.time = alpha, time
        P.p = p.ctypes.data_as(self._D); P.chir = chir.ctypes.data_as(self._D); P.vel = vel.ctypes.data_as(self._D); P.N = len(p)
        self.lib.velocity(ctypes.byref(P))
        return vel

    def owners(self, p, alpha):
        if self.lib is None:
            return self.owners_numpy(p, alpha)
        p = np.ascontiguousarray(p, np.float64)
        own = np.zeros(len(p), np.int32)
        P = self._P
        P.alpha = alpha
        P.p = p.ctypes.data_as(self._D); P.N = len(p); P.owner = own.ctypes.data_as(ctypes.POINTER(ctypes.c_int))
        self.lib.owners(ctypes.byref(P))
        return own

    # ---- the same in numpy (a fallback, and a check)
    def _uv(self, p):
        r = np.maximum(np.hypot(p[:, 0], p[:, 1]), 1e-4)
        return np.arctan2(p[:, 1], p[:, 0]), np.arctan2(self.C - 1 / r, p[:, 2] / self.S * self.K / r)

    def _rosette(self, p, c, ax, ta, tb, rr, gain):
        d = p - c
        r2 = np.einsum('ij,ij->i', d, d); capR = rr * 2.6
        ok = r2 <= 9 * capR * capR
        along = np.einsum('ij,ij->i', d, ax)
        rp = d - along[:, None] * ax
        rl = np.linalg.norm(rp, axis=1) + 1e-5
        rd = rp / rl[:, None]
        cap = np.exp(-r2 / (capR * capR))
        ang = np.arctan2(np.einsum('ij,ij->i', rd, tb), np.einsum('ij,ij->i', rd, ta))
        target = rr * (1 - self.petal * 0.5 * (1 - np.cos(self.m * ang)))
        f = (3.2 * (target - rl))[:, None] * rd + 2.6 * np.cross(ax, rd) - 3.0 * along[:, None] * ax
        return np.where(ok[:, None], (gain * cap)[:, None] * f, 0.0)

    def _candidates(self, p, alpha):
        m = self.m
        u, v = self._uv(p)
        s0 = np.floor(u * m / np.pi - 1 + 0.5); d0 = np.floor((v + alpha) * m / np.pi + 0.5)
        out = []
        for ii in (-1, 0, 1):
            for jj in (-1, 0, 1):
                s = s0 + ii; d = d0 + jj
                ok = np.mod(s - d, 2.0) < 0.5
                us = np.pi * (s + 1) / m; vs = np.pi * d / m - alpha
                c = self.surface(us, vs); n, ta, tb = self.frame(us, vs)
                out.append((ok, s, d, c, n, ta, tb, self.rr_at(vs)))
        return u, v, out

    def velocity_numpy(self, p, chir, alpha, time):
        u, v, cands = self._candidates(p, alpha)
        su, cu, sv, cv = np.sin(u), np.cos(u), np.sin(v), np.cos(v)
        D = self.C - sv
        t = chir[:, None] * D[:, None] * np.stack([-su, cu, 0 * u], -1) + np.stack([cu * cv, su * cv, self.S * (1 - self.C * sv) / self.K], -1)
        vel = self.tang * t / np.linalg.norm(t, axis=1, keepdims=True)
        dist = []
        for ok, s, d, c, n, ta, tb, rr in cands:
            vel += np.where(ok[:, None], self._rosette(p, c, n, ta, tb, rr, self.rosette), 0.0)
            dist.append(np.where(ok, np.linalg.norm(p - c, axis=1), np.inf))
        dist = np.array(dist)
        order = np.argsort(dist, axis=0)
        for rank in (0, 1):
            k = order[rank]
            has = np.isfinite(dist[k, np.arange(len(p))])
            pick = lambda arr: np.stack([cands[j][arr] for j in range(9)])[k, np.arange(len(p))]
            c, n, ta, tb, rr = pick(3), pick(4), pick(5), pick(6), pick(7)
            dd = p - c
            rp = dd - np.einsum('ij,ij->i', dd, n)[:, None] * n
            a0 = np.floor(np.arctan2(np.einsum('ij,ij->i', rp, tb), np.einsum('ij,ij->i', rp, ta)) * self.m / TAU + 0.5)
            for kk in (-1, 0, 1):
                th = (a0 + kk) * TAU / self.m
                pc = c + rr[:, None] * (np.cos(th)[:, None] * ta + np.sin(th)[:, None] * tb)
                vel += np.where(has[:, None], self._rosette(p, pc, n, ta, tb, rr * self.subR, self.sub), 0.0)
        ph = p @ self.tk.T + self.tph + self.tw * time
        vel += self.turb * (np.cos(ph) @ self.tc)
        return vel

    def owners_numpy(self, p, alpha):
        m = self.m; NS = 2 * m * m
        u, v, cands = self._candidates(p, alpha)
        own = np.zeros(len(p), np.int64); best = np.full(len(p), np.inf); bsite = np.full(len(p), np.inf)
        for ok, s, d, c, n, ta, tb, rr in cands:
            sw = np.mod(s, 2 * m); dw = np.mod(d, 2 * m)
            site = (sw * m + (dw - np.mod(sw, 2)) / 2).astype(np.int64)
            dd = p - c
            rp = dd - np.einsum('ij,ij->i', dd, n)[:, None] * n
            a0 = np.floor(np.arctan2(np.einsum('ij,ij->i', rp, tb), np.einsum('ij,ij->i', rp, ta)) * m / TAU + 0.5)
            for kk in (-1, 0, 1):
                a = a0 + kk; th = a * TAU / m
                de = np.linalg.norm(p - (c + rr[:, None] * (np.cos(th)[:, None] * ta + np.sin(th)[:, None] * tb)), axis=1)
                hit = ok & (de < 2 * rr * self.subR) & (de < best)
                best = np.where(hit, de, best); own = np.where(hit, 1 + NS + site * m + np.mod(a, m).astype(np.int64), own)
            ds = np.linalg.norm(dd, axis=1)
            hit = ok & ~np.isfinite(best) & (ds < 2.2 * rr) & (ds < bsite)
            bsite = np.where(hit, ds, bsite); own = np.where(hit, 1 + site, own)
        return own.astype(np.int32)

    # ---- particles
    def seed(self, n, rng, jitter=0.22):
        a = rng.random(n) * TAU; b = rng.random(n) * TAU
        return self.surface(a, b) * (1 + jitter * (rng.random(n) - 0.5))[:, None]
