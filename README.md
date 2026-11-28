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

Trigger or pinch = "seen". Grip = pause/resume. Headset brightness at maximum every time.

## Tests

    node test/sim.js 20                # synthetic observers (Henson variability), virtual time
    node test/sim.js 20 fast=true

`test/mock.html` runs the whole session against a fake `navigator.xr` (canted, asymmetric views) and checks
that shaders compile, the state machine completes, and the stimulus lands in the tested eye only at the
projected position. Run it in headless Chrome with `--enable-unsafe-swiftshader --virtual-time-budget=120000 --dump-dom`.

## Method

- Grids as `visualFields` `locmaps$p30d2` / `p24d2`; right-eye convention, left eye mirrored.
- ZEST as OPI `zest.r` defaults (domain 0..40, likelihood FP=FN=0.03, SD 1 dB, stop at posterior SD < 1.5,
  mean stimulus choice, 2 misses at brightest / 2 hits at dimmest), plus a presentation cap (8; fast: SD < 2.5, cap 5),
  a 0.6 normal + 0.4 flat prior, and neighbour growth from the four (±9, ±9) seeds.
- dB on the Humphrey scale, `10 log10(10000 / dL_asb)`, background 10 cd/m2, assuming an sRGB framebuffer and the
  peak luminance entered in settings (default 100 cd/m2, so nothing below ~16 dB is measurable).
- Heijl-Krakau fixation catch trials after locating the blind spot; blank false-positive trials;
  false-negative trials 9 dB brighter than a finished estimate of at least 25 dB.

## Not yet verified on a headset

Peak luminance and tone mapping, sRGB handling of the XR framebuffer, whether `fixedFoveation = 0` is honoured,
and per-eye frustum limits (the results page reports what the headset declared).

## Licence

Apache-2.0, see `LICENSE`.
