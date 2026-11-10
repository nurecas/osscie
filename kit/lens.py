# Light bent by a Schwarzschild black hole, run forward: for an emitting point, where are its images on the sky
# of an observer at distance r_o, and how bright is each? Exact, from the orbit equation of light,
#   (du/dphi)^2 = 1/b^2 - u^2 + 2 M u^3,   u = 1/r,   b = impact parameter,
# in units of M (M = 1 here; scale positions by the hole's mass before calling).
#
# A ray traced back from the observer sweeps an angle dphi about the hole before it meets radius r_e. It meets
# r_e once on the way in (for any b) and, if b > b_c = 3 sqrt(3), once more on the way out after its closest
# approach. (An emitter farther out than the observer is met by rays leaving the observer away from the hole, and
# by rays that go in, turn and come out past the observer: the table holds both.) Strung together, inbound from b = 0 to b_max(r_e) and then outbound from b_max back down to b_c,
# dphi rises monotonically from 0 to infinity (the outbound sweep winds without end as b -> b_c: the photon
# sphere). So each wanted sweep has exactly one ray. An emitter at angle psi from the observer, as seen from
# the hole, is reached by sweeps psi, 2pi - psi (the other way round), 2pi + psi, 4pi - psi, ... : its direct
# image, the image round the far side, and the images that go round once, twice ... the photon ring, each a
# copy of the whole sky about e^pi ~ 23 times thinner than the one before.
import numpy as np

BC = 3 * np.sqrt(3.0)


def _gl(n):
    x, w = np.polynomial.legendre.leggauss(n)
    return 0.5 * (x + 1), 0.5 * w            # on [0, 1]


_X16, _W16 = _gl(16)
_X32, _W32 = _gl(32)


def turning_u(b):
    """inverse radius of closest approach for b > b_c (root of 2u^3 - u^2 + 1/b^2 = 0 below 1/3)."""
    q = 1 / (2 * b * b) - 1 / 108
    A = np.arccos(np.clip(-108 * q, -1, 1))
    return 1 / 6 + np.cos(A / 3 - 2 * np.pi / 3) / 3


def G(b, u):
    """sweep from inverse radius u in to the turning point: integral_u^{u_t} du'/sqrt(P), P = 1/b^2 - u'^2 + 2u'^3,
    with u' = u_t - w^2 so the end point is no longer singular; the integrand still peaks near w = 0 as b -> b_c
    (the log winding), so the range is cut into panels shrinking by 10 toward it. b, u broadcast."""
    b, u = np.broadcast_arrays(np.asarray(b, float), np.asarray(u, float))
    ut = turning_u(b)
    W = np.sqrt(np.maximum(ut - u, 0))
    out = np.zeros_like(W)
    edges = [1.0] + [10.0 ** -k for k in range(1, 13)] + [0.0]
    for hi, lo in zip(edges[:-1], edges[1:]):
        w = W[..., None] * (lo + (hi - lo) * _X16)              # (..., 16)
        up = ut[..., None] - w * w
        Q = (1 - 2 * ut[..., None]) * (up + ut[..., None]) - 2 * up * up
        out += (W * (hi - lo)) * np.sum(_W16 * 2 / np.sqrt(np.maximum(Q, 1e-300)), axis=-1)
    return out


def direct(b, uo, ue):
    """inbound sweep from uo to ue for b < b_c (no turning point): clustered toward ue, where P is smallest."""
    b, uo, ue = np.broadcast_arrays(np.asarray(b, float), np.asarray(uo, float), np.asarray(ue, float))
    out = np.zeros_like(b)
    edges = [1.0] + [10.0 ** -k for k in range(1, 9)] + [0.0]
    L = ue - uo
    for hi, lo in zip(edges[:-1], edges[1:]):
        y = lo + (hi - lo) * _X16                                  # distance from ue, as a fraction of L
        u = ue[..., None] - L[..., None] * y
        P = 1 / (b[..., None] ** 2) - u * u + 2 * u ** 3
        out += (L * (hi - lo)) * np.sum(_W16 / np.sqrt(np.maximum(P, 1e-300)), axis=-1)
    return out


class Table:
    """the sweep -> observer angle map for one observer distance r_o (units of M), over emitter radii.
    theta is the angle at the observer between the ray and the direction to the hole. Under 90 degrees the ray
    leaves the observer toward the hole. Over 90 it leaves away from it, which only reaches emitters farther out
    than the observer: that is what lets a camera inside the torus, near the central hole, see the torus round it."""

    def __init__(self, ro, re_max=None, nr=180, nb=2400, nphi=8000, phimax=4.6 * np.pi):
        self.ro = float(ro)
        uo = 1 / self.ro
        self.k = np.sqrt(1 - 2 / self.ro) / self.ro                # sin(theta) = b * k
        re_max = re_max or max(0.92 * self.ro, 60.0)
        self.lre = np.linspace(np.log(3.03), np.log(re_max), nr)
        self.phi = np.linspace(0, phimax, nphi)
        self.dphi = self.phi[1] - self.phi[0]
        bmo = self.ro / np.sqrt(1 - 2 / self.ro)                     # the ray that leaves the observer sideways
        th_c = np.arcsin(min(BC * self.k, 1.0))                       # the edge of the shadow
        y = np.linspace(0, 11, nb)[1:]
        lin = np.linspace(0, BC, nb // 2, endpoint=False)
        ttab = np.empty((nr, nphi))
        for i, lr in enumerate(self.lre):
            re = np.exp(lr); ue = 1 / re
            if re <= self.ro:
                # in toward the hole, meeting r_e on the way in: b from 0 to bmax(r_e)
                bmax = re / np.sqrt(1 - 2 / re)
                b1 = np.concatenate([lin, BC + (bmax - BC) * np.linspace(0, 1, nb // 2) ** 1.5])
                d1 = np.where(b1 < BC, direct(np.maximum(b1, 1e-9), uo, ue), 0.0)
                hi = b1 >= BC; bb = np.maximum(b1[hi], BC * (1 + 1e-15))
                d1[hi] = G(bb, uo) - G(bb, ue)
                # past the closest approach and out again to r_e: b from bmax(r_e) down to b_c
                b2 = BC + (bmax - BC) * 10.0 ** (-y)
                th = np.arcsin(np.clip(np.concatenate([b1, b2]) * self.k, 0, 1))
            else:
                # farther out than the observer. First the rays that leave the observer away from the hole and meet
                # r_e directly (b from 0 to bmo: the angle runs from 180 degrees down to 90) ...
                b1 = np.concatenate([lin, BC + (bmo - BC) * np.linspace(0, 1, nb // 2) ** 1.5])
                d1 = np.where(b1 < BC, direct(np.maximum(b1, 1e-9), ue, uo), 0.0)
                hi = b1 >= BC; bb = np.maximum(b1[hi], BC * (1 + 1e-15))
                d1[hi] = G(bb, ue) - G(bb, uo)
                # ... then those that leave toward it, pass their closest approach and go out to r_e (b from bmo to b_c)
                b2 = BC + (bmo - BC) * 10.0 ** (-y)
                th = np.concatenate([np.pi - np.arcsin(np.clip(b1 * self.k, 0, 1)), np.arcsin(np.clip(b2 * self.k, 0, 1))])
            d2 = G(b2, uo) + G(b2, ue)
            phis = np.maximum.accumulate(np.concatenate([d1, d2]))   # monotone (quadrature noise at the winding's end)
            keep = np.concatenate([[True], np.diff(phis) > 1e-12])
            ttab[i] = np.interp(self.phi, phis[keep], th[keep], right=th_c)
        self.th = ttab
        self.dth = np.gradient(ttab, self.dphi, axis=1)              # d theta / d sweep

    def lookup(self, re, phi):
        """bilinear in (log r_e, sweep): the observer angle and its derivative with respect to the sweep."""
        x = (np.log(re) - self.lre[0]) / (self.lre[1] - self.lre[0])
        y = phi / self.dphi
        x = np.clip(x, 0, len(self.lre) - 1.0001)
        y = np.clip(y, 0, len(self.phi) - 1.0001)
        i = x.astype(np.int64); j = y.astype(np.int64)
        fx = x - i; fy = y - j
        def bil(T):
            return ((T[i, j] * (1 - fx) + T[i + 1, j] * fx) * (1 - fy) +
                    (T[i, j + 1] * (1 - fx) + T[i + 1, j + 1] * fx) * fy)
        return bil(self.th), bil(self.dth)


def images(P, hole, mass, eye, table, orders=(0, 1, 2, 3), mu_max=60.0):
    # the table's sweeps are for its own observer distance; the observer's actual distance sets the sky angle
    """images of world points P (N,3) through a hole of the given mass at `hole`, seen from `eye`.
    Returns a list per order of (direction (N,3) unit vectors from the eye, magnification (N,), valid (N,))."""
    rel = (P - hole) / mass                      # emitter, units of M, from the hole
    obs = (eye - hole) / mass
    ro = np.linalg.norm(obs)
    zhat = obs / ro                              # hole -> observer
    re = np.linalg.norm(rel, axis=1)
    cpsi = np.clip(rel @ zhat / np.maximum(re, 1e-12), -1, 1)
    psi = np.arccos(cpsi)                        # angle at the hole between observer and emitter
    perp = rel - np.outer(rel @ zhat, zhat)
    pn = np.linalg.norm(perp, axis=1)
    nhat = perp / np.maximum(pn, 1e-12)[:, None]
    # where nhat is undefined (emitter on the axis) any perpendicular will do
    bad = pn < 1e-9
    if np.any(bad):
        a = np.cross(zhat, [0.0, 0.0, 1.0]); a = a if np.linalg.norm(a) > 1e-6 else np.cross(zhat, [1.0, 0, 0])
        nhat[bad] = a / np.linalg.norm(a)
    ok_r = (re > 3.03) & (re < np.exp(table.lre[-1]))
    # unlensed angle from the hole's direction, for the magnification
    beta = np.arctan2(re * np.sin(psi), ro - re * cpsi)
    dbeta = re * (ro * cpsi - re) / (ro * ro - 2 * ro * re * cpsi + re * re)
    out = []
    ka = np.sqrt(1 - 2 / ro) / ro                # the table is for a distance near ro: rescale its angles to ro
    for n in orders:
        k, odd = divmod(n, 2)
        if odd == 0:
            phi = psi + 2 * np.pi * k; side = 1.0; dsign = 1.0
        else:
            phi = 2 * np.pi * (k + 1) - psi; side = -1.0; dsign = -1.0
        tt, dtt = table.lookup(np.minimum(np.maximum(re, 3.03), np.exp(table.lre[-1])), phi)
        s = np.clip(np.sin(tt) * (ka / table.k), 0, 1)
        th = np.where(tt > np.pi / 2, np.pi - np.arcsin(s), np.arcsin(s))
        valid = ok_r & (phi < table.phi[-1])
        dth = dtt * (ka / table.k) * dsign                                   # d theta / d psi
        mu = np.abs(np.sin(th) * dth / np.maximum(np.abs(np.sin(beta) * dbeta), 1e-12))
        mu = np.minimum(mu, mu_max)
        d = -zhat[None, :] * np.cos(th)[:, None] + (side * np.sin(th))[:, None] * nhat
        if n == 0:
            # beyond the table: the direct image, unbent
            far = re >= np.exp(table.lre[-1])
            if np.any(far):
                dd = P[far] - eye
                d[far] = dd / np.linalg.norm(dd, axis=1)[:, None]
                mu = np.where(far, 1.0, mu); valid = np.where(far, re > 3.03, valid)
        out.append((d, mu, valid))
    return out
