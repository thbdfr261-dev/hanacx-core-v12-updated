        /* ----------------------------------------------------------------------
 8. TAB 3: HANAC-X SOUND LAB (`ปรับแต่งเสียง`)
 ---------------------------------------------------------------------- */
        function statusBadgeHtml(statusKey) {
            const meta = PR116_STATUS_META[statusKey] || PR116_STATUS_META.connected;
            return `<span class="tnum micro-label px-1.5 py-0.5 aura-ctrl font-semibold ${meta.badgeClass}" title="${meta.desc}">${meta.label}</span>`;
        }

        function renderSoundLabActiveMode() {
            return state.labMode === 'quick' ? renderQuickLabView()
                : state.labMode === 'tone' ? renderProToneSection(state.dsp)
                : state.labMode === 'vocal' ? renderProVocalSection(state.dsp)
                : state.labMode === 'dynamics' ? renderProDynamicsSection(state.dsp)
                : state.labMode === 'spatial' ? renderProSpatialSection(state.dsp)
                : renderNeuralMonitorView();
        }

        function updateSoundLabMode(mode) {
            const allowed = ['quick', 'tone', 'vocal', 'dynamics', 'spatial', 'neural'];
            if (allowed.indexOf(mode) < 0 || state.labMode === mode) return;
            state.labMode = mode;
            document.querySelectorAll('.hx-soundlab-mode-btn').forEach(button => {
                const active = button.dataset.labMode === mode;
                button.classList.toggle('is-active', active);
                button.classList.toggle('aura-accent-pill', active);
                button.classList.toggle('shadow-sm', active);
                button.classList.toggle('opacity-90', !active);
                button.setAttribute('aria-pressed', String(active));
            });
            const workspace = document.getElementById('hx-soundlab-workspace');
            if (!workspace) { renderApp(); return; }
            workspace.innerHTML = renderSoundLabActiveMode();
            if (window.lucide) lucide.createIcons();
            // Draw only the visual scopes which now exist; audio/DSP nodes are not re-created.
            try { if (typeof drawSpectrumAndCurveCanvas === 'function') drawSpectrumAndCurveCanvas(); } catch (_) {}
            try { if (typeof drawGoniometerCanvas === 'function') drawGoniometerCanvas(); } catch (_) {}
        }

        function renderSoundLabTab() {
            const nStatus = state.neural.outOfSyncSim
                ? 'OUT-OF-SYNC'
                : !state.isPlaying
                ? 'PASSIVE'
                : state.neural.assistEnabled && state.neural.activeHint
                ? 'HINT READY'
                : 'ANALYZING';

            const subModes = [
                { id: 'quick', label: 'Quick Lab' },
                { id: 'tone', label: 'Tone & EQ' },
                { id: 'vocal', label: 'Vocal & Clarity' },
                { id: 'dynamics', label: 'Bass & Dynamics' },
                { id: 'spatial', label: 'Spatial & Room' },
                { id: 'neural', label: 'Neural & Monitor' }
            ];
            // หมวด I/O & Runtime ถูกลบแล้ว: ถ้าค่าที่บันทึกไว้ยังเป็น 'integration' ให้กลับไป Quick Lab
            if (!subModes.some(m => m.id === state.labMode)) state.labMode = 'quick';

            return `
                <div class="flex flex-col gap-4">
                    <!-- 1. LIVE PR #116 SIGNAL FLOW ARCHITECTURE STRIP -->
                    <div class="aura-card p-3.5 flex flex-col gap-2.5">

                        <!-- Main Serial Pipeline Nodes -->
                        <div class="grid grid-cols-3 sm:grid-cols-6 gap-1.5 tnum micro-label">
                            ${[
                                { step: '01', name: 'Input', sub: state.isPlaying ? state.sourceType.toUpperCase() : 'IDLE', active: state.isPlaying },
                                { step: '02', name: 'Float32 Q', sub: `${state.system.bufferQueueSize} frm`, active: state.isPlaying },
                                { step: '03', name: 'DSP Worker', sub: `${state.system.dspProcTimeMs.toFixed(2)}ms`, active: !state.dsp.bypass && !state.dsp.autoBypassTriggered },
                                { step: '04', name: 'Biquad/De-ess', sub: state.dsp.deEsserOn ? 'DE-ESS ON' : 'BYPASS', active: !state.dsp.bypass },
                                { step: '05', name: 'Limiter', sub: state.dsp.limiterOn ? `${state.dsp.limiterCeiling}dB` : 'OFF', active: state.dsp.limiterOn },
                                { step: '06', name: 'Worklet Out', sub: `${state.system.sampleRateTarget / 1000}kHz`, active: state.isPlaying }
                            ].map(node => `
                                <div class="p-2 ${node.active ? 'aura-card-active' : 'aura-subsurface opacity-60'} flex flex-col justify-between">
                                    <div class="flex items-center justify-between">
                                        <span class="micro-label" style="color: var(--text-muted);">${node.step}</span>
                                        <span class="w-1.5 h-1.5 rounded-full" style="background-color: ${node.active ? 'var(--accent)' : 'var(--text-muted)'};"></span>
                                    </div>
                                    <span class="font-semibold truncate mt-0.5">${node.name}</span>
                                    <span class="micro-label truncate" style="color: var(--text-secondary);">${node.sub}</span>
                                </div>
                            `).join('')}
                        </div>

                    </div>

                    <!-- 2. SOUND LAB 6 SUB-MODE SWITCHER -->
                    <nav class="aura-card hx-soundlab-mode-grid" aria-label="หมวดปรับแต่งเสียง">
                        ${subModes.map(m => `
                            <button type="button" data-lab-mode="${m.id}" aria-pressed="${state.labMode === m.id}" onclick="updateSoundLabMode('${m.id}')" class="hx-soundlab-mode-btn aura-ctrl micro-label font-semibold transition-all ${state.labMode === m.id ? 'is-active aura-accent-pill shadow-sm' : 'opacity-90 hover:opacity-100'}">
                                <span>${m.label}</span>
                            </button>
                        `).join('')}
                    </nav>

                    <!-- 3. ACTIVE SUB-MODE WORKSPACE -->
                    <section id="hx-soundlab-workspace" aria-live="off">
                        ${renderSoundLabActiveMode()}
                    </section>
                </div>
            `;
        }

        /* --- Base Quick Lab View (Enhanced by hanac-x-upgrade.js below) --- */
        function renderQuickLabView() {
            const d = state.dsp;
            return `
                <div class="flex flex-col gap-4">
                    <div class="aura-card p-4 flex flex-col gap-2.5">
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-semibold">Real-Time Acoustic Response</span>
                            <span id="quick-rms-readout" class="tnum micro-label" style="color: var(--text-secondary);">STANDBY</span>
                        </div>
                        <div class="w-full h-[160px] aura-subsurface overflow-hidden">
                            <canvas id="lab-spectrum-canvas" class="w-full h-full block"></canvas>
                        </div>
                    </div>
                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div class="aura-card p-4 flex flex-col gap-2">
                            <span class="text-xs font-semibold">Bass</span>
                            <input type="range" min="-12" max="12" step="0.5" value="${d.bass}" oninput="updateDspParam('bass', this.value)" class="hx-slider w-full">
                        </div>
                    </div>
                </div>
            `;
        }

        function renderProToneSection(d) {
            const indices = state.eqBandCount === 5 ? [0, 2, 5, 7, 9] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
            return `
                <div class="flex flex-col gap-4">
                    <!-- Core Tone Controls -->
                    <div class="aura-card p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">Bass Gain ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-bass" class="tnum font-semibold">${fmtSignedDb(d.bass)}</span>
                            </div>
                            <input type="range" min="-12" max="12" step="0.5" value="${d.bass}" oninput="updateDspParam('bass', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">Bass Frequency (40–250 Hz) ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-bassFreq" class="tnum font-semibold">${d.bassFreq} Hz</span>
                            </div>
                            <input type="range" min="40" max="250" step="5" value="${d.bassFreq}" oninput="updateDspParam('bassFreq', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">Mid (1 kHz) ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-mid" class="tnum font-semibold">${fmtSignedDb(d.mid)}</span>
                            </div>
                            <input type="range" min="-12" max="12" step="0.5" value="${d.mid}" oninput="updateDspParam('mid', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">Treble (10 kHz) ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-treble" class="tnum font-semibold">${fmtSignedDb(d.treble)}</span>
                            </div>
                            <input type="range" min="-12" max="12" step="0.5" value="${d.treble}" oninput="updateDspParam('treble', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="sm:col-span-2 flex flex-col gap-1.5 pt-2 border-t" style="border-color: var(--border-hairline);">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">Mud Cut (280 Hz ลดเสียงขุ่นมัว) ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-mudCut" class="tnum font-semibold">-${d.mudCut.toFixed(1)} dB</span>
                            </div>
                            <input type="range" min="0" max="6" step="0.2" value="${d.mudCut}" oninput="updateDspParam('mudCut', this.value)" class="hx-slider w-full">
                        </div>
                    </div>

                    <!-- 5 / 10-Band Biquad EQ -->
                    <div class="aura-card p-5 flex flex-col gap-3.5">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <div class="flex items-center gap-2">
                                <span class="text-xs font-semibold">Biquad Graphic / Parametric EQ · ลากจุดบนกราฟได้</span>
                                ${statusBadgeHtml('wired')}
                            </div>
                            <div class="flex items-center gap-1">
                                <button onclick="state.eqBandCount = 5; renderApp();" class="px-2.5 py-1 aura-ctrl tnum micro-label font-semibold ${state.eqBandCount === 5 ? 'aura-accent-pill' : 'aura-subsurface'}">5-Band</button>
                                <button onclick="state.eqBandCount = 10; renderApp();" class="px-2.5 py-1 aura-ctrl tnum micro-label font-semibold ${state.eqBandCount === 10 ? 'aura-accent-pill' : 'aura-subsurface'}">10-Band</button>
                                <button onclick="resetEq10Bands()" class="px-2.5 py-1 aura-ctrl aura-subsurface tnum micro-label">Flat</button>
                            </div>
                        </div>

                        <div class="w-full h-[130px] aura-subsurface overflow-hidden">
                            <canvas id="lab-spectrum-canvas" class="w-full h-full block"></canvas>
                        </div>

                        <div class="grid ${state.eqBandCount === 5 ? 'grid-cols-5' : 'grid-cols-5 sm:grid-cols-10'} gap-2">
                            ${indices.map(idx => {
                                const f = EQ10_FREQS[idx];
                                const label = f >= 1000 ? `${f / 1000}k` : `${f}`;
                                return `
                                    <div class="p-2 aura-subsurface flex flex-col items-center gap-1.5">
                                        <span id="eq10-val-${idx}" class="tnum micro-label font-semibold">${d.eq10[idx] >= 0 ? '+' : ''}${d.eq10[idx].toFixed(1)}</span>
                                        <input type="range" min="-12" max="12" step="0.5" value="${d.eq10[idx]}" oninput="updateEq10Band(${idx}, this.value)" class="hx-slider w-full">
                                        <span class="tnum micro-label" style="color: var(--text-muted);">${label}</span>
                                    </div>
                                `;
                            }).join('')}
                        </div>
                    </div>
                </div>
            `;
        }

        function renderProVocalSection(d) {
            return `
                <div class="aura-card p-5 flex flex-col gap-4">
                    <div class="flex items-center justify-between gap-2">
                        <div>
                            <h3 class="text-xs font-semibold">Vocal &amp; Sibilance Control Chain</h3>
                            <p class="micro-label mt-0.5" style="color: var(--text-secondary);">จัดการความชัดเสียงร้อง 2.8 kHz และลดเสียงเสียดหู ซ/ส/ช ย่าน 6.5 kHz</p>
                        </div>
                        <button onclick="updateDspParam('deEsserOn', !state.dsp.deEsserOn); renderApp();" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${d.deEsserOn ? 'aura-accent-pill' : 'aura-subsurface'}">
                            DE-ESSER: ${d.deEsserOn ? 'ON' : 'OFF'}
                        </button>
                    </div>

                    <!-- Live Sibilance Reduction Meter -->
                    <div class="p-3.5 aura-subsurface flex flex-col gap-1.5">
                        <div class="flex justify-between tnum micro-label">
                            <span style="color: var(--text-secondary);">LIVE SIBILANCE ATTENUATION (6.5 kHz)</span>
                            <span id="deesser-gr-label" class="font-semibold">0.0 dB</span>
                        </div>
                        <div class="w-full h-2 rounded-full overflow-hidden" style="background: var(--border-hairline);">
                            <div id="deesser-gr-bar" class="h-full transition-all duration-75" style="width: 0%; background: var(--accent);"></div>
                        </div>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">Vocal Clarity (2.8 kHz) ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-clarity" class="tnum font-semibold">+${d.clarity.toFixed(1)} dB</span>
                            </div>
                            <input type="range" min="0" max="9" step="0.5" value="${d.clarity}" oninput="updateDspParam('clarity', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">De-esser Depth (0–8 dB) ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-deEsserDepth" class="tnum font-semibold">${d.deEsserDepth.toFixed(1)} dB</span>
                            </div>
                            <input type="range" min="0" max="8" step="0.5" value="${d.deEsserDepth}" oninput="updateDspParam('deEsserDepth', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">De-esser Threshold ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-deEsserThresh" class="tnum font-semibold">${d.deEsserThresh.toFixed(0)} dB</span>
                            </div>
                            <input type="range" min="-36" max="-6" step="1" value="${d.deEsserThresh}" oninput="updateDspParam('deEsserThresh', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">Transient Preservation ${statusBadgeHtml('wired')}</span>
                                <span id="val-pro-transientKeep" class="tnum font-semibold">${d.transientKeep}%</span>
                            </div>
                            <input type="range" min="0" max="100" step="5" value="${d.transientKeep}" oninput="updateDspParam('transientKeep', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="sm:col-span-2 flex items-center justify-between p-3 aura-subsurface">
                            <div>
                                <span class="text-xs font-medium flex items-center gap-1.5">Sibilance Guard ${statusBadgeHtml('wired')}</span>
                                <span class="micro-label" style="color: var(--text-secondary);">ล็อกเพดานเสียงแหลมจัดอัตโนมัติ</span>
                            </div>
                            <button onclick="updateDspParam('sibilanceGuard', !state.dsp.sibilanceGuard); renderApp();" class="px-3 py-1 aura-ctrl tnum micro-label font-semibold ${d.sibilanceGuard ? 'aura-accent-pill' : 'aura-card'}">
                                ${d.sibilanceGuard ? 'ACTIVE' : 'OFF'}
                            </button>
                        </div>
                    </div>
                </div>
            `;
        }

        function renderProDynamicsSection(d) {
            return `
                <div class="aura-card p-5 flex flex-col gap-4">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h3 class="text-xs font-semibold">Bass Enhancement, Loudness &amp; Shared Limiter</h3>
                            <p class="micro-label mt-0.5" style="color: var(--text-secondary);">ป้องกันสัญญาณเกินและสลับ Bypass อัตโนมัติเมื่อเกิด Process Failure</p>
                        </div>
                        <button onclick="triggerPluginFailureTest()" class="px-3 py-1.5 aura-ctrl aura-subsurface tnum micro-label font-semibold">
                            ${d.autoBypassTriggered ? 'Reset Auto-Bypass' : 'Simulate Process Failure'}
                        </button>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">Bass Enhancement ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-bassEnhance" class="tnum font-semibold">${d.bassEnhance}%</span>
                            </div>
                            <input type="range" min="0" max="100" step="5" value="${d.bassEnhance}" oninput="updateDspParam('bassEnhance', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">Monitor Gain ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-monitorGain" class="tnum font-semibold">${fmtSignedDb(d.monitorGain)}</span>
                            </div>
                            <input type="range" min="-12" max="6" step="0.5" value="${d.monitorGain}" oninput="updateDspParam('monitorGain', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs">
                                <span class="font-medium flex items-center gap-1.5">Shared Peak Limiter Ceiling ${statusBadgeHtml('connected')}</span>
                                <span id="val-pro-limiterCeiling" class="tnum font-semibold">${d.limiterCeiling.toFixed(1)} dBFS</span>
                            </div>
                            <input type="range" min="-6" max="-0.1" step="0.1" value="${d.limiterCeiling}" oninput="updateDspParam('limiterCeiling', this.value)" class="hx-slider w-full">
                        </div>

                        <div class="flex items-center justify-between p-3 aura-subsurface">
                            <div>
                                <span class="text-xs font-medium flex items-center gap-1.5">Brickwall Limiter ${statusBadgeHtml('connected')}</span>
                                <span class="micro-label" style="color: var(--text-secondary);">ตัดยอดพีคเกินเพดาน</span>
                            </div>
                            <button onclick="updateDspParam('limiterOn', !state.dsp.limiterOn); renderApp();" class="px-3 py-1 aura-ctrl tnum micro-label font-semibold ${d.limiterOn ? 'aura-accent-pill' : 'aura-card'}">
                                ${d.limiterOn ? 'ON' : 'OFF'}
                            </button>
                        </div>

                        <div class="sm:col-span-2 flex items-center justify-between p-3 aura-subsurface">
                            <div>
                                <span class="text-xs font-medium flex items-center gap-1.5">Loudness Match ${statusBadgeHtml('connected')}</span>
                                <span class="micro-label" style="color: var(--text-secondary);">ชดเชยความดังอัตโนมัติเมื่อบูสต์ EQ เพื่อไม่ให้หลอกหู</span>
                            </div>
                            <button onclick="updateDspParam('loudnessMatch', !state.dsp.loudnessMatch); renderApp();" class="px-3 py-1 aura-ctrl tnum micro-label font-semibold ${d.loudnessMatch ? 'aura-accent-pill' : 'aura-card'}">
                                ${d.loudnessMatch ? 'ON' : 'OFF'}
                            </button>
                        </div>
                    </div>
                </div>
            `;
        }

                function loadLeadBackingTrack(kind, files) {
            const file = files && files[0];
            if (!file || !['lead', 'backing'].includes(kind)) return;
            hxAudio.init();
            const key = kind === 'lead' ? 'leadUrl' : 'backingUrl';
            const nameKey = kind === 'lead' ? 'leadName' : 'backingName';
            const el = kind === 'lead' ? hxAudio.leadAudioEl : hxAudio.backingAudioEl;
            if (leadBackingMixer[key]) URL.revokeObjectURL(leadBackingMixer[key]);
            leadBackingMixer[key] = URL.createObjectURL(file);
            leadBackingMixer[nameKey] = file.name;
            el.src = leadBackingMixer[key];
            el.load();
            const nameEl = document.getElementById(`lb-${kind}-name`);
            if (nameEl) nameEl.textContent = file.name;
            showToast(`${kind === 'lead' ? 'Lead' : 'Backing'} track loaded`);
        }

        async function toggleLeadBackingPlayback() {
            hxAudio.init();
            if (!leadBackingMixer.leadUrl && !leadBackingMixer.backingUrl) {
                showToast('เลือกไฟล์ Lead หรือ Backing ก่อน');
                return;
            }
            try {
                if (hxAudio.ctx.state === 'suspended') await hxAudio.ctx.resume();
                const els = [hxAudio.leadAudioEl, hxAudio.backingAudioEl];
                const playing = els.some(el => !el.paused);
                if (playing) els.forEach(el => el.pause());
                else {
                    const active = els.filter((el, i) => i === 0 ? !!leadBackingMixer.leadUrl : !!leadBackingMixer.backingUrl);
                    if (active.length === 2) { try { els[1].currentTime = els[0].currentTime; } catch (_) {} }
                    await Promise.all(active.map(el => el.play()));
                }
                const btn = document.getElementById('lb-play-btn');
                if (btn) btn.textContent = playing ? 'PLAY LEAD + BACKING' : 'PAUSE LEAD + BACKING';
            } catch (err) {
                showToast(`เล่น Lead/Backing ไม่สำเร็จ: ${err.message || err}`);
            }
        }

        function setLeadBackingGain(kind, value) {
            const v = Math.max(0, Math.min(1.5, Number(value) / 100));
            if (kind === 'lead') {
                leadBackingMixer.leadGain = v;
                if (hxAudio.ready) hxAudio.leadGainNode.gain.setTargetAtTime(v, hxAudio.ctx.currentTime, 0.015);
            } else if (kind === 'backing') {
                leadBackingMixer.backingGain = v;
                if (hxAudio.ready) hxAudio.backingGainNode.gain.setTargetAtTime(v, hxAudio.ctx.currentTime, 0.015);
            }
            const valueEl = document.getElementById(`lb-${kind}-gain-value`);
            if (valueEl) valueEl.textContent = `${Math.round(v * 100)}%`;
        }

        /* Concert Hall is now a real ON/OFF switch (name kept: both Soundstage cards call it).
 ON = remember the current 9 spatial values, then apply the Concert Hall preset.
 OFF = put the remembered values back (neutral defaults if nothing was remembered). */
        const CONCERT_KEYS = ['width', 'stage', 'depth', 'height', 'roomMix', 'roomSize', 'roomDamping', 'earlyRef', 'lateRef'];
        const CONCERT_PRESET = { width: 132, stage: 62, depth: 58, height: 24, roomMix: 30, roomSize: 132, roomDamping: 30, earlyRef: 52, lateRef: 44 };
        const CONCERT_NEUTRAL = { width: 100, stage: 50, depth: 30, height: 0, roomMix: 0, roomSize: 100, roomDamping: 35, earlyRef: 20, lateRef: 15 };
        state.concertHall = { on: false, snap: null };
        try {
            const cs = JSON.parse(localStorage.getItem('aura.concert.v1') || 'null');
            if (cs && typeof cs === 'object') {
                state.concertHall.on = cs.on === true;
                if (cs.snap && typeof cs.snap === 'object') state.concertHall.snap = cs.snap;
            }
        } catch (_) {}
        function concertHallOn() { return !!(state.concertHall && state.concertHall.on); }
        window.concertHallOn = concertHallOn;
        function applyConcertHallPreset() {
            const ch = state.concertHall || (state.concertHall = { on: false, snap: null });
            if (!ch.on) {
                ch.snap = CONCERT_KEYS.reduce((o, k) => (o[k] = state.dsp[k], o), {});
                ch.on = true;
                CONCERT_KEYS.forEach(k => { state.dsp[k] = CONCERT_PRESET[k]; });
            } else {
                const back = ch.snap || {};
                CONCERT_KEYS.forEach(k => { state.dsp[k] = Number.isFinite(back[k]) ? back[k] : CONCERT_NEUTRAL[k]; });
                ch.on = false; ch.snap = null;
            }
            try { localStorage.setItem('aura.concert.v1', JSON.stringify({ on: ch.on, snap: ch.snap })); } catch (_) {}
            if (hxAudio.ready) hxAudio.syncDsp();
            HANACX_BRIDGE.dispatch('DSP_SYNC', { preset: ch.on ? 'Concert Hall' : 'Concert Hall Off' });
            renderApp();
            showToast(ch.on ? 'เปิด Concert Hall แล้ว' : 'ปิด Concert Hall แล้ว (คืนค่าเดิม)');
            try { if (window.chRefresh) window.chRefresh(); } catch (_) {}
        }
        /* reset the Soundstage (9 spatial values) to factory defaults and switch Concert Hall off */
        function resetSoundstage() {
            const ch = state.concertHall || (state.concertHall = { on: false, snap: null });
            CONCERT_KEYS.forEach(k => { state.dsp[k] = CONCERT_NEUTRAL[k]; });
            ch.on = false; ch.snap = null;
            try { localStorage.setItem('aura.concert.v1', JSON.stringify({ on: false, snap: null })); } catch (_) {}
            if (hxAudio.ready) hxAudio.syncDsp();
            HANACX_BRIDGE.dispatch('DSP_SYNC', { preset: 'Soundstage Reset' });
            renderApp();
            showToast('คืนค่าเริ่มต้น Soundstage แล้ว');
        }

function renderProSpatialSection(d) {
            return `
                <div class="aura-card p-5 flex flex-col gap-4">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h3 class="text-xs font-semibold">SOUNDSTAGE · CONCERT HALL</h3>
                            <p class="micro-label mt-0.5" style="color: var(--text-secondary);">
                                ปรับผ่าน Web Audio graph จริง: M/S Width, Haas Stage, Depth attenuation และ Room reflections
                            </p>
                        </div>
                        <div class="flex items-center gap-2 shrink-0"><button onclick="resetSoundstage()" class="px-3 py-2 aura-ctrl aura-subsurface tnum micro-label font-semibold" aria-label="Reset Soundstage">RESET</button><button onclick="applyConcertHallPreset()" role="switch" aria-checked="${window.concertHallOn && window.concertHallOn() ? 'true' : 'false'}" class="px-3 py-2 aura-ctrl tnum micro-label font-semibold ${window.concertHallOn && window.concertHallOn() ? 'aura-accent-pill' : 'aura-subsurface'}">CONCERT HALL · ${window.concertHallOn && window.concertHallOn() ? 'ON' : 'OFF'}</button></div>
                    </div>
                    <div class="aura-subsurface p-3 flex flex-col gap-3">
                        <div class="flex items-center justify-between gap-2">
                            <div><span class="tnum micro-label font-semibold">LEAD &amp; BACKING DECK</span><p class="micro-label" style="color:var(--text-secondary)">โหลดสเต็มสองไฟล์แยกกัน แล้วมิกซ์เข้าท่อ DSP เดิม</p></div>
                            <button id="lb-play-btn" onclick="toggleLeadBackingPlayback()" class="px-3 py-2 aura-ctrl aura-accent-pill tnum micro-label font-semibold">${(hxAudio.leadAudioEl && !hxAudio.leadAudioEl.paused) || (hxAudio.backingAudioEl && !hxAudio.backingAudioEl.paused) ? 'PAUSE LEAD + BACKING' : 'PLAY LEAD + BACKING'}</button>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div class="aura-card p-3 flex flex-col gap-2">
                                <strong class="text-xs">LEAD</strong>
                                <span id="lb-lead-name" class="micro-label truncate" style="color:var(--text-secondary)">${escHtml(leadBackingMixer.leadName)}</span>
                                <button onclick="document.getElementById('input-lead-track').click()" class="px-3 py-2 aura-ctrl aura-subsurface micro-label">เลือกไฟล์ Lead</button>
                                <label class="micro-label">Level <span id="lb-lead-gain-value" class="tnum">${Math.round(leadBackingMixer.leadGain * 100)}%</span></label>
                                <input type="range" min="0" max="150" value="${Math.round(leadBackingMixer.leadGain * 100)}" oninput="setLeadBackingGain('lead', this.value)" class="hx-slider w-full">
                            </div>
                            <div class="aura-card p-3 flex flex-col gap-2">
                                <strong class="text-xs">BACKING</strong>
                                <span id="lb-backing-name" class="micro-label truncate" style="color:var(--text-secondary)">${escHtml(leadBackingMixer.backingName)}</span>
                                <button onclick="document.getElementById('input-backing-track').click()" class="px-3 py-2 aura-ctrl aura-subsurface micro-label">เลือกไฟล์ Backing</button>
                                <label class="micro-label">Level <span id="lb-backing-gain-value" class="tnum">${Math.round(leadBackingMixer.backingGain * 100)}%</span></label>
                                <input type="range" min="0" max="150" value="${Math.round(leadBackingMixer.backingGain * 100)}" oninput="setLeadBackingGain('backing', this.value)" class="hx-slider w-full">
                            </div>
                        </div>
                        <p class="micro-label" style="color:var(--text-muted)">เป็น 2-track stem mixer สำหรับไฟล์ Lead/Backing ที่ผู้ใช้เตรียมมา ไม่ใช่ AI source separation; ทั้งสองแทร็กผ่าน DSP master chain เดิม</p>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between items-center text-xs"><span class="font-medium">WIDTH · Stereo M/S</span><span id="val-pro-width" class="tnum font-semibold">${d.width}%</span></div>
                            <input type="range" min="0" max="200" step="2" value="${d.width}" oninput="updateDspParam('width', this.value)" class="hx-slider w-full">
                        </div>
                        <div class="flex flex-col gap-1.5">
                        <div class="flex justify-between items-center text-xs"><span class="font-medium">BASS-MONO · Low-End Center</span><span id="val-pro-bassMonoHz" class="tnum font-semibold">${d.bassMonoHz || 0} Hz</span></div>
                        <input type="range" min="0" max="250" step="5" value="${d.bassMonoHz || 0}" oninput="updateDspParam('bassMonoHz', this.value)" class="hx-slider w-full">
                        </div>
                        <div class="hx-native-note micro-label" style="color:var(--text-secondary)">โหมด Native: Stage / Depth / Height / Reverb / IR ใช้ได้เฉพาะ Web Audio จึงซ่อนไว้ในขณะเล่นแบบ Native</div>
                        <div class="flex flex-col gap-1.5" data-hx-web-only>
                            <div class="flex justify-between items-center text-xs"><span class="font-medium">STAGE · Apparent Distance</span><span id="val-pro-stage" class="tnum font-semibold">${d.stage}%</span></div>
                            <input type="range" min="0" max="100" step="1" value="${d.stage}" oninput="updateDspParam('stage', this.value)" class="hx-slider w-full">
                        </div>
                        <div class="flex flex-col gap-1.5" data-hx-web-only>
                            <div class="flex justify-between items-center text-xs"><span class="font-medium">DEPTH · Front / Back</span><span id="val-pro-depth" class="tnum font-semibold">${d.depth}%</span></div>
                            <input type="range" min="0" max="100" step="1" value="${d.depth}" oninput="updateDspParam('depth', this.value)" class="hx-slider w-full">
                        </div>
                        <div class="flex flex-col gap-1.5" data-hx-web-only>
                            <div class="flex justify-between items-center text-xs"><span class="font-medium">HEIGHT · Spectral Cue</span><span id="val-pro-height" class="tnum font-semibold">${d.height}%</span></div>
                            <input type="range" min="0" max="100" step="1" value="${d.height}" oninput="updateDspParam('height', this.value)" class="hx-slider w-full">
                        </div>
                        <div class="flex flex-col gap-1.5" data-hx-web-only>
                            <div class="flex justify-between items-center text-xs"><span class="font-medium">CONCERT HALL · Reverb Mix</span><span id="val-pro-roomMix" class="tnum font-semibold">${d.roomMix}%</span></div>
                            <input type="range" min="0" max="100" step="1" value="${d.roomMix}" oninput="updateDspParam('roomMix', this.value)" class="hx-slider w-full">
                        </div>
                        <div class="flex flex-col gap-1.5" data-hx-web-only>
                            <div class="flex justify-between items-center text-xs"><span class="font-medium">ROOM SIZE</span><span id="val-pro-roomSize" class="tnum font-semibold">${d.roomSize}%</span></div>
                            <input type="range" min="65" max="150" step="1" value="${d.roomSize}" oninput="updateDspParam('roomSize', this.value)" class="hx-slider w-full">
                        </div>
                        <div class="flex flex-col gap-1.5" data-hx-web-only>
                            <div class="flex justify-between items-center text-xs"><span class="font-medium">DAMPING</span><span id="val-pro-roomDamping" class="tnum font-semibold">${d.roomDamping}%</span></div>
                            <input type="range" min="5" max="80" step="1" value="${d.roomDamping}" oninput="updateDspParam('roomDamping', this.value)" class="hx-slider w-full">
                        </div>
                        <div class="flex flex-col gap-1.5" data-hx-web-only>
                            <div class="flex justify-between items-center text-xs"><span class="font-medium">EARLY REFLECTIONS</span><span id="val-pro-earlyRef" class="tnum font-semibold">${d.earlyRef}%</span></div>
                            <input type="range" min="0" max="100" step="1" value="${d.earlyRef}" oninput="updateDspParam('earlyRef', this.value)" class="hx-slider w-full">
                        </div>
                        <div class="flex flex-col gap-1.5" data-hx-web-only>
                            <div class="flex justify-between items-center text-xs"><span class="font-medium">LATE REFLECTIONS</span><span id="val-pro-lateRef" class="tnum font-semibold">${d.lateRef}%</span></div>
                            <input type="range" min="0" max="100" step="1" value="${d.lateRef}" oninput="updateDspParam('lateRef', this.value)" class="hx-slider w-full">
                        </div>
                    </div>
                    <div class="aura-subsurface p-3 flex flex-col gap-1">
                        <span class="tnum micro-label font-semibold">SIGNAL NOTES</span>
                        <p class="micro-label" style="color:var(--text-secondary)">แผงด้านบนวัดภาพสเตอริโอจริงจากสัญญาณ (ไม่ใช่การวาดตามค่าที่ตั้ง) · Stage ใช้ Haas delay สูงสุด 7 ms; Height เป็น high-shelf cue สูงสุด +2.5 dB ไม่ใช่ HRTF/binaural 3D. Concert Hall ใช้ห้องสังเคราะห์แบบ convolution สเตอริโอจริง (สร้าง IR ในเครื่อง) ไม่ใช่ IR ที่วัดจากห้องจริง หรือ RT60-certified reverb.</p>
                        <p class="micro-label" style="color:var(--text-secondary)">LEAD / BACKING และ 4-stem isolation จะเปิดเป็นการแยกจริงได้เมื่อเชื่อม model inference ที่ส่ง PCM stems แยกช่องแล้วเท่านั้น; UI meter ไม่ถือเป็นผลแยกเสียงจริง.</p>
                    </div>
                </div>
            `;
        }

        function renderNeuralMonitorView() {
            const m = state.neural.metrics;
            const neuralRows = [
                { key: 'tonalAttention', label: 'Tonal Attention', val: m.tonalAttention },
                { key: 'temporalNovelty', label: 'Temporal Novelty', val: m.temporalNovelty },
                { key: 'temporalPersistence', label: 'Temporal Persistence', val: m.temporalPersistence },
                { key: 'competitionSelectivity', label: 'Competition Selectivity', val: m.competitionSelectivity },
                { key: 'stereoAsymmetry', label: 'Stereo Asymmetry', val: m.stereoAsymmetry },
                { key: 'noiseAttention', label: 'Noise Attention', val: m.noiseAttention },
                { key: 'bandSensitivity', label: 'Band Sensitivity', val: m.bandSensitivity },
                { key: 'evidenceStrength', label: 'Evidence Strength', val: m.evidenceStrength }
            ];

            return `
                <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <!-- LEFT: NEURAL AUDIO INTELLIGENCE -->
                    <div class="aura-card p-5 flex flex-col gap-3.5">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <div class="flex items-center gap-1.5">
                                    <h3 class="text-xs font-semibold">Neural Observer (Read-Only)</h3>
                                    ${statusBadgeHtml('connected')}
                                </div>
                                <p class="micro-label mt-0.5" style="color: var(--text-secondary);">วิเคราะห์ลักษณะเสียงคู่ขนาน ไม่แก้ไข PCM โดยตรง</p>
                            </div>

                            <button onclick="state.neural.assistEnabled = !state.neural.assistEnabled; renderApp();" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${state.neural.assistEnabled ? 'aura-accent-pill' : 'aura-subsurface'}">
                                Assist: ${state.neural.assistEnabled ? 'PERMITTED' : 'OFF'}
                            </button>
                        </div>

                        ${state.neural.outOfSyncSim ? `
                            <div class="p-3 aura-subsurface border border-red-500/40 text-xs text-red-400 flex items-center justify-between gap-2">
                                <span>ข้อมูลวิเคราะห์ส่งไม่ทันเวลา (Worker Late / Out-of-Sync)</span>
                                <button onclick="state.neural.outOfSyncSim = false; renderApp();" class="px-2.5 py-1 aura-ctrl bg-red-500/20 tnum micro-label font-semibold shrink-0">Recover</button>
                            </div>
                        ` : ''}

                        ${state.neural.assistEnabled && !state.neural.outOfSyncSim ? `
                            <div class="p-3 aura-subsurface aura-accent-soft flex items-center justify-between gap-2">
                                <div class="min-w-0">
                                    <span class="tnum micro-label uppercase font-bold block">NEURAL HINT READY</span>
                                    <p id="neural-hint-text" class="text-xs font-medium truncate">
                                        ${state.neural.activeHint ? state.neural.activeHint.text : 'กำลังวิเคราะห์สัญญาณเพื่อสร้างคำแนะนำ...'}
                                    </p>
                                </div>
                                ${state.neural.activeHint ? `
                                    <button onclick="applyNeuralHint()" class="px-3 py-1.5 aura-ctrl aura-accent-pill tnum micro-label font-semibold shrink-0">
                                        Apply Hint
                                    </button>
                                ` : ''}
                            </div>
                        ` : ''}

                        <div class="flex flex-col gap-2">
                            ${neuralRows.map(r => `
                                <div class="flex flex-col gap-1">
                                    <div class="flex justify-between tnum micro-label">
                                        <span style="color: var(--text-secondary);">${r.label}</span>
                                        <span id="neural-val-${r.key}" class="font-semibold">${Math.round(r.val)}%</span>
                                    </div>
                                    <div class="w-full h-1.5 rounded-full overflow-hidden" style="background: var(--border-hairline);">
                                        <div id="neural-bar-${r.key}" class="h-full transition-all duration-100" style="width: ${Math.round(r.val)}%; background: var(--accent);"></div>
                                    </div>
                                </div>
                            `).join('')}
                        </div>

                        <div class="pt-1 flex justify-end">
                            <button onclick="state.neural.outOfSyncSim = !state.neural.outOfSyncSim; renderApp();" class="px-3 py-1.5 aura-ctrl aura-subsurface tnum micro-label">
                                ${state.neural.outOfSyncSim ? bsT('ล้างสถานะไม่ซิงก์','Clear out-of-sync','非同期を解除') : bsT('จำลอง Worker ช้า / ไม่ซิงก์','Simulate worker late / out-of-sync','Worker 遅延 / 非同期をシミュレート')}
                            </button>
                        </div>
                    </div>

                    <!-- RIGHT: MONITORING & PROTECTION TELEMETRY one-language-at-a-time text, overlap-safe layout, Best Sound Master) -->
                    <div class="aura-card p-5 flex flex-col gap-3.5 hx-mon">
                        <div class="hx-mon-head">
                            <div>
                                <div class="flex items-center gap-1.5">
                                    <h3 class="text-xs font-semibold">${bsT('มอนิเตอร์และการป้องกัน','Monitoring & Protection','モニタリングと保護')}</h3>
                                    ${statusBadgeHtml('connected')}
                                </div>
                                <p class="micro-label mt-0.5" style="color: var(--text-secondary);">${bsT('สถานะสุขภาพระบบเสียงแบบเรียลไทม์','Real-time audio system health','オーディオ系統の状態をリアルタイム表示')}</p>
                            </div>
                            <span class="hx-mon-chip tnum micro-label px-2 py-0.5 aura-ctrl ${state.system.audioDisconnected ? 'bg-red-500/20 text-red-400' : 'aura-accent-soft'} font-semibold">
                                ${state.system.audioDisconnected ? bsT('ขาดการเชื่อมต่อ','DISCONNECTED','切断') : bsT('เชื่อมต่อแล้ว','CONNECTED','接続中')}
                            </span>
                        </div>

                        ${bestSoundHtml()}

                        <div class="hx-mon-top">
                            <div class="hx-mon-scope aura-subsurface overflow-hidden" style="background: var(--canvas-bg);">
                                <canvas id="gonio-scope-canvas" class="block"></canvas>
                            </div>
                            <div class="hx-mon-grid tnum micro-label">
                                <div class="hx-mon-cell aura-subsurface"><span class="lbl">${bsT('ระดับเข้า / ออก','IN / OUT LEVEL','入力 / 出力レベル')}</span><span id="mon-inout" class="val">-60 / -60 dB</span></div>
                                <div class="hx-mon-cell aura-subsurface"><span class="lbl">${bsT('RMS ซ้าย / ขวา','LEFT / RIGHT RMS','左 / 右 RMS')}</span><span id="mon-lr-rms" class="val">-60 / -60 dB</span></div>
                                <div class="hx-mon-cell aura-subsurface"><span class="lbl">${bsT('ลิมิตเตอร์ GR','LIMITER GR','リミッター GR')}</span><span id="mon-limiter-gr" class="val">0.0 dB (OK)</span></div>
                                <div class="hx-mon-cell aura-subsurface"><span class="lbl">${bsT('ดีเลย์สเตอริโอ','STEREO DELAY','ステレオ遅延')}</span><span id="mon-stereo-delay" class="val">${(7 * (state.dsp.roomSize / 100)).toFixed(1)} ms</span></div>
                            </div>
                        </div>

                        <div class="hx-mon-list p-3.5 aura-subsurface tnum micro-label">
                            <div class="hx-mon-row"><span>${bsT('เวลาประมวลผล DSP','DSP processing time','DSP 処理時間')}</span><span id="mon-dsp-time">${state.system.dspProcTimeMs.toFixed(2)} ms/blk</span></div>
                            <div class="hx-mon-row"><span>${bsT('คิวข้อมูล / บล็อกที่หลุด','Queue depth / dropped blocks','キュー深度 / ドロップ数')}</span><span>${state.system.bufferQueueSize} fr / ${state.system.droppedBlocks} drop</span></div>
                            <div class="hx-mon-row"><span>${bsT('สถานะ Neural Worker','Neural Worker status','Neural Worker 状態')}</span><span>${state.neural.outOfSyncSim ? bsT('ช้า / ไม่ซิงก์','LATE / OUT-OF-SYNC','遅延 / 非同期') : state.isPlaying ? bsT('ทำงาน (ขนาน)','RUNNING (PARALLEL)','実行中 (並列)') : bsT('ว่าง','IDLE','待機')}</span></div>
                            <div class="hx-mon-row"><span>${bsT('ปลั๊กอินล้มเหลว / Auto-Bypass','Plugin failure / Auto-Bypass','プラグイン障害 / 自動バイパス')}</span><span>${state.dsp.autoBypassTriggered ? bsT('ทำงาน (บายพาสปลอดภัย)','TRIGGERED (SAFE BYPASS)','作動 (セーフバイパス)') : bsT('พร้อม (ปกติ)','ARMED (HEALTHY)','待機 (正常)')}</span></div>
                        </div>

                        <div class="hx-mon-btns">
                            <button onclick="triggerPluginFailureTest()" class="py-2 px-3 aura-ctrl aura-subsurface tnum micro-label font-semibold">
                                ${state.dsp.autoBypassTriggered ? bsT('คืนค่าปลั๊กอิน','Restore plugin','プラグインを復元') : bsT('ทดสอบปลั๊กอินล้มเหลว (Auto-Bypass)','Test plugin failure (Auto-Bypass)','プラグイン障害テスト (自動バイパス)')}
                            </button>
                            <button onclick="state.system.audioDisconnected = !state.system.audioDisconnected; renderApp();" class="py-2 px-3 aura-ctrl aura-subsurface tnum micro-label">
                                ${state.system.audioDisconnected ? bsT('เชื่อมต่อ I/O ใหม่','Reconnect I/O','I/O を再接続') : bsT('จำลองการขาดการเชื่อมต่อ','Simulate disconnect','切断をシミュレート')}
                            </button>
                        </div>
                    </div>
                </div>
            `;
        }

/* ====================================================================== BEST SOUND MASTER - one knob owns the whole DSP (0 = flat reference, 100 = best)
 ====================================================================== */
function bsT(th, en, ja) { const l = window.__LANG || 'th'; return l === 'ja' ? ja : l === 'en' ? en : th; }
var BEST = null;
const bestPolar = (ang, r) => { const t = ang * Math.PI / 180; return [50 + r * Math.sin(t), 50 - r * Math.cos(t)]; };
const BEST_FLAT = { bass:0, bassFreq:85, mid:0, treble:0, mudCut:0, clarity:0, deEsserThresh:-18, deEsserDepth:1.5, transientKeep:50, bassEnhance:0, monitorGain:0, limiterCeiling:-0.3, width:100, stage:50, depth:30, height:0, earlyRef:20, lateRef:15, roomMix:0, roomSize:100, roomDamping:35, exciterAmount:0, glueAmount:0, airAmount:0, advRelease:80, eq10:[0,0,0,0,0,0,0,0,0,0] };
const BEST_PEAK = { bass:2.5, bassFreq:80, mid:0.5, treble:1.0, mudCut:2.2, clarity:2.8, deEsserThresh:-21, deEsserDepth:3.2, transientKeep:70, bassEnhance:18, monitorGain:0, limiterCeiling:-1.0, width:116, stage:55, depth:38, height:8, earlyRef:24, lateRef:17, roomMix:9, roomSize:100, roomDamping:45, exciterAmount:14, glueAmount:18, airAmount:10, advRelease:120, eq10:[1.6,1.3,0.5,-1.6,-0.4,0.6,1.9,1.5,0.9,1.3] };
const BEST_KEYS = new Set(Object.keys(BEST_PEAK).concat(['deEsserOn','sibilanceGuard','limiterOn','loudnessMatch','advLookahead','truePeak']));
const bestClamp = (v, a, b) => Math.min(b, Math.max(a, v));

function bestGet() {
    if (!BEST) {
        BEST = { amount: 0, manual: false, adapt: true, last: '', adj: { treble:0, clarity:0, airAmount:0, glueAmount:0, monitorGain:0, width:0, bassEnhance:0 } };
        try { const j = JSON.parse(localStorage.getItem('hx.best') || 'null'); if (j && Number.isFinite(+j.amount)) { BEST.amount = bestClamp(+j.amount, 0, 100); BEST.adapt = j.adapt !== false; BEST.collapsed = !!j.collapsed; } } catch (_) {}
    }
    return BEST;
}
function bestSave() { try { const o = bestGet(); localStorage.setItem('hx.best', JSON.stringify({ amount: Math.round(o.amount), adapt: o.adapt, collapsed: !!o.collapsed })); } catch (_) {} }

function bestTarget() {
    const o = bestGet(), ai = state.audioIntelligence || {};
    const t = { treble:0, clarity:0, airAmount:0, glueAmount:0, monitorGain:0, width:0, bassEnhance:0 };
    if (!(o.adapt && state.isPlaying && ai.rmsDbfs > -50)) return t;
    const c = ai.centroidHz || 0;
    if (c > 3200) { const k = bestClamp((c - 3200) / 1500, 0, 1); t.treble -= 1.8 * k; t.clarity -= 1.2 * k; t.airAmount -= 8 * k; }
    else if (c > 0 && c < 1400) { const k = bestClamp((1400 - c) / 800, 0, 1); t.treble += 1.5 * k; t.clarity += 1.0 * k; t.airAmount += 6 * k; }
    if (ai.crestDb > 0) {
        if (ai.crestDb < 8) t.glueAmount -= 12 * bestClamp((8 - ai.crestDb) / 4, 0, 1);
        else if (ai.crestDb > 14) t.glueAmount += 6 * bestClamp((ai.crestDb - 14) / 6, 0, 1);
    }
    if (ai.stereoCorrelation !== 0 && ai.stereoCorrelation < 0.15) t.width -= 14 * bestClamp((0.15 - ai.stereoCorrelation) / 0.5, 0, 1);
    if (ai.peakDbfs > -1) t.monitorGain -= 1.5; else if (ai.rmsDbfs > -12) t.monitorGain -= 1;
    return t;
}

function bestApply(force) {
    const o = bestGet();
    if (o.manual && !force) return;
    const a = o.amount / 100, patch = {};
    Object.keys(BEST_FLAT).forEach(k => {
        if (k === 'eq10') patch.eq10 = BEST_FLAT.eq10.map((f, i) => f + (BEST_PEAK.eq10[i] - f) * a);
        else patch[k] = BEST_FLAT[k] + (BEST_PEAK[k] - BEST_FLAT[k]) * a + ((o.adj[k] || 0) * a);
    });
    if (a > 0) Object.assign(patch, { deEsserOn: true, sibilanceGuard: true, limiterOn: true, loudnessMatch: true, advLookahead: true, truePeak: true });
    const key = JSON.stringify(patch, (k, v) => typeof v === 'number' ? Math.round(v * 100) / 100 : v);
    if (!force && key === o.last) return;
    o.last = key; o._busy = true;
    try {
        Object.assign(state.dsp, sanitizeDsp(patch));
        state.activePreset = a > 0 ? 'Best Sound Master' : 'Studio Reference';
        hxAudio.syncDsp();
    } finally { o._busy = false; }
    bestPaint();
}

function bestTick() {
    const o = bestGet();
    if (o.amount <= 0 || o.manual) { bestPaint(); return; }
    const t = bestTarget();
    Object.keys(o.adj).forEach(k => { o.adj[k] += ((t[k] || 0) - o.adj[k]) * 0.3; });
    bestApply(false);
}

function bestCount(target) {
    const o = bestGet(), el = document.getElementById('best-kp'); if (!el) return;
    o._to = target;
    if (o._shown === undefined || !el.textContent) { o._shown = target; el.textContent = Math.round(target) + '%'; return; }
    if (o._raf) return;
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const step = () => {
        const e = document.getElementById('best-kp'); if (!e) { o._raf = 0; return; }
        const d = o._to - o._shown;
        o._shown = (reduce || Math.abs(d) < 0.4) ? o._to : o._shown + d * 0.28;
        e.textContent = Math.round(o._shown) + '%';
        if (o._shown !== o._to) o._raf = requestAnimationFrame(step); else o._raf = 0;
    };
    o._raf = requestAnimationFrame(step);
}
function bestHaptic(from, to) {
    if (!navigator.vibrate) return;
    const marks = [0, 50, 75, 100];
    if (marks.some(m => (from - m) * (to - m) < 0 || (to === m && from !== m))) navigator.vibrate(to === 100 || to === 0 ? 14 : 8);
}
function bestToggle() {
    const o = bestGet();
    if (o.amount > 0 && !o.manual) { o.lastOn = o.amount; bestSet(0); }
    else if (o.amount > 0) bestSet(o.amount);
    else bestSet(o.lastOn || 100);
    if (navigator.vibrate) navigator.vibrate(10);
}
function bestCollapse() { const o = bestGet(); o.collapsed = !o.collapsed; bestSave(); bestPaint(); }
function bestSet(v, quiet) {
    const o = bestGet();
    const prevAmt = o.amount;
    o.amount = bestClamp(Math.round(v), 0, 100); o.manual = false;
    bestHaptic(prevAmt, o.amount);
    if (o.amount > 0) o.lastOn = o.amount;
    if (o.amount === 0) Object.keys(o.adj).forEach(k => { o.adj[k] = 0; });
    bestApply(true); bestSave();
    if (!quiet) showToast(o.amount > 0
        ? bsT('Best Sound Master คุมเสียงทั้งหมด ' + o.amount + '%', 'Best Sound Master now controls all sound at ' + o.amount + '%', 'Best Sound Master が全体を ' + o.amount + '% で制御中')
        : bsT('ปิด Best Sound Master — กลับเป็นเสียงอ้างอิง (Flat)', 'Best Sound Master off — back to flat reference', 'Best Sound Master オフ — フラット基準に戻りました'));
}
function bestToggleAdapt() { const o = bestGet(); o.adapt = !o.adapt; if (!o.adapt) Object.keys(o.adj).forEach(k => { o.adj[k] = 0; }); bestSave(); bestApply(true); }

function bestRelease(k) {
    const o = bestGet();
    if (o.amount > 0 && !o.manual && !o._busy && (k === 'preset' || k === 'eq10' || BEST_KEYS.has(k))) {
        o.manual = true; bestPaint();
        showToast(bsT('คุณปรับเอง — Best Sound Master หยุดคุมชั่วคราว (หมุนปุ่มเพื่อให้คุมต่อ)', 'Manual change — Best Sound Master paused (turn the knob to resume)', '手動調整 — Best Sound Master を一時停止（ノブを回すと再開）'));
    }
}
(function () {
    const u = updateDspParam; updateDspParam = function (k) { bestRelease(k); return u.apply(this, arguments); };
    const e = updateEq10Band; updateEq10Band = function () { bestRelease('eq10'); return e.apply(this, arguments); };
    const p = applySoundLabPreset; applySoundLabPreset = function () { bestRelease('preset'); return p.apply(this, arguments); };
    if (!window.__bestLoop) window.__bestLoop = setInterval(() => { try { bestTick(); } catch (_) {} }, 1000);
})();

function bestSoundHtml() {
    const o = bestGet();
    let ticks = '';
    for (let i = 0; i <= 20; i++) {
        const ang = -135 + 13.5 * i, big = i % 5 === 0, p1 = bestPolar(ang, 38), p2 = bestPolar(ang, big ? 32.5 : 35);
        ticks += `<line x1="${p1[0].toFixed(2)}" y1="${p1[1].toFixed(2)}" x2="${p2[0].toFixed(2)}" y2="${p2[1].toFixed(2)}" stroke="var(--text-muted)" stroke-opacity="${big ? 0.9 : 0.45}" stroke-width="${big ? 1.4 : 0.9}" stroke-linecap="round"/>`;
    }
    const tiles = [['bass', bsT('เบส','Bass','低音')], ['treble', bsT('แหลม','Treble','高音')], ['clarity', bsT('ชัดเสียงร้อง','Clarity','明瞭度')], ['width', bsT('ความกว้าง','Width','広がり')], ['roomMix', bsT('ห้อง','Room','空間')], ['limiterCeiling', bsT('เพดาน','Ceiling','上限')]]
        .map(t => `<div class="hx-best-tile"><span class="tl">${t[1]}</span><span class="tv" id="best-v-${t[0]}">–</span></div>`).join('');
    return `<div class="hx-best" id="best-box">
        <div class="hx-best-top">
            <button type="button" class="hx-best-ttl" onclick="bestCollapse()" aria-expanded="${o.collapsed ? 'false' : 'true'}" title="${bsT('แตะเพื่อย่อ/ขยาย','Tap to collapse/expand','タップで開閉')}">
                <span class="hx-best-chev"></span>
                <span class="hx-best-tt"><span class="hx-best-title">${bsT('มาสเตอร์เสียงดีที่สุด','Best Sound Master','ベストサウンド マスター')}</span><span class="hx-best-sub">${bsT('ปุ่มเดียวคุมเสียงทั้งหมด','One knob controls all sound','1つのノブで音全体を制御')}</span></span>
                <span class="hx-best-mini" id="best-mini"></span>
            </button>
            <button type="button" class="hx-best-chip" id="best-mode" data-s="off" role="switch" aria-checked="false" onclick="bestToggle()"></button>
        </div>
        <div class="hx-best-stage">
            <span class="hx-best-end l">${bsT('ราบเรียบ','FLAT','フラット')}</span>
            <div class="hx-best-knob" id="best-knob" role="slider" tabindex="0" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(o.amount)}" aria-label="Best Sound Master">
                <svg viewBox="0 0 100 100">
                    <defs>
                        <linearGradient id="bk-ring" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--text-primary);stop-opacity:.55"/><stop offset=".45" style="stop-color:var(--text-primary);stop-opacity:.12"/><stop offset="1" style="stop-color:var(--text-primary);stop-opacity:.32"/></linearGradient>
                        <radialGradient id="bk-face" cx=".38" cy=".3" r=".85"><stop offset="0" style="stop-color:var(--text-primary);stop-opacity:.22"/><stop offset=".55" style="stop-color:var(--bg-elevated);stop-opacity:1"/><stop offset="1" style="stop-color:var(--bg-surface);stop-opacity:1"/></radialGradient>
                    </defs>
                    ${ticks}
                    <path id="best-kt" fill="none" stroke="var(--border-strong)" stroke-width="3" stroke-linecap="round" stroke-opacity=".7"/>
                    <path id="best-kv" fill="none" stroke="var(--accent)" stroke-width="3" stroke-linecap="round"/>
                    <circle cx="50" cy="53" r="29.5" fill="#000" fill-opacity=".28"/>
                    <circle cx="50" cy="50" r="29.5" fill="url(#bk-ring)"/>
                    <circle cx="50" cy="50" r="28" fill="none" stroke="var(--text-primary)" stroke-opacity=".28" stroke-width="2.6" stroke-dasharray=".7 1.45"/>
                    <circle cx="50" cy="50" r="24" fill="url(#bk-face)" stroke="var(--text-primary)" stroke-opacity=".16" stroke-width=".6"/>
                    <path d="M33.5 40A19 19 0 0 1 66.5 40" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="1.2" stroke-linecap="round"/>
                    <line id="best-ki" x1="50" y1="30.5" x2="50" y2="36.5" stroke="var(--accent)" stroke-width="3" stroke-linecap="round"/>
                    <text id="best-kp" x="50" y="55" text-anchor="middle" font-size="12.5" font-weight="300" letter-spacing=".3" fill="var(--text-primary)" style="font-variant-numeric:tabular-nums"></text>
                </svg>
            </div>
            <span class="hx-best-end r">${bsT('ดีที่สุด','BEST','ベスト')}</span>
        </div>
        <div class="hx-best-act"><span class="scan"></span><span class="at" id="best-act"></span></div>
        <div class="hx-best-seg" role="group">
            <button data-v="0" onclick="bestSet(0)">${bsT('ปิด','Off','オフ')}</button>
            <button data-v="50" onclick="bestSet(50)">50%</button>
            <button data-v="75" onclick="bestSet(75)">75%</button>
            <button data-v="100" onclick="bestSet(100)">${bsT('ดีที่สุด','Best','ベスト')}</button>
        </div>
        <div class="hx-best-tiles">${tiles}</div>
        <div class="hx-best-foot">
            <div class="hx-best-prot"><span class="dot"></span><span id="best-prot"></span></div>
            <button class="hx-best-sw" id="best-sw" role="switch" onclick="bestToggleAdapt()"><span class="knb"></span><span class="swt">${bsT('ปรับตามเพลง','Auto-adapt','自動適応')}</span><span class="sws" id="best-adapt"></span></button>
        </div>
    </div>`;
}

function bestPaint() {
    const o = bestGet(), $e = id => document.getElementById(id);
    const knob = $e('best-knob'); if (!knob) return;
    const v = o.amount, ang = -135 + 270 * v / 100;
    const p0 = bestPolar(-135, 44), p1 = bestPolar(135, 44), pv = bestPolar(ang, 44);
    $e('best-kt').setAttribute('d', `M${p0[0]} ${p0[1]}A44 44 0 1 1 ${p1[0]} ${p1[1]}`);
    $e('best-kv').setAttribute('d', v < 0.5 ? '' : `M${p0[0]} ${p0[1]}A44 44 0 ${ang + 135 > 180 ? 1 : 0} 1 ${pv[0]} ${pv[1]}`);
    $e('best-ki').setAttribute('transform', `rotate(${ang} 50 50)`);
    bestCount(v);
    knob.setAttribute('aria-valuenow', Math.round(v));
    const box = $e('best-box'); box.classList.toggle('off', v <= 0); box.classList.toggle('manual', v > 0 && o.manual);
    box.classList.toggle('collapsed', !!o.collapsed);
    const ttl = box.querySelector('.hx-best-ttl'); if (ttl) ttl.setAttribute('aria-expanded', o.collapsed ? 'false' : 'true');
    const mini = $e('best-mini'); if (mini) mini.textContent = Math.round(v) + '%';
    const chip = $e('best-mode'), st = v <= 0 ? 'off' : o.manual ? 'paused' : 'on';
    chip.dataset.s = st;
    chip.setAttribute('aria-checked', st === 'on' ? 'true' : 'false');
    chip.title = st === 'on' ? bsT('แตะเพื่อปิด','Tap to turn off','タップでオフ') : st === 'paused' ? bsT('แตะเพื่อให้คุมต่อ','Tap to resume','タップで再開') : bsT('แตะเพื่อเปิด','Tap to turn on','タップでオン');
    chip.textContent = st === 'off' ? bsT('ปิด','bypassed','バイパス') : st === 'paused' ? bsT('หยุดชั่วคราว','paused','一時停止') : bsT('มาสเตอร์แล้ว','mastered','マスタリング中');
    box.querySelectorAll('.hx-best-seg button').forEach(b => b.classList.toggle('on', Math.round(v) === +b.dataset.v));
    const d = state.dsp, sg = x => (x > 0.04 ? '+' : '') + (Math.abs(x) < 0.05 ? '0.0' : x.toFixed(1));
    const set = (k, t) => { const e = $e('best-v-' + k); if (e) e.textContent = t; };
    set('bass', sg(d.bass + (d.bassEnhance / 100) * 3.5) + ' dB'); set('treble', sg(d.treble) + ' dB'); set('clarity', sg(d.clarity) + ' dB');
    set('width', Math.round(d.width) + '%'); set('roomMix', Math.round(d.roomMix) + '%'); set('limiterCeiling', d.limiterCeiling.toFixed(1) + ' dBFS');
    $e('best-prot').textContent = v > 0 ? bsT('Limiter + De-esser ล็อกเปิด','Limiter + De-esser locked on','Limiter + De-esser 常時オン') : bsT('ป้องกันปกติ','Standard protection','通常の保護');
    box.querySelector('.hx-best-prot').classList.toggle('lock', v > 0);
    const sw = $e('best-sw'); sw.setAttribute('aria-checked', o.adapt ? 'true' : 'false'); sw.classList.toggle('on', !!o.adapt);
    $e('best-adapt').textContent = !o.adapt ? bsT('ปิด','Off','オフ') : !state.isPlaying ? bsT('รอเสียง','Waiting','待機') : v > 0 && !o.manual ? bsT('ทำงานสด','Live','動作中') : bsT('พร้อม','Ready','準備完了');
    const live = v > 0 && !o.manual && o.adapt && state.isPlaying;
    box.classList.toggle('live', live);
    const j = o.adj || {};
    let msg;
    if (v <= 0) msg = bsT('เปิดปุ่มเพื่อให้ระบบดูแลเสียง','Turn the knob up to let it tune your sound','ノブを上げると音を自動で最適化します');
    else if (o.manual) msg = bsT('หยุดชั่วคราว — หมุนปุ่มเพื่อให้คุมต่อ','Paused — turn the knob to resume','一時停止中 — ノブを回すと再開');
    else if (!o.adapt) msg = bsT('ใช้โปรไฟล์ที่ดีที่สุดแบบคงที่','Using the fixed best profile','固定のベストプロファイルを使用中');
    else if (!state.isPlaying) msg = bsT('พร้อม — รอเสียงเพลงเพื่อเริ่มปรับตามเพลง','Ready — waiting for music to adapt','準備完了 — 再生を待っています');
    else if (j.treble < -0.3) msg = bsT('ลดความแหลมเล็กน้อย','Easing the brightness slightly','高域をわずかに抑えています');
    else if (j.treble > 0.3) msg = bsT('เพิ่มความสว่างเล็กน้อย','Adding a touch of brightness','高域をわずかに持ち上げています');
    else if (j.glueAmount < -3) msg = bsT('เพลงอัดมาแล้ว — ลดการอัดซ้ำ','Already compressed — easing dynamics control','圧縮済みの曲 — 追加の圧縮を軽減');
    else if (j.glueAmount > 3) msg = bsT('เพิ่มความแน่นของเสียงเล็กน้อย','Adding slight body and glue','まとまりをわずかに加えています');
    else if (j.width < -3) msg = bsT('ลดความกว้างเพื่อกันเฟสแปลก','Narrowing width to protect phase','位相保護のため広がりを抑えています');
    else if (j.monitorGain < -0.3) msg = bsT('ลดเกนเล็กน้อยเพื่อกันพีค','Trimming gain to guard peaks','ピーク保護のためゲインを微調整');
    else msg = bsT('เสียงสมดุลดี — คงค่าไว้','Sound is balanced — holding settings','バランス良好 — 設定を維持');
    $e('best-act').textContent = msg;
}

function initBestKnob() {
    const el = document.getElementById('best-knob'); if (!el) return;
    bestPaint();
    let y0 = 0, v0 = 0, raf = 0, pend = null;
    const push = v => { pend = v; if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (pend !== null) { bestSet(pend, true); pend = null; } }); };
    el.addEventListener('pointerdown', e => { el.setPointerCapture(e.pointerId); y0 = e.clientY; v0 = bestGet().amount; });
    el.addEventListener('pointermove', e => { if (!el.hasPointerCapture(e.pointerId)) return; push(bestClamp(v0 + (y0 - e.clientY) / 160 * 100 * (e.shiftKey ? 0.2 : 1), 0, 100)); });
    el.addEventListener('pointerup', () => { bestSave(); });
    el.addEventListener('wheel', e => { e.preventDefault(); bestSet(bestGet().amount + (e.deltaY < 0 ? 2 : -2), true); }, { passive: false });
    el.addEventListener('keydown', e => { if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); bestSet(bestGet().amount + 5, true); } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); bestSet(bestGet().amount - 5, true); } });
}

        /* ----------------------------------------------------------------------
 9. DSP PARAMETER MUTATORS & NEURAL HINT APPLICATION
 ---------------------------------------------------------------------- */
        function fmtSignedDb(v) {
            const z = Math.abs(v) < 0.05 ? 0 : v;
            return `${z > 0 ? '+' : ''}${z.toFixed(1)} dB`;
        }

        function updateDspParam(key, rawVal) {
            const val = typeof rawVal === 'boolean' ? rawVal : parseFloat(rawVal);
            const sanitized = sanitizeDsp({ [key]: val });
            if (!Object.prototype.hasOwnProperty.call(sanitized, key)) return;
            state.dsp[key] = sanitized[key];
            const safeVal = state.dsp[key];
            state.activePreset = 'Custom Tuning';
            hxAudio.syncDsp();

            const visibilityTarget = {
                neuralShadowTelemetryEnabled: 'hx-neural-shadow-panel',
                usdTelemetryEnabled: 'hx-usd-metrics',
                stereoTelemetryEnabled: 'hx-stereo-metrics',
                extendedDiagnosticsEnabled: 'hx-runtime-diagnostics'
            }[key];
            if (visibilityTarget) {
                const panel = document.getElementById(visibilityTarget);
                if (panel) panel.classList.toggle('hidden', !safeVal);
            }

            const quickEl = document.getElementById(`val-quick-${key}`);
            if (quickEl) {
                quickEl.textContent = key === 'bass' ? fmtSignedDb(safeVal) : key === 'clarity' ? `+${safeVal.toFixed(1)} dB` : `${safeVal}%`;
            }
            const proEl = document.getElementById(`val-pro-${key}`);
            if (proEl) {
                if (['bass', 'mid', 'treble', 'monitorGain'].includes(key)) proEl.textContent = fmtSignedDb(safeVal);
                else if (key === 'bassFreq') proEl.textContent = `${safeVal} Hz`;
                else if (key === 'mudCut') proEl.textContent = `-${safeVal.toFixed(1)} dB`;
                else if (key === 'clarity') proEl.textContent = `+${safeVal.toFixed(1)} dB`;
                else if (key === 'bassMonoHz') proEl.textContent = `${Math.round(safeVal)} Hz`;
else if (key === 'deEsserDepth') proEl.textContent = `${safeVal.toFixed(1)} dB`;
                else if (key === 'deEsserThresh') proEl.textContent = `${safeVal.toFixed(0)} dB`;
                else if (key === 'limiterCeiling') proEl.textContent = `${safeVal.toFixed(1)} dBFS`;
                else proEl.textContent = `${safeVal}%`;
            }
        }

        function updateEq10Band(idx, rawVal) {
            const v = parseFloat(rawVal);
            state.dsp.eq10[idx] = v;
            state.activePreset = 'Custom Tuning';
            hxAudio.syncDsp();
            const el = document.getElementById(`eq10-val-${idx}`);
            if (el) el.textContent = `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
        }

        function resetEq10Bands() {
            state.dsp.eq10 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
            hxAudio.syncDsp();
            showToast('รีเซ็ต EQ ทั้งหมดเป็น 0.0 dB (Flat)');
            renderApp();
        }

        function applySoundLabPreset(name) {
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
                eq10: [...p.eq10]
            });
            hxAudio.syncDsp();
            showToast(`ใช้งานพรีเซ็ต: ${name}`);
            renderApp();
        }

        function toggleMasterDspBypass() {
            if (HANACX_BRIDGE.mode === 'native') {
                showToast('Android Native Backend ยังไม่เปิด API สำหรับ Master Bypass — ไม่เปลี่ยนสถานะเสียง');
                return;
            }
            state.dsp.bypass = !state.dsp.bypass;
            hxAudio.syncDsp();
            showToast(state.dsp.bypass ? 'เปิด True Relay Bypass (เสียงตรงไม่ผ่าน DSP)' : 'เปิดการประมวลผล HANAC-X DSP');
            renderApp();
        }

        function triggerPluginFailureTest() {
            if (HANACX_BRIDGE.mode === 'native') {
                showToast('Failure Injection เป็นการทดสอบ Web/WASM เท่านั้น — ไม่จำลองบน Android Native');
                return;
            }
            state.dsp.autoBypassTriggered = !state.dsp.autoBypassTriggered;
            if (state.dsp.autoBypassTriggered) state.system.droppedBlocks += 1;
            hxAudio.syncDsp();
            showToast(state.dsp.autoBypassTriggered
                ? 'ตรวจพบ Process Failure — สลับเป็น Safe Auto-Bypass อัตโนมัติ'
                : 'รีเซ็ตสถานะ Auto-Bypass กลับสู่ปกติ');
            renderApp();
        }

        function applyNeuralHint() {
            const hint = state.neural.activeHint;
            if (!hint) return;
            state.dsp[hint.param] = hint.value;
            hxAudio.syncDsp();
            showToast(`ใช้คำแนะนำ Neural Assist: ${hint.text}`);
            state.neural.activeHint = null;
            renderApp();
        }
