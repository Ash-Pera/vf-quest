// Home VR perimetry: thin WebXR / WebGL2 layer. Needs exam.js (global VF). Exposes global VFXR.
'use strict';
(function () {
  const VS = `#version 300 es
  uniform mat4 uProj; uniform mat3 uRot; uniform vec3 uDir; uniform float uTan;
  in vec2 aPos; out vec2 vP;
  void main() {
    vec3 c = normalize(uRot * uDir);
    vec3 up = abs(c.y) < 0.99 ? vec3(0., 1., 0.) : vec3(1., 0., 0.);
    vec3 u = normalize(cross(up, c)); vec3 v = cross(c, u);
    vP = aPos * 1.15;   // margin for the soft edge
    gl_Position = uProj * vec4(c + uTan * (vP.x * u + vP.y * v), 1.0);   // 1 m along dir, no translation: optical infinity
  }`;
  const FS = `#version 300 es
  precision highp float;
  in vec2 vP; out vec4 o;
  uniform int uMode;            // 0 stimulus (luminance increment, dithered), 1 dot, 2 ring
  uniform float uBgLin, uBgEnc, uDelta, uSeed; uniform vec3 uColor;
  float enc(float l) { return l <= 0.0031308 ? 12.92 * l : 1.055 * pow(l, 1.0 / 2.4) - 0.055; }
  float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  void main() {
    float r = length(vP), w = fwidth(r);
    float a = uMode == 2 ? 1.0 - smoothstep(0.1 - w, 0.1 + w, abs(r - 0.9)) : 1.0 - smoothstep(1.0 - w, 1.0 + w, r);
    if (a <= 0.0) discard;
    if (uMode == 0) {
      float v = enc(uBgLin + uDelta * a) * 255.0;
      float q = floor(v + hash(gl_FragCoord.xy + uSeed) + 1e-3) / 255.0;   // noise before quantising: sub-step levels
      o = vec4(q, q, q, 1.0);
    } else o = vec4(mix(vec3(uBgEnc), uColor, a), 1.0);
  }`;
  const TVS = `#version 300 es
  uniform mat4 uProj, uView; in vec2 aPos; out vec2 vUv;
  void main() { vUv = aPos * 0.5 + 0.5; gl_Position = uProj * uView * vec4(aPos.x * 0.8, aPos.y * 0.5, -1.6, 1.0); }`;
  const TFS = `#version 300 es
  precision mediump float; uniform sampler2D uTex; in vec2 vUv; out vec4 o;
  void main() { o = vec4(texture(uTex, vUv).rgb, 1.0); }`;

  function program(gl, vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }
  const D2R = Math.PI / 180;
  function dirOf(x, y) { const e = Math.hypot(x, y) * D2R, th = Math.atan2(y, x); return [Math.sin(e) * Math.cos(th), Math.sin(e) * Math.sin(th), -Math.cos(e)]; }
  function rot3(m) { return new Float32Array([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]); }
  function wrapText(ctx, text, maxW) {
    const out = [];
    for (const para of text.split('\n')) {
      let line = '';
      for (const w of para.split(' ')) { const t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > maxW && line) { out.push(line); line = w; } else line = t; }
      out.push(line);
    }
    return out;
  }

  // Field of view from a projection matrix, and which grid points fall outside it.
  function viewInfo(proj, rot, pts) {
    const deg = v => +(Math.atan(v) / D2R).toFixed(1);
    const info = { left: deg((1 - proj[8]) / proj[0]), right: deg((1 + proj[8]) / proj[0]), up: deg((1 + proj[9]) / proj[5]), down: deg((1 - proj[9]) / proj[5]), outside: [] };
    for (const p of pts) {
      const d = dirOf(p.x, p.y);
      const e = [rot[0] * d[0] + rot[3] * d[1] + rot[6] * d[2], rot[1] * d[0] + rot[4] * d[1] + rot[7] * d[2], rot[2] * d[0] + rot[5] * d[1] + rot[8] * d[2]];
      const cx = proj[0] * e[0] + proj[4] * e[1] + proj[8] * e[2], cy = proj[1] * e[0] + proj[5] * e[1] + proj[9] * e[2], cw = proj[3] * e[0] + proj[7] * e[1] + proj[11] * e[2];
      if (cw <= 0 || Math.abs(cx / cw) > 0.97 || Math.abs(cy / cw) > 0.97) info.outside.push([p.x, p.y]);
    }
    return info;
  }

  async function run(settings, onDone, onError) {
    let xr;
    try {
      if (!navigator.xr) throw new Error('WebXR not available in this browser (needs HTTPS or localhost, and a VR headset browser).');
      if (!(await navigator.xr.isSessionSupported('immersive-vr'))) throw new Error('immersive-vr sessions are not supported here.');
      xr = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['hand-tracking'] });
    } catch (e) { onError(e); return; }
    const sess = new VF.Session(settings);
    const info = { fixedFoveation: null, framebufferScale: null, views: {}, error: null };
    let finished = false;
    const finish = () => { if (finished) return; finished = true; onDone(sess.results(), info, sess); };
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2', { xrCompatible: true, antialias: false, alpha: false, depth: false });
      if (!gl) throw new Error('WebGL2 not available');
      if (gl.makeXRCompatible) await gl.makeXRCompatible();
      const scale = XRWebGLLayer.getNativeFramebufferScaleFactor ? XRWebGLLayer.getNativeFramebufferScaleFactor(xr) : 1;
      const layer = new XRWebGLLayer(xr, gl, { framebufferScaleFactor: scale, antialias: false, alpha: false, depth: false });
      try { if ('fixedFoveation' in layer) { layer.fixedFoveation = 0; info.fixedFoveation = layer.fixedFoveation; } } catch (e) { /* unsupported */ }
      info.framebufferScale = scale;
      xr.updateRenderState({ baseLayer: layer, depthNear: 0.1, depthFar: 100 });
      const space = await xr.requestReferenceSpace('viewer');   // head-locked: views are relative to the head

      const stimP = program(gl, VS, FS), textP = program(gl, TVS, TFS);
      const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.DITHER);

      const peak = sess.s.peak;
      const bgEnc = Math.round(VF.srgbEncode(VF.BG_CD / peak) * 255) / 255, bgLin = VF.srgbDecode(bgEnc);
      const tcv = document.createElement('canvas'); tcv.width = 1024; tcv.height = 640;
      const tctx = tcv.getContext('2d'); const tex = gl.createTexture(); let texMsg = null;
      const setText = (msg) => {   // first line is a title; shown between phases only
        const g = Math.round(bgEnc * 255); tctx.fillStyle = `rgb(${g},${g},${g})`; tctx.fillRect(0, 0, 1024, 640);
        tctx.fillStyle = `rgb(${g + 14},${g + 14},${g + 16})`; tctx.beginPath(); if (tctx.roundRect) tctx.roundRect(12, 12, 1000, 616, 36); else tctx.rect(12, 12, 1000, 616); tctx.fill();
        tctx.textBaseline = 'top';
        const nl = msg.indexOf('\n'), title = nl < 0 ? msg : msg.slice(0, nl), body = nl < 0 ? '' : msg.slice(nl + 1).replace(/^\n+/, '');
        tctx.font = '600 46px system-ui, sans-serif'; const tl = wrapText(tctx, title, 900);
        tctx.font = '32px system-ui, sans-serif'; const bl = body ? wrapText(tctx, body, 900) : [];
        let y = Math.max(40, 320 - (tl.length * 58 + 26 + bl.length * 44) / 2);
        tctx.fillStyle = 'rgb(255,160,70)'; tctx.fillRect(62, y + 6, 6, tl.length * 58 - 14);
        tctx.fillStyle = 'rgb(240,240,240)'; tctx.font = '600 46px system-ui, sans-serif';
        for (const l of tl) { tctx.fillText(l, 88, y); y += 58; }
        y += 26; tctx.font = '32px system-ui, sans-serif';
        for (const l of bl) { tctx.fillStyle = /^(Press|Grip)/.test(l) ? 'rgb(255,160,70)' : 'rgb(200,200,204)'; tctx.fillText(l, 62, y); y += l ? 44 : 22; }
        gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tcv);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        texMsg = msg;
      };
      const disc = (view, rot, x, y, radiusDeg, mode, delta, color, seed) => {
        const u = stimP.u; gl.useProgram(stimP.p);
        gl.uniformMatrix4fv(u.uProj, false, view.projectionMatrix); gl.uniformMatrix3fv(u.uRot, false, rot);
        gl.uniform3fv(u.uDir, dirOf(x, y)); gl.uniform1f(u.uTan, Math.tan(radiusDeg * D2R));
        gl.uniform1i(u.uMode, mode); gl.uniform1f(u.uBgLin, bgLin); gl.uniform1f(u.uBgEnc, bgEnc);
        gl.uniform1f(u.uDelta, delta); gl.uniform1f(u.uSeed, seed); gl.uniform3fv(u.uColor, color);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };

      let lastT = 0, lastPerf = performance.now(), frameNo = 0;
      const now = () => lastT + (performance.now() - lastPerf);   // press time on the frame clock
      const buzz = (src) => { try { const h = src && src.gamepad && src.gamepad.hapticActuators; if (h && h[0]) h[0].pulse(0.4, 30); } catch (e) { /* no haptics */ } };
      xr.addEventListener('selectstart', (ev) => { sess.press(now()); buzz(ev.inputSource); });
      xr.addEventListener('squeezestart', () => sess.squeeze(now()));
      xr.addEventListener('visibilitychange', () => sess.setVisible(xr.visibilityState === 'visible', now()));
      xr.addEventListener('end', finish);

      const onFrame = (t, frame) => {
        if (finished) return;
        try {
          lastT = t; lastPerf = performance.now(); frameNo++;
          const pose = frame.getViewerPose(space);
          const out = sess.frame(t);
          VFXR.lastOut = out;
          if (out.done) { xr.end(); return; }
          xr.requestAnimationFrame(onFrame);
          if (!pose) return;
          gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
          gl.clearColor(bgEnc, bgEnc, bgEnc, 1); gl.clear(gl.COLOR_BUFFER_BIT);
          gl.bindVertexArray(vao);
          if (out.message && out.message !== texMsg) setText(out.message);
          for (const view of pose.views) {
            const vp = layer.getViewport(view); gl.viewport(vp.x, vp.y, vp.width, vp.height);
            const eye = view.eye === 'left' ? 'L' : view.eye === 'right' ? 'R' : null;
            const vm = view.transform.inverse.matrix, rot = rot3(vm);
            const key = eye || 'mono';
            if (!info.views[key]) {
              const pts = eye ? VF.grid(sess.s.pattern, eye).concat([VF.blindSpotNominal(eye)]) : [];
              const vi = info.views[key] = viewInfo(view.projectionMatrix, rot, pts);
              vi.viewport = [vp.width, vp.height];
              vi.pxPerDeg = +(vp.width / (vi.left + vi.right)).toFixed(1);
              if (vi.outside.length) sess.notice = (sess.notice ? sess.notice + '\n' : '') + 'WARNING: ' + vi.outside.length + ' test points fall outside the ' + key + ' eye display area.';
            }
            if (out.message) {
              gl.useProgram(textP.p); gl.uniformMatrix4fv(textP.u.uProj, false, view.projectionMatrix); gl.uniformMatrix4fv(textP.u.uView, false, vm);
              gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(textP.u.uTex, 0);
              gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
              continue;
            }
            const tested = eye === null || eye === out.eye;
            if (out.fixation && (tested || sess.s.fixBinocular)) {
              if (sess.s.fixLarge) disc(view, rot, 0, 0, 1.5 / 0.9, 2, 0, [1.0, 0.5, 0.05], 0);
              else disc(view, rot, 0, 0, 0.15, 1, 0, [1.0, 0.5, 0.05], 0);
            }
            if (out.stim && tested)
              disc(view, rot, out.stim.x, out.stim.y, out.stim.sizeDeg / 2, 0, VF.dbToDeltaCd(out.stim.db) / peak, [1, 1, 1], (frameNo % 251) * 7.31);
          }
        } catch (e) { info.error = String(e && e.stack || e); try { xr.end(); } catch (_) { finish(); } }
      };
      xr.requestAnimationFrame(onFrame);
    } catch (e) { info.error = String(e && e.stack || e); try { await xr.end(); } catch (_) { /* already ended */ } finish(); onError(e); }
  }

  window.VFXR = { run, viewInfo, dirOf, lastOut: null };
})();
