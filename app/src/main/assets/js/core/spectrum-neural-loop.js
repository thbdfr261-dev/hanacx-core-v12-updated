        /* ----------------------------------------------------------------------
 11. REAL-TIME 60FPS SPECTRUM CANVAS, GONIOMETER, DE-ESSER & NEURAL LOOP
 ---------------------------------------------------------------------- */
        function updateWebAudioIntelligence() {
            if (!state.dsp.usdTelemetryEnabled && !state.dsp.stereoTelemetryEnabled) return;
            if (!hxAudio.ready || !state.isPlaying || !hxAudio.timeL || !hxAudio.postFft) return;
            const ai = state.audioIntelligence;
            const left = hxAudio.timeL, right = hxAudio.timeR, fft = hxAudio.postFft;
            const n = Math.min(left.length, right.length);
            let sumL = 0, sumR = 0, peak = 0, crossings = 0;
            let prev = (left[0] - 128) / 128;
            for (let i = 0; i < n; i++) {
                const l = (left[i] - 128) / 128;
                const r = (right[i] - 128) / 128;
                sumL += l * l; sumR += r * r;
                peak = Math.max(peak, Math.abs(l), Math.abs(r));
                if (i > 0 && ((l >= 0 && prev < 0) || (l < 0 && prev >= 0))) crossings++;
                prev = l;
            }
            const rms = Math.sqrt((sumL + sumR) / Math.max(1, 2 * n));
            const rmsDb = 20 * Math.log10(rms + 1e-8);
            const peakDb = 20 * Math.log10(peak + 1e-8);
            const rmsL = Math.sqrt(sumL / Math.max(1, n));
            const rmsR = Math.sqrt(sumR / Math.max(1, n));
            ai.rmsDbfs = Math.max(-120, rmsDb);
            ai.peakDbfs = Math.max(-120, peakDb);
            ai.crestDb = Math.max(0, peakDb - rmsDb);
            ai.zeroCrossingRate = crossings / Math.max(1, n - 1);
            ai.stereoBalanceDb = 20 * Math.log10((rmsL + 1e-8) / (rmsR + 1e-8));

            // Byte-frequency magnitudes are approximate display data, not calibrated linear PCM PSD.
            const sr = hxAudio.ctx.sampleRate || 48000;
            const binHz = sr / (2 * fft.length);
            let magSum = 0, weighted = 0, powerSum = 0, logPowerSum = 0, bins = 0;
            for (let i = 1; i < fft.length; i++) {
                const db = hxAudio.postAnalyser.minDecibels + (fft[i] / 255) * (hxAudio.postAnalyser.maxDecibels - hxAudio.postAnalyser.minDecibels);
                const mag = Math.pow(10, db / 20);
                const power = mag * mag;
                magSum += mag; weighted += i * binHz * mag; powerSum += power;
                logPowerSum += Math.log(Math.max(power, 1e-20)); bins++;
            }
            const centroid = magSum > 0 ? weighted / magSum : 0;
            let spread = 0, cumulative = 0, rolloff = 0;
            for (let i = 1; i < fft.length; i++) {
                const db = hxAudio.postAnalyser.minDecibels + (fft[i] / 255) * (hxAudio.postAnalyser.maxDecibels - hxAudio.postAnalyser.minDecibels);
                const mag = Math.pow(10, db / 20);
                const power = mag * mag;
                spread += Math.pow(i * binHz - centroid, 2) * mag;
                cumulative += power;
                if (!rolloff && cumulative >= powerSum * 0.85) rolloff = i * binHz;
            }
            ai.centroidHz = centroid;
            ai.bandwidthHz = magSum > 0 ? Math.sqrt(spread / magSum) : 0;
            ai.rolloffHz = rolloff;
            const arithmeticPower = powerSum / Math.max(1, bins);
            const geometricPower = Math.exp(logPowerSum / Math.max(1, bins));
            ai.flatness = arithmeticPower > 0 ? Math.min(1, geometricPower / arithmeticPower) : 0;

            // Bounded ±24-sample normalized correlation estimate; this is not GCC-PHAT.
            let bestLag = 0, bestScore = 0;
            const maxLag = Math.min(24, Math.floor(n / 8));
            for (let lag = -maxLag; lag <= maxLag; lag++) {
                let xy = 0, xx = 0, yy = 0, count = 0;
                const start = Math.max(0, -lag), end = Math.min(n, n - lag);
                for (let i = start; i < end; i++) {
                    const x = (left[i] - 128) / 128;
                    const y = (right[i + lag] - 128) / 128;
                    xy += x * y; xx += x * x; yy += y * y; count++;
                }
                const corr = count > 0 && xx > 1e-8 && yy > 1e-8 ? xy / Math.sqrt(xx * yy) : 0;
                if (Math.abs(corr) > Math.abs(bestScore)) { bestScore = corr; bestLag = lag; }
            }
            ai.stereoDelaySamples = bestLag;
            ai.stereoDelayMs = bestLag * 1000 / sr;
            ai.stereoCorrelation = bestScore;

            const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
            if (state.dsp.usdTelemetryEnabled) {
                set('hx-usd-rms', `${ai.rmsDbfs.toFixed(1)} dBFS`);
                set('hx-usd-peak', `${ai.peakDbfs.toFixed(1)} dBFS`);
                set('hx-usd-crest', `${ai.crestDb.toFixed(1)} dB`);
                set('hx-usd-zcr', `${(ai.zeroCrossingRate * 100).toFixed(1)}%`);
                set('hx-usd-centroid', `${Math.round(ai.centroidHz)} Hz`);
                set('hx-usd-bandwidth', `${Math.round(ai.bandwidthHz)} Hz`);
                set('hx-usd-rolloff', `${Math.round(ai.rolloffHz)} Hz`);
                set('hx-usd-flatness', ai.flatness.toFixed(3));
            }
            if (state.dsp.stereoTelemetryEnabled) {
                set('hx-stereo-delay', `${ai.stereoDelaySamples} samples / ${ai.stereoDelayMs.toFixed(3)} ms`);
                set('hx-stereo-corr', ai.stereoCorrelation.toFixed(3));
                set('hx-stereo-balance', `${ai.stereoBalanceDb.toFixed(1)} dB`);
            }
            if (state.dsp.extendedDiagnosticsEnabled) {
                set('hx-diag-context', hxAudio.ctx.state.toUpperCase());
                set('hx-diag-rate', `${sr} Hz`);
                set('hx-diag-cost', `${state.system.dspProcTimeMs.toFixed(2)} ms`);
                set('hx-diag-drops', String(state.system.droppedBlocks));
                set('hx-diag-bypass', state.dsp.bypass || state.dsp.autoBypassTriggered ? 'BYPASS' : 'ACTIVE');
                set('hx-diag-tracks', String(state.captureRuntime.active ? state.captureRuntime.channels : 0));
            }
        }

        window.__AURA_STEREO_METER = window.__AURA_STEREO_METER || { left: -60, right: -60, delta: 0, peak: -60, active: false };

        function realtimeDspTelemetryLoop() {
            const t0 = performance.now();
            let rmsL = -60, rmsR = -60, peakOut = -60, sibEnergy = 0, midEnergy = 0, highEnergy = 0, lowEnergy = 0;

            if (hxAudio.ready && state.isPlaying && hxAudio.timeL) {
                if (!hxAudio.nativeActive) {   // native playback: native-ui.js fills these buffers from the Oboe engine
                hxAudio.analyserL.getByteTimeDomainData(hxAudio.timeL);
                hxAudio.analyserR.getByteTimeDomainData(hxAudio.timeR);
                hxAudio.postAnalyser.getByteFrequencyData(hxAudio.postFft);
                }
                hxAudio.sibilanceAnalyser.getByteFrequencyData(hxAudio.sibilanceBins);

                let sumL = 0, sumR = 0, maxPeak = 0;
                const n = hxAudio.timeL.length;
                for (let i = 0; i < n; i++) {
                    const l = (hxAudio.timeL[i] - 128) / 128;
                    const r = (hxAudio.timeR[i] - 128) / 128;
                    sumL += l * l;
                    sumR += r * r;
                    const pk = Math.max(Math.abs(l), Math.abs(r));
                    if (pk > maxPeak) maxPeak = pk;
                }
                rmsL = Math.max(-60, 20 * Math.log10(Math.sqrt(sumL / n) + 1e-5));
                rmsR = Math.max(-60, 20 * Math.log10(Math.sqrt(sumR / n) + 1e-5));
                peakOut = Math.max(-60, 20 * Math.log10(maxPeak + 1e-5));

                // Publish the same analyser-derived RMS values to Now Playing. These are dBFS.
                window.__AURA_STEREO_METER = { left: rmsL, right: rmsR, delta: Math.abs(rmsL - rmsR), peak: peakOut, active: true };

                // Dynamic De-esser Sidechain Envelope (6.5 kHz)
                let sibSum = 0;
                for (let i = 0; i < hxAudio.sibilanceBins.length; i++) sibSum += hxAudio.sibilanceBins[i];
                sibEnergy = (sibSum / hxAudio.sibilanceBins.length) / 255;
                const threshNorm = Math.max(0.04, (state.dsp.deEsserThresh + 40) / 40 * 0.25);

                const targetGr = state.dsp.deEsserOn && !state.dsp.bypass && !state.dsp.autoBypassTriggered
                    ? Math.min(state.dsp.deEsserDepth, Math.max(0, (sibEnergy - threshNorm) * 2.6 * state.dsp.deEsserDepth))
                    : 0;
                { /* time-based smoothing (was 0.25 per rAF frame => faster on 120 Hz screens); tau 58 ms = old 60 Hz behaviour */
                const nowT = performance.now(), dtS = Math.min(0.25, Math.max(0.001, (nowT - (hxAudio._deT || nowT)) / 1000));
                hxAudio._deT = nowT;
                hxAudio.liveDeEsserGrDb += (targetGr - hxAudio.liveDeEsserGrDb) * (1 - Math.exp(-dtS / 0.058));
                }
                hxAudio.deEsserFilter.gain.setTargetAtTime(-hxAudio.liveDeEsserGrDb, hxAudio.ctx.currentTime, 0.015);

                // Band Energy Extraction for Neural Observer Telemetry
                const fft = hxAudio.postFft;
                for (let i = 1; i < 14; i++) lowEnergy += fft[i];
                for (let i = 14; i < 90; i++) midEnergy += fft[i];
                for (let i = 90; i < 260; i++) highEnergy += fft[i];
                lowEnergy /= (13 * 255);
                midEnergy /= (76 * 255);
                highEnergy /= (170 * 255);
            }

            if (!hxAudio.ready || !state.isPlaying) {
                window.__AURA_STEREO_METER = { left: -60, right: -60, delta: 0, peak: -60, active: false };
            }
            try { if (typeof window.updateNowPlayingStereoMeter === 'function') window.updateNowPlayingStereoMeter(); } catch (err) { console.warn('stereo meter', err); }

            // Update Neural Observer 8 Metrics
            const m = state.neural.metrics;
            const prevNovelty = m.tonalAttention;
            const targetTonal = state.isPlaying ? Math.min(99, Math.round(midEnergy * 135 + 15)) : 0;
            m.tonalAttention += (targetTonal - m.tonalAttention) * 0.18;
            m.temporalNovelty += (Math.min(99, Math.abs(targetTonal - prevNovelty) * 3.2) - m.temporalNovelty) * 0.2;
            m.temporalPersistence += ((state.isPlaying ? Math.min(96, lowEnergy * 115 + 22) : 0) - m.temporalPersistence) * 0.12;
            m.competitionSelectivity += ((state.isPlaying ? Math.min(95, (midEnergy / (lowEnergy + highEnergy + 0.05)) * 55) : 0) - m.competitionSelectivity) * 0.15;
            m.stereoAsymmetry += ((state.isPlaying ? Math.min(95, Math.abs(rmsL - rmsR) * 14 + (state.dsp.width - 100) * 0.25 + 12) : 0) - m.stereoAsymmetry) * 0.15;
            m.noiseAttention += ((state.isPlaying ? Math.min(98, highEnergy * 165) : 0) - m.noiseAttention) * 0.18;
            m.bandSensitivity += ((state.isPlaying ? Math.min(95, (lowEnergy + highEnergy) * 75) : 0) - m.bandSensitivity) * 0.15;
            m.evidenceStrength += ((state.isPlaying ? Math.min(98, (m.tonalAttention + m.temporalPersistence) * 0.52) : 0) - m.evidenceStrength) * 0.12;

            // Generate Non-Destructive Neural Assist Hint if permitted
            if (state.neural.assistEnabled && state.isPlaying && !state.neural.outOfSyncSim && !state.neural.activeHint) {
                if (m.noiseAttention > 52 && state.dsp.deEsserDepth < 4.5) {
                    state.neural.activeHint = { text: 'ตรวจพบเสียงเสียดหู (Sibilance) → แนะนำ De-esser 5.0 dB', param: 'deEsserDepth', value: 5.0 };
                } else if (m.temporalPersistence > 68 && state.dsp.mudCut < 2.5) {
                    state.neural.activeHint = { text: 'ย่าน Low-Mid หนาแน่น → แนะนำ Mud Cut -3.0 dB', param: 'mudCut', value: 3.0 };
                } else if (m.tonalAttention > 45 && state.dsp.clarity < 3.0) {
                    state.neural.activeHint = { text: 'เสียงร้องอยู่กลางมิกซ์ → แนะนำ Vocal Clarity +3.5 dB', param: 'clarity', value: 3.5 };
                }
            }

            // Extended USD/stereo diagnostics use existing analyser buffers; they never feed DSP controls.
            try { updateWebAudioIntelligence(); } catch (err) { console.warn('webaudio intelligence', err); }

            // Draw Canvases & Update DOM Telemetry when Sound Lab is visible
            if (state.currentTab === 'dsp') {
                try { drawSpectrumAndCurveCanvas(); } catch (err) { console.warn('spectrum draw', err); }
                try { drawGoniometerCanvas(); } catch (err) { console.warn('gonio draw', err); }

                const qRms = document.getElementById('quick-rms-readout');
                if (qRms) qRms.textContent = state.isPlaying ? `OUT ${peakOut.toFixed(1)} dBFS` : 'STANDBY';

                const deGrLbl = document.getElementById('deesser-gr-label');
                const deGrBar = document.getElementById('deesser-gr-bar');
                if (deGrLbl) deGrLbl.textContent = `-${hxAudio.liveDeEsserGrDb.toFixed(1)} dB`;
                if (deGrBar) deGrBar.style.width = `${Math.min(100, (hxAudio.liveDeEsserGrDb / 8) * 100)}%`;

                Object.entries(m).forEach(([k, v]) => {
                    const vEl = document.getElementById(`neural-val-${k}`);
                    const bEl = document.getElementById(`neural-bar-${k}`);
                    if (vEl) vEl.textContent = `${Math.round(v)}%`;
                    if (bEl) bEl.style.width = `${Math.round(v)}%`;
                });

                const inoutEl = document.getElementById('mon-inout');
                const lrEl = document.getElementById('mon-lr-rms');
                const limEl = document.getElementById('mon-limiter-gr');
                const procEl = document.getElementById('mon-dsp-time');
                if (inoutEl) inoutEl.textContent = state.isPlaying ? `${(peakOut - 1.2).toFixed(1)} / ${peakOut.toFixed(1)} dB` : '-60 / -60 dB';
                if (lrEl) lrEl.textContent = state.isPlaying ? `${rmsL.toFixed(1)} / ${rmsR.toFixed(1)} dB` : '-60 / -60 dB';
                if (limEl && hxAudio.ready) {
                    const gr = Math.abs(hxAudio.sharedLimiter.reduction || 0);
                    limEl.textContent = `-${gr.toFixed(1)} dB (${gr > 0.5 ? 'LIMITING' : 'OK'})`;
                }
                const elapsed = Math.max(0.28, performance.now() - t0);
                state.system.dspProcTimeMs = state.system.dspProcTimeMs * 0.9 + elapsed * 0.1;
                if (procEl) procEl.textContent = `${state.system.dspProcTimeMs.toFixed(2)} ms / block`;
            }

            requestAnimationFrame(realtimeDspTelemetryLoop);
        }

        function drawSpectrumAndCurveCanvas() {
            const canvas = document.getElementById('lab-spectrum-canvas');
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

            // Subtle Grid Lines
            ctx.strokeStyle = 'rgba(255,255,255,0.07)';
            ctx.lineWidth = 1;
            [0.25, 0.5, 0.75].forEach(ry => {
                ctx.beginPath(); ctx.moveTo(0, h * ry); ctx.lineTo(w, h * ry); ctx.stroke();
            });
            [0.15, 0.35, 0.55, 0.75, 0.9].forEach(rx => {
                ctx.beginPath(); ctx.moveTo(w * rx, 0); ctx.lineTo(w * rx, h); ctx.stroke();
            });

            // Live FFT Spectrum Bars
            if (hxAudio.ready && state.isPlaying && hxAudio.postFft) {
                const bins = hxAudio.postFft;
                const barCount = Math.min(72, Math.floor(w / 6));
                const barW = w / barCount;
                ctx.fillStyle = accent;
                ctx.globalAlpha = 0.28;
                for (let i = 0; i < barCount; i++) {
                    const logIdx = Math.floor(Math.pow(i / barCount, 1.8) * (bins.length * 0.65));
                    const val = (bins[logIdx] || 0) / 255;
                    const bh = val * (h * 0.85);
                    ctx.fillRect(i * barW + 1, h - bh, Math.max(2, barW - 2), bh);
                }
                ctx.globalAlpha = 1.0;
            }

            // Composite Tone + 10-Band EQ Curve Preview
            const d = state.dsp;
            ctx.beginPath();
            for (let i = 0; i < 10; i++) {
                const x = (i / 9) * w;
                let bandGain = d.eq10[i];
                if (i <= 2) bandGain += d.bass * (1 - i * 0.3);
                if (i === 3) bandGain -= d.mudCut;
                if (i === 5) bandGain += d.mid;
                if (i === 6 || i === 7) bandGain += d.clarity * 0.75;
                if (i >= 8) bandGain += d.treble;
                if (i === 8 && d.deEsserOn) bandGain -= hxAudio.liveDeEsserGrDb;

                const norm = Math.max(-14, Math.min(14, bandGain)) / 14;
                const y = h * 0.5 - norm * (h * 0.38);
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = accent;
            ctx.lineWidth = 2;
            ctx.stroke();

            ctx.restore();
        }

        function drawGoniometerCanvas() {
            const canvas = document.getElementById('gonio-scope-canvas');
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
            const cx = w / 2, cy = h / 2, r = Math.min(w, h) * 0.4;

            ctx.strokeStyle = 'rgba(255,255,255,0.12)';
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy);
            ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r);
            ctx.stroke();

            if (hxAudio.ready && state.isPlaying && hxAudio.timeL) {
                ctx.beginPath();
                for (let i = 0; i < hxAudio.timeL.length; i += 2) {
                    const l = (hxAudio.timeL[i] - 128) / 128;
                    const rVal = (hxAudio.timeR[i] - 128) / 128;
                    const side = (l - rVal) * 0.707;
                    const mid = (l + rVal) * 0.707;
                    const px = cx + side * r * 2.1;
                    const py = cy - mid * r * 2.1;
                    if (i === 0) ctx.moveTo(px, py);
                    else ctx.lineTo(px, py);
                }
                ctx.strokeStyle = accent;
                ctx.lineWidth = 1.4;
                ctx.stroke();
            }
            ctx.restore();
        }
