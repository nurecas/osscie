# One film frame, drawn the original way: every particle's trail as a curve, its light bent by the black holes.
#   - A trail in a whirlpool or an eddy is bent by that eddy's hole (its direct image, and the image round the
#     far side), then carried by the bending of the holes outside it.
#   - Every trail also appears in the central hole's photon ring, bent there exactly (once, twice and three
#     times round).
#   - With the camera near the central hole (inside the torus, in its throat) a rigid carry is not enough: the
#     central hole bends each point differently. Then every point of a direct image is bent by its own holes and
#     then by the central hole exactly, point by point.
#   - Points very near the camera fade out, as a lens would blur them, instead of crossing the frame as streaks.
# Light per segment: magnification × emission × time / distance², the light a moving glowing point sends to the eye.
import numpy as np
import lens, pr

EMBER = np.array([0.40, 0.085, 0.016])            # Flow's #a4300a: where the light gathers it runs to cream
COL_P = EMBER * np.array([1.02, 1.0, 0.96])
COL_M = EMBER * np.array([0.96, 0.99, 1.05])


def rot_between(a, b):
    v = np.cross(a, b); c = float(np.dot(a, b)); s = np.linalg.norm(v)
    if s < 1e-12:
        return np.eye(3)
    k = v / s
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + s * K + (1 - c) * K @ K


class Tables:
    """sweep tables by observer distance (in each hole's own masses), reused while the distance changes little.
    A table is exact only at its own distance, and the images move when one table gives way to the next: by tens of
    pixels at 4K for a whirlpool near the camera, by hundreds for the central hole with the camera in its throat. So
    the central hole gets a table for its exact distance every frame, and a hole nearer than BLEND masses gets the
    two tables either side of its distance (pair), its images blended from both, so that they move smoothly."""
    STEPS = 6                              # tables per factor e of distance (18 % apart)
    # 290 masses, on a table. Measured at 4K, a step between tables moves a direct image by (median, 99 % of points):
    # 1.8 and 4.7 px at 100-200 masses, 0.8 and 2.1 px at 200-300, 0.5 and 1.4 px at 300-400, less farther out; the
    # images round the far side by under 0.3 px at any distance. So only direct images nearer than this are blended.
    BLEND = float(np.exp(34 / 6))

    def __init__(self):
        self.t = {}
        self.central = None

    def node(self, k):
        if k not in self.t:
            if len(self.t) > 40:
                self.t.pop(next(iter(self.t)))
            self.t[k] = lens.Table(float(np.exp(k / self.STEPS)))
        return self.t[k]

    def exact(self, ro):
        """the table for exactly this distance (the central hole: one each frame)"""
        if self.central is None or self.central[0] != ro:
            self.central = (ro, lens.Table(float(ro)))
        return self.central[1]

    def pair(self, ro):
        """(table below, table above or None, weight of the one above) for a hole's distance ro"""
        x = float(np.log(min(ro, 3000.0))) * self.STEPS
        if ro >= self.BLEND:                   # (at BLEND the blend is wholly the table there: no step)
            return self.node(int(round(x))), None, 0.0
        k = int(np.floor(x))
        return self.node(k), self.node(k + 1), x - k

    def __call__(self, ro, central=False):
        if central:
            return self.exact(ro)
        a, b, w = self.pair(ro)
        return a if b is None or w < 0.5 else b


def images_blend(P, hole, mass, eye, tabs, orders, mu_max):
    """lens.images through a pair of tables (Tables.pair), blended by the weight: the images move smoothly as the
    distance changes. Where only one of the two has an image, it is faded by its weight."""
    a, b, w = tabs
    if b is None or w <= 0.0:
        return lens.images(P, hole, mass, eye, a, orders=orders, mu_max=mu_max)
    A = lens.images(P, hole, mass, eye, a, orders=orders, mu_max=mu_max)
    B = lens.images(P, hole, mass, eye, b, orders=orders, mu_max=mu_max)
    out = []
    for (da, ma, va), (db, mb, vb) in zip(A, B):
        d = np.where((va & vb)[:, None], (1 - w) * da + w * db, np.where(va[:, None], da, db))
        d = d / np.maximum(np.linalg.norm(d, axis=1), 1e-12)[:, None]
        mu = np.where(va, (1 - w) * ma, 0.0) + np.where(vb, w * mb, 0.0)
        out.append((d, mu, va | vb))
    return out


def carries(eye, centres, mass, parent, tables, mu_cap=3.0):
    """each hole's rigid carry by the holes outside it: a rotation of the view direction and a magnification.
    Also the carry by the holes outside it but the central one (Rp, mup, okp), for when the central hole's bending
    is applied point by point."""
    n = len(centres)
    R = np.tile(np.eye(3), (n, 1, 1)); mu = np.ones(n); ok = np.ones(n, bool)
    Rp = np.tile(np.eye(3), (n, 1, 1)); mup = np.ones(n); okp = np.ones(n, bool)
    for h in range(1, n):
        a = parent[h]
        d0 = centres[h] - eye; d0 /= np.linalg.norm(d0)
        ro = np.linalg.norm(eye - centres[a]) / mass[a]
        tabs = (tables.exact(ro), None, 0.0) if a == 0 else tables.pair(ro)
        (d1, m1, v1), = images_blend(centres[h][None], centres[a], mass[a], eye, tabs, (0,), 60.0)
        if not v1[0]:
            ok[h] = False
            if a != 0: okp[h] = False
            continue
        Rh = rot_between(d0, d1[0])
        R[h] = R[a] @ Rh
        mu[h] = mu[a] * min(float(m1[0]), mu_cap)
        ok[h] = ok[a]
        if a != 0:
            Rp[h] = Rh; mup[h] = min(float(m1[0]), mu_cap)
    return R, mu, ok, Rp, mup, okp


def render_frame(cam, pops, holes, tables, exposure=('auto', 98, 0.69), trail_tau=0.35, near_pow=2.4, near_floor=0.08,
                 blur=1.0, ring_sub=3, chunk=120_000, norm=1.0, fade=1.0, cue=None, near_clip=(0.015, 0.06), exact=None):
    """pops: list of (trails (N,K,3) float32 with NaN gaps, chirality (N,), owner hole (N,), weight).
    holes: (centres, masses, parents). cue: the distance the depth cue is measured against (default: to the target).
    near_clip: points nearer than these (world units) fade out. exact: bend direct images by the central hole point
    by point (default: with the camera within 52 of its masses, carried rigidly beyond 68, and crossfaded between,
    so that the change does not show). Returns the 8-bit image and the exposure used."""
    centres, mass, parent = holes
    R, mu_c, ok_c, Rp, mu_p, ok_p = carries(cam.eye, centres, mass, parent, tables)
    ro0 = np.linalg.norm(cam.eye - centres[0]) / mass[0]
    main = tables.exact(ro0)
    if exact is None:                      # wr: the share of the rigidly carried direct images
        x = float(np.clip((ro0 - 52.0) / 16.0, 0, 1)); wr = x * x * (3 - 2 * x)
    else:
        wr = 0.0 if exact else 1.0
    cv = pr.Canvas(cam)
    cv.use('flow', blur)
    Dc = cam.dist if cue is None else cue

    def draw(P, I, D2, chir, hole, orders, carry=None, mu_extra=1.0):
        k, kk = P.shape[:2]
        flat = P.reshape(-1, 3)
        valid_pt = np.isfinite(flat).all(1)
        flat = np.where(valid_pt[:, None], flat, 50.0)
        if hole == 0:
            ims = lens.images(flat, centres[0], mass[0], cam.eye, main, orders=orders, mu_max=40.0)
        else:
            ro_h = np.linalg.norm(cam.eye - centres[hole]) / mass[hole]
            tabs = tables.pair(ro_h)
            if tabs[1] is None or 0 not in orders:
                ims = lens.images(flat, centres[hole], mass[hole], cam.eye, tables(ro_h), orders=orders, mu_max=40.0)
            else:                          # the direct image blended; round the far side, the nearest table will do
                rest = tuple(o for o in orders if o != 0)
                ims = images_blend(flat, centres[hole], mass[hole], cam.eye, tabs, (0,), 40.0)
                if rest:
                    ims = ims + lens.images(flat, centres[hole], mass[hole], cam.eye, tables(ro_h), orders=rest, mu_max=40.0)
        for (d, mu, v) in ims:
            if carry is not None:
                d = d @ carry.T
            sx, sy, okp = cam.project(d)
            w = (mu * I.reshape(-1) / D2.reshape(-1) * mu_extra).reshape(k, kk)
            vv = (v & okp & valid_pt).reshape(k, kk)
            sxr, syr = sx.reshape(k, kk), sy.reshape(k, kk)
            for sgn, col in ((1, COL_P), (-1, COL_M)):
                rows = chir == sgn
                if rows.any():
                    cv.segments(sxr[rows], syr[rows], w[rows], vv[rows], col, closed=False, jump=60.0)

    def draw_central0(Pv, W, V, chir):
        """direct images of points already bent by their own holes (Pv: where they seem to be), bent now by the
        central hole, exactly"""
        k, kk = Pv.shape[:2]
        (d, mu, v), = lens.images(Pv.reshape(-1, 3), centres[0], mass[0], cam.eye, main, orders=(0,), mu_max=40.0)
        sx, sy, okp = cam.project(d)
        w = (W.reshape(-1) * mu).reshape(k, kk)
        vv = (V.reshape(-1) & v & okp).reshape(k, kk)
        sxr, syr = sx.reshape(k, kk), sy.reshape(k, kk)
        for sgn, col in ((1, COL_P), (-1, COL_M)):
            rows = chir == sgn
            if rows.any():
                cv.segments(sxr[rows], syr[rows], w[rows], vv[rows], col, closed=False, jump=60.0)

    def smooth(x, a, b):
        t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)

    for trails, chir, own, weight in pops:
        if weight <= 0 or not len(trails):
            continue
        N, K, _ = trails.shape
        age = (K - 1 - np.arange(K)) / max(K - 1, 1)
        fade_k = np.exp(-age / trail_tau)
        for a in range(0, N, chunk):
            P = trails[a:a + chunk].astype(np.float64)
            ch = chir[a:a + chunk]; ow = own[a:a + chunk]
            depth = np.nan_to_num((P - cam.eye) @ cam.f, nan=1e9)
            near = np.clip(1 - (depth - 0.55 * Dc) / (1.2 * Dc), 0, 1)
            D2 = np.nan_to_num(np.sum((P - cam.eye) ** 2, axis=2), nan=1.0)
            I = fade_k[None, :] * (near_floor + (1 - near_floor) * near ** near_pow) * (weight * norm) \
                * smooth(np.sqrt(D2), *near_clip)
            # the centre's own trails: direct, far side, and the photon ring
            s0 = np.nonzero(ow == 0)[0]
            if len(s0):
                draw(P[s0], I[s0], D2[s0], ch[s0], 0, (0, 1, 2, 3))
            # each eddy's trails through its own hole, carried by the holes outside it
            se = np.nonzero(ow > 0)[0]
            if len(se):
                order = se[np.argsort(ow[se], kind='stable')]
                hs, starts = np.unique(ow[order], return_index=True)
                bounds = list(starts) + [len(order)]
                vP, vW, vV, vC = [], [], [], []
                for h, i0, i1 in zip(hs, bounds[:-1], bounds[1:]):
                    sel = order[i0:i1]
                    if wr >= 1.0:
                        if ok_c[h]:
                            draw(P[sel], I[sel], D2[sel], ch[sel], int(h), (0, 1, 2), carry=R[h], mu_extra=mu_c[h])
                        continue
                    # near the centre: the far-side images round each small hole are tiny, carried rigidly; the
                    # direct image is bent by its own holes, then by the central hole point by point (in the
                    # crossfade, also carried rigidly, the two weighted wr and 1 - wr)
                    if ok_c[h]:
                        draw(P[sel], I[sel], D2[sel], ch[sel], int(h), (1, 2), carry=R[h], mu_extra=mu_c[h])
                        if wr > 0.0:
                            draw(P[sel], I[sel] * wr, D2[sel], ch[sel], int(h), (0,), carry=R[h], mu_extra=mu_c[h])
                    if not ok_p[h]:
                        continue
                    Ps = P[sel]; k_, kk_ = Ps.shape[:2]
                    flat = Ps.reshape(-1, 3)
                    vpt = np.isfinite(flat).all(1)
                    flat = np.where(vpt[:, None], flat, 50.0)
                    (d, mu, v), = images_blend(flat, centres[h], mass[h], cam.eye,
                                               tables.pair(np.linalg.norm(cam.eye - centres[h]) / mass[h]), (0,), 40.0)
                    d = d @ Rp[h].T
                    dist = np.sqrt(D2[sel]).reshape(-1)
                    vP.append((cam.eye + d * dist[:, None]).reshape(k_, kk_, 3))
                    vW.append((mu * mu_p[h] * (1.0 - wr) * I[sel].reshape(-1) / D2[sel].reshape(-1)).reshape(k_, kk_))
                    vV.append((v & vpt).reshape(k_, kk_)); vC.append(ch[sel])
                if vP:
                    draw_central0(np.concatenate(vP), np.concatenate(vW), np.concatenate(vV), np.concatenate(vC))
                # and in the central photon ring (a share of them: their images there are tiny)
                sr = se[::ring_sub]
                draw(P[sr], I[sr] * ring_sub, D2[sr], ch[sr], 0, (1, 2, 3))
    if exposure[0] == 'auto':
        img = cv.finish(auto=(exposure[1], exposure[2]), quiet=True)
    else:
        img = cv.finish(exposure=exposure[1], quiet=True)
    if fade < 1:
        img = (img.astype(np.float32) * fade + 0.5).astype(np.uint8)
    return img, cv.exposure_used
