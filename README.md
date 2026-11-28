# vf-quest: home 30-2 visual field test for Meta Quest 3 (WebXR)

**Uncalibrated. Not a medical device.** A self-tracking trend tool between clinic visits.
A new defect or a clear drop means calling the clinic that day, not re-testing to confirm.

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
    node test/sim.js 20 fast=true

`test/mock.html` runs the whole session against a fake `navigator.xr` (canted, asymmetric views) and checks
that shaders compile, the state machine completes, and the stimulus lands in the tested eye only at the
projected position. Run it in headless Chrome with `--enable-unsafe-swiftshader --virtual-time-budget=120000 --dump-dom`.

## Method

- Grids as `visualFields` `locmaps` (`p30d2`, `p24d2`, `p10d2`); right-eye convention, left eye mirrored.
  "Blind spot" is a dense 2 deg map around 15 deg temporal that reports the area not seen.
- ZEST as OPI `zest.r` defaults (domain 0..40, likelihood FP=FN=0.03, SD 1 dB, stop at posterior SD < 1.5,
  mean stimulus choice, 2 misses at brightest / 2 hits at dimmest), plus a presentation cap (8; fast: SD < 2.5, cap 5),
  a 0.6 normal + 0.4 flat prior, and neighbour growth from four seed points.
- Screening strategy: one level per point (expected - 6 dB); missed twice, then tried at brightest:
  seen / reduced / not seen.
- After the grid: points that differ from the median of their neighbours by more than 6 dB, or that ended with a
  wide posterior, are measured again and the mean reported (both values kept). Then, on 6 deg grids, two extra
  points at 2 deg spacing are added between neighbours that differ sharply (defect edges, up to 24 points).
- Optional: start each point from the previous test (tighter prior, shorter test, biased toward "no change").
- dB on the Humphrey scale, `10 log10(10000 / dL_asb)`, background 10 cd/m2, using the transfer function and
  peak luminance in settings (default sRGB and 100 cd/m2, so nothing below ~16 dB is measurable).
- Display check: a disc that alternates between two levels on successive frames (mean luminance 1/2, then 1/4 and
  3/4 by bisection from the first match) inside a ring of solid grey computed for gamma 1.8 / 2.0 / sRGB / 2.4 /
  2.6. The grey that matches tells which transfer function the headset applies; it is adopted only if all three
  levels agree. Pixel patterns are not used: the compositor resamples them. Assumes the panel settles within a
  frame; the result line reports the frame rate and the share of late frames.
- Heijl-Krakau fixation catch trials after locating the blind spot, which is located again after two consecutive
  losses; blank false-positive trials; false-negative trials 9 dB brighter than a finished estimate of >= 25 dB.
- The display is head-locked, so head rotation during a flash moves the eyes relative to it (vestibulo-ocular
  reflex). A flash shown while the head turns faster than 20 deg/s is discarded and repeated. Headset slip on the
  face cannot be measured without eye tracking.
- Results page: mean change, general shift and locally-worse point count against the personal baseline (not clinic MD/PSD), half-field means, comparison with an earlier test or with a personal baseline (mean and
  test-retest SD of three or more earlier tests with the same setup), trend of the mean, and a per-point slope map.

## Not yet verified on a headset

Peak luminance and tone mapping, sRGB handling of the XR framebuffer, whether `fixedFoveation = 0` is honoured,
and per-eye frustum limits (the results page reports what the headset declared).

## Licence

Apache-2.0, see `LICENSE`.

## Voice

Spoken prompts are pre-recorded clips in `audio/`, rendered from `VF.SPEECH` in `exam.js` by `tools/make_voice.py`
with Kokoro v1.0 (Apache-2.0 model and voices). Browser speech synthesis is the fallback when a clip is missing.
