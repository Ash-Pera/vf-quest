# vf-quest: home 30-2 visual field test for Meta Quest 3 (WebXR)

**Uncalibrated. Not a medical device.** A self-tracking trend tool between clinic visits.
A new defect or a clear drop means calling the clinic that day, not re-testing to confirm.
The dB scale rests on an assumed display (100 cd/m2 peak, sRGB): its 16 dB floor and its top (36-40 dB, one to
three display steps above the background) are not measured. See "Scale limits" under Method.

No build step, no dependencies. Three files:

- `exam.js`: exam engine, pure JS (ZEST, scheduling, catch trials, results). Runs in Node.
- `xr.js`: WebXR/WebGL2 layer (background, fixation, one stimulus, prompt panel).
- `index.html`: settings, results maps, reliability, export, history, comparison.

## Run on the headset

WebXR needs a secure context. Either host the folder over HTTPS (e.g. GitHub Pages) and open it in the
Quest browser, or with developer mode on:

    python3 -m http.server 8080        # in this folder
    adb reverse tcp:8080 tcp:8080      # then open http://localhost:8080 in the Quest browser

Trigger or pinch = "seen". Grip = pause/resume. Hold trigger, pinch or grip for 2 seconds = exit (a partial test is kept, marked incomplete). Headset brightness at maximum every time.

## Tests

    node test/sim.js 20                # synthetic observers (Henson variability), virtual time
    node test/sim.js 20 fast=true      # any DEFAULTS key can be overridden as key=value

Besides absolute defects, the simulator runs shallow relative clusters (6 points at -3, -6 and -10 dB, 2 points at
-6 and -10 dB) with and without the neighbour prior, and reports depth recovered, bias, RMSE and detection against a
three-test baseline; also the blind-spot share of the retest and edge budget, the false-positive bound, unprompted
presses and the top-row and blind-spot notes.

`test/mock.html` runs the whole session against a fake `navigator.xr` (canted, asymmetric views) and checks
that shaders compile, the state machine completes, and the stimulus lands in the tested eye only at the
projected position. Run it in headless Chrome with `--enable-unsafe-swiftshader --virtual-time-budget=120000 --dump-dom`.

## Method

- People: each test is stored with the person chosen in settings (remembered as the default; a test cannot start
  without one). Comparisons, baselines, "start from my last test", trends and slope maps use only that person's tests.
  Tests saved before this field existed are "unassigned": they are compared with nothing, not even each other, until
  assigned one by one in the History table (person column). Export and import carry the field.
- Eye order: "Both, alternate" (default) starts with the other eye from the one that started this person's last
  session, so the first-test learning effect does not always fall on the same eye; R → L and L → R are fixed. Each
  record stores the session id, the eye order, its position in it and whether the order alternated. For tests without
  that field, the last session's first eye is the earliest test within 90 minutes of the latest one.
- Grids as `visualFields` `locmaps` (`p30d2`, `p24d2`, `p10d2`); right-eye convention, left eye mirrored.
  "Blind spot" is a dense 2 deg map around 15 deg temporal that reports the area not seen.
- ZEST over domain 0..40 with likelihood FP = FN = 0.03, mean stimulus choice, 2 misses at brightest / 2 hits at
  dimmest, a presentation cap (8; fast 5), a 0.6 normal + 0.4 flat prior, and neighbour growth from four seed points.
  The likelihood SD follows the Henson variability model the simulator uses, `exp(-0.081 t + 3.27)` clamped to
  1..6 dB (about 2.3 dB at 30 dB; setting `zSigma`, or a fixed number of dB). OPI's 1 dB made the posterior SD about
  half the real error (1.3 against an RMSE of 1.9 dB in the simulator). With the matched likelihood the posterior SD is
  honest, so the stop rule is posterior SD < 2.3 (fast: < 3.0) rather than 1.5 / 2.5.
- Neighbour priors pulled shallow defects toward the surrounding field (a 2-point -6 dB cluster came out about 1.3 dB
  too shallow). The reported estimate therefore comes from the same responses under a weaker prior (0.4 normal +
  0.6 flat, `estPriorW`); the stronger prior still places stimuli and decides stopping.
- Screening strategy: one level per point (expected - 6 dB); missed twice, then tried at brightest:
  seen / reduced / not seen.
- After the grid: points that differ from the median of their neighbours by more than 6 dB, or that ended with a
  posterior SD more than 1 dB above the stop value, are measured again and the mean reported (both values kept). Then,
  on 6 deg grids, two extra points at 2 deg spacing are added between neighbours that differ sharply (defect edges, up
  to 24 points). Neither budget is spent on the physiological blind spot: grid points within about 4.5 deg of the
  nominal or located blind spot are not retested, not used as neighbours for the retest rule, and not refined.
- Optional: start each point from the previous test (tighter prior, shorter test, biased toward "no change").
- dB on the Humphrey scale, `10 log10(10000 / dL_asb)`, background 10 cd/m2, using the transfer function and
  peak luminance in settings.
- Scale limits, shown on every result: the floor rests on the assumed peak luminance and transfer function (default
  100 cd/m2 and sRGB, neither measured), which put the brightest increment at 15.5 dB, so nothing below 16 dB is
  measurable and "<16" covers an absolute scotoma and a 15 dB loss alike. At the top, 40 dB is about 1.4 and 36 dB
  about 3.4 8-bit display steps above the background, so 36-40 dB depend on dithering and panel linearity. Change the
  settings and every value shifts. No calibration is applied beyond the display check below.
- Display check: a disc that alternates between two levels on successive frames (mean luminance 1/2, then 1/4 and
  3/4 by bisection from the first match) inside a ring of solid grey computed for gamma 1.8 / 2.0 / sRGB / 2.4 /
  2.6. The grey that matches tells which transfer function the headset applies; it is adopted only if all three
  levels agree. Pixel patterns are not used: the compositor resamples them. Assumes the panel settles within a
  frame; the result line reports the frame rate and the share of late frames. The latest check is stored with each test.
- Catch trials. Blind spot: candidates on a 3x3 lattice at 2 deg around the nominal position, at the brightest level;
  two misses locate it, two "seen" reject a candidate. Heijl-Krakau fixation trials (5%) at the located blind spot,
  which is located again after two consecutive losses. False-negative trials (4%) 9 dB brighter than a finished
  estimate of >= 25 dB. Blank false-positive trials are 8% of presentations from the start (they were 4% and waited
  for the blind spot): about 45 per standard test and 34 per fast test. In the simulator, at a true rate of 3%, the
  bound falls under 15% in 70-95% of standard tests and about 60% of fast ones (10-20% and 0-5% before), for about 0.6 min. The results show the upper end of the two-sided 95% Clopper-Pearson interval next to the rate
  (0 of 18 still allows 19%).
- Unprompted presses: presses with no stimulus (between trials, or after the response window closed) are counted as
  their own index, with a rate per minute. Presses within 180 ms of a flash are anticipations and void the trial.
  Both are in the trial log; "untimely" is their sum, as before.
- The display is head-locked, so head rotation during a flash moves the eyes relative to it (vestibulo-ocular
  reflex). A flash shown while the head turns faster than 20 deg/s is discarded and repeated. Headset slip on the
  face cannot be measured without eye tracking. Mean and SD of head roll and pitch (from the `local` space) and the
  IPD (distance between the two view origins) are logged per test.
- Notes on the result: the 30-2 top row (27 deg) at least 5 dB below the 21 deg row, every point below it, and 3 dB
  more than the same drop at the bottom row (possible lid, brow or lens edge); a blind spot located 2 deg or more
  above or below the nominal -1.5 deg (the lattice step; possible headset tilt on the face or fixation offset), or a
  blind-spot map centre more than 2 deg off. Older records get these notes when viewed.
- Saved history keeps each test's compact per-trial log (`trialLog`: time in 0.1 s, type z = threshold, fp / fl / fn /
  bs = catch, pr = practice, u = unprompted press, e = anticipation; position, dB, seen 1/0/-1 = discarded, RT ms), the
  practice result with its own log, the display check and the session. Storage: about 21 kB per eye test with the log,
  8 kB without. Past 1.5 M characters (the browser allows about 5 M), the logs of the oldest tests are dropped first,
  keeping their summaries and points; the record says so. Export all regularly to keep every log.
- Results page: mean sensitivity and points at floor leave out the two grid points at the physiological blind spot
  (±15, ±3), as the change figures always did; older records are recomputed the same way. Mean change, general shift
  and locally-worse point count against the personal baseline (not clinic MD/PSD), half-field means, comparison with
  an earlier test or with a personal baseline (mean and test-retest SD of three or more earlier tests of the same
  person with the same setup), trend of the mean, and a per-point slope map.

## Not yet verified on a headset

Peak luminance and tone mapping, sRGB handling of the XR framebuffer, whether `fixedFoveation = 0` is honoured,
and per-eye frustum limits (the results page reports what the headset declared).

## Licence

Apache-2.0, see `LICENSE`.

## Voice

Spoken prompts are pre-recorded clips in `audio/`, rendered from `VF.SPEECH` in `exam.js` by `tools/make_voice.py`
with Kokoro v1.0 (Apache-2.0 model and voices). Browser speech synthesis is the fallback when a clip is missing.
