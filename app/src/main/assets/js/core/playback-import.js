        /* ----------------------------------------------------------------------
 6. AUDIO PLAYBACK & LOCAL FILE IMPORT HANDLERS
 ---------------------------------------------------------------------- */
        function quickToggleReferenceAudio() {
            if (state.isPlaying) {
                togglePlayPause();
            } else {
                if (!state.songs.length) {
                    showToast('ยังไม่มีเพลงในคลัง — นำเข้าไฟล์เพลงก่อนเริ่มเล่น');
                    if (!state.isScanned) { state.isScanned = true; renderApp(); }
                    return;
                }
                playTrackByIndex(state.activeTrackIndex || 0);
            }
        }

        function triggerImportAudioFiles() {
            document.getElementById('input-audio-files')?.click();
        }

        function decodeAudioTagText(bytes, encoding = 3) {
            try {
                if (encoding === 1) return new TextDecoder('utf-16').decode(bytes).replace(/\u0000/g, '').trim();
                if (encoding === 2) return new TextDecoder('utf-16be').decode(bytes).replace(/\u0000/g, '').trim();
                if (encoding === 0) return new TextDecoder('windows-1252').decode(bytes).replace(/\u0000/g, '').trim();
                return new TextDecoder('utf-8').decode(bytes).replace(/\u0000/g, '').trim();
            } catch (_) {
                return Array.from(bytes).map(c => String.fromCharCode(c)).join('').replace(/\u0000/g, '').trim();
            }
        }

        function parseFlacPictureBlock(bytes) {
            try {
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                let p = 0;
                const readU32 = () => { const n = view.getUint32(p, false); p += 4; return n; };
                const pictureType = readU32();
                const mimeLen = readU32();
                const mime = new TextDecoder('utf-8').decode(bytes.slice(p, p + mimeLen)); p += mimeLen;
                const descLen = readU32(); p += descLen;
                p += 16; // width, height, color depth, indexed colors
                const dataLen = readU32();
                if (!dataLen || p + dataLen > bytes.length) return null;
                const imageType = /^image\//i.test(mime) ? mime : 'image/jpeg';
                return new Blob([bytes.slice(p, p + dataLen)], { type: imageType });
            } catch (_) { return null; }
        }

        async function readLocalAudioMetadata(file, maxBytes = 16 * 1024 * 1024) {
            const result = { title: '', artist: '', album: '', artworkBlob: null, lyrics: '' };
            try {
                // Audio tags and cover metadata are located near the beginning for MP3/FLAC.
                // Limit the read to 16 MiB so large music files do not get duplicated in memory.
                const buffer = await file.slice(0, Math.min(file.size, maxBytes)).arrayBuffer();
                const bytes = new Uint8Array(buffer);
                const view = new DataView(buffer);
                const readU32BE = p => view.getUint32(p, false);
                const readU32LE = p => view.getUint32(p, true);
                const ascii = (p, n) => String.fromCharCode(...bytes.slice(p, p + n));

                // ID3v2 metadata and APIC image (MP3; some WAV files also carry ID3 tags).
                if (bytes.length > 10 && ascii(0, 3) === 'ID3') {
                    const version = bytes[3];
                    const synchsafe = p => ((bytes[p] & 0x7f) << 21) | ((bytes[p + 1] & 0x7f) << 14) | ((bytes[p + 2] & 0x7f) << 7) | (bytes[p + 3] & 0x7f);
                    const tagEnd = Math.min(bytes.length, 10 + synchsafe(6));
                    let p = 10;
                    while (p + 10 <= tagEnd) {
                        const frameId = ascii(p, 4);
                        if (!frameId.trim() || frameId.charCodeAt(0) === 0) break;
                        const frameSize = version === 4 ? synchsafe(p + 4) : readU32BE(p + 4);
                        if (frameSize <= 0 || p + 10 + frameSize > tagEnd) break;
                        const frame = bytes.slice(p + 10, p + 10 + frameSize);
                        if (['TIT2', 'TPE1', 'TALB'].includes(frameId) && frame.length > 1) {
                            const value = decodeAudioTagText(frame.slice(1), frame[0]);
                            if (frameId === 'TIT2') result.title = value;
                            if (frameId === 'TPE1') result.artist = value;
                            if (frameId === 'TALB') result.album = value;
                        } else if (frameId === 'USLT' && frame.length > 5 && !result.lyrics) {
                            const enc = frame[0];
                            let q = 4; // encoding + 3-byte language
                            if (enc === 1 || enc === 2) {
                                while (q + 1 < frame.length && !(frame[q] === 0 && frame[q + 1] === 0)) q += 2;
                                q += 2;
                            } else {
                                while (q < frame.length && frame[q] !== 0) q++;
                                q++;
                            }
                            if (q < frame.length) result.lyrics = decodeAudioTagText(frame.slice(q), enc);
                        } else if (frameId === 'APIC' && frame.length > 5) {
                            const enc = frame[0];
                            let q = 1;
                            while (q < frame.length && frame[q] !== 0) q++;
                            const mime = new TextDecoder('latin1').decode(frame.slice(1, q)) || 'image/jpeg';
                            q += 2; // MIME terminator and picture type
                            if (enc === 1 || enc === 2) {
                                while (q + 1 < frame.length && !(frame[q] === 0 && frame[q + 1] === 0)) q += 2;
                                q += 2;
                            } else {
                                while (q < frame.length && frame[q] !== 0) q++;
                                q++;
                            }
                            if (q < frame.length) result.artworkBlob = new Blob([frame.slice(q)], { type: mime });
                        }
                        p += 10 + frameSize;
                    }
                }

                // FLAC Vorbis comments + native PICTURE block.
                if (bytes.length > 8 && ascii(0, 4) === 'fLaC') {
                    let p = 4, last = false;
                    while (!last && p + 4 <= bytes.length) {
                        const header = bytes[p++]; last = !!(header & 0x80);
                        const type = header & 0x7f;
                        const length = (bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2]; p += 3;
                        if (length <= 0 || p + length > bytes.length) break;
                        const block = bytes.slice(p, p + length);
                        if (type === 4 && block.length >= 8) {
                            const v = new DataView(block.buffer, block.byteOffset, block.byteLength);
                            let q = 0;
                            const vendorLen = v.getUint32(q, true); q += 4 + vendorLen;
                            if (q + 4 <= block.length) {
                                const count = v.getUint32(q, true); q += 4;
                                for (let n = 0; n < count && q + 4 <= block.length; n++) {
                                    const size = v.getUint32(q, true); q += 4;
                                    if (!size || q + size > block.length) break;
                                    const entry = new TextDecoder('utf-8').decode(block.slice(q, q + size)); q += size;
                                    const eq = entry.indexOf('='); if (eq < 1) continue;
                                    const key = entry.slice(0, eq).toUpperCase(), value = entry.slice(eq + 1);
                                    if (key === 'TITLE' && !result.title) result.title = value;
                                    if (key === 'ARTIST' && !result.artist) result.artist = value;
                                    if (key === 'ALBUM' && !result.album) result.album = value;
                                    if ((key === 'LYRICS' || key === 'UNSYNCEDLYRICS') && !result.lyrics) result.lyrics = value;
                                }
                            }
                        } else if (type === 6 && !result.artworkBlob) {
                            result.artworkBlob = parseFlacPictureBlock(block);
                        }
                        p += length;
                    }
                }

                // MP4/M4A ilst cover (covr) and text tags.
                if (!result.artworkBlob && (file.name.toLowerCase().endsWith('.m4a') || file.type.includes('mp4'))) {
                    // MP4 metadata (moov/ilst) is often moved to the end by encoders.
                    // Keep a bounded memory footprint while scanning both file edges.
                    let mp4Bytes = bytes;
                    if (file.size > maxBytes) {
                        const tail = new Uint8Array(await file.slice(Math.max(0, file.size - maxBytes), file.size).arrayBuffer());
                        const joined = new Uint8Array(bytes.length + tail.length);
                        joined.set(bytes, 0); joined.set(tail, bytes.length);
                        mp4Bytes = joined;
                    }
                    const mp4View = new DataView(mp4Bytes.buffer, mp4Bytes.byteOffset, mp4Bytes.byteLength);
                    const mp4U32 = p => mp4View.getUint32(p, false);
                    const mp4Ascii = (p, n) => String.fromCharCode(...mp4Bytes.slice(p, p + n));
                    const findBytes = needle => {
                        const arr = Array.from(needle).map(c => c.charCodeAt(0));
                        outer: for (let i = 4; i <= mp4Bytes.length - arr.length; i++) {
                            for (let j = 0; j < arr.length; j++) if (mp4Bytes[i + j] !== arr[j]) continue outer;
                            return i;
                        }
                        return -1;
                    };
                    const parseDataAtom = atomType => {
                        const i = findBytes(atomType); if (i < 4) return null;
                        const atomStart = i - 4, atomSize = mp4U32(atomStart);
                        if (atomSize < 16 || atomStart + atomSize > mp4Bytes.length) return null;
                        let q = i + 4;
                        while (q + 16 <= atomStart + atomSize) {
                            const childSize = mp4U32(q), childType = mp4Ascii(q + 4, 4);
                            if (childSize < 16 || q + childSize > atomStart + atomSize) break;
                            if (childType === 'data') return { kind: mp4U32(q + 8), data: mp4Bytes.slice(q + 16, q + childSize) };
                            q += childSize;
                        }
                        return null;
                    };
                    const cover = parseDataAtom('covr');
                    if (cover?.data?.length) result.artworkBlob = new Blob([cover.data], { type: cover.kind === 14 ? 'image/png' : 'image/jpeg' });
                    const readTextAtom = name => {
                        const item = parseDataAtom(name);
                        return item?.data?.length ? new TextDecoder('utf-8').decode(item.data).replace(/\u0000/g, '').trim() : '';
                    };
                    result.title ||= readTextAtom('\u00a9nam');
                    result.artist ||= readTextAtom('\u00a9ART');
                    result.album ||= readTextAtom('\u00a9alb');
                    result.lyrics ||= readTextAtom('\u00a9lyr');
                }
            } catch (_) { /* Unsupported or malformed tags fall back to filename + online lookup. */ }
            return result;
        }

        function playTrackByIndex(idx) {
            const track = state.songs[idx];
            if (!track) return;

            stopBrowserCapture(true);
            hxAudio.init();
            if (hxAudio.ctx.state === 'suspended') hxAudio.ctx.resume();

            state.activeTrackIndex = idx;
            // SAF metadata and covers are warmed asynchronously; don't search using filename placeholders.
            if (!track._nativeSaf) lookupTrackArtwork(track);
            state.isPlaying = true;
            state.system.audioDisconnected = false;

            if (track.isFile && track.fileUrl) {
                // §6: if the next file was preloaded on the 2nd deck, switch to it instead of reloading
                if (!(typeof hxAudio.gaplessTake === 'function' && hxAudio.gaplessTake(idx, track))) {
                    // stopGenerators() calls pause() on the active Native facade; let its src setter
                    // replace the decoder directly so AudioFocus is not abandoned between tracks.
                    if (!hxAudio.nativeActive) hxAudio.stopGenerators();
                    state.sourceType = 'file';
                    hxAudio.audioEl.src = track.fileUrl;
                    const pp = hxAudio.audioEl.play();
                    if (pp && pp.catch) pp.catch(err => {
                        if (err && err.name === 'AbortError') return;
                        state.isPlaying = false;
                        showToast('เล่นไฟล์ไม่สำเร็จ: เบราว์เซอร์ไม่รองรับรูปแบบนี้');
                        updateHeaderVisualIndicators(); renderApp();
                    });
                }
            } else {
                state.sourceType = 'synth';
                state.virtualTime = 0;
                state.virtualDuration = track.durSec || 222;
                hxAudio.startStudioSynth(track);
            }

            hxAudio.syncDsp();
            showMiniPlayer(track.title, `${track.artist} • ${track.format}`);
            updateHeaderVisualIndicators();
            renderApp();
        }

        function switchTestSourceType(type) {
            stopBrowserCapture(true);
            hxAudio.init();
            if (hxAudio.ctx.state === 'suspended') hxAudio.ctx.resume();
            state.sourceType = type;
            state.isPlaying = true;

            if (type === 'pink') {
                hxAudio.stopGenerators();
                hxAudio.syncDsp();
                showMiniPlayer('Calibrated Pink Noise (-20 dBFS)', 'HANAC-X Acoustic Reference Signal');
            } else if (type === 'sweep') {
                hxAudio.stopGenerators();
                hxAudio.startSweepLoop();
                hxAudio.syncDsp();
                showMiniPlayer('Log Sine Sweep (25 Hz → 18 kHz)', 'Frequency Response Sweep Generator');
            } else {
                const track = state.songs[state.activeTrackIndex] || BUILTIN_TRACKS[0];
                if (track.isFile && track.fileUrl) {
                    state.sourceType = 'file';
                    hxAudio.stopGenerators();
                    hxAudio.audioEl.src = track.fileUrl;
                    hxAudio.audioEl.play().catch(() => {});
                } else {
                    hxAudio.startStudioSynth(track);
                }
                hxAudio.syncDsp();
                showMiniPlayer(track.title, `${track.artist} • ${track.format}`);
            }
            updateHeaderVisualIndicators();
            renderApp();
        }

        function toggleStem(stemKey) {
            state.stems[stemKey] = !state.stems[stemKey];
            hxAudio.applyStemMix();
            renderApp();
        }

        function syncPlaybackControlState() {
            const playing = !!state.isPlaying;
            const iconName = playing ? 'pause' : 'play';
            const mini = document.getElementById('mini-play-btn');
            const drawer = document.getElementById('np-play-btn');
            // lucide.createIcons replaces <i> with <svg>; update the button contents,
            // not a stale <i> selector, so both controls visibly stay in sync.
            if (mini) {
                mini.innerHTML = `<i data-lucide="${iconName}" class="w-4 h-4 fill-current ${playing ? '' : 'ml-0.5'}"></i>`;
                mini.setAttribute('aria-label', playing ? 'หยุดชั่วคราว' : 'เล่น');
                mini.setAttribute('aria-pressed', playing ? 'true' : 'false');
            }
            if (drawer) {
                drawer.innerHTML = `<i data-lucide="${iconName}" class="w-7 h-7 fill-current ${playing ? '' : 'ml-0.5'}"></i>`;
                drawer.setAttribute('aria-label', playing ? 'หยุดชั่วคราว' : 'เล่น');
                drawer.setAttribute('aria-pressed', playing ? 'true' : 'false');
            }
            const disc = document.getElementById('mini-cover-icon');
            if (disc) disc.style.animationPlayState = playing ? 'running' : 'paused';
            if (window.lucide) lucide.createIcons();
        }

        function togglePlayPause() {
            if (state.isPlaying && state.sourceType === 'browserCapture') {
                stopBrowserCapture(false);
                syncPlaybackControlState();
                return;
            }
            hxAudio.init();
            if (hxAudio.ctx.state === 'suspended') hxAudio.ctx.resume();

            const isMediaTrack = (state.sourceType === 'file' || state.sourceType === 'stream') && hxAudio.audioEl && !!hxAudio.audioEl.src;
            if (state.isPlaying) {
                state.isPlaying = false;
                if (isMediaTrack) {
                    hxAudio.audioEl.pause();
                } else {
                    hxAudio.stopGenerators();
                }
            } else {
                state.isPlaying = true;
                if (state.sourceType === 'pink') {
                    hxAudio.syncDsp();
                } else if (state.sourceType === 'sweep') {
                    hxAudio.startSweepLoop();
                    hxAudio.syncDsp();
                } else if (isMediaTrack) {
                    const playRequest = hxAudio.audioEl.play();
                    if (playRequest && typeof playRequest.catch === 'function') {
                        playRequest.catch(() => {
                            state.isPlaying = false;
                            syncPlaybackControlState();
                            updateHeaderVisualIndicators();
                            showToast('เล่นต่อไม่ได้ — ตรวจสอบไฟล์เพลงหรือสตรีม');
                        });
                    }
                } else {
                    const tr = state.songs[state.activeTrackIndex] || null;
                    if (!tr && state.sourceType !== 'synth') {
                        state.isPlaying = false;
                    } else {
                        state.sourceType = 'synth';
                        hxAudio.startStudioSynth(tr);
                    }
                }
            }

            syncPlaybackControlState();
            updateHeaderVisualIndicators();
            renderApp();
        }

        /* Shuffle: random next track (never the same one twice in a row); Previous walks back through what was played. */
        const shuffleHistory = [];
        try { state.shuffle = localStorage.getItem('hx.shuffle') === '1'; } catch (_) { state.shuffle = false; }

        function syncShuffleButton() {
            const b = document.getElementById('np-shuffle-btn');
            if (!b) return;
            b.classList.toggle('aura-accent-pill', !!state.shuffle);
            b.classList.toggle('aura-card', !state.shuffle);
            b.setAttribute('aria-pressed', String(!!state.shuffle));
        }

        window.toggleShuffle = () => {
            state.shuffle = !state.shuffle;
            shuffleHistory.length = 0;
            try { localStorage.setItem('hx.shuffle', state.shuffle ? '1' : '0'); } catch (_) {}
            syncShuffleButton();
            showToast(state.shuffle ? 'เปิดสุ่มเพลง' : 'ปิดสุ่มเพลง (เล่นตามลำดับ)');
        };
        window.syncShuffleButton = syncShuffleButton;

        /* Index of the track nextTrack will play. In shuffle mode the random pick is remembered
 (plannedNext) so the gapless engine can preload exactly the track that will really follow. */
        let plannedNext = -1;
        function peekNextIndex() {
            const n = state.songs.length;
            if (n === 0) return -1;
            if (state.shuffle && n > 1) {
                if (plannedNext >= 0 && plannedNext < n && plannedNext !== state.activeTrackIndex) return plannedNext;
                let i;
                do { i = Math.floor(Math.random() * n); } while (i === state.activeTrackIndex);
                plannedNext = i;
                return i;
            }
            return (state.activeTrackIndex + 1) % n;
        }

        function nextTrack() {
            const n = state.songs.length;
            if (n === 0) return;
            if (state.shuffle && n > 1) {
                shuffleHistory.push(state.activeTrackIndex);
                if (shuffleHistory.length > 50) shuffleHistory.shift();
                const i = peekNextIndex();
                plannedNext = -1;
                playTrackByIndex(i);
                return;
            }
            plannedNext = -1;
            playTrackByIndex((state.activeTrackIndex + 1) % n);
        }

        function prevTrack() {
            const n = state.songs.length;
            if (n === 0) return;
            if (state.shuffle && shuffleHistory.length) {
                const i = shuffleHistory.pop();
                if (i >= 0 && i < n) { playTrackByIndex(i); return; }
            }
            playTrackByIndex((state.activeTrackIndex - 1 + n) % n);
        }

        function showMiniPlayer(title, subtitle) {
            const mp = document.getElementById('mini-player');
            if (mp) mp.classList.remove('hidden');
            const tEl = document.getElementById('mini-title');
            const sEl = document.getElementById('mini-subtitle');
            if (tEl) tEl.textContent = title;
            if (sEl) sEl.textContent = subtitle;
            const btnIcon = document.querySelector('#mini-play-btn i');
            if (btnIcon) btnIcon.setAttribute('data-lucide', state.isPlaying ? 'pause' : 'play');
            syncMiniPlayerCover();
            if (window.lucide) lucide.createIcons();
        }

        function fmtTime(sec) {
            if (!isFinite(sec) || sec < 0) return '0:00';
            const m = Math.floor(sec / 60);
            const s = Math.floor(sec % 60);
            return `${m}:${String(s).padStart(2, '0')}`;
        }

        let progressScrub = null;

        function tickPlaybackProgress() {
            if (progressScrub || !state.isPlaying) return;
            const curEl = document.getElementById('mini-time-cur');
            const durEl = document.getElementById('mini-time-dur');
            const fillEl = document.getElementById('mini-progress-fill');
            if (!curEl || !durEl || !fillEl) return;

            if (state.sourceType === 'file' && hxAudio.audioEl) {
                const c = Number(hxAudio.audioEl.currentTime) || 0;
                const d = Number(hxAudio.audioEl.duration);
                curEl.textContent = fmtTime(c);
                if (Number.isFinite(d) && d > 0) {
                    durEl.textContent = fmtTime(d);
                    fillEl.style.width = `${Math.min(100, (c / d) * 100)}%`;
                } else {
                    durEl.textContent = '…';
                    fillEl.style.width = '0%';
                }
            } else if (state.sourceType === 'synth') {
                state.virtualTime += 0.25;
                if (state.virtualTime >= state.virtualDuration) {
                    nextTrack();
                    return;
                }
                curEl.textContent = fmtTime(state.virtualTime);
                durEl.textContent = fmtTime(state.virtualDuration);
                fillEl.style.width = `${Math.min(100, (state.virtualTime / state.virtualDuration) * 100)}%`;
            } else {
                curEl.textContent = 'LIVE';
                durEl.textContent = state.sourceType.toUpperCase();
                fillEl.style.width = '100%';
            }
        }

        function progressSeekTarget(e) {
            const track = document.getElementById('mini-progress-track');
            if (!track || !e) return null;
            const rect = track.getBoundingClientRect();
            if (!rect.width) return null;
            const x = Number.isFinite(e.clientX) ? e.clientX : rect.left;
            return Math.max(0, Math.min(1, (x - rect.left) / rect.width));
        }

        function paintProgressPreview(ratio) {
            const fill = document.getElementById('mini-progress-fill');
            const cur = document.getElementById('mini-time-cur');
            const dur = document.getElementById('mini-time-dur');
            const media = hxAudio && hxAudio.audioEl;
            const duration = state.sourceType === 'file' && media ? Number(media.duration) :
                (state.sourceType === 'synth' ? Number(state.virtualDuration) : NaN);
            if (!Number.isFinite(duration) || duration <= 0) return;
            const target = ratio * duration;
            if (fill) fill.style.width = (ratio * 100) + '%';
            if (cur) cur.textContent = fmtTime(target);
            if (dur) dur.textContent = fmtTime(duration);
        }

        function startScrubProgress(e) {
            if (!e || (e.button !== undefined && e.button !== 0)) return;
            if (!['file', 'synth'].includes(state.sourceType)) return;
            const media = hxAudio && hxAudio.audioEl;
            const duration = state.sourceType === 'file' && media ? Number(media.duration) : Number(state.virtualDuration);
            if (!Number.isFinite(duration) || duration <= 0) return;
            const ratio = progressSeekTarget(e);
            if (ratio === null) return;
            const track = document.getElementById('mini-progress-track');
            progressScrub = { pointerId: e.pointerId, ratio, duration, sourceType: state.sourceType, media };
            try { if (track && track.setPointerCapture && e.pointerId !== undefined) track.setPointerCapture(e.pointerId); } catch (_) {}
            paintProgressPreview(ratio);
            if (e.preventDefault) e.preventDefault();
        }

        function moveScrubProgress(e) {
            if (!progressScrub || (e.pointerId !== undefined && progressScrub.pointerId !== e.pointerId)) return;
            const ratio = progressSeekTarget(e);
            if (ratio === null) return;
            progressScrub.ratio = ratio;
            paintProgressPreview(ratio);
            if (e.preventDefault) e.preventDefault();
        }

        function endScrubProgress(e) {
            if (!progressScrub || (e && e.pointerId !== undefined && progressScrub.pointerId !== e.pointerId)) return;
            const pending = progressScrub;
            if (e && Number.isFinite(e.clientX)) {
                const ratio = progressSeekTarget(e);
                if (ratio !== null) pending.ratio = ratio;
            }
            progressScrub = null;
            const target = pending.ratio * pending.duration;
            if (pending.sourceType === 'file' && pending.media === hxAudio.audioEl && state.sourceType === 'file') {
                try { pending.media.currentTime = target; } catch (_) {}
            } else if (pending.sourceType === 'synth' && state.sourceType === 'synth') {
                state.virtualTime = target;
            }
            tickPlaybackProgress();
            if (e && e.preventDefault) e.preventDefault();
        }

        function cancelScrubProgress() {
            if (!progressScrub) return;
            progressScrub = null;
            tickPlaybackProgress();
        }

        function scrubProgress(e) {
            // Compatibility entry point for keyboard/legacy click callers.
            startScrubProgress(e);
            endScrubProgress(e);
        }

/* ----------------------------------------------------------------------
 6. AUDIO PLAYBACK & LOCAL FILE IMPORT HANDLERS
 ---------------------------------------------------------------------- */
        function quickToggleReferenceAudio() {
            if (state.isPlaying) {
                togglePlayPause();
            } else {
                if (!state.songs.length) {
                    showToast('ยังไม่มีเพลงในคลัง — นำเข้าไฟล์เพลงก่อนเริ่มเล่น');
                    if (!state.isScanned) { state.isScanned = true; renderApp(); }
                    return;
                }
                playTrackByIndex(state.activeTrackIndex || 0);
            }
        }

        function triggerImportAudioFiles() {
            document.getElementById('input-audio-files')?.click();
        }

        function decodeAudioTagText(bytes, encoding = 3) {
            try {
                if (encoding === 1) return new TextDecoder('utf-16').decode(bytes).replace(/\u0000/g, '').trim();
                if (encoding === 2) return new TextDecoder('utf-16be').decode(bytes).replace(/\u0000/g, '').trim();
                if (encoding === 0) return new TextDecoder('windows-1252').decode(bytes).replace(/\u0000/g, '').trim();
                return new TextDecoder('utf-8').decode(bytes).replace(/\u0000/g, '').trim();
            } catch (_) {
                return Array.from(bytes).map(c => String.fromCharCode(c)).join('').replace(/\u0000/g, '').trim();
            }
        }

        function parseFlacPictureBlock(bytes) {
            try {
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                let p = 0;
                const readU32 = () => { const n = view.getUint32(p, false); p += 4; return n; };
                const pictureType = readU32();
                const mimeLen = readU32();
                const mime = new TextDecoder('utf-8').decode(bytes.slice(p, p + mimeLen)); p += mimeLen;
                const descLen = readU32(); p += descLen;
                p += 16; // width, height, color depth, indexed colors
                const dataLen = readU32();
                if (!dataLen || p + dataLen > bytes.length) return null;
                const imageType = /^image\//i.test(mime) ? mime : 'image/jpeg';
                return new Blob([bytes.slice(p, p + dataLen)], { type: imageType });
            } catch (_) { return null; }
        }

        async function readLocalAudioMetadata(file, maxBytes = 16 * 1024 * 1024) {
            const result = { title: '', artist: '', album: '', artworkBlob: null, lyrics: '' };
            try {
                // Audio tags and cover metadata are located near the beginning for MP3/FLAC.
                // Limit the read to 16 MiB so large music files do not get duplicated in memory.
                const buffer = await file.slice(0, Math.min(file.size, maxBytes)).arrayBuffer();
                const bytes = new Uint8Array(buffer);
                const view = new DataView(buffer);
                const readU32BE = p => view.getUint32(p, false);
                const readU32LE = p => view.getUint32(p, true);
                const ascii = (p, n) => String.fromCharCode(...bytes.slice(p, p + n));

                // ID3v2 metadata and APIC image (MP3; some WAV files also carry ID3 tags).
                if (bytes.length > 10 && ascii(0, 3) === 'ID3') {
                    const version = bytes[3];
                    const synchsafe = p => ((bytes[p] & 0x7f) << 21) | ((bytes[p + 1] & 0x7f) << 14) | ((bytes[p + 2] & 0x7f) << 7) | (bytes[p + 3] & 0x7f);
                    const tagEnd = Math.min(bytes.length, 10 + synchsafe(6));
                    let p = 10;
                    while (p + 10 <= tagEnd) {
                        const frameId = ascii(p, 4);
                        if (!frameId.trim() || frameId.charCodeAt(0) === 0) break;
                        const frameSize = version === 4 ? synchsafe(p + 4) : readU32BE(p + 4);
                        if (frameSize <= 0 || p + 10 + frameSize > tagEnd) break;
                        const frame = bytes.slice(p + 10, p + 10 + frameSize);
                        if (['TIT2', 'TPE1', 'TALB'].includes(frameId) && frame.length > 1) {
                            const value = decodeAudioTagText(frame.slice(1), frame[0]);
                            if (frameId === 'TIT2') result.title = value;
                            if (frameId === 'TPE1') result.artist = value;
                            if (frameId === 'TALB') result.album = value;
                        } else if (frameId === 'USLT' && frame.length > 5 && !result.lyrics) {
                            const enc = frame[0];
                            let q = 4; // encoding + 3-byte language
                            if (enc === 1 || enc === 2) {
                                while (q + 1 < frame.length && !(frame[q] === 0 && frame[q + 1] === 0)) q += 2;
                                q += 2;
                            } else {
                                while (q < frame.length && frame[q] !== 0) q++;
                                q++;
                            }
                            if (q < frame.length) result.lyrics = decodeAudioTagText(frame.slice(q), enc);
                        } else if (frameId === 'APIC' && frame.length > 5) {
                            const enc = frame[0];
                            let q = 1;
                            while (q < frame.length && frame[q] !== 0) q++;
                            const mime = new TextDecoder('latin1').decode(frame.slice(1, q)) || 'image/jpeg';
                            q += 2; // MIME terminator and picture type
                            if (enc === 1 || enc === 2) {
                                while (q + 1 < frame.length && !(frame[q] === 0 && frame[q + 1] === 0)) q += 2;
                                q += 2;
                            } else {
                                while (q < frame.length && frame[q] !== 0) q++;
                                q++;
                            }
                            if (q < frame.length) result.artworkBlob = new Blob([frame.slice(q)], { type: mime });
                        }
                        p += 10 + frameSize;
                    }
                }

                // FLAC Vorbis comments + native PICTURE block.
                if (bytes.length > 8 && ascii(0, 4) === 'fLaC') {
                    let p = 4, last = false;
                    while (!last && p + 4 <= bytes.length) {
                        const header = bytes[p++]; last = !!(header & 0x80);
                        const type = header & 0x7f;
                        const length = (bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2]; p += 3;
                        if (length <= 0 || p + length > bytes.length) break;
                        const block = bytes.slice(p, p + length);
                        if (type === 4 && block.length >= 8) {
                            const v = new DataView(block.buffer, block.byteOffset, block.byteLength);
                            let q = 0;
                            const vendorLen = v.getUint32(q, true); q += 4 + vendorLen;
                            if (q + 4 <= block.length) {
                                const count = v.getUint32(q, true); q += 4;
                                for (let n = 0; n < count && q + 4 <= block.length; n++) {
                                    const size = v.getUint32(q, true); q += 4;
                                    if (!size || q + size > block.length) break;
                                    const entry = new TextDecoder('utf-8').decode(block.slice(q, q + size)); q += size;
                                    const eq = entry.indexOf('='); if (eq < 1) continue;
                                    const key = entry.slice(0, eq).toUpperCase(), value = entry.slice(eq + 1);
                                    if (key === 'TITLE' && !result.title) result.title = value;
                                    if (key === 'ARTIST' && !result.artist) result.artist = value;
                                    if (key === 'ALBUM' && !result.album) result.album = value;
                                    if ((key === 'LYRICS' || key === 'UNSYNCEDLYRICS') && !result.lyrics) result.lyrics = value;
                                }
                            }
                        } else if (type === 6 && !result.artworkBlob) {
                            result.artworkBlob = parseFlacPictureBlock(block);
                        }
                        p += length;
                    }
                }

                // MP4/M4A ilst cover (covr) and text tags.
                if (!result.artworkBlob && (file.name.toLowerCase().endsWith('.m4a') || file.type.includes('mp4'))) {
                    // MP4 metadata (moov/ilst) is often moved to the end by encoders.
                    // Keep a bounded memory footprint while scanning both file edges.
                    let mp4Bytes = bytes;
                    if (file.size > maxBytes) {
                        const tail = new Uint8Array(await file.slice(Math.max(0, file.size - maxBytes), file.size).arrayBuffer());
                        const joined = new Uint8Array(bytes.length + tail.length);
                        joined.set(bytes, 0); joined.set(tail, bytes.length);
                        mp4Bytes = joined;
                    }
                    const mp4View = new DataView(mp4Bytes.buffer, mp4Bytes.byteOffset, mp4Bytes.byteLength);
                    const mp4U32 = p => mp4View.getUint32(p, false);
                    const mp4Ascii = (p, n) => String.fromCharCode(...mp4Bytes.slice(p, p + n));
                    const findBytes = needle => {
                        const arr = Array.from(needle).map(c => c.charCodeAt(0));
                        outer: for (let i = 4; i <= mp4Bytes.length - arr.length; i++) {
                            for (let j = 0; j < arr.length; j++) if (mp4Bytes[i + j] !== arr[j]) continue outer;
                            return i;
                        }
                        return -1;
                    };
                    const parseDataAtom = atomType => {
                        const i = findBytes(atomType); if (i < 4) return null;
                        const atomStart = i - 4, atomSize = mp4U32(atomStart);
                        if (atomSize < 16 || atomStart + atomSize > mp4Bytes.length) return null;
                        let q = i + 4;
                        while (q + 16 <= atomStart + atomSize) {
                            const childSize = mp4U32(q), childType = mp4Ascii(q + 4, 4);
                            if (childSize < 16 || q + childSize > atomStart + atomSize) break;
                            if (childType === 'data') return { kind: mp4U32(q + 8), data: mp4Bytes.slice(q + 16, q + childSize) };
                            q += childSize;
                        }
                        return null;
                    };
                    const cover = parseDataAtom('covr');
                    if (cover?.data?.length) result.artworkBlob = new Blob([cover.data], { type: cover.kind === 14 ? 'image/png' : 'image/jpeg' });
                    const readTextAtom = name => {
                        const item = parseDataAtom(name);
                        return item?.data?.length ? new TextDecoder('utf-8').decode(item.data).replace(/\u0000/g, '').trim() : '';
                    };
                    result.title ||= readTextAtom('\u00a9nam');
                    result.artist ||= readTextAtom('\u00a9ART');
                    result.album ||= readTextAtom('\u00a9alb');
                    result.lyrics ||= readTextAtom('\u00a9lyr');
                }
            } catch (_) { /* Unsupported or malformed tags fall back to filename + online lookup. */ }
            return result;
        }

        function playTrackByIndex(idx) {
            const track = state.songs[idx];
            if (!track) return;

            stopBrowserCapture(true);
            hxAudio.init();
            if (hxAudio.ctx.state === 'suspended') hxAudio.ctx.resume();

            state.activeTrackIndex = idx;
            // SAF metadata and covers are warmed asynchronously; don't search using filename placeholders.
            if (!track._nativeSaf) lookupTrackArtwork(track);
            state.isPlaying = true;
            state.system.audioDisconnected = false;

            if (track.isFile && track.fileUrl) {
                // §6: if the next file was preloaded on the 2nd deck, switch to it instead of reloading
                if (!(typeof hxAudio.gaplessTake === 'function' && hxAudio.gaplessTake(idx, track))) {
                    // stopGenerators() calls pause() on the active Native facade; let its src setter
                    // replace the decoder directly so AudioFocus is not abandoned between tracks.
                    if (!hxAudio.nativeActive) hxAudio.stopGenerators();
                    state.sourceType = 'file';
                    hxAudio.audioEl.src = track.fileUrl;
                    const pp = hxAudio.audioEl.play();
                    if (pp && pp.catch) pp.catch(err => {
                        if (err && err.name === 'AbortError') return;
                        state.isPlaying = false;
                        showToast('เล่นไฟล์ไม่สำเร็จ: เบราว์เซอร์ไม่รองรับรูปแบบนี้');
                        updateHeaderVisualIndicators(); renderApp();
                    });
                }
            } else {
                state.sourceType = 'synth';
                state.virtualTime = 0;
                state.virtualDuration = track.durSec || 222;
                hxAudio.startStudioSynth(track);
            }

            hxAudio.syncDsp();
            showMiniPlayer(track.title, `${track.artist} • ${track.format}`);
            updateHeaderVisualIndicators();
            renderApp();
        }

        function switchTestSourceType(type) {
            stopBrowserCapture(true);
            hxAudio.init();
            if (hxAudio.ctx.state === 'suspended') hxAudio.ctx.resume();
            state.sourceType = type;
            state.isPlaying = true;

            if (type === 'pink') {
                hxAudio.stopGenerators();
                hxAudio.syncDsp();
                showMiniPlayer('Calibrated Pink Noise (-20 dBFS)', 'HANAC-X Acoustic Reference Signal');
            } else if (type === 'sweep') {
                hxAudio.stopGenerators();
                hxAudio.startSweepLoop();
                hxAudio.syncDsp();
                showMiniPlayer('Log Sine Sweep (25 Hz → 18 kHz)', 'Frequency Response Sweep Generator');
            } else {
                const track = state.songs[state.activeTrackIndex] || BUILTIN_TRACKS[0];
                if (track.isFile && track.fileUrl) {
                    state.sourceType = 'file';
                    hxAudio.stopGenerators();
                    hxAudio.audioEl.src = track.fileUrl;
                    hxAudio.audioEl.play().catch(() => {});
                } else {
                    hxAudio.startStudioSynth(track);
                }
                hxAudio.syncDsp();
                showMiniPlayer(track.title, `${track.artist} • ${track.format}`);
            }
            updateHeaderVisualIndicators();
            renderApp();
        }

        function toggleStem(stemKey) {
            state.stems[stemKey] = !state.stems[stemKey];
            hxAudio.applyStemMix();
            renderApp();
        }

        function syncPlaybackControlState() {
            const playing = !!state.isPlaying;
            const iconName = playing ? 'pause' : 'play';
            const mini = document.getElementById('mini-play-btn');
            const drawer = document.getElementById('np-play-btn');
            // lucide.createIcons replaces <i> with <svg>; update the button contents,
            // not a stale <i> selector, so both controls visibly stay in sync.
            if (mini) {
                mini.innerHTML = `<i data-lucide="${iconName}" class="w-4 h-4 fill-current ${playing ? '' : 'ml-0.5'}"></i>`;
                mini.setAttribute('aria-label', playing ? 'หยุดชั่วคราว' : 'เล่น');
                mini.setAttribute('aria-pressed', playing ? 'true' : 'false');
            }
            if (drawer) {
                drawer.innerHTML = `<i data-lucide="${iconName}" class="w-7 h-7 fill-current ${playing ? '' : 'ml-0.5'}"></i>`;
                drawer.setAttribute('aria-label', playing ? 'หยุดชั่วคราว' : 'เล่น');
                drawer.setAttribute('aria-pressed', playing ? 'true' : 'false');
            }
            const disc = document.getElementById('mini-cover-icon');
            if (disc) disc.style.animationPlayState = playing ? 'running' : 'paused';
            if (window.lucide) lucide.createIcons();
        }

        function togglePlayPause() {
            if (state.isPlaying && state.sourceType === 'browserCapture') {
                stopBrowserCapture(false);
                syncPlaybackControlState();
                return;
            }
            hxAudio.init();
            if (hxAudio.ctx.state === 'suspended') hxAudio.ctx.resume();

            const isMediaTrack = (state.sourceType === 'file' || state.sourceType === 'stream') && hxAudio.audioEl && !!hxAudio.audioEl.src;
            if (state.isPlaying) {
                state.isPlaying = false;
                if (isMediaTrack) {
                    hxAudio.audioEl.pause();
                } else {
                    hxAudio.stopGenerators();
                }
            } else {
                state.isPlaying = true;
                if (state.sourceType === 'pink') {
                    hxAudio.syncDsp();
                } else if (state.sourceType === 'sweep') {
                    hxAudio.startSweepLoop();
                    hxAudio.syncDsp();
                } else if (isMediaTrack) {
                    const playRequest = hxAudio.audioEl.play();
                    if (playRequest && typeof playRequest.catch === 'function') {
                        playRequest.catch(() => {
                            state.isPlaying = false;
                            syncPlaybackControlState();
                            updateHeaderVisualIndicators();
                            showToast('เล่นต่อไม่ได้ — ตรวจสอบไฟล์เพลงหรือสตรีม');
                        });
                    }
                } else {
                    const tr = state.songs[state.activeTrackIndex] || null;
                    if (!tr && state.sourceType !== 'synth') {
                        state.isPlaying = false;
                    } else {
                        state.sourceType = 'synth';
                        hxAudio.startStudioSynth(tr);
                    }
                }
            }

            syncPlaybackControlState();
            updateHeaderVisualIndicators();
            renderApp();
        }

        /* Shuffle: random next track (never the same one twice in a row); Previous walks back through what was played. */
        const shuffleHistory = [];
        try { state.shuffle = localStorage.getItem('hx.shuffle') === '1'; } catch (_) { state.shuffle = false; }

        function syncShuffleButton() {
            const b = document.getElementById('np-shuffle-btn');
            if (!b) return;
            b.classList.toggle('aura-accent-pill', !!state.shuffle);
            b.classList.toggle('aura-card', !state.shuffle);
            b.setAttribute('aria-pressed', String(!!state.shuffle));
        }

        window.toggleShuffle = () => {
            state.shuffle = !state.shuffle;
            shuffleHistory.length = 0;
            try { localStorage.setItem('hx.shuffle', state.shuffle ? '1' : '0'); } catch (_) {}
            syncShuffleButton();
            showToast(state.shuffle ? 'เปิดสุ่มเพลง' : 'ปิดสุ่มเพลง (เล่นตามลำดับ)');
        };
        window.syncShuffleButton = syncShuffleButton;

        /* Index of the track nextTrack will play. In shuffle mode the random pick is remembered
 (plannedNext) so the gapless engine can preload exactly the track that will really follow. */
        let plannedNext = -1;
        function peekNextIndex() {
            const n = state.songs.length;
            if (n === 0) return -1;
            if (state.shuffle && n > 1) {
                if (plannedNext >= 0 && plannedNext < n && plannedNext !== state.activeTrackIndex) return plannedNext;
                let i;
                do { i = Math.floor(Math.random() * n); } while (i === state.activeTrackIndex);
                plannedNext = i;
                return i;
            }
            return (state.activeTrackIndex + 1) % n;
        }

        function nextTrack() {
            const n = state.songs.length;
            if (n === 0) return;
            if (state.shuffle && n > 1) {
                shuffleHistory.push(state.activeTrackIndex);
                if (shuffleHistory.length > 50) shuffleHistory.shift();
                const i = peekNextIndex();
                plannedNext = -1;
                playTrackByIndex(i);
                return;
            }
            plannedNext = -1;
            playTrackByIndex((state.activeTrackIndex + 1) % n);
        }

        function prevTrack() {
            const n = state.songs.length;
            if (n === 0) return;
            if (state.shuffle && shuffleHistory.length) {
                const i = shuffleHistory.pop();
                if (i >= 0 && i < n) { playTrackByIndex(i); return; }
            }
            playTrackByIndex((state.activeTrackIndex - 1 + n) % n);
        }

        function showMiniPlayer(title, subtitle) {
            const mp = document.getElementById('mini-player');
            if (mp) mp.classList.remove('hidden');
            const tEl = document.getElementById('mini-title');
            const sEl = document.getElementById('mini-subtitle');
            if (tEl) tEl.textContent = title;
            if (sEl) sEl.textContent = subtitle;
            const btnIcon = document.querySelector('#mini-play-btn i');
            if (btnIcon) btnIcon.setAttribute('data-lucide', state.isPlaying ? 'pause' : 'play');
            syncMiniPlayerCover();
            if (window.lucide) lucide.createIcons();
        }

        function fmtTime(sec) {
            if (!isFinite(sec) || sec < 0) return '0:00';
            const m = Math.floor(sec / 60);
            const s = Math.floor(sec % 60);
            return `${m}:${String(s).padStart(2, '0')}`;
        }

        let progressScrub = null;

        function tickPlaybackProgress() {
            if (progressScrub || !state.isPlaying) return;
            const curEl = document.getElementById('mini-time-cur');
            const durEl = document.getElementById('mini-time-dur');
            const fillEl = document.getElementById('mini-progress-fill');
            if (!curEl || !durEl || !fillEl) return;

            if (state.sourceType === 'file' && hxAudio.audioEl) {
                const c = Number(hxAudio.audioEl.currentTime) || 0;
                const d = Number(hxAudio.audioEl.duration);
                curEl.textContent = fmtTime(c);
                if (Number.isFinite(d) && d > 0) {
                    durEl.textContent = fmtTime(d);
                    fillEl.style.width = `${Math.min(100, (c / d) * 100)}%`;
                } else {
                    durEl.textContent = '…';
                    fillEl.style.width = '0%';
                }
            } else if (state.sourceType === 'synth') {
                state.virtualTime += 0.25;
                if (state.virtualTime >= state.virtualDuration) {
                    nextTrack();
                    return;
                }
                curEl.textContent = fmtTime(state.virtualTime);
                durEl.textContent = fmtTime(state.virtualDuration);
                fillEl.style.width = `${Math.min(100, (state.virtualTime / state.virtualDuration) * 100)}%`;
            } else {
                curEl.textContent = 'LIVE';
                durEl.textContent = state.sourceType.toUpperCase();
                fillEl.style.width = '100%';
            }
        }

        function scrubProgress(e) {
            const track = document.getElementById('mini-progress-track');
            if (!track) return;
            const rect = track.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            if (state.sourceType === 'file' && hxAudio.audioEl && isFinite(hxAudio.audioEl.duration)) {
                hxAudio.audioEl.currentTime = ratio * hxAudio.audioEl.duration;
            } else if (state.sourceType === 'synth') {
                state.virtualTime = ratio * state.virtualDuration;
            }
            tickPlaybackProgress();
        }
