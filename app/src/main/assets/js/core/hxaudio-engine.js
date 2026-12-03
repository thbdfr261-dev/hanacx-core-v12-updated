        /* ----------------------------------------------------------------------
 3. REAL WEB AUDIO API HANAC-X DSP ENGINE (`hxAudio`)
 ---------------------------------------------------------------------- */
        const leadBackingMixer = {
            leadUrl: '', backingUrl: '', leadName: 'No lead track', backingName: 'No backing track',
            leadGain: 1, backingGain: 1
        };

        /* — Concert Hall room engine: procedural true-stereo hall impulse response.
 Replaces the old 2-tap delay/feedback model (sparse echoes, mono-summed wet, metallic ring).
 Early field = ~22 panned reflections per side; late field = decorrelated, exponentially
 decaying noise whose HF cutoff falls over time (air/wall absorption). Deterministic (seeded). */
        function hxBuildHallIR(ctx, roomSize, roomDamping) {
            const sr = ctx.sampleRate;
            const size = Math.max(0.65, Math.min(1.5, roomSize / 100));
            const damp = Math.max(0, Math.min(1, (roomDamping - 5) / 75));
            let s = 0x9E3779B9 >>> 0;
            const rnd = () => { s ^= (s << 13); s >>>= 0; s ^= (s >>> 17); s ^= (s << 5); s >>>= 0; return s / 4294967296; };
            const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.7320508;
            const onePole = (fc) => 1 - Math.exp(-2 * Math.PI * fc / sr);

            /* ---- Early reflections: 2-channel (L->L, R->R), different tap patterns per side ---- */
            const earlyLen = Math.ceil((0.004 + 22 * 0.0036 + 0.012) * size * sr) + 64;
            const early = ctx.createBuffer(2, earlyLen, sr);
            const aE = onePole(11000 * Math.pow(3200 / 11000, damp));
            for (let ch = 0; ch < 2; ch++) {
                const ir = early.getChannelData(ch);
                for (let k = 0; k < 22; k++) {
                    const tt = size * (0.0040 + ch * 0.0015 + k * 0.0036 + (rnd() - 0.5) * 0.0030);
                    const amp = Math.exp(-tt / (0.055 * size)) * (0.55 + 0.45 * rnd()) * (rnd() < 0.5 ? -1 : 1);
                    const pos = tt * sr, i0 = Math.floor(pos), fr = pos - i0;
                    if (i0 + 1 < earlyLen) { ir[i0] += amp * (1 - fr); ir[i0 + 1] += amp * fr; }
                }
                for (let pass = 0; pass < 2; pass++) { let y = 0; for (let i = 0; i < earlyLen; i++) { y += aE * (ir[i] - y); ir[i] = y; } }
                let e = 0; for (let i = 0; i < earlyLen; i++) e += ir[i] * ir[i];
                const g = e > 0 ? 1 / Math.sqrt(e) : 1;
                for (let i = 0; i < earlyLen; i++) ir[i] *= g;
            }

            /* ---- Late field: 4-channel true stereo (LL, LR, RL, RR), all paths decorrelated ---- */
            const rt60 = 1.0 + (size - 0.65) / 0.85 * 1.6;               // 1.0 s .. 2.6 s
            const start = Math.round((0.012 + 0.020 * size) * sr);
            const len = Math.min(Math.round((rt60 + 0.04) * sr) + start, Math.round(2.9 * sr));
            const late = ctx.createBuffer(4, len, sr);
            const fc0 = 16000 * Math.pow(5000 / 16000, damp);
            const fc1 = 6500 * Math.pow(1300 / 6500, damp);
            const decay = Math.exp(-6.9078 / (rt60 * sr));
            const buildK = Math.exp(-1 / (0.025 * sr));
            const aHP = onePole(70);
            const fadeN = Math.round(len * 0.10);
            let energy = 0;
            for (let p = 0; p < 4; p++) {
                const ir = late.getChannelData(p);
                let y = 0, hp = 0, env = 1, bu = 1, a = onePole(fc0);
                for (let i = start; i < len; i++) {
                    const n = i - start;
                    if ((n & 63) === 0) a = onePole(fc0 * Math.pow(fc1 / fc0, Math.min(1, n / (rt60 * sr))));
                    y += a * (gauss() - y);
                    hp += aHP * (y - hp);
                    let v = (y - hp) * env * (1 - bu);
                    env *= decay; bu *= buildK;
                    if (i > len - fadeN) { const f = (len - i) / fadeN; v *= f * f; }
                    ir[i] = v;
                    energy += v * v;
                }
            }
            const gl = energy > 0 ? 1 / Math.sqrt(energy / 2) : 1;      // power-complementary: unit wet energy for any pan
            for (let p = 0; p < 4; p++) { const ir = late.getChannelData(p); for (let i = 0; i < len; i++) ir[i] *= gl; }
            return { early, late, rt60 };
        }

        const hxAudio = {
            ctx: null,
            ready: false,
            seqTimer: null,
            step: 0,

            // Graph Nodes
            sourceBus: null,
            inputGain: null,
            preAnalyser: null,
            bypassGain: null,
            dspChainGain: null,

            // Tone & Biquad EQ Chain
            mudCutFilter: null,
            bassFilter: null,
            midFilter: null,
            trebleFilter: null,
            eq10Filters: [],

            // Vocal & De-esser Chain
            vocalClarityFilter: null,
            deEsserFilter: null,
            sibilanceSidechainFilter: null,
            sibilanceAnalyser: null,
            sibilanceBins: null,
            liveDeEsserGrDb: 0,

            // Spatial Stereo Width & Convolution Hall Room Chain
            msLL: null, msLR: null, msRL: null, msRR: null,
            // Soundstage cue chain: bounded Haas delays + gentle spectral height cue.
            stageSplit: null, stageMerge: null, stageDelayL: null, stageDelayR: null,
            heightFilter: null, depthGain: null,
            roomDryL: null, roomDryR: null, roomSendHP: null, roomPreDelay: null, roomWetIn: null,
            roomIR: { early: null, late: null }, roomIRKey: '', roomIRTimer: null,
            earlyMixGain: null, lateMixGain: null,

            // HANAC-X integration anchor: pass-through node inside DSP path, before limiter
            integrationBus: null,
            // Dedicated return for the optional bounded WASM worker. Default is silent.
            wasmReturnGain: null,

            // Browser permissioned capture source (reuses the single hxAudio AudioContext)
            captureStream: null,
            captureSourceNode: null,
            captureMode: 'none',

            // Shared Brickwall Peak Limiter & Output
            sharedLimiter: null,
            monitorGain: null,
            postAnalyser: null,
            analyserL: null,
            analyserR: null,

            // Analysis Buffers
            preFft: null,
            postFft: null,
            freqData: null,
            timeL: null,
            timeR: null,

            // Local Audio File, Pink Noise & Sine Sweep
            audioEl: null,
            // True while src is being replaced. Queued pause events from the old resource must not stop the new source.
            sourceSwitching: false,
            sourceSwitchUntil: 0,
            // A retired resource can queue a pause after src changes. Bound the guard so it cannot swallow later pauses.
            beginSourceSwitch(ms) { this.sourceSwitching = true; this.sourceSwitchUntil = Date.now() + (ms || 1500); },
            clearSourceSwitch() { this.sourceSwitching = false; this.sourceSwitchUntil = 0; },
            isSourceSwitching() {
                if (!this.sourceSwitching) return false;
                if (Date.now() > this.sourceSwitchUntil) { this.clearSourceSwitch(); return false; }
                return true;
            },
            mediaSourceNode: null,
            mediaDiagnostics: [],
            leadAudioEl: null, backingAudioEl: null,
            leadGainNode: null, backingGainNode: null,
            pinkNoiseNode: null,
            pinkNoiseGain: null,
            sweepOsc: null,
            sweepGain: null,
            sweepTimer: null,

            init() {
                if (this.ready) return;
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                /* 'playback' latencyHint (fewer glitches, less power) + 48 kHz so the WASM 48 kHz contract holds; safe fallbacks */
                this.ctx = null;
                for (const o of [{ latencyHint: 'playback', sampleRate: 48000 }, { latencyHint: 'playback' }]) {
                    try { this.ctx = new AudioCtx(o); break; } catch (_) { this.ctx = null; }
                }
                if (!this.ctx) this.ctx = new AudioCtx();

                this.sourceBus = this.ctx.createGain();
                this.sourceBus.gain.value = 0.85;
                // Stereo guard: mono sources (files, streams, mic) are upmixed to identical L/R
                // so ChannelSplitter never receives a single channel (which left R silent in the DSP path).
                this.sourceBus.channelCount = 2;
                this.sourceBus.channelCountMode = 'explicit';
                this.sourceBus.channelInterpretation = 'speakers';

                // 1. Input Gain + Loudness Match
                this.inputGain = this.ctx.createGain();
                this.initStemMixerGraph();

                // Pre-DSP Analyser
                this.preAnalyser = this.ctx.createAnalyser();
                this.preAnalyser.fftSize = 1024;
                this.preAnalyser.smoothingTimeConstant = 0.8;
                this.inputGain.connect(this.preAnalyser);

                // Relay Bypass Split
                this.bypassGain = this.ctx.createGain();
                this.dspChainGain = this.ctx.createGain();
                this.inputGain.connect(this.bypassGain);
                this.inputGain.connect(this.dspChainGain);

                // 2. Tone & Biquad Chain
                this.mudCutFilter = this.ctx.createBiquadFilter();
                this.mudCutFilter.type = 'peaking';
                this.mudCutFilter.frequency.value = 280;
                this.mudCutFilter.Q.value = 1.65;

                this.bassFilter = this.ctx.createBiquadFilter();
                this.bassFilter.type = 'lowshelf';
                this.bassFilter.frequency.value = 85;

                this.midFilter = this.ctx.createBiquadFilter();
                this.midFilter.type = 'peaking';
                this.midFilter.frequency.value = 1000;
                this.midFilter.Q.value = 1.1;

                this.trebleFilter = this.ctx.createBiquadFilter();
                this.trebleFilter.type = 'highshelf';
                this.trebleFilter.frequency.value = 10000;

                this.eq10Filters = EQ10_FREQS.map((freq) => {
                    const f = this.ctx.createBiquadFilter();
                    f.type = 'peaking';
                    f.frequency.value = freq;
                    f.Q.value = 1.4;
                    f.gain.value = 0;
                    return f;
                });

                // 3. Vocal Clarity & Dynamic De-esser
                this.vocalClarityFilter = this.ctx.createBiquadFilter();
                this.vocalClarityFilter.type = 'peaking';
                this.vocalClarityFilter.frequency.value = 2800;
                this.vocalClarityFilter.Q.value = 1.25;

                this.deEsserFilter = this.ctx.createBiquadFilter();
                this.deEsserFilter.type = 'peaking';
                this.deEsserFilter.frequency.value = 6500;
                this.deEsserFilter.Q.value = 2.4;

                // Sibilance Sidechain Detector (5kHz - 10kHz)
                this.sibilanceSidechainFilter = this.ctx.createBiquadFilter();
                this.sibilanceSidechainFilter.type = 'bandpass';
                this.sibilanceSidechainFilter.frequency.value = 6800;
                this.sibilanceSidechainFilter.Q.value = 1.8;
                this.sibilanceAnalyser = this.ctx.createAnalyser();
                this.sibilanceAnalyser.fftSize = 256;
                this.sibilanceBins = new Uint8Array(this.sibilanceAnalyser.frequencyBinCount);

                // Wire Tone + EQ + Vocal Chain
                let nodeCursor = this.dspChainGain;
                [this.mudCutFilter, this.bassFilter, this.midFilter, this.trebleFilter, ...this.eq10Filters, this.vocalClarityFilter, this.deEsserFilter].forEach(n => {
                    nodeCursor.connect(n);
                    nodeCursor = n;
                });
                this.vocalClarityFilter.connect(this.sibilanceSidechainFilter);
                this.sibilanceSidechainFilter.connect(this.sibilanceAnalyser);

                // 4. Spatial Stereo Width (Mid/Side Matrix)
                const msSplit = this.ctx.createChannelSplitter(2);
                const msMerge = this.ctx.createChannelMerger(2);
                this.msLL = this.ctx.createGain();
                this.msLR = this.ctx.createGain();
                this.msRL = this.ctx.createGain();
                this.msRR = this.ctx.createGain();

                this.stereoGuard = this.ctx.createGain();
                this.stereoGuard.channelCount = 2;
                this.stereoGuard.channelCountMode = 'explicit';
                this.stereoGuard.channelInterpretation = 'speakers';
                nodeCursor.connect(this.stereoGuard);
                this.stereoGuard.connect(msSplit);
                msSplit.connect(this.msLL, 0);
                msSplit.connect(this.msRL, 0);
                msSplit.connect(this.msRR, 1);
                msSplit.connect(this.msLR, 1);

                this.msLL.connect(msMerge, 0, 0);
                this.msLR.connect(msMerge, 0, 0);
                this.msRR.connect(msMerge, 0, 1);
                this.msRL.connect(msMerge, 0, 1);

                // 5. Soundstage cues (real-time, bounded, no HRTF claim).
                // A small L/R Haas offset moves the apparent stage; a gentle high-shelf
                // is only a spectral elevation cue, not binaural/3D headphone rendering.
                this.heightFilter = this.ctx.createBiquadFilter();
                this.heightFilter.type = 'highshelf';
                this.heightFilter.frequency.value = 6200;
                this.heightFilter.gain.value = 0;
                this.stageSplit = this.ctx.createChannelSplitter(2);
                this.stageMerge = this.ctx.createChannelMerger(2);
                this.stageDelayL = this.ctx.createDelay(0.012);
                this.stageDelayR = this.ctx.createDelay(0.012);
                this.depthGain = this.ctx.createGain();
                this.depthGain.gain.value = 1;
                msMerge.connect(this.heightFilter);
                this.heightFilter.connect(this.stageSplit);
                this.stageSplit.connect(this.stageDelayL, 0);
                this.stageSplit.connect(this.stageDelayR, 1);
                this.stageDelayL.connect(this.stageMerge, 0, 0);
                this.stageDelayR.connect(this.stageMerge, 0, 1);
                this.stageMerge.connect(this.depthGain);

                // 6. Concert Hall room: true-stereo procedural hall IR via ConvolverNode.
                // Dry path is level-compensated against the wet level; wet send is high-passed
                // (no bass mud in the reverb) and pre-delayed by the Stage control.
                const roomSplit = this.ctx.createChannelSplitter(2);
                const roomMerge = this.ctx.createChannelMerger(2);
                this.depthGain.connect(roomSplit);

                this.roomDryL = this.ctx.createGain();
                this.roomDryR = this.ctx.createGain();
                roomSplit.connect(this.roomDryL, 0);
                roomSplit.connect(this.roomDryR, 1);
                this.roomDryL.connect(roomMerge, 0, 0);
                this.roomDryR.connect(roomMerge, 0, 1);

                this.roomSendHP = this.ctx.createBiquadFilter();
                this.roomSendHP.type = 'highpass';
                this.roomSendHP.frequency.value = 130;
                this.roomSendHP.Q.value = -3.0103; // Butterworth (Q in dB)
                this.roomPreDelay = this.ctx.createDelay(0.06);
                this.roomPreDelay.delayTime.value = 0.004;
                this.roomWetIn = this.ctx.createGain();
                this.roomWetIn.gain.value = 0;
                this.depthGain.connect(this.roomSendHP);
                this.roomSendHP.connect(this.roomPreDelay);
                this.roomPreDelay.connect(this.roomWetIn);

                this.earlyMixGain = this.ctx.createGain();
                this.lateMixGain = this.ctx.createGain();
                this.earlyMixGain.gain.value = 0;
                this.lateMixGain.gain.value = 0;
                this.roomIR = { early: null, late: null };
                this.roomIRKey = '';
                clearTimeout(this.roomIRTimer); this.roomIRTimer = null;

                // 6. HANAC-X integration anchor. New in-graph adapters may be inserted here.
                // This node is strictly pass-through in the standalone HTML build.
                // The Bypass branch (bypassGain -> monitorGain) intentionally skips it.
            this.integrationBus = this.ctx.createGain();
            this.integrationBus.gain.value = 1.0;
            this.wasmReturnGain = this.ctx.createGain();
            this.wasmReturnGain.gain.value = 0.0;

            // 7. Shared Brickwall Peak Limiter
                this.sharedLimiter = this.ctx.createDynamicsCompressor();
                this.sharedLimiter.knee.value = 0;
                this.sharedLimiter.ratio.value = 20;
                this.sharedLimiter.attack.value = 0.001;
                this.sharedLimiter.release.value = 0.06;

            roomMerge.connect(this.integrationBus);
            this.earlyMixGain.connect(this.integrationBus);
            this.lateMixGain.connect(this.integrationBus);
            this.integrationBus.connect(this.wasmReturnGain);
            this.wasmReturnGain.connect(this.sharedLimiter);

                // 7. Monitor Output Gain & Stereo Analysers
                this.monitorGain = this.ctx.createGain();
                this.sharedLimiter.connect(this.monitorGain);
                this.bypassGain.connect(this.monitorGain);

                this.postAnalyser = this.ctx.createAnalyser();
                this.postAnalyser.fftSize = 1024;
                this.postAnalyser.smoothingTimeConstant = 0.8;

                const outSplit = this.ctx.createChannelSplitter(2);
                this.analyserL = this.ctx.createAnalyser();
                this.analyserR = this.ctx.createAnalyser();
                this.analyserL.fftSize = 512;
                this.analyserR.fftSize = 512;

                this.preFft = new Uint8Array(this.preAnalyser.frequencyBinCount);
                this.postFft = new Uint8Array(this.postAnalyser.frequencyBinCount);
                this.freqData = this.postFft;
                this.timeL = new Uint8Array(this.analyserL.fftSize);
                this.timeR = new Uint8Array(this.analyserR.fftSize);

                this.monitorGain.connect(this.postAnalyser);
                this.monitorGain.connect(outSplit);
                outSplit.connect(this.analyserL, 0);
                outSplit.connect(this.analyserR, 1);
                this.monitorGain.connect(this.ctx.destination);

                // Initialize Local Audio Element, Pink Noise & Sine Sweep
                this.initMediaElement();
                this.initLeadBackingMixer();
                this.initPinkNoise();
                this.initSineSweep();

                this.ready = true;
                this.syncDsp();
                this.applyStemMix();
            },

            // 4-Stem Live Mixer audio graph.
            // - Synth tracks: four real, separate generators -> synthStem[id] -> synthBus (true stem mixing).
            // - Files / streams / lead+backing: no AI separation exists, so a flat-sum Linkwitz-Riley band split is used:
            // bass = < 220 Hz vocals = centre (M) of 220 Hz-4 kHz
            // other = side (S) of 220 Hz-4 kHz drums = > 4 kHz (hats/cymbals/attack air)
            // With every stem at 0 dB and no M/S, the direct path is used (bit-transparent).
            initStemMixerGraph() {
                const ctx = this.ctx;
                const st2 = n => { n.channelCount = 2; n.channelCountMode = 'explicit'; n.channelInterpretation = 'speakers'; return n; };
                // WebAudio low/high-pass Q is in dB: Butterworth (0.7071 linear) = -3.0103 dB; allpass Q is linear.
                const bq = (type, f) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = type === 'allpass' ? Math.SQRT1_2 : -3.0103; return b; };
                const chain = (src, nodes) => nodes.reduce((prev, n) => { prev.connect(n); return n; }, src);
                const XO_LOW = 220, XO_HIGH = 4000;

                this.stemDirect = ctx.createGain();
                this.stemBandSum = ctx.createGain();
                this.stemBandSum.gain.value = 0;
                // Direct path carries the same all-passes (AP@220 + AP@4k) that the band sum contains, so a direct <-> band
                // crossfade adds up in phase: no comb dip / swirl when a slider crosses 0 dB or Mute is toggled.
                const dAp1 = bq('allpass', XO_LOW), dAp2 = bq('allpass', XO_HIGH);
                this.sourceBus.connect(dAp1); dAp1.connect(dAp2); dAp2.connect(this.stemDirect);
                this.stemDirect.connect(this.inputGain);
                this.stemBandSum.connect(this.inputGain);

                const band = st2(ctx.createGain());
                this.sourceBus.connect(band);

                // Bass: LR4 low-pass @220 + all-pass @4k so it stays phase-aligned with the upper split
                this.stemGainNodes = {};
                const bassOut = chain(band, [bq('lowpass', XO_LOW), bq('lowpass', XO_LOW), bq('allpass', XO_HIGH)]);
                this.stemGainNodes.bass = ctx.createGain();
                bassOut.connect(this.stemGainNodes.bass);

                // Upper (>220): LR4 high-pass
                const upper = chain(band, [bq('highpass', XO_LOW), bq('highpass', XO_LOW)]);
                // Mid (220-4k) and Highs (>4k)
                const mid = chain(upper, [bq('lowpass', XO_HIGH), bq('lowpass', XO_HIGH)]);
                const high = chain(upper, [bq('highpass', XO_HIGH), bq('highpass', XO_HIGH)]);
                this.stemGainNodes.drums = ctx.createGain();
                high.connect(this.stemGainNodes.drums);

                // Mid -> Centre / Side (L = M + S, R = M - S, so centre + side reconstructs the mid band exactly)
                const split = ctx.createChannelSplitter(2);
                mid.connect(split);
                const cMerge = ctx.createChannelMerger(2);
                const sMerge = ctx.createChannelMerger(2);
                const g = v => { const n = ctx.createGain(); n.gain.value = v; return n; };
                [[0, 0.5], [1, 0.5]].forEach(([ch, v]) => {
                    const a = g(v), b = g(v);
                    split.connect(a, ch); split.connect(b, ch);
                    a.connect(cMerge, 0, 0); b.connect(cMerge, 0, 1);
                });
                const sLL = g(0.5), sLR = g(-0.5), sRL = g(-0.5), sRR = g(0.5);
                split.connect(sLL, 0); split.connect(sLR, 0);
                split.connect(sRL, 1); split.connect(sRR, 1);
                sLL.connect(sMerge, 0, 0); sRL.connect(sMerge, 0, 0);
                sLR.connect(sMerge, 0, 1); sRR.connect(sMerge, 0, 1);
                this.stemGainNodes.vocals = ctx.createGain();
                this.stemGainNodes.other = ctx.createGain();
                cMerge.connect(this.stemGainNodes.vocals);
                sMerge.connect(this.stemGainNodes.other);

                // Synth stems (true separate sources)
                this.synthBus = ctx.createGain();
                this.synthBus.gain.value = 0.85;
                this.synthBus.connect(this.inputGain);
                this.synthStem = {};
                ['bass', 'drums', 'vocals', 'other'].forEach(id => {
                    this.stemGainNodes[id].connect(this.stemBandSum);
                    this.synthStem[id] = ctx.createGain();
                    this.synthStem[id].connect(this.synthBus);
                });
                this.stemDirect.gain.value = 1;
            },

            applyStemMix() {
                if (!this.ready || !this.stemGainNodes || !state.stemMixer) return;
                const now = this.ctx.currentTime;
                const ids = ['vocals', 'drums', 'bass', 'other'];
                const m = state.stemMixer;
                const anySolo = ids.some(id => m[id] && m[id].solo);
                const active = anySolo || ids.some(id => m[id] && ((Number(m[id].gainDb) || 0) !== 0 || m[id].mute));
                this.stemDirect.gain.setTargetAtTime(active ? 0 : 1, now, 0.03);
                this.stemBandSum.gain.setTargetAtTime(active ? 1 : 0, now, 0.03);
                ids.forEach(id => {
                    const st = m[id] || {};
                    const audible = anySolo ? (st.solo && !st.mute) : !st.mute;
                    const lin = audible ? Math.pow(10, (Number(st.gainDb) || 0) / 20) : 0;
                    this.stemGainNodes[id].gain.setTargetAtTime(lin, now, 0.04);
                    this.synthStem[id].gain.setTargetAtTime(lin, now, 0.04);
                });
            },

            initMediaElement() {
                this.audioEl = new Audio();
                this.audioEl.crossOrigin = 'anonymous';
                this.mediaSourceNode = this.ctx.createMediaElementSource(this.audioEl);
                this.mediaSourceNode.connect(this.sourceBus);
                this.bindMediaEvents(this.audioEl);
            },

            /* Playback-state listeners. Shared by the primary element and the 2nd gapless deck §6).
 A deck that is not the current `hxAudio.audioEl` (e.g. the outgoing side of a crossfade) must not
 touch playback state and must not fire the "ended -> next track" logic, hence the live guard. */
            bindMediaEvents(el) {
                const live = () => this.audioEl === el;
                const record = eventName => {
                    try {
                        const raw = el.currentSrc || el.src || '';
                        let sourceOrigin = '', sourceExtension = '';
                        try {
                            const u = new URL(raw, window.location.href);
                            sourceOrigin = u.origin;
                            sourceExtension = (u.pathname.split('.').pop() || '').toLowerCase().slice(0, 8);
                        } catch (_) {}
                        const readRanges = ranges => {
                            const out = [];
                            try {
                                for (let i = 0; ranges && i < ranges.length && i < 8; i++) {
                                    out.push({ start: Number(ranges.start(i).toFixed(3)), end: Number(ranges.end(i).toFixed(3)) });
                                }
                            } catch (_) {}
                            return out;
                        };
                        const bufferedRanges = readRanges(el.buffered);
                        const seekableRanges = readRanges(el.seekable);
                        const bufferedEnd = bufferedRanges.length ? bufferedRanges[bufferedRanges.length - 1].end : 0;
                        const mediaError = el.error;
                        const item = {
                            at: Date.now(), event: eventName,
                            sourceType: typeof state !== 'undefined' && state ? state.sourceType : 'unknown',
                            sourceOrigin, sourceExtension,
                            mediaErrorCode: mediaError ? mediaError.code : 0,
                            mediaErrorMessage: mediaError ? String(mediaError.message || '') : '',
                            networkState: el.networkState, readyState: el.readyState,
                            paused: el.paused, ended: el.ended, seeking: !!el.seeking,
                            currentTime: Number.isFinite(el.currentTime) ? el.currentTime : 0,
                            duration: Number.isFinite(el.duration) ? el.duration : null,
                            bufferedEnd, bufferedRanges, seekableRanges,
                            audioContextState: this.ctx ? this.ctx.state : 'unavailable'
                        };
                        this.mediaDiagnostics.push(item);
                        if (this.mediaDiagnostics.length > 80) this.mediaDiagnostics.shift();
                        const engine = this;
                        window.HANAC_AUDIO_DIAGNOSTICS = {
                            snapshot: () => engine.mediaDiagnostics.map(x => ({ ...x })),
                            clear: () => { engine.mediaDiagnostics.length = 0; }
                        };
                        window.dispatchEvent(new CustomEvent('hanac-audio-diagnostic', { detail: item }));
                    } catch (_) {}
                };
                let resumeAfterSeek = false;
                const resumeIfNeeded = () => {
                    if (!resumeAfterSeek || !live() || !state.isPlaying || el.seeking || !el.paused) return;
                    if (el.readyState < 2) return;
                    resumeAfterSeek = false;
                    const request = el.play();
                    if (request && typeof request.catch === 'function') request.catch(() => {
                        if (!live()) return;
                        state.isPlaying = false;
                        syncPlaybackControlState();
                        updateHeaderVisualIndicators();
                        record('seek_resume_rejected');
                    });
                };
                ['loadstart', 'loadedmetadata', 'canplay', 'playing', 'waiting', 'stalled', 'suspend', 'emptied', 'error', 'ended', 'seeking', 'seeked'].forEach(name => {
                    el.addEventListener(name, () => {
                        record(name);
                        // A new media resource invalidates deferred seek intent from the retired resource.
                        if (name === 'loadstart' && live()) {
                            resumeAfterSeek = false;
                            el.__hxSeekResumeWanted = false;
                        }
                        if (name === 'seeking' && live()) resumeAfterSeek = !!(el.__hxSeekResumeWanted || (state.isPlaying && !el.paused));
                        if (name === 'seeked' || name === 'canplay') resumeIfNeeded();
                    });
                });
                el.addEventListener('play', () => {
                    if (!live()) return;
                    if (!['file', 'stream'].includes(state.sourceType)) return;
                    state.isPlaying = true;
                    syncPlaybackControlState();
                    updateHeaderVisualIndicators();
                });
                el.addEventListener('pause', () => {
                    if (!live()) return;
                    // A pause task from the previous src can run after the new src has started.
                    if (this.isSourceSwitching()) { record('pause_ignored_source_switch'); return; }
                    if (!['file', 'stream'].includes(state.sourceType)) return;
                    if (!el.paused) { record('stale_pause_ignored'); return; }
                    // Preserve the user's play intent if WebView transiently pauses while seeking.
                    // Explicit UI pause sets state.isPlaying=false before this event and cancels recovery.
                    if ((resumeAfterSeek || el.__hxSeekResumeWanted) && state.isPlaying) {
                        resumeAfterSeek = true;
                        // Some WebView builds dispatch pause after seeked; keep play intent until
                        // the new position is ready, then explicitly resume once.
                        resumeIfNeeded();
                        return;
                    }
                    resumeAfterSeek = false;
                    el.__hxSeekResumeWanted = false;
                    state.isPlaying = false;
                    syncPlaybackControlState();
                    updateHeaderVisualIndicators();
                });
                el.addEventListener('playing', () => {
                    if (!live() || !['file', 'stream'].includes(state.sourceType)) return;
                    this.clearSourceSwitch();
                    resumeAfterSeek = false;
                    el.__hxSeekResumeWanted = false;
                    state.isPlaying = true;
                    syncPlaybackControlState();
                    updateHeaderVisualIndicators();
                });
                el.addEventListener('ended', () => {
                    if (!live()) return;
                    if (state.songs.length) nextTrack();
                    else {
                        state.isPlaying = false;
                        syncPlaybackControlState();
                        updateHeaderVisualIndicators();
                    }
                });
                el.addEventListener('error', () => {
                    if (!live()) return;
                    this.clearSourceSwitch();
                    el.__hxSeekResumeWanted = false;
                    if (!['file', 'stream'].includes(state.sourceType)) return;
                    state.isPlaying = false;
                    syncPlaybackControlState();
                    updateHeaderVisualIndicators();
                });
            },

            initLeadBackingMixer() {
                this.leadAudioEl = new Audio();
                this.backingAudioEl = new Audio();
                this.leadAudioEl.preload = 'auto';
                this.backingAudioEl.preload = 'auto';
                this.leadGainNode = this.ctx.createGain();
                this.backingGainNode = this.ctx.createGain();
                this.leadGainNode.gain.value = leadBackingMixer.leadGain;
                this.backingGainNode.gain.value = leadBackingMixer.backingGain;
                this.ctx.createMediaElementSource(this.leadAudioEl).connect(this.leadGainNode);
                this.ctx.createMediaElementSource(this.backingAudioEl).connect(this.backingGainNode);
                this.leadGainNode.connect(this.sourceBus);
                this.backingGainNode.connect(this.sourceBus);
                const setLbLabel = () => {
                    const b = document.getElementById('lb-play-btn');
                    const on = !this.leadAudioEl.paused || !this.backingAudioEl.paused;
                    if (b) b.textContent = on ? 'PAUSE LEAD + BACKING' : 'PLAY LEAD + BACKING';
                };
                // Keep the two stems locked: lead is the clock, backing follows if it drifts > 40 ms.
                const resync = () => {
                    const l = this.leadAudioEl, b = this.backingAudioEl;
                    if (!l.paused && !b.paused && Math.abs(l.currentTime - b.currentTime) > 0.04) {
                        try { b.currentTime = l.currentTime; } catch (_) {}
                    }
                };
                clearInterval(this._lbSyncTimer);
                this._lbSyncTimer = setInterval(resync, 400);
                [this.leadAudioEl, this.backingAudioEl].forEach(el => {
                    ['play', 'pause', 'ended'].forEach(ev => el.addEventListener(ev, setLbLabel));
                });
                this.leadAudioEl.addEventListener('ended', () => {
                    if (leadBackingMixer.backingUrl && !this.backingAudioEl.ended) this.backingAudioEl.pause();
                    setLbLabel();
                });
            },

            initPinkNoise() {
                const sr = this.ctx.sampleRate;
                const len = sr * 3;
                const buf = this.ctx.createBuffer(2, len, sr);
                for (let ch = 0; ch < 2; ch++) {
                    const out = buf.getChannelData(ch);
                    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
                    for (let i = 0; i < len; i++) {
                        const w = Math.random() * 2 - 1;
                        b0 = 0.99886 * b0 + w * 0.0555179;
                        b1 = 0.99332 * b1 + w * 0.0750759;
                        b2 = 0.96900 * b2 + w * 0.1538520;
                        b3 = 0.86650 * b3 + w * 0.3104856;
                        b4 = 0.55000 * b4 + w * 0.5329522;
                        b5 = -0.7616 * b5 - w * 0.0168980;
                        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.04;
                        b6 = w * 0.115926;
                    }
                }
                this.pinkNoiseNode = this.ctx.createBufferSource();
                this.pinkNoiseNode.buffer = buf;
                this.pinkNoiseNode.loop = true;
                this.pinkNoiseGain = this.ctx.createGain();
                this.pinkNoiseGain.gain.value = 0;
                this.pinkNoiseNode.connect(this.pinkNoiseGain);
                this.pinkNoiseGain.connect(this.sourceBus);
                this.pinkNoiseNode.start();
            },

            initSineSweep() {
                this.sweepOsc = this.ctx.createOscillator();
                this.sweepOsc.type = 'sine';
                this.sweepOsc.frequency.value = 40;
                this.sweepGain = this.ctx.createGain();
                this.sweepGain.gain.value = 0;
                this.sweepOsc.connect(this.sweepGain);
                this.sweepGain.connect(this.sourceBus);
                this.sweepOsc.start();
            },

            startSweepLoop() {
                clearInterval(this.sweepTimer);
                const runCycle = () => {
                    if (!this.ready || !state.isPlaying || state.sourceType !== 'sweep') return;
                    const now = this.ctx.currentTime;
                    this.sweepOsc.frequency.cancelScheduledValues(now);
                    this.sweepOsc.frequency.setValueAtTime(25, now);
                    this.sweepOsc.frequency.exponentialRampToValueAtTime(18000, now + 4.5);
                };
                runCycle();
                this.sweepTimer = setInterval(runCycle, 4600);
            },

            syncDsp() {
                if (!this.ready) return;
                const now = this.ctx.currentTime;
                const d = state.dsp;
                const isBypassed = d.bypass || d.autoBypassTriggered;

                // Relay Bypass vs Active DSP
                this.bypassGain.gain.setTargetAtTime(isBypassed ? 1 : 0, now, 0.015);
                this.dspChainGain.gain.setTargetAtTime(isBypassed ? 0 : 1, now, 0.015);

                // Loudness Match Compensation
                let loudnessCompDb = 0;
                if (d.loudnessMatch && !isBypassed) {
                    const boostSum = Math.max(0, d.bass) * 0.35 + Math.max(0, d.treble) * 0.25 + Math.max(0, d.clarity) * 0.25;
                    loudnessCompDb = -Math.min(6.0, boostSum);
                }
                this.inputGain.gain.setTargetAtTime(Math.pow(10, loudnessCompDb / 20), now, 0.02);

                // Tone & Biquad Filters
                this.mudCutFilter.gain.setTargetAtTime(-Math.abs(d.mudCut), now, 0.015);
                this.bassFilter.frequency.setTargetAtTime(d.bassFreq, now, 0.015);
                const totalBassDb = d.bass + (d.bassEnhance / 100) * 3.5;
                this.bassFilter.gain.setTargetAtTime(totalBassDb, now, 0.015);
                this.midFilter.gain.setTargetAtTime(d.mid, now, 0.015);
                this.trebleFilter.gain.setTargetAtTime(d.treble, now, 0.015);

                // 10-Band EQ
                d.eq10.forEach((g, idx) => {
                    this.eq10Filters[idx].gain.setTargetAtTime(g, now, 0.015);
                });

                // Vocal Clarity (2.8 kHz)
                this.vocalClarityFilter.gain.setTargetAtTime(d.clarity, now, 0.015);

                // Spatial Stereo Width (Mid/Side Matrix)
                const w = d.width / 100;
                const mid = 0.5;
                const side = 0.5 * w;
                const wn = w > 1 ? 1 / Math.sqrt(w) : 1; // R42-fix: cap worst-case gain growth when widening (was up to +6 dB at 200%)
                this.msLL.gain.setTargetAtTime((mid + side) * wn, now, 0.02);
                this.msLR.gain.setTargetAtTime((mid - side) * wn, now, 0.02);
                this.msRR.gain.setTargetAtTime((mid + side) * wn, now, 0.02);
                this.msRL.gain.setTargetAtTime((mid - side) * wn, now, 0.02);

                // Soundstage: stage distance uses a <= 7 ms inter-channel Haas cue.
                // Depth gently attenuates direct sound and increases reflection prominence.
                const stageNorm = Math.max(0, Math.min(1, d.stage / 100));
                // Equal delay on both channels: no inter-channel time/level skew, so the image stays centred.
                this.stageDelayL.delayTime.setTargetAtTime(stageNorm * 0.0060, now, 0.025);
                this.stageDelayR.delayTime.setTargetAtTime(stageNorm * 0.0060, now, 0.025);
                this.heightFilter.gain.setTargetAtTime(Math.max(0, Math.min(2.5, d.height * 0.025)), now, 0.025);
                const depthNorm = Math.max(0, Math.min(1, d.depth / 100));
                this.depthGain.gain.setTargetAtTime(Math.pow(10, (-1.2 * depthNorm) / 20), now, 0.025);

                // Concert Hall room: Size/Damping reshape the IR; Mix/Early/Late/Depth set levels;
                // Stage sets the wet pre-delay (distance). Dry is power-compensated so loudness stays steady.
                const sizeFactor = d.roomSize / 100;
                const mixNorm = d.roomMix / 100;
                const wetActive = mixNorm > 0.005;
                if (wetActive) this.ensureRoomIR(d.roomSize, d.roomDamping);
                const eG = wetActive ? mixNorm * (d.earlyRef / 100) * 1.4 * (0.85 + depthNorm * 0.30) : 0;
                const lG = wetActive ? mixNorm * (d.lateRef / 100) * 1.3 * (0.80 + depthNorm * 0.50) : 0;
                this.earlyMixGain.gain.setTargetAtTime(eG, now, 0.03);
                this.lateMixGain.gain.setTargetAtTime(lG, now, 0.03);
                const dryC = 1 / Math.sqrt(1 + eG * eG + lG * lG);
                this.roomDryL.gain.setTargetAtTime(dryC, now, 0.03);
                this.roomDryR.gain.setTargetAtTime(dryC, now, 0.03);
                this.roomWetIn.gain.setTargetAtTime(wetActive ? 1 : 0, now, 0.03);
                this.roomPreDelay.delayTime.setTargetAtTime((0.004 + 0.016 * stageNorm) * Math.min(1.5, sizeFactor), now, 0.05);

                // Shared Brickwall Peak Limiter & Monitor Gain
                this.sharedLimiter.threshold.setTargetAtTime(d.limiterOn ? d.limiterCeiling : 0, now, 0.015);
                this.sharedLimiter.ratio.setTargetAtTime(d.limiterOn ? 20 : 1, now, 0.015);
                this.monitorGain.gain.setTargetAtTime(Math.pow(10, d.monitorGain / 20), now, 0.015);

                // Auxiliary Test Generators
                const pinkActive = state.isPlaying && state.sourceType === 'pink';
                const sweepActive = state.isPlaying && state.sourceType === 'sweep';
                this.pinkNoiseGain.gain.setTargetAtTime(pinkActive ? 0.75 : 0, now, 0.02);
                this.sweepGain.gain.setTargetAtTime(sweepActive ? 0.16 : 0, now, 0.02);

                updateHeaderVisualIndicators();
            },

            /* (re)build the hall IR when Size/Damping change; crossfade old->new so there are no clicks.
 Lazy: nothing is built or convolved until Reverb Mix is raised above 0. */
            ensureRoomIR(size, damp) {
                if (!this.ready || !this.roomWetIn) return;
                const key = Math.round(size) + ':' + Math.round(damp);
                if (key === this.roomIRKey) return;
                clearTimeout(this.roomIRTimer);
                const run = () => {
                    this.roomIRTimer = null;
                    if (!this.ready) return;
                    try {
                        const irs = hxBuildHallIR(this.ctx, size, damp);
                        this._swapRoomConv('early', irs.early);
                        this._swapRoomConv('late', irs.late);
                        this.roomIRKey = key;
                    } catch (e) { console.warn('Concert Hall IR build failed:', e); }
                };
                if (!this.roomIRKey) run(); else this.roomIRTimer = setTimeout(run, 140);
            },

            _swapRoomConv(kind, buffer) {
                const ctx = this.ctx, now = ctx.currentTime;
                const out = kind === 'early' ? this.earlyMixGain : this.lateMixGain;
                const old = this.roomIR[kind];
                const conv = ctx.createConvolver();
                conv.normalize = false;
                conv.buffer = buffer;
                const g = ctx.createGain();
                g.gain.value = 0;
                this.roomWetIn.connect(conv);
                conv.connect(g);
                g.connect(out);
                g.gain.setTargetAtTime(1, now, 0.04);
                if (old) {
                    old.gain.gain.cancelScheduledValues(now);
                    old.gain.gain.setTargetAtTime(0, now, 0.04);
                    setTimeout(() => {
                        try { this.roomWetIn.disconnect(old.conv); } catch (_) {}
                        try { old.conv.disconnect(); old.gain.disconnect(); old.conv.buffer = null; } catch (_) {}
                    }, 500);
                }
                this.roomIR[kind] = { conv, gain: g };
            },

            stopGenerators() {
                clearInterval(this.seqTimer);
                clearInterval(this.sweepTimer);
                if (this.audioEl) this.audioEl.pause();
                if (this.leadAudioEl) this.leadAudioEl.pause();
                if (this.backingAudioEl) this.backingAudioEl.pause();
                if (this.ready) {
                    if (this.pinkNoiseGain) this.pinkNoiseGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.015);
                    if (this.sweepGain) this.sweepGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.015);
                }
            },

            startStudioSynth(track) {
                this.init();
                if (this.ctx.state === 'suspended') this.ctx.resume();
                this.stopGenerators();

                this.step = 0;
                const stepMs = (60 / (track.bpm || 100) / 4) * 1000;

                const tick = () => {
                    if (!state.isPlaying || state.sourceType !== 'synth') return;
                    const now = this.ctx.currentTime;
                    const s = this.step % 16;
                    const root = track.rootHz || 110;

                    // 1. Sub Kick Stem
                    if ((s % 4 === 0 || s === 10)) {
                        const osc = this.ctx.createOscillator();
                        const g = this.ctx.createGain();
                        osc.type = 'sine';
                        osc.frequency.setValueAtTime(root * 1.35, now);
                        osc.frequency.exponentialRampToValueAtTime(root * 0.48, now + 0.085);
                        g.gain.setValueAtTime(0.001, now);
                        g.gain.linearRampToValueAtTime(0.45, now + 0.008);
                        g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
                        osc.connect(g); g.connect(this.synthStem.bass);
                        osc.start(now); osc.stop(now + 0.36);
                    }

                    // 2. Warm Stereo Pad Stem
                    if (s % 8 === 0) {
                        const ratios = s === 0 ? [1, 1.189, 1.498, 1.782] : [0.891, 1.122, 1.335, 1.682];
                        ratios.forEach((r, idx) => {
                            const osc = this.ctx.createOscillator();
                            const lpf = this.ctx.createBiquadFilter();
                            const pan = this.ctx.createStereoPanner();
                            const g = this.ctx.createGain();
                            osc.type = idx % 2 === 0 ? 'triangle' : 'sawtooth';
                            osc.frequency.setValueAtTime(root * 2 * r, now);
                            pan.pan.setValueAtTime(((idx / 3) - 0.5) * 1.4, now);
                            lpf.type = 'lowpass'; lpf.Q.value = -3.0103; // Butterworth (Q in dB)
                            lpf.frequency.setValueAtTime(880, now);
                            lpf.frequency.exponentialRampToValueAtTime(2100, now + 0.65);
                            g.gain.setValueAtTime(0.0005, now);
                            g.gain.linearRampToValueAtTime(0.042, now + 0.16);
                            g.gain.exponentialRampToValueAtTime(0.0005, now + (stepMs * 7.5) / 1000);
                            osc.connect(lpf); lpf.connect(pan); pan.connect(g); g.connect(this.synthStem.other);
                            osc.start(now); osc.stop(now + (stepMs * 7.8) / 1000);
                        });
                    }

                    // 3. Crisp Hat & Sibilance Stem (6.6 kHz tests De-esser)
                    if (s % 2 === 1) {
                        const len = Math.floor(this.ctx.sampleRate * 0.032);
                        const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
                        const data = buf.getChannelData(0);
                        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
                        const src = this.ctx.createBufferSource();
                        src.buffer = buf;
                        const bpf = this.ctx.createBiquadFilter();
                        bpf.type = 'bandpass';
                        bpf.frequency.value = s % 4 === 3 ? 6600 : 9400;
                        bpf.Q.value = 1.4;
                        const pan = this.ctx.createStereoPanner();
                        pan.pan.value = s % 4 === 1 ? -0.35 : 0.35;
                        const g = this.ctx.createGain();
                        g.gain.setValueAtTime(s % 4 === 3 ? 0.055 : 0.032, now);
                        g.gain.exponentialRampToValueAtTime(0.0005, now + 0.03);
                        src.connect(bpf); bpf.connect(pan); pan.connect(g); g.connect(this.synthStem.drums);
                        src.start(now);
                    }

                    // 4. Vocal-Range Formant Lead Stem
                    if ((s === 2 || s === 6 || s === 11 || s === 14)) {
                        const notes = [2, 2.245, 2.67, 3.0];
                        const freq = root * notes[s % notes.length];
                        const osc = this.ctx.createOscillator();
                        const formant = this.ctx.createBiquadFilter();
                        const g = this.ctx.createGain();
                        osc.type = 'sawtooth';
                        osc.frequency.setValueAtTime(freq, now);
                        formant.type = 'bandpass';
                        formant.frequency.setValueAtTime(1450, now);
                        formant.Q.value = 2.2;
                        g.gain.setValueAtTime(0.001, now);
                        g.gain.linearRampToValueAtTime(0.075, now + 0.025);
                        g.gain.exponentialRampToValueAtTime(0.0005, now + 0.32);
                        osc.connect(formant); formant.connect(g); g.connect(this.synthStem.vocals);
                        osc.start(now); osc.stop(now + 0.34);
                    }

                    this.step++;
                };

                tick();
                this.seqTimer = setInterval(tick, stepMs);
            }
        };
