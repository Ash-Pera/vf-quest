// Home VR perimetry: exam engine. Pure JS, no DOM. Browser global `VF`, or require() in Node.
// Coordinates: degrees, visual-field convention, +x = right visual field, +y = up.
'use strict';
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VF = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  const BG_CD = 10;            // background, cd/m2 (31.5 asb, as Humphrey)
  const DB_MAX = 40;           // dimmest presented level and top of threshold domain
  const SPACING = { '30-2': 6, '24-2': 6, '10-2': 2, 'BS': 2 };   // grid step, degrees
  const GOLDMANN = { III: 0.43, V: 1.72 };  // diameter, degrees

  const DEFAULTS = {
    pattern: '30-2', size: 'III', fast: false, peak: 100,
    stimMs: 200, respMin: 180, respMax: 1500, gapMin: 300, gapMax: 900,
    zSigma: 'henson', zSigmaMin: 1, zSigmaCap: 6, zFp: 0.03, zFn: 0.03,   // likelihood SD: 'henson' (level-dependent) or a fixed dB value
    sdStop: 2.3, maxN: 8, fastSdStop: 3, fastMaxN: 5,
    priorW: 0.6, estPriorW: 0.4, seedSd: 5, nbrSd: 3.5,   // estPriorW: Gaussian weight in the prior of the reported estimate (less neighbour smoothing)
    rateFL: 0.05, rateFP: 0.08, rateFN: 0.04, rateBS: 0.35,
    fnOffset: 9, fnMinEst: 25,
    fixBinocular: false, fixLarge: false, practice: true,
    screen: false,                 // suprathreshold screening instead of ZEST
    gamma: 'srgb',                 // display transfer function: 'srgb' or a power-law exponent
    retest: true, retestDelta: 6, maxRetest: 10,
    refineEdges: true, edgeDelta: 8, maxExtra: 24,
    priorFromLast: false, audio: true, headLimit: 20,   // deg/s; faster head motion during a flash voids the trial
  };

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function Phi(z) {  // standard normal CDF (Abramowitz-Stegun 7.1.26)
    const x = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * x);
    const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return z >= 0 ? 0.5 * (1 + e) : 0.5 * (1 - e);
  }

  // ---- luminance / dB ----
  // Humphrey: dB = 10 log10(10000 / dL_asb), dL_asb = pi * dL_cd.
  function dbToDeltaCd(db) { return 10000 / (Math.PI * Math.pow(10, db / 10)); }
  function deltaCdToDb(d) { return 10 * Math.log10(10000 / (Math.PI * d)); }
  function brightestDb(peak) { return deltaCdToDb(peak - BG_CD); }
  function floorDb(peak) { return Math.ceil(brightestDb(peak) - 1e-9); }
  function srgbEncode(l) { return l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055; }
  function srgbDecode(v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function encode(l, gamma) { return gamma && gamma !== 'srgb' ? Math.pow(Math.max(0, l), 1 / gamma) : srgbEncode(l); }
  function decode(v, gamma) { return gamma && gamma !== 'srgb' ? Math.pow(v, gamma) : srgbDecode(v); }

  // ---- grids (defined for the right eye; left eye is the mirror image) ----
  function symRow(y, n, step) { step = step || 6; const r = []; for (let i = 0; i < n; i++) r.push({ x: -(step / 2) * (n - 1) + step * i, y }); return r; }
  function grid(pattern, eye) {
    let pts = [];
    if (pattern === '30-2') {
      [4, 6, 8, 10, 10, 10, 10, 8, 6, 4].forEach((n, i) => pts.push(...symRow(27 - 6 * i, n)));
    } else if (pattern === '24-2') {
      [4, 6, 8, 8, 8, 8, 6, 4].forEach((n, i) => pts.push(...symRow(21 - 6 * i, n)));
      pts.push({ x: -27, y: 3 }, { x: -27, y: -3 });   // nasal extras (right eye: left field)
    } else if (pattern === '10-2') {
      [2, 6, 8, 8, 10, 10, 8, 8, 6, 2].forEach((n, i) => pts.push(...symRow(9 - 2 * i, n, 2)));
    } else if (pattern === 'BS') {   // dense map around the blind spot (right eye: 15 deg temporal)
      for (let y = 6.5; y >= -9.5; y -= 2) for (let x = 9; x <= 23; x += 2) pts.push({ x, y });
    } else throw new Error('unknown pattern ' + pattern);
    if (eye === 'L') pts = pts.map(p => ({ x: -p.x, y: p.y }));
    return pts;
  }
  const PRACTICE = [[9, 9], [-9, -9], [-9, 9], [9, -9], [3, -15], [-21, 3], [3, 3]];
  function blindSpotNominal(eye) { return { x: eye === 'R' ? 15 : -15, y: -1.5 }; }
  function isSeed(pattern, p) {
    const ax = Math.abs(p.x), ay = Math.abs(p.y);
    if (pattern === '10-2') return ax === 3 && ay === 3;
    if (pattern === 'BS') return (ax === 9 || ax === 23) && (p.y === 6.5 || p.y === -9.5);
    return ax === 9 && ay === 9;
  }
  const median = a => { const s = a.slice().sort((x, y) => x - y), n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2; };
  function hill(x, y) { return 33 - 0.3 * Math.hypot(x, y); }

  // ---- ZEST ----
  // Likelihood SD per candidate threshold: a number (fixed), or 'henson' (Henson 2000, as the simulator, clamped to [zSigmaMin, zSigmaCap]).
  function likSd(o) { const a = []; for (let t = 0; t <= DB_MAX; t++) a.push(typeof o.zSigma === 'number' ? o.zSigma : Math.max(o.zSigmaMin || 1, hensonSd(t, o.zSigmaCap || 6))); return a; }
  class Zest {
    constructor(mu, sd, o) {
      this.o = o; this.n = 0; this.missLo = 0; this.hitHi = 0; this.done = false; this.flag = '';
      const mk = w => { const p = new Float64Array(DB_MAX + 1); let g = 0;
        for (let t = 0; t <= DB_MAX; t++) { p[t] = Math.exp(-0.5 * ((t - mu) / sd) ** 2); g += p[t]; }
        for (let t = 0; t <= DB_MAX; t++) p[t] = w * p[t] / g + (1 - w) / (DB_MAX + 1);
        return p; };
      this.p = mk(o.priorW);   // places stimuli and decides stopping
      this.q = o.estPriorW === undefined || o.estPriorW === null ? null : mk(Math.min(o.priorW, o.estPriorW));   // weaker prior for the reported estimate: less pull toward neighbours
      Object.assign(this, Zest.stats(this.p));
    }
    static stats(p) {
      let s = 0, m = 0, v = 0;
      for (let t = 0; t <= DB_MAX; t++) s += p[t];
      for (let t = 0; t <= DB_MAX; t++) { p[t] /= s; m += t * p[t]; }
      for (let t = 0; t <= DB_MAX; t++) v += (t - m) ** 2 * p[t];
      return { mean: m, sd: Math.sqrt(v) };
    }
    next() { return Math.min(this.o.hi, Math.max(this.o.lo, Math.round(this.mean))); }
    update(s, seen) {
      const o = this.o;
      const sg = o.sig || (o.sig = likSd(o));
      for (let t = 0; t <= DB_MAX; t++) {
        const ps = o.zFp + (1 - o.zFp - o.zFn) * Phi((t - s) / sg[t]);
        this.p[t] *= seen ? ps : 1 - ps; if (this.q) this.q[t] *= seen ? ps : 1 - ps;
      }
      Object.assign(this, Zest.stats(this.p)); this.n++;
      if (!seen && s <= o.lo) this.missLo++;
      if (seen && s >= o.hi) this.hitHi++;
      if (this.missLo >= 2) { this.done = true; this.flag = 'floor'; }
      else if (this.hitHi >= 2) { this.done = true; this.flag = 'ceil'; }
      else if (this.sd < o.sdStop || this.n >= o.maxN) this.done = true;
      if (this.done && this.q) Object.assign(this, Zest.stats(this.q));
      if (this.done && !this.flag && this.mean < o.lo) this.flag = 'floor';   // estimate below what the display can show
    }
  }

  // ---- suprathreshold screening: one level per point; same interface as Zest ----
  // seen at the screening level -> 'seen'; missed twice there but seen at brightest -> 'relative'; missed at brightest -> 'absolute'
  class Screen {
    constructor(level, lo) { this.level = level; this.lo = lo; this.n = 0; this.miss = 0; this.stage = 0; this.done = false; this.flag = ''; this.cat = null; this.mean = level; this.sd = 0; }
    next() { return this.stage === 0 ? this.level : this.lo; }
    update(s, seen) {
      this.n++;
      if (this.stage === 0) {
        if (seen) { this.done = true; this.cat = 'seen'; this.mean = this.level; }
        else if (++this.miss >= 2 || this.level <= this.lo) { if (this.level <= this.lo) { this.done = true; this.cat = 'absolute'; this.flag = 'floor'; this.mean = this.lo - 5; } else this.stage = 1; }
      } else {
        this.done = true;
        if (seen) { this.cat = 'relative'; this.mean = this.lo + 2; } else { this.cat = 'absolute'; this.flag = 'floor'; this.mean = this.lo - 5; }
      }
    }
  }

  // ---- one eye ----
  class EyeTest {
    constructor(opts) {
      const o = this.o = Object.assign({}, DEFAULTS, opts);
      if (o.eye !== 'R' && o.eye !== 'L') throw new Error('eye must be R or L');
      this.rng = o.rng || mulberry32(o.seed === undefined ? (Date.now() & 0x7fffffff) : o.seed);
      this.sizeDeg = GOLDMANN[o.size];
      this.bright = brightestDb(o.peak);
      this.lo = floorDb(o.peak);
      this.zo = { lo: this.lo, hi: DB_MAX, zSigma: o.zSigma, zSigmaMin: o.zSigmaMin, zSigmaCap: o.zSigmaCap, estPriorW: o.estPriorW, zFp: o.zFp, zFn: o.zFn, priorW: o.priorW,
                  sdStop: o.fast ? o.fastSdStop : o.sdStop, maxN: o.fast ? o.fastMaxN : o.maxN };
      this.practice = !!o.practiceRun;
      this.sp = SPACING[o.pattern]; this.nbr = this.sp + 0.01;
      this.prior = null;
      if (o.priorFromLast && o.priorMap && !o.screen) { this.prior = new Map(); for (const q of o.priorMap) if (q.est !== null && !q.extra) this.prior.set(q.x + ',' + q.y, q.est); }
      this.phase = 'grid'; this.headSpeed = 0; this.maxHeadSpeed = 0; this.flRun = 0;
      const bs = blindSpotNominal(o.eye);
      if (this.practice) {
        this.queue = [];
        for (const [x, y] of PRACTICE) this.queue.push({ type: 'practice', x, y, db: 22 });
        this.queue.push({ type: 'fp' });
        this.practiceLen = this.queue.length;
        for (let i = this.queue.length - 1; i > 0; i--) { const j = Math.floor(this.rng() * (i + 1)); [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]]; }
        this.points = [];
      } else {
        this.points = grid(o.pattern, o.eye).map(p => ({
          x: p.x, y: p.y, z: null, done: false, est: null, sd: null, n: 0, flag: '', extra: false, first: null, retest: null, cat: null,
          eligible: o.screen || !!this.prior || isSeed(o.pattern, p),
          nearBlindSpot: this.sp === 6 && p.x === bs.x && Math.abs(p.y) === 3,
        }));
      }
      // blind-spot candidates, nominal first, then by distance
      const c = [];
      for (const dx of [0, -2, 2]) for (const dy of [0, -2, 2]) c.push({ x: bs.x + dx, y: bs.y + dy, miss: 0, seen: 0, rejected: false });
      c.sort((a, b) => Math.hypot(a.x - bs.x, a.y - bs.y) - Math.hypot(b.x - bs.x, b.y - bs.y));
      this.bs = { state: this.practice ? 'off' : 'search', cand: c, x: null, y: null, remaps: 0 };
      this.state = 'idle'; this.trial = null; this.shown = null; this.trialId = 0;
      this.tNext = 0; this.activeMs = 0; this.tLast = null; this.lastPoint = null;
      this.c = { fl: 0, flPos: 0, fp: 0, fpPos: 0, fn: 0, fnPos: 0, untimely: 0, early: 0, unprompted: 0, headVoid: 0, trials: 0, zest: 0, practiceSeen: 0, practiceN: 0 };
      this.rts = []; this.log = []; this.startedAt = null; this.ps = { n: 0, r: 0, r2: 0, p: 0, p2: 0, ipd: 0, ni: 0 };
    }
    get done() { return this.state === 'done'; }
    _gap() { return this.o.gapMin + this.rng() * (this.o.gapMax - this.o.gapMin); }
    _window() {
      if (this.rts.length < 8) return this.o.respMax;
      const s = this.rts.slice().sort((a, b) => a - b);
      return Math.min(this.o.respMax, Math.max(800, 2 * s[s.length >> 1]));
    }
    _initZest(p) {
      if (this.o.screen) { p.z = new Screen(Math.max(this.lo, Math.round(hill(p.x, p.y) - 6)), this.lo); return; }
      const pm = this.prior ? this.prior.get(p.x + ',' + p.y) : undefined;
      if (pm !== undefined) { p.z = new Zest(Math.max(this.lo - 3, pm), 2, Object.assign({}, this.zo, { priorW: 0.8 })); return; }
      const nb = this.points.filter(q => q.done && !q.extra && Math.hypot(q.x - p.x, q.y - p.y) <= this.nbr);
      if (nb.length) p.z = new Zest(nb.reduce((a, q) => a + q.est, 0) / nb.length, this.o.nbrSd, this.zo);
      else p.z = new Zest(hill(p.x, p.y), this.o.seedSd, this.zo);
    }
    _pick() {
      if (this.practice) return this.queue.shift() || null;
      let open = this.points.filter(p => !p.done);
      if (!open.length && this.phase === 'grid') { this.phase = 'retest'; this._startRetests(); open = this.points.filter(p => !p.done); }
      if (!open.length && this.phase === 'retest') { this.phase = 'refine'; this._startRefine(); open = this.points.filter(p => !p.done); }
      if (!open.length) return null;
      let el = open.filter(p => p.eligible);
      if (!el.length) { open.forEach(p => p.eligible = true); el = open; }
      const r = this.rng(), o = this.o, u = (r - o.rateFP) / (1 - o.rateFP);
      if (r < o.rateFP) return { type: 'fp' };   // blank trials from the start, not pre-empted by the blind-spot search
      if (this.bs.state === 'search' && u < o.rateBS) {
        const c = this.bs.cand.find(k => !k.rejected);
        if (c) return { type: 'bs', cand: c, x: c.x, y: c.y, db: this.bright };
      }
      if (this.bs.state === 'found' && u < o.rateFL) return { type: 'fl', x: this.bs.x, y: this.bs.y, db: this.bright };
      if (u >= o.rateFL && u < o.rateFL + o.rateFN) {
        const f = o.screen ? [] : this.points.filter(p => p.done && p.est >= o.fnMinEst);
        if (f.length) { const p = f[Math.floor(this.rng() * f.length)]; return { type: 'fn', x: p.x, y: p.y, db: Math.max(this.lo, Math.round(p.est) - o.fnOffset) }; }
      }
      let pool = el.length > 1 ? el.filter(p => p !== this.lastPoint) : el;
      const p = pool[Math.floor(this.rng() * pool.length)];
      if (!p.z) this._initZest(p);
      this.lastPoint = p;
      return { type: 'zest', point: p, x: p.x, y: p.y, db: p.z.next() };
    }
    // Blind-spot grid points, or within 4.5 deg of the nominal or located blind spot.
    _nearBS(p) {
      if (p.nearBlindSpot) return true; if (this.sp !== 6) return false;
      const b = blindSpotNominal(this.o.eye), d = (x, y) => Math.hypot(p.x - x, (p.y - y) * 0.75);
      return d(b.x, b.y) < 4.5 || (this.bs.x !== null && d(this.bs.x, this.bs.y) < 4.5);
    }
    // Re-measure points that disagree with their neighbours or ended with a wide posterior.
    _startRetests() {
      const o = this.o; if (!o.retest || o.screen) return;
      const cl = e => Math.max(this.lo, e), R = this.sp * 1.42 + 0.01, cand = [];
      for (const p of this.points) {
        if (this._nearBS(p)) continue;   // the physiological blind spot is not an outlier
        const nb = this.points.filter(q => q !== p && !this._nearBS(q) && Math.hypot(q.x - p.x, q.y - p.y) <= R);
        if (nb.length < 3) continue;
        const med = median(nb.map(q => cl(q.est))), dev = Math.abs(cl(p.est) - med);
        if (dev > o.retestDelta || (p.flag === '' && p.sd > this.zo.sdStop + 1)) cand.push({ dev, p, med });
      }
      cand.sort((a, b) => b.dev - a.dev);
      for (const { p, med } of cand.slice(0, o.maxRetest)) {
        p.first = { est: p.est, flag: p.flag, n: p.n };
        p.done = false; p.eligible = true; p.z = new Zest((cl(p.est) + med) / 2, 6, this.zo);
      }
    }
    // Extra points at 2 deg spacing between neighbours that differ sharply (defect edges). 6 deg grids only.
    _startRefine() {
      const o = this.o; if (!o.refineEdges || o.screen || this.sp !== 6) return;
      const cl = e => Math.max(this.lo, e), pairs = [], g = this.points;
      for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) {
        const p = g[i], q = g[j], dx = Math.abs(p.x - q.x), dy = Math.abs(p.y - q.y);
        if (!((dx === 6 && dy === 0) || (dx === 0 && dy === 6))) continue;
        const d = Math.abs(cl(p.est) - cl(q.est));
        if (this._nearBS(p) || this._nearBS(q) || this._nearBS({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 })) continue;   // blind-spot edges use no budget
        const oneFloor = (p.flag === 'floor') !== (q.flag === 'floor') && Math.max(p.est, q.est) >= this.lo + 4;
        if (d >= o.edgeDelta || oneFloor) pairs.push({ d: oneFloor ? d + 20 : d, p, q });
      }
      pairs.sort((a, b) => b.d - a.d);
      for (const { p, q } of pairs.slice(0, o.maxExtra / 2)) for (const f of [1 / 3, 2 / 3])
        this.points.push({ x: Math.round(p.x + (q.x - p.x) * f), y: Math.round(p.y + (q.y - p.y) * f), z: new Zest((cl(p.est) + cl(q.est)) / 2, 8, this.zo),
                           done: false, est: null, sd: null, n: 0, flag: '', extra: true, axis: p.y === q.y ? 'x' : 'y', first: null, retest: null, cat: null, eligible: true, nearBlindSpot: false });
    }
    _begin(t) {
      const tr = this._pick();
      if (!tr) { this.state = 'done'; this.trial = null; return; }
      tr.t0 = t; tr.id = ++this.trialId; tr.window = this._window();
      this.trial = tr; this.state = 'trial';
      this.shown = tr.type === 'fp' ? null : { x: tr.x, y: tr.y, db: tr.db, sizeDeg: this.sizeDeg, until: t + this.o.stimMs };
    }
    _resolve(seen, t) {
      const tr = this.trial, c = this.c;
      if (tr.void) {   // head moved during the flash: discard, the point comes round again
        c.headVoid++; this.log.push({ t: Math.round(this.activeMs), type: tr.type, x: tr.x, y: tr.y, db: +tr.db.toFixed(1), seen, rt: null, void: true });
        this.trial = null; this.state = 'gap'; this.tNext = t + this._gap(); return;
      }
      c.trials++;
      const rt = seen ? t - tr.t0 : null;
      if (seen) this.rts.push(rt);
      if (tr.type === 'zest') {
        const p = tr.point; p.z.update(tr.db, seen); p.n = (p.first ? p.first.n : 0) + p.z.n; c.zest++;
        if (p.z.done) {
          p.done = true; p.est = p.z.mean; p.sd = p.z.sd; p.flag = p.z.flag; p.cat = p.z.cat || null;
          if (p.first) {   // retest: report the mean of the two (values at floor count as the floor)
            const a = p.first.est, b = p.z.mean; p.retest = [+a.toFixed(1), +b.toFixed(1)];
            if (p.first.flag === 'floor' && p.z.flag === 'floor') { p.est = (a + b) / 2; p.flag = 'floor'; }
            else { p.est = (Math.max(this.lo, a) + Math.max(this.lo, b)) / 2; p.flag = p.first.flag === 'ceil' && p.z.flag === 'ceil' ? 'ceil' : ''; }
            p.first = null;
          }
          p.z = null;
          for (const q of this.points) if (!q.done && Math.hypot(q.x - p.x, q.y - p.y) <= this.nbr) q.eligible = true;
        }
      } else if (tr.type === 'fp') { c.fp++; if (seen) c.fpPos++; }
      else if (tr.type === 'fl') {
        c.fl++;
        if (!seen) this.flRun = 0;
        else {
          c.flPos++;
          if (++this.flRun >= 2 && this.bs.remaps < 2) {   // two losses in a row: the located position may be wrong, find it again
            this.bs.remaps++; this.flRun = 0; this.bs.state = 'search'; this.bs.x = this.bs.y = null;
            this.bs.cand.forEach(k => { k.miss = 0; k.seen = 0; k.rejected = false; });
          }
        }
      }
      else if (tr.type === 'fn') { c.fn++; if (!seen) c.fnPos++; }
      else if (tr.type === 'practice') { c.practiceN++; if (seen) c.practiceSeen++; }
      else if (tr.type === 'bs') {
        const k = tr.cand;
        if (seen) { if (++k.seen >= 2) { k.rejected = true; if (this.bs.cand.every(q => q.rejected)) this.bs.state = 'notfound'; } }   // two seen to reject: one false positive does not move it
        else if (++k.miss >= 2) { this.bs.state = 'found'; this.bs.x = k.x; this.bs.y = k.y; }
      }
      this.log.push({ t: Math.round(this.activeMs), type: tr.type, x: tr.x === undefined ? null : tr.x, y: tr.y === undefined ? null : tr.y,
                      db: tr.db === undefined ? null : +tr.db.toFixed(1), seen, rt: rt === null ? null : Math.round(rt) });
      this.trial = null; this.state = 'gap'; this.tNext = t + this._gap();
    }
    frame(t) {
      if (this.state === 'idle') { this.state = 'gap'; this.tNext = t + 1000; this.startedAt = new Date().toISOString(); }
      if (this.state !== 'paused' && this.state !== 'done') {
        if (this.tLast !== null) this.activeMs += Math.max(0, Math.min(250, t - this.tLast));
        this.tLast = t;
        if (this.headSpeed > this.maxHeadSpeed) this.maxHeadSpeed = this.headSpeed;
        if (this.state === 'trial' && this.shown && t < this.shown.until + 50 && this.headSpeed > this.o.headLimit && this.c.headVoid < 60) this.trial.void = true;
        if (this.state === 'trial' && t - this.trial.t0 > this.trial.window) this._resolve(false, t);
        if (this.state === 'gap' && t >= this.tNext) this._begin(t);
      }
      const s = this.shown && this.state !== 'paused' && t < this.shown.until ? this.shown : null;
      return { eye: this.o.eye, stim: s, fixation: true, done: this.state === 'done',
               trialId: this.trial ? this.trial.id : undefined, trialType: this.trial ? this.trial.type : undefined };
    }
    press(t) {
      if (this.state === 'trial') {
        const dt = t - this.trial.t0;
        if (dt < this.o.respMin) { this.c.untimely++; this.c.early++; this._logPress('early', t); this.trial = null; this.state = 'gap'; this.tNext = t + this._gap(); }  // anticipation: void the trial
        else if (dt <= this.trial.window) this._resolve(true, t);
        else { this.c.untimely++; this.c.unprompted++; this._logPress('unprompted', t); }
      } else if (this.state === 'gap') { this.c.untimely++; this.c.unprompted++; this._logPress('unprompted', t); this.tNext = Math.max(this.tNext, t + 400); }   // press with no stimulus
    }
    _logPress(type, t) { this.log.push({ t: Math.round(this.activeMs), type, x: null, y: null, db: null, seen: true, rt: null }); }
    pause() { if (this.state === 'done' || this.state === 'paused') return; this.trial = null; this.shown = null; this.state = 'paused'; }
    resume(t) { if (this.state !== 'paused') return; this.state = 'gap'; this.tLast = t; this.tNext = t + 1000; }
    pose(roll, pitch, ipdMm) {   // head roll and pitch (deg) and IPD (mm), sampled while testing
      if (this.state !== 'trial' && this.state !== 'gap') return; const s = this.ps;
      if (roll !== null && roll !== undefined) { s.n++; s.r += roll; s.r2 += roll * roll; s.p += pitch; s.p2 += pitch * pitch; }
      if (ipdMm) { s.ni++; s.ipd += ipdMm; }
    }
    get progress() { return this.practice ? 1 - this.queue.length / this.practiceLen : this.points.filter(p => p.done).length / this.points.length; }

    results() {
      const o = this.o, c = this.c, lo = this.lo;
      const pts = this.points.map(p => {
        const q = { x: p.x, y: p.y, est: p.est === null ? null : +p.est.toFixed(1), flag: p.flag, n: p.n, sd: p.sd === null ? null : +p.sd.toFixed(2), nearBlindSpot: p.nearBlindSpot };
        if (p.extra) { q.extra = true; q.axis = p.axis; }
        if (p.retest) q.retest = p.retest;
        if (p.cat) q.cat = p.cat;
        return q;
      });
      const gridPts = pts.filter(p => !p.extra), fin = gridPts.filter(p => p.est !== null), finNB = fin.filter(p => !p.nearBlindSpot);
      const notes = [];
      if (this.bs.state !== 'found') notes.push('Blind spot not located: fixation monitoring was off for this eye.');
      const sgn = o.eye === 'R' ? 1 : -1;
      const temp = fin.filter(p => p.x * sgn >= 9 && p.x * sgn <= 21 && Math.abs(p.y) <= 9);
      if (temp.length && temp.filter(p => p.flag === 'floor').length / temp.length >= 0.75)
        notes.push('Temporal field around the blind spot is at floor: the blind-spot method cannot detect fixation loss here.');
      if (fin.length < gridPts.length) notes.push('Test incomplete: ' + fin.length + ' of ' + gridPts.length + ' points finished.');
      if (this.bs.remaps) notes.push('Blind spot was re-located ' + this.bs.remaps + ' time' + (this.bs.remaps > 1 ? 's' : '') + ' after consecutive fixation losses.');
      if (c.headVoid) notes.push(c.headVoid + ' presentation' + (c.headVoid > 1 ? 's were' : ' was') + ' repeated because the head was moving.');
      const bsOff = bsOffsetNote(o.eye, this.bs.state === 'found' ? this.bs : null, null); if (bsOff) notes.push(bsOff);
      const top = topRowNote(fin, o.pattern, lo); if (top) notes.push(top);
      if (this.prior) notes.push('Started from the previous test (' + (o.priorSource || 'unknown date') + '): biased toward "no change".');
      let bsMap = null;
      if (o.pattern === 'BS') { const f = fin.filter(p => p.flag === 'floor'); bsMap = { areaDeg2: f.length * 4, cx: f.length ? +(f.reduce((a, p) => a + p.x, 0) / f.length).toFixed(1) : null, cy: f.length ? +(f.reduce((a, p) => a + p.y, 0) / f.length).toFixed(1) : null };
        const n = bsOffsetNote(o.eye, null, bsMap); if (n) notes.push(n); }
      const ps = this.ps, sd = (a, a2, n) => n > 1 ? +Math.sqrt(Math.max(0, (a2 - a * a / n) / (n - 1))).toFixed(1) : null;
      const head = ps.n ? { rollDeg: +(ps.r / ps.n).toFixed(1), rollSd: sd(ps.r, ps.r2, ps.n), pitchDeg: +(ps.p / ps.n).toFixed(1), pitchSd: sd(ps.p, ps.p2, ps.n), frames: ps.n } : null;
      const mins = this.activeMs / 60000;
      const settings = {}; for (const k of Object.keys(DEFAULTS)) settings[k] = o[k];
      return {
        label: 'home VR perimetry, uncalibrated, not a medical device', units: 'nominal dB, uncalibrated',
        version: 2, person: o.person || null, session: null, eye: o.eye, pattern: o.pattern, practice: this.practice, startedAt: this.startedAt, durationMs: Math.round(this.activeMs),
        settings, sizeDeg: this.sizeDeg, floorDb: lo, brightestDb: +this.bright.toFixed(2), complete: fin.length === gridPts.length,
        strategy: o.screen ? 'screen' : o.fast ? 'fast' : 'standard', priorSource: this.prior ? (o.priorSource || null) : null, bsMap,
        nRetested: pts.filter(p => p.retest).length, nExtra: pts.filter(p => p.extra).length,
        points: pts,
        meanSensitivity: finNB.length ? +(finNB.reduce((a, p) => a + Math.max(lo, p.est), 0) / finNB.length).toFixed(2) : null,
        nFloor: finNB.filter(p => p.flag === 'floor').length, nCeil: finNB.filter(p => p.flag === 'ceil').length, nBlindSpotExcluded: fin.length - finNB.length,
        scale: scaleInfo(o.peak, o.gamma), head, ipdMm: ps.ni ? +(ps.ipd / ps.ni).toFixed(1) : null,
        presentations: c.trials, zestPresentations: c.zest,
        reliability: { fixationLosses: c.flPos, fixationTrials: c.fl, falsePos: c.fpPos, falsePosTrials: c.fp,
                       falsePosUpper95: c.fp ? +cpUpper(c.fpPos, c.fp).toFixed(3) : null,
                       falseNeg: c.fnPos, falseNegTrials: c.fn, untimely: c.untimely, early: c.early, unprompted: c.unprompted, unpromptedPerMin: mins > 0 ? +(c.unprompted / mins).toFixed(2) : null, headVoided: c.headVoid, maxHeadSpeed: Math.round(this.maxHeadSpeed),
                       medianRtMs: this.rts.length ? Math.round(this.rts.slice().sort((a, b) => a - b)[this.rts.length >> 1]) : null },
        blindSpot: { state: this.bs.state, x: this.bs.x, y: this.bs.y, remaps: this.bs.remaps },
        practiceSeen: c.practiceSeen, practiceN: c.practiceN,
        notes, trials: this.log,
      };
    }
  }

  // ---- whole session: prompts, practice, eyes ----
  const EYE_NAME = { R: 'RIGHT', L: 'LEFT' };
  // Spoken prompts. Each key has a pre-recorded clip in audio/<key>.mp3 (tools/make_voice.py); the text is the fallback for browser speech.
  const SPEECH = {
    intro: 'Welcome. Check that the headset brightness is at maximum. Keep both eyes open, and look at the orange dot the whole time. Press the trigger whenever you see a flash. Press the trigger now to continue.',
    rest_R: 'Time for a rest. Press the trigger when you are ready for the right eye.',
    rest_L: 'Time for a rest. Press the trigger when you are ready for the left eye.',
    practice_R: 'Practice round, right eye. Press the trigger to start.',
    practice_L: 'Practice round, left eye. Press the trigger to start.',
    practice_done: 'Practice finished. Press the trigger to continue.',
    test_R: 'Right eye test. Keep looking at the orange dot. Press the trigger to start.',
    test_L: 'Left eye test. Keep looking at the orange dot. Press the trigger to start.',
    finished: 'All done. You can take the headset off.',
    paused: 'Paused. Press the grip button to resume, or hold it for two seconds to end the test.',
    cal_1: 'Display check, one of three. The centre disc flickers. Choose the grey ring that matches its brightness. Trigger steps to the next grey. Grip confirms.',
    cal_2: 'Display check, two of three.',
    cal_3: 'Display check, three of three.',
  };
  class Session {
    constructor(settings) {
      const s = this.s = Object.assign({}, DEFAULTS, settings);
      this.eyes = s.eyes || ['R', 'L'];
      this.notice = '';
      this.stages = [];
      const msg = (text, key) => this.stages.push({ type: 'msg', text, sayKey: key, say: SPEECH[key] });
      const test = (eye, practiceRun) => this.stages.push({ type: 'test', test: new EyeTest(Object.assign({}, s, { eye, practiceRun, pattern: practiceRun ? '30-2' : s.pattern, priorMap: s.priorMaps ? s.priorMaps[eye] : null, priorSource: s.priorSources ? s.priorSources[eye] : null, seed: s.seed === undefined ? undefined : s.seed + this.stages.length })) });
      msg('Home visual field test\nUncalibrated. Not a medical device.\n\nHeadset brightness at MAXIMUM. Dark, quiet room.\nKeep both eyes open. Look at the orange dot the whole time.\nPress the trigger (or pinch) whenever you see a flash anywhere.\nYou will miss many flashes. That is expected.\nGrip button pauses. Hold trigger or grip 2 seconds to exit at any time.\n\nPress trigger to continue.', 'intro');
      this.eyes.forEach((eye, i) => {
        if (i > 0) msg('Rest. Close your eyes for a minute.\n\nPress trigger when ready for the ' + EYE_NAME[eye] + ' eye.', 'rest_' + eye);
        if (i === 0 && s.practice) {
          msg('Practice, ' + EYE_NAME[eye] + ' eye. About 15 seconds.\n\nPress trigger to start.', 'practice_' + eye);
          test(eye, true);
          this.stages.push({ type: 'msg', text: null, practiceSummary: true, sayKey: 'practice_done', say: SPEECH.practice_done });
        }
        msg(EYE_NAME[eye] + ' eye test. About ' + (s.screen ? 3 : s.fast ? 9 : 12) + ' minutes.\nThe flashes appear to your ' + EYE_NAME[eye] + ' eye only.\nKeep looking at the orange dot.\n\nPress trigger to start.', 'test_' + eye);
        test(eye, false);
      });
      msg('Finished. Take the headset off.\n\nPress trigger to exit.', 'finished');
      this.id = s.sessionId || new Date().toISOString();
      this.i = 0; this.t0 = null; this.userPaused = false; this.hidden = false; this.done = false;
    }
    get stage() { return this.stages[this.i]; }
    _advance(t) { this.i++; this.t0 = t; if (this.i >= this.stages.length) this.done = true; }
    frame(t) {
      if (this.t0 === null) this.t0 = t;
      if (this.done) return { done: true, message: null, stim: null, fixation: false, eye: null };
      const st = this.stage;
      if (st.type === 'msg') {
        let text = st.text;
        if (st.practiceSummary) { const r = this.stages[this.i - 1].test.c; text = 'Practice done: you responded to ' + r.practiceSeen + ' of ' + r.practiceN + ' flashes.\n\nPress trigger to continue.'; }
        if (this.i === 0 && this.notice) text += '\n\n' + this.notice;
        return { done: false, message: text, say: st.say, sayKey: st.sayKey, stim: null, fixation: false, eye: null };
      }
      const out = st.test.frame(t);
      if (out.done) { this._advance(t); return this.frame(t); }
      if (this.userPaused || this.hidden) { out.message = 'Paused (' + Math.round(100 * st.test.progress) + '% done).\n\nGrip button to resume.\nHold grip or trigger 2 seconds to end the test.'; out.say = SPEECH.paused; out.sayKey = 'paused'; out.fixation = false; }
      else out.message = null;
      return out;
    }
    press(t) {
      if (this.done) return;
      const st = this.stage;
      if (st.type === 'msg') { if (t - this.t0 > 800) this._advance(t); }
      else if (!this.userPaused && !this.hidden) st.test.press(t);
    }
    _applyPause(t) {
      const st = this.stage; if (!st || st.type !== 'test') return;
      if (this.userPaused || this.hidden) st.test.pause(); else st.test.resume(t);
    }
    squeeze(t) { if (this.done || this.stage.type !== 'test') return; this.userPaused = !this.userPaused; this._applyPause(t); }
    setHeadSpeed(v) { const st = this.stage; if (st && st.type === 'test') st.test.headSpeed = v; }
    setPose(roll, pitch, ipdMm) { const st = this.stage; if (st && st.type === 'test' && !this.userPaused && !this.hidden) st.test.pose(roll, pitch, ipdMm); }
    setVisible(v, t) { this.hidden = !v; if (!v) this.userPaused = true; if (!this.done) this._applyPause(t); }  // stays paused until grip
    results() {   // each eye carries the session: id, eye order, its position in it, and the practice result
      const pr = this.stages.find(s => s.type === 'test' && s.test.practice && s.test.startedAt), t = pr && pr.test;
      const practice = t ? { eye: t.o.eye, seen: t.c.practiceSeen, n: t.c.practiceN, falsePos: t.c.fpPos, falsePosTrials: t.c.fp, unprompted: t.c.unprompted, complete: !t.queue.length, trialLog: compactTrials(t.log) } : null;
      return this.stages.filter(s => s.type === 'test' && !s.test.practice && s.test.startedAt).map(s => {
        const r = s.test.results(); r.session = { id: this.id, order: this.eyes.slice(), position: this.eyes.indexOf(r.eye) + 1, orderChoice: this.s.orderChoice || null, practice }; return r;
      });
    }
  }

  // ---- display check: a disc alternating between two levels on successive frames has their mean luminance, whatever the
  // compositor does spatially; which solid grey matches it tells the transfer function. Levels chain by bisection. ----
  const CAL_GAMMAS = [1.8, 2.0, 'srgb', 2.4, 2.6];
  const CAL_FRACS = [0.5, 0.25, 0.75];   // page 2 alternates the page-1 match with black, page 3 with white
  const CAL_PAGES = CAL_FRACS;
  class Calibration {
    constructor() { this.page = 0; this.sel = 2; this.picks = []; this.done = false; this.t0 = null; this.maxFrameRate = true; this.s = { peak: 100, gamma: 'srgb', pattern: '30-2' }; }
    frame(t) {
      if (this.t0 === null) this.t0 = t;
      if (this.done) return { done: true, message: null, stim: null, fixation: false, eye: null };
      const half = this.picks.length ? encode(0.5, this.picks[0]) : null;
      const pair = this.page === 0 ? [0, 1] : this.page === 1 ? [0, half] : [half, 1];
      return { done: false, stim: null, fixation: false, eye: null, messageTop: true, sayKey: 'cal_' + (this.page + 1), say: SPEECH['cal_' + (this.page + 1)],
               message: 'Display check ' + (this.page + 1) + ' of ' + CAL_PAGES.length + '\nThe centre disc flickers; the ring around it is plain grey. Step through the five greys and choose the one where the disc blends into the ring best. Judge brightness, ignore the shimmer.\nTrigger: next grey. Grip: confirm.',
               calib: { sel: this.sel, n: CAL_GAMMAS.length, x: 0, y: -8, inner: 2.5, outer: 6, lo: pair[0], hi: pair[1], level: encode(CAL_FRACS[this.page], CAL_GAMMAS[this.sel]), gamma: CAL_GAMMAS[this.sel] } };
    }
    press(t) { if (!this.done && t - this.t0 > 300) this.sel = (this.sel + 1) % CAL_GAMMAS.length; }
    squeeze(t) { if (this.done || t - this.t0 < 600) return; this.picks.push(CAL_GAMMAS[this.sel]); this.page++; this.sel = 2; this.t0 = t; if (this.page >= CAL_PAGES.length) this.done = true; }
    setVisible() {} setHeadSpeed() {}
    results() {
      const p = this.picks, complete = p.length === CAL_PAGES.length, agree = complete && p.every(g => g === p[0]);
      return { picks: p, complete, agree, gamma: agree ? p[0] : null, levels: CAL_FRACS, method: 'frame-alternation' };
    }
  }

  // ---- quality notes, scale, statistics ----
  // Blind spot found 2 deg or more from nominal vertically (the candidate lattice step), or a blind-spot map centre over 2 deg off.
  function bsOffsetNote(eye, bs, map) {
    const ny = blindSpotNominal(eye).y, dy = bs ? bs.y - ny : map && map.cy !== null ? map.cy - ny : 0;
    if (bs ? Math.abs(dy) < 2 : Math.abs(dy) <= 2) return null;
    return 'Blind spot ' + (bs ? 'found ' : 'map centre ') + Math.abs(dy).toFixed(1) + '° ' + (dy > 0 ? 'above' : 'below') + ' the expected position: possibly the headset sits tilted on the face, or fixation is off. Refit the headset and compare with the other eye' + (bs ? ', or run a blind-spot map.' : '.');
  }
  // 30-2 top row (27 deg) uniformly below the row under it, beyond what the bottom row shows: lid, brow or lens edge.
  function topRowNote(fin, pattern, lo) {
    if (pattern !== '30-2') return null;
    const row = y => fin.filter(p => p.y === y && !p.extra).map(p => Math.max(lo, p.est)), m = a => a.reduce((x, y) => x + y, 0) / a.length;
    const t = row(27), u = row(21), b = row(-27), l = row(-21);
    if (t.length < 4 || u.length < 6) return null;
    const drop = m(u) - m(t), dropB = b.length === 4 && l.length === 6 ? m(l) - m(b) : 0;
    if (drop < 5 || drop - dropB < 3 || !t.every(v => v < m(u) - 2)) return null;
    return 'Top row (27°) uniformly ' + drop.toFixed(1) + ' dB below the row under it: possibly the upper lid, brow or lens edge rather than the field. Lift the lid or refit the headset and repeat.';
  }
  // Display steps (8-bit codes) that a level sits above the background: the top of the scale is only a step or two.
  function scaleInfo(peak, gamma) {
    const bg = Math.round(encode(BG_CD / peak, gamma) * 255), bl = decode(bg / 255, gamma), st = db => +(encode(bl + dbToDeltaCd(db) / peak, gamma) * 255 - bg).toFixed(2);   // as xr.js
    return { assumedPeak: peak, gamma, floorDb: floorDb(peak), stepsAt40: st(40), stepsAt36: st(36), stepsAt30: st(30) };
  }
  // Upper limit of the two-sided 95% Clopper-Pearson interval for x of n.
  function cpUpper(x, n, alpha) {
    if (!n) return 1; if (x >= n) return 1; const a = (alpha || 0.05) / 2;
    const cdf = p => { let s = 0, t = Math.pow(1 - p, n); for (let k = 0; k <= x; k++) { s += t; t *= (n - k) / (k + 1) * p / (1 - p); } return s; };
    let lo = x / n, hi = 1; for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (cdf(m) > a) lo = m; else hi = m; } return hi;
  }
  // Compact trial log for storage: [t (0.1 s), type, x, y, dB, seen (1/0, -1 = discarded), RT ms]. Catch types: fp fl fn bs; real: z.
  const TCODE = { zest: 'z', practice: 'pr', unprompted: 'u', early: 'e' };
  const TLOG_COLS = ['t_ds', 'type', 'x', 'y', 'db', 'seen', 'rt_ms'];
  function compactTrials(log) {
    if (!Array.isArray(log)) return null;
    return { cols: TLOG_COLS, rows: log.map(e => [Math.round(e.t / 100), TCODE[e.type] || e.type, e.x, e.y, e.db === null ? null : Math.round(e.db * 10) / 10, e.void ? -1 : e.seen ? 1 : 0, e.rt]) };
  }

  // ---- change against a personal baseline ----
  // Baseline: per-point mean and test-retest SD over earlier results (same eye, pattern, setup), at least 3 of them.
  function baseline(r, prev) {
    if (prev.length < 3) return null;
    const pts = [];
    for (const p of r.points.filter(p => !p.extra)) {
      const v = [], fl = [];
      for (const h of prev) { const q = h.points.find(b => b.x === p.x && b.y === p.y && !b.extra); if (q && q.est !== null) { v.push(Math.max(h.floorDb, q.est)); fl.push(q.flag === 'floor'); } }
      if (v.length < 3) continue;
      const m = v.reduce((a, b) => a + b, 0) / v.length, sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
      pts.push({ x: p.x, y: p.y, est: m, sd, n: v.length, lim: Math.max(3, 2 * sd), flag: fl.every(Boolean) ? 'floor' : '' });
    }
    return { points: pts, floorDb: Math.max(...prev.map(h => h.floorDb)), n: prev.length };
  }
  // Mean change, and the same after removing the general shift (whole-field offset: brightness setting, fog, a tired day).
  // Shift = 85th percentile of the changes at points the baseline could see, less what noise alone puts at that percentile.
  function changeStats(r, base) {
    if (!base) return null;
    const lo = Math.max(r.floorDb, base.floorDb), d = [], inf = [], sds = [];
    for (const p of r.points) {
      if (p.extra || p.nearBlindSpot || p.est === null) continue;
      const q = base.points.find(b => b.x === p.x && b.y === p.y); if (!q) continue;
      const e = { x: p.x, y: p.y, d: Math.max(lo, p.est) - Math.max(lo, q.est), lim: q.lim, informative: q.flag !== 'floor' && q.est > lo + 1 };
      d.push(e); if (e.informative) { inf.push(e.d); sds.push([e.d, Math.max(1, q.sd) * Math.sqrt(1 + 1 / q.n)]); }
    }
    if (!d.length) return null;
    const qt = (a, f) => { const s = a.slice().sort((x, y) => x - y), i = f * (s.length - 1), k = Math.floor(i); return s[k] + (s[Math.min(s.length - 1, k + 1)] - s[k]) * (i - k); };
    const top = inf.length >= 10 ? qt(inf, 0.7) : 0;   // noise SD taken from the points that set the percentile, not from changed ones
    const shift = inf.length >= 10 ? qt(inf, 0.85) - 1.036 * qt(sds.filter(v => v[0] >= top).map(v => v[1]), 0.5) : 0;
    let worse = 0, better = 0, sum = 0, lsum = 0;
    for (const e of d) { e.local = e.informative ? e.d - shift : e.d; sum += e.d; lsum += e.local; if (e.local <= -e.lim) worse++; if (e.local >= e.lim) better++; }
    return { mean: sum / d.length, shift, localMean: lsum / d.length, worse, better, n: d.length, points: d };
  }

  // ---- simulation support ----
  // Henson et al. (2000) variability, as OPI SimHenson: P(seen) = fpr + (1-fpr-fnr) * (1 - Phi((s - t)/sd)).
  function hensonSd(t, cap) { return Math.min(cap === undefined ? 6 : cap, Math.exp(-0.081 * t + 3.27)); }
  function makeObserver(field, o) {   // field(x,y) -> true threshold dB (use -100 for blind)
    o = Object.assign({ fpr: 0.03, fnr: 0.03, flr: 0, rng: Math.random, never: false, cap: 6 }, o);
    return function (stim, type) {
      if (o.never) return null;
      let p;
      if (!stim) p = o.fpr;
      else if (type === 'fl' || type === 'bs') { const t = o.rng() < o.flr ? 30 : field(stim.x, stim.y); p = o.fpr + (1 - o.fpr - o.fnr) * (1 - Phi((stim.db - t) / hensonSd(t, o.cap))); }
      else { const t = field(stim.x, stim.y); p = o.fpr + (1 - o.fpr - o.fnr) * (1 - Phi((stim.db - Math.max(t, -100)) / hensonSd(Math.max(t, 0), o.cap))); if (t <= -50) p = o.fpr; }
      if (o.rng() >= p) return null;
      return 300 + 250 * o.rng() + 150 * o.rng();   // reaction time, ms
    };
  }
  function runVirtual(test, observer, dt) {
    dt = dt || 1000 / 90;
    let t = 0, last, pressAt = null;
    while (!test.done && t < 3600e3) {
      const out = test.frame(t);
      if (out.trialId !== undefined && out.trialId !== last) { last = out.trialId; const rt = observer(out.stim, out.trialType); pressAt = rt === null ? null : t + rt; }
      if (pressAt !== null && t >= pressAt) { test.press(pressAt); pressAt = null; }
      t += dt;
    }
    return test.results();
  }
  function inBlindSpot(x, y, eye, ax, ay) { const b = blindSpotNominal(eye); return ((x - b.x) / (ax || 2.75)) ** 2 + ((y - b.y) / (ay || 3.75)) ** 2 <= 1; }

  return { DEFAULTS, BG_CD, cpUpper, compactTrials, topRowNote, bsOffsetNote, scaleInfo, likSd, DB_MAX, GOLDMANN, SPACING, SPEECH, grid, isSeed, Screen, Calibration, encode, decode, blindSpotNominal, hill, Zest, EyeTest, Session, mulberry32, Phi,
           dbToDeltaCd, deltaCdToDb, brightestDb, floorDb, srgbEncode, srgbDecode, hensonSd, baseline, changeStats, makeObserver, runVirtual, inBlindSpot };
});
