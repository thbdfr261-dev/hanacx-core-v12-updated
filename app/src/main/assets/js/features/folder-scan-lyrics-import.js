    /* ===== AURA OS Folder scan · single-song import · lyrics matching =====
 - Folder scan: showDirectoryPicker (Chromium) or <input webkitdirectory> fallback.
 - Lyrics priority: sidecar .lrc/.txt in the same folder > tags embedded in the song > LRCLIB (online, best effort).
 - Lyrics are displayed in the Now Playing drawer; synced (.lrc) lines follow audioEl.currentTime. */
    (() => {
      'use strict';
      const $id = id => document.getElementById(id);
      const AUDIO_EXT = new Set(['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac', 'opus', 'aif', 'aiff', 'wma']);
      const LYRIC_EXT = new Set(['lrc', 'txt']);
      const MAX_SCAN_FILES = 6000;
      const MAX_SCAN_DEPTH = 8;
      const LIST_RENDER_CAP = 200;
      const LRCLIB = 'https://lrclib.net/api';

      const extOf = name => { const s = String(name || ''); const i = s.lastIndexOf('.'); return i >= 0 ? s.slice(i + 1).toLowerCase() : ''; };
      const stripExt = name => String(name || '').replace(/\.[^/.]+$/, '');
      const isLyricFile = f => !!f && LYRIC_EXT.has(extOf(f.name));
      const isAudioFile = f => !!f && f.size > 0 && (AUDIO_EXT.has(extOf(f.name)) || String(f.type || '').startsWith('audio/'));
      const norm = v => String(v || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
      const matchKey = fileName => norm(normalizeArtworkToken(stripExt(fileName)));
      const fmtBytes = n => n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB'
        : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
      const tick = () => new Promise(r => setTimeout(r, 0));

      /* ------------------------------------------------------------------
 1. LYRICS PARSING (LRC with multiple time tags / offset, or plain text)
 ------------------------------------------------------------------ */
      function decodeLyricBytes(buf) {
        const u8 = new Uint8Array(buf);
        if (u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(u8.subarray(2));
        if (u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(u8.subarray(2));
        try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch (_) {}
        for (const enc of ['windows-874', 'shift_jis', 'windows-1252']) {
          try { return new TextDecoder(enc).decode(u8); } catch (_) {}
        }
        return new TextDecoder('utf-8').decode(u8);
      }

      async function readLyricFile(file) {
        if (file.size > 2 * 1024 * 1024) throw new Error('ไฟล์เนื้อเพลงใหญ่เกินไป');
        return decodeLyricBytes(await file.arrayBuffer());
      }

      function parseLyricsText(raw) {
        const text = String(raw || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
        const leadRe = /^(?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+/;
        const timeRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
        const synced = [];
        const plain = [];
        let offset = 0;
        for (const rawLine of text.split('\n')) {
          const line = rawLine.trim();
          if (!line) { if (plain.length && plain[plain.length - 1] !== '') plain.push(''); continue; }
          const off = /^\[offset:\s*([+-]?\d+)\s*\]$/i.exec(line);
          if (off) { offset = parseInt(off[1], 10) / 1000; continue; }
          if (/^\[[a-z]{2,8}:[^\]]*\]$/i.test(line)) continue; // [ti:] [ar:] [al:] [by:] ...
          const lead = leadRe.exec(line);
          if (!lead) { plain.push(line); continue; }
          const body = line.slice(lead[0].length)
            .replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '') // enhanced word-level tags
            .replace(/\s+/g, ' ').trim();
          timeRe.lastIndex = 0;
          let m;
          while ((m = timeRe.exec(lead[0])) !== null) {
            const frac = m[3] ? parseInt(m[3].padEnd(3, '0').slice(0, 3), 10) / 1000 : 0;
            synced.push({ t: Math.max(0, parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + frac - offset), text: body });
          }
          plain.push(body);
        }
        if (synced.length >= 2) {
          synced.sort((a, b) => a.t - b.t);
          return { synced, plain: synced.map(s => s.text) };
        }
        while (plain.length && plain[plain.length - 1] === '') plain.pop();
        while (plain.length && plain[0] === '') plain.shift();
        return { synced: [], plain };
      }

      const hasLyrics = p => !!p && (p.synced.length > 0 || p.plain.some(Boolean));

      function setTrackLyrics(track, parsed, source) {
        if (!hasLyrics(parsed)) return false;
        track.lyrics = { synced: parsed.synced, plain: parsed.plain, source };
        track._lyricsLoading = false;
        return true;
      }

      /* ------------------------------------------------------------------
 2. SIDECAR PAIRING: same folder + same name, then normalised name,
 then a unique normalised name anywhere in the scanned tree.
 ------------------------------------------------------------------ */
      function pairLyricFiles(entries, lyricItems) {
        const exact = new Map(), normed = new Map(), globalNorm = new Map();
        const prefer = (map, key, item) => {
          const cur = map.get(key);
          if (!cur || (extOf(cur.file.name) !== 'lrc' && extOf(item.file.name) === 'lrc')) map.set(key, item);
        };
        lyricItems.forEach(item => {
          const dir = item.dir || '';
          const nk = matchKey(item.file.name);
          prefer(exact, dir + '\u0000' + stripExt(item.file.name).toLowerCase(), item);
          prefer(normed, dir + '\u0000' + nk, item);
          globalNorm.set(nk, globalNorm.has(nk) ? 'AMBIGUOUS' : item);
        });
        entries.forEach(e => {
          const dir = e.dir || '';
          const nk = matchKey(e.file.name);
          let hit = exact.get(dir + '\u0000' + stripExt(e.file.name).toLowerCase()) || normed.get(dir + '\u0000' + nk);
          if (!hit) { const g = globalNorm.get(nk); if (g && g !== 'AMBIGUOUS') hit = g; }
          e.lyricFile = hit ? hit.file : null;
        });
      }

      /* ------------------------------------------------------------------
 3. ONLINE LOOKUP (LRCLIB) — only used when no sidecar / embedded lyrics
 ------------------------------------------------------------------ */
      async function lrclibGet(path) {
        const ctl = new AbortController();
        const tid = setTimeout(() => ctl.abort(), 7000);
        try {
          const res = await fetch(LRCLIB + path, { signal: ctl.signal, headers: { Accept: 'application/json' } });
          if (res.status === 404) return null;
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return await res.json();
        } finally { clearTimeout(tid); }
      }

      function probeDuration(track) {
        if (track.durSec > 0) return Promise.resolve(track.durSec);
        return new Promise(resolve => {
          const a = new Audio();
          a.preload = 'metadata';
          let settled = false;
          const done = v => {
            if (settled) return; settled = true; clearTimeout(timer);
            a.onloadedmetadata = a.onerror = null; a.removeAttribute('src');
            try { a.load(); } catch (_) {}
            resolve(v);
          };
          const timer = setTimeout(() => done(0), 5000);
          a.onloadedmetadata = () => {
            const d = isFinite(a.duration) ? Math.round(a.duration) : 0;
            if (d > 0) track.durSec = d;
            done(d);
          };
          a.onerror = () => done(0);
          a.src = track.fileUrl;
        });
      }

      async function fetchLyricsOnline(track) {
        const clean = v => String(v || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/^\s*\d{1,3}\s*[-._)]+\s*/, '')
          .replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
        let title = clean(track.title), artist = clean(track.artist);
        const album = clean(track.album);
        const okArtist = a => !!a && !/^(local audio file|unknown artist|unknown)$/i.test(a);
        const okAlbum = a => !!a && !/^(imported storage|unknown album|unknown)$/i.test(a);
        if (!okArtist(artist)) {
          artist = '';
          const parts = title.split(/\s+[-–—]\s+/);
          if (parts.length === 2) { artist = clean(parts[0]); title = clean(parts[1]); }
        }
        if (!title || title.length < 2) return null;
        const dur = await probeDuration(track);
        const wanted = norm(title), wantedArtist = norm(artist);

        const score = r => {
          const t = norm(r.trackName || r.name);
          let s = 0;
          if (t && t === wanted) s += 100;
          else if (t && (t.includes(wanted) || wanted.includes(t))) s += 60;
          else return -1;
          const ra = norm(r.artistName);
          if (wantedArtist && ra) {
            if (ra === wantedArtist) s += 35;
            else if (ra.includes(wantedArtist) || wantedArtist.includes(ra)) s += 15;
          }
          if (dur && r.duration) {
            const d = Math.abs(r.duration - dur);
            if (d <= 3) s += 30; else if (d <= 8) s += 10; else if (d > 30) s -= 25;
          }
          if (r.syncedLyrics) s += 15;
          if (r.instrumental) s -= 100;
          return s;
        };
        const usable = r => r && (r.syncedLyrics || r.plainLyrics);

        if (okArtist(artist) && okAlbum(album) && dur) {
          const qs = new URLSearchParams({ track_name: title, artist_name: artist, album_name: album, duration: String(dur) });
          const exact = await lrclibGet('/get?' + qs);
          if (usable(exact)) return parseLyricsText(exact.syncedLyrics || exact.plainLyrics);
        }
        const attempts = [];
        const qs1 = new URLSearchParams({ track_name: title });
        if (artist) qs1.set('artist_name', artist);
        attempts.push('/search?' + qs1);
        attempts.push('/search?' + new URLSearchParams({ q: [title, artist].filter(Boolean).join(' ') }));
        for (const path of attempts) {
          const list = await lrclibGet(path);
          if (!Array.isArray(list) || !list.length) continue;
          const best = list.filter(usable).map(r => ({ r, s: score(r) })).filter(x => x.s >= 60).sort((a, b) => b.s - a.s)[0];
          if (best) return parseLyricsText(best.r.syncedLyrics || best.r.plainLyrics);
        }
        return null;
      }

      async function ensureTrackLyrics(track, force = false) {
        if (!track || !track.isFile || track._lyricsLoading) return;
        if (track.lyrics && !force) return;
        if (!force && track._embeddedLyrics) {
          if (setTrackLyrics(track, parseLyricsText(track._embeddedLyrics), 'ฝังในไฟล์เพลง')) return;
        }
        if (track._lyricsTried && !force) return;
        track._lyricsTried = true;
        track._lyricsLoading = true;
        try {
          const found = await fetchLyricsOnline(track);
          if (!setTrackLyrics(track, found, 'ออนไลน์ (LRCLIB)')) {
            if (force) showToast('ไม่พบเนื้อเพลงออนไลน์สำหรับเพลงนี้');
          }
        } catch (_) {
          if (force) showToast('ค้นหาเนื้อเพลงออนไลน์ไม่สำเร็จ — ตรวจสอบอินเทอร์เน็ต');
        } finally { track._lyricsLoading = false; }
      }

      /* ------------------------------------------------------------------
 4. TRACK CREATION + IMPORT PIPELINE (shared by scan / single / drag-drop)
 ------------------------------------------------------------------ */
      async function buildTrack(file, i, light) {
        const ext = (extOf(file.name) || 'audio').toUpperCase();
        const fileTitle = file.name.replace(/\.[^/.]+$/, '').replace(/^\s*\d{1,3}\s*[-._)]+\s*/, '').replace(/[._]+/g, ' ').trim();
        let meta = {};
        try { meta = await readLocalAudioMetadata(file, light ? 4 * 1024 * 1024 : undefined) || {}; }
        catch (e) { console.warn('Audio metadata read failed:', file.name, e); }
        const track = {
          id: Date.now() + i,
          title: meta.title || fileTitle || file.name,
          artist: meta.artist || 'Local Audio File',
          album: meta.album || 'Imported Storage',
          duration: 'FILE', durSec: 0,
          format: `${ext} Direct`, isFile: true,
          fileUrl: URL.createObjectURL(file),
          fileName: file.name, fileSize: file.size, mimeType: file.type || `audio/${ext.toLowerCase()}`,
          _embeddedLyrics: meta.lyrics || ''
        };
        track.artworkKey = getTrackArtworkKey(track);
        const cached = state.persistedArtworkByTrackKey?.[track.artworkKey];
        if (cached) { track.artworkUrl = cached; state.customCovers[String(track.id)] = cached; }
        if (meta.artworkBlob && meta.artworkBlob.size) {
          const artUrl = URL.createObjectURL(meta.artworkBlob);
          track.artworkUrl = artUrl;
          state.customCovers[String(track.id)] = artUrl;
          state.persistedArtworkByTrackKey[track.artworkKey] = artUrl;
          await window.AURA_MEDIA_DB?.put('images', `coverMeta_${encodeURIComponent(track.artworkKey)}`, meta.artworkBlob);
        }
        return track;
      }

      async function importEntries(entries, opts = {}) {
        hxAudio.init();
        const imported = [];
        let failures = opts.failures || 0;
        for (let i = 0; i < entries.length; i++) {
          const { file, lyricFile } = entries[i];
          try {
            const track = await buildTrack(file, i, !!opts.light);
            if (lyricFile) {
              try {
                const parsed = parseLyricsText(await readLyricFile(lyricFile));
                setTrackLyrics(track, parsed, extOf(lyricFile.name) === 'lrc' ? 'ไฟล์ .lrc' : 'ไฟล์ .txt');
              } catch (e) { console.warn('Lyrics file read failed:', lyricFile.name, e); }
            }
            imported.push(track);
          } catch (err) {
            console.error('Audio import failed:', file && file.name, err);
            failures++;
          }
          if (opts.onProgress && (i % 5 === 4 || i === entries.length - 1)) opts.onProgress(i + 1, entries.length);
          if (i % 10 === 9) await tick();
        }
        if (!imported.length) {
          showToast(`นำเข้าไม่ได้ 0 รายการ • ตรวจสอบชนิดไฟล์หรือสิทธิ์เข้าถึงไฟล์${failures ? ` (${failures} ไฟล์)` : ''}`);
          return imported;
        }
        state.songs.unshift(...imported);
        if (!opts.light) imported.forEach(t => { if (!getTrackArtwork(t)) lookupTrackArtwork(t); });
        state.isScanned = true;
        state.librarySubTab = 'songs';
        const withLyrics = imported.filter(t => t.lyrics).length;
        if (opts.folder) {
          const total = imported.reduce((n, t) => n + (t.fileSize || 0), 0);
          const at = state.folders.findIndex(f => f.path === opts.folder);
          const prevCount = at >= 0 ? (state.folders[at].count || 0) : 0;
          const prevBytes = at >= 0 ? (state.folders[at]._bytes || 0) : 0;
          const row = { path: opts.folder, count: prevCount + imported.length, size: fmtBytes(prevBytes + total), _bytes: prevBytes + total };
          if (at >= 0) state.folders[at] = row; else state.folders.unshift(row);
        }
        if (opts.play) playTrackByIndex(state.songs.indexOf(imported[0]));
        else renderApp();
        const lyricNote = imported.length === 1
          ? (withLyrics ? ` • จับคู่เนื้อเพลงแล้ว (${imported[0].lyrics.source})` : ' • กำลังหาเนื้อเพลง…')
          : ` • มีเนื้อเพลงจับคู่ ${withLyrics}/${imported.length}`;
        showToast(`นำเข้าเพลงสำเร็จ ${imported.length} รายการ${lyricNote}${failures ? ` • ข้าม ${failures} ไฟล์` : ''}`);
        return imported;
      }

      /* Multi-file input / drag-and-drop: audio + .lrc/.txt are paired by file name. */
      window.handleAudioFileUpload = async function (fileList) {
        const all = Array.from(fileList || []);
        if (!all.length) return;
        const input = $id('input-audio-files');
        if (input) input.value = '';
        const audio = all.filter(isAudioFile);
        const lyrics = all.filter(isLyricFile);
        const entries = audio.map(file => ({ file, lyricFile: null, dir: '' }));
        pairLyricFiles(entries, lyrics.map(file => ({ file, dir: '' })));
        await importEntries(entries, { failures: all.length - audio.length - lyrics.length, light: entries.length > 20 });
      };

      /* ------------------------------------------------------------------
 5. FILE PICK: any number of songs, optionally with their .lrc/.txt files
 ------------------------------------------------------------------ */
      window.pickSongs = () => $id('input-song-pick')?.click();

      window.handleSongPick = async function (fileList) {
        const all = Array.from(fileList || []);
        const input = $id('input-song-pick');
        if (input) input.value = '';
        const audio = all.filter(isAudioFile);
        const lyrics = all.filter(isLyricFile);
        if (!audio.length) { showToast('ไม่พบไฟล์เสียงในรายการที่เลือก'); return; }
        const entries = audio.map(file => ({ file, lyricFile: null, dir: '' }));
        pairLyricFiles(entries, lyrics.map(file => ({ file, dir: '' })));
        // One song + one lyric file picked together: pair them even if the names differ.
        if (entries.length === 1 && !entries[0].lyricFile && lyrics.length === 1) entries[0].lyricFile = lyrics[0];
        await importEntries(entries, { play: true, light: entries.length > 20 });
      };

      /* Android SAF library URLs use stable per-document IDs. Name/size remains only as a legacy fallback. */
      window.nativeFileUrl = it => {
        const id = String(it && it.id || '');
        if (/^[a-f0-9]{64}$/.test(id)) {
          return 'https://appassets.androidplatform.net/saf/id/' + id +
            '?name=' + encodeURIComponent(it.name) + '&size=' + encodeURIComponent(it.size);
        }
        return 'https://appassets.androidplatform.net/saf/' + encodeURIComponent(it.name + '|' + it.size);
      };
      window.importNativeLibrary = async function (items) {
        items = Array.isArray(items) ? items : [];
        const keyOf = (n, z) => n + '|' + z;
        const baseOf = p => String(p).replace(/\.[^/.\\]+$/, '').toLowerCase();
        const lrcs = new Map();
        items.forEach(it => { if (extOf(it.name) === 'lrc') lrcs.set(baseOf(it.path), it); });

        // Prefer stable document IDs. Legacy tracks can be relinked by their full relative path;
        // name+size fallback is allowed only when both sides are unique, never for ambiguous duplicates.
        const haveById = new Map(state.songs.filter(t => t._nativeFileId).map(t => [String(t._nativeFileId), t]));
        const legacyByPath = new Map();
        const relativeTrackPath = t => {
          const folder = String(t._folderPath || '');
          return (folder && folder !== 'Imported Storage' ? folder + '/' : '') + String(t.fileName || '');
        };
        state.songs.filter(t => t.fileName && t._folderPath).forEach(t => {
          const key = relativeTrackPath(t).toLowerCase(), list = legacyByPath.get(key) || [];
          list.push(t); legacyByPath.set(key, list);
        });
        const legacyByKey = new Map();
        state.songs.filter(t => t.fileName && !t._nativeFileId).forEach(t => {
          const key = keyOf(t.fileName, t.fileSize), list = legacyByKey.get(key) || [];
          list.push(t); legacyByKey.set(key, list);
        });
        const itemKeyCounts = new Map(), itemPathCounts = new Map();
        items.filter(it => AUDIO_EXT.has(extOf(it.name))).forEach(it => {
          const key = keyOf(it.name, it.size), pathKey = String(it.path).toLowerCase();
          itemKeyCounts.set(key, (itemKeyCounts.get(key) || 0) + 1);
          itemPathCounts.set(pathKey, (itemPathCounts.get(pathKey) || 0) + 1);
        });

        const fresh = [];
        let relinked = 0, n = 0;
        for (const it of items) {
          if (!AUDIO_EXT.has(extOf(it.name))) continue;
          const url = window.nativeFileUrl(it), key = keyOf(it.name, it.size);
          const pathKey = baseOf(it.path), relativePathKey = String(it.path).toLowerCase();
          const pathCandidates = legacyByPath.get(relativePathKey) || [];
          const candidates = legacyByKey.get(key) || [];
          const old = (it.id && haveById.get(String(it.id))) ||
            (itemPathCounts.get(relativePathKey) === 1 && pathCandidates.length === 1 ? pathCandidates[0] : null) ||
            (itemKeyCounts.get(key) === 1 && candidates.length === 1 ? candidates[0] : null);
          const parts = it.path.split('/');
          const folderPath = parts.length > 1 ? parts.slice(0, -1).join('/') : 'Imported Storage';
          if (old) {
            const changed = old.fileUrl !== url;
            old.fileUrl = url;
            old.fileName = it.name;
            old.fileSize = it.size;
            if (it.id) old._nativeFileId = String(it.id);
            old._nativeSaf = true;
            old._lrcPath = pathKey;
            old._folderPath = folderPath;
            old._nativePath = String(it.path);
            if (changed) relinked++;
            continue;
          }
          const ext = extOf(it.name).toUpperCase();
          const track = {
            id: Date.now() + n++,
            title: it.name.replace(/\.[^/.]+$/, '').replace(/^\s*\d{1,3}\s*[-._)]+\s*/, '').replace(/[._]+/g, ' ').trim() || it.name,
            artist: 'Local Audio File', album: parts.length > 1 ? parts[parts.length - 2] : 'Imported Storage',
            duration: 'FILE', durSec: 0, format: `${ext} Direct`, isFile: true, fileUrl: url,
            fileName: it.name, fileSize: it.size, _nativeFileId: it.id ? String(it.id) : '',
            mimeType: `audio/${ext.toLowerCase()}`, _embeddedLyrics: '', _nativeSaf: true, _lrcPath: pathKey, _folderPath: folderPath, _nativePath: String(it.path)
          };
          track.artworkKey = getTrackArtworkKey(track);
          const cached = state.persistedArtworkByTrackKey?.[track.artworkKey];
          if (cached) { track.artworkUrl = cached; state.customCovers[String(track.id)] = cached; }
          fresh.push(track);
        }
        if (fresh.length) {
          state.songs.unshift(...fresh);
          state.isScanned = true;
          state.librarySubTab = 'songs';

          // Keep Android SAF folder counts/bytes aligned with the browser folder-import path.
          const folderTotals = new Map();
          fresh.forEach(track => {
            const path = track._folderPath || 'Imported Storage';
            const row = folderTotals.get(path) || { count: 0, bytes: 0 };
            row.count += 1;
            row.bytes += Math.max(0, Number(track.fileSize) || 0);
            folderTotals.set(path, row);
          });
          folderTotals.forEach((total, path) => {
            const at = state.folders.findIndex(folder => folder.path === path);
            const old = at >= 0 ? state.folders[at] : null;
            const previousBytes = old ? (Number(old._bytes) || 0) : 0;
            const row = {
              path,
              count: (old ? (Number(old.count) || 0) : 0) + total.count,
              _bytes: previousBytes + total.bytes,
              size: fmtBytes(previousBytes + total.bytes)
            };
            if (at >= 0) state.folders[at] = row; else state.folders.push(row);
          });
        }
        if (fresh.length || relinked) { renderApp(); showToast(`โฟลเดอร์เพลง: เพิ่ม ${fresh.length} • เชื่อมใหม่ ${relinked} รายการ`); }
        // lyrics: .lrc next to the song (same folder + base name), read through the same server
        for (let i = 0; i < fresh.length; i++) {
          const lrc = lrcs.get(fresh[i]._lrcPath);
          if (!lrc || lrc.size > 512 * 1024) continue;
          try {
            const parsed = parseLyricsText(await (await fetch(window.nativeFileUrl(lrc))).text());
            setTrackLyrics(fresh[i], parsed, 'ไฟล์ .lrc');
          } catch (_) {}
          if (i % 20 === 19) await tick();
        }
        if (fresh.length) renderApp();
        return { added: fresh.length, relinked };
      };

      /**
       * Hydrate one Android SAF track on first selection. The bridge reads only metadata
       * (plus a bounded tag prefix), never PCM. Large folder scans remain lightweight.
       */
      // Compatibility wrapper: this path is asynchronous and never blocks the play-button tap.
      window.hxHydrateNativeTrackMetadata = function (track) {
        if (!track || !track._nativeSaf) return Promise.resolve(false);
        if (typeof window.hxWarmLibraryTrack !== 'function') return Promise.resolve(false);
        return window.hxWarmLibraryTrack(track);
      };

      /* ------------------------------------------------------------------
 6. FOLDER SCAN (+ result modal: tick any songs, then import)
 ------------------------------------------------------------------ */
      state.scan = { open: false, scanning: false, root: '', found: 0, entries: [], selected: new Set(), filter: '', importing: null, flat: false };

      async function walkDirectoryHandle(handle, prefix, out, depth, onTick) {
        if (depth > MAX_SCAN_DEPTH || out.length >= MAX_SCAN_FILES) return;
        for await (const [name, h] of handle.entries()) {
          if (out.length >= MAX_SCAN_FILES) return;
          if (name.startsWith('.')) continue;
          if (h.kind === 'directory') {
            await walkDirectoryHandle(h, prefix ? prefix + '/' + name : name, out, depth + 1, onTick);
          } else {
            const ext = extOf(name);
            if (!AUDIO_EXT.has(ext) && !LYRIC_EXT.has(ext)) continue;
            try { out.push({ file: await h.getFile(), dir: prefix }); } catch (_) {}
            if (out.length % 25 === 0) onTick(out.length);
          }
        }
      }

      window.scanMusicFolder = async function (presetDir) {
        if (state.scan.scanning || state.scan.importing) return;
        if (!presetDir && window.HanacNative && window.HanacNative.persistent) { window.HanacNative.pickFolder(); return; }   // Android: system folder picker, grant kept across restarts
        const useHandle = !!(presetDir && presetDir.kind === 'directory');   // rescan a remembered folder
        if (useHandle || typeof window.showDirectoryPicker === 'function') {
          let dir;
          try { dir = useHandle ? presetDir : await window.showDirectoryPicker({ mode: 'read' }); }
          catch (e) {
            if (e && e.name === 'AbortError') return;
            $id('input-music-folder')?.click(); // blocked / unsupported context → classic folder input
            return;
          }
          openScanModal(dir.name);
          if (!useHandle) { try { window.hxLibRemember && window.hxLibRemember(dir); } catch (_) {} }   // 
          const out = [];
          try {
            await walkDirectoryHandle(dir, '', out, 0, n => { state.scan.found = n; renderScanSummary(); });
          } catch (e) { console.warn('Folder walk failed:', e); }
          finishScan(dir.name, out, false);
          return;
        }
        $id('input-music-folder')?.click();
      };

      window.handleFolderInput = function (fileList) {
        const files = Array.from(fileList || []);
        const input = $id('input-music-folder');
        if (input) input.value = '';
        if (!files.length) return;
        const first = files.find(f => f.webkitRelativePath);
        const root = first ? first.webkitRelativePath.split('/')[0] : 'ไฟล์ที่เลือก';
        const out = files.filter(f => AUDIO_EXT.has(extOf(f.name)) || LYRIC_EXT.has(extOf(f.name)) || String(f.type || '').startsWith('audio/'))
          .slice(0, MAX_SCAN_FILES).map(file => {
            const parts = String(file.webkitRelativePath || '').split('/');
            parts.pop(); parts.shift();
            return { file, dir: parts.join('/') };
          });
        openScanModal(root);
        finishScan(root, out, !first);
      };

      function openScanModal(root) {
        Object.assign(state.scan, { open: true, scanning: true, root, found: 0, entries: [], selected: new Set(), filter: '', importing: null, flat: false });
        const m = $id('scan-folder-modal');
        if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
        document.body.classList.add('hx-overlay-open');
        renderScanShell();
      }

      function finishScan(root, items, flat) {
        const audio = items.filter(it => isAudioFile(it.file));
        const lyrics = items.filter(it => isLyricFile(it.file));
        const entries = audio.map((it, id) => ({ id, file: it.file, dir: it.dir || '', name: stripExt(it.file.name), lyricFile: null }));
        pairLyricFiles(entries, lyrics);
        entries.sort((a, b) => (a.dir + '/' + a.name).localeCompare(b.dir + '/' + b.name, undefined, { numeric: true, sensitivity: 'base' }));
        Object.assign(state.scan, { scanning: false, root, entries, found: entries.length, selected: new Set(), flat: !!flat });
        renderScanShell();
      }

      window.closeScanModal = function () {
        if (state.scan.importing) return;
        state.scan.open = false;
        const m = $id('scan-folder-modal');
        if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
        const dr = $id('now-playing-drawer');
        if (!dr || dr.classList.contains('hidden')) document.body.classList.remove('hx-overlay-open');
      };

      window.toggleScanEntry = function (id) {
        const sel = state.scan.selected;
        if (sel.has(id)) sel.delete(id); else sel.add(id);
        renderScanList();
        renderScanSummary();
        renderScanActions();
      };

      // Selects every song matching the current search filter (the whole folder when no filter is set).
      window.selectAllScan = function () {
        visibleScanEntries().forEach(e => state.scan.selected.add(e.id));
        renderScanList(); renderScanSummary(); renderScanActions();
      };

      window.clearScanSelection = function () {
        state.scan.selected.clear();
        renderScanList(); renderScanSummary(); renderScanActions();
      };

      window.onScanFilterInput = function (v) {
        state.scan.filter = String(v || '');
        renderScanList();
      };

      function visibleScanEntries() {
        const q = norm(state.scan.filter);
        return q ? state.scan.entries.filter(e => norm(e.name + ' ' + e.dir).includes(q)) : state.scan.entries;
      }

      function renderScanSummary() {
        const el = $id('scan-summary');
        if (!el) return;
        const s = state.scan;
        if (s.importing) {
          el.textContent = `กำลังนำเข้า ${s.importing.done}/${s.importing.total}…`;
        } else if (s.scanning) {
          el.textContent = `กำลังสแกน “${s.root}” … พบไฟล์ ${s.found}`;
        } else {
          const paired = s.entries.filter(e => e.lyricFile).length;
          el.textContent = `“${s.root}” • เพลง ${s.entries.length} • จับคู่ไฟล์เนื้อเพลงได้ ${paired} • เลือกแล้ว ${s.selected.size}`;
        }
      }

      function renderScanShell() {
        const body = $id('scan-modal-body');
        if (!body) return;
        const s = state.scan;
        body.innerHTML = `
          <div class="flex items-center gap-2 p-2.5 aura-subsurface">
            <i data-lucide="${s.scanning ? 'loader-2' : 'folder-open'}" class="w-4 h-4 shrink-0 ${s.scanning ? 'animate-spin' : ''}"></i>
            <span id="scan-summary" class="tnum micro-label min-w-0 break-words"></span>
          </div>
          ${s.scanning ? '' : `
            <div class="relative">
              <i data-lucide="search" class="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4" style="color: var(--text-muted);"></i>
              <input type="text" id="scan-filter" value="${escHtml(s.filter)}" oninput="onScanFilterInput(this.value)" placeholder="ค้นหาในโฟลเดอร์นี้..." aria-label="ค้นหาเพลงในผลสแกน" class="w-full aura-subsurface pl-10 pr-4 py-2.5 text-xs outline-none">
            </div>
            <div class="flex items-center gap-2">
              <button type="button" onclick="selectAllScan()" class="px-3 py-2 aura-ctrl aura-subsurface text-xs font-medium" style="min-height:40px;">เลือกทั้งหมด</button>
              <button type="button" onclick="clearScanSelection()" class="px-3 py-2 aura-ctrl aura-subsurface text-xs font-medium" style="min-height:40px;">ล้างที่เลือก</button>
            </div>
            <p class="micro-label" style="color: var(--text-secondary);">แตะเพื่อเลือกเพลง (เลือกได้หลายเพลง) • เพลงที่ไม่มีไฟล์เนื้อเพลง ระบบจะลองค้นหาออนไลน์ให้ตอนเล่น${s.flat ? ' • เบราว์เซอร์นี้ไม่ส่งโครงสร้างโฟลเดอร์ จึงจับคู่ด้วยชื่อไฟล์' : ''}</p>
            <div id="scan-list" role="group" aria-label="รายการเพลงที่สแกนพบ" class="flex flex-col gap-1.5 overflow-y-auto custom-scrollbar" style="max-height: min(40vh, 40dvh);"></div>`}
        `;
        renderScanSummary();
        if (!s.scanning) renderScanList();
        renderScanActions();
        if (window.lucide) lucide.createIcons();
      }

      function renderScanList() {
        const box = $id('scan-list');
        if (!box) return;
        const s = state.scan;
        const list = visibleScanEntries();
        if (!s.entries.length) {
          box.innerHTML = `<div class="p-6 text-center text-xs aura-subsurface" style="color: var(--text-secondary);">ไม่พบไฟล์เพลง (.mp3 .flac .wav .m4a .ogg ...) ในโฟลเดอร์นี้</div>`;
          return;
        }
        if (!list.length) {
          box.innerHTML = `<div class="p-6 text-center text-xs aura-subsurface" style="color: var(--text-secondary);">ไม่พบเพลงที่ตรงกับคำค้นหา</div>`;
          return;
        }
        const shown = list.slice(0, LIST_RENDER_CAP);
        // Keep chosen songs visible even if they fall outside the render cap.
        list.forEach(e => { if (s.selected.has(e.id) && !shown.includes(e)) shown.push(e); });
        box.innerHTML = shown.map(e => {
          const sel = s.selected.has(e.id);
          const lyricExt = e.lyricFile ? extOf(e.lyricFile.name).toUpperCase() : '';
          return `
            <button type="button" role="checkbox" aria-checked="${sel}" onclick="toggleScanEntry(${e.id})"
              class="w-full text-left p-2.5 ${sel ? 'aura-card-active' : 'aura-subsurface'} flex items-center gap-2.5" style="min-height:46px; ${sel ? 'border-color: var(--accent);' : ''}">
              <span class="w-4 h-4 rounded shrink-0 flex items-center justify-center text-[10px] font-bold leading-none" style="border: 1.5px solid ${sel ? 'var(--accent)' : 'var(--border-strong)'}; ${sel ? 'background: var(--accent); color: var(--bg-chassis, #000);' : ''}">${sel ? '✓' : ''}</span>
              <span class="min-w-0 flex-1">
                <span class="block text-xs font-semibold truncate">${escHtml(e.name)}</span>
                <span class="block tnum micro-label truncate" style="color: var(--text-secondary);">${escHtml(e.dir || '/')} • ${escHtml(extOf(e.file.name).toUpperCase())} • ${fmtBytes(e.file.size)}</span>
              </span>
              <span class="tnum micro-label px-1.5 py-0.5 aura-ctrl shrink-0 ${e.lyricFile ? 'aura-accent-soft font-semibold' : 'aura-subsurface'}" style="${e.lyricFile ? '' : 'color: var(--text-muted);'}">${e.lyricFile ? escHtml(lyricExt) + ' ✓' : 'ไม่มีไฟล์เนื้อ'}</span>
            </button>`;
        }).join('') + (list.length > LIST_RENDER_CAP ? `<p class="micro-label text-center py-1" style="color: var(--text-muted);">แสดง ${LIST_RENDER_CAP} จาก ${list.length} รายการ — พิมพ์ค้นหาเพื่อกรอง หรือกด “เลือกทั้งหมด”</p>` : '');
      }

      function renderScanActions() {
        const box = $id('scan-modal-actions');
        if (!box) return;
        const s = state.scan;
        const busy = !!s.importing || s.scanning;
        const n = s.selected.size;
        const off = busy || !n;
        box.innerHTML = `
          <button type="button" onclick="closeScanModal()" ${s.importing ? 'disabled' : ''} class="px-3.5 py-2.5 aura-ctrl aura-subsurface text-xs font-medium" style="min-height:44px; ${s.importing ? 'opacity:.4;' : ''}">ยกเลิก</button>
          <button type="button" onclick="importSelectedScan()" ${off ? 'disabled' : ''} class="px-4 py-2.5 aura-ctrl aura-accent-pill text-xs font-semibold" style="min-height:44px; ${off ? 'opacity:.4;' : ''}">${n ? `นำเข้าเพลงที่เลือก (${n}) & เล่น` : 'เลือกเพลงก่อน'}</button>`;
      }

      // Imports every ticked song (in folder order) and starts playing the first one.
      window.importSelectedScan = async function () {
        const s = state.scan;
        if (s.importing || !s.selected.size) return;
        const entries = s.entries.filter(e => s.selected.has(e.id)).map(e => ({ file: e.file, lyricFile: e.lyricFile }));
        s.importing = { done: 0, total: entries.length };
        renderScanSummary(); renderScanActions();
        try {
          await importEntries(entries, {
            play: true, folder: s.root, light: entries.length > 20,
            onProgress: (done, total) => { s.importing = { done, total }; renderScanSummary(); }
          });
        } finally { s.importing = null; }
        closeScanModal();
      };

      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && state.scan.open) { e.stopImmediatePropagation(); closeScanModal(); }
      }, true);

      /* ------------------------------------------------------------------
 7. LYRICS PANEL IN NOW PLAYING (synced highlight, tap-to-seek, manual pair)
 ------------------------------------------------------------------ */
      let lyricsSig = '', lyricEls = [], lyricActive = -1, lyricUserScrollUntil = 0;

      function currentTrack() { return state.songs[state.activeTrackIndex] || null; }

      function renderLyricsPanel() {
        const card = $id('np-lyrics-card'), body = $id('np-lyrics-body'), src = $id('np-lyrics-source');
        if (!card || !body || !src) return;
        const tr = currentTrack();
        const show = state.sourceType === 'file' && !!tr && !!tr.isFile;
        card.classList.toggle('hidden', !show);
        lyricEls = []; lyricActive = -1;
        if (!show) return;
        const ly = tr.lyrics;
        if (ly && (ly.synced.length || ly.plain.some(Boolean))) {
          src.textContent = ly.source + (ly.synced.length ? ' • SYNC' : ' • TEXT');
          if (ly.synced.length) {
            body.innerHTML = '<div aria-hidden="true" style="height:3rem"></div>' +
              ly.synced.map((l, i) => `<p class="np-lyric-line" data-i="${i}" onclick="seekToLyric(${i})">${escHtml(l.text) || '♪'}</p>`).join('') +
              '<div aria-hidden="true" style="height:3rem"></div>';
            lyricEls = Array.from(body.querySelectorAll('.np-lyric-line'));
          } else {
            body.innerHTML = ly.plain.map(t => t ? `<p class="np-lyric-line is-plain">${escHtml(t)}</p>` : '<div aria-hidden="true" style="height:.7rem"></div>').join('');
          }
          body.scrollTop = 0;
        } else if (tr._lyricsLoading) {
          src.textContent = 'กำลังค้นหา…';
          body.innerHTML = '<p class="np-lyric-empty">กำลังค้นหาเนื้อเพลงออนไลน์…</p>';
        } else {
          src.textContent = 'ยังไม่มีเนื้อเพลง';
          body.innerHTML = '<p class="np-lyric-empty">ไม่พบเนื้อเพลง — เปิดเมนู ⋮ เพื่อเลือกไฟล์เนื้อเพลงหรือค้นหาออนไลน์</p>';
        }
      }

      function lyricsSignature() {
        const tr = currentTrack();
        const ly = tr && tr.lyrics;
        return [tr ? tr.id : '', state.sourceType, tr && tr._lyricsLoading ? 'L' : '', ly ? ly.source + ly.synced.length + ly.plain.length : 'N'].join('|');
      }

      let lyricAnim = 0;
      function lyricScrollTo(body, target) {
        cancelAnimationFrame(lyricAnim);
        const from = body.scrollTop, delta = target - from;
        if (Math.abs(delta) < 1) return;
        const dur = Math.min(380, Math.max(200, Math.abs(delta) * 0.8)), t0 = performance.now();
        const step = now => {
          if (Date.now() < lyricUserScrollUntil) return;
          const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3);
          body.scrollTop = from + delta * e;
          if (p < 1) lyricAnim = requestAnimationFrame(step);
        };
        lyricAnim = requestAnimationFrame(step);
      }

      function highlightLyric(force) {
        const tr = currentTrack();
        const ly = tr && tr.lyrics;
        if (!ly || !ly.synced.length || state.sourceType !== 'file' || !lyricEls.length) return;
        const drawer = $id('now-playing-drawer');
        if (!drawer || drawer.classList.contains('hidden')) return;
        const t = (hxAudio.audioEl ? hxAudio.audioEl.currentTime : 0) + 0.1;
        const arr = ly.synced;
        let lo = 0, hi = arr.length - 1, idx = -1;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (arr[mid].t <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
        if (idx === lyricActive && !force) return;
        lyricActive = idx;
        lyricEls.forEach((el, i) => {
          el.classList.toggle('is-active', i === idx);
          el.classList.toggle('is-past', i < idx);
        });
        const body = $id('np-lyrics-body');
        const el = lyricEls[idx];
        if (body && Date.now() > lyricUserScrollUntil) {
          if (!el) { lyricScrollTo(body, 0); return; }
          const top = el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
          lyricScrollTo(body, Math.max(0, top - body.clientHeight / 2 + el.offsetHeight / 2));
        }
      }
      (function lyricLoop() { highlightLyric(); requestAnimationFrame(lyricLoop); })();

      setInterval(() => {
        const sig = lyricsSignature();
        if (sig !== lyricsSig) { lyricsSig = sig; renderLyricsPanel(); }
        highlightLyric();
      }, 200);

      // Let the user read freely for 3 s after touching / wheeling the lyrics box.
      ['pointerdown', 'wheel', 'touchmove'].forEach(ev => document.addEventListener(ev, e => {
        if (e.target && e.target.closest && e.target.closest('#np-lyrics-body')) lyricUserScrollUntil = Date.now() + 3000;
      }, { passive: true }));

      window.seekToLyric = function (i) {
        const tr = currentTrack();
        const line = tr && tr.lyrics && tr.lyrics.synced[i];
        if (!line || state.sourceType !== 'file' || !hxAudio.audioEl) return;
        try { hxAudio.audioEl.currentTime = line.t; } catch (_) {}
        lyricUserScrollUntil = 0;
      };

      window.pickLyricsFile = function () {
        const tr = currentTrack();
        if (!tr || !tr.isFile) { showToast('เลือกเพลงจากไฟล์ก่อนจับคู่เนื้อเพลง'); return; }
        $id('input-lyrics-file')?.click();
      };

      window.handleLyricsFileInput = async function (fileList) {
        const file = Array.from(fileList || [])[0];
        const input = $id('input-lyrics-file');
        if (input) input.value = '';
        const tr = currentTrack();
        if (!file || !tr) return;
        try {
          const parsed = parseLyricsText(await readLyricFile(file));
          if (!setTrackLyrics(tr, parsed, 'เลือกเอง (.' + (extOf(file.name) || 'txt') + ')')) { showToast('ไฟล์นี้ไม่มีเนื้อเพลงที่อ่านได้'); return; }
          lyricsSig = ''; // force panel refresh
          showToast('จับคู่เนื้อเพลงกับ “' + tr.title + '” แล้ว');
        } catch (e) { showToast('อ่านไฟล์เนื้อเพลงไม่ได้: ' + (e && e.message ? e.message : e)); }
      };

      window.refetchLyricsOnline = async function () {
        const tr = currentTrack();
        if (!tr || !tr.isFile) { showToast('เลือกเพลงจากไฟล์ก่อนค้นหาเนื้อเพลง'); return; }
        lyricsSig = '';
        await ensureTrackLyrics(tr, true);
      };

      // Fetch lyrics when a song starts playing; refresh the panel when the drawer opens.
      const basePlayTrack = window.playTrackByIndex;
      window.playTrackByIndex = function (idx) {
        const t = state.songs[idx];
        // Start playback first; embedded tags/artwork may take time to parse.
        basePlayTrack(idx);
        if (t && t._nativeSaf) {
          Promise.resolve(window.hxHydrateNativeTrackMetadata(t)).then(() => {
            if (state.songs[state.activeTrackIndex] === t) {
              if (typeof showMiniPlayer === 'function') showMiniPlayer(t.title, `${t.artist} • ${t.format}`);
              if (state.currentTab === 'library') renderApp();
            }
            ensureTrackLyrics(t);
          }).catch(() => ensureTrackLyrics(t));
        } else if (t) ensureTrackLyrics(t);
      };
      const baseOpenDrawer = window.openNowPlayingDrawer;
      window.openNowPlayingDrawer = function () {
        baseOpenDrawer();
        lyricsSig = '';
        renderLyricsPanel();
      };
    })();
