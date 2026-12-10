        /* ----------------------------------------------------------------------
 4. 5 MATERIAL THEMES & CUSTOM IMAGE UPLOADS
 ---------------------------------------------------------------------- */
        const THEME_LIST = [
            { id: 'oled',    name: 'OLED Pitch Black',     swatch: '#000000', isLight: false },
            { id: 'rams',    name: 'Braun Ceramic Bone',   swatch: '#ff4d00', isLight: true  },
            { id: 'nothing', name: 'Nothing Dashed Mono',  swatch: '#ff2a2a', isLight: false },
            { id: 'amber',   name: 'Vacuum Tube Amber',    swatch: '#ffb020', isLight: false },
            { id: 'eink',    name: 'E-Ink Paper Mono',     swatch: '#eaeae6', isLight: true  }
        ];
        /* · mini-preview palettes for the theme cards (bg / surface / text / accent / line) */
        const H79_PREV = {
            oled:    { bg: '#000000', surf: '#131318', txt: '#f4f4f6', acc: '#ffffff', line: 'rgba(255,255,255,.16)' },
            rams:    { bg: '#f2efe9', surf: '#dbd5c8', txt: '#161615', acc: '#ff4d00', line: 'rgba(22,22,21,.22)' },
            nothing: { bg: '#08080a', surf: '#18181e', txt: '#f5f5f7', acc: '#ff2a2a', line: 'rgba(255,255,255,.22)' },
            amber:   { bg: '#0d0a08', surf: '#211913', txt: '#fbf6ee', acc: '#ffb020', line: 'rgba(255,176,32,.28)' },
            eink:    { bg: '#eaeae6', surf: '#d2d2cc', txt: '#111111', acc: '#111111', line: 'rgba(17,17,17,.5)' }
        };
        const H79_ACCENTS = ['#ff4d4d', '#ff8a3d', '#ffc83d', '#7dff6a', '#2fe0b0', '#3dc8ff', '#5b7cff', '#a96bff', '#ff5cc8'];

        window.addEventListener('DOMContentLoaded', () => {
            state.songs = [...BUILTIN_TRACKS];
            updateClock();
            setInterval(updateClock, 1000);
            setInterval(tickPlaybackProgress, 250);
            applyThemeTokens();
            renderApp();
            requestAnimationFrame(realtimeDspTelemetryLoop);
        });

        function updateClock() {
            const el = document.getElementById('sys-clock');
            if (el) {
                el.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
            }
        }

        const escHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
        const revokeUrl = u => { try { if (u && typeof u === 'string' && u.startsWith('blob:')) URL.revokeObjectURL(u); } catch (e) {} };
        function showToast(msg) {
            const stack = document.getElementById('toast-stack');
            if (!stack) return;
            const el = document.createElement('div');
            el.className = 'aura-card-active px-3.5 py-2.5 text-xs flex items-center gap-2 shadow-2xl transition-all duration-300 pointer-events-auto';
            el.innerHTML = `<span class="w-1.5 h-1.5 rounded-full shrink-0" style="background-color: var(--accent);"></span><span></span>`;
            el.lastChild.textContent = msg;
            while (stack.children.length >= 3) stack.firstChild.remove();
            stack.appendChild(el);
            setTimeout(() => {
                el.style.opacity = '0';
                el.style.transform = 'translateY(-6px)';
                setTimeout(() => el.remove(), 260);
            }, 2600);
        }

        function applyThemeTokens() {
            const root = document.documentElement;
            if (!THEME_LIST.some(t => t.id === state.theme)) state.theme = 'oled';
            root.setAttribute('data-theme', state.theme);
            try { const m = document.querySelector('meta[name="theme-color"]'); const c = getComputedStyle(root).getPropertyValue('--bg-chassis').trim(); if (m && c) m.setAttribute('content', c); } catch (_) {}
            const tMeta = THEME_LIST.find(t => t.id === state.theme);
            if (tMeta && tMeta.isLight) root.classList.remove('dark');
            else root.classList.add('dark');

            if (state.customAccent) {
                root.style.setProperty('--accent', state.customAccent);
                root.style.setProperty('--accent-soft', hexToRgba(state.customAccent, 0.16));
                root.style.setProperty('--accent-fg', isColorLight(state.customAccent) ? '#000000' : '#ffffff');
            } else {
                root.style.removeProperty('--accent');
                root.style.removeProperty('--accent-soft');
                root.style.removeProperty('--accent-fg');
            }

            const dotLayer = document.getElementById('dotgrid-layer');
            if (dotLayer) {
                const showDots = state.dotGridEnabled || state.theme === 'nothing';
                dotLayer.style.opacity = showDots ? '1' : '0';
            }

            applyWallpaperStyles();
        }

        function setTheme(themeId) {
            state.theme = themeId;
            state.customAccent = '';
            applyThemeTokens();
            const tName = THEME_LIST.find(t => t.id === themeId)?.name || themeId;
            showToast(`เปลี่ยนธีมวัสดุเป็น ${tName}`);
            renderApp();
        }

        function setCustomAccentColor(hex) {
            state.customAccent = hex;
            applyThemeTokens();
            renderApp();
        }

        function hexToRgba(hex, alpha) {
            const clean = hex.replace('#', '');
            const r = parseInt(clean.substring(0, 2), 16) || 255;
            const g = parseInt(clean.substring(2, 4), 16) || 255;
            const b = parseInt(clean.substring(4, 6), 16) || 255;
            return `rgba(${r}, ${g}, ${b}, ${alpha})`;
        }

        function isColorLight(hex) {
            const clean = hex.replace('#', '');
            const r = parseInt(clean.substring(0, 2), 16) || 0;
            const g = parseInt(clean.substring(2, 4), 16) || 0;
            const b = parseInt(clean.substring(4, 6), 16) || 0;
            return (0.299 * r + 0.587 * g + 0.114 * b) > 165;
        }

        /* --- Custom Image Uploads (Wallpaper, Cover Art, Header Avatar) --- */
        function triggerUploadWallpaper() {
            document.getElementById('input-wallpaper-img')?.click();
        }

        function handleWallpaperUpload(files) {
            if (!files || !files[0]) return;
            revokeUrl(state.wallpaperUrl); state.wallpaperUrl = URL.createObjectURL(files[0]);
            applyWallpaperStyles();
            showToast('อัปโหลดภาพพื้นหลังเรียบร้อยแล้ว');
            renderApp();
        }

        function applyWallpaperStyles() {
            const layer = document.getElementById('wallpaper-layer');
            const img = document.getElementById('wallpaper-img');
            const tint = document.getElementById('wallpaper-tint');
            if (!layer || !img || !tint) return;

            if (state.wallpaperUrl) {
                layer.classList.remove('hidden');
                if (img.dataset.src !== state.wallpaperUrl) {   /* ตั้ง src เฉพาะตอนรูปเปลี่ยน ไม่รีโหลดซ้ำทุกครั้งที่ขยับสไลเดอร์/สลับธีม */
                    img.dataset.src = state.wallpaperUrl;
                    img.src = state.wallpaperUrl;
                }
                img.style.opacity = (state.wallpaperOpacity / 100).toFixed(2);
                const b = Math.max(0, Math.round(state.wallpaperBlur));
                const f = b > 0 ? `blur(${b}px)` : 'none';
                img.style.filter = f; img.style.webkitFilter = f;
                img.style.setProperty('--wp-scale', (1.05 + b * 0.006).toFixed(3));
                tint.style.opacity = (state.wallpaperTint / 100).toFixed(2);
            } else {
                layer.classList.add('hidden');
                img.removeAttribute('src'); delete img.dataset.src;
            }
        }

        function clearWallpaper() {
            state.wallpaperUrl = '';
            applyWallpaperStyles();
            showToast('ลบภาพพื้นหลังแล้ว');
            renderApp();
        }

        function requestCoverArtChange(trackId = null) {
            const curTrack = trackId != null
                ? state.songs.find(track => String(track.id) === String(trackId))
                : (state.songs[state.activeTrackIndex] || state.songs[0]);
            const title = curTrack?.title ? `“${curTrack.title}”` : 'เพลงนี้';
            if (!window.confirm(`ต้องการเปลี่ยนรูปปก${title}หรือไม่?`)) return;
            triggerUploadCoverArt(trackId);
        }

        function triggerUploadCoverArt(trackId = null) {
            const curTrack = state.songs[state.activeTrackIndex] || state.songs[0];
            state.uploadingCoverTargetId = trackId || (curTrack ? curTrack.id : 101);
            document.getElementById('input-cover-img')?.click();
        }

        function handleCoverArtUpload(files) {
            if (!files || !files[0]) return;
            const url = URL.createObjectURL(files[0]);
            const targetId = state.uploadingCoverTargetId || 101;
            revokeUrl(state.customCovers[targetId]);
            state.customCovers[targetId] = url;
            syncMiniPlayerCover();
            showToast('อัปเดตรูปปกเพลงเรียบร้อยแล้ว');
            renderApp();
        }

        const artworkLookupPending = new Set();
        const artworkLookupFailed = new Set();
        const normalizeArtworkToken = value => String(value || '')
            .replace(/\.[a-z0-9]{2,5}$/i, '')
            .replace(/^\s*\d{1,3}\s*[-._)]+\s*/, '')
            .replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
        const getTrackArtworkKey = track => track
            ? [track.title, track.artist, track.album].map(normalizeArtworkToken).join('::')
            : '';
        const getTrackArtwork = track => {
            if (!track) return '';
            const key = track.artworkKey || getTrackArtworkKey(track);
            return state.customCovers[String(track.id)] || track.artworkUrl || track.coverUrl ||
                state.persistedArtworkByTrackKey?.[key] || '';
        };

        function refreshActiveArtwork(trackId) {
            const activeTrack = state.songs[state.activeTrackIndex];
            if (activeTrack && String(activeTrack.id) === String(trackId)) {
                syncMiniPlayerCover();
                syncNowPlayingCover();
            }
            if (state.currentTab === 'library') renderApp();
        }

        async function lookupTrackArtwork(track) {
            if (!track || track.id == null) return;
            const id = String(track.id);
            const stableKey = track.artworkKey || getTrackArtworkKey(track);
            const cachedArtwork = state.persistedArtworkByTrackKey?.[stableKey];
            if (!getTrackArtwork(track) && cachedArtwork) {
                track.artworkUrl = cachedArtwork;
                state.customCovers[id] = cachedArtwork;
                refreshActiveArtwork(id);
                return;
            }
            if (getTrackArtwork(track) || artworkLookupPending.has(id) || artworkLookupFailed.has(id)) return;

            // Android SAF tracks may have embedded artwork even when the filename / tags have no web match.
            if (track._nativeSaf && track.nativeUri && window.HanacNative && typeof window.HanacNative.trackArtwork === 'function') {
                try {
                    const embedded = window.HanacNative.trackArtwork(track.nativeUri);
                    if (embedded && /^data:image\\/(?:jpeg|png|webp);base64,/i.test(embedded)) {
                        track.artworkUrl = embedded;
                        state.customCovers[id] = embedded;
                        if (state.persistedArtworkByTrackKey) state.persistedArtworkByTrackKey[stableKey] = embedded;
                        await window.AURA_MEDIA_DB?.put('images', `coverMeta_${encodeURIComponent(stableKey)}`, await (await fetch(embedded)).blob());
                        refreshActiveArtwork(id);
                        return;
                    }
                } catch (_) {}
            }

            const clean = v => String(v || '')
                .replace(/\.[a-z0-9]{2,5}$/i, '')
                .replace(/^\s*\d{1,3}\s*[-._)]+\s*/, '')
                .replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
            const title = clean(track.title);
            if (!title || title.length < 2) return;
            const artist = clean(track.artist);
            const album = clean(track.album);
            const usefulArtist = artist && !/^(local audio file|unknown artist|unknown|)$/i.test(artist);
            const usefulAlbum = album && !/^(imported storage|unknown album|unknown|)$/i.test(album);
            const terms = [...new Set([
                [title, usefulArtist ? artist : '', usefulAlbum ? album : ''].filter(Boolean).join(' '),
                [title, usefulArtist ? artist : ''].filter(Boolean).join(' '),
                title
            ].filter(Boolean))];
            artworkLookupPending.add(id);
            try {
                const norm = v => normalizeArtworkToken(v).normalize('NFKD')
                    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
                const wanted = norm(title);
                let bestCandidate = null;
                for (const country of ['TH', 'US']) {
                    for (const term of terms) {
                        const endpoint = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=25&country=${country}`;
                        const response = await fetch(endpoint, { headers: { Accept: 'application/json' }, cache: 'no-store' });
                        if (!response.ok) continue;
                        const payload = await response.json();
                        const rows = Array.isArray(payload.results) ? payload.results : [];
                        const scored = rows.map(item => {
                            const foundTitle = norm(item.trackName);
                            const foundArtist = norm(item.artistName);
                            let score = 0;
                            if (foundTitle === wanted) score += 100;
                            else if (foundTitle && wanted && (foundTitle.includes(wanted) || wanted.includes(foundTitle))) score += 65;
                            if (usefulArtist && foundArtist === norm(artist)) score += 35;
                            if (usefulAlbum && norm(item.collectionName) === norm(album)) score += 20;
                            if (item.artworkUrl100) score += 5;
                            return { item, score };
                        }).filter(x => x.item.artworkUrl100).sort((a, b) => b.score - a.score);
                        if (scored[0] && (!bestCandidate || scored[0].score > bestCandidate.score)) bestCandidate = scored[0];
                        if (bestCandidate?.score >= (usefulArtist ? 75 : 65)) break;
                    }
                    if (bestCandidate?.score >= (usefulArtist ? 75 : 65)) break;
                }
                const minimumScore = usefulArtist ? 75 : 65;
                const match = bestCandidate?.score >= minimumScore ? bestCandidate.item : null;
                if (!match?.artworkUrl100) { artworkLookupFailed.add(id); return; }

                const artUrl = match.artworkUrl100.replace(/\d+x\d+bb(?=\.)/, '600x600bb');
                track.artworkUrl = artUrl;
                track.artworkKey = stableKey;
                state.customCovers[id] = artUrl;
                if (state.persistedArtworkByTrackKey) state.persistedArtworkByTrackKey[stableKey] = artUrl;
                refreshActiveArtwork(id);
                await window.AURA_MEDIA_DB?.put('images', `coverUrl_${id}`, artUrl);
                await window.AURA_MEDIA_DB?.put('images', `coverMetaUrl_${encodeURIComponent(stableKey)}`, artUrl);
                try {
                    const imageResponse = await fetch(artUrl, { mode: 'cors', cache: 'force-cache' });
                    if (imageResponse.ok) {
                        const blob = await imageResponse.blob();
                        if (blob && blob.size) {
                            await window.AURA_MEDIA_DB?.put('images', `cover_${id}`, blob);
                            await window.AURA_MEDIA_DB?.put('images', `coverMeta_${encodeURIComponent(stableKey)}`, blob);
                            await window.AURA_MEDIA_DB?.delete('images', `coverUrl_${id}`);
                            await window.AURA_MEDIA_DB?.delete('images', `coverMetaUrl_${encodeURIComponent(stableKey)}`);
                        }
                    }
                } catch (_) { /* The remote image URL remains usable without CORS fetch permission. */ }
            } catch (_) {
                artworkLookupFailed.add(id);
            } finally {
                artworkLookupPending.delete(id);
            }
        }

        function syncMiniPlayerCover() {
            const curTrack = state.songs[state.activeTrackIndex];
            const img = document.getElementById('mini-cover-img');
            const icon = document.getElementById('mini-cover-icon');
            if (!img || !icon) return;

            const station = state.radio?.activeStation;
            const radioCover = state.sourceType === 'stream' ? (station?.favicon || '') : '';
            const coverUrl = state.sourceType === 'stream' ? radioCover : getTrackArtwork(curTrack);
            img.onerror = () => {
                img.classList.add('hidden');
                icon.classList.remove('hidden');
            };
            if (coverUrl) {
                img.src = coverUrl;
                img.classList.remove('hidden');
                icon.classList.add('hidden');
            } else {
                img.removeAttribute('src');
                img.classList.add('hidden');
                icon.classList.remove('hidden');
            }
        }

        function triggerUploadHeaderAvatar() {
            document.getElementById('input-avatar-img')?.click();
        }

        function handleHeaderAvatarUpload(files) {
            if (!files || !files[0]) return;
            revokeUrl(state.headerAvatarUrl); state.headerAvatarUrl = URL.createObjectURL(files[0]);
            const img = document.getElementById('header-avatar-img');
            const fb = document.getElementById('header-avatar-fallback');
            if (img && fb) {
                img.src = state.headerAvatarUrl;
                img.classList.remove('hidden');
                fb.classList.add('hidden');
            }
            showToast('อัปเดตไอคอนแบรนด์เรียบร้อยแล้ว');
            renderApp();
        }
