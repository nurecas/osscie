# Renderer for the synthesis stills: the real Tortoise geometry (tortoise_geom.py, from the generator's snapshot)
# drawn as emitting threads, with light bent by black holes (lens.py). Everything is emissive and additive, like
# Flow: the threads are plasma, nothing hides anything except a hole's shadow.
#
# Curves are drawn as segments in screen space, so a lensed image stays continuous however it is stretched.
# Each segment carries the light of the arc it stands for: magnification x emission x arc length / distance^2,
# which is what a thin glowing filament sends to the eye (its line brightness falls as 1/distance; lensing
# stretches it along the arc and brightens it across, as surface brightness is conserved).
import ctypes
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
import lens

TAU = 2 * np.pi
_K = None


def _kernel():
    """the compiled kernel's draw_segments (flowkernel2.c), or None: then the trails are drawn in numpy, the same
    but about three times slower at 4K"""
    global _K
    if _K is None:
        _K = False
        try:
            import field2
            path = field2._build_kernel()
            if path:
                lib = ctypes.CDLL(path)
                f = lib.draw_segments
                Dp = ctypes.POINTER(ctypes.c_double)
                f.argtypes = [Dp, Dp, Dp, Dp, Dp, ctypes.POINTER(ctypes.c_longlong), ctypes.c_longlong,
                              ctypes.c_int, ctypes.c_int, Dp]
                f.restype = None
                _K = f
        except Exception:                  # no compiled kernel, or an older one without draw_segments
            _K = False
    return _K or None


class Cam:
    def __init__(self, eye, target, up=(0, 0, 1), vfov=30.0, W=1920, H=1080):
        self.eye = np.asarray(eye, float)
        f = np.asarray(target, float) - self.eye
        self.dist = np.linalg.norm(f)
        f /= self.dist
        r = np.cross(f, up); r /= np.linalg.norm(r)
        self.f, self.r, self.u = f, r, np.cross(r, f)
        self.W, self.H = W, H
        self.focal = 0.5 * H / np.tan(np.radians(vfov) / 2)

    def project(self, d):
        z = d @ self.f
        ok = z > 1e-6
        zs = np.where(ok, z, 1.0)
        return self.W / 2 + self.focal * (d @ self.r) / zs, self.H / 2 - self.focal * (d @ self.u) / zs, ok


class Canvas:
    def __init__(self, cam):
        self.cam = cam
        self.layers = {}
        self._pend = {}; self._pn = 0
        self._acc = {}                     # per layer and colour: the light the compiled kernel has deposited

    def use(self, name, blur=0.0):
        """draw into a named layer; each layer is softened by its own blur (px at 2160 rows) before the sum,
        which is how a thread gets a width."""
        if name not in self.layers:
            self.layers[name] = [np.zeros((self.cam.H * self.cam.W, 3), np.float32), blur]
        self.img = self.layers[name][0]

    def splat(self, x, y, w, col):
        """bilinear deposit of weights w (N,) with colours col (N,3) or (3,), batched: deposits of one colour
        are kept and summed into the image ten million at a time."""
        W, H = self.cam.W, self.cam.H
        x = x - 0.5; y = y - 0.5
        ok = (x > -1) & (x < W) & (y > -1) & (y < H) & (w > 0)
        col = np.asarray(col, float)
        if col.ndim == 2:
            col = col[ok]
        x, y, w = x[ok], y[ok], w[ok]
        i0 = np.floor(x).astype(np.int64); j0 = np.floor(y).astype(np.int64)
        fx = (x - i0).astype(np.float32); fy = (y - j0).astype(np.float32); w = w.astype(np.float32)
        for di, dj, ww in ((0, 0, (1 - fx) * (1 - fy)), (1, 0, fx * (1 - fy)), (0, 1, (1 - fx) * fy), (1, 1, fx * fy)):
            ii = i0 + di; jj = j0 + dj
            m = (ii >= 0) & (ii < W) & (jj >= 0) & (jj < H)
            idx = jj[m] * W + ii[m]
            wm = (w * ww)[m]
            if col.ndim == 2:
                img = self.img
                for c in range(3):
                    img[:, c] += np.bincount(idx, weights=wm * col[m, c], minlength=W * H).astype(np.float32)
            else:
                key = (id(self.img), tuple(np.round(col, 6)))
                g = self._pend.setdefault(key, [self.img, col, [], []])
                g[2].append(idx); g[3].append(wm)
                self._pn += len(idx)
        if self._pn > 10_000_000:
            self.flush()

    def flush(self):
        W, H = self.cam.W, self.cam.H
        for img, col, idxs, wms in self._pend.values():
            if not idxs:
                continue
            acc = np.bincount(np.concatenate(idxs), weights=np.concatenate(wms), minlength=W * H).astype(np.float32)
            img += acc[:, None] * np.asarray(col, np.float32)[None, :]
        self._pend = {}; self._pn = 0
        for img, col, acc in self._acc.values():
            img += acc.astype(np.float32)[:, None] * col[None, :]
        self._acc = {}

    def segments(self, sx, sy, w, valid, col, closed=True, jump=80.0, step=0.7):
        """curves (K,S) of screen points; draw each segment as points every `step` px carrying its light.
        col: (3,), (K,3) per curve, or (K,S,3) per point."""
        if closed:
            sx2 = np.roll(sx, -1, axis=1); sy2 = np.roll(sy, -1, axis=1)
            w2 = np.roll(w, -1, axis=1); v2 = np.roll(valid, -1, axis=1)
            a_x, a_y, a_w, a_v = sx, sy, w, valid
        else:
            a_x, a_y, a_w, a_v = sx[:, :-1], sy[:, :-1], w[:, :-1], valid[:, :-1]
            sx2, sy2, w2, v2 = sx[:, 1:], sy[:, 1:], w[:, 1:], valid[:, 1:]
        L = np.hypot(sx2 - a_x, sy2 - a_y)
        ok = a_v & v2 & np.isfinite(L) & (L < jump)
        a0x, a0y, a1x, a1y = a_x[ok], a_y[ok], sx2[ok], sy2[ok]
        fl = np.clip((jump - L[ok]) / (0.25 * jump), 0, 1)       # fade out over the last quarter before the cut, so that
        ww = 0.5 * (a_w[ok] + w2[ok]) * fl * fl * (3 - 2 * fl)   # a segment near it does not flicker on and off
        n = np.clip(np.ceil(L[ok] / step).astype(np.int64), 1, 400)
        col = np.asarray(col, float)
        K = _kernel()
        if K is not None and col.ndim == 1:
            if len(n):                     # one colour: walked and deposited in C, into this colour's sum
                key = (id(self.img), tuple(np.round(col, 6)))
                g = self._acc.get(key)
                if g is None:
                    g = self._acc[key] = [self.img, np.asarray(col, np.float32), np.zeros(self.cam.W * self.cam.H, np.float64)]
                arr = [np.ascontiguousarray(a, np.float64) for a in (a0x, a0y, a1x, a1y, ww)]
                nn = np.ascontiguousarray(n, np.int64)
                Dp = ctypes.POINTER(ctypes.c_double)
                K(*[a.ctypes.data_as(Dp) for a in arr], nn.ctypes.data_as(ctypes.POINTER(ctypes.c_longlong)),
                  len(nn), self.cam.W, self.cam.H, g[2].ctypes.data_as(Dp))
            return
        if col.ndim == 2:
            ck = col[np.nonzero(ok)[0]]
        elif col.ndim == 3:
            ck = col[:, :col.shape[1] - (0 if closed else 1)][ok]
        # in chunks of about four million drawn points
        cs = np.cumsum(n)
        bounds = np.searchsorted(cs, np.arange(0, cs[-1] if len(cs) else 0, 4_000_000)[1:])
        for lo, hi in zip(np.concatenate([[0], bounds]), np.concatenate([bounds, [len(n)]])):
            if hi <= lo:
                continue
            nn = n[lo:hi]
            rep = np.repeat(np.arange(hi - lo), nn)
            start = np.cumsum(nn) - nn
            frac = (np.arange(nn.sum()) - start[rep] + 0.5) / nn[rep]
            px = a0x[lo:hi][rep] + (a1x[lo:hi] - a0x[lo:hi])[rep] * frac
            py = a0y[lo:hi][rep] + (a1y[lo:hi] - a0y[lo:hi])[rep] * frac
            pw = (ww[lo:hi] / nn)[rep]
            if col.ndim == 1:
                self.splat(px, py, pw, col)
            else:
                self.splat(px, py, pw, ck[lo:hi][rep])

    def finish(self, exposure=1.0, bloom=((1.5, 0.6), (6, 0.35), (24, 0.22), (90, 0.12)), gamma=2.2,
               vignette=0.25, floor=(0.0016, 0.0011, 0.0008), auto=None, quiet=False):
        self.flush()
        W, H = self.cam.W, self.cam.H
        s = H / 2160.0
        im = np.zeros((H, W, 3), np.float32)
        for buf, blur in self.layers.values():
            b = buf.reshape(H, W, 3)
            if blur > 0:
                b = np.stack([gaussian_filter(b[..., c], blur * s) for c in range(3)], axis=-1)
            im += b
        if auto is not None:
            # exposure from the image itself: the given percentile of the lit pixels' brightest channel -> target
            pct, target = auto
            mx = im.max(axis=2)
            # "lit" against a high percentile, not the single brightest pixel, so it holds steady frame to frame
            lit = mx[mx > max(float(np.percentile(mx, 99.9)) * 1e-3, 1e-30)]
            # a frame with nothing lit (inside a black hole's shadow) keeps the given exposure: it is black anyway
            exposure = target / max(float(np.percentile(lit, pct)), 1e-30) if lit.size else exposure
            if not quiet:
                print(f'  auto exposure {exposure:.4g}')
        im *= exposure
        self.exposure_used = exposure
        self.hdr = im
        out = im.copy()
        from scipy.ndimage import zoom
        for sig, k in bloom:
            sg = sig * s
            f = max(1, int(sg // 3))                  # wide glows are blurred on a reduced copy, then enlarged
            for c in range(3):
                ch = im[..., c]
                if f > 1:
                    hh, ww = (H // f) * f, (W // f) * f
                    small = ch[:hh, :ww].reshape(hh // f, f, ww // f, f).mean(axis=(1, 3))
                    small = gaussian_filter(small, sg / f, mode='constant')
                    big = zoom(small, f, order=1)
                    pad = np.zeros_like(ch); pad[:big.shape[0], :big.shape[1]] = big[:H, :W]
                    out[..., c] += k * pad
                else:
                    out[..., c] += k * gaussian_filter(ch, sg, mode='constant')
        # filmic shoulder per channel (keeps hue, lets the hottest go to cream-white)
        a = out
        mapped = (a * (2.51 * a + 0.03)) / (a * (2.43 * a + 0.59) + 0.14)
        mapped = np.clip(mapped, 0, 1)
        yy, xx = np.mgrid[0:H, 0:W]
        rr = np.hypot((xx - W / 2) / (W / 2), (yy - H / 2) / (H / 2))
        mapped *= (1 - vignette * np.clip(rr - 0.35, 0, None) ** 2)[..., None]
        mapped = mapped + np.asarray(floor)[None, None, :] * (1 - mapped)
        return (np.clip(mapped, 0, 1) ** (1 / gamma) * 255 + 0.5).astype(np.uint8)


def train_profile(t, f, m, trains=24, tail=0.16, base=0.30, amp=1.0, seed=0):
    """Flow's particle trains along a fibre: bright heads with tails behind them, as an emission profile over the
    fibre parameter t. Each fibre f gets its own phase so the trains do not line up."""
    rng = np.random.default_rng(seed + 7919 * f)
    ph = rng.random()
    x = (t / TAU * trains + ph) % 1.0            # 0 at a head, rising toward the next head
    return base + amp * np.exp(-(1 - x) / tail * 1.0) * (x > 0) * (1.0)


def emitters_for_nodes(t, nodes, samples, ramp=None):
    """fibre curves for the given nodes: P (K,S,3), node of each curve (K,), family sign (K,), param (S,)."""
    import tortoise_geom as tg          # only the Tortoise-lines renders (scene.py) need it
    m = t['m']
    nodes = np.asarray(nodes)
    P, nn, ff, ts = tg.fibre_points(t, nodes, samples)
    K = len(nodes) * 2 * m
    return P.reshape(K, samples, 3), nn.reshape(K, samples)[:, 0], ff.reshape(K, samples)[:, 0], ts[:samples]
