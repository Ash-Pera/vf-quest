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
process.exit(fail ? 1 : 0);
