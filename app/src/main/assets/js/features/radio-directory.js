    (() => {
      'use strict';

      const RADIO_FAV_KEY = 'hx.radio.favorites.v1';
      const RADIO_COUNTRIES = [
        { id: 'FAV', flag: '⭐', label: 'โปรด' },
        { id: 'TH', flag: '🇹🇭', label: 'ไทย' },
        { id: 'US', flag: '🇺🇸', label: 'สหรัฐฯ' },
        { id: 'JP', flag: '🇯🇵', label: 'ญี่ปุ่น' },
        { id: 'KR', flag: '🇰🇷', label: 'เกาหลี' },
        { id: 'ID', flag: '🇮🇩', label: 'อินโดนีเซีย' },
        { id: 'TW', flag: '🇹🇼', label: 'ไต้หวัน' },
        { id: 'GB', flag: '🇬🇧', label: 'อังกฤษ' },
        { id: 'DE', flag: '🇩🇪', label: 'เยอรมนี' },
        { id: 'FR', flag: '🇫🇷', label: 'ฝรั่งเศส' },
        { id: 'BR', flag: '🇧🇷', label: 'บราซิล' },
        { id: 'CA', flag: '🇨🇦', label: 'แคนาดา' },
        { id: 'GLOBAL', flag: '🌍', label: 'ทั่วโลก' }
      ];

      const RADIO_GENRES = [
        { id: 'all', label: 'ทั้งหมด', tag: '' },
        { id: 'hifi', label: 'Hi-Fi (≥192k)', tag: '' },
        { id: 'pop', label: 'Pop / Hits', tag: 'pop' },
        { id: 'jazz', label: 'Jazz / Chill', tag: 'jazz' },
        { id: 'lofi', label: 'Lo-Fi / Ambient', tag: 'ambient' },
        { id: 'electronic', label: 'EDM / Electronic', tag: 'electronic' },
        { id: 'anime', label: 'Anime / Anisong', tag: 'anime' },
        { id: 'jpop', label: 'J-Pop', tag: 'jpop' },
        { id: 'kpop', label: 'K-Pop', tag: 'kpop' },
        { id: 'news', label: 'News / Talk', tag: 'news' }
      ];

      const CURATED_FALLBACK_STATIONS = [
        { stationuuid: 'curated-us-groovesalad', name: 'SomaFM: Groove Salad', url: 'https://ice1.somafm.com/groovesalad-256-mp3', favicon: 'https://somafm.com/img3/groovesalad-400.jpg', countrycode: 'US', state: 'San Francisco • Ambient / Chill', tags: 'ambient, chillout', codec: 'MP3', bitrate: 256 },
        { stationuuid: 'curated-us-radioparadise', name: 'Radio Paradise Main Mix', url: 'https://stream.radioparadise.com/aac-320', favicon: 'https://radioparadise.com/apple-touch-icon.png', countrycode: 'US', state: 'California • Eclectic / Hi-Fi', tags: 'rock, pop, indie', codec: 'AAC', bitrate: 320 },
        { stationuuid: 'curated-jp-asiadream', name: 'Asia DREAM Radio - J-Pop Hits', url: 'https://igor.torontocast.com:1025/;', favicon: '', countrycode: 'JP', state: 'Tokyo • J-Pop / Anime', tags: 'jpop, anime', codec: 'MP3', bitrate: 128 },
        { stationuuid: 'curated-jp-shonan', name: 'Shonan Beach FM 78.9', url: 'https://shonanbeachfm.out.airtime.pro/shonanbeachfm_a', favicon: '', countrycode: 'JP', state: 'Kanagawa • Jazz / Bossa Nova', tags: 'jazz, chill', codec: 'MP3', bitrate: 128 },
        { stationuuid: 'curated-kr-bigb', name: 'Big B Radio - K-Pop Station', url: 'https://antares.dribbcast.com/proxy/kpop?mp=/s', favicon: '', countrycode: 'KR', state: 'Seoul • K-Pop / Dance', tags: 'kpop, pop', codec: 'MP3', bitrate: 128 },
        { stationuuid: 'curated-th-lounge', name: 'Bangkok Chill & Lounge FM', url: 'https://ice1.somafm.com/lush-128-aac', favicon: '', countrycode: 'TH', state: 'Bangkok • Chill / Easy Listening', tags: 'chill, lounge', codec: 'AAC', bitrate: 128 },
        { stationuuid: 'curated-animeamaze', name: 'AnimeAMAZE • Anime Songs', url: 'https://radio.animeamaze.net:8443/AnimeAMAZE64', favicon: 'https://www.animeamaze.net/favicon.ico', countrycode: 'GLOBAL', state: 'Anime • Anisong / Openings / Endings', tags: 'anime, anisong, j-pop, soundtrack', codec: 'AAC', bitrate: 64 }
      ];

      let savedFavs = [];
      try { savedFavs = JSON.parse(localStorage.getItem(RADIO_FAV_KEY) || '[]'); } catch (_) {}

      state.radio = {
        country: 'TH',
        genre: 'all',
        searchQuery: '',
        showCustomUrlBox: false,
        customUrlInput: '',
        customNameInput: '',
        stations: [],
        loading: false,
        error: null,
        activeStation: null,
        favorites: Array.isArray(savedFavs) ? savedFavs : []
      };

      function persistRadioStorage() {
        try { localStorage.setItem(RADIO_FAV_KEY, JSON.stringify(state.radio.favorites)); } catch (_) {}
      }

      function getFlagEmoji(code) {
        const map = { TH: '🇹🇭', US: '🇺🇸', JP: '🇯🇵', KR: '🇰🇷', GB: '🇬🇧', DE: '🇩🇪', FR: '🇫🇷', SG: '🇸🇬', CUSTOM: '🔗' };
        return map[(code || '').toUpperCase()] || '🌐';
      }

      // Radio Browser: ขอรายชื่อเซิร์ฟเวอร์ล่าสุดจาก /json/servers แล้วสุ่มลองทีละตัว (ตามเอกสารของ API)
      const RB_BOOTSTRAP = [
        'https://all.api.radio-browser.info',
        'https://de1.api.radio-browser.info',
        'https://nl1.api.radio-browser.info',
        'https://at1.api.radio-browser.info'
      ];
      const RB_FALLBACK_HOSTS = ['de1.api.radio-browser.info', 'nl1.api.radio-browser.info', 'at1.api.radio-browser.info'];
      const RB_SERVERS_KEY = 'aura.rb.servers.v1';
      const RB_SERVERS_TTL = 24 * 60 * 60 * 1000;
      const RB_HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

      function rbShuffle(arr) {
        const a = arr.slice();
        for (let i = a.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
      }

      async function rbFetchJson(url, timeoutMs) {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const res = await fetch(url, { signal: controller.signal });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return await res.json();
        } finally { clearTimeout(tid); }
      }

      async function loadRadioServers(forceRefresh) {
        if (!forceRefresh) {
          try {
            const c = JSON.parse(localStorage.getItem(RB_SERVERS_KEY) || 'null');
            if (c && Array.isArray(c.hosts) && c.hosts.length && Date.now() - c.t < RB_SERVERS_TTL) return c.hosts;
          } catch (_) {}
        }
        for (const base of [RB_BOOTSTRAP[0], ...rbShuffle(RB_BOOTSTRAP.slice(1))]) {
          try {
            const list = await rbFetchJson(base + '/json/servers', 4500);
            const hosts = Array.isArray(list)
              ? [...new Set(list.map(x => String((x && x.name) || '').trim().toLowerCase()).filter(h => RB_HOST_RE.test(h)))]
              : [];
            if (hosts.length) {
              try { localStorage.setItem(RB_SERVERS_KEY, JSON.stringify({ t: Date.now(), hosts })); } catch (_) {}
              return hosts;
            }
          } catch (_) {}
        }
        return RB_FALLBACK_HOSTS.slice();
      }

      /* แข่งหลายเซิร์ฟเวอร์พร้อมกัน (ตัวแรกที่ตอบชนะ) แทนการไล่ทีละตัวที่อาจรอรวม ~55 วินาที
 + จำผลล่าสุดของแต่ละคำค้น: ออฟไลน์/เซิร์ฟเวอร์ล่ม ยังแสดงรายการเดิมได้ */
      const RB_CACHE_KEY = 'aura.rb.cache.v1', RB_CACHE_MAX = 12;
      const rbAny = ps => Promise.any ? Promise.any(ps) : new Promise((res, rej) => { let n = ps.length; const errs = []; ps.forEach(p => p.then(res, er => { errs.push(er); if (--n === 0) rej(errs); })); });
      function rbCacheRead(key) { try { const c = JSON.parse(localStorage.getItem(RB_CACHE_KEY) || '{}'); return c[key] && Array.isArray(c[key].d) ? c[key] : null; } catch (_) { return null; } }
      function rbCacheWrite(key, data) {
        try {
          const c = JSON.parse(localStorage.getItem(RB_CACHE_KEY) || '{}');
          c[key] = { t: Date.now(), d: data.slice(0, 45).map(s => ({ stationuuid: s.stationuuid, name: s.name, url: s.url, url_resolved: s.url_resolved, favicon: s.favicon, countrycode: s.countrycode, state: s.state, tags: s.tags, codec: s.codec, bitrate: s.bitrate })) };
          const keys = Object.keys(c); if (keys.length > RB_CACHE_MAX) keys.sort((a, b) => c[a].t - c[b].t).slice(0, keys.length - RB_CACHE_MAX).forEach(k => delete c[k]);
          localStorage.setItem(RB_CACHE_KEY, JSON.stringify(c));
        } catch (_) {}
      }
      async function searchRadioBrowser(paramsStr) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const hosts = rbShuffle(await loadRadioServers(attempt === 1)).slice(0, 3);
          try {
            const data = await rbAny(hosts.map(h => rbFetchJson(`https://${h}/json/stations/search?${paramsStr}`, 5000)
              .then(d => { if (!Array.isArray(d)) throw new Error('bad payload'); return d; })));
            rbCacheWrite(paramsStr, data);
            return data;
          } catch (_) {}
        }
        const c = rbCacheRead(paramsStr);
        if (c && c.d.length) { try { showToast('เชื่อมต่อฐานข้อมูลวิทยุไม่ได้ — แสดงรายการที่เคยโหลดไว้'); } catch (_) {} return c.d; }
        return null;
      }

      let fetchSeqId = 0;
      let searchDebounceTimer = null;

      window.fetchGlobalRadioStations = async () => {
        const r = state.radio;
        if (r.country === 'FAV') {
          r.loading = false;
          r.error = null;
          if (state.currentTab === 'radio') refreshRadioStationsPanel();
          return;
        }

        const reqId = ++fetchSeqId;
        r.loading = true;
        r.error = null;
        if (state.currentTab === 'radio') refreshRadioStationsPanel();

        const params = new URLSearchParams({ limit: '45', hidebroken: 'true', order: 'clickcount', reverse: 'true' });
        if (r.country !== 'GLOBAL') params.set('countrycode', r.country);
        if (r.searchQuery.trim()) params.set('name', r.searchQuery.trim());
        const gMeta = RADIO_GENRES.find(g => g.id === r.genre);
        if (gMeta && gMeta.tag) params.set('tag', gMeta.tag);
        if (r.genre === 'hifi') params.set('bitrateMin', '192');

        const rawList = await searchRadioBrowser(params.toString());

        if (reqId !== fetchSeqId) return;

        if (Array.isArray(rawList)) {
          const cleaned = rawList
            .filter(st => /^https?:\/\//i.test((st.url_resolved || st.url || '').trim()))
            .map(st => ({
              stationuuid: st.stationuuid,
              name: (st.name || 'Unknown Station').trim(),
              url: (st.url_resolved || st.url).trim(),
              favicon: (st.favicon || '').trim(),
              countrycode: (st.countrycode || r.country || 'GL').toUpperCase(),
              state: [st.state, st.tags ? st.tags.split(',').slice(0, 2).join(' • ') : ''].filter(Boolean).join(' • ') || 'Live Online Radio',
              tags: st.tags || '',
              codec: (st.codec || 'MP3').toUpperCase(),
              bitrate: parseInt(st.bitrate, 10) || 128
            }));
          r.stations = cleaned.length > 0 ? cleaned : CURATED_FALLBACK_STATIONS.filter(s => (r.country === 'GLOBAL' || s.countrycode === r.country || s.countrycode === 'GLOBAL') && (!gMeta?.tag || String(s.tags || '').toLowerCase().includes(gMeta.tag)));
        } else {
          r.error = 'ไม่สามารถเชื่อมต่อฐานข้อมูลวิทยุออนไลน์ได้ชั่วคราว — แสดงคลื่นแนะนำสำรอง';
          r.stations = CURATED_FALLBACK_STATIONS.filter(s => (r.country === 'GLOBAL' || s.countrycode === r.country || s.countrycode === 'GLOBAL') && (!gMeta?.tag || String(s.tags || '').toLowerCase().includes(gMeta.tag)));
        }

        r.loading = false;
        if (state.currentTab === 'radio') refreshRadioStationsPanel();
      };

      function syncRadioFilterButtons() {
        document.querySelectorAll('[data-radio-country]').forEach(button => {
          const active = button.dataset.radioCountry === state.radio.country;
          button.classList.toggle('aura-accent-pill', active);
          button.classList.toggle('shadow-sm', active);
          button.classList.toggle('opacity-75', !active);
          button.setAttribute('aria-pressed', String(active));
        });
        document.querySelectorAll('[data-radio-genre]').forEach(button => {
          const active = button.dataset.radioGenre === state.radio.genre;
          button.classList.toggle('aura-accent-soft', active);
          button.classList.toggle('aura-subsurface', !active);
          button.classList.toggle('opacity-75', !active);
          button.setAttribute('aria-pressed', String(active));
        });
      }
      window.selectRadioCountry = (code) => {
        if (state.radio.country === code) return;
        state.radio.country = code;
        state.radio.loading = code !== 'FAV';
        state.radio.error = null;
        renderApp(); // filter structure changes (FAV hides genres); search typing never calls this.
        fetchGlobalRadioStations();
      };
      window.selectRadioGenre = (gid) => {
        if (state.radio.genre === gid) return;
        state.radio.genre = gid;
        state.radio.loading = true;
        state.radio.error = null;
        renderApp(); // update selected chip while a deliberate filter change is applied.
        fetchGlobalRadioStations();
      };
      window.onRadioSearchInput = (val) => {
        state.radio.searchQuery = val;
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
          if (state.radio.country === 'FAV') refreshRadioStationsPanel();
          else fetchGlobalRadioStations();
        }, 320);
      };

      window.toggleFavoriteStation = (st) => {
        if (!st) return;
        const idx = state.radio.favorites.findIndex(f => f.url === st.url);
        if (idx >= 0) {
          state.radio.favorites.splice(idx, 1);
          showToast(`นำ "${st.name}" ออกจากรายการโปรดแล้ว`);
        } else {
          state.radio.favorites.unshift({ ...st });
          showToast(`บันทึก "${st.name}" ลงรายการโปรดแล้ว`);
        }
        persistRadioStorage();
        renderApp();
      };

      window.toggleFavoriteByIndex = (idx) => {
        const list = getVisibleRadioStations();
        if (list[idx]) toggleFavoriteStation(list[idx]);
      };

      async function resolvePlaylistStreamUrl(rawUrl) {
        const lower = rawUrl.toLowerCase();
        if (!lower.endsWith('.m3u') && !lower.endsWith('.pls')) return rawUrl;
        try {
          const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 5000);
          let res; try { res = await fetch(rawUrl, { signal: ctl.signal }); } finally { clearTimeout(tm); }
          if (!res.ok) return rawUrl;
          const lines = (await res.text()).split(/\r?\n/).map(l => l.trim());
          for (const line of lines) {
            if (/^https?:\/\//i.test(line)) return line;
            const m = /^File\d+=(https?:\/\/.+)$/i.exec(line);
            if (m) return m[1];
          }
        } catch (_) {}
        return rawUrl;
      }

      // Every selection owns a generation. A slow M3U/PLS resolver must never replace
      // a newer station or a local track selected while the resolver was still running.
      let radioPlayRequestId = 0;
      window.cancelPendingRadioPlayback = function () { radioPlayRequestId += 1; };

      window.playRadioStation = async (station) => {
        if (!station || !station.url) return;
        const requestId = ++radioPlayRequestId;
        if (state.sourceType === 'stream' && state.radio.activeStation?.url === station.url) {
          togglePlayPause();
          return;
        }

        stopBrowserCapture(true);
        hxAudio.init();
        try {
          if (hxAudio.ctx.state === 'suspended') {
            await hxAudio.ctx.resume();
            if (requestId !== radioPlayRequestId) return;
          }

          const resolvedUrl = await resolvePlaylistStreamUrl(station.url);
          if (requestId !== radioPlayRequestId) return;

          // Pause the old source only after this request is still current.
          hxAudio.beginSourceSwitch();
          hxAudio.audioEl.__hxSeekResumeWanted = false;
          hxAudio.stopGenerators();
          state.radio.activeStation = { ...station, url: resolvedUrl };
          state.streamUrl = resolvedUrl;
          state.sourceType = 'stream';
          state.isPlaying = true;
          state.system.audioDisconnected = false;

          const specText = `${station.codec || 'STREAM'} ${station.bitrate || 128}kbps`;
          showMiniPlayer(station.name, `LIVE RADIO (${specText}) ➔ HANAC-X Float32 PEQ`);
          updateHeaderVisualIndicators();
          if (typeof updateNowPlayingPathBadge === 'function') updateNowPlayingPathBadge();
          renderApp();

          hxAudio.audioEl.src = resolvedUrl;
          const playRequest = hxAudio.audioEl.play();
          Promise.resolve(playRequest).then(() => {
            if (requestId !== radioPlayRequestId || state.sourceType !== 'stream' ||
                state.radio.activeStation?.url !== resolvedUrl) return;
            const badge = document.getElementById('radio-status-badge');
            const nodeIn = document.getElementById('radio-node-in');
            if (badge) badge.textContent = 'LIVE STREAMING TO DSP';
            if (nodeIn) nodeIn.textContent = 'Live PCM';
            showToast(`กำลังออกอากาศ: ${station.name} (${specText})`);
          }).catch(() => {
            if (requestId !== radioPlayRequestId || state.sourceType !== 'stream' ||
                state.radio.activeStation?.url !== resolvedUrl) return;
            hxAudio.clearSourceSwitch();
            state.isPlaying = false;
            updateHeaderVisualIndicators();
            renderApp();
            showToast('สถานีนี้ติดข้อจำกัด CORS หรือออฟไลน์ — ลองเลือกคลื่นอื่นในรายการ');
          });
        } catch (error) {
          if (requestId !== radioPlayRequestId) return;
          hxAudio.clearSourceSwitch();
          state.isPlaying = false;
          updateHeaderVisualIndicators();
          renderApp();
          showToast('เริ่มเล่นคลื่นไม่สำเร็จ — ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง');
        }
      };

      window.playRadioStationByIndex = (idx) => {
        const list = getVisibleRadioStations();
        if (list[idx]) playRadioStation(list[idx]);
      };

      window.submitCustomRadioForm = (saveToFav = true) => {
        const urlInp = document.getElementById('radio-page-custom-url');
        const nameInp = document.getElementById('radio-page-custom-name');
        const rawUrl = (urlInp ? urlInp.value : state.radio.customUrlInput || '').trim();
        if (!rawUrl) return showToast('กรุณาวางลิงก์สตรีมวิทยุ (.mp3 / .aac / .m3u / .pls)');
        const cleanUrl = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`;
        const customName = (nameInp ? nameInp.value : state.radio.customNameInput || '').trim() || cleanUrl.replace(/^https?:\/\//, '').split('/')[0];

        const stationObj = {
          stationuuid: 'custom-' + Date.now(),
          name: customName,
          url: cleanUrl,
          favicon: '',
          countrycode: 'CUSTOM',
          state: 'Custom Direct Stream URL',
          tags: 'custom, stream',
          codec: cleanUrl.toLowerCase().includes('aac') ? 'AAC' : 'STREAM',
          bitrate: 256
        };

        if (saveToFav && !state.radio.favorites.some(f => f.url === cleanUrl)) {
          state.radio.favorites.unshift(stationObj);
          persistRadioStorage();
        }
        state.radio.customUrlInput = '';
        state.radio.customNameInput = '';
        state.radio.showCustomUrlBox = false;
        playRadioStation(stationObj);
      };

      const origNextTrack = nextTrack;
      nextTrack = () => {
        if (state.sourceType === 'stream') {
          const list = getVisibleRadioStations();
          if (!list.length) return;
          const curIdx = list.findIndex(s => s.url === state.radio.activeStation?.url);
          playRadioStation(list[(curIdx + 1) % list.length]);
          return;
        }
        origNextTrack();
      };

      const origPrevTrack = prevTrack;
      prevTrack = () => {
        if (state.sourceType === 'stream') {
          const list = getVisibleRadioStations();
          if (!list.length) return;
          const curIdx = list.findIndex(s => s.url === state.radio.activeStation?.url);
          playRadioStation(list[(curIdx - 1 + list.length) % list.length]);
          return;
        }
        origPrevTrack();
      };

      function getVisibleRadioStations() {
        const r = state.radio;
        if (r.country === 'FAV') {
          const q = r.searchQuery.trim().toLowerCase();
          return q ? r.favorites.filter(s => s.name.toLowerCase().includes(q) || (s.state || '').toLowerCase().includes(q)) : r.favorites;
        }
        return r.stations;
      }

      function escapeHtml(str) {
        return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      }

      function renderRadioStationsPanel() {
        const r = state.radio;
        const active = r.activeStation;
        const visibleStations = getVisibleRadioStations();
        const activeCountryMeta = RADIO_COUNTRIES.find(c => c.id === r.country) || RADIO_COUNTRIES[1];
        if (r.error) {
          return `
            <div class="p-3 aura-subsurface border border-amber-500/40 tnum micro-label text-amber-300 flex items-center justify-between gap-2 mb-2" role="status">
              <span>${escapeHtml(r.error)}</span>
            </div>` + renderRadioStationsContent(r, active, visibleStations, activeCountryMeta);
        }
        return renderRadioStationsContent(r, active, visibleStations, activeCountryMeta);
      }

      function renderRadioStationsContent(r, active, visibleStations, activeCountryMeta) {
        if (r.loading) {
          return `
            <div class="aura-card p-10 flex flex-col items-center justify-center text-center gap-2.5" role="status" aria-live="polite">
              <svg viewBox="0 0 24 24" class="w-6 h-6 animate-spin" fill="none" stroke="var(--accent)" stroke-width="2" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9"></path></svg>
              <p class="text-xs font-semibold">กำลังค้นหาคลื่นวิทยุ (${activeCountryMeta.flag} ${activeCountryMeta.label})...</p>
              <p class="tnum micro-label" style="color: var(--text-secondary);">กำลังโหลดรายชื่อสถานี</p>
            </div>`;
        }
        if (!visibleStations.length) {
          return `
            <div class="aura-card p-8 flex flex-col items-center justify-center text-center gap-2">
              <svg viewBox="0 0 24 24" class="w-7 h-7 opacity-60" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="8"></circle><path d="M4 12h16M12 4a12 12 0 0 1 0 16M12 4a12 12 0 0 0 0 16"></path></svg>
              <h4 class="text-xs font-semibold">${r.country === 'FAV' ? 'ยังไม่มีสถานีวิทยุในรายการโปรด' : 'ไม่พบคลื่นวิทยุที่ตรงกับคำค้นหา'}</h4>
              <p class="micro-label max-w-xs" style="color: var(--text-secondary);">${r.country === 'FAV'
                ? 'กดไอคอนรูปดาวด้านขวาของสถานีที่ชอบเพื่อบันทึกไว้ฟังทันที'
                : 'ลองเปลี่ยนหมวดหมู่แนวเพลง หรือใส่ Direct Stream URL'}</p>
            </div>`;
        }
        return `
          <div class="flex flex-col gap-2 hx-list-grid" style="--hx-min:22rem">
            ${visibleStations.map((st, idx) => {
              const isCurrent = state.sourceType === 'stream' && active?.url === st.url;
              const isPlayingThis = isCurrent && state.isPlaying;
              const isFav = r.favorites.some(f => f.url === st.url);
              const isHiFi = (st.bitrate || 0) >= 192;
              return `
                <div class="${isCurrent ? 'aura-card-active' : 'aura-card'} p-3 flex items-center justify-between gap-3 hx-radio-station-card">
                  <div class="flex items-center gap-3 min-w-0 flex-1 cursor-pointer" onclick="playRadioStationByIndex(${idx})">
                    <div class="w-11 h-11 aura-subsurface aura-ctrl flex items-center justify-center overflow-hidden shrink-0 relative hx-radio-station-logo">
                      ${st.favicon
                        ? `<img src="${escapeHtml(st.favicon)}" alt="" loading="lazy" decoding="async" width="44" height="44" class="w-full h-full object-cover" onerror="this.classList.add('hidden')">`
                        : `<span class="text-base">${getFlagEmoji(st.countrycode)}</span>`}
                    </div>
                    <div class="min-w-0 flex-1">
                      <div class="flex items-center gap-1.5">
                        <h4 class="text-xs font-semibold truncate">${escapeHtml(st.name)}</h4>
                        ${isHiFi ? `<span class="tnum text-[10px] px-1.5 py-0.2 aura-ctrl aura-accent-soft font-bold shrink-0">HI-FI</span>` : ''}
                      </div>
                      <p class="tnum micro-label truncate mt-0.5" style="color: var(--text-secondary);">
                        ${getFlagEmoji(st.countrycode)} ${escapeHtml(st.codec || 'MP3')} ${st.bitrate || 128}k${/^http:\/\//i.test(st.url || '') ? ' • HTTP' : ''} • ${escapeHtml(st.state || 'Online Radio')}
                      </p>
                    </div>
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <button type="button" onclick="toggleFavoriteByIndex(${idx})" aria-label="${isFav ? 'นำออกจากรายการโปรด' : 'เพิ่มในรายการโปรด'}" aria-pressed="${isFav}" class="w-9 h-9 aura-ctrl aura-subsurface flex items-center justify-center" title="รายการโปรด">
                      <svg viewBox="0 0 24 24" class="w-4 h-4" fill="${isFav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" style="${isFav ? 'color:var(--accent)' : ''}" aria-hidden="true"><path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z"></path></svg>
                    </button>
                    <button type="button" onclick="playRadioStationByIndex(${idx})" aria-label="${isPlayingThis ? 'หยุดชั่วคราว' : 'เล่นสถานี'}" class="w-9 h-9 aura-ctrl ${isPlayingThis ? 'aura-accent-pill' : 'aura-subsurface'} flex items-center justify-center">
                      ${isPlayingThis
                        ? '<svg viewBox="0 0 24 24" class="w-4 h-4" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>'
                        : '<svg viewBox="0 0 24 24" class="w-4 h-4 ml-0.5" fill="currentColor" aria-hidden="true"><path d="M7 4.8c0-.8.9-1.3 1.6-.9l11 7.1a1.2 1.2 0 0 1 0 2L8.6 20c-.7.4-1.6-.1-1.6-.9V4.8Z"></path></svg>'}
                    </button>
                  </div>
                </div>`;
            }).join('')}
          </div>`;
      }

      function refreshRadioStationsPanel() {
        const host = document.getElementById('radio-stations-list');
        if (!host || state.currentTab !== 'radio') return false;
        host.innerHTML = renderRadioStationsPanel();
        return true;
      }

      window.renderRadioTab = () => {
        const r = state.radio;
        const active = r.activeStation;
        const isLivePlaying = state.isPlaying && state.sourceType === 'stream' && active;
        const visibleStations = getVisibleRadioStations();
        const activeCountryMeta = RADIO_COUNTRIES.find(c => c.id === r.country) || RADIO_COUNTRIES[1];

        if (!r.loading && r.stations.length === 0 && r.country !== 'FAV' && !r.error) {
          setTimeout(() => fetchGlobalRadioStations(), 10);
        }

        const isActiveFav = active && r.favorites.some(f => f.url === active.url);

        return `
          <div class="flex flex-col gap-4">
            <!-- Top Tuner Header -->
            <div class="aura-card p-4 flex flex-wrap items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <span class="w-2 h-2 rounded-full ${isLivePlaying ? 'animate-ping' : ''}" style="background-color: var(--accent);"></span>
                  <span class="tnum micro-label font-bold tracking-wider uppercase">GLOBAL RADIO // HANAC-X TUNER</span>
                </div>
                <h2 class="text-sm font-semibold mt-0.5 truncate">วิทยุออนไลน์ทั่วโลก (ไทย • สหรัฐฯ • ญี่ปุ่น • เกาหลี)</h2>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button onclick="state.radio.showCustomUrlBox = !state.radio.showCustomUrlBox; renderApp();"
                  class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold flex items-center gap-1.5 ${r.showCustomUrlBox ? 'aura-accent-pill' : 'aura-subsurface'}">
                  <i data-lucide="link" class="w-3.5 h-3.5"></i>
                  <span>+ วางลิงก์ URL</span>
                </button>
                <button onclick="openRadioWindow()" class="px-2.5 py-1.5 aura-ctrl aura-subsurface tnum micro-label font-semibold flex items-center gap-1" title="เปิดหน้าต่างลอย (PiP)">
                  <i data-lucide="picture-in-picture-2" class="w-3.5 h-3.5"></i>
                  <span class="hidden sm:inline">PiP ลอยจอ</span>
                </button>
              </div>
            </div>

            <!-- Collapsible Custom Stream URL Box -->
            ${r.showCustomUrlBox ? `
              <div class="aura-card-active p-4 flex flex-col gap-3">
                <div class="flex items-center justify-between">
                  <span class="tnum micro-label font-bold uppercase tracking-wider">CUSTOM DIRECT STREAM / PLAYLIST URL</span>
                  <button onclick="state.radio.showCustomUrlBox = false; renderApp();" class="opacity-70 hover:opacity-100"><i data-lucide="x" class="w-4 h-4"></i></button>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input type="text" id="radio-page-custom-name" value="${escapeHtml(r.customNameInput)}" oninput="state.radio.customNameInput = this.value" placeholder="ชื่อสถานี (เช่น J-Wave 81.3)" class="px-3 py-2 aura-subsurface tnum text-xs outline-none">
                  <input type="url" id="radio-page-custom-url" value="${escapeHtml(r.customUrlInput)}" oninput="state.radio.customUrlInput = this.value" placeholder="https://stream.example.com/live.mp3" class="sm:col-span-2 px-3 py-2 aura-subsurface tnum text-xs outline-none">
                </div>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="tnum micro-label" style="color: var(--text-muted);">รองรับ .mp3, .aac, .ogg, .m3u และ .pls เข้าท่อ Float32 PEQ</span>
                  <div class="flex items-center gap-2">
                    <button onclick="submitCustomRadioForm(false)" class="px-3 py-1.5 aura-ctrl aura-subsurface tnum micro-label font-semibold">เล่นทันที</button>
                    <button onclick="submitCustomRadioForm(true)" class="px-3.5 py-1.5 aura-ctrl aura-accent-pill tnum micro-label font-semibold">เล่น &amp; บันทึกรายการโปรด</button>
                  </div>
                </div>
              </div>
            ` : ''}

            <!-- Active station status is shown in the shared docked mini-player only. -->
            <!-- Country / Favorites Selector Pills -->
            <div class="aura-card p-1.5 grid grid-cols-2 min-[420px]:grid-cols-3 sm:grid-cols-6 gap-1.5 hx-radio-country-grid">
              ${RADIO_COUNTRIES.map(c => `
                <button type="button" onclick="selectRadioCountry('${c.id}')" data-radio-country="${c.id}" aria-pressed="${r.country === c.id}" class="py-2 px-2 aura-ctrl tnum micro-label font-semibold flex items-center justify-center gap-1.5 transition-all hx-radio-country-btn ${r.country === c.id ? 'aura-accent-pill shadow-sm' : 'opacity-75 hover:opacity-100'}">
                  <span>${c.flag}</span>
                  <span>${c.label}${c.id === 'FAV' ? ` (${r.favorites.length})` : ''}</span>
                </button>
              `).join('')}
            </div>

            <!-- Search & Genre Filter Bar -->
            <div class="flex flex-col gap-2">
              <div class="flex items-center gap-2">
                <div class="relative flex-1">
                  <i data-lucide="search" class="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4" style="color: var(--text-muted);"></i>
                  <input id="radio-search-input" type="search" value="${escapeHtml(r.searchQuery)}" oninput="onRadioSearchInput(this.value)" aria-label="ค้นหาสถานีวิทยุหรือแนวเพลง" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="ค้นหาชื่อคลื่นวิทยุ หรือแนวเพลง..." class="w-full aura-subsurface pl-10 pr-4 py-2.5 text-xs outline-none">
                </div>
                <button onclick="fetchGlobalRadioStations()" class="px-3.5 py-2.5 aura-ctrl aura-card tnum micro-label font-semibold flex items-center gap-1.5 shrink-0" title="รีเฟรชรายการคลื่น">
                  <i data-lucide="refresh-cw" class="w-3.5 h-3.5 ${r.loading ? 'animate-spin' : ''}"></i>
                  <span class="hidden sm:inline">รีเฟรช</span>
                </button>
              </div>

              ${r.country !== 'FAV' ? `
                <div class="flex items-center gap-1.5 overflow-x-auto custom-scrollbar pb-1 hx-radio-genre-row">
                  ${RADIO_GENRES.map(g => `
                    <button type="button" onclick="selectRadioGenre('${g.id}')" data-radio-genre="${g.id}" aria-pressed="${r.genre === g.id}" class="px-3 py-2 aura-ctrl tnum micro-label font-semibold whitespace-nowrap transition-all hx-radio-genre-btn ${r.genre === g.id ? 'aura-accent-soft' : 'aura-subsurface opacity-75 hover:opacity-100'}">
                      ${g.label}
                    </button>
                  `).join('')}
                </div>
              ` : ''}
            </div>

            <div id="radio-stations-list">${renderRadioStationsPanel()}</div>
          </div>
        `;
      };
    })();
