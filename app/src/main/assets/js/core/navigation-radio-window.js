        /* ----------------------------------------------------------------------
 5. NAVIGATION & FLOATING RADIO WINDOW CONTROLLER
 ---------------------------------------------------------------------- */
        function switchTab(tab) {
            const alreadyOnTab = state.currentTab === tab;
            const leavingSettingsSubPage = tab === 'settings' && !!state.settingsSubPage;
            if (alreadyOnTab && !leavingSettingsSubPage) {
                if (typeof closeBottomSheet === 'function') closeBottomSheet();
                window.scrollTo({ top: 0, behavior: 'auto' });
                return; // Do not destroy/rebuild the current DOM just to reselect its active tab.
            }
            state.currentTab = tab;
            state.settingsSubPage = null;
            if (typeof closeBottomSheet === 'function') closeBottomSheet();
            window.scrollTo({ top: 0, behavior: 'auto' });

            ['library', 'radio', 'dsp', 'settings'].forEach(t => {
                const btn = document.getElementById(`nav-${t}`);
                if (!btn) return;
                btn.className = t === tab
                    ? 'flex flex-col items-center justify-center py-2 aura-ctrl transition-all aura-accent-pill font-medium micro-label'
                    : 'flex flex-col items-center justify-center py-2 aura-ctrl transition-all opacity-75 hover:opacity-100 font-medium micro-label';
            });

            ['library', 'radio', 'dsp', 'settings'].forEach(t => {
                const nb = document.getElementById(`nav-${t}`);
                if (nb) { if (t === tab) nb.setAttribute('aria-current', 'page'); else nb.removeAttribute('aria-current'); }
            });
            

            document.body.dataset.tab = tab; // content width comes from CSS (--app-w) and adapts to the screen

            updateHeaderVisualIndicators();
            renderApp();
        }

        function openRadioWindow() {
            state.radioWindowOpen = true;
            state.radioWindowMinimized = false;
            const win = document.getElementById('radio-floating-window');
            const pill = document.getElementById('radio-minimized-pill');
            if (win) win.classList.remove('hidden');
            if (pill) { pill.classList.add('hidden'); pill.classList.remove('flex'); }
            if (window.lucide) lucide.createIcons();
        }

        function minimizeRadioWindow() {
            state.radioWindowMinimized = true;
            const win = document.getElementById('radio-floating-window');
            const pill = document.getElementById('radio-minimized-pill');
            if (win) win.classList.add('hidden');
            if (pill) { pill.classList.remove('hidden'); pill.classList.add('flex'); }
        }

        function restoreRadioWindow() {
            openRadioWindow();
        }

        function closeRadioWindow() {
            state.radioWindowOpen = false;
            state.radioWindowMinimized = false;
            const win = document.getElementById('radio-floating-window');
            const pill = document.getElementById('radio-minimized-pill');
            if (win) win.classList.add('hidden');
            if (pill) { pill.classList.add('hidden'); pill.classList.remove('flex'); }
        }

        // Draggable Floating Radio Window
        (function setupRadioDrag() {
            let dragging = false, startX = 0, startY = 0, origLeft = 0, origTop = 0;
            window.addEventListener('pointerdown', (e) => {
                const handle = e.target.closest('#radio-drag-handle');
                if (!handle) return;
                const win = document.getElementById('radio-floating-window');
                if (!win) return;
                const rect = win.getBoundingClientRect();
                dragging = true;
                startX = e.clientX;
                startY = e.clientY;
                origLeft = rect.left;
                origTop = rect.top;
                win.style.transform = 'none';
                win.style.left = `${origLeft}px`;
                win.style.top = `${origTop}px`;
            });
            window.addEventListener('pointermove', (e) => {
                if (!dragging) return;
                const win = document.getElementById('radio-floating-window');
                if (!win) return;
                const nx = Math.max(8, Math.min(window.innerWidth - win.offsetWidth - 8, origLeft + (e.clientX - startX)));
                const ny = Math.max(56, Math.min(window.innerHeight - 140, origTop + (e.clientY - startY)));
                win.style.left = `${nx}px`;
                win.style.top = `${ny}px`;
            });
            ['pointerup', 'pointercancel'].forEach(ev => window.addEventListener(ev, () => { dragging = false; }));
        })();

        // Drag-and-Drop Local Audio Files onto Viewport
        (function setupFileDrop() {
            const ov = document.getElementById('drop-overlay');
            const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
            window.addEventListener('dragover', (e) => {
                if (!hasFiles(e)) return;
                e.preventDefault();
                if (ov) { ov.classList.remove('hidden'); ov.classList.add('flex'); }
            });
            window.addEventListener('dragleave', (e) => {
                if (e.relatedTarget === null && ov) { ov.classList.add('hidden'); ov.classList.remove('flex'); }
            });
            window.addEventListener('drop', (e) => {
                e.preventDefault();
                if (ov) { ov.classList.add('hidden'); ov.classList.remove('flex'); }
                if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
                    handleAudioFileUpload(e.dataTransfer.files);
                }
            });
        })();

        function updateHeaderVisualIndicators() {
            const statusLine = document.getElementById('header-status-line');
            const enginePill = document.getElementById('header-engine-pill');
            const isBypassed = state.dsp.bypass || state.dsp.autoBypassTriggered;

            if (enginePill) {
                enginePill.textContent = isBypassed
                    ? 'BYPASS'
                    : state.isPlaying
                        ? `${state.system.sampleRateTarget / 1000}kHz FLOAT32`
                        : 'STANDBY';
            }

            if (statusLine) {
                if (state.currentTab === 'library') {
                    statusLine.textContent = state.isScanned ? `LIBRARY // ${state.songs.length} TRACKS` : 'LIBRARY // STANDBY';
                } else if (state.currentTab === 'radio') {
                    statusLine.textContent = state.radio?.activeStation
                        ? `RADIO LIVE // ${state.radio.activeStation.name.toUpperCase()}`
                        : 'RADIO // GLOBAL TUNER (TH • US • JP • KR)';
                } else if (state.currentTab === 'dsp') {
                    statusLine.textContent = state.dsp.autoBypassTriggered
                        ? 'SOUND LAB // AUTO-BYPASS PROTECTION'
                        : state.dsp.bypass
                            ? 'SOUND LAB // RELAY BYPASS'
                            : `SOUND LAB // ${state.activePreset.toUpperCase()}`;
                } else if (state.currentTab === 'settings') {
                    statusLine.textContent = 'SETTINGS // HANAC-X CONFIG';
                }
            }

            const audioBtn = document.getElementById('header-audio-btn');
            const audioLbl = document.getElementById('header-audio-label');
            if (audioBtn && audioLbl) {
                audioBtn.className = state.isPlaying
                    ? 'px-2.5 py-1.5 aura-ctrl aura-accent-soft tnum micro-label font-semibold flex items-center gap-1.5 transition-all'
                    : 'px-2.5 py-1.5 aura-ctrl aura-subsurface tnum micro-label font-semibold flex items-center gap-1.5 transition-all';
                audioLbl.textContent = state.isPlaying ? 'AUDIO LIVE' : 'AUDIO OFF';
            }

            const bypassBtn = document.getElementById('header-bypass-btn');
            if (bypassBtn) {
                bypassBtn.textContent = state.dsp.autoBypassTriggered ? 'FAULT BYPASS' : isBypassed ? 'BYPASSED' : 'DSP ON';
                bypassBtn.className = isBypassed
                    ? 'px-2.5 py-1.5 aura-ctrl aura-subsurface tnum micro-label font-semibold opacity-65 transition-all'
                    : 'px-2.5 py-1.5 aura-ctrl aura-accent-pill tnum micro-label font-semibold transition-all';
            }
        }

        /* ----------------------------------------------------------------------
 HANAC-X BROWSER CAPTURE — reuses the single hxAudio AudioContext.
 The stream enters sourceBus and then uses the existing DSP/true-bypass graph.
 This is intentionally not the repo's WASM/AudioWorklet worker session.
 ---------------------------------------------------------------------- */
        async function startBrowserCapture(kind) {
            const runtime = state.captureRuntime;
            try {
                if (HANACX_BRIDGE.mode === 'native') {
                    if (kind !== 'tab') throw new Error('Android Native Capture รองรับเสียง Playback จากแอปอื่น ไม่ใช่ Microphone');
                    if (!window.AURA_BACKEND?.requestNativeCapture())
                        throw new Error('Android Native Bridge ยังไม่พร้อม');
                    runtime.status = 'requested';
                    runtime.mode = 'native';
                    showToast('ส่งคำขอ Capture ไปยัง Android แล้ว — โปรดยืนยัน MediaProjection');
                    renderApp();
                    return;
                }
                if (HANACX_BRIDGE.mode === 'wasm' && kind !== 'tab')
                    throw new Error('WASM backend รุ่นนี้รับ Browser Tab Audio เท่านั้น; Microphone ใช้ Demo backend');
                if (!navigator.mediaDevices) throw new Error('เบราว์เซอร์นี้ไม่มี MediaDevices API');
                if (kind === 'tab' && typeof navigator.mediaDevices.getDisplayMedia !== 'function')
                    throw new Error('เบราว์เซอร์นี้ไม่รองรับ Tab / Window Audio Capture');
                if (kind !== 'mic' && kind !== 'tab') throw new Error('Capture source ไม่ถูกต้อง');

                stopBrowserCapture(true);
                hxAudio.init();
                if (HANACX_BRIDGE.mode === 'wasm' && hxAudio.ctx.sampleRate !== 48000)
                    throw new Error(`WASM backend requires 48 kHz; current AudioContext is ${hxAudio.ctx.sampleRate} Hz`);
                if (hxAudio.ctx.state === 'suspended') await hxAudio.ctx.resume();
                hxAudio.stopGenerators();
                try { hxAudio.audioEl?.pause(); } catch (_) {}

                let stream;
                if (kind === 'mic') {
                    stream = await navigator.mediaDevices.getUserMedia({
                        audio: { channelCount: { ideal: 2 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
                        video: false
                    });
                } else {
                    // getDisplayMedia requires a user gesture and, in Chromium, a video share selection.
                    const gdm = c => navigator.mediaDevices.getDisplayMedia(c);
                    try {
                        // Raw audio: no echo-cancel / noise-suppress / AGC; mute the shared tab locally (no double playback); tiny low-fps video.
                        stream = await gdm({
                            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2, suppressLocalAudioPlayback: true },
                            video: { frameRate: { max: 2 }, width: { max: 640 }, height: { max: 360 } }
                        });
                    } catch (e) {
                        if (e && (e.name === 'TypeError' || e.name === 'OverconstrainedError')) stream = await gdm({ audio: true, video: true });
                        else throw e;
                    }
                }
                const audioTracks = stream.getAudioTracks ? stream.getAudioTracks() : [];
                if (!audioTracks.length) {
                    stream.getTracks().forEach(track => { try { track.stop(); } catch (_) {} });
                    throw new Error('แหล่งที่แชร์ไม่มี audio track — โปรดเลือกแท็บที่เปิดแชร์เสียง');
                }

                let source = null;
                if (HANACX_BRIDGE.mode === 'wasm') {
                    const backend = window.AURA_BACKEND;
                    if (!backend) throw new Error('AURA WASM Backend Companion ยังไม่โหลด');
                    await backend.startWasmCapture(stream, {
                        audioContext: hxAudio.ctx,
                        outputNode: hxAudio.wasmReturnGain,
                        dryOutputNode: hxAudio.bypassGain
                    });
                } else {
                    source = hxAudio.ctx.createMediaStreamSource(stream);
                    source.connect(hxAudio.sourceBus);
                }

                hxAudio.captureStream = stream;
                hxAudio.captureSourceNode = source;
                hxAudio.captureMode = kind;

                runtime.active = true;
                runtime.mode = kind;
                runtime.status = 'active';
                runtime.error = '';
                runtime.sampleRate = hxAudio.ctx.sampleRate;
                runtime.channels = audioTracks.length ? Math.max(1, audioTracks[0].getSettings?.().channelCount || 2) : 2;
                runtime.startedAt = Date.now();

                stream.getTracks().forEach(track => {
                    track.addEventListener('ended', () => {
                        if (state.dsp.browserCaptureAutoStop) stopBrowserCapture(false, 'การแชร์หรือแทร็กเสียงสิ้นสุดแล้ว');
                    }, { once: true });
                });

                state.sourceType = 'browserCapture';
                state.isPlaying = true;
                state.system.audioDisconnected = false;
                hxAudio.syncDsp();
                const label = kind === 'tab' ? 'Browser Tab Audio Capture' : 'Microphone Audio Capture';
                showMiniPlayer(label, `BROWSER CAPTURE → AURA DSP • ${runtime.sampleRate} Hz`);
                updateHeaderVisualIndicators();
                if (typeof updateNowPlayingPathBadge === 'function') updateNowPlayingPathBadge();
                showToast('เริ่ม Browser Capture และต่อเข้า DSP Graph เดิมแล้ว');
                renderApp();
            } catch (err) {
                try { stopBrowserCapture(true); } catch (_) {}
                runtime.active = false;
                runtime.mode = kind || 'none';
                runtime.status = 'error';
                runtime.error = err && err.message ? err.message : 'ไม่สามารถเริ่ม Browser Capture ได้';
                state.isPlaying = false;
                if (state.sourceType === 'browserCapture') state.sourceType = 'synth';
                updateHeaderVisualIndicators();
                showToast(runtime.error);
                renderApp();
            }
        }

        function stopBrowserCapture(silent = false, reason = '') {
            const runtime = state.captureRuntime;
            const hadNativeRequest = runtime.mode === 'native' && runtime.status === 'requested';
            const hadCapture = !!(hxAudio.captureStream || hxAudio.captureSourceNode || runtime.active || hadNativeRequest);
            if (hadNativeRequest) {
                try { window.AURA_BACKEND?.stopNativeAudio(); } catch (_) {}
            }
            try { hxAudio.captureSourceNode?.disconnect(); } catch (_) {}
            if (window.AURA_BACKEND?.session) {
                // Session teardown releases AudioWorklet/Worker resources and the selected tracks.
                window.AURA_BACKEND.stopWasmCapture().catch(() => {});
            } else if (hxAudio.captureStream) {
                hxAudio.captureStream.getTracks().forEach(track => { try { track.stop(); } catch (_) {} });
            }
            hxAudio.captureStream = null;
            hxAudio.captureSourceNode = null;
            hxAudio.captureMode = 'none';
            runtime.active = false;
            runtime.status = reason ? 'ended' : 'idle';
            runtime.error = reason || '';
            runtime.mode = 'none';
            runtime.sampleRate = 0;
            runtime.channels = 0;
            runtime.startedAt = 0;
            if (state.sourceType === 'browserCapture') {
                state.sourceType = 'synth';
                state.isPlaying = false;
            }
            if (hadCapture && !silent) {
                showToast(reason || 'หยุด Browser Capture แล้ว');
                renderApp();
            }
            updateHeaderVisualIndicators();
            if (hxAudio.ready) hxAudio.syncDsp();
        }

        function renderApp() {
            const vp = document.getElementById('app-viewport');
            if (!vp) return;

            if (state.currentTab === 'library') {
                vp.innerHTML = renderLibraryTab();
            } else if (state.currentTab === 'radio') {
                vp.innerHTML = renderRadioTab();
            } else if (state.currentTab === 'dsp') {
                vp.innerHTML = renderSoundLabTab();
            } else if (state.currentTab === 'settings') {
                vp.innerHTML = renderSettingsTab();
            }

            if (window.lucide) lucide.createIcons();
            if (typeof syncPlaybackControlState === 'function') syncPlaybackControlState();
        }
