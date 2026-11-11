// GLSL ES 3.00 shaders for the phosphor renderer.

export const FULLSCREEN_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

// One instanced quad per segment. Points are (x, y, valid, energy) in accumulation pixels, y down.
export const BEAM_VS = `#version 300 es
layout(location = 0) in vec2 aCorner;   // x: 0 or 1 along, y: -1 or 1 across
layout(location = 1) in vec4 aA;
layout(location = 2) in vec4 aB;
uniform vec2 uRes;
uniform float uSigma;
out vec2 vLocal;
out float vLen;
out float vEnergy;
void main() {
  float valid = aA.z * aB.z;
  vec2 d = aB.xy - aA.xy;
  float L = length(d);
  if (valid < 0.5 || L > 1e5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vLocal = vec2(0.0); vLen = 0.0; vEnergy = 0.0; return; }
  vec2 dir = L > 1e-4 ? d / L : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float r = 3.2 * uSigma;
  float along = mix(-r, L + r, aCorner.x);
  vec2 p = aA.xy + dir * along + nrm * (aCorner.y * r);
  vLocal = vec2(along, aCorner.y * r);
  vLen = L;
  vEnergy = aA.w;
  gl_Position = vec4(p.x / uRes.x * 2.0 - 1.0, 1.0 - p.y / uRes.y * 2.0, 0.0, 1.0);
}`;

// Energy deposited by a beam that moves along the segment at constant speed: a 2-D gaussian spot
// integrated over the segment (closed form with erf). Slow parts get bright, fast edges stay faint.
export const BEAM_FS = `#version 300 es
precision highp float;
in vec2 vLocal;
in float vLen;
in float vEnergy;
uniform float uSigma;
uniform vec4 uMask0;
uniform vec4 uMask1;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
float erf_(float x) {
  float s = sign(x);
  x = abs(x);
  float t = 1.0 / (1.0 + 0.3275911 * x);
  float y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-x * x);
  return s * y;
}
void main() {
  float s = uSigma;
  float g = exp(-vLocal.y * vLocal.y / (2.0 * s * s));
  float e;
  if (vLen < 1e-3) {
    e = vEnergy * exp(-dot(vLocal, vLocal) / (2.0 * s * s)) / (6.2831853 * s * s);
  } else {
    float k = 0.70710678 / s;
    float span = erf_(vLocal.x * k) - erf_((vLocal.x - vLen) * k);
    e = vEnergy * g * span / (5.0132565 * s * vLen); // 2 * sqrt(2 * pi)
  }
  o0 = uMask0 * e;
  o1 = uMask1 * e;
}`;

export const MULTIPLY_FS = `#version 300 es
precision highp float;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
void main() { o0 = vec4(0.0); o1 = vec4(0.0); }`;

// Accumulated energy to light. Normal mode: a saturating phosphor response with a white-hot core.
// Grading mode: log density through a cold-to-hot ramp built around each trace colour.
export const COLORIZE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uAcc0;
uniform sampler2D uAcc1;
uniform vec3 uCol[6];
uniform float uGrading;
uniform float uExposure;
vec3 phos(vec3 c, float e) {
  e = max(e, 0.0) * uExposure;
  float b = 1.0 - exp(-1.3 * e);
  float hot = max(0.0, e - 1.15);
  return c * b * 1.55 + vec3(1.0, 0.96, 0.9) * hot * 0.32 + c * hot * 0.22;
}
vec3 ramp(vec3 c, float e) {
  float t = 1.0 - exp(-0.45 * max(e, 0.0) * uExposure);
  vec3 cold = vec3(0.22, 0.09, 0.42);
  vec3 hot = vec3(1.0, 0.95, 0.86);
  vec3 col = t < 0.55 ? mix(cold, c, smoothstep(0.0, 0.55, t)) : mix(c, hot, smoothstep(0.55, 1.0, t));
  return col * smoothstep(0.0, 0.04, t) * (0.55 + 1.6 * t);
}
vec3 tone(vec3 c, float e) { return uGrading > 0.5 ? ramp(c, e) : phos(c, e); }
void main() {
  vec4 a = texture(uAcc0, vUv);
  vec4 b = texture(uAcc1, vUv);
  vec3 col = tone(uCol[0], a.r) + tone(uCol[1], a.g) + tone(uCol[2], a.b) + tone(uCol[3], a.a)
    + tone(uCol[4], b.r) + tone(uCol[5], b.g) * 0.7;
  o = vec4(col, 1.0);
}`;

// Waterfall: rows of spectrum levels (R = first channel, G = second) scrolled so the newest is on top.
export const WATERFALL_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uWf;
uniform float uHead;    // newest row index / rows
uniform vec4 uRect;     // grid rect in uv: x0, y0 (bottom), w, h
uniform vec3 uColA;
uniform vec3 uColB;
vec3 ramp(vec3 c, float t) {
  vec3 cold = vec3(0.10, 0.04, 0.24);
  vec3 hot = vec3(1.0, 0.96, 0.88);
  vec3 col = t < 0.6 ? mix(cold, c, smoothstep(0.05, 0.6, t)) : mix(c, hot, smoothstep(0.6, 1.0, t));
  return col * smoothstep(0.0, 0.06, t) * (0.4 + 1.7 * t * t);
}
void main() {
  vec2 q = (vUv - uRect.xy) / uRect.zw;
  if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) { o = vec4(0.0); return; }
  float row = fract(uHead - (1.0 - q.y));
  vec4 s = texture(uWf, vec2(q.x, row));
  o = vec4(ramp(uColA, s.r) + ramp(uColB, s.g) * 0.85, 1.0);
}`;

// 13-tap downsample (Jimenez 2014), with a soft knee on the first level.
export const DOWN_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uFirst;
vec3 s(vec2 off) { return texture(uSrc, vUv + off * uTexel).rgb; }
void main() {
  vec3 a = s(vec2(-2.0, 2.0)), b = s(vec2(0.0, 2.0)), c = s(vec2(2.0, 2.0));
  vec3 d = s(vec2(-2.0, 0.0)), e = s(vec2(0.0, 0.0)), f = s(vec2(2.0, 0.0));
  vec3 g = s(vec2(-2.0, -2.0)), h = s(vec2(0.0, -2.0)), i = s(vec2(2.0, -2.0));
  vec3 j = s(vec2(-1.0, 1.0)), k = s(vec2(1.0, 1.0)), l = s(vec2(-1.0, -1.0)), m = s(vec2(1.0, -1.0));
  vec3 r = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  if (uFirst > 0.5) {
    float lum = max(r.r, max(r.g, r.b));
    r *= smoothstep(0.02, 0.5, lum);
  }
  o = vec4(r, 1.0);
}`;

export const UP_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uTexel;
void main() {
  vec2 t = uTexel;
  vec3 r = texture(uSrc, vUv + vec2(-t.x, t.y)).rgb + texture(uSrc, vUv + vec2(0.0, t.y)).rgb * 2.0
    + texture(uSrc, vUv + vec2(t.x, t.y)).rgb + texture(uSrc, vUv + vec2(-t.x, 0.0)).rgb * 2.0
    + texture(uSrc, vUv).rgb * 4.0 + texture(uSrc, vUv + vec2(t.x, 0.0)).rgb * 2.0
    + texture(uSrc, vUv + vec2(-t.x, -t.y)).rgb + texture(uSrc, vUv + vec2(0.0, -t.y)).rgb * 2.0
    + texture(uSrc, vUv + vec2(t.x, -t.y)).rgb;
  o = vec4(r / 16.0, 1.0);
}`;

// Final image: background, light, bloom, graticule, vignette, tone mapping, film grain.
export const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uLight;
uniform sampler2D uBloom;
uniform float uBloomStrength;
uniform vec2 uRes;
uniform vec4 uGrid;       // x0, y0, w, h in canvas pixels, y down
uniform vec2 uDivs;
uniform float uGridStyle; // 0 off, 1 lines, 2 dots, 3 cross
uniform vec3 uGridCol;
uniform float uGridAlpha;
uniform float uPx;        // device pixels per css pixel
uniform vec3 uBg;
uniform float uVignette;
uniform float uGrain;
uniform float uTime;
float line(float d, float w) { return 1.0 - smoothstep(w * 0.5, w * 0.5 + 1.0, d); }
float grid(vec2 px) {
  if (uGridStyle < 0.5) return 0.0;
  vec2 q = px - uGrid.xy;
  if (q.x < -1.0 || q.y < -1.0 || q.x > uGrid.z + 1.0 || q.y > uGrid.w + 1.0) return 0.0;
  vec2 cell = uGrid.zw / uDivs;
  vec2 dl = abs(fract(q / cell + 0.5) - 0.5) * cell;
  vec2 dc = abs(q - uGrid.zw * 0.5);
  vec2 minor = cell / 5.0;
  vec2 dm = abs(fract(q / minor + 0.5) - 0.5) * minor;
  float w = max(1.0, uPx * 0.9);
  float tick = max(line(dm.x, w) * step(dc.y, 4.0 * uPx), line(dm.y, w) * step(dc.x, 4.0 * uPx));
  float axis = max(line(dc.x, w), line(dc.y, w));
  vec2 de = min(abs(q), abs(q - uGrid.zw));
  float edge = max(line(de.x, w), line(de.y, w));
  if (uGridStyle < 1.5) {
    float l = max(line(dl.x, w), line(dl.y, w));
    return max(max(l * 0.42, axis * 0.62), max(tick * 0.75, edge * 0.7));
  } else if (uGridStyle < 2.5) {
    float dot0 = line(length(dl), 1.6 * w);
    float dotm = line(length(vec2(dl.x, dm.y)), 1.2 * w) + line(length(vec2(dm.x, dl.y)), 1.2 * w);
    return max(max(dot0 * 0.95, dotm * 0.35), max(tick * 0.7, edge * 0.6));
  }
  return max(axis * 0.55, max(tick * 0.75, edge * 0.6));
}
void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec3 col = uBg + texture(uLight, vUv).rgb + texture(uBloom, vUv).rgb * uBloomStrength;
  col += uGridCol * grid(px) * uGridAlpha;
  vec2 q = vUv - 0.5;
  col *= 1.0 - uVignette * dot(q, q) * 1.5;
  col = clamp((col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14), 0.0, 1.0);
  col = pow(col, vec3(1.0 / 2.2));
  float n = fract(sin(dot(px + fract(uTime) * 97.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  col += n * uGrain * 0.02;
  o = vec4(col, 1.0);
}`;
