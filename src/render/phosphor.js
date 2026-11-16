// WebGL2 phosphor renderer: gaussian-beam segments into an HDR accumulation buffer (one channel per
// trace, two RGBA targets for six traces), time-based decay, colourising, bloom and a final composite
// with graticule, vignette, tone mapping and grain.

import * as S from './shaders.js';
import { palette, withColors } from './palettes.js';

const SLOT_MASKS = [
  [[1, 0, 0, 0], [0, 0, 0, 0]], [[0, 1, 0, 0], [0, 0, 0, 0]], [[0, 0, 1, 0], [0, 0, 0, 0]],
  [[0, 0, 0, 1], [0, 0, 0, 0]], [[0, 0, 0, 0], [1, 0, 0, 0]], [[0, 0, 0, 0], [0, 1, 0, 0]],
];
const GRID_STYLE = { off: 0, lines: 1, dots: 2, cross: 3 };
const BLOOM_LEVELS = 5;
export const SQRT_2PI = Math.sqrt(2 * Math.PI);

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(s)}`);
  return s;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`program: ${gl.getProgramInfoLog(p)}`);
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    const name = info.name.replace(/\[0\]$/, '');
    u[name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

export class Phosphor {
  /**
   * @param {HTMLCanvasElement|OffscreenCanvas} canvas
   * @param {{maxPixels?: number, preserve?: boolean}} [opts]
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.opts = opts;
    this.maxPixels = opts.maxPixels ?? 2560 * 1600;
    this.cssW = 1; this.cssH = 1; this.dpr = 1;
    this.points = new Float32Array(4 * 4096);
    this.wf = { cols: 1024, rows: 512, head: 0, data: null };
    this.styleIn = {};
    /** @type {{x: number, y: number, w: number, h: number}|null} scissor for traces, css pixels */
    this.clipRect = null;
    this.lost = false;
    this.init();
    if ('addEventListener' in canvas) {
      canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
      canvas.addEventListener('webglcontextrestored', () => {
        this.lost = false;
        this.init();
        this.resize(this.cssW, this.cssH, this.dpr);
        this.setStyle(this.styleIn);
      });
    }
  }

  static supported() {
    try {
      const c = document.createElement('canvas');
      return !!c.getContext('webgl2');
    } catch {
      return false;
    }
  }

  init() {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false,
      preserveDrawingBuffer: !!this.opts.preserve, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL 2 is not available in this browser.');
    this.gl = gl;
    // float targets keep slow decays smooth; some mobile GPUs only offer half-float ones
    this.floatOK = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    gl.getExtension('OES_texture_float_linear');
    this.prog = {
      beam: program(gl, S.BEAM_VS, S.BEAM_FS),
      mul: program(gl, S.FULLSCREEN_VS, S.MULTIPLY_FS),
      colorize: program(gl, S.FULLSCREEN_VS, S.COLORIZE_FS),
      waterfall: program(gl, S.FULLSCREEN_VS, S.WATERFALL_FS),
      down: program(gl, S.FULLSCREEN_VS, S.DOWN_FS),
      up: program(gl, S.FULLSCREEN_VS, S.UP_FS),
      composite: program(gl, S.FULLSCREEN_VS, S.COMPOSITE_FS),
    };
    this.emptyVao = gl.createVertexArray();
    this.beamVao = gl.createVertexArray();
    gl.bindVertexArray(this.beamVao);
    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.pointBuf = gl.createBuffer();
    this.pointBufSize = 0;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pointBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 16, 16);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
    this.tex = {};
    this.fbo = {};
  }

  /**
   * @param {number} cssW
   * @param {number} cssH
   * @param {number} dpr
   */
  resize(cssW, cssH, dpr) {
    this.cssW = Math.max(1, cssW); this.cssH = Math.max(1, cssH); this.dpr = Math.max(0.5, dpr);
    const W = Math.max(1, Math.round(this.cssW * this.dpr)), H = Math.max(1, Math.round(this.cssH * this.dpr));
    if (this.canvas.width !== W) this.canvas.width = W;
    if (this.canvas.height !== H) this.canvas.height = H;
    this.W = W; this.H = H;
    this.renderScale = Math.min(1, Math.sqrt(this.maxPixels / (W * H)));
    this.accW = Math.max(1, Math.round(W * this.renderScale));
    this.accH = Math.max(1, Math.round(H * this.renderScale));
    /** css pixels to accumulation pixels */
    this.accScale = this.dpr * this.renderScale;
    if (this.lost) return;
    this.allocate();
    this.clear();
  }

  makeTex(w, h, float) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  makeFbo(...texs) {
    const gl = this.gl;
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) throw new Error('framebuffer incomplete');
    return f;
  }

  allocate() {
    const gl = this.gl;
    // the waterfall texture does not depend on the canvas size: it survives resizes
    for (const [k, t] of Object.entries(this.tex)) if (k !== 'wf' && t && !Array.isArray(t)) gl.deleteTexture(t);
    for (const t of this.tex.mips || []) gl.deleteTexture(t);
    for (const f of Object.values(this.fbo)) if (f && !Array.isArray(f)) gl.deleteFramebuffer(f);
    for (const f of this.fbo.mips || []) gl.deleteFramebuffer(f);
    const fl = this.floatOK;
    this.tex.acc0 = this.makeTex(this.accW, this.accH, fl);
    this.tex.acc1 = this.makeTex(this.accW, this.accH, fl);
    this.tex.light = this.makeTex(this.accW, this.accH, fl);
    this.fbo.acc = this.makeFbo(this.tex.acc0, this.tex.acc1);
    this.fbo.light = this.makeFbo(this.tex.light);
    this.tex.mips = []; this.fbo.mips = []; this.mipSizes = [];
    let w = this.accW, h = this.accH;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
      const t = this.makeTex(w, h, fl);
      this.tex.mips.push(t);
      this.fbo.mips.push(this.makeFbo(t));
      this.mipSizes.push([w, h]);
    }
    if (!this.tex.wf) {
      this.tex.wf = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.tex.wf);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.wf.cols, this.wf.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      this.wf.data = new Uint8Array(this.wf.cols * 4);
    }
  }

  /**
   * @param {{palette?: string, focus?: number, intensity?: number, bloom?: number, grid?: string,
   *   grain?: boolean, grading?: boolean, motion?: boolean}} style
   */
  setStyle(style) {
    this.styleIn = { ...this.styleIn, ...style };
    const s = this.styleIn;
    this.pal = withColors(palette(s.palette || 'gold'), s.colors);
    this.exposure = s.intensity ?? 1;
    this.bloom = s.bloom ?? 0.8;
    this.gridStyle = GRID_STYLE[s.grid] ?? 1;
    this.grain = s.grain && s.motion !== false ? 1 : 0;
    this.grading = !!s.grading;
    this.focus = s.focus ?? 1.2;
  }

  /** Beam sigma in accumulation pixels. */
  get sigma() {
    return Math.max(0.45, 0.7 * this.focus * this.accScale);
  }

  clear() {
    if (this.lost) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.acc);
    gl.viewport(0, 0, this.accW, this.accH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Multiplies the accumulated energy by f (0 clears, 1 keeps). */
  decay(f) {
    if (this.lost || f >= 1) return;
    if (f <= 0) { this.clear(); return; }
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.acc);
    gl.viewport(0, 0, this.accW, this.accH);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendColor(f, f, f, f);
    gl.blendFunc(gl.ZERO, gl.CONSTANT_COLOR);
    gl.useProgram(this.prog.mul.p);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Energy for one polyline so that a flat trace across lengthCss pixels reaches `target` at its centre
   * after the accumulation settles (decay is the per-frame multiplier).
   */
  polylineEnergy(lengthCss, decay, target = 1) {
    const keep = Math.min(Math.max(decay, 0), 0.985);
    return target * lengthCss * this.accScale * SQRT_2PI * this.sigma * (1 - keep);
  }

  /**
   * Draws polylines for one trace slot (0-3 CH1-CH4, 4 MATH, 5 REF).
   * @param {number} slot
   * @param {{pts: Float32Array, count: number, energy: number, uniform?: boolean}[]} lines css-pixel (x, y) pairs; NaN
   *   breaks; uniform: brightness even along the path (spectra) instead of by beam speed
   */
  drawLines(slot, lines) {
    if (this.lost || !lines.length) return;
    let total = 0;
    for (const l of lines) total += l.count + 1;
    if (this.points.length < total * 4) this.points = new Float32Array(Math.ceil(total * 1.5) * 4);
    const P = this.points, k = this.accScale;
    let w = 0;
    for (const l of lines) {
      const segs = Math.max(1, l.count - 1);
      const pts = l.pts;
      let total = 0;
      if (l.uniform) {
        // pen-like: energy proportional to segment length, so brightness is even along the curve
        for (let i = 0; i + 1 < l.count; i++) {
          const d = Math.hypot(pts[2 * i + 2] - pts[2 * i], pts[2 * i + 3] - pts[2 * i + 1]);
          if (d === d) total += d;
        }
      }
      const e = l.energy / segs;
      for (let i = 0; i < l.count; i++) {
        const x = pts[2 * i], y = pts[2 * i + 1];
        const ok = x === x && y === y;
        let ei = e;
        if (l.uniform && total > 0 && i + 1 < l.count) {
          const d = Math.hypot(pts[2 * i + 2] - x, pts[2 * i + 3] - y);
          ei = d === d ? (l.energy * d) / total : 0;
        }
        P[w++] = ok ? x * k : 0; P[w++] = ok ? y * k : 0; P[w++] = ok ? 1 : 0; P[w++] = ei;
      }
      P[w++] = 0; P[w++] = 0; P[w++] = 0; P[w++] = 0; // break between polylines
    }
    const n = w / 4;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.acc);
    gl.viewport(0, 0, this.accW, this.accH);
    if (this.clipRect) {
      const r = this.clipRect, pad = 1.5 * this.accScale;
      const x0 = Math.floor(r.x * k - pad), y0 = Math.floor(this.accH - (r.y + r.h) * k - pad);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(Math.max(0, x0), Math.max(0, y0), Math.ceil(r.w * k + 2 * pad), Math.ceil(r.h * k + 2 * pad));
    }
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    const pr = this.prog.beam;
    gl.useProgram(pr.p);
    gl.uniform2f(pr.u.uRes, this.accW, this.accH);
    gl.uniform1f(pr.u.uSigma, this.sigma);
    const [m0, m1] = SLOT_MASKS[slot] || SLOT_MASKS[0];
    gl.uniform4fv(pr.u.uMask0, m0);
    gl.uniform4fv(pr.u.uMask1, m1);
    gl.bindVertexArray(this.beamVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pointBuf);
    const bytes = w * 4;
    if (bytes > this.pointBufSize) {
      this.pointBufSize = Math.max(bytes, this.pointBufSize * 2, 65536);
      gl.bufferData(gl.ARRAY_BUFFER, this.pointBufSize, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, P, 0, w);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.max(0, n - 1));
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Adds a row to the waterfall: levels 0..1 per column for up to two channels.
   * @param {Float32Array|null} a
   * @param {Float32Array|null} b
   */
  waterfallRow(a, b) {
    if (this.lost) return;
    const { cols, data } = this.wf;
    for (let i = 0; i < cols; i++) {
      data[4 * i] = a ? Math.max(0, Math.min(255, a[i] * 255)) : 0;
      data[4 * i + 1] = b ? Math.max(0, Math.min(255, b[i] * 255)) : 0;
      data[4 * i + 2] = 0; data[4 * i + 3] = 255;
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex.wf);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, this.wf.head, cols, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
    this.wf.head = (this.wf.head + 1) % this.wf.rows;
  }

  clearWaterfall() {
    if (this.lost) return;
    const gl = this.gl;
    const blank = new Uint8Array(this.wf.cols * this.wf.rows * 4);
    gl.bindTexture(gl.TEXTURE_2D, this.tex.wf);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.wf.cols, this.wf.rows, gl.RGBA, gl.UNSIGNED_BYTE, blank);
    this.wf.head = 0;
  }

  fullscreen() {
    const gl = this.gl;
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /**
   * Builds the final image.
   * @param {{x: number, y: number, w: number, h: number}} grid graticule rectangle in css pixels
   * @param {{time?: number, waterfall?: boolean, divs?: number[], wfColors?: number[], grid?: boolean}} [opt]
   */
  render(grid, opt = {}) {
    if (this.lost) return;
    const gl = this.gl;
    const pal = this.pal || palette('gold');
    gl.disable(gl.BLEND);
    // 1. light
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.light);
    gl.viewport(0, 0, this.accW, this.accH);
    if (opt.waterfall) {
      const pr = this.prog.waterfall;
      gl.useProgram(pr.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tex.wf);
      gl.uniform1i(pr.u.uWf, 0);
      gl.uniform1f(pr.u.uHead, (this.wf.head - 0.5) / this.wf.rows);
      gl.uniform4f(pr.u.uRect, grid.x / this.cssW, 1 - (grid.y + grid.h) / this.cssH, grid.w / this.cssW, grid.h / this.cssH);
      gl.uniform3fv(pr.u.uColA, pal.tracesLin[opt.wfColors ? opt.wfColors[0] : 0]);
      gl.uniform3fv(pr.u.uColB, pal.tracesLin[opt.wfColors ? opt.wfColors[1] : 1]);
    } else {
      const pr = this.prog.colorize;
      gl.useProgram(pr.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tex.acc0);
      gl.uniform1i(pr.u.uAcc0, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.tex.acc1);
      gl.uniform1i(pr.u.uAcc1, 1);
      gl.uniform3fv(pr.u.uCol, pal.tracesLin.flat());
      gl.uniform1f(pr.u.uGrading, this.grading ? 1 : 0);
      gl.uniform1f(pr.u.uExposure, this.exposure);
    }
    this.fullscreen();
    // 2. bloom: downsample chain, then upsample with additive blending
    const down = this.prog.down, up = this.prog.up;
    let src = this.tex.light, sw = this.accW, sh = this.accH;
    gl.useProgram(down.p);
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      const [w, h] = this.mipSizes[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.mips[i]);
      gl.viewport(0, 0, w, h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src);
      gl.uniform1i(down.u.uSrc, 0);
      gl.uniform2f(down.u.uTexel, 1 / sw, 1 / sh);
      gl.uniform1f(down.u.uFirst, i === 0 ? 1 : 0);
      this.fullscreen();
      src = this.tex.mips[i]; sw = w; sh = h;
    }
    gl.useProgram(up.p);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = BLOOM_LEVELS - 1; i > 0; i--) {
      const [w, h] = this.mipSizes[i - 1];
      const [sw2, sh2] = this.mipSizes[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.mips[i - 1]);
      gl.viewport(0, 0, w, h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tex.mips[i]);
      gl.uniform1i(up.u.uSrc, 0);
      gl.uniform2f(up.u.uTexel, 1 / sw2, 1 / sh2);
      this.fullscreen();
    }
    gl.disable(gl.BLEND);
    // 3. composite to the canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.W, this.H);
    const c = this.prog.composite;
    gl.useProgram(c.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex.light);
    gl.uniform1i(c.u.uLight, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tex.mips[0]);
    gl.uniform1i(c.u.uBloom, 1);
    gl.uniform1f(c.u.uBloomStrength, this.bloom * 1.1);
    gl.uniform2f(c.u.uRes, this.W, this.H);
    const d = this.dpr;
    gl.uniform4f(c.u.uGrid, grid.x * d, grid.y * d, grid.w * d, grid.h * d);
    const divs = opt.divs || [10, 8];
    gl.uniform2f(c.u.uDivs, divs[0], divs[1]);
    gl.uniform1f(c.u.uGridStyle, opt.grid === false ? 0 : this.gridStyle);
    gl.uniform3fv(c.u.uGridCol, pal.gridLin);
    gl.uniform1f(c.u.uGridAlpha, 0.16);
    gl.uniform1f(c.u.uPx, d);
    gl.uniform3fv(c.u.uBg, pal.bgLin);
    gl.uniform1f(c.u.uVignette, 0.55);
    gl.uniform1f(c.u.uGrain, this.grain);
    gl.uniform1f(c.u.uTime, (opt.time ?? 0) % 1000);
    this.fullscreen();
  }

  /** Frees GPU resources. */
  dispose() {
    if (this.lost) return;
    const gl = this.gl;
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  }
}
