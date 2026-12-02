/* ===== AURA OS — PLAYER PACK A (additive; no existing signatures changed) =====
 1. ReplayGain : reads REPLAYGAIN_* from ID3v2.3/2.4 (TXXX) and FLAC Vorbis comments, applies the gain
 on a GainNode inserted between the media element and sourceBus (before the DSP chain).
 2. Output device : AudioContext.setSinkId (feature-detected).
 3. Wake Lock : optional, only while playing.
 4. Folder memory : remembers folders chosen with showDirectoryPicker (IndexedDB 'hx.lib'); one-tap rescan.
 Limits: ReplayGain tags in M4A / Ogg / Opus / WAV / ID3v2.2 are not read (those files play unchanged). */
(() => {
  'use strict';
  const LS = 'hx.playerA.v1';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const cfg = { rg: 'off', pre: 0, clip: true, wake: false, sink: '', bgpause: false, gap: 'off', xf: 4 };
  try {
    const o = JSON.parse(localStorage.getItem(LS) || '{}');
    if (['off', 'track', 'album'].includes(o.rg)) cfg.rg = o.rg;
    if (Number.isFinite(o.pre)) cfg.pre = clamp(Math.round(o.pre), -12, 6);
    if (typeof o.clip === 'boolean') cfg.clip = o.clip;
    if (typeof o.wake === 'boolean') cfg.wake = o.wake;
    if (typeof o.bgpause === 'boolean') cfg.bgpause = o.bgpause;
    if (['off', 'gapless', 'xfade'].includes(o.gap)) cfg.gap = o.gap;
    if (Number.isFinite(o.xf)) cfg.xf = clamp(Math.round(o.xf), 1, 12);
    if (typeof o.sink === 'string') cfg.sink = o.sink;
  } catch (_) {}
  const save = () => { try { localStorage.setItem(LS, JSON.stringify(cfg)); } catch (_) {} };

  /* ---------- text (th / en / ja) — rendered from window.__LANG at draw time ---------- */
  const IDX = { th: 0, en: 1, ja: 2 };
  const T = {
    head:   ['เครื่องเล่น · ระดับเสียงและเอาต์พุต', 'Player · loudness & output', 'プレーヤー・音量と出力'],
    rgTitle:['ReplayGain (ปรับระดับเสียงต่อเพลง)', 'ReplayGain (per-track loudness)', 'ReplayGain（曲ごとの音量調整）'],
    rgDesc: ['อ่านแท็ก REPLAYGAIN จาก MP3 (ID3v2.3/2.4) และ FLAC แล้วปรับเกนก่อนเข้า DSP — ไฟล์ที่ไม่มีแท็กจะไม่ถูกปรับ',
             'Reads REPLAYGAIN tags from MP3 (ID3v2.3/2.4) and FLAC and applies the gain before the DSP chain — files without tags are left unchanged.',
             'MP3（ID3v2.3/2.4）と FLAC の REPLAYGAIN タグを読み取り、DSP の前でゲインを適用します。タグのないファイルは変更されません。'],
    off:    ['ปิด', 'Off', 'オフ'],
    track:  ['ต่อเพลง', 'Track', 'トラック'],
    album:  ['ต่ออัลบั้ม', 'Album', 'アルバム'],
    pre:    ['Pre-amp', 'Pre-amp', 'プリアンプ'],
    clip:   ['กันคลิปด้วยค่า Peak', 'Peak clip protection', 'ピーククリップ保護'],
    clipNote:['ถ้าแท็กไม่มีค่า Peak จะไม่เพิ่มเกินกว่า 0 dB', 'Without a peak tag the gain is never raised above 0 dB', 'ピーク情報がない場合は 0 dB を超えて上げません'],
    rgNow:  ['แทร็กปัจจุบัน', 'Current track', '現在のトラック'],
    rgNone: ['ไม่พบแท็ก ReplayGain (ไม่ปรับ)', 'No ReplayGain tag found (unchanged)', 'ReplayGain タグなし（変更なし）'],
    rgStream:['ไม่ใช้กับสตรีม/ซินธ์/ไฟล์ที่ยังไม่เล่น', 'Not applied to streams, synth or when nothing is playing', 'ストリーム／シンセ／未再生には適用されません'],
    rgRead: ['กำลังอ่านแท็ก…', 'Reading tags…', 'タグを読み取り中…'],
    on:     ['เปิด', 'ON', 'オン'],
    offU:   ['ปิด', 'OFF', 'オフ'],
    outTitle:['อุปกรณ์เอาต์พุต', 'Output device', '出力デバイス'],
    outDesc:['เลือกลำโพง / DAC / บลูทูธที่ใช้ส่งเสียงจากแอปนี้', 'Choose the speaker / DAC / Bluetooth device this app plays to', 'このアプリの再生先（スピーカー／DAC／Bluetooth）を選択します'],
    sysDef: ['ค่าเริ่มต้นของระบบ', 'System default', 'システム既定'],
    outNo:  ['เบราว์เซอร์นี้เลือกอุปกรณ์เอาต์พุตไม่ได้ (ใช้ค่าของระบบ)', 'This browser cannot choose an output device (system default is used)', 'このブラウザでは出力デバイスを選べません（システム既定を使用）'],
    names:  ['แสดงชื่ออุปกรณ์', 'Show device names', 'デバイス名を表示'],
    namesNote:['เบราว์เซอร์จะขออนุญาตไมโครโฟนเพียงเพื่ออ่านชื่ออุปกรณ์ ไม่มีการบันทึกเสียง', 'The browser asks for microphone permission only to reveal device names; nothing is recorded', 'デバイス名を表示するためだけにマイク許可を求めます。録音はしません'],
    outFail:['สลับอุปกรณ์ไม่สำเร็จ — กลับไปใช้ค่าของระบบ', 'Could not switch device — back to system default', 'デバイスを切り替えられませんでした — 既定に戻します'],
    devN:   ['อุปกรณ์', 'Device', 'デバイス'],
    wakeT:  ['คงหน้าจอไว้ระหว่างเล่น', 'Keep screen on while playing', '再生中は画面を点灯したままにする'],
    wakeD:  ['ใช้ Screen Wake Lock กันจอดับตอนเล่นเพลง (กินแบตมากขึ้น)', 'Uses the Screen Wake Lock so the display does not sleep during playback (uses more battery)', 'Screen Wake Lock で再生中の画面消灯を防ぎます（電池消費が増えます）'],
    wakeNo: ['เบราว์เซอร์นี้ไม่รองรับ Wake Lock', 'This browser does not support Wake Lock', 'このブラウザは Wake Lock に対応していません'],
    gapT:   ['เล่นเพลงต่อเนื่อง (Gapless / Crossfade)', 'Gapless / Crossfade', 'ギャップレス／クロスフェード'],
    gapD:   ['ใช้เครื่องเล่นตัวที่ 2 โหลดเพลงถัดไปล่วงหน้าแล้วสลับเข้า DSP เดียวกัน ผ่าน audio element จึงเป็นแบบ "เกือบ gapless" (คลาดเคลื่อนระดับสิบ ms) ไม่ใช่ระดับ sample และไฟล์ที่มีช่วงเงียบท้ายไฟล์อาจยังได้ยินช่องว่าง · ใช้กับเพลงในเครื่องเท่านั้น (ไม่รวมวิทยุ) · ค่าเริ่มต้น: ปิด',
             'A second player preloads the next file and is switched into the same DSP chain. Through an audio element this is "near-gapless" (tens of ms of tolerance), not sample-accurate, and files with silence at the end may still gap · local files only (not radio) · default: off',
             '2つ目のプレーヤーが次の曲を先読みし、同じDSPチェーンへ切り替えます。audio要素経由のため「ほぼギャップレス」（数十msの誤差）で、サンプル精度ではありません。末尾に無音があるファイルでは隙間が残ることがあります · 端末内のファイルのみ（ラジオ除く）· 既定：オフ'],
    gapless:['Gapless', 'Gapless', 'ギャップレス'],
    xfade:  ['Crossfade', 'Crossfade', 'クロスフェード'],
    xfT:    ['ความยาว Crossfade', 'Crossfade length', 'クロスフェードの長さ'],
    bgT:    ['หยุดเพลงเมื่อย่อแอป', 'Pause when app goes to background', 'バックグラウンドで一時停止'],
    bgD:    ['เมื่อย่อแอปหรือปิดหน้าจอ เพลงจะหยุดชั่วคราว (ค่าเริ่มต้น: ปิด — เพลงเล่นต่อได้ตามปกติ)', 'Playback pauses when you leave the app or the screen turns off (default: off — music keeps playing)', 'アプリを離れるか画面が消えると一時停止します（既定：オフ＝再生を継続）'],
    libT:   ['โฟลเดอร์เพลงที่จำไว้', 'Remembered music folders', '記憶した音楽フォルダ'],
    libD:   ['จำโฟลเดอร์ที่เลือกด้วยตัวเลือกโฟลเดอร์ เพื่อสแกนซ้ำได้ในแตะเดียว (ต้องกดอนุญาตการเข้าถึงอีกครั้งทุกครั้ง)',
             'Remembers folders picked with the folder picker so you can rescan in one tap (access has to be granted again each time)',
             'フォルダ選択で選んだフォルダを記憶し、ワンタップで再スキャンできます（アクセス許可はその都度必要です）'],
    libEmpty:['ยังไม่มีโฟลเดอร์ที่จำไว้ — สแกนโฟลเดอร์จากหน้าคลังเพลงก่อน', 'No remembered folders yet — scan a folder from the Library first', '記憶したフォルダはまだありません — ライブラリからフォルダをスキャンしてください'],
    libNo:  ['ใช้ได้เฉพาะเบราว์เซอร์ที่มีตัวเลือกโฟลเดอร์ (เช่น Chrome / Edge)', 'Only available in browsers with a folder picker (e.g. Chrome / Edge)', 'フォルダ選択に対応したブラウザ（Chrome／Edge など）でのみ利用できます'],
    rescan: ['สแกนอีกครั้ง', 'Rescan', '再スキャン'],
    forget: ['ลืม', 'Forget', '削除'],
    denied: ['ไม่ได้รับสิทธิ์เข้าถึงโฟลเดอร์', 'Folder access was not granted', 'フォルダへのアクセスが許可されませんでした'],
    gone:   ['เปิดโฟลเดอร์ไม่ได้ (อาจถูกย้ายหรือลบ)', 'Could not open the folder (it may have been moved or deleted)', 'フォルダを開けませんでした（移動または削除された可能性があります）']
  };
  const t = k => { const r = T[k]; return r ? r[IDX[window.__LANG] ?? 0] : k; };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = m => { try { showToast(m); } catch (_) {} };
  const rerender = () => { try { renderApp(); } catch (_) {} };
  const panelOpen = () => { try { return state.currentTab === 'settings' && state.settingsSubPage === 'audio'; } catch (_) { return false; } };
  const rerenderIfOpen = () => { if (panelOpen()) rerender(); };

  /* ===================== 1. REPLAYGAIN ===================== */
  const num = v => { const m = String(v || '').replace(',', '.').match(/-?\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : null; };
  const U32 = (b, p) => (((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0);
  const SS = (b, p) => ((b[p] & 0x7f) << 21) | ((b[p + 1] & 0x7f) << 14) | ((b[p + 2] & 0x7f) << 7) | (b[p + 3] & 0x7f);
  const dec = (bytes, enc) => {
    try {
      const l = enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : enc === 0 ? 'windows-1252' : 'utf-8';
      return new TextDecoder(l).decode(bytes).replace(/\u0000/g, '').trim();
    } catch (_) { return ''; }
  };
  const rd = async (blob, a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
  const putTag = (out, key, val) => {
    const k = String(key).toUpperCase().trim(), n = num(val);
    if (n === null) return;
    if (k === 'REPLAYGAIN_TRACK_GAIN') out.gain = n;
    else if (k === 'REPLAYGAIN_ALBUM_GAIN') out.albumGain = n;
    else if (k === 'REPLAYGAIN_TRACK_PEAK') out.peak = n;
    else if (k === 'REPLAYGAIN_ALBUM_PEAK') out.albumPeak = n;
  };
  const unsync = d => { const o = []; for (let i = 0; i < d.length; i++) { o.push(d[i]); if (d[i] === 0xff && d[i + 1] === 0) i++; } return Uint8Array.from(o); };

  async function readFlac(blob, out) {
    const h = await rd(blob, 0, 4);
    if (h.length < 4 || String.fromCharCode(h[0], h[1], h[2], h[3]) !== 'fLaC') return false;
    let p = 4, last = false, guard = 0;
    while (!last && guard++ < 64) {
      const bh = await rd(blob, p, p + 4);
      if (bh.length < 4) break;
      last = !!(bh[0] & 0x80);
      const type = bh[0] & 0x7f, len = (bh[1] << 16) | (bh[2] << 8) | bh[3];
      if (type === 4 && len > 8 && len < 4 * 1048576) {            // VORBIS_COMMENT
        const b = await rd(blob, p + 4, p + 4 + len);
        const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
        let q = 4 + v.getUint32(0, true);
        if (q + 4 <= b.length) {
          const cnt = v.getUint32(q, true); q += 4;
          for (let n = 0; n < cnt && q + 4 <= b.length; n++) {
            const sz = v.getUint32(q, true); q += 4;
            if (!sz || q + sz > b.length) break;
            const e = dec(b.slice(q, q + sz), 3); q += sz;
            const eq = e.indexOf('=');
            if (eq > 0) putTag(out, e.slice(0, eq), e.slice(eq + 1));
          }
        }
        break;
      }
      p += 4 + len;                                                 // PICTURE etc. are skipped without reading
    }
    return true;
  }

  async function readId3(blob, out) {
    const h = await rd(blob, 0, 10);
    if (h.length < 10 || h[0] !== 0x49 || h[1] !== 0x44 || h[2] !== 0x33) return false;
    const ver = h[3];
    if (ver !== 3 && ver !== 4) return false;                       // ID3v2.2 not supported
    const flags = h[5], end = 10 + SS(h, 6);
    let p = 10;
    if (flags & 0x40) { const e = await rd(blob, p, p + 6); p += ver === 4 ? SS(e, 0) : U32(e, 0) + 4; }
    let guard = 0;
    while (p + 10 <= end && guard++ < 2000) {
      const fh = await rd(blob, p, p + 10);
      if (fh.length < 10 || fh[0] === 0) break;
      const id = String.fromCharCode(fh[0], fh[1], fh[2], fh[3]);
      const size = ver === 4 ? SS(fh, 4) : U32(fh, 4);
      if (!size || p + 10 + size > end) break;
      const f2 = fh[9], unusable = ver === 4 ? (f2 & 0x0c) : (f2 & 0xc0);
      if (id === 'TXXX' && size < 4096 && !unusable) {
        let d = await rd(blob, p + 10, p + 10 + size);
        if (ver === 4 && (f2 & 0x01)) d = d.slice(4);
        if (flags & 0x80) d = unsync(d);
        const enc = d[0];
        let q = 1, dl;
        if (enc === 1 || enc === 2) { while (q + 1 < d.length && !(d[q] === 0 && d[q + 1] === 0)) q += 2; dl = q; q += 2; }
        else { while (q < d.length && d[q] !== 0) q++; dl = q; q++; }
        putTag(out, dec(d.slice(1, dl), enc), dec(d.slice(q), enc));
      }
      p += 10 + size;
    }
    return true;
  }

  const rgCache = new Map();                                        // fileUrl -> info
  async function getRG(track) {
    if (rgCache.has(track.fileUrl)) return rgCache.get(track.fileUrl);
    // Android SAF tracks can be parsed by the Rust tag reader on demand, including
    // formats beyond the lightweight browser MP3/FLAC reader.
    try {
      if (track._nativeSaf && typeof window.hxHydrateNativeTrackMetadata === 'function')
        window.hxHydrateNativeTrackMetadata(track);
    } catch (_) {}
    const out = {
      gain: Number.isFinite(track.replayGainTrackDb) ? track.replayGainTrackDb : null,
      albumGain: Number.isFinite(track.replayGainAlbumDb) ? track.replayGainAlbumDb : null,
      peak: Number.isFinite(track.replayGainTrackPeak) ? track.replayGainTrackPeak : null,
      albumPeak: Number.isFinite(track.replayGainAlbumPeak) ? track.replayGainAlbumPeak : null
    };
    if (out.gain === null && out.albumGain === null) {
      try {
        const blob = await (await fetch(track.fileUrl)).blob();
        if (!(await readFlac(blob, out))) await readId3(blob, out);
      } catch (_) {}
    }
    out.found = out.gain !== null || out.albumGain !== null;
    rgCache.set(track.fileUrl, out);
    return out;
  }

  function calcGain(info) {
    const none = { lin: 1, db: 0, src: '' };
    if (cfg.rg === 'off' || !info) return none;
    let g = null, pk = null, src = '';
    if (cfg.rg === 'album' && info.albumGain !== null) { g = info.albumGain; pk = info.albumPeak; src = 'album'; }
    else if (info.gain !== null) { g = info.gain; pk = info.peak; src = 'track'; }
    else if (info.albumGain !== null) { g = info.albumGain; pk = info.albumPeak; src = 'album'; }
    if (g === null) return none;
    let db = g + cfg.pre;
    if (cfg.clip) db = (pk && pk > 0) ? Math.min(db, -20 * Math.log10(pk)) : Math.min(db, 0);
    db = clamp(db, -24, 12);
    return { lin: Math.pow(10, db / 20), db, src };
  }

  const decks = [];            // §6: [0] = original element, [1] = 2nd deck (filled by installDecks)
  let rgNode = null, rgToken = 0, cur = { track: null, info: null, calc: null, st: 'stream' };
  function installRg() {
    const h = hxAudio;
    if (rgNode || decks.length || !h.ctx || !h.mediaSourceNode || !h.sourceBus) return;
    try {
      const n = h.ctx.createGain(); n.gain.value = 1;
      h.mediaSourceNode.disconnect(h.sourceBus);
      h.mediaSourceNode.connect(n); n.connect(h.sourceBus);
      rgNode = n;
    } catch (e) {
      console.warn('ReplayGain node not installed', e);
      try { h.mediaSourceNode.connect(h.sourceBus); } catch (_) {}
      rgNode = null;
    }
  }
  function setRg(lin, fast) {
if (lin > 1e-6 && window.HanacNative && window.HanacNative.setReplayGain) { try { window.HanacNative.setReplayGain(20 * Math.log10(lin)); } catch (_) {} }   // native engine (ignored in bit-perfect); lin 0 = web-only "hold silent until the tag is read"
    if (!rgNode) return;
    const g = rgNode.gain, now = hxAudio.ctx.currentTime;
    try { g.cancelScheduledValues(now); g.setTargetAtTime(lin, now, fast ? 0.005 : 0.02); } catch (_) { g.value = lin; }
  }
  function finish(info) {
    cur.info = info; cur.calc = calcGain(info); cur.st = cur.calc.src ? 'ok' : 'none';
    setRg(cur.calc.lin, false);
    rerenderIfOpen();
  }
  function onLoadStart(ev) {
    const el = hxAudio.audioEl;
    if (!el) return;
    if (ev && ev.target && ev.target !== el) return;               // a deck that is only preloading must not touch the live gain
    const src = el.getAttribute('src') || '';
    const tr = (state.songs || []).find(s => s && s.isFile && s.fileUrl && s.fileUrl === src) || null;
    cur = { track: tr, info: null, calc: null, st: 'stream' };
    const tok = ++rgToken;
    if (!tr) { setRg(1, true); rerenderIfOpen(); return; }
    if (cfg.rg === 'off') { cur.st = 'off'; setRg(1, true); return; }
    const cached = rgCache.get(tr.fileUrl);
    if (cached) { finish(cached); return; }
    cur.st = 'reading';
    if (el.paused || el.currentTime < 0.5) setRg(0, true);          // hold silent until the tag is read (no loud burst)
    const to = setTimeout(() => { if (tok === rgToken && cur.st === 'reading') { cur.st = 'none'; setRg(1, false); } }, 1500);
    getRG(tr).then(info => { clearTimeout(to); if (tok === rgToken) finish(info); });
  }
  const reapply = () => { try { onLoadStart(); } catch (e) { console.warn('reapply', e); } };

  /* ===================== 2. OUTPUT DEVICE ===================== */
  const sinkSupported = () => !!(typeof AudioContext !== 'undefined' && AudioContext.prototype && 'setSinkId' in AudioContext.prototype);
  const dev = { list: [], sig: '', named: false };
  async function refreshDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return false;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const outs = all.filter(d => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
                      .map(d => ({ id: d.deviceId, label: d.label || '' }));
      const sig = JSON.stringify(outs);
      if (sig === dev.sig) return false;
      dev.sig = sig; dev.list = outs; dev.named = outs.some(o => o.label);
      return true;
    } catch (_) { return false; }
  }
  async function applySink(id, keepPref) {
    const c = hxAudio.ctx;
    if (!c || typeof c.setSinkId !== 'function') return false;
    try { await c.setSinkId(id || ''); return true; }
    catch (e) {
      if (!keepPref) { toast(t('outFail')); cfg.sink = ''; save(); rerenderIfOpen(); }
      try { await c.setSinkId(''); } catch (_) {}
      return false;
    }
  }

  /* ===================== 3. WAKE LOCK ===================== */
  let wl = null;
  const wakeSupported = () => !!(navigator.wakeLock && navigator.wakeLock.request);
  async function wlAcquire() {
    if (wl || !wakeSupported() || document.visibilityState !== 'visible') return;
    try { const s = await navigator.wakeLock.request('screen'); wl = s; s.addEventListener('release', () => { if (wl === s) wl = null; }); } catch (_) { wl = null; }
  }
  function wlRelease() { if (wl) { const s = wl; wl = null; try { s.release(); } catch (_) {} } }
  function wlSync() { if (cfg.wake && state.isPlaying) wlAcquire(); else wlRelease(); }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wlSync(); });

  /* ===================== 4. REMEMBERED FOLDERS ===================== */
  const DB = 'hx.lib', ST = 'dirs', LIB_MAX = 12;
  let folders = [];
  const folderApi = () => typeof window.showDirectoryPicker === 'function' && typeof indexedDB !== 'undefined';
  const dbOpen = () => new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(ST)) r.result.createObjectStore(ST, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const dbTx = async (mode, fn) => {
    const db = await dbOpen();
    return new Promise((res, rej) => {
      const tx = db.transaction(ST, mode); let out;
      try { out = fn(tx.objectStore(ST)); } catch (e) { db.close(); return rej(e); }
      tx.oncomplete = () => { db.close(); res(out && 'result' in out ? out.result : out); };
      tx.onerror = tx.onabort = () => { db.close(); rej(tx.error); };
    });
  };
  async function loadFolders() {
    if (!folderApi()) { folders = []; return; }
    try { folders = (await dbTx('readonly', s => s.getAll())).sort((a, b) => b.added - a.added); } catch (_) { folders = []; }
  }
  window.hxLibRemember = async dir => {                              // called by scanMusicFolder after the picker returns
    try {
      await loadFolders();
      for (const f of folders) {
        try { if (await f.handle.isSameEntry(dir)) { f.added = Date.now(); f.name = dir.name; await dbTx('readwrite', s => s.put(f)); await loadFolders(); rerenderIfOpen(); return; } } catch (_) {}
      }
      if (folders.length >= LIB_MAX) { const old = folders[folders.length - 1]; await dbTx('readwrite', s => s.delete(old.id)); }
      await dbTx('readwrite', s => s.put({ id: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: dir.name, handle: dir, added: Date.now() }));
      await loadFolders(); rerenderIfOpen();
    } catch (_) { /* handle could not be stored (e.g. unsupported structured clone) — scanning itself is unaffected */ }
  };

  /* ===================== UI + handlers ===================== */
  window.hxPA = {
    rg(m) { if (!['off', 'track', 'album'].includes(m)) return; cfg.rg = m; save(); reapply(); rerender(); },
    pre(d) { cfg.pre = clamp(cfg.pre + d, -12, 6); save(); if (cfg.rg !== 'off') reapply(); rerender(); },
    clip() { cfg.clip = !cfg.clip; save(); if (cfg.rg !== 'off') reapply(); rerender(); },
    wake() { cfg.wake = !cfg.wake; save(); wlSync(); rerender(); },
    bg() { cfg.bgpause = !cfg.bgpause; save(); rerender(); },
    gapMode() { return cfg.gap; },
    xfSec() { return cfg.xf; },
    async rgDb(track) { try { return cfg.rg === 'off' ? 0 : calcGain(await getRG(track)).db; } catch (_) { return NaN; } },   // dB the page would apply to this track
gap(m) { if (!['off', 'gapless', 'xfade'].includes(m)) return; cfg.gap = m; save(); try { hxAudio.gaplessConfigChanged && hxAudio.gaplessConfigChanged(); } catch (_) {} rerender(); },
    xf(d) { cfg.xf = clamp(cfg.xf + d, 1, 12); save(); rerender(); },
    async sinkAt(n) {
      const id = n < 0 ? '' : (dev.list[n] ? dev.list[n].id : '');
      cfg.sink = id; save();
      if (hxAudio.ctx) await applySink(id, false);
      rerender();
    },
    async reveal() {
      try { const st = await navigator.mediaDevices.getUserMedia({ audio: true }); st.getTracks().forEach(x => x.stop()); } catch (_) {}
      await refreshDevices(); rerender();
    },
    async rescan(id) {
      const f = folders.find(x => x.id === id);
      if (!f) return;
      try {
        let p = await f.handle.queryPermission({ mode: 'read' });
        if (p !== 'granted') p = await f.handle.requestPermission({ mode: 'read' });
        if (p !== 'granted') { toast(t('denied')); return; }
        await f.handle.entries().next();                              // throws if the folder no longer exists
      } catch (_) { toast(t('gone')); return; }
      if (typeof window.scanMusicFolder === 'function') window.scanMusicFolder(f.handle);
    },
    async forget(id) { try { await dbTx('readwrite', s => s.delete(id)); } catch (_) {} await loadFolders(); rerender(); }
  };

  function rgStatus() {
    if (cfg.rg === 'off') return '';
    if (cur.st === 'reading') return t('rgRead');
    if (cur.st === 'ok') {
      const db = cur.calc.db, sign = db > 0 ? '+' : '';
      return `${t('rgNow')}: ${sign}${db.toFixed(1)} dB (${t(cur.calc.src)})`;
    }
    if (cur.st === 'none') return `${t('rgNow')}: ${t('rgNone')}`;
    return t('rgStream');
  }

  function card() {
    const seg = (isOn, fn, label) => `<button onclick="${fn}" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${isOn ? 'aura-accent-pill' : 'aura-subsurface'}">${esc(label)}</button>`;
    const row = 'flex flex-wrap items-center justify-between gap-2 pt-3 border-t';
    const bd = 'style="border-color: var(--border-hairline);"', sub = 'style="color: var(--text-secondary);"';
    const st = rgStatus();
    const preTxt = (cfg.pre > 0 ? '+' : '') + cfg.pre + ' dB';

    let out = '';
    if (!sinkSupported()) {
      out = `<span class="micro-label" ${sub}>${esc(t('outNo'))}</span>`;
    } else {
      const items = [seg(cfg.sink === '', 'hxPA.sinkAt(-1)', t('sysDef'))]
        .concat(dev.list.map((d, i) => seg(cfg.sink === d.id, `hxPA.sinkAt(${i})`, d.label || `${t('devN')} ${i + 1}`)));
      out = `<div class="flex flex-wrap gap-1">${items.join('')}</div>` +
        (dev.list.length && !dev.named ? `<div class="flex flex-col gap-1 w-full mt-1">${seg(false, 'hxPA.reveal()', t('names'))}<span class="micro-label" ${sub}>${esc(t('namesNote'))}</span></div>` : '');
    }

    let lib;
    if (!folderApi()) lib = `<span class="micro-label" ${sub}>${esc(t('libNo'))}</span>`;
    else if (!folders.length) lib = `<span class="micro-label" ${sub}>${esc(t('libEmpty'))}</span>`;
    else lib = `<div class="flex flex-col gap-2 w-full">${folders.map(f => `
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium truncate">${esc(f.name)}</span>
          <span class="flex gap-1 shrink-0">${seg(true, `hxPA.rescan('${f.id}')`, t('rescan'))}${seg(false, `hxPA.forget('${f.id}')`, t('forget'))}</span>
        </div>`).join('')}</div>`;

    return `
      <div class="aura-card p-5 flex flex-col gap-4" id="hx-r46-card">
        <span class="text-xs font-semibold">${esc(t('head'))}</span>

        <div class="${row}" ${bd}>
          <div class="flex-1 min-w-0">
            <span class="text-xs font-semibold block">${esc(t('rgTitle'))}</span>
            <span class="micro-label" ${sub}>${esc(t('rgDesc'))}</span>
          </div>
          <div class="flex gap-1">${seg(cfg.rg === 'off', "hxPA.rg('off')", t('off'))}${seg(cfg.rg === 'track', "hxPA.rg('track')", t('track'))}${seg(cfg.rg === 'album', "hxPA.rg('album')", t('album'))}</div>
          ${st ? `<span class="micro-label tnum w-full" ${sub}>${esc(st)}</span>` : ''}
        </div>

        <div class="${row}" ${bd}>
          <span class="text-xs font-semibold">${esc(t('pre'))}</span>
          <div class="flex items-center gap-1">${seg(false, 'hxPA.pre(-1)', '−')}<span class="tnum micro-label font-semibold px-2">${esc(preTxt)}</span>${seg(false, 'hxPA.pre(1)', '+')}</div>
        </div>

        <div class="${row}" ${bd}>
          <div class="flex-1 min-w-0">
            <span class="text-xs font-semibold block">${esc(t('clip'))}</span>
            <span class="micro-label" ${sub}>${esc(t('clipNote'))}</span>
          </div>
          ${seg(cfg.clip, 'hxPA.clip()', cfg.clip ? t('on') : t('offU'))}
        </div>

        <div class="${row}" ${bd}>
          <div class="w-full">
            <span class="text-xs font-semibold block">${esc(t('outTitle'))}</span>
            <span class="micro-label" ${sub}>${esc(t('outDesc'))}</span>
          </div>
          ${out}
        </div>

        <div class="${row}" ${bd}>
          <div class="flex-1 min-w-0">
            <span class="text-xs font-semibold block">${esc(t('wakeT'))}</span>
            <span class="micro-label" ${sub}>${esc(wakeSupported() ? t('wakeD') : t('wakeNo'))}</span>
          </div>
          ${wakeSupported() ? seg(cfg.wake, 'hxPA.wake()', cfg.wake ? t('on') : t('offU')) : ''}
        </div>

        <div class="${row}" ${bd}>
          <div class="flex-1 min-w-0">
            <span class="text-xs font-semibold block">${esc(t('bgT'))}</span>
            <span class="micro-label" ${sub}>${esc(t('bgD'))}</span>
          </div>
          ${seg(cfg.bgpause, 'hxPA.bg()', cfg.bgpause ? t('on') : t('offU'))}
        </div>

        <div class="${row}" ${bd}>
          <div class="w-full">
            <span class="text-xs font-semibold block">${esc(t('gapT'))}</span>
            <span class="micro-label" ${sub}>${esc(t('gapD'))}</span>
          </div>
          <div class="flex gap-1">${seg(cfg.gap === 'off', "hxPA.gap('off')", t('off'))}${seg(cfg.gap === 'gapless', "hxPA.gap('gapless')", t('gapless'))}${seg(cfg.gap === 'xfade', "hxPA.gap('xfade')", t('xfade'))}</div>
          ${cfg.gap === 'xfade' ? `<div class="flex items-center justify-between w-full">
            <span class="text-xs font-semibold">${esc(t('xfT'))}</span>
            <div class="flex items-center gap-1">${seg(false, 'hxPA.xf(-1)', '−')}<span class="tnum micro-label font-semibold px-2">${cfg.xf} s</span>${seg(false, 'hxPA.xf(1)', '+')}</div>
          </div>` : ''}
        </div>

        <div class="${row}" ${bd}>
          <div class="w-full">
            <span class="text-xs font-semibold block">${esc(t('libT'))}</span>
            <span class="micro-label" ${sub}>${esc(t('libD'))}</span>
          </div>
          ${lib}
        </div>
      </div>`;
  }

  /* ===================== 5. NOTIFICATION SEEK BAR + BACKGROUND PAUSE ===================== */
  const msOK = 'mediaSession' in navigator;
  const curAudio = () => (hxAudio && hxAudio.audioEl) || null;
  const seekable = () => {
    const a = curAudio();
    return !!(a && ['file', 'stream'].includes(state.sourceType) && Number.isFinite(a.duration) && a.duration > 0);
  };
  let lastPos = 0;
  function posUpdate(force) {
    if (!msOK || !navigator.mediaSession.setPositionState) return;
    const now = Date.now();
    if (!force && now - lastPos < 900) return;
    lastPos = now;
    try {
      const a = curAudio();
      if (!seekable()) { navigator.mediaSession.setPositionState(); return; }   // live stream / synth: no seek bar
      const rate = a.playbackRate > 0 ? a.playbackRate : 1;
      navigator.mediaSession.setPositionState({ duration: a.duration, playbackRate: rate, position: clamp(a.currentTime, 0, a.duration) });
    } catch (_) {}
  }
  function seekAbs(sec) {
    const a = curAudio();
    if (!a || !seekable() || !Number.isFinite(sec)) return;
    try { a.currentTime = clamp(sec, 0, a.duration); } catch (_) {}
    posUpdate(true);
  }
  function hookMs(el) {
    const a = el || curAudio();
    if (!a || a.__r46ms) return;
    a.__r46ms = true;
    ['timeupdate'].forEach(ev => a.addEventListener(ev, () => posUpdate(false)));
    ['loadedmetadata', 'durationchange', 'seeked', 'ratechange', 'play', 'pause', 'emptied'].forEach(ev => a.addEventListener(ev, () => posUpdate(true)));
    posUpdate(true);
  }
  if (msOK) {
    const setH = (act, fn) => { try { navigator.mediaSession.setActionHandler(act, d => { try { fn(d || {}); } catch (_) {} }); } catch (_) {} };
    setH('seekto', d => { if (Number.isFinite(d.seekTime)) seekAbs(d.seekTime); });
    setH('seekbackward', d => { const a = curAudio(); if (a) seekAbs(a.currentTime - (d.seekOffset || 10)); });
    setH('seekforward', d => { const a = curAudio(); if (a) seekAbs(a.currentTime + (d.seekOffset || 10)); });
    setH('stop', () => {
      if (state.isPlaying) togglePlayPause();
      const a = curAudio(); if (a && seekable()) { try { a.currentTime = 0; } catch (_) {} }
      posUpdate(true);
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' || !cfg.bgpause) return;
    try { if (state.isPlaying) togglePlayPause(); } catch (_) {}
  });

  /* ===================== 6. GAPLESS / CROSSFADE (two decks, one DSP chain) =====================
 deck 0 = the original hxAudio.audioEl, deck 1 = a second <audio>. Each deck: element -> (ReplayGain) -> fade gain -> sourceBus.
 hxAudio.audioEl always points at the deck that is "live"; the other deck preloads the next local file.
 Hand-over is started by a timer shortly before the end (or by the 'ended' fallback) via the normal nextTrack path,
 and completed inside playTrackByIndex through hxAudio.gaplessTake. Anything that starts other audio goes through
 hxAudio.stopGenerators, which first returns playback to deck 0 (normalize).
 Limits: <audio>-based, so alignment is approximate (tens of ms), not sample-accurate; no decoding to AudioBuffer (no extra RAM);
 files with trailing silence still gap; radio / synth / capture are never handed over. */
  const GAP_PRELOAD_S = 25;
  let lat = 60;                                            // measured start latency of a preloaded element (ms), adapts
  try { const v = parseFloat(localStorage.getItem('hx.gapLat')); if (Number.isFinite(v)) lat = clamp(v, 20, 250); } catch (_) {}
  let active = 0, prep = null, ov = null, armed = null, noTake = false;
  let prepTok = 0, fireTok = 0, fireTimer = 0, ovTimer = 0;

  const deckReady = () => decks.length === 2;
  function setActive(i) { active = i; hxAudio.audioEl = decks[i].el; rgNode = decks[i].rg; }
  function clearDeck(el) { try { el.pause(); } catch (_) {} try { el.removeAttribute('src'); el.load(); } catch (_) {} }
  function setFade(i, v) {
    try { const g = decks[i].fade.gain, n = hxAudio.ctx.currentTime; g.cancelScheduledValues(0); g.setValueAtTime(v, n); } catch (_) {}
  }
  function resetGains() { for (let i = 0; i < decks.length; i++) setFade(i, i === active ? 1 : 0); }
  function clearFire() { fireTok++; if (fireTimer) { clearTimeout(fireTimer); fireTimer = 0; } }

  function installDecks() {
    const h = hxAudio;
    if (decks.length || !h.ctx || !h.audioEl || !h.mediaSourceNode || !h.sourceBus || typeof h.bindMediaEvents !== 'function') return;
    try {
      // build deck 1 first; only then touch deck 0's wiring
      const elB = new Audio(); elB.crossOrigin = 'anonymous'; elB.preload = 'auto';
      const srcB = h.ctx.createMediaElementSource(elB);
      const rgB = h.ctx.createGain(); rgB.gain.value = 1;
      const fadeB = h.ctx.createGain(); fadeB.gain.value = 0;
      const fadeA = h.ctx.createGain(); fadeA.gain.value = 1;
      srcB.connect(rgB); rgB.connect(fadeB); fadeB.connect(h.sourceBus);
      if (rgNode) { rgNode.disconnect(h.sourceBus); rgNode.connect(fadeA); }
      else { h.mediaSourceNode.disconnect(h.sourceBus); h.mediaSourceNode.connect(fadeA); }
      fadeA.connect(h.sourceBus);
      decks.push({ el: h.audioEl, rg: rgNode, fade: fadeA }, { el: elB, rg: rgB, fade: fadeB });
      active = 0;
      h.bindMediaEvents(elB);
      elB.__r46 = true; elB.addEventListener('loadstart', onLoadStart);
      hookMs(elB);
      decks.forEach((d, i) => {
        d.el.addEventListener('error', () => { if (i !== active && prep && !prep.failed) prep.failed = true; });
        d.el.addEventListener('pause', () => { if (ov && i === active && !d.el.ended) endOverlap(true); });   // user paused mid-crossfade: silence both
      });
    } catch (e) { console.warn('2-deck install failed — gapless unavailable', e); }
  }

  /* ----- return to the single-element world (called before any other audio source starts) ----- */
  function normalize() {
    if (!deckReady()) return;
    clearFire();
    if (ov) { const f = ov.from; ov = null; clearTimeout(ovTimer); ovTimer = 0; try { f.el.pause(); } catch (_) {} }
    if (active !== 0) { try { decks[active].el.pause(); } catch (_) {} setActive(0); }
    clearDeck(decks[1].el);
    prep = null; prepTok++;
    resetGains();
  }
  function cancelPrep() { if (!deckReady()) return; prepTok++; prep = null; if (!ov) clearDeck(decks[1 - active].el); }

  function endOverlap(abort) {
    clearTimeout(ovTimer); ovTimer = 0;
    if (!ov) return;
    const { from, to } = ov; ov = null;
    try { from.el.pause(); } catch (_) {}
    try { const g = from.fade.gain; g.cancelScheduledValues(0); g.setValueAtTime(0, hxAudio.ctx.currentTime); } catch (_) {}
    if (abort) { try { const g = to.fade.gain; g.cancelScheduledValues(0); g.setValueAtTime(1, hxAudio.ctx.currentTime); } catch (_) {} }
    clearDeck(from.el);                                     // release the finished file
  }

  /* ----- preload the next file on the idle deck ----- */
  async function doPrep(idx) {
    const tr = state.songs[idx];
    if (!tr || !tr.isFile || !tr.fileUrl) return;
    const other = decks[1 - active], el = other.el, tok = ++prepTok;
    prep = { idx, url: tr.fileUrl, failed: false, rgReady: false, tok };
    const mine = prep;
    setFade(1 - active, 0);                                 // silent until hand-over
    try { el.preload = 'auto'; el.src = tr.fileUrl; el.load(); } catch (_) { mine.failed = true; return; }
    let lin = 1;
    if (cfg.rg !== 'off') { try { lin = calcGain(await getRG(tr)).lin; } catch (_) {} }
    if (tok !== prepTok) return;
    try { if (other.rg) other.rg.gain.value = lin; } catch (_) {}
    mine.rgReady = true;
  }
  const nextIdx = () => { try { return state.sourceType === 'file' && typeof peekNextIndex === 'function' ? peekNextIndex() : -1; } catch (_) { return -1; } };
  function isReady() {
    if (!prep || prep.failed || !prep.rgReady || !deckReady()) return false;
    const el = decks[1 - active].el;
    return el.readyState >= 3 && el.getAttribute('src') === prep.url;
  }
  const trigSec = d => cfg.gap === 'xfade' ? clamp(cfg.xf, 1, Math.max(1, d / 3)) : lat / 1000;

  function tick() {
    if (!deckReady()) return;
    if (cfg.gap === 'off' || hxAudio.nativeActive) { if (prep) cancelPrep(); return; }   // native playback has no 2nd deck: gapless would cut the track end
    const a = hxAudio.audioEl;
    if (!a || state.sourceType !== 'file') { if (prep) cancelPrep(); return; }
    if (ov || !state.isPlaying || a.paused) return;
    const d = a.duration;
    if (!Number.isFinite(d) || d < 3) return;
    const rate = a.playbackRate > 0 ? a.playbackRate : 1;
    const rem = (d - a.currentTime) / rate;
    if (rem > GAP_PRELOAD_S) return;
    const idx = nextIdx();
    if (idx < 0) { if (prep) cancelPrep(); return; }
    if (!prep || prep.idx !== idx) { doPrep(idx); return; }
    if (!isReady()) return;
    if (rem <= trigSec(d) + 0.6) scheduleFire();
  }

  function scheduleFire() {
    if (fireTimer) return;
    const tok = ++fireTok;
    const step = () => {
      fireTimer = 0;
      if (tok !== fireTok) return;
      const a = hxAudio.audioEl;
      if (!a || !state.isPlaying || a.paused || ov || state.sourceType !== 'file' || !isReady()) return;
      const rate = a.playbackRate > 0 ? a.playbackRate : 1;
      const rem = (a.duration - a.currentTime) / rate, trig = trigSec(a.duration);
      if (rem <= trig) { fire(trig); return; }
      fireTimer = setTimeout(step, clamp((rem - trig) * 1000 - 8, 3, 250));
    };
    step();
  }
  function fire(trig) {
    clearFire();
    armed = { mode: cfg.gap, ov: trig };
    try { nextTrack(); } catch (e) { console.warn('gapless nextTrack', e); }
    armed = null;
  }

  /* ----- hand-over (called from playTrackByIndex) ----- */
  const curve = (n, fn) => { const c = new Float32Array(n); for (let i = 0; i < n; i++) c[i] = fn(i / (n - 1)); return c; };
  const CURVE_IN = curve(128, x => Math.sin(x * Math.PI / 2)), CURVE_OUT = curve(128, x => Math.cos(x * Math.PI / 2));
  hxAudio.gaplessTake = function (idx, track) {
    try {
      if (noTake || hxAudio.nativeActive || cfg.gap === 'off' || !deckReady() || ov) return false;
      if (state.sourceType !== 'file' || !hxAudio.audioEl || !hxAudio.audioEl.src) return false;
      if (!track || !prep || prep.idx !== idx || prep.url !== track.fileUrl || !isReady()) return false;
      const from = decks[active], to = decks[1 - active], ctx = hxAudio.ctx;
      const a = from.el;
      const playing = !a.paused && !a.ended;
      const rem = playing && Number.isFinite(a.duration) ? Math.max(0, a.duration - a.currentTime) : 0;
      const mode = armed ? armed.mode : 'cut';
      const o = armed ? Math.min(armed.ov, rem) : 0;
      const t0 = ctx.currentTime + 0.005;
      const gf = from.fade.gain, gt = to.fade.gain;
      gf.cancelScheduledValues(0); gt.cancelScheduledValues(0);
      gf.setValueAtTime(1, t0); gt.setValueAtTime(0, t0);
      let hold = o;
      if (mode === 'xfade' && o >= 0.25) {
        gf.setValueCurveAtTime(CURVE_OUT, t0, o);           // equal-power
        gt.setValueCurveAtTime(CURVE_IN, t0, o);
      } else if (mode === 'gapless' && playing) {
        gt.setValueAtTime(1, t0);                           // B at full level; A simply runs out its last few ms
        hold = Math.max(o, 0.05);
      } else {
        gt.setValueAtTime(1, t0);                           // hard switch (manual skip / 'ended' fallback)
        if (playing) { gf.linearRampToValueAtTime(0, t0 + 0.015); }
        hold = 0.03;
      }
      const tPlay = performance.now();
      const p = to.el.play();
      setActive(1 - active);                                // commit: everything that reads hxAudio.audioEl now follows the new track
      state.sourceType = 'file';
      ov = { from, to };
      ovTimer = setTimeout(() => endOverlap(false), hold * 1000 + 250);
      prep = null; prepTok++;
      const el = to.el;
      const onPlaying = () => {
        const dt = performance.now() - tPlay;
        if (dt > 5 && dt < 1500) { lat = clamp(lat * 0.6 + dt * 0.4, 20, 250); try { localStorage.setItem('hx.gapLat', String(Math.round(lat))); } catch (_) {} }
      };
      el.addEventListener('playing', onPlaying, { once: true });
      if (p && typeof p.catch === 'function') p.catch(err => {
        if (err && err.name === 'AbortError') return;
        try { el.removeEventListener('playing', onPlaying); } catch (_) {}
        if (hxAudio.audioEl !== el) return;
        endOverlap(true);                                   // incoming deck refused to start: redo this track the ordinary way
        noTake = true;
        try { playTrackByIndex(idx); } finally { noTake = false; }
      });
      try { reapply(); } catch (_) {}                       // ReplayGain status / loudness for the new live deck
      return true;
    } catch (e) {
      console.warn('gaplessTake failed', e);
      try { normalize(); } catch (_) {}
      return false;
    }
  };
  hxAudio.gaplessConfigChanged = function () { clearFire(); if (cfg.gap === 'off') cancelPrep(); };
  window.hxGaplessDebug = () => ({ mode: cfg.gap, active, prep: prep && { idx: prep.idx, failed: prep.failed, ready: isReady() }, overlap: !!ov, latMs: Math.round(lat) });
  setInterval(tick, 250);

  const origStopGen = hxAudio.stopGenerators;
  hxAudio.stopGenerators = function () { try { normalize(); } catch (_) {} return origStopGen.apply(this, arguments); };

  /* ===================== wiring (wrappers only) ===================== */
  const origPanel = renderSettingsAudioPanel;
  renderSettingsAudioPanel = function () {
    const base = origPanel.apply(this, arguments);
    refreshDevices().then(ch => { if (ch) rerenderIfOpen(); });
    return base + card();
  };

  const origSync = syncPlaybackControlState;
  syncPlaybackControlState = function () {
    const r = origSync.apply(this, arguments);
    try { wlSync(); } catch (_) {}
    return r;
  };

  const origInit = hxAudio.init;
  hxAudio.init = function () {
    const r = origInit.apply(this, arguments);
    try {
      if (this.ready) {
        installRg();
        installDecks();
        hookMs(hxAudio.audioEl);
        if (this.audioEl && !this.audioEl.__r46) { this.audioEl.__r46 = true; this.audioEl.addEventListener('loadstart', onLoadStart); }
        if (this.ctx && !this.ctx.__r46Sink) { this.ctx.__r46Sink = true; if (cfg.sink) applySink(cfg.sink, true); }
      }
    } catch (e) { console.warn('afterInit', e); }
    return r;
  };

  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', () => { refreshDevices().then(ch => { if (ch) rerenderIfOpen(); }); });
  }
  loadFolders();
  if (hxAudio.ready) { try { hxAudio.init(); } catch (_) {} }       // already initialised before this block ran
  try { hookMs(); } catch (_) {}
})();
