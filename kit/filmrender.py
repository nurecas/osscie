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
    """sweep tables by observer distance (in each hole's own masses), reused while the distance changes little."""
    def __init__(self):
        self.t = {}

    def __call__(self, ro, central=False):
        if not central and ro > 400:
            ro = 3000.0                    # small holes far away: the sweep hardly depends on the distance
        key = round(float(np.log(ro)) * (40 if central else 6))
        if key not in self.t:
            if len(self.t) > 40:
                self.t.pop(next(iter(self.t)))
            self.t[key] = lens.Table(float(np.exp(key / (40 if central else 6))))
        return self.t[key]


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
        (d1, m1, v1), = lens.images(centres[h][None], centres[a], mass[a], eye, tables(ro, a == 0), orders=(0,))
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
    by point (default: when the camera is within 60 of its masses). Returns the 8-bit image and the exposure used."""
    centres, mass, parent = holes
    R, mu_c, ok_c, Rp, mu_p, ok_p = carries(cam.eye, centres, mass, parent, tables)
    ro0 = np.linalg.norm(cam.eye - centres[0]) / mass[0]
    main = tables(ro0, True)
    exact = (ro0 < 60) if exact is None else exact
    cv = pr.Canvas(cam)
    cv.use('flow', blur)
    Dc = cam.dist if cue is None else cue

    def draw(P, I, D2, chir, hole, orders, carry=None, mu_extra=1.0):
        k, kk = P.shape[:2]
        flat = P.reshape(-1, 3)
        valid_pt = np.isfinite(flat).all(1)
        flat = np.where(valid_pt[:, None], flat, 50.0)
        if hole == 0:
            tab = main
        else:
            tab = tables(np.linalg.norm(cam.eye - centres[hole]) / mass[hole])
        ims = lens.images(flat, centres[hole], mass[hole], cam.eye, tab, orders=orders, mu_max=40.0)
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
                    if not exact:
                        if ok_c[h]:
                            draw(P[sel], I[sel], D2[sel], ch[sel], int(h), (0, 1, 2), carry=R[h], mu_extra=mu_c[h])
                        continue
                    # near the centre: the far-side images round each small hole are tiny, carried rigidly; the
                    # direct image is bent by its own holes, then by the central hole point by point
                    if ok_c[h]:
                        draw(P[sel], I[sel], D2[sel], ch[sel], int(h), (1, 2), carry=R[h], mu_extra=mu_c[h])
                    if not ok_p[h]:
                        continue
                    Ps = P[sel]; k_, kk_ = Ps.shape[:2]
                    flat = Ps.reshape(-1, 3)
                    vpt = np.isfinite(flat).all(1)
                    flat = np.where(vpt[:, None], flat, 50.0)
                    tab = tables(np.linalg.norm(cam.eye - centres[h]) / mass[h])
                    (d, mu, v), = lens.images(flat, centres[h], mass[h], cam.eye, tab, orders=(0,), mu_max=40.0)
                    d = d @ Rp[h].T
                    dist = np.sqrt(D2[sel]).reshape(-1)
                    vP.append((cam.eye + d * dist[:, None]).reshape(k_, kk_, 3))
                    vW.append((mu * mu_p[h] * I[sel].reshape(-1) / D2[sel].reshape(-1)).reshape(k_, kk_))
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
