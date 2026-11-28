// Node simulation of EyeTest in virtual time with synthetic observers. Usage: node test/sim.js [nRuns] [key=value ...]
'use strict';
const VF = require('../exam.js');
const N = +(process.argv[2] || 20);
const extra = {};
for (const a of process.argv.slice(3)) { const [k, v] = a.split('='); extra[k] = v === 'true' ? true : v === 'false' ? false : isNaN(+v) ? v : +v; }
const BLIND = -100;
const wob = (x, y) => ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1) * 1.5;   // fixed per-point texture
const normal = eye => (x, y) => VF.inBlindSpot(x, y, eye) ? BLIND : 32 - 0.25 * Math.hypot(x, y) + wob(x, y);
const fields = {
  normal,
  hemianopiaR: eye => (x, y) => x > 0 ? BLIND : normal(eye)(x, y),
  bigBlindSpot: eye => (x, y) => VF.inBlindSpot(x, y, eye, 8, 10) ? BLIND : normal(eye)(x, y),
};
const cases = [
  ['normal', 'normal', {}],
  ['normal, fixation loss 20%', 'normal', { flr: 0.2 }],
  ['normal, fnr 10%', 'normal', { fnr: 0.10 }],
  ['R hemianopia', 'hemianopiaR', {}],
  ['enlarged blind spot', 'bigBlindSpot', {}],
  ['20% FP presser', 'normal', { fpr: 0.20 }],
  ['non-responder', 'normal', { never: true }],
];
const pct = (a, b) => b ? (100 * a / b).toFixed(0) + '%' : 'n/a';
console.log('runs per case:', N, ' settings:', JSON.stringify(extra));
console.log('case                        eye  MAE   bias  blind->floor  seeing->floor  pres  min   FL        FP        FN      BSfound untimely');
let fail = 0;
for (const [name, fkey, obs] of cases) for (const eye of ['R', 'L']) {
  let ae = 0, be = 0, nm = 0, bf = 0, nb = 0, sf = 0, pres = 0, ms = 0, fl = 0, flN = 0, fp = 0, fpN = 0, fn = 0, fnN = 0, bs = 0, unt = 0;
  for (let i = 0; i < N; i++) {
    const rng = VF.mulberry32(1000 * i + 7);
    const field = fields[fkey](eye);
    const t = new VF.EyeTest(Object.assign({ eye, seed: i + 1 }, extra));
    const r = VF.runVirtual(t, VF.makeObserver(field, Object.assign({ fpr: 0.03, fnr: 0.01, rng }, obs)));
    if (!r.complete) { fail++; console.log('INCOMPLETE', name, eye, i); }
    for (const p of r.points) {
      const tt = field(p.x, p.y);
      if (tt === BLIND) { nb++; if (p.flag === 'floor') bf++; }
      else { nm++; ae += Math.abs(p.est - tt); be += p.est - tt; if (p.flag === 'floor') sf++; }
    }
    const q = r.reliability;
    pres += r.presentations; ms += r.durationMs; fl += q.fixationLosses; flN += q.fixationTrials; fp += q.falsePos; fpN += q.falsePosTrials;
    fn += q.falseNeg; fnN += q.falseNegTrials; bs += r.blindSpot.state === 'found'; unt += q.untimely;
  }
  console.log(name.padEnd(27), eye.padEnd(3), (ae / nm).toFixed(2).padStart(5), (be / nm).toFixed(2).padStart(6),
    (pct(bf, nb) + ' of ' + (nb / N).toFixed(0)).padStart(12), pct(sf, nm).padStart(9), String(Math.round(pres / N)).padStart(9), (ms / N / 60000).toFixed(1).padStart(5),
    (pct(fl, flN) + ' /' + (flN / N).toFixed(0)).padStart(9), (pct(fp, fpN) + ' /' + (fpN / N).toFixed(0)).padStart(9), (pct(fn, fnN) + ' /' + (fnN / N).toFixed(0)).padStart(9),
    (bs + '/' + N).padStart(7), (unt / N).toFixed(1).padStart(6));
}
// edge check: hemianopia border columns
{
  const eye = 'R', field = fields.hemianopiaR(eye); let wrong = 0, tot = 0;
  for (let i = 0; i < N; i++) {
    const r = VF.runVirtual(new VF.EyeTest(Object.assign({ eye, seed: 50 + i }, extra)), VF.makeObserver(field, { fnr: 0.01, rng: VF.mulberry32(i + 99) }));
    for (const p of r.points) if (Math.abs(p.x) === 3) { tot++; if ((p.x > 0) !== (p.flag === 'floor')) wrong++; }
  }
  console.log('hemianopia border (x=±3) misclassified floor/not-floor:', wrong, 'of', tot);
}

// ---- feature checks ----
const run = (eye, field, opts, obs, seed) => VF.runVirtual(new VF.EyeTest(Object.assign({ eye, seed }, extra, opts)), VF.makeObserver(field, Object.assign({ fnr: 0.01, rng: VF.mulberry32(seed * 31 + 5) }, obs)));
const maeOf = (r, field) => { let a = 0, n = 0; for (const p of r.points) { if (p.extra) continue; const t = field(p.x, p.y); if (t !== BLIND) { a += Math.abs(p.est - t); n++; } } return a / n; };
{ // retest on/off
  let on = 0, off = 0, big1 = 0, big0 = 0, nr = 0, m1 = 0, m0 = 0;
  for (let i = 0; i < N; i++) { const f = fields.normal('R');
    const a = run('R', f, { refineEdges: false }, {}, 200 + i), b = run('R', f, { refineEdges: false, retest: false }, {}, 200 + i);
    on += maeOf(a, f); off += maeOf(b, f); nr += a.nRetested; m1 += a.durationMs; m0 += b.durationMs;
    for (const [r, k] of [[a, 1], [b, 0]]) for (const p of r.points) { const t = f(p.x, p.y); if (t !== BLIND && Math.abs(p.est - t) > 6) k ? big1++ : big0++; } }
  console.log(`retest: MAE ${(off / N).toFixed(2)} -> ${(on / N).toFixed(2)}; points off by >6 dB per test ${(big0 / N).toFixed(2)} -> ${(big1 / N).toFixed(2)}; ${(nr / N).toFixed(1)} retested, +${((m1 - m0) / N / 60000).toFixed(2)} min`);
}
{ // edge refinement on hemianopia: extras at x=-1 should see, x=+1 should not
  let ok = 0, tot = 0, ne = 0, dm = 0;
  for (let i = 0; i < N; i++) { const f = fields.hemianopiaR('R'); const a = run('R', f, {}, {}, 300 + i), b = run('R', f, { refineEdges: false }, {}, 300 + i);
    ne += a.nExtra; dm += a.durationMs - b.durationMs;
    for (const p of a.points) if (p.extra && Math.abs(p.x) === 1) { tot++; if ((p.x > 0) === (p.flag === 'floor')) ok++; } }
  console.log(`edge refinement (hemianopia): ${(ne / N).toFixed(1)} extra points, +${(dm / N / 60000).toFixed(2)} min; midline extras (x=±1) classified correctly ${ok}/${tot}`);
  let nn = 0; for (let i = 0; i < N; i++) nn += run('R', fields.normal('R'), {}, {}, 320 + i).nExtra;
  console.log(`edge refinement (normal): ${(nn / N).toFixed(1)} extra points`);
}
{ // prior from last test: unchanged field, and a field that changed
  const f0 = fields.normal('R'), f1 = fields.hemianopiaR('R'); let s = [0, 0, 0, 0], d = [0, 0, 0, 0], miss = 0, tot = 0;
  for (let i = 0; i < N; i++) {
    const base = run('R', f0, {}, {}, 400 + i), o = { priorFromLast: true, priorMap: base.points };
    const a = run('R', f0, {}, {}, 500 + i), b = run('R', f0, o, {}, 500 + i), c = run('R', f1, {}, {}, 600 + i), e = run('R', f1, o, {}, 600 + i);
    [a, b, c, e].forEach((r, k) => { s[k] += maeOf(r, k < 2 ? f0 : f1); d[k] += r.durationMs / 60000; });
    for (const p of e.points) if (!p.extra && p.x > 0) { tot++; if (p.flag !== 'floor') miss++; }
  }
  console.log(`prior-from-last, unchanged field: MAE ${(s[0] / N).toFixed(2)} -> ${(s[1] / N).toFixed(2)}, minutes ${(d[0] / N).toFixed(1)} -> ${(d[1] / N).toFixed(1)}`);
  console.log(`prior-from-last, new hemianopia: seeing-side MAE ${(s[2] / N).toFixed(2)} -> ${(s[3] / N).toFixed(2)}, minutes ${(d[2] / N).toFixed(1)} -> ${(d[3] / N).toFixed(1)}; newly blind points not reported at floor ${miss}/${tot}`);
}
{ // screening
  for (const [name, fk] of [['normal', 'normal'], ['hemianopia', 'hemianopiaR']]) { let abs = 0, nb = 0, seen = 0, ns = 0, m = 0;
    for (let i = 0; i < N; i++) { const f = fields[fk]('R'), r = run('R', f, { screen: true }, {}, 700 + i); m += r.durationMs / 60000;
      for (const p of r.points) { if (f(p.x, p.y) === BLIND) { nb++; if (p.cat === 'absolute') abs++; } else { ns++; if (p.cat === 'seen') seen++; } } }
    console.log(`screening (${name}): ${(m / N).toFixed(1)} min; blind points called absolute ${pct(abs, nb)}; seeing points called seen ${pct(seen, ns)}`); }
}
{ // blind-spot remap under heavy fixation loss, head-motion voids
  let rem = 0; for (let i = 0; i < N; i++) rem += run('R', fields.normal('R'), {}, { flr: 0.5 }, 800 + i).blindSpot.remaps;
  const t = new VF.EyeTest(Object.assign({ eye: 'R', seed: 9 }, extra)); let k = 0; const f = t.frame.bind(t);
  t.frame = (tt) => { t.headSpeed = (++k % 400) < 40 ? 60 : 2; return f(tt); };
  const r = VF.runVirtual(t, VF.makeObserver(fields.normal('R'), { fnr: 0.01, rng: VF.mulberry32(4) }));
  console.log(`blind-spot remaps at 50% fixation loss: ${(rem / N).toFixed(1)} per test (cap 2); head motion 10% of the time: ${r.reliability.headVoided} trials voided, complete=${r.complete}, MAE ${maeOf(r, fields.normal('R')).toFixed(2)}`);
}
{ // change against baseline: three earlier tests, then an unchanged field, a uniform 3 dB loss, and a new upper-right quadrant loss
  const mk = (field, seed) => run('R', field, {}, {}, seed), base0 = fields.normal('R'), N2 = Math.max(4, Math.min(N, 12));
  const cases = { unchanged: base0, 'uniform -3 dB': (x, y) => base0(x, y) - 3, 'new quadrant loss': (x, y) => x > 0 && y > 0 ? -100 : base0(x, y), 'new hemianopia': (x, y) => x > 0 ? -100 : base0(x, y) };
  for (const [name, f] of Object.entries(cases)) {
    let m = 0, sh = 0, w = 0, lm = 0;
    for (let i = 0; i < N2; i++) { const prev = [1, 2, 3].map(k => mk(base0, 700 + 10 * i + k)), r = mk(f, 900 + i), c = VF.changeStats(r, VF.baseline(r, prev)); m += c.mean; sh += c.shift; w += c.worse; lm += c.localMean; }
    if (name === 'new hemianopia') { let sh2 = 0; for (let i = 0; i < N2; i++) { const prev = [1, 2, 3].map(k => mk(base0, 700 + 10 * i + k)).concat([mk(f, 800 + i)]), r = mk(f, 900 + i); sh2 += VF.changeStats(r, VF.baseline(r, prev)).shift; } console.log(`baseline change (hemianopia already in 1 of 4 baseline tests): general shift ${(sh2 / N2).toFixed(2)} dB`); }
    console.log(`baseline change (${name}): mean ${(m / N2).toFixed(2)} dB, general shift ${(sh / N2).toFixed(2)} dB, local mean ${(lm / N2).toFixed(2)} dB, points locally worse ${(w / N2).toFixed(1)}`);
  }
}
{ const c = new VF.Calibration(); let tt = 0; for (let pg = 0; pg < 3; pg++) { c.frame(tt); tt += 1000; c.press(tt); tt += 1000; c.press(tt); tt += 1000; c.squeeze(tt); } console.log('calibration state machine:', JSON.stringify(c.results())); }
process.exit(fail ? 1 : 0);
