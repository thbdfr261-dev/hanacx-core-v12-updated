        /* ----------------------------------------------------------------------
 7. TAB 1: LIBRARY (`หน้าหลัก`)
 ---------------------------------------------------------------------- */
        function scanDeviceMusic() {
            state.isScanning = true;
            renderApp();
            setTimeout(() => {
                state.isScanning = false;
                state.isScanned = true;
                updateHeaderVisualIndicators();
                showToast(`สแกนพบเพลงและแทร็กทดสอบ ${state.songs.length} รายการ`);
                renderApp();
            }, 800);
        }

        let librarySearchFrame = 0;
        function getFilteredLibrarySongs(query = state.searchQuery) {
            const q = String(query || '').trim().toLowerCase();
            const songs = Array.isArray(state.songs) ? state.songs : [];
            if (!q) return songs;
            return songs.filter(song => {
                const fields = [song && song.title, song && song.artist, song && song.album,
                    song && song.fileName, song && song.format];
                return fields.some(value => String(value || '').toLowerCase().includes(q));
            });
        }

        function refreshLibraryResults() {
            const host = document.getElementById('library-content-list');
            if (!host || !state.isScanned) return false;
            const filteredSongs = getFilteredLibrarySongs();
            host.innerHTML = renderLibrarySubList(filteredSongs);
            // Song rows use inline SVGs; only rehydrate icons for the smaller grouped/empty views.
            if (window.lucide && host.querySelector('[data-lucide]')) lucide.createIcons();
            const count = document.getElementById('library-result-count');
            if (count) count.textContent = filteredSongs.length.toLocaleString() + ' เพลง';
            return true;
        }

        // Search updates only the result region; the input, keyboard and scroll position stay mounted.
        function updateLibrarySearch(value) {
            state.searchQuery = String(value == null ? '' : value);
            if (librarySearchFrame) cancelAnimationFrame(librarySearchFrame);
            librarySearchFrame = requestAnimationFrame(() => {
                librarySearchFrame = 0;
                refreshLibraryResults();
            });
        }

        function updateLibrarySubTab(tab) {
            const allowed = ['songs', 'artists', 'albums', 'folders'];
            if (allowed.indexOf(tab) < 0 || state.librarySubTab === tab) return;
            state.librarySubTab = tab;
            document.querySelectorAll('.hx-library-subtab').forEach(button => {
                const active = button.dataset.librarySubtab === tab;
                button.classList.toggle('aura-accent-pill', active);
                button.classList.toggle('font-semibold', active);
                button.classList.toggle('opacity-70', !active);
                button.setAttribute('aria-pressed', String(active));
            });
            refreshLibraryResults();
        }

        // Artwork/tag warm-up can refresh one visible track without rebuilding the whole Library.
        function refreshLibraryTrackUi(track, metadataChanged = false) {
            if (!track || state.currentTab !== 'library' || !state.isScanned) return false;
            if (metadataChanged && (state.librarySubTab !== 'songs' && state.librarySubTab !== 'folders' ||
                String(state.searchQuery || '').trim())) {
                return refreshLibraryResults();
            }

            const id = String(track.id);
            const nodes = Array.from(document.querySelectorAll('#library-content-list [data-hx-track-cover-id]'))
                .filter(node => node.dataset.hxTrackCoverId === id);
            nodes.forEach(node => {
                const url = getTrackArtwork(track);
                if (!url) return;
                let img = node.querySelector('img');
                if (!img) {
                    node.replaceChildren();
                    img = document.createElement('img');
                    img.className = 'w-full h-full object-cover';
                    img.loading = 'lazy';
                    img.decoding = 'async';
                    img.referrerPolicy = 'no-referrer';
                    const fallback = document.createElement('span');
                    fallback.className = 'hx-cover-placeholder micro-label';
                    fallback.textContent = '♪';
                    fallback.style.color = 'var(--text-secondary)';
                    img.addEventListener('error', () => { img.classList.add('hidden'); }, { once: true });
                    node.appendChild(fallback);
                    node.appendChild(img);
                }
                const nextSrc = String(url);
                if (img.getAttribute('src') !== nextSrc) img.src = nextSrc;
                img.alt = 'ปกเพลง ' + String(track.title || '');
            });

            if (state.librarySubTab === 'songs') {
                document.querySelectorAll('#library-content-list [data-hx-track-id]').forEach(row => {
                    if (row.dataset.hxTrackId !== id) return;
                    const title = row.querySelector('[data-hx-track-title]');
                    const meta = row.querySelector('[data-hx-track-meta]');
                    if (title) title.textContent = String(track.title || 'ไม่ทราบชื่อเพลง');
                    if (meta) meta.textContent = String(track.artist || 'ไม่ทราบศิลปิน') + ' • ' + String(track.format || '');
                });
            }
            return true;
        }
        window.refreshLibraryTrackUi = refreshLibraryTrackUi;

        function renderLibraryTab() {
            if (!state.isScanned) {
                if (state.isScanning) {
                    return `
                        <div class="flex flex-col items-center justify-center min-h-[56vh] text-center px-4">
                            <div class="w-14 h-14 aura-card-active flex items-center justify-center mb-4">
                                <i data-lucide="loader-2" class="w-6 h-6 animate-spin"></i>
                            </div>
                            <h3 class="text-sm font-semibold mb-1">Scanning Audio Storage...</h3>
                            <p class="text-xs" style="color: var(--text-secondary);">กำลังจัดทำดัชนีไฟล์เสียงและเตรียมท่อสัญญาณ HANAC-X</p>
                        </div>
                    `;
                }

                return `
                    <div class="flex flex-col items-center justify-center min-h-[56vh] text-center px-4">
                        <div class="w-16 h-16 aura-card flex items-center justify-center mb-5 shadow-xl">
                            <i data-lucide="music" class="w-7 h-7"></i>
                        </div>
                        <h3 class="text-base font-semibold mb-1.5">AURA OS // Audio Library</h3>
                        <p class="text-xs max-w-sm mb-7 leading-relaxed" style="color: var(--text-secondary);">
                            เลือกโฟลเดอร์เพลงเพื่อสแกน แล้วเลือกเพลงที่ต้องการ (เลือกได้หลายเพลง) ระบบจะจับคู่เนื้อเพลงให้อัตโนมัติ (ไฟล์ .lrc ในโฟลเดอร์ → เนื้อเพลงที่ฝังในไฟล์ → ค้นหาออนไลน์)
                        </p>
                        <div class="flex flex-wrap items-center justify-center gap-2.5">
                            <button onclick="scanMusicFolder()" class="px-6 py-3 aura-ctrl aura-accent-pill text-xs font-semibold shadow-lg active:scale-95 transition-transform flex items-center gap-2">
                                <i data-lucide="folder-search" class="w-4 h-4"></i>
                                <span>สแกนโฟลเดอร์เพลง</span>
                            </button>
                            <button onclick="pickSongs()" class="px-5 py-3 aura-ctrl aura-card text-xs font-medium flex items-center gap-2">
                                <i data-lucide="file-music" class="w-4 h-4"></i>
                                <span>เลือกไฟล์เพลง</span>
                            </button>
                        </div>
                    </div>
                `;
            }

            const filteredSongs = getFilteredLibrarySongs();

            return `
                <div class="flex flex-col gap-4">
                    <!-- Search + Import Row -->
                    <div class="flex items-center gap-2">
                        <div class="relative flex-1">
                            <i data-lucide="search" class="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4" style="color: var(--text-muted);"></i>
                            <input id="library-search-input" type="search" value="${escHtml(state.searchQuery)}" oninput="updateLibrarySearch(this.value)" aria-label="ค้นหาเพลง ศิลปิน อัลบั้ม หรือชื่อไฟล์" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="ค้นหาเพลง ศิลปิน อัลบั้ม หรือไฟล์เสียง..." class="w-full aura-subsurface pl-10 pr-4 py-2.5 text-xs outline-none">
                        </div>
                        <button onclick="scanMusicFolder()" class="px-3.5 py-2.5 aura-ctrl aura-card text-xs font-medium flex items-center gap-1.5 shrink-0">
                            <i data-lucide="folder-search" class="w-4 h-4"></i>
                            <span>สแกนโฟลเดอร์</span>
                        </button>
                        <button onclick="pickSongs()" aria-label="เลือกไฟล์เพลง" class="px-3 py-2.5 aura-ctrl aura-card text-xs font-medium flex items-center gap-1.5 shrink-0">
                            <i data-lucide="file-music" class="w-4 h-4"></i>
                            <span>เลือกไฟล์</span>
                        </button>
                    </div>

                    <!-- 4 Sub-Tabs -->
                    <div class="flex items-center justify-between px-1 micro-label" style="color:var(--text-secondary)">
                        <span id="library-result-count">${filteredSongs.length.toLocaleString()} เพลง</span>
                        <span>LIBRARY / INDEXED</span>
                    </div>
                    <div class="aura-card p-1 grid grid-cols-4 gap-1">
                        ${[
                            { id: 'songs', label: 'เพลง' },
                            { id: 'artists', label: 'ศิลปิน' },
                            { id: 'albums', label: 'อัลบั้ม' },
                            { id: 'folders', label: 'โฟลเดอร์' }
                        ].map(st => `
                            <button type="button" onclick="updateLibrarySubTab('${st.id}')" data-library-subtab="${st.id}" aria-pressed="${state.librarySubTab === st.id}" class="hx-library-subtab py-2 aura-ctrl micro-label font-medium transition-all ${state.librarySubTab === st.id ? 'aura-accent-pill font-semibold' : 'opacity-70 hover:opacity-100'}">
                                ${st.label}
                            </button>
                        `).join('')}
                    </div>

                    <!-- Content List: kept mounted while search text changes -->
                    <div id="library-content-list" aria-live="off" aria-busy="false">
                        ${renderLibrarySubList(filteredSongs)}
                    </div>
                </div>
            `;
        }

        function renderLibrarySubList(filteredSongs) {
            const songIndex = new Map((Array.isArray(state.songs) ? state.songs : [])
                .map((song, index) => [song, index]));
            if (state.librarySubTab === 'songs') {
                if (!filteredSongs.length) {
                    return `
                        <div class="aura-subsurface p-6 flex flex-col items-center text-center gap-2 hx-library-empty">
                            <svg aria-hidden="true" viewBox="0 0 24 24" class="w-6 h-6 opacity-60" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-4-4M8.5 8.5l5 5M13.5 8.5l-5 5"></path></svg>
                            <p class="text-xs font-semibold">${state.searchQuery ? 'ไม่พบเพลงที่ตรงกับคำค้นหา' : 'ยังไม่มีเพลงในคลัง'}</p>
                            <p class="micro-label" style="color:var(--text-secondary)">ลองเปลี่ยนคำค้นหา หรือเพิ่มเพลงจากโฟลเดอร์/ไฟล์ของคุณ</p>
                            ${state.searchQuery ? '<button type="button" onclick="updateLibrarySearch(\'\')" class="px-3 py-2 aura-ctrl aura-card micro-label">ล้างคำค้นหา</button>' : ''}
                        </div>`;
                }
                return `
                    <div class="flex flex-col gap-2 hx-list-grid" style="--hx-min:22rem"> ${filteredSongs.map((song, idx) => {
                            const realIdx = songIndex.get(song);
                            const isCurrent = state.isPlaying && state.activeTrackIndex === realIdx && (state.sourceType === 'file' || state.sourceType === 'synth');
                            const coverUrl = getTrackArtwork(song);
                            return `
                                <div data-hx-track-id="${escHtml(String(song.id))}" class="hx-library-track-card ${isCurrent ? 'aura-card-active' : 'aura-card'} p-3 flex items-center justify-between gap-3 transition-colors hx-radio-station-card">
                                    <div class="flex items-center gap-3 min-w-0 flex-1 cursor-pointer" onclick="playTrackByIndex(${realIdx})">
                                        <!-- Track Cover Art (shared by library, mini player and now-playing drawer) -->
                                        <div data-hx-track-cover-id="${escHtml(String(song.id))}" class="hx-library-cover w-11 h-11 aura-subsurface flex items-center justify-center overflow-hidden shrink-0 relative">
                                            ${coverUrl
                                                ? `<img src="${escHtml(coverUrl)}" alt="ปกเพลง ${escHtml(song.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" class="w-full h-full object-cover" onerror="this.classList.add('hidden'); this.nextElementSibling.classList.remove('hidden')"><span class="hidden tnum text-xs font-semibold" style="color: var(--text-secondary);">${String(idx + 1).padStart(2, '0')}</span>`
                                                : `<span class="tnum text-xs font-semibold" style="color: var(--text-secondary);">${String(idx + 1).padStart(2, '0')}</span>`
                                            }
                                        </div>

                                        <div class="truncate">
                                            <h4 data-hx-track-title class="text-xs font-semibold truncate">${escHtml(song.title || 'ไม่ทราบชื่อเพลง')}</h4>
                                            <p data-hx-track-meta class="tnum micro-label truncate" style="color: var(--text-secondary);">${escHtml(song.artist || 'ไม่ทราบศิลปิน')} • ${escHtml(song.format || '')}</p>
                                        </div>
                                    </div>

                                    <div class="flex items-center gap-2.5 shrink-0">
                                        <span class="tnum micro-label hidden sm:inline" style="color: var(--text-muted);">${song.duration}</span>
                                        <button onclick="playTrackByIndex(${realIdx})" class="w-8 h-8 aura-ctrl ${isCurrent ? 'aura-accent-pill' : 'aura-subsurface'} flex items-center justify-center">
                                            ${isCurrent
                                                ? '<svg aria-hidden="true" viewBox="0 0 24 24" class="w-3.5 h-3.5" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>'
                                                : '<svg aria-hidden="true" viewBox="0 0 24 24" class="w-3.5 h-3.5 ml-0.5" fill="currentColor"><path d="M7 4.8c0-.8.9-1.3 1.6-.9l11 7.1a1.2 1.2 0 0 1 0 2L8.6 20c-.7.4-1.6-.1-1.6-.9V4.8Z"></path></svg>'
                                            }
                                        </button>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                `;
            }

            if (state.librarySubTab === 'artists') {
                const groups = {};
                filteredSongs.forEach(s => { (groups[s.artist] = groups[s.artist] || []).push(s); });
                return `
                    <div class="grid grid-cols-2 gap-2.5 hx-card-grid"> ${Object.entries(groups).map(([artist, tracks]) => `
                            <div onclick="playTrackByIndex(${songIndex.get(tracks[0])})" class="hx-library-artist-card aura-card p-4 flex flex-col items-center text-center cursor-pointer">
                                <div class="w-11 h-11 rounded-full aura-subsurface flex items-center justify-center mb-2.5">
                                    <i data-lucide="mic" class="w-5 h-5"></i>
                                </div>
                                <h4 class="text-xs font-semibold truncate w-full">${escHtml(artist)}</h4>
                                <p class="tnum micro-label mt-0.5" style="color: var(--text-secondary);">${tracks.length} tracks</p>
                            </div>
                        `).join('')}
                    </div>
                `;
            }

            if (state.librarySubTab === 'albums') {
                const groups = {};
                filteredSongs.forEach(s => { (groups[s.album] = groups[s.album] || []).push(s); });
                return `
                    <div class="grid grid-cols-2 gap-2.5 hx-card-grid"> ${Object.entries(groups).map(([album, tracks]) => {
                            const cover = getTrackArtwork(tracks[0]);
                            return `
                                <div class="hx-library-album-card aura-card p-3.5 flex flex-col cursor-pointer" onclick="playTrackByIndex(${songIndex.get(tracks[0])})">
                                    <div data-hx-track-cover-id="${escHtml(String(tracks[0].id))}" class="hx-library-cover w-full aspect-square aura-subsurface flex items-center justify-center mb-2.5 overflow-hidden relative">
                                        ${cover ? `<img src="${escHtml(cover)}" alt="ปกอัลบั้ม ${escHtml(album)}" loading="lazy" decoding="async" class="w-full h-full object-cover" onerror="this.classList.add('hidden')">` : `<i data-lucide="disc" class="w-7 h-7 opacity-60"></i>`}
                                    </div>
                                    <h4 class="text-xs font-semibold truncate">${escHtml(album)}</h4>
                                    <p class="micro-label truncate" style="color: var(--text-secondary);">${escHtml(tracks[0].artist)}</p>
                                </div>
                            `;
                        }).join('')}
                    </div>
                `;
            }

            return `
                <div class="flex flex-col gap-2 hx-list-grid" style="--hx-min:22rem"> ${state.folders.map(f => `
                        <div onclick="scanMusicFolder()" class="aura-card p-4 flex items-center justify-between cursor-pointer">
                            <div class="flex items-center gap-3 min-w-0">
                                <div class="w-10 h-10 aura-subsurface aura-ctrl flex items-center justify-center shrink-0">
                                    <i data-lucide="folder" class="w-4 h-4"></i>
                                </div>
                                <div class="truncate">
                                    <h4 class="tnum text-xs font-medium truncate">${escHtml(f.path)}</h4>
                                    <p class="tnum micro-label" style="color: var(--text-secondary);">${f.count} files • ${f.size}</p>
                                </div>
                            </div>
                            <i data-lucide="chevron-right" class="w-4 h-4 opacity-50"></i>
                        </div>
                    `).join('')}
                </div>
            `;
        }
