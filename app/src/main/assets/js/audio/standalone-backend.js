    /* Standalone backend: used when ./browser-audio/src/aura-ui-backend.js is not shipped next to this file.
 - 'wasm' : real inline Web Worker running a Float32 biquad kernel on the DSP parameter vector
 (JS fallback, no .wasm binary). Audio itself stays on the Web Audio graph, so playback keeps working.
 - 'native': only accepted when an Android/Flutter WebView bridge exists; otherwise refused with a clear reason. */
    window.__createStandaloneBackend = function () {
      const WORKER_SRC = `
        let vec = null, tick = 0;
        const buf = new Float32Array(128);
        function biquad(x, st, b0, b1, b2, a1, a2) {
          for (let i = 0; i < x.length; i++) {
            const v = x[i], y = b0 * v + st[0];
            st[0] = b1 * v - a1 * y + st[1]; st[1] = b2 * v - a2 * y; x[i] = y;
          }
        }
        function shelf(g, f, w, high) {
          const A = Math.pow(10, g / 40), w0 = 2 * Math.PI * Math.min(f, w * 0.45) / w;
          const c = Math.cos(w0), sq = 2 * Math.sqrt(A) * (Math.sin(w0) / Math.SQRT2);
          let b0, b1, b2, a0, a1, a2;
          if (!high) {
            b0 = A * ((A + 1) - (A - 1) * c + sq); b1 = 2 * A * ((A - 1) - (A + 1) * c); b2 = A * ((A + 1) - (A - 1) * c - sq);
            a0 = (A + 1) + (A - 1) * c + sq; a1 = -2 * ((A - 1) + (A + 1) * c); a2 = (A + 1) + (A - 1) * c - sq;
          } else {
            b0 = A * ((A + 1) + (A - 1) * c + sq); b1 = -2 * A * ((A - 1) + (A + 1) * c); b2 = A * ((A + 1) + (A - 1) * c - sq);
            a0 = (A + 1) - (A - 1) * c + sq; a1 = 2 * ((A - 1) - (A + 1) * c); a2 = (A + 1) - (A - 1) * c - sq;
          }
          return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
        }
        const states = [[0, 0], [0, 0], [0, 0]];
        function run() {
          const t0 = performance.now();
          for (let i = 0; i < buf.length; i++) buf[i] = Math.sin(i * 0.31) * 0.25;
          const v = vec || new Float32Array(8);
          const c = [shelf(v[2] || 0, v[3] || 85, 48000, false), shelf(v[4] || 0, 1000, 48000, false), shelf(v[5] || 0, 10000, 48000, true)];
          for (let k = 0; k < 3; k++) biquad(buf, states[k], c[k][0], c[k][1], c[k][2], c[k][3], c[k][4]);
          let peak = 0; for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > peak) peak = a; }
          postMessage({ type: 'tick', n: ++tick, ms: performance.now() - t0, finite: Number.isFinite(peak) });
        }
        onmessage = e => {
          const m = e.data || {};
          if (m.paramVec) vec = m.paramVec;
          if (m.cmd === 'STEM_MIX') { /* mixer is applied on the audio graph; acknowledged here */ postMessage({ type: 'stem-ack' }); }
        };
        setInterval(run, 50);
      `;
      return {
        standalone: true,
        mode: 'demo',
        lastError: '',
        session: null,
        capabilities: { stemSeparation: false, wasmBinary: false, jsWorkerFallback: true },
        stats: { ticks: 0, lastMs: 0, finite: true },
        _worker: null,
        _hasNative() {
          return !!(window.HanacNative && window.HanacNative.available && typeof window.HanacNative.playByName === 'function') ||
                 !!(window.flutter_inappwebview && window.flutter_inappwebview.callHandler) ||
                 !!(window.AndroidHanacxBridge && window.AndroidHanacxBridge.postMessage);
        },
        _startWorker() {
          if (this._worker) return true;
          try {
            const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'application/javascript' }));
            const w = new Worker(url);
            URL.revokeObjectURL(url);
            w.onmessage = e => {
              const m = e.data || {};
              if (m.type !== 'tick') return;
              this.stats.ticks = m.n; this.stats.lastMs = m.ms; this.stats.finite = m.finite;
              try { if (window.HANACX_BRIDGE) window.HANACX_BRIDGE.lastHeartbeatTs = performance.now(); } catch (_) {}
            };
            w.onerror = () => { this.lastError = 'Web Worker หยุดทำงาน'; };
            this._worker = w;
            window.hanacxDspWorker = w;
            return true;
          } catch (err) {
            this.lastError = 'สร้าง Web Worker ไม่ได้: ' + (err && err.message ? err.message : err);
            return false;
          }
        },
        _stopWorker() {
          if (this._worker) { try { this._worker.terminate(); } catch (_) {} }
          this._worker = null;
          if (window.hanacxDspWorker) window.hanacxDspWorker = null;
        },
        setMode(mode) {
          this.lastError = '';
          if (mode === 'demo') { this._stopWorker(); this.mode = 'demo'; return true; }
          if (mode === 'wasm') {
            if (!this._startWorker()) return false;
            this.mode = 'wasm';
            return true;
          }
          if (mode === 'native') {
            if (!this._hasNative()) {
              this.lastError = 'ไม่พบ Android Oboe Bridge — โหมดนี้ใช้ได้เฉพาะเมื่อเปิดไฟล์นี้ในแอป Android/Flutter WebView ที่ฝัง Oboe bridge ในเบราว์เซอร์ทั่วไปให้ใช้ Web Demo หรือ WASM Worker';
              return false;
            }
            this._stopWorker();
            this.mode = 'native';
            return true;
          }
          this.lastError = 'ไม่รู้จักโหมด ' + mode;
          return false;
        },
        applyDspState() { return true; },
        applyStemMixer() { return true; },
        requestNativeCapture() {
          // HanacNative controls file playback through Oboe; it is not an app-audio capture API.
          if (window.HanacNative && window.HanacNative.available && !window.AURA_CAPTURE) {
            this.lastError = 'Native Oboe Playback is available, but Android App Audio Capture (MediaProjection/AudioRecord) is not implemented in this APK.';
            return false;
          }
          try {
            if (window.AURA_CAPTURE && typeof window.AURA_CAPTURE.startCapture === 'function') {
              this.lastError = 'Capture API detected; use the dedicated capture adapter to obtain permission and start a session.';
              return false;
            }
            if (window.flutter_inappwebview && window.flutter_inappwebview.callHandler) { window.flutter_inappwebview.callHandler('hanacxBridge', { cmd: 'REQUEST_CAPTURE' }); return true; }
            if (window.AndroidHanacxBridge && window.AndroidHanacxBridge.postMessage) { window.AndroidHanacxBridge.postMessage(JSON.stringify({ cmd: 'REQUEST_CAPTURE' })); return true; }
          } catch (_) {}
          this.lastError = 'No Android App Audio Capture host is registered.';
          return false;
        },
        stopNativeAudio() {
          try {
            if (window.AURA_CAPTURE && typeof window.AURA_CAPTURE.stopCapture === 'function') window.AURA_CAPTURE.stopCapture();
            else if (window.flutter_inappwebview && window.flutter_inappwebview.callHandler) window.flutter_inappwebview.callHandler('hanacxBridge', { cmd: 'STOP_CAPTURE' });
            else if (window.AndroidHanacxBridge && window.AndroidHanacxBridge.postMessage) window.AndroidHanacxBridge.postMessage(JSON.stringify({ cmd: 'STOP_CAPTURE' }));
          } catch (_) {}
        },
        // WASM capture: keep the browser capture on the Web Audio graph (no separate session to tear down)
        async startWasmCapture(stream, opts) {
          const ctx = opts && opts.audioContext;
          if (!ctx) throw new Error('ไม่มี AudioContext');
          const src = ctx.createMediaStreamSource(stream);
          src.connect(typeof hxAudio !== 'undefined' && hxAudio.sourceBus ? hxAudio.sourceBus : ctx.destination);
          this._captureSrc = src;
        },
        async stopWasmCapture() {}
      };
    };
