// The 3D view (three.js, loaded on first use): recent sweeps stacked in depth with sparks flowing off the
// newest wave, spectrum mountains with hidden-line occlusion, or an XY tunnel through time.

import { paletteFor } from './palettes.js';

let THREE = null;

/** Loads the vendored three.js bundle once. */
export async function loadThree() {
  if (!THREE) THREE = await import('../../vendor/three.min.js');
  return THREE;
}

const WORLD_W = 8;      // world units across the time window or frequency span
const DIV_Y = 0.5;      // world units per vertical division

const SPARK_VS = `
attribute float aAlpha;
attribute float aSize;
varying float vAlpha;
uniform float uScale;
void main() {
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uScale / max(0.1, -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const SPARK_FS = `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float a = exp(-dot(d, d) * 18.0) * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor * a * 1.6, a);
}`;

export class Three3D {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.ready = false;
    this.settings = null;
    this.view = '';
    this.layers = [];
    this.sparks = [];
    this.lastTrace = [null, null, null, null, null];
    this.time = 0;
  }

  async init() {
    const T = await loadThree();
    this.T = T;
    const r = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    r.toneMapping = T.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.1;
    r.outputColorSpace = T.SRGBColorSpace;
    this.renderer = r;
    this.scene = new T.Scene();
    this.camera = new T.PerspectiveCamera(38, 1, 0.05, 200);
    this.camera.position.set(5.2, 2.6, 6.4);
    this.controls = new T.OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.autoRotateSpeed = 0.35;
    this.controls.minDistance = 2;
    this.controls.maxDistance = 30;
    this.controls.target.set(0, 0, -3);
    this.composer = new T.EffectComposer(r);
    this.composer.addPass(new T.RenderPass(this.scene, this.camera));
    this.bloom = new T.UnrealBloomPass(new T.Vector2(256, 256), 0.95, 0.55, 0.0);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new T.OutputPass());
    this.root = new T.Group();
    this.scene.add(this.root);
    this.ready = true;
  }

  /** @param {number} w css px @param {number} h css px @param {number} dpr */
  resize(w, h, dpr) {
    if (!this.ready) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.renderer.setPixelRatio(Math.min(dpr, 2));
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(Math.min(dpr, 2));
    this.composer.setSize(w, h);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    for (const s of this.sparks) s.mat.uniforms.uScale.value = h * Math.min(dpr, 2) * 0.5;
  }

  /** @param {any} s settings */
  setSettings(s) {
    this.settings = s;
    if (!this.ready) return;
    const pal = paletteFor(s);
    this.pal = pal;
    const T = this.T;
    this.scene.background = new T.Color(pal.bg);
    this.scene.fog = new T.FogExp2(pal.bg, 0.055);
    this.controls.autoRotate = s.three.spin && s.ui.motion !== 'reduce';
    this.bloom.strength = 0.4 + s.disp.bloom * 0.7;
    const key = `${s.three.view}:${s.three.depth}:${s.three.particles}:${s.disp.palette}:${s.disp.colors.join()}`;
    if (key !== this.view) { this.view = key; this.build(); }
  }

  clearRoot() {
    for (const o of [...this.root.children]) {
      this.root.remove(o);
      o.traverse((x) => { if (x.geometry) x.geometry.dispose(); if (x.material) x.material.dispose(); });
    }
    this.layers = [];
    this.sparks = [];
  }

  build() {
    const T = this.T, s = this.settings, pal = this.pal;
    this.clearRoot();
    const depth = s.three.depth;
    // a faint floor grid for scale
    const gridPts = [];
    for (let i = -5; i <= 5; i++) {
      gridPts.push(-WORLD_W / 2, -2.2, -i * 0.9 - 4.5, WORLD_W / 2, -2.2, -i * 0.9 - 4.5);
      gridPts.push((i * WORLD_W) / 10, -2.2, 0.5, (i * WORLD_W) / 10, -2.2, -9.5);
    }
    const gg = new T.BufferGeometry();
    gg.setAttribute('position', new T.Float32BufferAttribute(gridPts, 3));
    const grid = new T.LineSegments(gg, new T.LineBasicMaterial({ color: new T.Color(pal.grid), transparent: true, opacity: 0.12 }));
    this.root.add(grid);
    const view = s.three.view;
    const nCh = view === 'tunnel' ? 1 : 5;
    for (let c = 0; c < nCh; c++) {
      const rows = [];
      const n = view === 'tunnel' ? 1 : depth;
      for (let i = 0; i < n; i++) {
        const geo = new T.BufferGeometry();
        const cap = view === 'tunnel' ? 24000 : 2600;
        const pos = new T.BufferAttribute(new Float32Array(cap * 3), 3);
        pos.setUsage(T.DynamicDrawUsage);
        geo.setAttribute('position', pos);
        geo.setDrawRange(0, 0);
        const mat = new T.LineBasicMaterial({
          color: new T.Color(pal.traces[view === 'tunnel' ? 0 : c]), transparent: true, opacity: 1,
          blending: T.AdditiveBlending, depthWrite: false,
        });
        const line = new T.Line(geo, mat);
        line.frustumCulled = false;
        let occluder = null;
        if (view === 'spectrum') {
          // a dark skirt under each spectrum hides the rows behind it
          const og = new T.BufferGeometry();
          const op = new T.BufferAttribute(new Float32Array(cap * 2 * 3), 3);
          op.setUsage(T.DynamicDrawUsage);
          og.setAttribute('position', op);
          og.setDrawRange(0, 0);
          occluder = new T.Mesh(og, new T.MeshBasicMaterial({ color: new T.Color(pal.bg), side: T.DoubleSide }));
          occluder.frustumCulled = false;
          occluder.renderOrder = -1;
          this.root.add(occluder);
          line.renderOrder = 1;
          mat.depthTest = true;
        }
        this.root.add(line);
        rows.push({ line, occluder, age: i, used: false });
      }
      this.layers.push(rows);
    }
    if (s.three.particles && view !== 'spectrum') {
      for (let c = 0; c < (view === 'tunnel' ? 1 : 2); c++) this.sparks.push(this.makeSparks(c));
    }
    if (this.h) for (const sp of this.sparks) sp.mat.uniforms.uScale.value = this.h * Math.min(this.dpr, 2) * 0.5;
    if (view === 'spectrum') { this.camera.position.set(0.5, 3.4, 5.6); this.controls.target.set(0, -0.6, -4); }
    else if (view === 'tunnel') { this.camera.position.set(3.2, 1.8, 3.6); this.controls.target.set(0, 0, -3.5); }
    else { this.camera.position.set(5.2, 2.6, 6.4); this.controls.target.set(0, 0, -3); }
  }

  makeSparks(c) {
    const T = this.T;
    const N = 5000;
    const geo = new T.BufferGeometry();
    const pos = new T.BufferAttribute(new Float32Array(N * 3), 3);
    const alpha = new T.BufferAttribute(new Float32Array(N), 1);
    const size = new T.BufferAttribute(new Float32Array(N), 1);
    pos.setUsage(T.DynamicDrawUsage); alpha.setUsage(T.DynamicDrawUsage);
    geo.setAttribute('position', pos); geo.setAttribute('aAlpha', alpha); geo.setAttribute('aSize', size);
    const mat = new T.ShaderMaterial({
      vertexShader: SPARK_VS, fragmentShader: SPARK_FS, transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      uniforms: { uColor: { value: new T.Color(this.pal.traces[c]) }, uScale: { value: 400 } },
    });
    const pts = new T.Points(geo, mat);
    pts.frustumCulled = false;
    this.root.add(pts);
    const st = { u: new Float32Array(N), life: new Float32Array(N), max: new Float32Array(N), z: new Float32Array(N), vz: new Float32Array(N), ox: new Float32Array(N), oy: new Float32Array(N) };
    for (let i = 0; i < N; i++) { st.life[i] = -Math.random() * 2; st.max[i] = 0.6 + Math.random() * 1.6; size.array[i] = 0.05 + Math.random() * 0.1; }
    return { c, N, pts, mat, geo, st };
  }

  // ---- mapping ----

  yOf(v, c) {
    const s = this.settings;
    const vdiv = c === 4 ? s.math.vdiv : s.ch[c].vdiv, off = c === 4 ? s.math.offset : s.ch[c].offset;
    return ((v + off) / vdiv) * DIV_Y;
  }

  /** YT trace (t, v) pairs to world xyz along the row at depth z. */
  traceToWorld(pairs, c, out) {
    const s = this.settings, W = 10 * s.time.tdiv, pre = s.time.pos * W;
    const n = pairs.length / 2, cap = out.length / 3;
    const put = (w, i) => {
      out[3 * w] = ((pairs[2 * i] + pre) / W - 0.5) * WORLD_W;
      out[3 * w + 1] = Math.max(-2.4, Math.min(2.4, this.yOf(pairs[2 * i + 1], c)));
      out[3 * w + 2] = 0;
    };
    if (n <= cap) {
      for (let i = 0; i < n; i++) put(i, i);
      return n;
    }
    // more points than a row holds (wide or HiDPI screens): keep each bucket's lowest and highest
    // point in time order, so the whole width shows with its envelope
    const B = Math.floor(cap / 2);
    let w = 0;
    for (let b = 0; b < B; b++) {
      const i0 = Math.floor((b * n) / B), i1 = Math.max(i0 + 1, Math.floor(((b + 1) * n) / B));
      let lo = i0, hi = i0;
      for (let i = i0 + 1; i < i1; i++) {
        const v = pairs[2 * i + 1];
        if (v < pairs[2 * lo + 1]) lo = i;
        if (v > pairs[2 * hi + 1]) hi = i;
      }
      put(w++, Math.min(lo, hi));
      if (lo !== hi) put(w++, Math.max(lo, hi));
    }
    return w;
  }

  spectrumToWorld(db, binHz, out) {
    const s = this.settings, fs = binHz * (db.length - 1) * 2;
    const fmax = s.fft.fmax > 0 ? Math.min(s.fft.fmax, fs / 2) : fs / 2;
    const fmin = s.fft.logf ? Math.max(binHz, fmax / 1e5, 1) : 0;
    const cols = Math.min(out.length / 3, 600);
    let w = 0;
    for (let i = 0; i < cols; i++) {
      const u0 = i / cols, u1 = (i + 1) / cols;
      const f0 = s.fft.logf ? fmin * (fmax / fmin) ** u0 : fmin + u0 * (fmax - fmin);
      const f1 = s.fft.logf ? fmin * (fmax / fmin) ** u1 : fmin + u1 * (fmax - fmin);
      let k0 = Math.max(1, Math.floor(f0 / binHz)), k1 = Math.max(k0, Math.min(db.length - 1, Math.ceil(f1 / binHz)));
      if (k0 >= db.length) break;
      let v = -Infinity;
      for (let k = k0; k <= k1; k++) if (db[k] > v) v = db[k];
      const h = Math.max(0, Math.min(1, (v - (s.fft.top - s.fft.range)) / s.fft.range));
      out[w++] = (u0 + 0.5 / cols - 0.5) * WORLD_W;
      out[w++] = -1.6 + h * 3.0;
      out[w++] = 0;
    }
    return w / 3;
  }

  /**
   * @param {any} frame engine frame (or null)
   * @param {number} dt seconds
   */
  draw(frame, dt) {
    if (!this.ready || !this.settings) return;
    const s = this.settings;
    this.time += dt;
    const view = s.three.view;
    const depth = s.three.depth;
    const dz = 9 / depth;
    if (frame) {
      if (view === 'history' && frame.sweeps && frame.sweeps.length) {
        const sw = frame.sweeps[frame.sweeps.length - 1];
        sw.ch.forEach((pairs, c) => {
          if (!pairs || !this.layers[c]) return;
          this.pushRow(c, (out) => this.traceToWorld(pairs, c, out), dz);
          this.lastTrace[c] = this.layers[c].find((r) => r.age === 0);
        });
      } else if (view === 'spectrum' && frame.spectra) {
        frame.spectra.ch.forEach((db, c) => {
          if (!db || !this.layers[c]) return;
          this.pushRow(c, (out) => this.spectrumToWorld(db, frame.spectra.binHz, out), dz);
        });
      } else if (view === 'tunnel' && frame.xy && frame.xy.count) {
        this.pushTunnel(frame.xy, dt);
      }
    }
    if (view === 'tunnel') this.advanceTunnel(dt);
    for (const sp of this.sparks) this.updateSparks(sp, dt);
    this.controls.update();
    this.composer.render();
  }

  /** Recycles the oldest row as the newest, then moves every row back by one step. */
  pushRow(c, fill, dz) {
    const rows = this.layers[c];
    let oldest = rows[0];
    for (const r of rows) if (r.age > oldest.age) oldest = r;
    for (const r of rows) r.age++;
    oldest.age = 0;
    oldest.used = true;
    const pos = oldest.line.geometry.attributes.position;
    const n = fill(pos.array);
    oldest.line.geometry.setDrawRange(0, n);
    pos.needsUpdate = true;
    oldest.n = n;
    if (oldest.occluder) {
      const op = oldest.occluder.geometry.attributes.position.array;
      // triangle strip as triangles: skirt from the curve down to the floor
      let w = 0;
      for (let i = 0; i + 1 < n; i++) {
        const ax = pos.array[3 * i], ay = pos.array[3 * i + 1], bx = pos.array[3 * i + 3], by = pos.array[3 * i + 4];
        const floor = -2.2;
        op[w++] = ax; op[w++] = ay - 0.004; op[w++] = -0.001; op[w++] = bx; op[w++] = by - 0.004; op[w++] = -0.001; op[w++] = ax; op[w++] = floor; op[w++] = -0.001;
        op[w++] = bx; op[w++] = by - 0.004; op[w++] = -0.001; op[w++] = bx; op[w++] = floor; op[w++] = -0.001; op[w++] = ax; op[w++] = floor; op[w++] = -0.001;
        if (w + 18 > op.length) break;
      }
      oldest.occluder.geometry.setDrawRange(0, w / 3);
      oldest.occluder.geometry.attributes.position.needsUpdate = true;
    }
    const depth = rows.length;
    const base = new this.T.Color(this.pal.traces[c]);
    const cold = new this.T.Color(0.32, 0.08, 0.36);
    for (const r of rows) {
      const z = -r.age * dz;
      r.line.position.z = z;
      if (r.occluder) r.occluder.position.z = z;
      const k = r.age / depth;
      r.line.visible = r.used && r.age < depth;
      if (r.occluder) r.occluder.visible = r.line.visible;
      r.line.material.color.copy(base).lerp(cold, Math.min(1, k * 1.3));
      r.line.material.opacity = r.age === 0 ? 1 : Math.max(0, (1 - k) ** 1.6) * 0.85;
    }
  }

  pushTunnel(xy, dt) {
    const row = this.layers[0][0];
    const s = this.settings;
    const pos = row.line.geometry.attributes.position;
    const arr = pos.array;
    const cap = arr.length / 3;
    const vdivOf = (c) => (c === 4 ? s.math.vdiv : s.ch[c] ? s.ch[c].vdiv : 1);
    const vx = vdivOf(s.xy.x), vy = vdivOf(s.xy.y);
    const step = Math.max(1, Math.floor(xy.count / 1200));
    const add = [];
    for (let i = 0; i < xy.count; i += step) {
      add.push((xy.pts[2 * i] / vx) * DIV_Y, (xy.pts[2 * i + 1] / vy) * DIV_Y, 0);
    }
    const nAdd = add.length / 3;
    const keep = Math.min(row.n || 0, cap - nAdd);
    arr.copyWithin(nAdd * 3, 0, keep * 3);
    for (let i = 0; i < nAdd; i++) {
      arr[3 * i] = add[3 * (nAdd - 1 - i)]; arr[3 * i + 1] = add[3 * (nAdd - 1 - i) + 1];
      arr[3 * i + 2] = (-i / nAdd) * dt * 6;
    }
    row.n = keep + nAdd;
    row.newest = nAdd;
    row.line.geometry.setDrawRange(0, row.n);
    pos.needsUpdate = true;
    row.used = true;
    this.lastTrace[0] = row;
  }

  advanceTunnel(dt) {
    const row = this.layers[0] && this.layers[0][0];
    if (!row || !row.n) return;
    const arr = row.line.geometry.attributes.position.array;
    let n = row.n;
    for (let i = row.newest || 0; i < n; i++) arr[3 * i + 2] -= dt * 6;
    while (n > 0 && arr[3 * (n - 1) + 2] < -12) n--;
    row.newest = 0;
    row.n = n;
    row.line.geometry.setDrawRange(0, n);
    row.line.geometry.attributes.position.needsUpdate = true;
  }

  updateSparks(sp, dt) {
    const row = this.lastTrace[sp.c];
    const { st, N } = sp;
    const pos = sp.geo.attributes.position.array, alpha = sp.geo.attributes.aAlpha.array;
    const src = row && row.line.geometry.attributes.position.array;
    const n = row ? (this.settings.three.view === 'tunnel' ? Math.min(row.n, 4000) : row.n) : 0;
    const reduce = this.settings.ui.motion === 'reduce';
    for (let i = 0; i < N; i++) {
      st.life[i] += dt;
      if (st.life[i] > st.max[i] && n > 1 && !reduce) {
        st.life[i] = 0; st.u[i] = Math.random(); st.z[i] = 0;
        st.vz[i] = 0.5 + Math.random() * 1.6;
        st.ox[i] = (Math.random() - 0.5) * 0.04; st.oy[i] = (Math.random() - 0.5) * 0.04;
      }
      const L = st.life[i];
      if (L < 0 || n < 2) { alpha[i] = 0; continue; }
      const f = st.u[i] * (n - 1), k = Math.floor(f), fr = f - k;
      const k1 = Math.min(n - 1, k + 1);
      const x = src[3 * k] + (src[3 * k1] - src[3 * k]) * fr;
      const y = src[3 * k + 1] + (src[3 * k1 + 1] - src[3 * k + 1]) * fr;
      const zBase = src[3 * k + 2];
      st.z[i] -= st.vz[i] * dt;
      st.ox[i] *= 1 + dt * 0.8; st.oy[i] += dt * 0.04;
      pos[3 * i] = x + st.ox[i] * (1 + L * 6);
      pos[3 * i + 1] = y + st.oy[i] * (1 + L * 4);
      pos[3 * i + 2] = zBase + st.z[i] + (row.line.position.z || 0);
      const t = L / st.max[i];
      alpha[i] = Math.max(0, Math.min(1, t * 8)) * (1 - t) ** 1.5;
    }
    sp.geo.attributes.position.needsUpdate = true;
    sp.geo.attributes.aAlpha.needsUpdate = true;
  }

  /** Renders one frame at a given size into a blob (for exports). */
  async snapshot(w, h, type = 'image/png') {
    if (!this.ready) return null;
    const prev = [this.w, this.h, this.dpr];
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(1);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.composer.render();
    const blob = await new Promise((res) => this.canvas.toBlob(res, type, 0.95));
    this.resize(...prev);
    return blob;
  }

  dispose() {
    if (!this.ready) return;
    this.clearRoot();
    this.renderer.dispose();
    this.ready = false;
  }
}
