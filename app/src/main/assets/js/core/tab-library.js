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

            const q = state.searchQuery.toLowerCase();
            const filteredSongs = state.songs.filter(s =>
                s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q)
            );

            return `
                <div class="flex flex-col gap-4">
                    <!-- Search + Import Row -->
                    <div class="flex items-center gap-2">
                        <div class="relative flex-1">
                            <i data-lucide="search" class="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4" style="color: var(--text-muted);"></i>
                            <input type="text" value="${state.searchQuery}" oninput="state.searchQuery = this.value; renderApp();" placeholder="ค้นหาเพลง ศิลปิน หรือไฟล์เสียง..." class="w-full aura-subsurface pl-10 pr-4 py-2.5 text-xs outline-none">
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
                    <div class="aura-card p-1 grid grid-cols-4 gap-1">
                        ${[
                            { id: 'songs', label: 'เพลง' },
                            { id: 'artists', label: 'ศิลปิน' },
                            { id: 'albums', label: 'อัลบั้ม' },
                            { id: 'folders', label: 'โฟลเดอร์' }
                        ].map(st => `
                            <button onclick="state.librarySubTab = '${st.id}'; renderApp();" class="py-2 aura-ctrl micro-label font-medium transition-all ${state.librarySubTab === st.id ? 'aura-accent-pill font-semibold' : 'opacity-70 hover:opacity-100'}">
                                ${st.label}
                            </button>
                        `).join('')}
                    </div>

                    <!-- Content List -->
                    ${renderLibrarySubList(filteredSongs)}
                </div>
            `;
        }

        function renderLibrarySubList(filteredSongs) {
            if (state.librarySubTab === 'songs') {
                return `
                    <div class="flex flex-col gap-2 hx-list-grid" style="--hx-min:22rem"> ${filteredSongs.map((song, idx) => {
                            const realIdx = state.songs.indexOf(song);
                            const isCurrent = state.isPlaying && state.activeTrackIndex === realIdx && (state.sourceType === 'file' || state.sourceType === 'synth');
                            const coverUrl = getTrackArtwork(song);
                            return `
                                <div class="${isCurrent ? 'aura-card-active' : 'aura-card'} p-3 flex items-center justify-between gap-3 transition-all hx-radio-station-card">
                                    <div class="flex items-center gap-3 min-w-0 flex-1 cursor-pointer" onclick="playTrackByIndex(${realIdx})">
                                        <!-- Track Cover Art (shared by library, mini player and now-playing drawer) -->
                                        <div class="w-11 h-11 aura-subsurface flex items-center justify-center overflow-hidden shrink-0 relative">
                                            ${coverUrl
                                                ? `<img src="${escHtml(coverUrl)}" alt="ปกเพลง ${escHtml(song.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" class="w-full h-full object-cover" onerror="this.classList.add('hidden'); this.nextElementSibling.classList.remove('hidden')"><span class="hidden tnum text-xs font-semibold" style="color: var(--text-secondary);">${String(idx + 1).padStart(2, '0')}</span>`
                                                : `<span class="tnum text-xs font-semibold" style="color: var(--text-secondary);">${String(idx + 1).padStart(2, '0')}</span>`
                                            }
                                        </div>

                                        <div class="truncate">
                                            <h4 class="text-xs font-semibold truncate">${escHtml(song.title)}</h4>
                                            <p class="tnum micro-label truncate" style="color: var(--text-secondary);">${escHtml(song.artist)} • ${song.format}</p>
                                        </div>
                                    </div>

                                    <div class="flex items-center gap-2.5 shrink-0">
                                        <span class="tnum micro-label hidden sm:inline" style="color: var(--text-muted);">${song.duration}</span>
                                        <button onclick="playTrackByIndex(${realIdx})" class="w-8 h-8 aura-ctrl ${isCurrent ? 'aura-accent-pill' : 'aura-subsurface'} flex items-center justify-center">
                                            <i data-lucide="${isCurrent ? 'pause' : 'play'}" class="w-3.5 h-3.5 fill-current ${isCurrent ? '' : 'ml-0.5'}"></i>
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
                            <div onclick="playTrackByIndex(${state.songs.indexOf(tracks[0])})" class="aura-card p-4 flex flex-col items-center text-center cursor-pointer">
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
                                <div onclick="playTrackByIndex(${state.songs.indexOf(tracks[0])})" class="aura-card p-3.5 flex flex-col cursor-pointer">
                                    <div class="w-full aspect-square aura-subsurface flex items-center justify-center mb-2.5 overflow-hidden relative">
                                        ${cover ? `<img src="${escHtml(cover)}" class="w-full h-full object-cover" onerror="this.classList.add('hidden')">` : `<i data-lucide="disc" class="w-7 h-7 opacity-60"></i>`}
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
