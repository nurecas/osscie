// The moving whirlpool field (field2.py), compiled: Flow's field on the round Hopf torus, with the gaps between the
// threads on a lattice that turns round the tube as the threads counter-rotate (alpha). Each gap carries a rosette
// whirlpool of m petals; the petal tips carry smaller ones. Also: which eddy each point is in, for the lensing.
// Built by field2.py with whatever compiler is there:
//   macOS   cc -O3 -ffast-math -shared -fPIC -o flowkernel2.dylib flowkernel2.c            (all cores, libdispatch)
//   Linux   cc -O3 -ffast-math -fopenmp -shared -fPIC -o flowkernel2.so flowkernel2.c      (all cores, OpenMP)
//   Windows gcc -O3 -ffast-math -fopenmp -shared -o flowkernel2.dll flowkernel2.c         (MinGW), or cl /O2 /openmp /LD
#include <math.h>
#include <stddef.h>          /* size_t: on macOS dispatch.h brought it in; Linux/Windows need it */
#if defined(__APPLE__)
#include <dispatch/dispatch.h>
#endif
#if defined(_WIN32)
#define EXPORT __declspec(dllexport)
#else
#define EXPORT
#endif

#define PI 3.14159265358979323846
#define TAU 6.28318530717958647692

typedef struct {
    double C, K, S, tang, petal, m, turb, gain1, gain2, alpha, subR, time;   // S: the stretch along the axis
    int nk; const double *tk, *tc, *tph, *tw;
    int rrn; const double *rr;
    const double *p, *chir; double *vel; long N;
    int *owner;
} Params;

static inline double rrAt(const Params *P, double v) {
    double x = fmod(v / TAU, 1.0); if (x < 0) x += 1.0;
    x *= P->rrn; int i = (int)x; double f = x - i;
    return P->rr[i % P->rrn] * (1 - f) + P->rr[(i + 1) % P->rrn] * f;
}
static inline void surf(const Params *P, double u, double v, double *o) {
    double D = P->C - sin(v);
    o[0] = cos(u) / D; o[1] = sin(u) / D; o[2] = P->S * cos(v) / (P->K * D);
}
static inline void siteFrame(const Params *P, double u, double v, double *n, double *ta, double *tb) {
    double D = P->C - sin(v), su = sin(u), cu = cos(u), sv = sin(v), cv = cos(v);
    double du[3] = { -su / D, cu / D, 0 };
    double dv[3] = { cu * cv / (D * D), su * cv / (D * D), P->S * (1 - P->C * sv) / P->K / (D * D) };
    n[0] = du[1] * dv[2] - du[2] * dv[1]; n[1] = du[2] * dv[0] - du[0] * dv[2]; n[2] = du[0] * dv[1] - du[1] * dv[0];
    double l = sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]); n[0] /= l; n[1] /= l; n[2] /= l;
    ta[0] = -su; ta[1] = cu; ta[2] = 0;
    tb[0] = n[1] * ta[2] - n[2] * ta[1]; tb[1] = n[2] * ta[0] - n[0] * ta[2]; tb[2] = n[0] * ta[1] - n[1] * ta[0];
}
// Flow's rosette force from one whirlpool: settle onto the petal ring, spin round it, flatten into its disc
static inline void rosette(const Params *P, const double *p, const double *c, const double *ax, const double *ta,
                           const double *tb, double rr, double gain, double *vel) {
    double d[3] = { p[0] - c[0], p[1] - c[1], p[2] - c[2] };
    double r2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2], capR = rr * 2.6;
    if (r2 > 9.0 * capR * capR) return;
    double along = d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2];
    double rp[3] = { d[0] - along * ax[0], d[1] - along * ax[1], d[2] - along * ax[2] };
    double rl = sqrt(rp[0] * rp[0] + rp[1] * rp[1] + rp[2] * rp[2]) + 1e-5;
    double rd[3] = { rp[0] / rl, rp[1] / rl, rp[2] / rl };
    double cap = exp(-r2 / (capR * capR));
    double ang = atan2(rd[0] * tb[0] + rd[1] * tb[1] + rd[2] * tb[2], rd[0] * ta[0] + rd[1] * ta[1] + rd[2] * ta[2]);
    double target = rr * (1.0 - P->petal * 0.5 * (1.0 - cos(P->m * ang)));
    double k1 = 3.2 * (target - rl), g = gain * cap;
    double cx = ax[1] * rd[2] - ax[2] * rd[1], cy = ax[2] * rd[0] - ax[0] * rd[2], cz = ax[0] * rd[1] - ax[1] * rd[0];
    vel[0] += g * (k1 * rd[0] + 2.6 * cx - 3.0 * along * ax[0]);
    vel[1] += g * (k1 * rd[1] + 2.6 * cy - 3.0 * along * ax[1]);
    vel[2] += g * (k1 * rd[2] + 2.6 * cz - 3.0 * along * ax[2]);
}
static inline void petals(const Params *P, const double *p, const double *c, const double *n, const double *ta,
                          const double *tb, double rr, double *vel) {
    double d[3] = { p[0] - c[0], p[1] - c[1], p[2] - c[2] };
    double dn = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
    double rp[3] = { d[0] - dn * n[0], d[1] - dn * n[1], d[2] - dn * n[2] };
    double a0 = floor(atan2(rp[0] * tb[0] + rp[1] * tb[1] + rp[2] * tb[2], rp[0] * ta[0] + rp[1] * ta[1] + rp[2] * ta[2]) * P->m / TAU + 0.5);
    for (int k = -1; k <= 1; k++) {
        double th = (a0 + k) * TAU / P->m, ct = cos(th), st = sin(th);
        double pc[3] = { c[0] + rr * (ct * ta[0] + st * tb[0]), c[1] + rr * (ct * ta[1] + st * tb[1]), c[2] + rr * (ct * ta[2] + st * tb[2]) };
        rosette(P, p, pc, n, ta, tb, rr * P->subR, P->gain2, vel);
    }
}
static inline void uvOf(const Params *P, const double *p, double *u, double *v) {
    double r = sqrt(p[0] * p[0] + p[1] * p[1]); if (r < 1e-4) r = 1e-4;
    *u = atan2(p[1], p[0]); *v = atan2(P->C - 1.0 / r, p[2] / P->S * P->K / r);
}

static void one(const Params *P, long i) {
    const double *p = P->p + 3 * i;
    double ch = P->chir[i], u, v;
    uvOf(P, p, &u, &v);
    double su = sin(u), cu = cos(u), sv = sin(v), cv = cos(v), D = P->C - sv;
    double t0 = ch * D * (-su) + cu * cv, t1 = ch * D * cu + su * cv, t2 = P->S * (1.0 - P->C * sv) / P->K;
    double tn = sqrt(t0 * t0 + t1 * t1 + t2 * t2); if (tn < 1e-12) tn = 1e-12;
    double vel[3] = { P->tang * t0 / tn, P->tang * t1 / tn, P->tang * t2 / tn };
    double x = u * P->m / PI - 1.0, y = (v + P->alpha) * P->m / PI;
    double s0 = floor(x + 0.5), d0 = floor(y + 0.5);
    double b1 = 1e9, b2 = 1e9, c1[3] = {0}, c2[3] = {0}, n1[3] = {0}, n2[3] = {0}, a1[3] = {0}, a2[3] = {0}, e1[3] = {0}, e2[3] = {0}, r1 = 0, r2 = 0;
    for (int ii = -1; ii <= 1; ii++) for (int jj = -1; jj <= 1; jj++) {
        double s = s0 + ii, d = d0 + jj;
        double par = fmod(s - d, 2.0); if (par < 0) par += 2.0;
        if (par > 0.5) continue;
        double us = PI * (s + 1.0) / P->m, vs = PI * d / P->m - P->alpha;
        double c[3], n[3], ta[3], tb[3];
        surf(P, us, vs, c); siteFrame(P, us, vs, n, ta, tb);
        double rr = rrAt(P, vs);
        rosette(P, p, c, n, ta, tb, rr, P->gain1, vel);
        double dx = p[0] - c[0], dy = p[1] - c[1], dz = p[2] - c[2], dist = sqrt(dx * dx + dy * dy + dz * dz);
        if (dist < b1) {
            b2 = b1; for (int q = 0; q < 3; q++) { c2[q] = c1[q]; n2[q] = n1[q]; a2[q] = a1[q]; e2[q] = e1[q]; } r2 = r1;
            b1 = dist; for (int q = 0; q < 3; q++) { c1[q] = c[q]; n1[q] = n[q]; a1[q] = ta[q]; e1[q] = tb[q]; } r1 = rr;
        } else if (dist < b2) {
            b2 = dist; for (int q = 0; q < 3; q++) { c2[q] = c[q]; n2[q] = n[q]; a2[q] = ta[q]; e2[q] = tb[q]; } r2 = rr;
        }
    }
    petals(P, p, c1, n1, a1, e1, r1, vel);
    if (b2 < 1e8) petals(P, p, c2, n2, a2, e2, r2, vel);
    if (P->turb > 0) {
        for (int k = 0; k < P->nk; k++) {
            double ph = p[0] * P->tk[3 * k] + p[1] * P->tk[3 * k + 1] + p[2] * P->tk[3 * k + 2] + P->tph[k] + P->tw[k] * P->time;
            double cc = cos(ph) * P->turb;
            vel[0] += cc * P->tc[3 * k]; vel[1] += cc * P->tc[3 * k + 1]; vel[2] += cc * P->tc[3 * k + 2];
        }
    }
    P->vel[3 * i] = vel[0]; P->vel[3 * i + 1] = vel[1]; P->vel[3 * i + 2] = vel[2];
}

// which eddy a point is in: the nearest eddy within twice its ring, else the nearest whirlpool within 2.2 rings,
// else the centre's. Holes: 0 the centre, 1 + whirlpool, 1 + 2m² + whirlpool·m + petal.
static void ownerOne(const Params *P, long i) {
    const double *p = P->p + 3 * i;
    double u, v; uvOf(P, p, &u, &v);
    double x = u * P->m / PI - 1.0, y = (v + P->alpha) * P->m / PI;
    double s0 = floor(x + 0.5), d0 = floor(y + 0.5);
    int m = (int)(P->m + 0.5), NS = 2 * m * m;
    int own = 0; double best = 1e9, bestSite = 1e9;
    for (int ii = -1; ii <= 1; ii++) for (int jj = -1; jj <= 1; jj++) {
        double s = s0 + ii, d = d0 + jj;
        double par = fmod(s - d, 2.0); if (par < 0) par += 2.0;
        if (par > 0.5) continue;
        double us = PI * (s + 1.0) / P->m, vs = PI * d / P->m - P->alpha;
        double c[3], n[3], ta[3], tb[3];
        surf(P, us, vs, c); siteFrame(P, us, vs, n, ta, tb);
        double rr = rrAt(P, vs);
        int sw = (((int)s) % (2 * m) + 2 * m) % (2 * m), dw = (((int)d) % (2 * m) + 2 * m) % (2 * m);
        int site = sw * m + (dw - (sw % 2)) / 2;
        double dd[3] = { p[0] - c[0], p[1] - c[1], p[2] - c[2] };
        double dn = dd[0] * n[0] + dd[1] * n[1] + dd[2] * n[2];
        double rp[3] = { dd[0] - dn * n[0], dd[1] - dn * n[1], dd[2] - dn * n[2] };
        double a0 = floor(atan2(rp[0] * tb[0] + rp[1] * tb[1] + rp[2] * tb[2], rp[0] * ta[0] + rp[1] * ta[1] + rp[2] * ta[2]) * P->m / TAU + 0.5);
        for (int k = -1; k <= 1; k++) {
            double a = a0 + k, th = a * TAU / P->m, ct = cos(th), st = sin(th);
            double ex = p[0] - (c[0] + rr * (ct * ta[0] + st * tb[0]));
            double ey = p[1] - (c[1] + rr * (ct * ta[1] + st * tb[1]));
            double ez = p[2] - (c[2] + rr * (ct * ta[2] + st * tb[2]));
            double de = sqrt(ex * ex + ey * ey + ez * ez);
            if (de < 2.0 * rr * P->subR && de < best) { best = de; own = 1 + NS + site * m + ((((int)a) % m) + m) % m; }
        }
        double ds = sqrt(dd[0] * dd[0] + dd[1] * dd[1] + dd[2] * dd[2]);
        if (best > 1e8 && ds < 2.2 * rr && ds < bestSite) { bestSite = ds; own = 1 + site; }
    }
    P->owner[i] = own;
}

#define PER 4096
static void chunk(void *ctx, size_t c) {
    const Params *P = (const Params *)ctx;
    long a = (long)c * PER, b = a + PER; if (b > P->N) b = P->N;
    for (long i = a; i < b; i++) one(P, i);
}
static void chunkOwner(void *ctx, size_t c) {
    const Params *P = (const Params *)ctx;
    long a = (long)c * PER, b = a + PER; if (b > P->N) b = P->N;
    for (long i = a; i < b; i++) ownerOne(P, i);
}
static void run(Params *P, void (*f)(void *, size_t)) {
    size_t nch = (size_t)((P->N + PER - 1) / PER);
#if defined(__APPLE__)
    dispatch_apply_f(nch, dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_HIGH, 0), P, f);
#else
    long c;
#ifdef _OPENMP
#pragma omp parallel for schedule(dynamic, 4)
#endif
    for (c = 0; c < (long)nch; c++) f(P, (size_t)c);
#endif
}
EXPORT void velocity(Params *P) { run(P, chunk); }
EXPORT void owners(Params *P) { run(P, chunkOwner); }

// Trails drawn (pr.Canvas.segments and splat in one pass, for one colour): along each segment s, n[s] points at
// (k + 0.5) / n[s] of the way, each carrying ww[s] / n[s], deposited bilinearly into acc (H rows of W, summed in double).
// The same arithmetic as the numpy version, without its temporary arrays and its passes over the whole image.
EXPORT void draw_segments(const double *a0x, const double *a0y, const double *a1x, const double *a1y,
                          const double *ww, const long long *n, long long nseg, int W, int H, double *acc) {
    for (long long s = 0; s < nseg; s++) {
        const long long ns = n[s];
        const double pw = ww[s] / (double)ns;
        if (!(pw > 0)) continue;
        const double dx = a1x[s] - a0x[s], dy = a1y[s] - a0y[s];
        const float w = (float)pw;
        for (long long k = 0; k < ns; k++) {
            const double frac = ((double)k + 0.5) / (double)ns;
            const double x = a0x[s] + dx * frac - 0.5, y = a0y[s] + dy * frac - 0.5;
            if (!(x > -1.0 && x < (double)W && y > -1.0 && y < (double)H)) continue;
            const long long i0 = (long long)floor(x), j0 = (long long)floor(y);
            const float fx = (float)(x - (double)i0), fy = (float)(y - (double)j0);
            const float gx = 1.0f - fx, gy = 1.0f - fy;
            if (j0 >= 0) {
                if (i0 >= 0) acc[j0 * W + i0] += (double)(w * (gx * gy));
                if (i0 + 1 < W) acc[j0 * W + i0 + 1] += (double)(w * (fx * gy));
            }
            if (j0 + 1 < H) {
                if (i0 >= 0) acc[(j0 + 1) * W + i0] += (double)(w * (gx * fy));
                if (i0 + 1 < W) acc[(j0 + 1) * W + i0 + 1] += (double)(w * (fx * fy));
            }
        }
    }
}
