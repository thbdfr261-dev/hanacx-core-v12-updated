    (() => {
        'use strict';

        const LS_KEY = 'hx.v3';
        const IDB_NAME = 'hanacx_media_db';
        const IDB_VERSION = 1;
        const $ = (s, r = document) => r.querySelector(s);
        const $$ = (s, r = document) => [...r.querySelectorAll(s)];
        const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

        /* ----------------------------------------------------------------------
 A. INDEXEDDB STORAGE FOR HIGH-RES IMAGES & CUSTOM PRESETS
 ---------------------------------------------------------------------- */
        let idbPromise = null;
        function openMediaDb() {
            if (idbPromise) return idbPromise;
            idbPromise = new Promise((resolve, reject) => {
                if (!('indexedDB' in window)) return reject(new Error('IndexedDB unavailable'));
                const req = indexedDB.open(IDB_NAME, IDB_VERSION);
                req.onupgradeneeded = e => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains('images')) db.createObjectStore('images');
                    if (!db.objectStoreNames.contains('presets')) db.createObjectStore('presets');
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            return idbPromise;
        }

        async function idbGet(storeName, key) {
            try {
                const db = await openMediaDb();
                return await new Promise((resolve, reject) => {
                    const tx = db.transaction(storeName, 'readonly');
                    const request = tx.objectStore(storeName).get(key);
                    request.onsuccess = () => resolve(request.result);
                    request.onerror = () => reject(request.error);
                });
            } catch (_) { return undefined; }
        }

        async function idbPut(storeName, key, val) {
            try {
                const db = await openMediaDb();
                return new Promise((resolve, reject) => {
                    const tx = db.transaction(storeName, 'readwrite');
                    tx.objectStore(storeName).put(val, key);
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => reject(tx.error);
                });
            } catch (_) { return false; }
        }

        async function idbDelete(storeName, key) {
            try {
                const db = await openMediaDb();
                return new Promise((resolve) => {
                    const tx = db.transaction(storeName, 'readwrite');
                    tx.objectStore(storeName).delete(key);
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => resolve(false);
                });
            } catch (_) { return false; }
        }

        // Public bridge for the outer UI script; database internals remain module-scoped.
        window.AURA_MEDIA_DB = Object.freeze({
            get: (storeName, key) => idbGet(storeName, key),
            put: (storeName, key, value) => idbPut(storeName, key, value),
            delete: (storeName, key) => idbDelete(storeName, key)
        });

        async function idbClearStore(storeName) {
            try {
                const db = await openMediaDb();
                return new Promise((resolve) => {
                    const tx = db.transaction(storeName, 'readwrite');
                    tx.objectStore(storeName).clear();
                    tx.oncomplete = () => resolve(true);
                    tx.onerror = () => resolve(false);
                });
            } catch (_) { return false; }
        }

        async function restoreMediaFromIndexedDb() {
            try {
                const db = await openMediaDb();
                // Restore images (wallpaper, headerAvatar, cover_<id>)
                await new Promise(resolve => {
                    const tx = db.transaction('images', 'readonly');
                    const store = tx.objectStore('images');
                    const req = store.openCursor();
                    req.onsuccess = e => {
                        const cursor = e.target.result;
                        if (!cursor) return resolve();
                        const k = String(cursor.key);
                        const blob = cursor.value;
                        if (blob instanceof Blob) {
                            const url = URL.createObjectURL(blob);
                            if (k === 'wallpaper') {
                                state.wallpaperUrl = url;
                                applyWallpaperStyles();
                            } else if (k === 'headerAvatar') {
                                state.headerAvatarUrl = url;
                                const img = $('#header-avatar-img');
                                const fb = $('#header-avatar-fallback');
                                if (img && fb) {
                                    img.src = url;
                                    img.classList.remove('hidden');
                                    fb.classList.add('hidden');
                                }
                            } else if (k.startsWith('cover_')) {
                                const tid = k.replace('cover_', '');
                                state.customCovers[tid] = url;
                            } else if (k.startsWith('coverMeta_')) {
                                const stableKey = decodeURIComponent(k.slice('coverMeta_'.length));
                                state.persistedArtworkByTrackKey[stableKey] = url;
                            }
                        } else if (k.startsWith('coverUrl_') && typeof blob === 'string' && /^https:\/\//i.test(blob)) {
                            const tid = k.replace('coverUrl_', '');
                            if (!state.customCovers[tid]) state.customCovers[tid] = blob;
                        }
                        else if (k.startsWith('coverMetaUrl_') && typeof blob === 'string' && /^https:\/\//i.test(blob)) {
                            const stableKey = decodeURIComponent(k.slice('coverMetaUrl_'.length));
                            if (!state.persistedArtworkByTrackKey[stableKey]) state.persistedArtworkByTrackKey[stableKey] = blob;
                        }
                        cursor.continue();
                    };
                    req.onerror = () => resolve();
                });

                // Restore custom presets from IndexedDB
                await new Promise(resolve => {
                    const tx = db.transaction('presets', 'readonly');
                    const store = tx.objectStore('presets');
                    const req = store.openCursor();
                    req.onsuccess = e => {
                        const cursor = e.target.result;
                        if (!cursor) return resolve();
                        const name = String(cursor.key);
                        const presetObj = cursor.value;
                        if (presetObj && typeof presetObj === 'object') {
                            userPresets[name] = presetObj;
                            SOUND_LAB_PRESETS[name] = presetObj;
                        }
                        cursor.continue();
                    };
                    req.onerror = () => resolve();
                });

                syncMiniPlayerCover();
                syncNowPlayingCover();
                renderApp();
            } catch (_) {}
        }

        /* ----------------------------------------------------------------------
 B. TRUE 12-BAND PARAMETRIC EQ (PEQ) & AUTO-PREAMP CLIPPING GUARD
 ---------------------------------------------------------------------- */
        function createDefaultPeqBands(gains10 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) {
            return EQ10_FREQS.map((fc, i) => ({
                id: i + 1,
                enabled: true,
                type: 'peaking', // 'peaking' | 'lowshelf' | 'highshelf' | 'lowpass' | 'highpass'
                fc,
                gain: gains10[i] !== undefined ? gains10[i] : 0,
                q: 1.41
            }));
        }

        /* 1/3-octave (ISO 31-band) graphic mode built on the same True-PEQ biquad chain.
 Detected from the bands themselves (31 peaking bands on the ISO centres), so it survives
 presets / JSON / localStorage with no extra flag. */
        const THIRD_OCT_FREQS = [20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];
        const THIRD_OCT_Q = 4.32; // constant-Q for a 1/3-octave bandwidth
        function isThirdOct() {
            const b = state.dsp.peqBands;
            return Array.isArray(b) && b.length === 31 && b.every((x, i) => x && x.type === 'peaking' && Math.abs(x.fc - THIRD_OCT_FREQS[i]) < 0.6);
        }
        function peqOnlyResponseDb(bands, f) {
            let t = 0;
            for (const b of bands) if (b.enabled) t += biquadMagDb(b.type, b.fc, b.gain, b.q, f);
            return t;
        }
        // Adjacent 1/3-oct bands overlap, so the gain on each slider != the resulting curve.
        // Iteratively solve the 31 gains so the COMBINED response hits the target at every centre.
        function fitThirdOctGains(target, iters = 24) {
            const F = THIRD_OCT_FREQS, n = F.length, g = target.slice();
            for (let it = 0; it < iters; it++) {
                for (let i = 0; i < n; i++) {
                    let r = 0;
                    for (let j = 0; j < n; j++) r += biquadMagDb('peaking', F[j], g[j], THIRD_OCT_Q, F[i]);
                    g[i] = clamp(g[i] + (target[i] - r) * 0.7, -12, 12);
                }
            }
            return g;
        }
        function makeThirdOctBands(gains) {
            return THIRD_OCT_FREQS.map((fc, i) => ({ id: i + 1, enabled: true, type: 'peaking', fc, gain: gains ? Math.round(gains[i] * 10) / 10 : 0, q: THIRD_OCT_Q }));
        }
        // measured response (post-DSP minus pre-DSP, power-averaged per 1/3 octave, level-aligned to the EQ curve)
        function hxMeas3At(fq) {
            const m = window.__hxMeas3; if (!m) return NaN;
            const F = THIRD_OCT_FREQS;
            if (fq <= F[0]) return m.aligned[0]; if (fq >= F[30]) return m.aligned[30];
            let j = 0; while (F[j + 1] < fq) j++;
            const a = m.aligned[j], c = m.aligned[j + 1];
            if (!Number.isFinite(a) || !Number.isFinite(c)) return NaN;
            return a + (c - a) * (Math.log(fq / F[j]) / Math.log(F[j + 1] / F[j]));
        }
        /* A/B loudness-match meter. The old code read hxAudio.preFft, which nothing ever filled (always 0), and
 treated 8-bit FFT bytes as power, so the "SAFE CUT" compensation was stuck at 0 dB. This measures K-weighted
 (BS.1770-style filters, approximate) mean-square of the raw input and of the processed output, per channel,
 averaged over ~1.5 s. It only decides how much to CUT the raw signal during a hold-to-listen A/B. */
        function hxLoudTaps() {
            const ctx = hxAudio.ctx;
            if (!ctx || !hxAudio.inputGain || !hxAudio.monitorGain) return null;
            if (hxAudio._lt && hxAudio._lt.ctx === ctx) return hxAudio._lt;
            try {
                const mk = src => {
                    const hs = ctx.createBiquadFilter(); hs.type = 'highshelf'; hs.frequency.value = 1681; hs.gain.value = 4;
                    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 38; hp.Q.value = -3.01; // Web Audio HP Q is in dB: -3.01 dB = Butterworth
                    const sp = ctx.createChannelSplitter(2), anL = ctx.createAnalyser(), anR = ctx.createAnalyser();
                    anL.fftSize = anR.fftSize = 4096; anL.smoothingTimeConstant = anR.smoothingTimeConstant = 0;
                    src.connect(hs); hs.connect(hp); hp.connect(sp); sp.connect(anL, 0); sp.connect(anR, 1);
                    return { anL, anR, bL: new Float32Array(4096), bR: new Float32Array(4096) };
                };
                hxAudio._lt = { ctx, pre: mk(hxAudio.inputGain), post: mk(hxAudio.monitorGain), t: 0, sPre: null, sPost: null };
            } catch (e) { hxAudio._lt = null; console.warn('A/B loudness taps unavailable', e); }
            return hxAudio._lt;
        }
        let peqClassicBackup = null;
        window.setEqResolution = mode => {
            const d = state.dsp;
            if (mode === 'third') {
                if (isThirdOct()) return showToast('อยู่ในโหมด 1/3 octave (31 ย่าน) แล้ว');
                peqClassicBackup = d.peqBands.map(b => ({ ...b }));
                const old = d.peqBands.map(b => ({ ...b }));
                const tgt = THIRD_OCT_FREQS.map(f => clamp(peqOnlyResponseDb(old, f), -12, 12));
                const gains = fitThirdOctGains(tgt).map(g => Math.round(g * 10) / 10);
                d.peqBands = makeThirdOctBands(gains);
                let err = 0;
                for (let i = 0; i <= 120; i++) {
                    const f = Math.pow(10, Math.log10(25) + (i / 120) * (Math.log10(16000) - Math.log10(25)));
                    err = Math.max(err, Math.abs(peqOnlyResponseDb(d.peqBands, f) - clamp(peqOnlyResponseDb(old, f), -12, 12)));
                }
                showToast(`แปลงเป็น 1/3 octave 31 ย่านแล้ว · เส้นโค้งเดิมคลาดสูงสุด ~${err.toFixed(1)} dB (ลองฟังเทียบ)`);
            } else {
                d.peqBands = peqClassicBackup ? peqClassicBackup.map(b => ({ ...b })) : createDefaultPeqBands();
                peqClassicBackup = null;
                showToast('กลับเป็นโหมด True PEQ แบบจุดอิสระแล้ว');
            }
            state.selectedPeqIndex = 0;
            state.activePreset = 'Custom PEQ';
            syncLegacyEq10FromPeq();
            HANACX_BRIDGE.dispatch('DSP_SYNC', { peqResolution: mode });
            renderApp();
        };
        window.t3Set = (i, v) => {
            updatePeqBandField(i, 'gain', v);
            const b = state.dsp.peqBands[i], e = document.getElementById('t3-v-' + i);
            if (e && b) e.textContent = (b.gain >= 0 ? '+' : '') + b.gain.toFixed(1);
        };
        window.thirdOctStrip = () => {
            const fl = f => f >= 1000 ? (f / 1000) + 'k' : String(f);
            return `<div class="overflow-x-auto" style="-webkit-overflow-scrolling:touch"><div class="flex gap-0.5" style="min-width:max-content">` +
                state.dsp.peqBands.map((b, i) => `<div class="flex flex-col items-center gap-1 px-0.5 ${i === state.selectedPeqIndex ? 'aura-card-active' : ''}" style="width:34px">
                    <span id="t3-v-${i}" class="tnum" style="font-size:9px">${b.gain >= 0 ? '+' : ''}${b.gain.toFixed(1)}</span>
                    <input type="range" min="-12" max="12" step="0.5" value="${b.gain}" oninput="t3Set(${i}, this.value)" aria-label="${fl(b.fc)} Hz" style="writing-mode:vertical-lr;direction:rtl;height:120px;width:22px;accent-color:var(--accent,#f59e0b)">
                    <span class="tnum" style="font-size:9px;color:var(--text-muted)">${fl(b.fc)}</span></div>`).join('') + `</div></div>`;
        };

        state.dsp.peqBands = state.dsp.peqBands || createDefaultPeqBands(state.dsp.eq10);
        state.dsp.autoPreampGuard = state.dsp.autoPreampGuard !== undefined ? state.dsp.autoPreampGuard : true;
        state.dsp.autoPreampDb = 0;
        state.selectedPeqIndex = 0;
        state.scrollLocked = false; // legacy full-graph mode (retired: graph lock replaces it)
        state.graphLocked = (() => { try { return localStorage.getItem('aura.peqGraphLock') === '1'; } catch (_) { return false; } })();
        state.oledIdleGuard = true;
        state.oledIdleSec = 15;   // วินาทีก่อนหรี่จอ (ปรับได้ใน Settings > Visuals)
        state.abLoudnessMatch = true;
        state.abHoldActive = false;
        state.streamUrl = '';
        state.streamStationName = '';

        function syncLegacyEq10FromPeq() {
            const arr = Array(10).fill(0);
            if (!isThirdOct()) state.dsp.peqBands.slice(0, 10).forEach((b, i) => {
                arr[i] = b.enabled ? b.gain : 0;
            });
            state.dsp.eq10 = arr;
        }

        // Exact Digital Biquad Magnitude Response (20 Hz - 20 kHz)
        function biquadMagDb(type, fc, gainDb, q, freqHz, fs = 48000) {
            const f = clamp(freqHz, 10, fs * 0.49);
            const f0 = clamp(fc, 15, fs * 0.48);
            const Q = (type === 'lowshelf' || type === 'highshelf') ? Math.SQRT1_2 : clamp(q || 1.41, 0.1, 20); // Web Audio shelves ignore Q (S=1)
            const w0 = 2 * Math.PI * f0 / fs;
            const cosw0 = Math.cos(w0);
            const sinw0 = Math.sin(w0);
            const A = Math.pow(10, (gainDb || 0) / 40);
            const alpha = sinw0 / (2 * Q);

            let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;

            if (type === 'peaking') {
                if (Math.abs(gainDb) < 0.01) return 0;
                b0 = 1 + alpha * A;
                b1 = -2 * cosw0;
                b2 = 1 - alpha * A;
                a0 = 1 + alpha / A;
                a1 = -2 * cosw0;
                a2 = 1 - alpha / A;
            } else if (type === 'lowshelf') {
                if (Math.abs(gainDb) < 0.01) return 0;
                const beta = Math.sqrt(A) / Q;
                b0 = A * ((A + 1) - (A - 1) * cosw0 + beta * sinw0);
                b1 = 2 * A * ((A - 1) - (A + 1) * cosw0);
                b2 = A * ((A + 1) - (A - 1) * cosw0 - beta * sinw0);
                a0 = (A + 1) + (A - 1) * cosw0 + beta * sinw0;
                a1 = -2 * ((A - 1) + (A + 1) * cosw0);
                a2 = (A + 1) + (A - 1) * cosw0 - beta * sinw0;
            } else if (type === 'highshelf') {
                if (Math.abs(gainDb) < 0.01) return 0;
                const beta = Math.sqrt(A) / Q;
                b0 = A * ((A + 1) + (A - 1) * cosw0 + beta * sinw0);
                b1 = -2 * A * ((A - 1) + (A + 1) * cosw0);
                b2 = A * ((A + 1) + (A - 1) * cosw0 - beta * sinw0);
                a0 = (A + 1) - (A - 1) * cosw0 + beta * sinw0;
                a1 = 2 * ((A - 1) - (A + 1) * cosw0);
                a2 = (A + 1) - (A - 1) * cosw0 - beta * sinw0;
            } else if (type === 'lowpass') {
                b0 = (1 - cosw0) / 2;
                b1 = 1 - cosw0;
                b2 = (1 - cosw0) / 2;
                a0 = 1 + alpha;
                a1 = -2 * cosw0;
                a2 = 1 - alpha;
            } else if (type === 'highpass') {
                b0 = (1 + cosw0) / 2;
                b1 = -(1 + cosw0);
                b2 = (1 + cosw0) / 2;
                a0 = 1 + alpha;
                a1 = -2 * cosw0;
                a2 = 1 - alpha;
            }

            const w = 2 * Math.PI * f / fs;
            const cw1 = Math.cos(w), sw1 = Math.sin(w);
            const cw2 = Math.cos(2 * w), sw2 = Math.sin(2 * w);

            const numRe = (b0 + b1 * cw1 + b2 * cw2) / a0;
            const numIm = (-b1 * sw1 - b2 * sw2) / a0;
            const denRe = 1 + (a1 * cw1 + a2 * cw2) / a0;
            const denIm = (-a1 * sw1 - a2 * sw2) / a0;

            const magSq = (numRe * numRe + numIm * numIm) / Math.max(1e-12, denRe * denRe + denIm * denIm);
            return 10 * Math.log10(Math.max(1e-12, magSq));
        }

        function evaluateCompositeEqDb(freqHz) {
            const d = state.dsp;
            let totalDb = 0;

            // Core Tone & Vocal stages
            totalDb += biquadMagDb('peaking', 280, -Math.abs(d.mudCut), 1.65, freqHz);
            const totalBassDb = d.bass + (d.bassEnhance / 100) * 3.5;
            totalDb += biquadMagDb('lowshelf', d.bassFreq, totalBassDb, 0.707, freqHz);
            totalDb += biquadMagDb('peaking', 1000, d.mid, 1.1, freqHz);
            totalDb += biquadMagDb('highshelf', 10000, d.treble, 0.707, freqHz);
            totalDb += biquadMagDb('peaking', 2800, d.clarity, 1.25, freqHz);
            if (d.deEsserOn && hxAudio.liveDeEsserGrDb > 0.05) {
                totalDb += biquadMagDb('peaking', 6500, -hxAudio.liveDeEsserGrDb, 2.4, freqHz);
            }

            // All enabled True PEQ bands (up to 12)
            for (const b of d.peqBands) {
                if (!b.enabled) continue;
                totalDb += biquadMagDb(b.type, b.fc, b.gain, b.q, freqHz);
            }
            return totalDb;
        }

        function computeAutoPreampDb() {
            if (!state.dsp.autoPreampGuard) return 0;
            let maxBoost = 0;
            const minLog = Math.log10(20), maxLog = Math.log10(20000);
            for (let i = 0; i <= 96; i++) {
                const f = Math.pow(10, minLog + (i / 96) * (maxLog - minLog));
                const g = evaluateCompositeEqDb(f);
                if (g > maxBoost) maxBoost = g;
            }
            return maxBoost > 0.05 ? -Math.min(18.0, Math.round(maxBoost * 10) / 10) : 0;
        }

        /* ----------------------------------------------------------------------
 C. UPGRADE `hxAudio` WITH PREAMP STAGE & 12-POINT TRUE BIQUAD PEQ
 ---------------------------------------------------------------------- */
        const origAudioInit = hxAudio.init.bind(hxAudio);
        hxAudio.init = function () {
            if (this.ready) return;
            origAudioInit();

            // 1. Insert dedicated Auto-Preamp GainNode right after dspChainGain (before filters & limiter!)
            this.preampGain = this.ctx.createGain();
            this.preampGain.gain.value = 1.0;
            // Rebuild only the existing integration return edge. The WASM return
            // remains silent until an active WASM session owns the stream.
            this.integrationBus.disconnect();
            this.wasmReturnGain = this.ctx.createGain();
            this.wasmReturnGain.gain.value = 0.0;
            this.integrationBus.connect(this.wasmReturnGain);
            this.wasmReturnGain.connect(this.sharedLimiter);
            this.dspChainGain.disconnect();
            this.dspChainGain.connect(this.preampGain);
            this.preampGain.connect(this.mudCutFilter);

            // 2. Replace fixed 10-band filters with 12-band True Parametric Biquad FilterNodes
            this.trebleFilter.disconnect();
            this.eq10Filters.forEach(f => { try { f.disconnect(); } catch (_) {} });

            this.peqFilters = Array.from({ length: 32 }, () => {
                const f = this.ctx.createBiquadFilter();
                f.type = 'peaking';
                f.frequency.value = 1000;
                f.Q.value = 1.41;
                f.gain.value = 0;
                return f;
            });

            let cursor = this.trebleFilter;
            this.peqFilters.forEach(f => {
                cursor.connect(f);
                cursor = f;
            });
            cursor.connect(this.vocalClarityFilter);

            this.syncDsp();
        };

        const origAudioSyncDsp = hxAudio.syncDsp.bind(hxAudio);
        hxAudio.syncDsp = function () {
            // Compute Auto-Preamp before running sync
            state.dsp.autoPreampDb = computeAutoPreampDb();
            origAudioSyncDsp();

            if (window.AURA_BACKEND && ['native', 'wasm'].includes(HANACX_BRIDGE.mode)) {
                window.AURA_BACKEND.applyDspState(state.dsp);
            }
            if (!this.ready) return;
            const now = this.ctx.currentTime;
            const d = state.dsp;
            const isBypassed = d.bypass || d.autoBypassTriggered;

            // Capture-only level trim lives on the DSP-only path between dspChainGain and
            // sharedLimiter. The true bypass path (bypassGain -> monitorGain) skips this node.
            // The same trim also feeds the bypass path (below) so A/B loudness stays identical.
            const captureTrimDb = state.sourceType === 'browserCapture'
                ? clamp(d.browserCaptureGainDb, -24, 6) : 0;
            const captureTrimLin = Math.pow(10, captureTrimDb / 20);
            if (this.integrationBus) {
                this.integrationBus.gain.setTargetAtTime(Math.pow(10, captureTrimDb / 20), now, 0.02);
            }
            if (this.wasmReturnGain) {
                const mode = HANACX_BRIDGE.mode;
                const wasmActive = mode === 'wasm' &&
                    (window.AURA_BACKEND?.standalone === true ||
                     !!window.AURA_BACKEND?.session?.getSessionStatus?.().running);
                // Demo keeps the original Web Audio route. Native owns a separate
                // Oboe output route. WASM selects only its processed return or dry relay.
                const returnGain = mode === 'demo' ? 1 :
                    (wasmActive && !isBypassed ? Math.pow(10, captureTrimDb / 20) : 0);
                this.wasmReturnGain.gain.setTargetAtTime(returnGain, now, 0.015);
            }

            // Apply Auto-Preamp Clipping Guard before Shared Limiter
            if (this.preampGain) {
                const preLinear = isBypassed ? 1.0 : Math.pow(10, d.autoPreampDb / 20);
                this.preampGain.gain.setTargetAtTime(preLinear, now, 0.015);
            }

            // Apply Loudness-Matched Gain Trim during A/B Raw Hold
            if (isBypassed && state.abHoldActive && state.abLoudnessMatch) {
                const trimDb = clamp(Math.min(0, HANACX_BRIDGE.abCompensationDb), -12, 0);
                this.bypassGain.gain.setTargetAtTime(Math.pow(10, trimDb / 20) * captureTrimLin, now, 0.015);
            } else {
                this.bypassGain.gain.setTargetAtTime(isBypassed ? captureTrimLin : 0, now, 0.015);
            }

            // Sync all 32 True PEQ BiquadFilterNodes pool raised from 12 for 1/3-octave mode)
            if (this.peqFilters) {
                for (let i = 0; i < this.peqFilters.length; i++) {
                    const node = this.peqFilters[i];
                    const band = d.peqBands[i];
                    if (band && band.enabled) {
                        if (node.type !== band.type) node.type = band.type;
                        node.frequency.setTargetAtTime(clamp(band.fc, 20, 20000), now, 0.015);
                        { const qLin = clamp(band.q, 0.1, 18); /* LP/HP: Web Audio Q is dB, UI/curve Q is linear */ const qNode = (band.type === 'lowpass' || band.type === 'highpass') ? 20 * Math.log10(qLin) : qLin; node.Q.setTargetAtTime(qNode, now, 0.015); }
                        node.gain.setTargetAtTime(clamp(band.gain, -18, 18), now, 0.015);
                    } else {
                        if (node.type !== 'peaking') node.type = 'peaking';
                        node.gain.setTargetAtTime(0, now, 0.015);
                    }
                }
            }

            updateNowPlayingPathBadge();
        };

        /* ----------------------------------------------------------------------
 D. 4-STEM LIVE MIXER STATE & DYNAMIC SYNTH ROUTING
 ---------------------------------------------------------------------- */
        const STEM_DEFS = [
            { id: 'vocals', label: 'Vocals', band: '300Hz–4kHz' },
            { id: 'drums',  label: 'Drums',  band: 'Transients' },
            { id: 'bass',   label: 'Bass',   band: '20–220Hz'   },
            { id: 'other',  label: 'Other',  band: 'Harmonic'   }
        ];

        state.stemMixer = {
            vocals: { gainDb: 0, mute: false, solo: false, energy: 0 },
            drums:  { gainDb: 0, mute: false, solo: false, energy: 0 },
            bass:   { gainDb: 0, mute: false, solo: false, energy: 0 },
            other:  { gainDb: 0, mute: false, solo: false, energy: 0 }
        };

        function isStemAudible(stemId) {
            const m = state.stemMixer;
            const anySolo = Object.values(m).some(s => s.solo);
            const st = m[stemId];
            if (!st) return true;
            return anySolo ? (st.solo && !st.mute) : !st.mute;
        }

        function getStemAmplitudeRatio(stemId) {
            const db = Number(state.stemMixer[stemId]?.gainDb) || 0;
            return Math.pow(10, db / 20);
        }

        function getStemLinearGain(stemId) {
            if (!isStemAudible(stemId)) return 0;
            return getStemAmplitudeRatio(stemId);
        }

        Object.defineProperties(state.stems, {
            vocal: { get: () => isStemAudible('vocals'), set: v => { state.stemMixer.vocals.mute = !v; } },
            hat:   { get: () => isStemAudible('drums'),  set: v => { state.stemMixer.drums.mute  = !v; } },
            kick:  { get: () => isStemAudible('bass'),   set: v => { state.stemMixer.bass.mute   = !v; } },
            pad:   { get: () => isStemAudible('other'),  set: v => { state.stemMixer.other.mute  = !v; } }
        });

        /* ----------------------------------------------------------------------
 E. UNIFIED HANAC-X BRIDGE ADAPTER (`window.HANACX_BRIDGE`)
 ---------------------------------------------------------------------- */
        const bridgeListeners = new Set();
        const commandHistory = [];

        const HANACX_BRIDGE = {
            version: 'PR-116.5',
            mode: 'demo', // 'demo' | 'wasm' | 'native'
            staleThresholdMs: 50,
            lastHeartbeatTs: performance.now(),
            heartbeatDeltaMs: 16.6,
            isStale: false,
            simWorkerDelayMs: 0,
            faultReason: null,
            preRmsDb: -60,
            postRmsDb: -60,
            abCompensationDb: 0,

            setAdapter(newMode) {
                if (!['demo', 'wasm', 'native'].includes(newMode)) return false;
                if (newMode !== 'demo' && !window.AURA_BACKEND) {
                    showToast('Backend Companion ยังไม่พร้อม — โหลดหน้าใหม่อีกครั้ง');
                    return false;
                }
                if (newMode === 'demo' && window.AURA_BACKEND?.standalone) window.AURA_BACKEND.setMode('demo');
                if (newMode !== 'demo' && !window.AURA_BACKEND.setMode(newMode)) {
                    showToast(window.AURA_BACKEND.lastError || 'Backend นี้ยังไม่พร้อม');
                    return false;
                }
                this.mode = newMode;
                this.lastHeartbeatTs = performance.now();
                this.dispatch('ADAPTER_SWITCH', { mode: newMode, sampleRate: state.system.sampleRateTarget });
                const labels = {
                    demo: 'Web Audio Demo Engine (Browser)',
                    wasm: 'C++ DSP Worker (WASM Float32)',
                    native: 'Android Oboe / Flutter Bridge'
                };
                showToast(`เชื่อมต่อ Bridge: ${labels[newMode]}`);
                updateNowPlayingPathBadge();
                renderApp();
                setTimeout(updateStemMixerEngineStatus, 0);
            },

            getFloat32ParamVector() {
                const d = state.dsp;
                const peqFlat = [];
                for (let i = 0; i < 12; i++) {
                    const b = d.peqBands[i];
                    peqFlat.push(b && b.enabled ? 1.0 : 0.0, b ? b.fc : 1000, b ? b.gain : 0, b ? b.q : 1.41);
                }
                return new Float32Array([
                    d.bypass || d.autoBypassTriggered ? 1.0 : 0.0,
                    d.autoPreampDb,
                    d.bass, d.bassFreq, d.mid, d.treble, d.mudCut,
                    d.clarity, d.deEsserOn ? 1.0 : 0.0, d.deEsserThresh, d.deEsserDepth,
                    d.bassEnhance, d.monitorGain, d.loudnessMatch ? 1.0 : 0.0,
                    d.limiterOn ? 1.0 : 0.0, d.limiterCeiling,
                    d.width, d.roomMix, d.roomSize, d.roomDamping,
                    ...peqFlat,
                    getStemLinearGain('vocals'),
                    getStemLinearGain('drums'),
                    getStemLinearGain('bass'),
                    getStemLinearGain('other')
                ]);
            },

            dispatch(cmd, payload = {}) {
                const packet = {
                    protocol: 'HANACX_PR116',
                    mode: this.mode,
                    ts: Math.round(performance.now()),
                    cmd,
                    payload
                };
                commandHistory.unshift(packet);
                if (commandHistory.length > 12) commandHistory.pop();

                if (['native', 'wasm'].includes(this.mode) && window.AURA_BACKEND &&
                    ['DSP_SYNC', 'SET_PARAM', 'SET_PEQ', 'SET_BYPASS', 'ADAPTER_SWITCH'].includes(cmd)) {
                    window.AURA_BACKEND.applyDspState(state.dsp);
                }
                // Stem mixing is a separate backend contract: only a real separator can make
                // per-stem gain/mute/solo audible. Never fold these gains into the master DSP.
                if (cmd === 'STEM_MIX' && ['native', 'wasm'].includes(this.mode) && window.AURA_BACKEND &&
                    typeof window.AURA_BACKEND.applyStemMixer === 'function') {
                    window.AURA_BACKEND.applyStemMixer(payload.mixer || getStemMixerPacket());
                }

                if (this.mode === 'wasm' && window.hanacxDspWorker?.postMessage) {
                    const vec = this.getFloat32ParamVector();
                    window.hanacxDspWorker.postMessage({ ...packet, paramVec: vec }, [vec.buffer]);
                } else if (this.mode === 'native') {
                    const vec = Array.from(this.getFloat32ParamVector());
                    if (window.flutter_inappwebview?.callHandler) {
                        window.flutter_inappwebview.callHandler('hanacxBridge', { ...packet, paramVec: vec });
                    } else if (window.AndroidHanacxBridge?.postMessage) {
                        window.AndroidHanacxBridge.postMessage(JSON.stringify({ ...packet, paramVec: vec }));
                    }
                }

                if (['DSP_SYNC', 'SET_PARAM', 'SET_PEQ', 'SET_BYPASS'].includes(cmd)) {
                    hxAudio.syncDsp();
                }
                return packet;
            },

            pushPcmFrame(leftFloat32, rightFloat32, sampleRate = 48000) {
                this.lastHeartbeatTs = performance.now();
                this.dispatch('PCM_FRAME_INGEST', { frames: leftFloat32?.length || 0, sampleRate });
            },

            simulateFault(type) {
                this.faultReason = type === 'WORKER_TIMEOUT'
                    ? 'DSP_WORKER_TIMEOUT (68.4ms > 50.0ms)'
                    : 'RING_BUFFER_UNDERRUN (0 frames available)';
                state.dsp.autoBypassTriggered = true;
                state.system.droppedBlocks += 1;
                hxAudio.syncDsp();
                this.dispatch('FAULT_TRIGGERED', { type, reason: this.faultReason });
                showToast(`FAULT: ${type} — ตัดเข้า Safe Bypass อัตโนมัติ`);
                renderApp();
            },

            rearmDsp() {
                this.faultReason = null;
                this.simWorkerDelayMs = 0;
                this.isStale = false;
                this.lastHeartbeatTs = performance.now();
                state.dsp.autoBypassTriggered = false;
                state.neural.outOfSyncSim = false;
                hxAudio.syncDsp();
                this.dispatch('DSP_REARMED', { status: 'ARMED' });
                showToast('Re-arm DSP สำเร็จ — กู้คืนระบบประมวลผลเสียงแล้ว');
                renderApp();
            },

            onTelemetry(cb) {
                bridgeListeners.add(cb);
                return () => bridgeListeners.delete(cb);
            },

            emitTelemetry(data) {
                bridgeListeners.forEach(cb => { try { cb(data); } catch (_) {} });
            },

            getRecentCommands() { return commandHistory; }
        };
        window.HANACX_BRIDGE = HANACX_BRIDGE;

        function hasVerifiedStemMixerBackend() {
            const backend = window.AURA_BACKEND;
            return !!(HANACX_BRIDGE.mode !== 'demo' && backend &&
                backend.capabilities?.stemSeparation === true &&
                typeof backend.applyStemMixer === 'function');
        }

        function getStemMixerPacket() {
            return Object.fromEntries(STEM_DEFS.map(stem => {
                const st = state.stemMixer[stem.id];
                return [stem.id, { gainDb: Number(st.gainDb) || 0, mute: !!st.mute, solo: !!st.solo }];
            }));
        }

        function stemEngineStatusText() {
            if (hasVerifiedStemMixerBackend()) return bsT('แบ็กเอนด์สเต็มพร้อม','STEM BACKEND READY','ステムバックエンド準備完了');
            return state.sourceType === 'synth' ? bsT('สด • สเต็มซินธ์','LIVE • SYNTH STEMS','ライブ • シンセステム') : bsT('สด • แยกย่านความถี่','LIVE • BAND SPLIT','ライブ • 帯域分割');
        }
        function stemBandLabel(id) {
            if (state.sourceType === 'synth') return { vocals: bsT('ลีด','Lead','リード'), drums: bsT('ไฮแฮต','Hat','ハイハット'), bass: bsT('คิก/ซับ','Kick/Sub','キック/サブ'), other: bsT('แพด','Pad','パッド') }[id];
            return { vocals: bsT('กลาง 220–4k','Center 220–4k','センター 220–4k'), drums: '> 4 kHz', bass: '< 220 Hz', other: bsT('ข้าง 220–4k','Side 220–4k','サイド 220–4k') }[id];
        }
        function stemLabel(id) {
            const n = { vocals: ['เสียงร้อง','Vocals','ボーカル'], drums: ['กลอง','Drums','ドラム'], bass: ['เบส','Bass','ベース'], other: ['เสียงอื่น','Other','その他'] }[id];
            return n ? bsT(n[0], n[1], n[2]) : id;
        }
        function updateStemMixerEngineStatus() {
            const el = document.getElementById('hx-stem-engine-status');
            if (!el) return;
            const ready = hasVerifiedStemMixerBackend();
            el.textContent = stemEngineStatusText();
            el.classList.remove('text-amber-300');
            el.classList.toggle('text-emerald-300', true);
            STEM_DEFS.forEach(s => { const b = document.getElementById(`hx-stem-band-${s.id}`); if (b) b.textContent = stemBandLabel(s.id); });
        }

        function previewStemGain(stemId, value) {
            const st = state.stemMixer?.[stemId];
            if (!st) return;
            st.gainDb = Math.max(-12, Math.min(6, Number(value) || 0));
            const readout = document.getElementById(`hx-stem-gain-${stemId}`);
            if (readout) readout.textContent = `${st.gainDb >= 0 ? '+' : ''}${st.gainDb.toFixed(1)} dB`;
            const ratio = document.getElementById(`hx-stem-ratio-${stemId}`);
            if (ratio) ratio.textContent = `${getStemAmplitudeRatio(stemId).toFixed(3)}×`;
            hxAudio.applyStemMix();
        }

        function commitStemMixer(stemId, action) {
            hxAudio.applyStemMix();
            if (window.HANACX_BRIDGE) {
                const mixer = getStemMixerPacket();
                const linearGains = Object.fromEntries(STEM_DEFS.map(stem => [stem.id, getStemLinearGain(stem.id)]));
                HANACX_BRIDGE.dispatch('STEM_MIX', { stemId, action, mixer, linearGains,
                    gainLaw: 'linear = 10^(dB/20)' });
            }
        }

        function setStemGain(stemId, value) {
            previewStemGain(stemId, value);
            commitStemMixer(stemId, 'gain');
        }

        function adjustStemGain(stemId, delta) {
            const st = state.stemMixer?.[stemId];
            if (!st) return;
            st.gainDb = Math.max(-12, Math.min(6, Math.round((st.gainDb + delta) * 2) / 2));
            commitStemMixer(stemId, 'gain');
            renderApp();
        }

        window.previewStemGain = previewStemGain;
        window.setStemGain = setStemGain;
        window.adjustStemGain = adjustStemGain;
        window.commitStemMixer = commitStemMixer;
        window.STEM_DEFS = STEM_DEFS;
        window.isStemAudible = isStemAudible;
        window.getStemAmplitudeRatio = getStemAmplitudeRatio;
        window.renderNowPlayingStems = renderNowPlayingStems;
        try { window.renderBottomSheetContent = renderBottomSheetContent; } catch (_) {}
        try { window.syncNowPlayingCover = syncNowPlayingCover; } catch (_) {}
        try { window.updateNowPlayingPathBadge = updateNowPlayingPathBadge; } catch (_) {}
        try { window.isThirdOct = isThirdOct; } catch (_) {}
        try { window.THIRD_OCT_FREQS = THIRD_OCT_FREQS; } catch (_) {}
        try { window.fitThirdOctGains = fitThirdOctGains; } catch (_) {}

        function toggleStemMute(stemId) {
            const st = state.stemMixer?.[stemId];
            if (!st) return;
            st.mute = !st.mute;
            commitStemMixer(stemId, 'mute');
            renderApp();
        }

        function toggleStemSolo(stemId) {
            const st = state.stemMixer?.[stemId];
            if (!st) return;
            st.solo = !st.solo;
            commitStemMixer(stemId, 'solo');
            renderApp();
        }

        /* ----------------------------------------------------------------------
 F. PERSISTENCE (LIGHTWEIGHT LOCALSTORAGE + BLOB INDEXEDDB)
 ---------------------------------------------------------------------- */
        let userPresets = {};
        try {
            const saved = JSON.parse(localStorage.getItem(LS_KEY) || localStorage.getItem('hx.v2') || '{}');
            if (saved.dsp) {
                Object.assign(state.dsp, sanitizeDsp(saved.dsp), { bypass: false, autoBypassTriggered: false });
                if (!Array.isArray(saved.dsp.peqBands) && Array.isArray(saved.dsp.eq10)) {
                    state.dsp.peqBands = createDefaultPeqBands(saved.dsp.eq10);
                }
            }
            ['theme', 'customAccent', 'dotGridEnabled', 'activePreset', 'labMode', 'abLoudnessMatch', 'oledIdleGuard', 'oledIdleSec'].forEach(k => {
                if (saved[k] !== undefined) state[k] = saved[k];
            });
            state.oledIdleSec = Number.isFinite(+state.oledIdleSec) ? Math.min(300, Math.max(5, Math.round(+state.oledIdleSec))) : 15;
            userPresets = saved.userPresets || {};
            Object.entries(userPresets).forEach(([n, p]) => { SOUND_LAB_PRESETS[n] = p; });
            applyThemeTokens();
        } catch (_) {}

        let lastSavedJson = '';
        setInterval(() => {
            try {
                const payload = JSON.stringify({
                    dsp: state.dsp,
                    theme: state.theme,
                    customAccent: state.customAccent,
                    dotGridEnabled: state.dotGridEnabled,
                    activePreset: state.activePreset,
                    labMode: state.labMode,
                    abLoudnessMatch: state.abLoudnessMatch,
                    oledIdleGuard: state.oledIdleGuard,
                    oledIdleSec: state.oledIdleSec,
                    userPresets
                });
                if (payload !== lastSavedJson) {
                    localStorage.setItem(LS_KEY, payload);
                    lastSavedJson = payload;
                }
            } catch (_) {}
        }, 1200);

        // Release session-owned blob URLs on page teardown. Local audio track URLs stay valid
        // while the library is open so users can replay imported files.
        window.addEventListener('pagehide', (ev) => {
            if (ev && ev.persisted) return;   // fix: page is only being suspended (not destroyed) - keep blob URLs alive
            try { stopBrowserCapture(true); } catch (_) {}
            const urls = new Set([
                state.wallpaperUrl,
                state.headerAvatarUrl,
                ...Object.values(state.customCovers || {}),
                ...(state.songs || []).map(track => track && track.fileUrl)
            ].filter(Boolean));
            urls.forEach(revokeUrl);
        });

        // Save Preset Modal Handlers
        window.hxSavePreset = () => {
            const modal = $('#save-preset-modal');
            const inp = $('#save-preset-name-input');
            if (modal && inp) {
                inp.value = '';
                modal.classList.remove('hidden');
                modal.classList.add('flex');
                setTimeout(() => inp.focus(), 40);
            }
        };

        window.closeSavePresetModal = () => {
            const modal = $('#save-preset-modal');
            if (modal) { modal.classList.add('hidden'); modal.classList.remove('flex'); }
        };

        window.confirmSavePresetModal = () => {
            const inp = $('#save-preset-name-input');
            const n = (inp ? inp.value : '').replace(/['"<>\\]/g, '').trim().slice(0, 24);
            if (!n) return showToast('กรุณาตั้งชื่อพรีเซ็ตก่อนบันทึก');
            if (SOUND_LAB_PRESETS[n] && !userPresets[n]) return showToast('ชื่อซ้ำกับพรีเซ็ตของระบบ');

            const d = state.dsp;
            const p = { desc: 'พรีเซ็ต PEQ ของคุณ' };
            Object.keys(SOUND_LAB_PRESETS['Studio Reference']).forEach(k => {
                if (k !== 'desc') p[k] = Array.isArray(d[k]) ? [...d[k]] : d[k];
            });
            p.peqBands = d.peqBands.map(b => ({ ...b }));
            p.graphLocked = !!state.graphLocked; // remember graph lock with the preset
            if (window.AURA_FX) p.fx = window.AURA_FX.grab(); // Exciter / Glue / 3-Band / Limiter / Dynamic EQ
            SOUND_LAB_PRESETS[n] = p;
            userPresets[n] = p;
            state.activePreset = n;
            idbPut('presets', n, p);
            closeSavePresetModal();
            showToast(`บันทึกพรีเซ็ต "${n}" ลง IndexedDB เรียบร้อยแล้ว`);
            renderApp();
        };

        window.hxDelPreset = n => {
            delete userPresets[n];
            delete SOUND_LAB_PRESETS[n];
            idbDelete('presets', n);
            if (state.activePreset === n) state.activePreset = 'Custom Tuning';
            showToast(`ลบพรีเซ็ต "${n}" แล้ว`);
            renderApp();
        };

        // Override Preset Loader to support True PEQ Bands
        applySoundLabPreset = name => {
            const p = SOUND_LAB_PRESETS[name];
            if (!p) return;
            state.activePreset = name;
            Object.assign(state.dsp, {
                bass: p.bass, bassFreq: p.bassFreq, mid: p.mid, treble: p.treble, mudCut: p.mudCut,
                clarity: p.clarity, deEsserOn: p.deEsserOn, deEsserThresh: p.deEsserThresh ?? -18,
                deEsserDepth: p.deEsserDepth, sibilanceGuard: p.sibilanceGuard, transientKeep: p.transientKeep,
                bassEnhance: p.bassEnhance, monitorGain: p.monitorGain, loudnessMatch: p.loudnessMatch,
                limiterOn: p.limiterOn ?? true, limiterCeiling: p.limiterCeiling, width: p.width,
                stage: p.stage, depth: p.depth, height: p.height, earlyRef: p.earlyRef, lateRef: p.lateRef,
                roomMix: p.roomMix, roomSize: p.roomSize, roomDamping: p.roomDamping,
                eq10: [...(p.eq10 || [0,0,0,0,0,0,0,0,0,0])]
            });
            state.dsp.peqBands = Array.isArray(p.peqBands)
                ? p.peqBands.map(b => ({ ...b }))
                : createDefaultPeqBands(p.eq10);
            state.selectedPeqIndex = 0;
            if (typeof p.graphLocked === 'boolean') window.setGraphLock(p.graphLocked); // presets without the flag keep the current lock
            if (p.fx && window.AURA_FX) window.AURA_FX.apply(p.fx); // presets without fx leave the current FX untouched
            HANACX_BRIDGE.dispatch('DSP_SYNC', { preset: name });
            showToast(`ใช้งานพรีเซ็ต: ${name}`);
            renderApp();
        };

        // Override Image Uploads to Persist Blobs in IndexedDB
        handleWallpaperUpload = files => {
            if (!files || !files[0]) return;
            const file = files[0];
            revokeUrl(state.wallpaperUrl); state.wallpaperUrl = URL.createObjectURL(file);
            applyWallpaperStyles();
            idbPut('images', 'wallpaper', file);
            showToast('บันทึกภาพพื้นหลังลง IndexedDB เรียบร้อยแล้ว');
            renderApp();
        };

        clearWallpaper = () => {
            revokeUrl(state.wallpaperUrl);
            state.wallpaperUrl = '';
            applyWallpaperStyles();
            idbDelete('images', 'wallpaper');
            showToast('ลบภาพพื้นหลังแล้ว');
            renderApp();
        };

        handleHeaderAvatarUpload = files => {
            if (!files || !files[0]) return;
            const file = files[0];
            revokeUrl(state.headerAvatarUrl); state.headerAvatarUrl = URL.createObjectURL(file);
            const img = $('#header-avatar-img');
            const fb = $('#header-avatar-fallback');
            if (img && fb) {
                img.src = state.headerAvatarUrl;
                img.classList.remove('hidden');
                fb.classList.add('hidden');
            }
            idbPut('images', 'headerAvatar', file);
            showToast('บันทึกไอคอนแบรนด์ลง IndexedDB เรียบร้อยแล้ว');
            renderApp();
        };

        handleCoverArtUpload = files => {
            if (!files || !files[0]) return;
            const file = files[0];
            const url = URL.createObjectURL(file);
            const targetId = state.uploadingCoverTargetId || (state.songs[state.activeTrackIndex]?.id) || 101;
            revokeUrl(state.customCovers[targetId]);
            state.customCovers[targetId] = url;
            idbPut('images', `cover_${targetId}`, file);
            const targetTrack = state.songs.find(track => String(track.id) === String(targetId));
            if (targetTrack && typeof getTrackArtworkKey === 'function') {
                const stableKey = targetTrack.artworkKey || getTrackArtworkKey(targetTrack);
                targetTrack.artworkKey = stableKey;
                targetTrack.artworkUrl = url;
                state.persistedArtworkByTrackKey[stableKey] = url;
                idbPut('images', `coverMeta_${encodeURIComponent(stableKey)}`, file);
            }
            syncMiniPlayerCover();
            syncNowPlayingCover();
            showToast('บันทึกรูปปกเพลงลง IndexedDB แล้ว');
            renderApp();

            // Dominant Accent Extraction
            const im = new Image();
            im.onload = () => {
                const c = document.createElement('canvas');
                c.width = c.height = 24;
                const g = c.getContext('2d');
                g.drawImage(im, 0, 0, 24, 24);
                const px = g.getImageData(0, 0, 24, 24).data;
                let r = 0, gg = 0, b = 0, n = 0;
                for (let i = 0; i < px.length; i += 4) {
                    const mx = Math.max(px[i], px[i + 1], px[i + 2]), mn = Math.min(px[i], px[i + 1], px[i + 2]);
                    if (mx > 70 && (mx - mn) / mx > 0.35) {
                        r += px[i]; gg += px[i + 1]; b += px[i + 2]; n++;
                    }
                }
                if (!n || !(window.hxCoverOn && window.hxCoverOn())) return;   // cover colour only applies when the user turned the cover theme on
                const h = v => Math.round(v / n).toString(16).padStart(2, '0');
                setCustomAccentColor('#' + h(r) + h(gg) + h(b));
            };
            im.src = url;
        };

        resetCustomVisuals = () => {
            revokeUrl(state.wallpaperUrl);
            revokeUrl(state.headerAvatarUrl);
            Object.values(state.customCovers || {}).forEach(revokeUrl);
            state.wallpaperUrl = '';
            state.customCovers = {};
            state.headerAvatarUrl = '';
            state.customAccent = '';
            idbClearStore('images');
            applyWallpaperStyles();
            applyThemeTokens();
            const img = $('#header-avatar-img');
            const fb = $('#header-avatar-fallback');
            if (img && fb) { img.classList.add('hidden'); fb.classList.remove('hidden'); }
            syncMiniPlayerCover();
            syncNowPlayingCover();
            showToast('ล้างรูปภาพใน IndexedDB ทั้งหมดแล้ว');
            renderApp();
        };

        /* ----------------------------------------------------------------------
 G. TRUE PEQ MUTATORS & AUTOEQ / DAC EXPORT PARSERS
 ---------------------------------------------------------------------- */
        window.updatePeqBandField = (idx, field, rawVal) => {
            const band = state.dsp.peqBands[idx];
            if (!band) return;
            if (field === 'enabled') band.enabled = Boolean(rawVal);
            else if (field === 'type') band.type = rawVal;
            else if (field === 'fc') band.fc = clamp(Math.round(parseFloat(rawVal) || 1000), 20, 20000);
            else if (field === 'gain') band.gain = clamp(Math.round((parseFloat(rawVal) || 0) * 10) / 10, -15, 15);
            else if (field === 'q') band.q = clamp(Math.round((parseFloat(rawVal) || 1.41) * 100) / 100, 0.2, 12.0);

            state.selectedPeqIndex = idx;
            state.activePreset = 'Custom PEQ';
            syncLegacyEq10FromPeq();
            HANACX_BRIDGE.dispatch('SET_PEQ', { index: idx, band: { ...band } });

            const gLbl = document.getElementById(`peq-gain-lbl-${idx}`);
            if (gLbl) gLbl.textContent = `${band.gain >= 0 ? '+' : ''}${band.gain.toFixed(1)} dB`;
            const fLbl = document.getElementById(`peq-fc-lbl-${idx}`);
            if (fLbl) fLbl.textContent = band.fc >= 1000 ? `${(band.fc / 1000).toFixed(2)}k` : `${band.fc}Hz`;
            const qLbl = document.getElementById(`peq-q-lbl-${idx}`);
            if (qLbl) qLbl.textContent = `Q ${band.q.toFixed(2)}`;
        };

        window.addPeqBand = () => {
            if (state.dsp.peqBands.length >= 32) {
                return showToast('เพิ่มได้สูงสุด 32 จุด Biquad PEQ');
            }
            const nextId = state.dsp.peqBands.length + 1;
            state.dsp.peqBands.push({
                id: Date.now() + nextId,
                enabled: true,
                type: 'peaking',
                fc: 2500,
                gain: 0,
                q: 2.0
            });
            state.selectedPeqIndex = state.dsp.peqBands.length - 1;
            HANACX_BRIDGE.dispatch('SET_PEQ', { count: state.dsp.peqBands.length });
            showToast(`เพิ่มจุด PEQ #${state.dsp.peqBands.length} แล้ว`);
            renderApp();
        };

        window.importAutoEq = () => {   // AutoEq / Equalizer APO ParametricEQ.txt -> True PEQ (replaces all points)
            const inp = document.createElement('input');
            inp.type = 'file'; inp.accept = '.txt,text/plain';
            inp.onchange = () => {
                const f = inp.files && inp.files[0];
                if (!f) return;
                f.text().then(txt => {
                    const r = window.AutoEq.parse(txt);
                    if (!r.bands.length) return showToast('นำเข้า AutoEq ไม่ได้: ' + (r.warnings[0] || 'ไม่พบฟิลเตอร์'));
                    state.dsp.peqBands = r.bands;
                    state.selectedPeqIndex = 0;
                    syncLegacyEq10FromPeq();
                    HANACX_BRIDGE.dispatch('DSP_SYNC', { autoeq: f.name });
                    renderApp();
                    showToast('นำเข้า AutoEq ' + r.bands.length + ' จุด' + (r.preamp !== null ? ' (Preamp ' + r.preamp + ' dB: ระบบลดเสียงอัตโนมัติให้)' : '') + (r.warnings.length ? ' · ข้าม/ปรับ ' + r.warnings.length + ' รายการ' : ''));
                }).catch(() => showToast('อ่านไฟล์ไม่ได้'));
            };
            inp.click();
        };

        window.removePeqBand = idx => {
            if (state.dsp.peqBands.length <= 1) return showToast('ต้องเหลืออย่างน้อย 1 จุด PEQ');
            state.dsp.peqBands.splice(idx, 1);
            state.selectedPeqIndex = clamp(state.selectedPeqIndex, 0, state.dsp.peqBands.length - 1);
            syncLegacyEq10FromPeq();
            HANACX_BRIDGE.dispatch('SET_PEQ', { count: state.dsp.peqBands.length });
            renderApp();
        };

        resetEq10Bands = () => {
            if (isThirdOct()) {
                state.dsp.peqBands = makeThirdOctBands();
                syncLegacyEq10FromPeq();
                HANACX_BRIDGE.dispatch('DSP_SYNC', { resetPeq: true });
                showToast('รีเซ็ต 1/3 octave 31 ย่านเป็น Flat แล้ว');
                return renderApp();
            }
            state.dsp.peqBands = createDefaultPeqBands();
            state.selectedPeqIndex = 0;
            syncLegacyEq10FromPeq();
            HANACX_BRIDGE.dispatch('DSP_SYNC', { resetPeq: true });
            showToast('รีเซ็ต True PEQ 10 จุดเป็น Flat 0.0 dB แล้ว');
            renderApp();
        };

        // True AutoEQ Parser (Preserves exact Fc, Gain, Q, and Filter Type up to 12 points)
        function importAutoEqTruePeq() {
            const txt = $('#preset-json-textarea').value;
            const re = /Filter\s*\d+:\s*(ON|OFF)\s+(PK|LS|HS|LP|HP|PEAKING|LOWSHELF|HIGHSHELF)\s+Fc\s+([\d.]+)\s*Hz\s+Gain\s+(-?[\d.]+)\s*dB(?:\s+Q\s+([\d.]+))?/gi;
            const typeMap = {
                PK: 'peaking', PEAKING: 'peaking',
                LS: 'lowshelf', LOWSHELF: 'lowshelf',
                HS: 'highshelf', HIGHSHELF: 'highshelf',
                LP: 'lowpass',
                HP: 'highpass'
            };
            const parsedBands = [];
            let m;
            while ((m = re.exec(txt)) && parsedBands.length < 32) {
                parsedBands.push({
                    id: parsedBands.length + 1,
                    enabled: m[1].toUpperCase() === 'ON',
                    type: typeMap[m[2].toUpperCase()] || 'peaking',
                    fc: clamp(Math.round(parseFloat(m[3])), 20, 20000),
                    gain: clamp(Math.round(parseFloat(m[4]) * 10) / 10, -15, 15),
                    q: clamp(Math.round((parseFloat(m[5]) || 1.41) * 100) / 100, 0.2, 12.0)
                });
            }
            if (!parsedBands.length) {
                return showToast('ไม่พบบรรทัด Filter ของ AutoEQ ในข้อความ');
            }
            const pre = /Preamp:\s*(-?[\d.]+)\s*dB/i.exec(txt);
            state.dsp.peqBands = parsedBands;
            state.selectedPeqIndex = 0;
            syncLegacyEq10FromPeq();
            if (pre) {
                // If user has Auto-Preamp Guard OFF, apply AutoEQ preamp to monitorGain; otherwise Auto-Preamp handles headroom cleanly
                if (!state.dsp.autoPreampGuard) {
                    state.dsp.monitorGain = clamp(parseFloat(pre[1]), -12, 6);
                }
            }
            state.activePreset = `AutoEQ (${parsedBands.length}-Pt PEQ)`;
            HANACX_BRIDGE.dispatch('DSP_SYNC', { autoEqPoints: parsedBands.length });
            closePresetJsonModal();
            showToast(`นำเข้า True PEQ แม่นยำ ${parsedBands.length} จุด (ไม่ปัดความถี่) สำเร็จ`);
            renderApp();
        }

        exportEqualizerApoTxt = () => {
            const ta = $('#preset-json-textarea');
            if (!ta) return;
            const revType = { peaking: 'PK', lowshelf: 'LS', highshelf: 'HS', lowpass: 'LP', highpass: 'HP' };
            const preDb = state.dsp.autoPreampGuard ? state.dsp.autoPreampDb : state.dsp.monitorGain;
            const lines = [`Preamp: ${preDb.toFixed(1)} dB`];
            state.dsp.peqBands.forEach((b, idx) => {
                lines.push(`Filter ${idx + 1}: ${b.enabled ? 'ON' : 'OFF'} ${revType[b.type] || 'PK'} Fc ${Math.round(b.fc)} Hz Gain ${b.gain.toFixed(1)} dB Q ${b.q.toFixed(2)}`);
            });
            ta.value = lines.join('\n');
            showToast('ส่งออก True PEQ (EqualizerAPO / USB DAC) เรียบร้อยแล้ว');
        };

        const modalActionRow = $('#preset-json-modal div.flex.flex-wrap.items-center.justify-between.gap-2');
        if (modalActionRow) {
            const btn = document.createElement('button');
            btn.className = 'px-4 py-2 aura-ctrl aura-subsurface tnum text-xs font-semibold';
            btn.textContent = 'Import True AutoEQ';
            btn.onclick = importAutoEqTruePeq;
            modalActionRow.appendChild(btn);
        }

        /* ----------------------------------------------------------------------
 H. ROUTE DSP MUTATORS & LOUDNESS-MATCHED A/B THROUGH BRIDGE
 ---------------------------------------------------------------------- */
        const origUpdateDspParam = updateDspParam;
        updateDspParam = (key, rawVal) => {
            origUpdateDspParam(key, rawVal);
            HANACX_BRIDGE.dispatch('SET_PARAM', { key, value: state.dsp[key] });
        };

        triggerPluginFailureTest = () => {
            if (state.dsp.autoBypassTriggered) HANACX_BRIDGE.rearmDsp();
            else HANACX_BRIDGE.simulateFault('WORKER_TIMEOUT');
        };

        // Hold-to-Listen A/B Handler (Works for both Sound Lab #hx-ab and Now Playing #np-ab-btn)
        let abPrevBypass = null;
        document.addEventListener('pointerdown', e => {
            const btn = e.target.closest('#hx-ab, #np-ab-btn');
            if (!btn) return;
            e.stopImmediatePropagation();
            abPrevBypass = state.dsp.bypass;
            state.abHoldActive = true;
            state.dsp.bypass = true;
            btn.textContent = state.abLoudnessMatch
                ? `A/B: ต้นฉบับ (ชดเชย ${HANACX_BRIDGE.abCompensationDb >= 0 ? '+' : ''}${HANACX_BRIDGE.abCompensationDb.toFixed(1)} dB)`
                : 'A/B: ต้นฉบับดิบ (ไม่ชดเชย)';
            HANACX_BRIDGE.dispatch('SET_BYPASS', { bypass: true, loudnessMatched: state.abLoudnessMatch });
        }, true);

        const releaseAbHold = () => {
            if (abPrevBypass === null) return;
            state.dsp.bypass = abPrevBypass;
            abPrevBypass = null;
            state.abHoldActive = false;
            ['#hx-ab', '#np-ab-btn'].forEach(sel => {
                const el = $(sel);
                if (el) el.textContent = 'กดค้าง = ฟังต้นฉบับ (A/B)';
            });
            HANACX_BRIDGE.dispatch('SET_BYPASS', { bypass: state.dsp.bypass, loudnessMatched: state.abLoudnessMatch });
        };
        ['pointerup', 'pointercancel'].forEach(ev => document.addEventListener(ev, releaseAbHold, true));

        /* ----------------------------------------------------------------------
 I. MOBILE OLED ERGONOMICS: SCROLL-LOCK, SWIPE-DOWN SHEET & 15S IDLE DIMMING
 ---------------------------------------------------------------------- */
        // single entry point for the graph lock (UI toggle, preset load, JSON import). UI-only: never touches audio.
        window.setGraphLock = (on) => {
            state.graphLocked = !!on;
            dragPeqIdx = -1; updatePeqHud(-1);
            try { localStorage.setItem('aura.peqGraphLock', state.graphLocked ? '1' : '0'); } catch (_) {}
        };
        window.toggleScrollLock = () => {
            window.setGraphLock(!state.graphLocked);
            showToast(state.graphLocked ? 'ล็อคกราฟแล้ว: แตะ/ลากบนกราฟจะไม่เปลี่ยนค่า EQ (เลื่อนหน้าจอได้ปกติ)' : 'ปลดล็อคกราฟแล้ว: ลากจุด EQ ได้');
            renderApp();
        };

        window.openBottomSheet = (bandIdx = null) => {
            if (bandIdx !== null) state.selectedPeqIndex = clamp(bandIdx, 0, state.dsp.peqBands.length - 1);
            const sheet = $('#hx-bottom-sheet');
            const back = $('#hx-bottom-sheet-backdrop');
            if (!sheet || !back) return;
            renderBottomSheetContent();
            clearTimeout(window.__hxSheetT);
            sheet.style.transition = 'none';
            sheet.style.transform = 'translateY(100%)';
            back.classList.remove('hidden');
            sheet.classList.remove('hidden');
            void sheet.offsetHeight;
            sheet.style.transition = '';
            sheet.style.transform = 'translateY(0)';
            document.body.classList.add('hx-overlay-open');
            if (window.lucide) lucide.createIcons();
        };

        window.closeBottomSheet = () => {
            const sheet = $('#hx-bottom-sheet');
            const back = $('#hx-bottom-sheet-backdrop');
            if (sheet) {
                sheet.style.transform = 'translateY(100%)';
                clearTimeout(window.__hxSheetT);
                window.__hxSheetT = setTimeout(() => sheet.classList.add('hidden'), 220);
            }
            if (back) back.classList.add('hidden');
            const dr = document.getElementById('now-playing-drawer');
            if (!dr || dr.classList.contains('hidden')) document.body.classList.remove('hx-overlay-open');
        };

        function renderBottomSheetContent() {
            const body = $('#hx-bottom-sheet-body');
            if (!body) return;
            const d = state.dsp;
            const idx = clamp(state.selectedPeqIndex, 0, d.peqBands.length - 1);
            const b = d.peqBands[idx];

            body.innerHTML = `
                <!-- Band Selector Pills -->
                <div class="flex flex-col gap-1.5">
                    <div class="flex items-center justify-between">
                        <span class="text-xs font-semibold">True PEQ Node Fine-Tune (#${idx + 1} / ${d.peqBands.length})</span>
                        <button onclick="updatePeqBandField(${idx}, 'enabled', ${!b.enabled}); renderBottomSheetContent();" class="px-2.5 py-1 aura-ctrl tnum micro-label font-semibold ${b.enabled ? 'aura-accent-pill' : 'aura-subsurface'}">
                            ${b.enabled ? 'BAND ON' : 'BYPASSED'}
                        </button>
                    </div>
                    <div class="flex items-center gap-1 overflow-x-auto custom-scrollbar pb-1">
                        ${d.peqBands.map((band, i) => `
                            <button onclick="state.selectedPeqIndex = ${i}; renderBottomSheetContent();" class="px-2.5 py-1 aura-ctrl tnum micro-label font-semibold shrink-0 ${i === idx ? 'aura-accent-pill' : 'aura-subsurface'}">
                                #${i + 1} (${band.fc >= 1000 ? (band.fc / 1000).toFixed(1) + 'k' : band.fc})
                            </button>
                        `).join('')}
                    </div>
                </div>

                <!-- Filter Type Selector -->
                <div class="grid grid-cols-5 gap-1">
                    ${[
                        { id: 'peaking', lbl: 'PK Peak' },
                        { id: 'lowshelf', lbl: 'LS Low' },
                        { id: 'highshelf', lbl: 'HS High' },
                        { id: 'lowpass', lbl: 'LP Cut' },
                        { id: 'highpass', lbl: 'HP Cut' }
                    ].map(tp => `
                        <button onclick="updatePeqBandField(${idx}, 'type', '${tp.id}'); renderBottomSheetContent();" class="py-1.5 aura-ctrl tnum micro-label font-semibold ${b.type === tp.id ? 'aura-accent-pill' : 'aura-subsurface'}">
                            ${tp.lbl}
                        </button>
                    `).join('')}
                </div>

                <!-- Fc, Gain, Q-Factor Precision Sliders -->
                <div class="p-3.5 aura-subsurface flex flex-col gap-3">
                    <div class="flex flex-col gap-1">
                        <div class="flex justify-between tnum text-xs">
                            <span>Frequency (Fc)</span>
                            <span id="bs-fc-lbl" class="font-semibold">${b.fc} Hz</span>
                        </div>
                        <input type="range" min="20" max="20000" step="5" value="${b.fc}" oninput="updatePeqBandField(${idx}, 'fc', this.value); document.getElementById('bs-fc-lbl').textContent = this.value + ' Hz';" class="hx-slider w-full">
                    </div>

                    <div class="flex flex-col gap-1">
                        <div class="flex justify-between tnum text-xs">
                            <span>Gain</span>
                            <span id="bs-gain-lbl" class="font-semibold">${b.gain >= 0 ? '+' : ''}${b.gain.toFixed(1)} dB</span>
                        </div>
                        <input type="range" min="-15" max="15" step="0.1" value="${b.gain}" oninput="updatePeqBandField(${idx}, 'gain', this.value); const v = parseFloat(this.value); document.getElementById('bs-gain-lbl').textContent = (v>=0?'+':'') + v.toFixed(1) + ' dB';" class="hx-slider w-full">
                    </div>

                    <div class="flex flex-col gap-1">
                        <div class="flex justify-between tnum text-xs">
                            <span>Q-Factor (Bandwidth)</span>
                            <span id="bs-q-lbl" class="font-semibold">${b.q.toFixed(2)}</span>
                        </div>
                        <input type="range" min="0.2" max="12" step="0.05" value="${b.q}" oninput="updatePeqBandField(${idx}, 'q', this.value); document.getElementById('bs-q-lbl').textContent = parseFloat(this.value).toFixed(2);" class="hx-slider w-full">
                    </div>
                </div>

                <!-- Secondary Advanced Parameters (Room Damping, De-esser Depth, Auto-Preamp) -->
                <div class="p-3.5 aura-subsurface flex flex-col gap-3">
                    <div class="flex flex-col gap-1">
                        <div class="flex justify-between tnum text-xs">
                            <span>De-esser Depth (6.5 kHz)</span>
                            <span id="bs-deess-lbl" class="font-semibold">${d.deEsserDepth.toFixed(1)} dB</span>
                        </div>
                        <input type="range" min="0" max="8" step="0.5" value="${d.deEsserDepth}" oninput="updateDspParam('deEsserDepth', this.value); document.getElementById('bs-deess-lbl').textContent = parseFloat(this.value).toFixed(1) + ' dB';" class="hx-slider w-full">
                    </div>

                    <div class="flex flex-col gap-1">
                        <div class="flex justify-between tnum text-xs">
                            <span>Room Damping</span>
                            <span id="bs-damp-lbl" class="font-semibold">${d.roomDamping}%</span>
                        </div>
                        <input type="range" min="5" max="80" step="1" value="${d.roomDamping}" oninput="updateDspParam('roomDamping', this.value); document.getElementById('bs-damp-lbl').textContent = this.value + '%';" class="hx-slider w-full">
                    </div>

                    <div class="flex items-center justify-between pt-1">
                        <span class="text-xs font-medium">Auto-Preamp Clipping Guard</span>
                        <button onclick="updateDspParam('autoPreampGuard', !state.dsp.autoPreampGuard); renderBottomSheetContent(); renderApp();" class="px-3 py-1 aura-ctrl tnum micro-label font-semibold ${d.autoPreampGuard ? 'aura-accent-pill' : 'aura-card'}">
                            ${d.autoPreampGuard ? `ON (${d.autoPreampDb.toFixed(1)} dB)` : 'OFF'}
                        </button>
                    </div>
                </div>
            `;
        }

        // One-Handed Swipe-Down Gesture Physics on Bottom Sheet Handle
        (() => {
            let startY = 0, curDy = 0, swiping = false;
            window.addEventListener('pointerdown', e => {
                if (!e.target.closest('#hx-sheet-handle')) return;
                swiping = true;
                startY = e.clientY;
                curDy = 0;
                const sheet = $('#hx-bottom-sheet');
                if (sheet) sheet.style.transition = 'none';
            });
            window.addEventListener('pointermove', e => {
                if (!swiping) return;
                curDy = Math.max(0, e.clientY - startY);
                const sheet = $('#hx-bottom-sheet');
                if (sheet) sheet.style.transform = `translateY(${curDy}px)`;
            });
            ['pointerup', 'pointercancel'].forEach(ev => window.addEventListener(ev, () => {
                if (!swiping) return;
                swiping = false;
                const sheet = $('#hx-bottom-sheet');
                if (sheet) sheet.style.transition = 'transform 0.26s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease';
                if (curDy > 65) closeBottomSheet();
                else if (sheet) sheet.style.transform = 'translateY(0)';
            }));
        })();

        // 15-Second OLED Burn-in Idle Dimming Guard
        let lastInteractionTs = Date.now();
        window.toggleOledIdleGuard = function (btn) {
            state.oledIdleGuard = !state.oledIdleGuard;
            lastInteractionTs = Date.now();
            document.body.setAttribute('data-oled-dimmed', 'false');
            if (btn) {
                btn.textContent = state.oledIdleGuard ? 'ON (' + state.oledIdleSec + 's)' : 'OFF';
                btn.classList.toggle('aura-accent-pill', !!state.oledIdleGuard);
                btn.classList.toggle('aura-subsurface', !state.oledIdleGuard);
                btn.setAttribute('aria-pressed', String(!!state.oledIdleGuard));
            }
        };
        window.oledFmtSec = function (s) { s = Math.round(+s); return s < 60 ? s + ' วินาที' : (s % 60 === 0 ? (s / 60) + ' นาที' : Math.floor(s / 60) + ' นาที ' + (s % 60) + ' วินาที'); };
        window.setOledIdleSec = function (raw) {
            const v = Math.min(300, Math.max(5, Math.round(+raw) || 15));
            state.oledIdleSec = v; lastInteractionTs = Date.now();
            document.body.setAttribute('data-oled-dimmed', 'false');
            const q = id => document.getElementById(id), f = window.oledFmtSec(v);
            const set = (id, txt) => { const e = q(id); if (e) e.textContent = txt; };
            set('oled-sec-v', f); set('oled-sec-t1', '3. OLED Idle Dimming (ระบบถนอมจออัตโนมัติ ' + f + ')');
            set('oled-sec-t2', 'หรี่ความสว่างกรอบปุ่มและเส้นกริดในโหมด OLED Pitch Black เมื่อไม่แตะจอเกิน ' + f + ' เหลือเฉพาะเส้นสเปกตรัม');
            const r = q('oled-sec-range'); if (r && +r.value !== v) r.value = v;
            document.querySelectorAll('[data-osec]').forEach(b => { const on = +b.dataset.osec === v; b.classList.toggle('aura-accent-pill', on); b.classList.toggle('aura-subsurface', !on); });
            const tb = document.querySelector('[onclick^="toggleOledIdleGuard"]'); if (tb && state.oledIdleGuard) tb.textContent = 'ON (' + v + 's)';
        };
        window.wakeOledScreen = wakeOledScreen;
        function wakeOledScreen() {
            lastInteractionTs = Date.now();
            if (document.body.getAttribute('data-oled-dimmed') === 'true') {
                document.body.setAttribute('data-oled-dimmed', 'false');
            }
        }
        ['pointerdown', 'pointermove', 'touchstart', 'keydown', 'wheel'].forEach(ev => {
            window.addEventListener(ev, wakeOledScreen, { passive: true });
        });

        setInterval(() => {
            const shouldDim = state.theme === 'oled' && state.oledIdleGuard && (Date.now() - lastInteractionTs > state.oledIdleSec * 1000);
            const cur = document.body.getAttribute('data-oled-dimmed') === 'true';
            if (shouldDim !== cur) {
                document.body.setAttribute('data-oled-dimmed', shouldDim ? 'true' : 'false');
            }
        }, 1000);

        /* ----------------------------------------------------------------------
 J. DIRECT STREAM URL RADIO & DRAGGABLE CIRCULAR PIP ORB
 ---------------------------------------------------------------------- */
        window.loadPresetStreamUrl = (url, name) => {
            const inp = $('#radio-stream-url');
            if (inp) inp.value = url;
            state.streamStationName = name;
            connectCustomRadioStream();
        };

        window.connectCustomRadioStream = () => {
            const inp = $('#radio-stream-url');
            const url = (inp ? inp.value : state.streamUrl || '').trim();
            if (!url) return showToast('กรุณาวางลิงก์ Direct Stream URL (.mp3 / .aac / .m3u8)');

            stopBrowserCapture(true);
            state.streamUrl = url;
            const label = state.streamStationName || url.replace(/^https?:\/\//, '').slice(0, 32);
            hxAudio.init();
            if (hxAudio.ctx.state === 'suspended') hxAudio.ctx.resume();

            hxAudio.stopGenerators();
            state.sourceType = 'stream';
            state.isPlaying = true;
            hxAudio.audioEl.src = url;
            hxAudio.audioEl.play().then(() => {
                const badge = $('#radio-status-badge');
                const nodeIn = $('#radio-node-in');
                if (badge) badge.textContent = 'LIVE STREAMING TO DSP';
                if (nodeIn) nodeIn.textContent = 'Live PCM';
                showMiniPlayer(label, 'LIVE STREAM ➔ HANAC-X Float32 PEQ');
                updateHeaderVisualIndicators();
                updateNowPlayingPathBadge();
                showToast(`เชื่อมต่อสตรีม "${label}" เข้าสู่ DSP แล้ว`);
            }).catch(() => {
                showToast('เบราว์เซอร์บล็อก CORS ของสตรีมนี้ — ลองลิงก์ MP3/AAC อื่น');
            });
            state.streamStationName = '';
        };

        // Draggable + Tap-to-Restore Circular PiP Orb (#radio-minimized-pill)
        (() => {
            let orbDrag = false, orbMoved = false, sx = 0, sy = 0, ol = 0, ot = 0;
            window.addEventListener('pointerdown', e => {
                const orb = e.target.closest('#radio-minimized-pill');
                if (!orb) return;
                const r = orb.getBoundingClientRect();
                orbDrag = true;
                orbMoved = false;
                sx = e.clientX;
                sy = e.clientY;
                ol = r.left;
                ot = r.top;
                orb.style.right = 'auto';
                orb.style.bottom = 'auto';
                orb.style.left = `${ol}px`;
                orb.style.top = `${ot}px`;
            });
            window.addEventListener('pointermove', e => {
                if (!orbDrag) return;
                const dx = e.clientX - sx, dy = e.clientY - sy;
                if (Math.hypot(dx, dy) > 5) orbMoved = true;
                const orb = $('#radio-minimized-pill');
                if (!orb) return;
                orb.style.left = `${clamp(ol + dx, 8, window.innerWidth - 64)}px`;
                orb.style.top = `${clamp(ot + dy, 56, window.innerHeight - 96)}px`;
            });
            window.addEventListener('pointerup', () => {
                if (!orbDrag) return;
                orbDrag = false;
                if (!orbMoved) restoreRadioWindow();
            });
            window.addEventListener('pointercancel', () => { orbDrag = false; });
        })();

        /* ----------------------------------------------------------------------
 K. EXPANDABLE FULL-SCREEN NOW PLAYING DRAWER & LIVE SIGNAL PATH BADGE
 ---------------------------------------------------------------------- */
        function buildLiveSignalPathString() {
            const tr = state.songs[state.activeTrackIndex];
            const srcTag = state.sourceType === 'stream'
                ? 'HTTP Stream'
                : state.sourceType === 'pink'
                ? 'Pink Noise'
                : state.sourceType === 'sweep'
                ? 'Log Sweep'
                : (tr ? tr.format.split(' ')[0] : 'PCM');
            const srKhz = `${state.system.sampleRateTarget / 1000}kHz`;
            const isBypassed = state.dsp.bypass || state.dsp.autoBypassTriggered;
            const dspTag = isBypassed
                ? 'Relay Bypass (Raw)'
                : `Float32 PEQ (${state.dsp.peqBands.filter(b => b.enabled).length}-Pt)`;
            const outTag = HANACX_BRIDGE.mode === 'native'
                ? 'Android Oboe'
                : HANACX_BRIDGE.mode === 'wasm'
                ? 'WASM Worker'
                : 'Output';
            return `${srcTag} ${srKhz} ➔ ${dspTag} ➔ ${outTag}`;
        }

        function updateNowPlayingPathBadge() {
            const badge = $('#np-signal-path');
            if (badge) badge.textContent = buildLiveSignalPathString();
        }

        function syncNowPlayingCover() {
            const tr = state.songs[state.activeTrackIndex];
            const img = $('#np-cover-img');
            const fb = $('#np-cover-fallback');
            if (!img || !fb) return;
            const station = state.radio?.activeStation;
            const coverUrl = state.sourceType === 'stream'
                ? (station?.favicon || '')
                : getTrackArtwork(tr);
            img.onerror = () => {
                img.classList.add('hidden');
                fb.classList.remove('hidden');
            };
            if (coverUrl) {
                img.src = coverUrl;
                img.classList.remove('hidden');
                fb.classList.add('hidden');
            } else {
                img.removeAttribute('src');
                img.classList.add('hidden');
                fb.classList.remove('hidden');
            }
        }

        function renderNowPlayingStems() {
            const box = $('#np-stem-pills');
            if (!box) return;
            box.innerHTML = STEM_DEFS.map(s => {
                const audible = isStemAudible(s.id);
                return `
                    <button type="button" aria-pressed="${!audible}" onclick="toggleStemMute('${s.id}')" title="${bsT('มิวต์ / เลิกมิวต์ ','Mute / Unmute ','ミュート切替 ')}${stemLabel(s.id)}" class="py-2 px-1.5 aura-ctrl tnum micro-label font-semibold ${audible ? 'aura-accent-soft' : 'aura-subsurface opacity-60'}">
                        ${stemLabel(s.id)}: ${audible ? bsT('เปิด','ON','オン') : bsT('มิวต์','MUTE','ミュート')}
                    </button>
                `;
            }).join('');
        }

        window.toggleNowPlayingToolsMenu = () => {
            const menu = $('#np-tools-menu');
            const trigger = $('#np-tools-trigger');
            if (!menu || !trigger) return;
            const opening = menu.classList.contains('hidden');
            menu.classList.toggle('hidden', !opening);
            trigger.setAttribute('aria-expanded', String(opening));
            if (opening && window.lucide) lucide.createIcons();
        };

        window.closeNowPlayingToolsMenu = () => {
            const menu = $('#np-tools-menu');
            const trigger = $('#np-tools-trigger');
            menu?.classList.add('hidden');
            trigger?.setAttribute('aria-expanded', 'false');
        };

        window.runNowPlayingTool = action => {
            closeNowPlayingToolsMenu();
            if (action === 'cover') { requestCoverArtChange(); return; }
            closeNowPlayingDrawer();
            if (action === 'audio') { switchTab('dsp'); return; }
            if (action === 'visuals') {
                switchTab('settings');
                state.settingsSubPage = 'visuals';
                renderApp();
            }
        };

        function updateNowPlayingStereoMeter() {
            const meter = window.__AURA_STEREO_METER || { left: -60, right: -60, delta: 0, active: false };
            const left = Number.isFinite(meter.left) ? meter.left : -60;
            const right = Number.isFinite(meter.right) ? meter.right : -60;
            const delta = Number.isFinite(meter.delta) ? meter.delta : Math.abs(left - right);
            const setText = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
            const setWidth = (id, value) => { const el = document.getElementById(id); if (el) el.style.width = `${clamp((value + 60) / 60 * 100, 0, 100)}%`; };
            setText('np-stereo-l', `${left.toFixed(1)} dBFS`);
            setText('np-stereo-r', `${right.toFixed(1)} dBFS`);
            setText('np-stereo-delta', `Δ ${delta.toFixed(1)} dB`);
            setText('np-stereo-state', meter.active ? 'LIVE' : 'STANDBY');
            const assessment = document.getElementById('np-stereo-assessment');
            if (assessment) {
                // Diagnostic only: a stereo mix may intentionally be panned.
                // Never alter balance or channel gain from this measurement.
                const label = !meter.active ? 'รอข้อมูลเสียง'
                    : delta >= 6 ? 'ต่างมาก • ตรวจ Source / Pan'
                    : delta >= 3 ? 'ต่างชัดเจน • ควรตรวจสอบ'
                    : delta >= 1.5 ? 'ต่างเล็กน้อย'
                    : 'ระดับใกล้เคียง';
                assessment.textContent = label;
                assessment.style.color = !meter.active ? 'var(--text-muted)'
                    : delta >= 3 ? 'var(--warning, #d69b36)' : 'var(--text-secondary)';
            }
            setWidth('np-stereo-l-bar', left);
            setWidth('np-stereo-r-bar', right);
        }

        window.updateNowPlayingStereoMeter = updateNowPlayingStereoMeter;

        // Dismiss the three-dot menu when tapping elsewhere or pressing Escape.
        if (!window.__AURA_NP_MENU_DISMISS_BOUND) {
            window.__AURA_NP_MENU_DISMISS_BOUND = true;
            document.addEventListener('click', e => {
                const menu = document.getElementById('np-tools-menu');
                const trigger = document.getElementById('np-tools-trigger');
                if (!menu || menu.classList.contains('hidden')) return;
                if (!menu.contains(e.target) && !trigger?.contains(e.target)) closeNowPlayingToolsMenu();
            });
            document.addEventListener('keydown', e => { if (e.key === 'Escape') closeNowPlayingToolsMenu(); });
        }

        window.openNowPlayingDrawer = () => {
            const drawer = $('#now-playing-drawer');
            if (!drawer) return;
            const tr = state.songs[state.activeTrackIndex] || null;
            const tEl = $('#np-title');
            const sEl = $('#np-subtitle');
            if (tEl) tEl.textContent = state.sourceType === 'stream' ? ($('#mini-title')?.textContent || 'Live Radio Stream') : (tr?.title || 'ยังไม่มีเพลง');
            if (sEl) sEl.textContent = state.sourceType === 'stream' ? 'Direct Stream URL • Float32 DSP' : (tr ? `${tr.artist} • ${tr.format}` : 'นำเข้าไฟล์เพลงเพื่อเริ่มใช้งาน');
            const playIcon = document.querySelector('#np-play-btn i');
            if (playIcon) playIcon.setAttribute('data-lucide', state.isPlaying ? 'pause' : 'play');
            syncNowPlayingCover();
            updateNowPlayingPathBadge();
            updateNowPlayingStereoMeter();
            closeNowPlayingToolsMenu();
            syncPlaybackControlState();
            if (window.syncShuffleButton) window.syncShuffleButton();
            drawer.classList.remove('hidden');
            drawer.classList.add('flex');
            document.body.classList.add('hx-overlay-open');
            if (window.lucide) lucide.createIcons();
        };

        window.closeNowPlayingDrawer = () => {
            closeNowPlayingToolsMenu();
            const drawer = $('#now-playing-drawer');
            if (!drawer) return;
            drawer.classList.add('hidden');
            drawer.classList.remove('flex');
            document.body.classList.remove('hx-overlay-open');
        };

        window.scrubNowPlayingProgress = e => {
            const track = $('#np-progress-track');
            if (!track) return;
            const rect = track.getBoundingClientRect();
            const ratio = clamp((e.clientX - rect.left) / rect.width, 0, 1);
            if ((state.sourceType === 'file' || state.sourceType === 'stream') && hxAudio.audioEl && isFinite(hxAudio.audioEl.duration)) {
                hxAudio.audioEl.currentTime = ratio * hxAudio.audioEl.duration;
            } else if (state.sourceType === 'synth') {
                state.virtualTime = ratio * state.virtualDuration;
            }
            tickPlaybackProgress();
        };

        const origTickProgress = tickPlaybackProgress;
        tickPlaybackProgress = () => {
            origTickProgress();
            const cur = $('#mini-time-cur')?.textContent || '0:00';
            const dur = $('#mini-time-dur')?.textContent || '3:42';
            const w = $('#mini-progress-fill')?.style.width || '0%';
            if ($('#np-time-cur')) $('#np-time-cur').textContent = cur;
            if ($('#np-time-dur')) $('#np-time-dur').textContent = dur;
            if ($('#np-progress-fill')) $('#np-progress-fill').style.width = w;
        };

        const origShowMini = showMiniPlayer;
        showMiniPlayer = (title, subtitle) => {
            origShowMini(title, subtitle);
            if ($('#np-title')) $('#np-title').textContent = title;
            if ($('#np-subtitle')) $('#np-subtitle').textContent = subtitle;
            syncNowPlayingCover();
            updateNowPlayingPathBadge();
        };

        const origTogglePlay = togglePlayPause;
        togglePlayPause = () => {
            origTogglePlay();
            const npIcon = document.querySelector('#np-play-btn i');
            if (npIcon) npIcon.setAttribute('data-lucide', state.isPlaying ? 'pause' : 'play');
            if (window.lucide) lucide.createIcons();
        };

        // Sleep Timer (Shared between Mini-Player and Now Playing Drawer)
        let sleepEnd = 0, sleepMin = 0;
        window.cycleSleepTimer = () => {
            const opts = [0, 15, 30, 60];
            sleepMin = opts[(opts.indexOf(sleepMin) + 1) % opts.length];
            sleepEnd = sleepMin ? Date.now() + sleepMin * 60000 : 0;
            showToast(sleepMin ? `ตั้งเวลาปิดเพลงอัตโนมัติ ${sleepMin} นาที` : 'ยกเลิกตั้งเวลาปิดเพลง');
        };

        const miniHost = $('#mini-play-btn')?.parentElement;
        if (miniHost) {
            const b = document.createElement('button');
            b.id = 'hx-sleep';
            b.title = 'ตั้งเวลาปิดเพลงอัตโนมัติ';
            b.className = 'px-2 py-1.5 aura-ctrl aura-subsurface tnum micro-label font-semibold hidden sm:flex items-center gap-1';
            b.innerHTML = '<i data-lucide="moon" class="w-3 h-3"></i><span id="hx-sleep-l">OFF</span>';
            b.onclick = window.cycleSleepTimer;
            miniHost.insertBefore(b, miniHost.firstChild);
        }

        setInterval(() => {
            const l1 = $('#hx-sleep-l');
            const l2 = $('#np-sleep-label');
            if (!sleepEnd) {
                if (l1) l1.textContent = 'OFF';
                if (l2) l2.textContent = 'Sleep: OFF';
                return;
            }
            const left = sleepEnd - Date.now();
            const txt = Math.max(1, Math.ceil(left / 60000)) + 'm';
            if (l1) l1.textContent = txt;
            if (l2) l2.textContent = `Sleep: ${txt}`;
            if (left <= 0) {
                sleepEnd = 0; sleepMin = 0;
                if (state.isPlaying && hxAudio.ready) {
                    hxAudio.monitorGain.gain.setTargetAtTime(0, hxAudio.ctx.currentTime, 0.6);
                    setTimeout(() => { if (state.isPlaying) togglePlayPause(); hxAudio.syncDsp(); }, 2200);
                }
            }
        }, 1000);

        /* ----------------------------------------------------------------------
 L. TACTILE SVG ROTARY KNOBS & 4-STEM + NEURAL UI COMPONENTS
 ---------------------------------------------------------------------- */
        const polar = (a, r) => {
            const t = a * Math.PI / 180;
            return [50 + r * Math.sin(t), 50 - r * Math.cos(t)];
        };
        const KF = { db: v => fmtSignedDb(v), pct: v => Math.round(v) + '%', up: v => '+' + v.toFixed(1) + ' dB' };

        function knobHtml(label, key, min, max, step, def, fmt, sub, status) {
            let ticks = '';
            for (let i = 0; i <= 10; i++) {
                const a = -135 + 27 * i, big = i % 5 === 0;
                const [x1, y1] = polar(a, 41), [x2, y2] = polar(a, big ? 34.5 : 37.5);
                ticks += `<line class="tk" data-a="${a}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(--text-muted)" stroke-width="${big ? 1.7 : 1.1}" stroke-linecap="round"/>`;
            }
            const g = 'k' + key; // unique SVG ids per knob
            const mix = (p, base) => `color-mix(in srgb,${p},${base})`;
            const V = (n, fb) => `var(--${n},${fb})`;
            const wedge = (a1, a2) => { const [x1, y1] = polar(a1, 25), [x2, y2] = polar(a2, 25); return `M50 50L${x1} ${y1}A25 25 0 0 1 ${x2} ${y2}Z`; };
            let rings = ''; for (let r = 5; r <= 23; r += 2) rings += `<circle cx="50" cy="50" r="${r}"/>`;
            const ringC = V('kc-ring', mix('var(--text-primary) 10%', 'transparent'));
            return `<div class="aura-card hx-kcard">
                <div class="hx-khead">
                    <span class="hx-ktitle">${label}</span>
                    ${status === 'hidden' ? '' : statusBadgeHtml(status)}
                </div>
                <div class="hx-knob" role="slider" tabindex="0" aria-label="${label}" aria-valuemin="${min}" aria-valuemax="${max}" data-key="${key}" data-min="${min}" data-max="${max}" data-step="${step}" data-def="${def}" data-fmt="${fmt}" title="ลากขึ้น/ลง (Shift = ละเอียด, ดับเบิลคลิก/แตะ 2 ครั้ง = รีเซ็ต)">
                    <svg viewBox="0 0 100 100" width="90" height="90" aria-hidden="true">
                        <defs>
                            <filter id="${g}-glow" filterUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><feGaussianBlur stdDeviation="1.8" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
                            <filter id="${g}-soft" filterUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><feGaussianBlur stdDeviation="2.2"/></filter>
                            <radialGradient id="${g}-bz" cx="50%" cy="30%" r="80%"><stop offset="0" style="stop-color:${V('kb-in', mix('var(--text-primary) 9%', 'var(--bg-elevated)'))}"/><stop offset="1" style="stop-color:${V('kb-out', mix('#000 50%', 'var(--bg-elevated)'))}"/></radialGradient>
                            <linearGradient id="${g}-cap" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${V('kc-top', mix('var(--text-primary) 30%', 'var(--bg-elevated)'))}"/><stop offset=".5" style="stop-color:${V('kc-mid', mix('var(--text-primary) 10%', 'var(--bg-elevated)'))}"/><stop offset="1" style="stop-color:${V('kc-bot', mix('#000 35%', 'var(--bg-elevated)'))}"/></linearGradient>
                            <radialGradient id="${g}-sh" cx="35%" cy="25%" r="75%"><stop offset="0" stop-color="#fff" style="stop-opacity:var(--kc-sheen,.22)"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
                        </defs>
                        ${ticks}
                        <path class="kt" fill="none" style="stroke:${mix('var(--text-primary) 14%', 'transparent')}" stroke-width="3.5" stroke-linecap="round"/>
                        <path class="kv" fill="none" style="stroke:var(--kn-arc,var(--accent))" stroke-width="3.5" stroke-linecap="round" filter="url(#${g}-glow)"/>
                        <circle cx="50" cy="53" r="26" fill="#000" opacity=".5" filter="url(#${g}-soft)"/>
                        <circle cx="50" cy="50" r="29" fill="url(#${g}-bz)" style="stroke:${V('kb-rim', mix('var(--text-primary) 12%', 'transparent'))}" stroke-width=".8"/>
                        <circle cx="50" cy="50" r="27" fill="none" stroke-width="2.6" stroke-dasharray=".6 1.1" style="stroke:var(--kc-knurl-c,#fff);opacity:var(--kc-knurl,0)"/>
                        <circle cx="50" cy="50" r="25" fill="url(#${g}-cap)" style="stroke:${V('kc-rim', mix('var(--text-primary) 24%', 'transparent'))}" stroke-width=".8"/>
                        <g fill="none" stroke-width=".35" style="stroke:${ringC};opacity:var(--kc-tex,0)">${rings}</g>
                        <path d="${wedge(-70, -28)}" fill="#fff" style="opacity:var(--kc-spec,0)"/>
                        <path d="${wedge(110, 152)}" fill="#fff" style="opacity:var(--kc-spec,0)"/>
                        <circle cx="50" cy="50" r="25" fill="url(#${g}-sh)"/>
                        <circle cx="50" cy="50" r="17.5" fill="none" stroke-width=".7" style="stroke:${ringC}"/>
                        <line class="ki" x1="50" y1="30.5" x2="50" y2="38.5" style="stroke:var(--kn-ind,var(--kn-arc,var(--accent)))" stroke-width="3.2" stroke-linecap="round" filter="url(#${g}-glow)"/>
                    </svg>
                </div>
                <div class="hx-kread"><span class="kl tnum"></span><span class="hx-ksub">${sub}</span></div>
            </div>`;
        }

        function knobReadout(el, txt) {
            const m = /^([+\-\u2212\u2013]?\d+(?:\.\d+)?)\s*(.*)$/.exec(String(txt));
            el.textContent = '';
            const n = document.createElement('span'); n.className = 'kn'; n.textContent = m ? m[1] : String(txt);
            el.appendChild(n);
            if (m && m[2]) { const u = document.createElement('span'); u.className = 'ku'; u.textContent = m[2]; el.appendChild(u); }
        }

        function setKnob(el, v) {
            const mn = +el.dataset.min, mx = +el.dataset.max;
            const a = -135 + 270 * (v - mn) / (mx - mn);
            const a0 = mn < 0 ? -135 + 270 * (0 - mn) / (mx - mn) : -135;
            const lo = Math.min(a0, a), hi = Math.max(a0, a);
            const [x0, y0] = polar(lo, 45), [x1, y1] = polar(hi, 45);
            el.querySelector('.kv').setAttribute('d', hi - lo < 0.5 ? '' : `M${x0} ${y0}A45 45 0 ${hi - lo > 180 ? 1 : 0} 1 ${x1} ${y1}`);
            el.querySelector('.ki').setAttribute('transform', `rotate(${a} 50 50)`);
            const kr = el.parentElement.querySelector('.kl');
            knobReadout(kr, KF[el.dataset.fmt](v));
            const card = el.closest('.hx-kcard');
            if (card) card.classList.toggle('is-mod', Math.abs(v - (+el.dataset.def)) > 1e-9);
            el.setAttribute('aria-valuenow', v); el.setAttribute('aria-valuetext', kr.textContent);
            el.querySelectorAll('.tk').forEach(t => { const ta = +t.dataset.a; t.classList.toggle('on', ta >= lo - 0.01 && ta <= hi + 0.01); });
        }

        function initKnob(el) {
            const key = el.dataset.key, mn = +el.dataset.min, mx = +el.dataset.max, sp = +el.dataset.step, df = +el.dataset.def;
            const [x0, y0] = polar(-135, 45), [x1, y1] = polar(135, 45);
            el.querySelector('.kt').setAttribute('d', `M${x0} ${y0}A45 45 0 1 1 ${x1} ${y1}`);
            setKnob(el, state.dsp[key]);

            let lastY = 0, accumVal = state.dsp[key], lastTapTime = 0;
            const apply = v => {
                v = clamp(Math.round(v / sp) * sp, mn, mx);
                const old = state.dsp[key];
                if (v === old) return;
                const cross = (old - df) * (v - df) < 0 || v === df;
                updateDspParam(key, v);
                setKnob(el, v);
                if (cross && navigator.vibrate) navigator.vibrate(8);
            };

            el.addEventListener('pointerdown', e => {
                const now = Date.now();
                if (now - lastTapTime < 310) { apply(df); lastTapTime = 0; return; }
                lastTapTime = now;
                el.setPointerCapture(e.pointerId);
                lastY = e.clientY;
                accumVal = state.dsp[key];
            });
            el.addEventListener('pointermove', e => {
                if (!el.hasPointerCapture(e.pointerId)) return;
                const dy = lastY - e.clientY;
                lastY = e.clientY;
                accumVal = clamp(accumVal + (dy / 160) * (mx - mn) * (e.shiftKey ? 0.2 : 1.0), mn, mx);
                apply(accumVal);
            });
            el.addEventListener('wheel', e => {
                e.preventDefault();
                apply(state.dsp[key] + (e.deltaY < 0 ? 1 : -1) * sp * (e.shiftKey ? 1 : 2));
            }, { passive: false });
            el.addEventListener('dblclick', () => apply(df));
        }

        window.toggleStemMute = id => {
            const st = state.stemMixer[id];
            if (!st) return;
            st.mute = !st.mute;
            commitStemMixer(id, 'mute');
            renderApp();
        };

        window.toggleStemSolo = id => {
            const st = state.stemMixer[id];
            if (!st) return;
            st.solo = !st.solo;
            commitStemMixer(id, 'solo');
            renderApp();
        };

        window.updateStemGain = (id, db) => {
            const st = state.stemMixer[id];
            if (!st) return;
            setStemGain(id, db);
        };

        window.resetStemMixer = () => {
            STEM_DEFS.forEach(s => { state.stemMixer[s.id] = { gainDb: 0, mute: false, solo: false, energy: 0 }; });
            commitStemMixer('all', 'reset');
            showToast('รีเซ็ตค่าเป้าหมาย 4-Stem เป็น 0.0 dB ทั้งหมดแล้ว');
            renderApp();
        };

        /* NEURAL INSIGHT stability layer: hysteresis, hold time, throttled text, ratcheted height */
        const HX_NI = { cur: null, key: '', branchT: 0, textT: 0, text: '', hold: {} };
        const hxNiHy = (id, v, on, off) => { const r = HX_NI.hold[id] ? v > off : v > on; HX_NI.hold[id] = r; return r; };
        const hxNiKey = ins => ins.severity + '|' + (ins.action ? ins.action.param : '');
        function hxNiBadgeState(sev) {
            return sev === 'stale' ? { cls: 'hx-ni-badge is-stale', text: 'STALE LOCK' }
                 : sev === 'idle'  ? { cls: 'hx-ni-badge is-idle',  text: 'STANDBY' }
                 :                   { cls: 'hx-ni-badge',          text: 'LIVE' };
        }
        function hxNiSync(ins) {
            const now = performance.now();
            HX_NI.cur = ins; HX_NI.key = hxNiKey(ins); HX_NI.branchT = now; HX_NI.textT = now; HX_NI.text = ins.summary;
        }
        function hxNeuralInsightActionHtml(ins) {
            if (!ins.action) return '';
            return `<button onclick="applyNeuralInsightAction('${ins.action.param}', ${ins.action.value}, '${ins.action.btnLabel}')" class="px-3 py-1.5 aura-ctrl aura-accent-pill tnum micro-label font-semibold shrink-0">${ins.action.btnLabel}</button>`;
        }
        function hxNeuralInsightTick() {
            const textEl = document.getElementById('quick-neural-insight-text');
            if (!textEl) { HX_NI.cur = null; return; }
            const now = performance.now();
            const raw = evaluateNeuralInsight();
            if (!HX_NI.cur) { hxNiSync(raw); return; }
            const key = hxNiKey(raw);
            if (key !== HX_NI.key) {
                const urgent = raw.severity === 'stale' || raw.severity === 'idle' ||
                               HX_NI.cur.severity === 'stale' || HX_NI.cur.severity === 'idle';
                if (!urgent && now - HX_NI.branchT < 1500) return; // hold current advice steady, no flip-flop
                hxNiSync(raw);
                const stale = raw.severity === 'stale';
                const badge = document.getElementById('quick-neural-insight-badge');
                if (badge) {
                    const bs = hxNiBadgeState(raw.severity);
                    badge.className = bs.cls;
                    badge.textContent = bs.text;
                }
                const slot = document.getElementById('quick-neural-insight-action');
                if (slot) slot.innerHTML = hxNeuralInsightActionHtml(raw);
                textEl.textContent = raw.summary;
                return;
            }
            if (now - HX_NI.textT < 500 || raw.summary === HX_NI.text) return; // numbers refresh at ~2 Hz, not 60 Hz
            HX_NI.text = raw.summary; HX_NI.textT = now;
            textEl.textContent = raw.summary;
        }

        function evaluateNeuralInsight() {
            const m = state.neural.metrics;
            if (!state.isPlaying) HX_NI.hold = {};
            if (!state.isPlaying) {
                return { severity: 'idle', summary: 'รอรับสัญญาณเสียง — กดเล่นแทร็กหรือเปิดเสียงทดสอบเพื่อให้ Neural Observer วิเคราะห์แบบเรียลไทม์', action: null };
            }
            if (HANACX_BRIDGE.isStale || state.neural.outOfSyncSim) {
                return { severity: 'stale', summary: `ล็อกคำแนะนำชั่วคราว (STALE / PAUSED) — ข้อมูลจาก Neural Worker ล่าช้าเกิน ${HANACX_BRIDGE.staleThresholdMs}ms`, action: null };
            }
            if (hxNiHy('sib', m.noiseAttention, 50, 44) && state.dsp.deEsserDepth < 4.5) {
                return { severity: 'warn', summary: `ตรวจพบเสียงซิบิลแลนซ์สูง (Sibilance ${Math.round(m.noiseAttention)}%) — แนะนำเปิด De-esser 5.0 dB`, action: { param: 'deEsserDepth', value: 5.0, btnLabel: 'เปิด De-esser 5.0 dB' } };
            }
            if (hxNiHy('mud', m.temporalPersistence, 66, 60) && state.dsp.mudCut < 2.5) {
                return { severity: 'warn', summary: `ตรวจพบย่าน Low-Mid หนาแน่น (Persistence ${Math.round(m.temporalPersistence)}%) — แนะนำเพิ่ม Mud Cut 3.0 dB`, action: { param: 'mudCut', value: 3.0, btnLabel: 'ใช้ Mud Cut 3.0 dB' } };
            }
            if (hxNiHy('tonal', m.tonalAttention, 44, 38) && state.dsp.clarity < 3.0) {
                return { severity: 'info', summary: `เสียงร้องอยู่กลางมิกซ์ (Tonal ${Math.round(m.tonalAttention)}%) — แนะนำเพิ่ม Vocal Clarity +3.5 dB`, action: { param: 'clarity', value: 3.5, btnLabel: 'เพิ่ม Clarity +3.5 dB' } };
            }
            return { severity: 'ok', summary: `สมดุลสเปกตรัมและไดนามิกอยู่ในเกณฑ์ดี (Evidence ${Math.round(m.evidenceStrength)}%) — ไม่พบเสียงเสียดหู`, action: null };
        }

        window.applyNeuralInsightAction = (param, value, label) => {
            if (HANACX_BRIDGE.isStale || state.neural.outOfSyncSim) {
                return showToast('STALE LOCK: ปฏิเสธคำแนะนำเก่าเนื่องจาก Neural Worker ล่าช้าเกิน 50ms');
            }
            updateDspParam(param, value);
            if (param === 'deEsserDepth') updateDspParam('deEsserOn', true);
            showToast(`Neural Assist: ${label}`);
            renderApp();
        };

        /* ----------------------------------------------------------------------
 M. UNIFIED SOUND LAB RENDERERS (BRIDGE + 4-STEM + TRUE PEQ + GR METER)
 ---------------------------------------------------------------------- */
        window.hxScope = false;

        const sb0 = statusBadgeHtml;
        statusBadgeHtml = k => (k === 'connected' && !(state.currentTab === 'settings' && state.settingsSubPage === 'matrix')) ? '' : sb0(k);

        const origRenderSoundLabTab = renderSoundLabTab;
        renderSoundLabTab = () => {
            const baseHtml = origRenderSoundLabTab();
            const isFault = state.dsp.autoBypassTriggered;
            const isStale = HANACX_BRIDGE.isStale || state.neural.outOfSyncSim;
            const anySolo = Object.values(state.stemMixer).some(s => s.solo);

            const stemOpen = (() => { try { return localStorage.getItem('hx-stem-open') === '1'; } catch (_) { return false; } })();
            const topHardwareBar = `
                <!-- Unified Bridge Adapter & Fault Recovery Banner -->
                <div class="aura-card hx-nofold p-3.5 flex flex-col gap-2.5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex items-center gap-2 min-w-0">
                            <span class="w-2 h-2 rounded-full shrink-0" style="background-color: ${isFault ? '#ef4444' : 'var(--accent)'};"></span>
                            <span class="tnum micro-label font-bold tracking-wider uppercase truncate">BRIDGE // ${HANACX_BRIDGE.mode.toUpperCase()}</span>
                            <span id="bridge-hb-badge" class="tnum micro-label px-2 py-0.5 aura-ctrl font-semibold ${isStale ? 'bg-amber-500/20 text-amber-300' : 'aura-subsurface'}">
                                ${isStale ? 'STALE / PAUSED' : `HB ${HANACX_BRIDGE.heartbeatDeltaMs.toFixed(1)}ms`}
                            </span>
                        </div>

                        <div class="flex items-center gap-1">
                            ${[
                                { id: 'demo', label: 'Web Demo' },
                                { id: 'wasm', label: 'WASM Worker' },
                                { id: 'native', label: 'Android Oboe' }
                            ].map(ad => `
                                <button onclick="HANACX_BRIDGE.setAdapter('${ad.id}')" class="px-2 py-1 aura-ctrl tnum micro-label font-semibold ${HANACX_BRIDGE.mode === ad.id ? 'aura-accent-pill' : 'aura-subsurface'}">
                                    ${ad.label}
                                </button>
                            `).join('')}
                        </div>
                    </div>

                    ${isFault ? `
                        <div class="p-3 aura-subsurface border border-red-500/45 flex flex-wrap items-center justify-between gap-2">
                            <div class="min-w-0">
                                <span class="tnum micro-label font-bold text-red-400 block">AUTO-BYPASS PROTECTION TRIGGERED</span>
                                <span class="tnum micro-label text-red-300/90 block truncate">${HANACX_BRIDGE.faultReason || 'DSP Process Failure Detected'}</span>
                            </div>
                            <button onclick="HANACX_BRIDGE.rearmDsp()" class="px-3.5 py-1.5 aura-ctrl bg-red-500 text-white tnum micro-label font-bold shrink-0">
                                Re-arm DSP
                            </button>
                        </div>
                    ` : ''}
                </div>

                <!-- 4-Stem Live Mixer: compact per-stem gain + Mute/Solo controls -->
                <div class="aura-card hx-nofold hx-sxcard p-3 flex flex-col gap-2.5">
                    <div id="hx-stem-head" role="button" tabindex="0" aria-expanded="${stemOpen}" aria-controls="hx-stem-body" onclick="hxToggleStem()" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();hxToggleStem()}" class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex flex-wrap items-center gap-2 min-w-0">
                            <span class="tnum micro-label font-bold tracking-wider uppercase">4-STEM</span>
                            <span id="hx-stem-engine-status" class="tnum micro-label px-2 py-1 rounded aura-subsurface text-emerald-300">${stemEngineStatusText()}</span>
                        </div>
                        <span class="tnum micro-label" style="color:var(--text-muted)">${bsT('เกน • M • S','GAIN • M • S','ゲイン • M • S')}</span>
                    </div>
                    <button type="button" id="hx-stem-reset" onclick="resetStemMixer()" aria-label="${bsT('รีเซ็ตทั้ง 4 สเต็มเป็นค่าเริ่มต้น','Reset all 4 stems to default','4ステムをすべて初期値に戻す')}" title="${bsT('รีเซ็ตเป็นค่าเริ่มต้น (0 dB, ไม่มิวต์, ไม่โซโล่)','Reset to default (0 dB, unmuted, no solo)','初期値に戻す（0 dB・ミュート/ソロ解除）')}"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg></button>
                    <div id="hx-stem-body" ${stemOpen ? '' : 'hidden'} class="hx-sx">
                        ${STEM_DEFS.map(stem => {
                            const st = state.stemMixer[stem.id];
                            const nm = stemLabel(stem.id);
                            const gainLabel = `${st.gainDb >= 0 ? '+' : ''}${Number(st.gainDb).toFixed(1)} dB`;
                            const hue = ({ vocals: '#5eead4', drums: '#a78bfa', bass: '#60a5fa', other: '#f472b6' })[stem.id] || '#5eead4';
                            const pct = (((Math.max(-12, Math.min(6, Number(st.gainDb) || 0)) + 12) / 18) * 100).toFixed(1);
                            return `
                                <div class="hx-sx-card ${isStemAudible(stem.id) ? '' : 'is-silent'}" data-stem="${stem.id}" style="--hue:${hue};--p:${pct}%">
                                    <div class="hx-sx-top">
                                        <span class="hx-sx-id"><span class="hx-sx-dot"></span><span class="hx-sx-name"><b>${nm}</b><i id="hx-stem-band-${stem.id}">${stemBandLabel(stem.id)}</i></span></span>
                                        <span class="hx-sx-read"><b id="hx-stem-gain-${stem.id}">${gainLabel}</b><i id="hx-stem-ratio-${stem.id}" title="${bsT('อัตราขยายแอมพลิจูดเชิงเส้น','Linear amplitude gain','リニア振幅ゲイン')}">${getStemAmplitudeRatio(stem.id).toFixed(3)}×</i></span>
                                    </div>
                                    <div class="hx-sx-row">
                                        <button type="button" class="hx-sx-step" onclick="adjustStemGain('${stem.id}', -1)" aria-label="${bsT('ลดเสียง '+nm,'Lower '+nm,nm+' を下げる')}" title="${bsT('ลด 1 dB','−1 dB','−1 dB')}">−</button>
                                        <input class="hx-sx-range" type="range" min="-12" max="6" step="0.5" value="${Number(st.gainDb)}" oninput="previewStemGain('${stem.id}', this.value)" onchange="setStemGain('${stem.id}', this.value)" aria-label="${bsT('ระดับเสียง '+nm,nm+' level',nm+' のレベル')}" title="${bsT('ดับเบิลคลิกเพื่อรีเซ็ต 0 dB','Double-click to reset to 0 dB','ダブルクリックで 0 dB に戻す')}">
                                        <button type="button" class="hx-sx-step" onclick="adjustStemGain('${stem.id}', 1)" aria-label="${bsT('เพิ่มเสียง '+nm,'Raise '+nm,nm+' を上げる')}" title="${bsT('เพิ่ม 1 dB','+1 dB','+1 dB')}">+</button>
                                        <button type="button" data-act="mute" aria-pressed="${!!st.mute}" onclick="toggleStemMute('${stem.id}')" title="${bsT('มิวต์ '+nm,'Mute '+nm,nm+' をミュート')}" class="hx-sx-btn hx-sx-m ${st.mute ? 'is-active' : ''}">M</button>
                                        <button type="button" data-act="solo" aria-pressed="${!!st.solo}" onclick="toggleStemSolo('${stem.id}')" title="${bsT('โซโล่ '+nm,'Solo '+nm,nm+' をソロ')}" class="hx-sx-btn hx-sx-s ${st.solo ? 'is-active' : ''}">S</button>
                                    </div>
                                </div>`;
                        }).join('')}
                    </div>
                </div>
            `;

            return topHardwareBar + baseHtml;
        };

        renderQuickLabView = () => {
            const insight = evaluateNeuralInsight();
            hxNiSync(insight);
            const preDb = state.dsp.autoPreampDb;
            const presets = Object.keys(SOUND_LAB_PRESETS).map(n => {
                const on = state.activePreset === n;
                return `<div class="relative">
                    <button onclick="applySoundLabPreset('${n}')" class="w-full p-2.5 aura-ctrl text-left transition-all ${on ? 'aura-card-active font-semibold border' : 'aura-subsurface opacity-85 hover:opacity-100'}" style="${on ? 'border-color:var(--accent)' : ''}">
                        <span class="text-xs block truncate pr-4">${n}</span>
                    </button>
                    ${userPresets[n] ? `<button onclick="hxDelPreset('${n}')" class="absolute top-1.5 right-2 text-xs opacity-65 hover:opacity-100" title="ลบพรีเซ็ต">×</button>` : ''}
                </div>`;
            }).join('');

            return `<div class="flex flex-col gap-4">
                <!-- Neural Observer Plain-Language Insight Card -->
                <div class="aura-card hx-ni-card">
                    <div class="hx-ni-head">
                        <span class="hx-ni-title font-semibold">Neural Insight · คำแนะนำเสียง</span>
                        <span id="quick-neural-insight-badge" class="${hxNiBadgeState(insight.severity).cls}">${hxNiBadgeState(insight.severity).text}</span>
                        <span class="hx-ni-hint">แตะเพื่อเปิด</span>
                    </div>
                    <div class="hx-ni-body">
                        <p id="quick-neural-insight-text" class="hx-neural-copy">${insight.summary}</p>
                        <div id="quick-neural-insight-action">${hxNeuralInsightActionHtml(insight)}</div>
                    </div>
                </div>

                <!-- Interactive True PEQ Graph + Auto-Preamp GR Bar + Mobile Scroll-Lock -->
                <div class="aura-card p-4 flex flex-col gap-2.5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex items-center gap-2">
                            <span class="text-xs font-semibold">True PEQ Response <span class="font-normal hidden sm:inline" style="color:var(--text-muted)">${state.graphLocked ? '· ล็อคอยู่ แตะไม่ทำงาน' : '· ลากที่จุดได้อิสระ'}</span></span>
                            <span id="auto-preamp-badge" class="tnum micro-label px-2 py-0.5 aura-ctrl font-semibold ${preDb < -0.1 ? 'bg-amber-500/20 text-amber-300 border border-amber-500/35' : 'aura-subsurface'}">
                                Preamp: ${preDb.toFixed(1)} dB
                            </span>
                        </div>
                        <div class="flex items-center gap-1.5">
                            <button onclick="toggleScrollLock()" aria-pressed="${state.graphLocked}" class="px-2.5 py-1 aura-ctrl tnum micro-label font-semibold flex items-center gap-1 ${state.graphLocked ? 'aura-accent-pill' : 'aura-subsurface'}" title="ล็อคกราฟ: กันมือไปโดนกราฟแล้วค่า EQ เปลี่ยนโดยไม่ตั้งใจ (แตะ ลาก ดับเบิลแตะ และล้อเมาส์)">
                                <i data-lucide="${state.graphLocked ? 'lock' : 'unlock'}" class="w-3 h-3"></i>
                                <span>${state.graphLocked ? 'ล็อคกราฟ: ON' : 'ล็อคกราฟ: OFF'}</span>
                            </button>
                            <button onclick="openBottomSheet()" class="px-2.5 py-1 aura-ctrl aura-subsurface tnum micro-label font-semibold">
                                จูนละเอียด
                            </button>
                        </div>
                    </div>

                    <!-- Orange/Red Gain Reduction (GR) Live Strip -->
                    <div class="flex items-center gap-2 px-0.5">
                        <span class="tnum micro-label shrink-0" style="color: var(--text-muted);">GR GUARD</span>
                        <div class="flex-1 h-1.5 rounded-full overflow-hidden" style="background: var(--border-hairline);">
                            <div id="graph-gr-bar" class="h-full transition-all duration-75" style="width: ${Math.min(100, (Math.abs(preDb) / 18) * 100)}%; background: ${Math.abs(preDb) > 6 ? '#ef4444' : '#f59e0b'};"></div>
                        </div>
                        <span id="graph-gr-text" class="tnum micro-label font-semibold text-amber-400 shrink-0">${preDb.toFixed(1)} dB</span>
                    </div>

                    <div class="w-full h-[185px] aura-subsurface overflow-hidden relative" style="background:var(--canvas-bg);border-color:var(--border-strong)">
                        <canvas id="lab-spectrum-canvas" class="w-full h-full block"></canvas>
                        <div id="eq-drag-hud" class="hidden absolute top-2.5 left-2.5 px-2.5 py-1 aura-ctrl aura-accent-pill tnum micro-label font-semibold pointer-events-none shadow-lg"></div>
                    </div>
                </div>

                <!-- Analog Needle VU Meter + Loudness-Matched A/B + AutoEQ -->
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div class="aura-card p-3">
                        <div class="h-[118px] aura-subsurface overflow-hidden" style="background:var(--canvas-bg)">
                            <canvas id="hx-vu" class="w-full h-full block"></canvas>
                        </div>
                    </div>
                    <div class="aura-card p-3 flex flex-col gap-2 justify-center">
                        <button id="hx-ab" class="w-full py-2.5 aura-ctrl aura-accent-pill tnum micro-label font-semibold" style="touch-action:none">
                            กดค้าง = ฟังต้นฉบับ (A/B)
                        </button>
                        <button onclick="state.abLoudnessMatch=!state.abLoudnessMatch; renderApp();" class="w-full py-1.5 aura-ctrl tnum micro-label font-semibold ${state.abLoudnessMatch ? 'aura-accent-soft' : 'aura-subsurface opacity-70'}">
                            A/B Gain-Match: ${state.abLoudnessMatch ? 'SAFE CUT ONLY' : 'OFF'}
                        </button>
                        <div class="grid grid-cols-2 gap-1.5">
                            <button onclick="window.hxScope=!window.hxScope;this.classList.toggle('aura-accent-soft')" class="py-1.5 aura-ctrl aura-subsurface tnum micro-label font-semibold ${window.hxScope ? 'aura-accent-soft' : ''}">
                                Scope
                            </button>
                            <button onclick="openPresetJsonModal()" class="py-1.5 aura-ctrl aura-subsurface tnum micro-label font-semibold">
                                AutoEQ / DAC
                            </button>
                        </div>
                    </div>
                </div>

                <!-- Presets -->
                <div class="aura-card hx-nofold p-4 flex flex-col gap-2.5">
                    <div class="flex items-center justify-between gap-2">
                        ${window.hxPHead ? window.hxPHead() : '<span class="text-xs font-semibold">Presets</span>'}
                        <button onclick="hxSavePreset()" class="px-2.5 py-1 aura-ctrl aura-subsurface tnum micro-label font-semibold">+ บันทึกค่าปัจจุบัน</button>
                    </div>
                    ${window.hxPresetPanel ? window.hxPresetPanel() : `<div class="grid grid-cols-2 sm:grid-cols-3 gap-2">${presets}</div>`}
                </div>

                <!-- 4 Tactile SVG Rotary Knobs -->
                <div class="hx-nofold grid grid-cols-2 sm:grid-cols-4 gap-3">
                    ${knobHtml('Bass', 'bass', -12, 12, 0.5, 0, 'db', state.dsp.bassFreq + ' Hz', 'connected')}
                    ${knobHtml('Vocal Clarity', 'clarity', 0, 9, 0.5, 0, 'up', '2.8 kHz', 'connected')}
                    ${knobHtml('Stereo Width', 'width', 0, 200, 2, 100, 'pct', 'M/S', 'hidden')}
                    ${knobHtml('Room Mix', 'roomMix', 0, 100, 1, 0, 'pct', 'Hall IR', 'hidden')}
                </div>
            </div>`;
        };

        // True Parametric EQ Editor in Tone & EQ Sub-Tab
        renderProToneSection = d => {
            const revType = { peaking: 'PK', lowshelf: 'LS', highshelf: 'HS', lowpass: 'LP', highpass: 'HP' };
            return `
                <div class="flex flex-col gap-4">
                    <!-- Core Tone Shelves -->
                    <div class="aura-card p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium">Bass Gain</span>
                                <span id="val-pro-bass" class="tnum font-semibold">${fmtSignedDb(d.bass)}</span>
                            </div>
                            <input type="range" min="-12" max="12" step="0.5" value="${d.bass}" oninput="updateDspParam('bass', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium">Bass Frequency (40–250 Hz)</span>
                                <span id="val-pro-bassFreq" class="tnum font-semibold">${d.bassFreq} Hz</span>
                            </div>
                            <input type="range" min="40" max="250" step="5" value="${d.bassFreq}" oninput="updateDspParam('bassFreq', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium">Mid (1 kHz)</span>
                                <span id="val-pro-mid" class="tnum font-semibold">${fmtSignedDb(d.mid)}</span>
                            </div>
                            <input type="range" min="-12" max="12" step="0.5" value="${d.mid}" oninput="updateDspParam('mid', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium">Treble (10 kHz)</span>
                                <span id="val-pro-treble" class="tnum font-semibold">${fmtSignedDb(d.treble)}</span>
                            </div>
                            <input type="range" min="-12" max="12" step="0.5" value="${d.treble}" oninput="updateDspParam('treble', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium">Mud Cut (280 Hz)</span>
                                <span id="val-pro-mudCut" class="tnum font-semibold">-${d.mudCut.toFixed(1)} dB</span>
                            </div>
                            <input type="range" min="0" max="6" step="0.2" value="${d.mudCut}" oninput="updateDspParam('mudCut', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex items-center justify-between p-3 aura-subsurface">
                            <div>
                                <span class="text-xs font-semibold block">Auto-Preamp Clipping Guard</span>
                                <span class="tnum micro-label" style="color: var(--text-secondary);">ชดเชย ${d.autoPreampDb.toFixed(1)} dB ก่อนชน Limiter</span>
                            </div>
                            <button onclick="updateDspParam('autoPreampGuard', !state.dsp.autoPreampGuard); renderApp();" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${d.autoPreampGuard ? 'aura-accent-pill' : 'aura-card'}">
                                ${d.autoPreampGuard ? 'ON' : 'OFF'}
                            </button>
                        </div>
                    </div>

                    <!-- True 12-Point Parametric EQ (PEQ) Rack -->
                    <div class="aura-card p-5 flex flex-col gap-3.5">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <span class="text-xs font-semibold block">True Parametric EQ (PEQ) · สูงสุด 32 จุด หรือโหมด 1/3 octave 31 ย่าน</span>
                                <span class="micro-label" style="color: var(--text-secondary);">รองรับการนำเข้า AutoEQ แบบไม่ปัดความถี่ และส่งออกเข้า USB DAC PEQ</span>
                            </div>
                            <div class="flex items-center gap-1.5">
                                <button onclick="addPeqBand()" class="px-2.5 py-1 aura-ctrl aura-accent-pill tnum micro-label font-semibold">+ เพิ่มจุด PEQ</button>
                                <button onclick="importAutoEq()" class="px-2.5 py-1 aura-ctrl aura-subsurface tnum micro-label font-semibold">นำเข้า AutoEq</button>
                                <button onclick="setEqResolution('third')" aria-pressed="${isThirdOct()}" class="px-2.5 py-1 aura-ctrl tnum micro-label font-semibold ${isThirdOct() ? 'aura-accent-pill' : 'aura-subsurface'}">1/3 Oct · 31</button>
                                ${isThirdOct() ? `<button onclick="setEqResolution('classic')" class="px-2.5 py-1 aura-ctrl aura-subsurface tnum micro-label">จุดอิสระ</button>` : ''}
                                <button onclick="resetEq10Bands()" class="px-2.5 py-1 aura-ctrl aura-subsurface tnum micro-label">Flat</button>
                            </div>
                        </div>

                        <div class="w-full h-[145px] aura-subsurface overflow-hidden relative" style="background: var(--canvas-bg);">
                            <canvas id="lab-spectrum-canvas" class="w-full h-full block"></canvas>
                            <div id="eq-drag-hud" class="hidden absolute top-2 left-2 px-2 py-0.5 aura-ctrl aura-accent-pill tnum micro-label font-semibold pointer-events-none"></div>
                        </div>

                        <div id="peq-meas-readout" class="tnum micro-label" style="color: var(--text-secondary);" aria-live="off">วัดจริง: เล่นเพลงเพื่อวัดค่าแต่ละย่าน (หลังชดเชยระดับรวมแล้ว)</div>

                        <div class="flex flex-col gap-2">
                            ${isThirdOct() ? thirdOctStrip() : d.peqBands.map((b, idx) => `
                                <div class="p-2.5 ${idx === state.selectedPeqIndex ? 'aura-card-active' : 'aura-subsurface'} flex flex-wrap items-center justify-between gap-2">
                                    <div class="flex items-center gap-1.5">
                                        <button onclick="updatePeqBandField(${idx}, 'enabled', ${!b.enabled}); renderApp();" class="w-7 h-7 aura-ctrl tnum micro-label font-bold ${b.enabled ? 'aura-accent-pill' : 'aura-card opacity-55'}">
                                            #${idx + 1}
                                        </button>
                                        <select onchange="updatePeqBandField(${idx}, 'type', this.value); renderApp();" class="px-2 py-1 aura-card tnum micro-label font-semibold outline-none">
                                            ${['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass'].map(tp => `
                                                <option value="${tp}" ${b.type === tp ? 'selected' : ''}>${revType[tp]}</option>
                                            `).join('')}
                                        </select>
                                    </div>

                                    <!-- Fc Input -->
                                    <div class="flex items-center gap-1 tnum micro-label">
                                        <span style="color: var(--text-muted);">Fc</span>
                                        <input type="number" min="20" max="20000" step="1" value="${b.fc}" onchange="updatePeqBandField(${idx}, 'fc', this.value)" class="w-16 px-2 py-1 aura-card tnum micro-label font-semibold outline-none text-right">
                                        <span style="color: var(--text-muted);">Hz</span>
                                    </div>

                                    <!-- Gain Slider -->
                                    <div class="flex items-center gap-1.5 flex-1 min-w-[120px]">
                                        <input type="range" min="-15" max="15" step="0.1" value="${b.gain}" oninput="updatePeqBandField(${idx}, 'gain', this.value)" class="hx-slider flex-1">
                                        <span id="peq-gain-lbl-${idx}" class="tnum micro-label font-semibold w-14 text-right">${b.gain >= 0 ? '+' : ''}${b.gain.toFixed(1)} dB</span>
                                    </div>

                                    <!-- Q Input & Delete -->
                                    <div class="flex items-center gap-1.5 tnum micro-label">
                                        <span style="color: var(--text-muted);">Q</span>
                                        <input type="number" min="0.2" max="12" step="0.05" value="${b.q}" onchange="updatePeqBandField(${idx}, 'q', this.value)" class="w-14 px-1.5 py-1 aura-card tnum micro-label font-semibold outline-none text-right">
                                        <button onclick="openBottomSheet(${idx})" class="p-1.5 aura-ctrl aura-card" title="จูนละเอียดใน Bottom Sheet">
                                            <i data-lucide="sliders-horizontal" class="w-3 h-3"></i>
                                        </button>
                                        <button onclick="removePeqBand(${idx})" class="p-1.5 aura-ctrl aura-card text-red-400" title="ลบจุดนี้">
                                            <i data-lucide="trash-2" class="w-3 h-3"></i>
                                        </button>
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                </div>
            `;
        };

        const origRenderNeuralMonitor = renderNeuralMonitorView;
        renderNeuralMonitorView = () => {
            const base = origRenderNeuralMonitor();
            const insight = evaluateNeuralInsight();
            const isStale = HANACX_BRIDGE.isStale || state.neural.outOfSyncSim;
            const cmds = HANACX_BRIDGE.getRecentCommands().slice(0, 5);

            return base + `
                <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                    <div class="aura-card p-5 flex flex-col gap-3">
                        <div class="flex items-center justify-between gap-2">
                            <div>
                                <h3 class="text-xs font-semibold">Neural Insight &amp; 50ms Stale-Data Lock</h3>
                                <p class="micro-label mt-0.5" style="color: var(--text-secondary);">ล็อกคำแนะนำอัตโนมัติหาก Worker ตอบสนองช้ากว่า 50ms</p>
                            </div>
                            <span class="tnum micro-label px-2 py-0.5 aura-ctrl font-bold ${isStale ? 'bg-amber-500/25 text-amber-300' : 'aura-accent-soft'}">
                                ${isStale ? 'STALE / PAUSED' : `${HANACX_BRIDGE.heartbeatDeltaMs.toFixed(1)} ms`}
                            </span>
                        </div>
                        <div class="p-3.5 aura-subsurface flex flex-col gap-2">
                            <p class="text-xs font-medium leading-relaxed">${insight.summary}</p>
                            ${insight.action ? `
                                <div class="flex justify-end">
                                    <button onclick="applyNeuralInsightAction('${insight.action.param}', ${insight.action.value}, '${insight.action.btnLabel}')" ${isStale ? 'disabled' : ''} class="px-3 py-1.5 aura-ctrl aura-accent-pill tnum micro-label font-semibold disabled:opacity-40">
                                        ${isStale ? 'Locked (>50ms)' : insight.action.btnLabel}
                                    </button>
                                </div>
                            ` : ''}
                        </div>
                        <button onclick="HANACX_BRIDGE.simWorkerDelayMs = HANACX_BRIDGE.simWorkerDelayMs > 0 ? 0 : 68; renderApp();" class="py-2 aura-ctrl aura-subsurface tnum micro-label font-semibold">
                            ${HANACX_BRIDGE.simWorkerDelayMs > 0 ? 'Clear Neural Delay (68ms)' : 'Sim Neural Delay (>50ms)'}
                        </button>
                    </div>

                    <div class="aura-card p-5 flex flex-col gap-3">
                        <div class="flex items-center justify-between gap-2">
                            <div>
                                <h3 class="text-xs font-semibold">Fault Simulator &amp; Bridge Log</h3>
                                <p class="micro-label mt-0.5" style="color: var(--text-secondary);">จำลอง Process Failure และตรวจสอบ Float32 Vector</p>
                            </div>
                            <span class="tnum micro-label px-2 py-0.5 aura-ctrl aura-subsurface font-semibold">Vec[${HANACX_BRIDGE.getFloat32ParamVector().length}]</span>
                        </div>
                        <div class="grid grid-cols-3 gap-1.5">
                            <button onclick="HANACX_BRIDGE.simulateFault('WORKER_TIMEOUT')" class="py-2 px-2 aura-ctrl aura-subsurface tnum micro-label font-semibold text-amber-300">Sim Timeout</button>
                            <button onclick="HANACX_BRIDGE.simulateFault('BUFFER_UNDERRUN')" class="py-2 px-2 aura-ctrl aura-subsurface tnum micro-label font-semibold text-red-400">Sim Underrun</button>
                            <button onclick="HANACX_BRIDGE.rearmDsp()" class="py-2 px-2 aura-ctrl aura-accent-pill tnum micro-label font-bold">Re-arm DSP</button>
                        </div>
                        <div class="p-2.5 aura-subsurface tnum micro-label flex flex-col gap-1 max-h-24 overflow-y-auto custom-scrollbar">
                            ${cmds.length === 0
                                ? `<span style="color: var(--text-muted);">ยังไม่มีคำสั่ง Bridge — ลองปรับ PEQ หรือปุ่มควบคุม</span>`
                                : cmds.map(c => `<div class="truncate" style="color: var(--text-secondary);">[${c.mode.toUpperCase()}] <strong>${c.cmd}</strong> ${JSON.stringify(c.payload)}</div>`).join('')
                            }
                        </div>
                    </div>
                </div>
            `;
        };

        // Add OLED Burn-in Guard Toggle in Visuals Settings
        const origRenderVisuals = renderSettingsVisualsPanel;
        renderSettingsVisualsPanel = () => {
            return origRenderVisuals() + `
                <div class="aura-card p-5 flex flex-col gap-4">
                    <div class="flex items-center justify-between gap-3">
                        <div>
                            <span id="oled-sec-t1" class="text-xs font-semibold block">3. OLED Idle Dimming (ระบบถนอมจออัตโนมัติ ${oledFmtSec(state.oledIdleSec)})</span>
                            <span id="oled-sec-t2" class="micro-label" style="color: var(--text-secondary);">หรี่ความสว่างกรอบปุ่มและเส้นกริดในโหมด OLED Pitch Black เมื่อไม่แตะจอเกิน ${oledFmtSec(state.oledIdleSec)} เหลือเฉพาะเส้นสเปกตรัม</span>
                        </div>
                        <button type="button" role="switch" aria-pressed="${state.oledIdleGuard ? 'true' : 'false'}" onclick="toggleOledIdleGuard(this)" class="px-3.5 py-2 aura-ctrl tnum micro-label font-semibold shrink-0 ${state.oledIdleGuard ? 'aura-accent-pill' : 'aura-subsurface'}">
                            ${state.oledIdleGuard ? 'ON (' + state.oledIdleSec + 's)' : 'OFF'}
                        </button>
                    </div>
                    <div class="flex flex-col gap-2">
                        <div class="flex justify-between items-center text-xs"><span class="font-medium">เวลาก่อนหรี่จอ</span><span id="oled-sec-v" class="tnum font-semibold">${oledFmtSec(state.oledIdleSec)}</span></div>
                        <input id="oled-sec-range" type="range" min="5" max="120" step="5" value="${Math.min(120, state.oledIdleSec)}" class="hx-slider w-full" oninput="setOledIdleSec(this.value)" aria-label="เวลาก่อนหรี่จอ (วินาที)">
                        <div class="grid grid-cols-4 gap-2">${[10, 15, 30, 60].map(s => `<button type="button" data-osec="${s}" onclick="setOledIdleSec(${s})" class="py-1.5 aura-ctrl tnum micro-label font-semibold ${state.oledIdleSec === s ? 'aura-accent-pill' : 'aura-subsurface'}">${s}s</button>`).join('')}</div>
                        <span class="micro-label" style="color: var(--text-muted);">ลากได้ 5–120 วินาที · แตะจอเมื่อไรก็ตื่นทันที</span>
                    </div>
                </div>
            `;
        };

        /* ----------------------------------------------------------------------
 N. 2D INTERACTIVE TRUE PEQ CANVAS DRAGGING + EXACT BIQUAD CURVE PLOT
 ---------------------------------------------------------------------- */
        let dragPeqIdx = -1;
        const LOG_MIN = Math.log10(20), LOG_MAX = Math.log10(20000);
        const freqToX = (fc, w) => ((Math.log10(clamp(fc, 20, 20000)) - LOG_MIN) / (LOG_MAX - LOG_MIN)) * w;
        const xToFreq = (x, w) => Math.round(Math.pow(10, LOG_MIN + clamp(x / w, 0, 1) * (LOG_MAX - LOG_MIN)));
        const gainToY = (g, h) => h * 0.5 - (clamp(g, -16, 16) / 16) * (h * 0.40);
        const yToGain = (y, h) => Math.round(((h * 0.5 - y) / (h * 0.40) * 16) * 10) / 10;

        function updatePeqHud(idx) {
            const hud = $('#eq-drag-hud');
            if (!hud) return;
            if (idx < 0 || !state.dsp.peqBands[idx]) {
                hud.classList.add('hidden');
                return;
            }
            const b = state.dsp.peqBands[idx];
            const fStr = b.fc >= 1000 ? `${(b.fc / 1000).toFixed(2)} kHz` : `${b.fc} Hz`;
            hud.textContent = `BAND #${idx + 1} [${b.type.toUpperCase()}] • ${fStr} • ${b.gain >= 0 ? '+' : ''}${b.gain.toFixed(1)} dB • Q ${b.q.toFixed(2)}`;
            hud.classList.remove('hidden');
        }

        function onPeqCanvasMove(e) {
            const c = $('#lab-spectrum-canvas');
            if (!c || dragPeqIdx < 0 || state.graphLocked) return;
            const r = c.getBoundingClientRect();
            const newFc = xToFreq(e.clientX - r.left, r.width);
            const newGain = clamp(yToGain(e.clientY - r.top, r.height), -15, 15);
            if (!isThirdOct()) updatePeqBandField(dragPeqIdx, 'fc', newFc); // 1/3-oct bands keep their ISO centre
            updatePeqBandField(dragPeqIdx, 'gain', newGain);
            updatePeqHud(dragPeqIdx);
        }

        let lastCanvasTapTs = 0;
        document.addEventListener('pointerdown', e => {
            if (e.target.id !== 'lab-spectrum-canvas') return;
            if (state.graphLocked) { dragPeqIdx = -1; return; } // Graph Lock: ignore every touch on the graph
            const r = e.target.getBoundingClientRect();
            const px = e.clientX - r.left;
            const py = e.clientY - r.top;

            // Find nearest PEQ band node within hit radius
            let bestIdx = 0, bestDist = 1e9;
            state.dsp.peqBands.forEach((b, i) => {
                const nx = freqToX(b.fc, r.width);
                const ny = gainToY(b.gain, r.height);
                const dist = Math.hypot(px - nx, py - ny);
                if (dist < bestDist) { bestDist = dist; bestIdx = i; }
            });

            // Smart grab: only start a drag when the touch lands near a node, so swiping elsewhere on the
            // graph scrolls the page normally. "Full-graph mode" (state.scrollLocked) keeps the old behaviour.
            const hitR = e.pointerType === 'mouse' ? 22 : 36;
            if (!state.scrollLocked && bestDist > hitR) { dragPeqIdx = -1; return; }

            dragPeqIdx = bestIdx;
            state.selectedPeqIndex = bestIdx;

            const now = Date.now();
            if (now - lastCanvasTapTs < 300) {
                lastCanvasTapTs = 0;
                dragPeqIdx = -1;
                openBottomSheet(bestIdx);
                return;
            }
            lastCanvasTapTs = now;
            onPeqCanvasMove(e);
        });

        document.addEventListener('pointermove', onPeqCanvasMove);
        // Page scroll is blocked ONLY while a node is held (not for the whole screen).
        document.addEventListener('touchmove', e => {
            if (dragPeqIdx >= 0 && e.cancelable) e.preventDefault();
        }, { passive: false });
        ['pointerup', 'pointercancel'].forEach(ev => document.addEventListener(ev, () => {
            dragPeqIdx = -1;
            updatePeqHud(-1);
        }));

        // Mouse wheel over canvas adjusts Q-Factor of selected PEQ node
        document.addEventListener('wheel', e => {
            if (e.target.id !== 'lab-spectrum-canvas' || state.graphLocked) return; // locked: let the page scroll
            e.preventDefault();
            const idx = clamp(state.selectedPeqIndex, 0, state.dsp.peqBands.length - 1);
            const b = state.dsp.peqBands[idx];
            if (!b) return;
            const step = e.shiftKey ? 0.05 : 0.2;
            updatePeqBandField(idx, 'q', b.q + (e.deltaY < 0 ? step : -step));
            updatePeqHud(idx);
        }, { passive: false });

        drawSpectrumAndCurveCanvas = () => {
            const canvas = $('#lab-spectrum-canvas');
            if (!canvas || canvas.clientWidth === 0) return;
            const dpr = window.devicePixelRatio || 1;
            const w = canvas.clientWidth;
            const h = canvas.clientHeight;
            if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
                canvas.width = Math.round(w * dpr);
                canvas.height = Math.round(h * dpr);
            }

            const ctx = canvas.getContext('2d');
            ctx.save();
            ctx.scale(dpr, dpr);
            ctx.clearRect(0, 0, w, h);

            const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#ffffff';

            // Logarithmic Frequency Grid Lines (50, 100, 250, 500, 1k, 2k, 5k, 10k)
            ctx.strokeStyle = 'rgba(255,255,255,0.07)';
            ctx.lineWidth = 1;
            [0.25, 0.5, 0.75].forEach(ry => {
                ctx.beginPath(); ctx.moveTo(0, h * ry); ctx.lineTo(w, h * ry); ctx.stroke();
            });
            [50, 100, 250, 500, 1000, 2000, 5000, 10000].forEach(gf => {
                const gx = freqToX(gf, w);
                ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
            });

            // live spectrum as a smooth glowing wave, kept inside the plot frame
            const hxRgba = (c, al) => { const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c); if (!m) return c; let x = m[1]; if (x.length === 3) x = x.replace(/./g, '$&$&'); const n = parseInt(x, 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${al})`; };
            const hxSmooth = (p) => { ctx.moveTo(p[0][0], p[0][1]); for (let i = 1; i < p.length - 1; i++) { ctx.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2); } const q = p[p.length - 1]; ctx.lineTo(q[0], q[1]); };
            const specN = Math.max(48, Math.min(120, Math.floor(w / 4)));
            const DB_FLOOR = -100, dbTop = -20;
                const hxGA = (window.__hxGA = window.__hxGA || {});
                const gaCtx = hxAudio.monitorGain && hxAudio.monitorGain.context;
                if (hxAudio.ready && gaCtx && hxGA.ctx !== gaCtx) {
                    hxGA.ctx = gaCtx; hxGA.post = hxGA.pre = null;
                    try {
                        hxGA.post = gaCtx.createAnalyser(); hxGA.pre = gaCtx.createAnalyser();
                        for (const an of [hxGA.post, hxGA.pre]) { an.fftSize = 16384; an.smoothingTimeConstant = 0.55; } // 2.9 Hz/bin @48k (was 8192)
                        hxAudio.monitorGain.connect(hxGA.post); hxAudio.inputGain.connect(hxGA.pre);
                        hxGA.bp = new Float32Array(hxGA.post.frequencyBinCount); hxGA.bi = new Float32Array(hxGA.pre.frequencyBinCount);
                    } catch (e) { hxGA.post = hxGA.pre = null; }
                }
                const liveFft = !!(hxGA.post && hxAudio.ready && state.isPlaying);
                const mkArr = (k, v) => (window[k] && window[k].length === specN) ? window[k] : (window[k] = new Float32Array(specN).fill(v));
                const sw = mkArr('__hxSpecWave', -120), pk = mkArr('__hxSpecPeak', -120), msA = mkArr('__hxMeas', 0);
                let measOk = 0;
                if (liveFft) {
                    // true dBFS (float analyser, ~2.9 Hz/bin) averaged per x-position on the same log-frequency axis as the EQ
                    hxGA.post.getFloatFrequencyData(hxGA.bp); hxGA.pre.getFloatFrequencyData(hxGA.bi);
                    const nb = hxGA.bp.length, nyq = hxGA.ctx.sampleRate / 2;
                    const avg = (buf, lo, hi) => { let pw = 0, cnt = 0; const k1 = Math.min(nb - 1, Math.max(Math.ceil(hi), Math.floor(lo))); for (let k = Math.max(0, Math.floor(lo)); k <= k1; k++) { pw += Math.pow(10, Math.max(-140, buf[k]) / 10); cnt++; } return cnt ? 10 * Math.log10(pw / cnt) : -140; };
                    // per-1/3-octave power-averaged measurement. dB-averaging overweights quiet frames; linear power
                    // averaging of pre and post separately, then one ratio, gives the real per-band change.
                    const M3 = (window.__hxM3 = window.__hxM3 || { pre: new Float64Array(31), post: new Float64Array(31), n: new Uint16Array(31) });
                    const binHz = nyq / nb, EDGE = Math.pow(2, 1 / 6), FMz = THIRD_OCT_FREQS;
                    const bandPow = (buf, lo, hi) => {
                        const a = Math.max(0, lo), c = Math.min(nb - 1, Math.max(hi, a + 1));
                        let pw = 0, ws = 0;
                        for (let k = Math.floor(a); k <= Math.ceil(c) && k < nb; k++) {
                            const wk = Math.min(k + 1, c) - Math.max(k, a); if (wk <= 0) continue;
                            pw += wk * Math.pow(10, Math.max(-140, buf[k]) / 10); ws += wk;
                        }
                        return ws ? pw / ws : 1e-14;
                    };
                    for (let b = 0; b < 31; b++) {
                        const pPre = bandPow(hxGA.bi, FMz[b] / EDGE / binHz, FMz[b] * EDGE / binHz), pPost = bandPow(hxGA.bp, FMz[b] / EDGE / binHz, FMz[b] * EDGE / binHz);
                        if (10 * Math.log10(pPre) > -85 && 10 * Math.log10(pPost) > -95) {
                            if (M3.n[b] === 0) { M3.pre[b] = pPre; M3.post[b] = pPost; }
                            else { M3.pre[b] += (pPre - M3.pre[b]) * 0.03; M3.post[b] += (pPost - M3.post[b]) * 0.03; }
                            if (M3.n[b] < 65535) M3.n[b]++;
                        }
                    }
                    const al = (window.__hxMeas3 = window.__hxMeas3 || { aligned: new Float32Array(31).fill(NaN) });
                    const d31 = new Float32Array(31).fill(NaN); let dS = 0, cS = 0, cN = 0;
                    for (let b = 0; b < 31; b++) if (M3.n[b] >= 20) {
                        d31[b] = 10 * Math.log10(M3.post[b] / M3.pre[b]);
                        if (FMz[b] >= 125 && FMz[b] <= 4000) { dS += d31[b]; cS += evaluateCompositeEqDb(FMz[b]); cN++; }
                    }
                    // Preamp / monitor gain / limiter make a broadband offset; align it to the EQ curve over 125 Hz–4 kHz so the
                    // dashed measured line can be compared directly with the solid EQ curve.
                    if (cN >= 6) { const off = cS / cN - dS / cN; for (let b = 0; b < 31; b++) al.aligned[b] = Number.isFinite(d31[b]) ? d31[b] + off : NaN; }
                    else al.aligned.fill(NaN);
                    for (let i = 0; i < specN; i++) {
                        const bLo = (Math.pow(10, LOG_MIN + ((i - 0.5) / (specN - 1)) * (LOG_MAX - LOG_MIN)) / nyq) * nb;
                        const bHi = (Math.pow(10, LOG_MIN + ((i + 0.5) / (specN - 1)) * (LOG_MAX - LOG_MIN)) / nyq) * nb;
                        const dPost = avg(hxGA.bp, bLo, bHi), dPre = avg(hxGA.bi, bLo, bHi);
                        sw[i] += (dPost - sw[i]) * (dPost > sw[i] ? 0.6 : 0.16);
                        pk[i] = Math.max(sw[i], pk[i] - 0.25);
                        { const mv = hxMeas3At(Math.pow(10, LOG_MIN + (i / (specN - 1)) * (LOG_MAX - LOG_MIN))); if (Number.isFinite(mv)) { msA[i] += (clamp(mv, -16, 16) - msA[i]) * 0.35; measOk++; } }
                    }
                } else { for (let i = 0; i < specN; i++) { sw[i] += (-120 - sw[i]) * 0.14; pk[i] = Math.max(sw[i], pk[i] - 0.8); } if (window.__hxM3) window.__hxM3.n.fill(0); window.__hxMeas3 = null; }
                let specAny = false;
                for (let i = 0; i < specN; i++) { if (sw[i] > DB_FLOOR + 1) { specAny = true; break; } }
                if (specAny) {
                    const top = 8, bot = h - 16;
                    ctx.save(); ctx.beginPath(); ctx.rect(0, top - 2, w, bot - top + 2); ctx.clip();
                    const sp = [], pp = [];
                    for (let i = 0; i < specN; i++) {
                        const sv = (sw[i - 1] ?? sw[i]) * 0.25 + sw[i] * 0.5 + (sw[i + 1] ?? sw[i]) * 0.25;
                        const fq = Math.pow(10, LOG_MIN + (i / (specN - 1)) * (LOG_MAX - LOG_MIN));
                        const eqY = clamp(gainToY(evaluateCompositeEqDb(fq), h), top, bot);
                        const mapY = (v) => bot - clamp((v - DB_FLOOR) / (dbTop - DB_FLOOR), 0, 1) * (bot - eqY);
                        sp.push([i / (specN - 1) * w, mapY(sv)]); pp.push([i / (specN - 1) * w, mapY(pk[i])]);
                    }
                    const sg = ctx.createLinearGradient(0, top, 0, bot); sg.addColorStop(0, hxRgba(accent, 0.2)); sg.addColorStop(1, hxRgba(accent, 0.02));
                ctx.beginPath(); hxSmooth(sp); ctx.lineTo(w, bot); ctx.lineTo(0, bot); ctx.closePath(); ctx.fillStyle = sg; ctx.fill();
                ctx.beginPath(); hxSmooth(sp); ctx.shadowBlur = 0; ctx.strokeStyle = hxRgba(accent, 0.5); ctx.lineWidth = 1.1; ctx.lineJoin = 'round'; ctx.stroke();
                ctx.setLineDash([2, 4]); ctx.strokeStyle = hxRgba(accent, 0.3); ctx.lineWidth = 1; ctx.beginPath(); hxSmooth(pp); ctx.stroke(); ctx.setLineDash([]);
                ctx.restore();
            }

            // Optional Oscilloscope Overlay
            if (window.hxScope && hxAudio.ready && state.isPlaying && hxAudio.timeL) {
                const t = hxAudio.timeL;
                ctx.beginPath();
                for (let i = 0; i < t.length; i++) {
                    const x = i / (t.length - 1) * w;
                    const y = h / 2 + (t[i] - 128) / 128 * h * 0.4;
                    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
                }
                ctx.strokeStyle = accent;
                ctx.globalAlpha = 0.45;
                ctx.lineWidth = 1.25;
                ctx.stroke();
                ctx.globalAlpha = 1;
            }

            // composite EQ response drawn as a glowing wave with a soft fill toward 0 dB
            const eqN = 140, base = h * 0.5, ep = [];
            for (let i = 0; i <= eqN; i++) {
                const f = Math.pow(10, LOG_MIN + (i / eqN) * (LOG_MAX - LOG_MIN));
                ep.push([(i / eqN) * w, clamp(gainToY(evaluateCompositeEqDb(f), h), 3, h - 3)]);
            }
            ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
            const bypOn = !!(state.dsp.bypass || state.dsp.autoBypassTriggered); ctx.globalAlpha = bypOn ? 0.35 : 1;
            const fg = ctx.createLinearGradient(0, 0, 0, h); fg.addColorStop(0, hxRgba(accent, 0.34)); fg.addColorStop(0.5, hxRgba(accent, 0.02)); fg.addColorStop(1, hxRgba(accent, 0.34));
            ctx.beginPath(); hxSmooth(ep); ctx.lineTo(w, base); ctx.lineTo(0, base); ctx.closePath(); ctx.fillStyle = fg; ctx.fill();
            ctx.setLineDash([4, 6]); ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, base); ctx.lineTo(w, base); ctx.stroke(); ctx.setLineDash([]);
            ctx.lineJoin = 'round'; ctx.lineCap = 'round';
            ctx.beginPath(); hxSmooth(ep); ctx.shadowColor = accent; ctx.shadowBlur = 18; ctx.strokeStyle = hxRgba(accent, 0.8); ctx.lineWidth = 3.2; ctx.stroke();
            ctx.shadowBlur = 0; ctx.beginPath(); hxSmooth(ep); ctx.strokeStyle = accent; ctx.lineWidth = 1.3; ctx.stroke(); ctx.globalAlpha = 1;
            if (liveFft && measOk > specN * 0.4) { // measured output-minus-input response: includes dynamics, spatial and limiter
                const mp = []; for (let i = 0; i < specN; i++) mp.push([i / (specN - 1) * w, clamp(gainToY(msA[i], h), 3, h - 3)]);
                ctx.setLineDash([5, 5]); ctx.strokeStyle = hxRgba(accent, 0.6); ctx.lineWidth = 1.2; ctx.beginPath(); hxSmooth(mp); ctx.stroke(); ctx.setLineDash([]);
            }
            ctx.restore();

            // measured 1/3-octave points + readout for the selected band (set vs real)
            {
                const m3 = window.__hxMeas3, rd = document.getElementById('peq-meas-readout');
                if (m3 && liveFft && isThirdOct()) {
                    ctx.strokeStyle = hxRgba(accent, 0.95); ctx.lineWidth = 1.2;
                    THIRD_OCT_FREQS.forEach((f, i) => { const v = m3.aligned[i]; if (!Number.isFinite(v)) return; ctx.beginPath(); ctx.arc(freqToX(f, w), clamp(gainToY(v, h), 3, h - 3), 2.2, 0, Math.PI * 2); ctx.stroke(); });
                }
                if (rd) {
                    const idx = clamp(state.selectedPeqIndex, 0, state.dsp.peqBands.length - 1), b = state.dsp.peqBands[idx];
                    const sg = v => (v >= 0 ? '+' : '') + v.toFixed(1);
                    let txt = 'วัดจริง: เล่นเพลงเพื่อวัดค่าแต่ละย่าน (หลังชดเชยระดับรวมแล้ว)';
                    if (b && liveFft && m3) {
                        const set = evaluateCompositeEqDb(b.fc), v = hxMeas3At(b.fc);
                        const fs = b.fc >= 1000 ? (b.fc / 1000).toFixed(2) + ' kHz' : Math.round(b.fc) + ' Hz';
                        txt = Number.isFinite(v)
                            ? `#${idx + 1} · ${fs} · ตั้ง ${sg(set)} dB · วัดจริง ${sg(v)} dB · ต่าง ${sg(v - set)} dB`
                            : `#${idx + 1} · ${fs} · ตั้ง ${sg(set)} dB · ยังไม่มีเสียงพอในย่านนี้ให้วัด`;
                    }
                    if (rd.textContent !== txt) rd.textContent = txt;
                }
            }

            // Plot Interactive True PEQ Nodes (Up to 12 Points at Exact Log Fc & Gain)
            ctx.font = '10px IBM Plex Mono, monospace';
            ctx.textAlign = 'center';
            state.dsp.peqBands.forEach((b, idx) => {
                const nx = freqToX(b.fc, w);
                const ny = gainToY(b.gain, h);
                const isSel = idx === state.selectedPeqIndex || idx === dragPeqIdx;

                ctx.beginPath();
                ctx.arc(nx, ny, isThirdOct() ? (isSel ? 5.5 : 3) : (isSel ? 7.5 : 5), 0, Math.PI * 2);
                ctx.fillStyle = b.enabled ? accent : 'rgba(140,140,150,0.45)';
                ctx.fill();
                ctx.strokeStyle = isSel ? '#ffffff' : 'rgba(0,0,0,0.75)';
                ctx.lineWidth = isSel ? 2.2 : 1.6;
                ctx.stroke();

                ctx.fillStyle = 'rgba(220,220,230,0.75)';
                if (!isThirdOct() || isSel) ctx.fillText(`${idx + 1}`, clamp(nx, 10, w - 10), ny - 9);
            });

            // Bottom Frequency Scale Labels
            ctx.fillStyle = 'rgba(180,180,195,0.5)';
            [30, 100, 300, 1000, 3000, 10000].forEach(lf => {
                const lx = freqToX(lf, w);
                ctx.fillText(lf >= 1000 ? `${lf / 1000}k` : `${lf}`, clamp(lx, 16, w - 16), h - 5);
            });

            ctx.restore();
        };

        /* ----------------------------------------------------------------------
 O. 60FPS ANALOG NEEDLE VU METER + PHASE CORRELATION (`#hx-vu`)
 ---------------------------------------------------------------------- */
        // Dual analog VU: two needles, Left and Right channels metered independently
        const vuCh = [
            { needle: 0, peakHold: 0, peakHoldDecay: 0, dbfs: -60 },
            { needle: 0, peakHold: 0, peakHoldDecay: 0, dbfs: -60 }
        ];
        let phaseCorr = 1.0;
        (function vuLoop() {
            try {
                const c = $('#hx-vu');
                const tgt = [0, 0];

                if (state.isPlaying && hxAudio.ready && hxAudio.timeL && hxAudio.timeR) {
                    let sL = 0, sR = 0, pkL = 0, pkR = 0, sumLR = 0;
                    const n = hxAudio.timeL.length;
                    for (let i = 0; i < n; i++) {
                        const l = (hxAudio.timeL[i] - 128) / 128;
                        const r = (hxAudio.timeR[i] - 128) / 128;
                        sL += l * l; sR += r * r; sumLR += l * r;
                        if (Math.abs(l) > pkL) pkL = Math.abs(l);
                        if (Math.abs(r) > pkR) pkR = Math.abs(r);
                    }
                    tgt[0] = clamp((20 * Math.log10(Math.sqrt(sL / n) + 1e-5) + 40) / 43, 0, 1);
                    tgt[1] = clamp((20 * Math.log10(Math.sqrt(sR / n) + 1e-5) + 40) / 43, 0, 1);
                    vuCh[0].dbfs = Math.max(-60, 20 * Math.log10(pkL + 1e-5));
                    vuCh[1].dbfs = Math.max(-60, 20 * Math.log10(pkR + 1e-5));
                    const rawCorr = clamp(sumLR / (Math.sqrt(sL * sR) + 1e-6), -1, 1);
                    phaseCorr += (rawCorr - phaseCorr) * 0.15;
                } else {
                    vuCh[0].dbfs = vuCh[1].dbfs = -60;
                    phaseCorr += (1.0 - phaseCorr) * 0.08;
                }

                vuCh.forEach((ch, i) => {
                    ch.needle += (tgt[i] - ch.needle) * (tgt[i] > ch.needle ? 0.35 : 0.08);
                    if (ch.needle >= ch.peakHold) { ch.peakHold = ch.needle; ch.peakHoldDecay = 45; }
                    else if (ch.peakHoldDecay > 0) ch.peakHoldDecay--;
                    else ch.peakHold = Math.max(ch.needle, ch.peakHold - 0.012);
                });

                if (c && c.clientWidth) {
                    const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
                    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
                        c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
                    }
                    const g = c.getContext('2d');
                    g.setTransform(dpr, 0, 0, dpr, 0, 0);
                    g.clearRect(0, 0, w, h);

                    const acc = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#fff';
                    const A = a => (a - 90) * Math.PI / 180;
                    const halfW = w / 2;
                    const R = Math.min(halfW * 0.44, h * 0.62);
                    const cy = h * 0.80;
                    const sweep = 46; // degrees each side of vertical

                    vuCh.forEach((ch, i) => {
                        const cx = halfW * i + halfW / 2;
                        // L dial is mirrored: its loud/red zone sits on the left, R's on the right
                        const dir = i === 0 ? -1 : 1;

                        for (let k = 0; k <= 12; k++) {
                            const a = dir * (-sweep + 2 * sweep * k / 12), hot = k >= 10;
                            g.beginPath();
                            g.moveTo(cx + Math.cos(A(a)) * R * 0.80, cy + Math.sin(A(a)) * R * 0.80);
                            g.lineTo(cx + Math.cos(A(a)) * R, cy + Math.sin(A(a)) * R);
                            g.strokeStyle = hot ? '#e5484d' : 'rgba(175,175,185,0.65)';
                            g.lineWidth = k % 4 === 0 ? 2 : 1;
                            g.stroke();
                        }

                        const pa = dir * (-sweep + 2 * sweep * ch.peakHold);
                        g.beginPath();
                        g.moveTo(cx + Math.cos(A(pa)) * R * 0.76, cy + Math.sin(A(pa)) * R * 0.76);
                        g.lineTo(cx + Math.cos(A(pa)) * R * 1.03, cy + Math.sin(A(pa)) * R * 1.03);
                        g.strokeStyle = ch.peakHold > 0.83 ? '#e5484d' : acc;
                        g.lineWidth = 2;
                        g.stroke();

                        const na = dir * (-sweep + 2 * sweep * ch.needle);
                        g.beginPath();
                        g.moveTo(cx, cy);
                        g.lineTo(cx + Math.cos(A(na)) * R * 0.92, cy + Math.sin(A(na)) * R * 0.92);
                        g.strokeStyle = acc;
                        g.lineWidth = 2.2;
                        g.stroke();

                        g.beginPath(); g.arc(cx, cy, 3.5, 0, Math.PI * 2); g.fillStyle = acc; g.fill();

                        g.fillStyle = 'rgba(195,195,205,0.85)';
                        g.font = '11px IBM Plex Mono, monospace';
                        g.textAlign = 'center';
                        g.fillText(i === 0 ? 'L' : 'R', cx, 15);
                        g.font = '10px IBM Plex Mono, monospace';
                        g.fillText(state.isPlaying ? `${ch.dbfs.toFixed(1)} dBFS` : '-60.0 dBFS', cx, cy + 14);
                    });

                    // divider between the two dials
                    g.strokeStyle = 'rgba(255,255,255,0.08)';
                    g.lineWidth = 1;
                    g.beginPath(); g.moveTo(halfW, 8); g.lineTo(halfW, h - 16); g.stroke();

                    // phase correlation bar
                    const barW = w - 24, barX = 12, barY = h - 8;
                    g.fillStyle = 'rgba(255,255,255,0.12)';
                    g.fillRect(barX, barY, barW, 3);
                    const dotX = barX + ((phaseCorr + 1) / 2) * barW;
                    g.fillStyle = phaseCorr < 0 ? '#e5484d' : acc;
                    g.fillRect(dotX - 4, barY - 1, 8, 5);
                }
            } catch (err) { console.warn('vu', err); }
            requestAnimationFrame(vuLoop);
        })();

        /* ----------------------------------------------------------------------
 P. 60FPS TELEMETRY: GR METER, STEM ENERGY, HEARTBEAT & A/B RMS MATCH
 ---------------------------------------------------------------------- */
        let prevTickTs = performance.now();
        (function unifiedTelemetryLoop() {
            const now = performance.now();
            const dt = now - prevTickTs;
            prevTickTs = now;

            const HB = HANACX_BRIDGE;
            const frameDt = document.hidden ? 16.7 : Math.min(dt, 120);
            const lat = Math.max(frameDt, HB.simWorkerDelayMs);
            HB.heartbeatDeltaMs = HB.heartbeatDeltaMs * 0.8 + lat * 0.2;
            const wasStale = HB.isStale;
            // Hysteresis + hold time: STALE must persist before flipping, so it cannot flicker
            let want = wasStale;
            if (!wasStale && HB.heartbeatDeltaMs > HB.staleThresholdMs) want = true;
            else if (wasStale && HB.heartbeatDeltaMs < HB.staleThresholdMs * 0.7) want = false;
            if (state.neural.outOfSyncSim) want = true;
            if (want === wasStale) { HB._flipT = 0; }
            else if (state.neural.outOfSyncSim && want) { HB.isStale = true; HB._flipT = 0; }
            else {
                if (!HB._flipT) HB._flipT = now;
                if (now - HB._flipT >= (want ? 500 : 1200)) { HB.isStale = want; HB._flipT = 0; }
            }
            if (wasStale !== HB.isStale && state.currentTab === 'dsp') {
                if (state.labMode === 'neural') renderApp();
                else {
                    const b = document.getElementById('bridge-hb-badge');
                    if (b) {
                        b.textContent = HB.isStale ? 'STALE / PAUSED' : `HB ${HB.heartbeatDeltaMs.toFixed(1)}ms`;
                        b.className = 'tnum micro-label px-2 py-0.5 aura-ctrl font-semibold ' + (HB.isStale ? 'bg-amber-500/20 text-amber-300' : 'aura-subsurface');
                    }
                }
            }

            // Update Gain Reduction (GR) visual strip (Auto-Preamp + Shared Limiter GR)
            const limGr = hxAudio.ready ? Math.abs(hxAudio.sharedLimiter?.reduction || 0) : 0;
            const preGr = Math.abs(state.dsp.autoPreampDb || 0);
            const totalGr = preGr + limGr;
            const grBar = $('#graph-gr-bar');
            const grTxt = $('#graph-gr-text');
            const preBadge = $('#auto-preamp-badge');
            if (grBar) {
                grBar.style.width = `${Math.min(100, (totalGr / 18) * 100)}%`;
                grBar.style.background = limGr > 0.5 || preGr > 6 ? '#ef4444' : '#f59e0b';
            }
            if (grTxt) {
                grTxt.textContent = limGr > 0.2
                    ? `Pre -${preGr.toFixed(1)} / Lim -${limGr.toFixed(1)} dB`
                    : `-${preGr.toFixed(1)} dB`;
            }
            if (preBadge) {
                preBadge.textContent = `Preamp: ${state.dsp.autoPreampDb.toFixed(1)} dB`;
            }

            if (hxAudio.ready && state.isPlaying && hxAudio.postFft && hxAudio.preFft) {
                const lt = hxLoudTaps();
                if (lt && !state.abHoldActive && !state.dsp.bypass && !state.dsp.autoBypassTriggered) {
                    const tNow = performance.now(), dt = lt.t ? Math.min(0.25, (tNow - lt.t) / 1000) : 0; lt.t = tNow;
                    const ms = t => { t.anL.getFloatTimeDomainData(t.bL); t.anR.getFloatTimeDomainData(t.bR); let q = 0; for (let i = 0; i < t.bL.length; i++) q += t.bL[i] * t.bL[i] + t.bR[i] * t.bR[i]; return q / t.bL.length; };
                    const mPre = ms(lt.pre), mPost = ms(lt.post);
                    // gate out silence so a pause or a track gap never drags the average
                    if (10 * Math.log10(mPre + 1e-20) > -70 && 10 * Math.log10(mPost + 1e-20) > -70) {
                        const al = lt.sPre === null ? 1 : 1 - Math.exp(-dt / 1.5);
                        lt.sPre = lt.sPre === null ? mPre : lt.sPre + (mPre - lt.sPre) * al;
                        lt.sPost = lt.sPost === null ? mPost : lt.sPost + (mPost - lt.sPost) * al;
                        const lPre = 10 * Math.log10(lt.sPre), lPost = 10 * Math.log10(lt.sPost);
                        HANACX_BRIDGE.preRmsDb = Math.max(-60, lPre);
                        HANACX_BRIDGE.postRmsDb = Math.max(-60, lPost);
                        // raw path also passes monitorGain, the processed tap already includes it: trim = post - pre - monitor
                        const diff = clamp(lPost - lPre - (state.dsp.monitorGain || 0), -12, 0); // SAFE CUT ONLY: never boost raw
                        HANACX_BRIDGE.abCompensationDb = clamp(
                            HANACX_BRIDGE.abCompensationDb + (diff - HANACX_BRIDGE.abCompensationDb) * 0.1,
                            -12, 0
                        );
                    }
                }

                // Do not label FFT frequency bands as Vocals/Drums/Bass/Other stems.
                // Semantic stem energy is unknown until a separation model produces four streams.
                STEM_DEFS.forEach(s => {
                    const st = state.stemMixer[s.id];
                    st.energy = 0;
                    const bar = document.getElementById(`stem-meter-${s.id}`);
                    if (bar) bar.style.width = '0%';
                });
            } else {
                STEM_DEFS.forEach(s => {
                    const st = state.stemMixer[s.id];
                    st.energy *= 0.82;
                    const bar = document.getElementById(`stem-meter-${s.id}`);
                    if (bar) bar.style.width = `${Math.round(st.energy)}%`;
                });
            }

            const hbBadge = $('#bridge-hb-badge');
            if (hbBadge && !HANACX_BRIDGE.isStale) hbBadge.textContent = `HB ${HANACX_BRIDGE.heartbeatDeltaMs.toFixed(1)}ms`;
            try { hxNeuralInsightTick(); } catch (err) { console.warn('neural insight tick', err); }

            HANACX_BRIDGE.emitTelemetry({
                mode: HANACX_BRIDGE.mode,
                heartbeatDeltaMs: HANACX_BRIDGE.heartbeatDeltaMs,
                isStale: HANACX_BRIDGE.isStale,
                abCompensationDb: HANACX_BRIDGE.abCompensationDb,
                autoPreampDb: state.dsp.autoPreampDb,
                limiterGrDb: limGr,
                stems: state.stemMixer,
                peqBands: state.dsp.peqBands
            });

            requestAnimationFrame(unifiedTelemetryLoop);
        })();

        /* ----------------------------------------------------------------------
 Q. HOOK RENDERAPP, KEYBOARD SHORTCUTS & RESTORE INDEXEDDB ON START
 ---------------------------------------------------------------------- */
        const ra0 = renderApp;
        renderApp = () => {
            const a = document.activeElement;
            const keep = a && a.tagName === 'INPUT' && a.type === 'text' && a.id !== 'save-preset-name-input'
                ? [a.selectionStart, a.selectionEnd] : null;
            ra0();
            updateStemMixerEngineStatus();
            $$('.hx-knob').forEach(initKnob);
            try { initBestKnob(); } catch (_) {}
            const c = $('#lab-spectrum-canvas');
            if (c) { c.style.touchAction = 'pan-x pan-y'; c.style.cursor = state.graphLocked ? 'not-allowed' : ''; c.style.outline = state.graphLocked ? '1px dashed rgba(245,158,11,.6)' : ''; c.style.outlineOffset = '-1px'; }
            if (keep) {
                const i = $('#app-viewport input[type=text]');
                if (i) { i.focus(); i.setSelectionRange(keep[0], keep[1]); }
            }
        };

        window.addEventListener('keydown', e => {
            const tag = (e.target && e.target.tagName) || '';
            const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

            const vis = id => { const el = document.getElementById(id); return el && !el.classList.contains('hidden'); };
            if (e.key === 'Escape') {
                if (vis('np-tools-menu')) { closeNowPlayingToolsMenu(); return; }
                if (vis('save-preset-modal')) closeSavePresetModal();
                else if (vis('preset-json-modal')) closePresetJsonModal();
                else if (vis('hx-bottom-sheet')) closeBottomSheet();
                else if (vis('now-playing-drawer')) closeNowPlayingDrawer();
                else if (state.radioWindowOpen && !state.radioWindowMinimized) minimizeRadioWindow();
                return;
            }
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (isInput) {
                if (e.key === 'Enter' && e.target.id === 'save-preset-name-input') confirmSavePresetModal();
                return;
            }
            const overlayOpen = vis('save-preset-modal') || vis('preset-json-modal') || vis('hx-bottom-sheet');
            if (overlayOpen) return;
            if (e.code === 'Space') { if (tag === 'BUTTON' || tag === 'A') return; e.preventDefault(); togglePlayPause(); }
            else if (e.key === 'b' || e.key === 'B') toggleMasterDspBypass();
            else if (e.key === '1') switchTab('home');
            else if (e.key === '2') exploreOpen();
            else if (e.key === '3') switchTab('dsp');
            else if (e.key === '4') switchTab('settings');
        });

        // Boot IndexedDB media restoration & render current view
        restoreMediaFromIndexedDb();
        renderApp();
    })();
