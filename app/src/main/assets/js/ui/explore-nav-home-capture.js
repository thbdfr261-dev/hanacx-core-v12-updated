(() => {
  'use strict';
  const $id = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
  const toast = m => { try { showToast(m); } catch (_) {} };
  const icons = () => { try { if (window.lucide) lucide.createIcons(); } catch (_) {} };

  /* ============================================================ NAV ============================================================ */
  const EXPLORE = ['library', 'radio', 'capture'];
  const LS_LAST = 'aura.explore.last';
  let lastExplore = lsGet(LS_LAST, 'library'); if (!EXPLORE.includes(lastExplore)) lastExplore = 'library';
  const NAV_ON = 'flex flex-col items-center justify-center py-2 aura-ctrl transition-all aura-accent-pill font-medium micro-label';
  const NAV_OFF = 'flex flex-col items-center justify-center py-2 aura-ctrl transition-all opacity-75 hover:opacity-100 font-medium micro-label';
  function syncNav() {
    const t = state.currentTab, act = t === 'home' ? 'home' : EXPLORE.includes(t) ? 'explore' : t;
    ['home', 'explore', 'dsp', 'settings'].forEach(id => {
      const b = $id('nav-' + id); if (!b) return;
      b.className = id === act ? NAV_ON : NAV_OFF;
      if (id === act) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
  }
  const baseSwitch = switchTab;
  window.switchTab = function (tab) {
    if (EXPLORE.includes(tab)) { lastExplore = tab; lsSet(LS_LAST, tab); }
    baseSwitch(tab); syncNav();
  };
  window.exploreOpen = () => switchTab(lastExplore);

  const baseHdr = updateHeaderVisualIndicators;
  window.updateHeaderVisualIndicators = function () {
    baseHdr.apply(this, arguments);
    const s = $id('header-status-line'); if (!s) return;
    if (state.currentTab === 'home') s.textContent = 'HOME // AURA OS';
    else if (state.currentTab === 'capture') s.textContent = 'CAPTURE // LIVE APP AUDIO' + (state.captureRuntime && state.captureRuntime.active ? ' · LIVE' : '');
  };

  const segHtml = () => `<div id="hx-explore-seg" role="tablist" aria-label="สำรวจ" class="aura-card p-1 grid grid-cols-3 gap-1 mb-3">${
    [['library', 'music', 'คลังเพลง'], ['radio', 'radio', 'วิทยุ'], ['capture', 'headphones', 'จับเสียงแอป']].map(([id, ic, lb]) =>
      `<button role="tab" aria-selected="${state.currentTab === id}" onclick="switchTab('${id}')" class="py-2 aura-ctrl micro-label font-semibold flex items-center justify-center gap-1.5 ${state.currentTab === id ? 'aura-accent-pill' : 'aura-subsurface'}"><i data-lucide="${ic}" class="w-3.5 h-3.5"></i><span>${lb}</span></button>`).join('')}</div>`;

  const baseRender = renderApp;
  window.renderApp = function () {
    const vp = $id('app-viewport'); if (!vp) return;
    const t = state.currentTab;
    if (t === 'home') { vp.innerHTML = homeHtml(); icons(); try { syncPlaybackControlState(); } catch (_) {} }
    else if (t === 'capture') { vp.innerHTML = '<div id="hxc-root" class="flex flex-col gap-3"></div>'; paintCap(); }
    else baseRender();
    if (EXPLORE.includes(t) && !vp.querySelector('#hx-explore-seg')) { vp.insertAdjacentHTML('afterbegin', segHtml()); icons(); }
    syncNav();
  };
  /* ============================================================ HOME ============================================================ */
  const HOME = window.AURA_HOME = {
    games: [],
    register(g) { if (g && g.id && !this.games.some(x => x.id === g.id)) { this.games.push(g); if (state.currentTab === 'home') renderApp(); } },
    open(id) { const g = this.games.find(x => x.id === id); if (g && typeof g.onOpen === 'function') g.onOpen(); }
  };
  function nowInfo() {
    const st = state.radio && state.radio.activeStation, song = state.songs && state.songs[state.activeTrackIndex];
    if (state.sourceType === 'stream' && st) return { kind: 'live', title: st.name, sub: 'วิทยุออนไลน์' };
    if (state.sourceType === 'file' && song) return { kind: 'live', title: song.title || song.name || song.fileName || 'แทร็ก', sub: song.artist || 'คลังเพลง' };
    if (st) return { kind: 'radio', title: st.name, sub: 'สถานีวิทยุล่าสุด' };
    return null;
  }
  window.homeResume = () => {
    const n = nowInfo(); if (!n) return switchTab('library');
    if (n.kind === 'radio') { try { playRadioStation(state.radio.activeStation); } catch (_) {} } else togglePlayPause();
    setTimeout(() => { if (state.currentTab === 'home') renderApp(); }, 250);
  };
  function homeHtml() {
    const n = nowInfo();
    const quick = [['library', 'music', 'คลังเพลง'], ['radio', 'radio', 'วิทยุ'], ['capture', 'headphones', 'จับเสียงแอป'], ['dsp', 'sliders', 'Sound Lab']]
      .map(([id, ic, lb]) => `<button onclick="switchTab('${id}')" class="aura-card p-4 flex flex-col items-start gap-2 text-left"><i data-lucide="${ic}" class="w-5 h-5" style="color: var(--accent);"></i><span class="text-xs font-semibold">${lb}</span></button>`).join('');
    const games = HOME.games.length
      ? `<div class="grid grid-cols-2 gap-3">${HOME.games.map(g => `<button onclick="AURA_HOME.open('${esc(g.id)}')" class="aura-card p-4 flex flex-col items-start gap-2 text-left"><i data-lucide="${esc(g.icon || 'gamepad-2')}" class="w-5 h-5" style="color: var(--accent);"></i><span class="text-xs font-semibold">${esc(g.title || g.id)}</span>${g.subtitle ? `<span class="micro-label" style="color: var(--text-secondary);">${esc(g.subtitle)}</span>` : ''}</button>`).join('')}</div>`
      : `<div class="aura-card p-5 flex items-center gap-3" style="border: 1px dashed var(--border-hairline);"><i data-lucide="gamepad-2" class="w-6 h-6" style="color: var(--text-muted);"></i><div><span class="text-xs font-semibold block">เกม · เร็วๆ นี้</span><span class="micro-label" style="color: var(--text-secondary);">พื้นที่สำรองสำหรับเกมของ AURA OS</span></div></div>`;
    return `<div class="flex flex-col gap-3">
      <div class="px-1"><h2 class="text-base font-semibold">หน้าหลัก</h2><p class="micro-label" style="color: var(--text-secondary);">ศูนย์รวมเพลง วิทยุ จับเสียงแอปอื่น และเกม</p></div>
      <div class="aura-card p-4 flex items-center justify-between gap-3">
        <div class="min-w-0"><span class="micro-label block" style="color: var(--text-secondary);">${n ? (n.kind === 'live' ? 'กำลังเล่น / เล่นต่อ' : 'เล่นต่อจากเดิม') : 'เริ่มต้นใช้งาน'}</span>
          <span class="text-sm font-semibold block truncate">${n ? esc(n.title) : 'ยังไม่ได้เล่นอะไร'}</span>
          <span class="micro-label block truncate" style="color: var(--text-secondary);">${n ? esc(n.sub) : 'เลือกเพลงจากคลัง หรือฟังวิทยุออนไลน์'}</span></div>
        <button onclick="homeResume()" class="px-3.5 py-2 aura-ctrl aura-accent-pill micro-label font-semibold shrink-0">${n ? (state.isPlaying && n.kind === 'live' ? 'หยุดชั่วคราว' : 'เล่น') : 'เปิดคลังเพลง'}</button>
      </div>
      <div class="grid grid-cols-2 gap-3">${quick}</div>
      ${games}
    </div>`;
  }

  /* ============================================================ CAPTURE ============================================================
 จับเสียงแอปอื่นแบบสด -> ส่งเข้า DSP เดิมของ AURA OS (ใช้ startBrowserCapture / stopBrowserCapture / sourceBus เดิม)
 นโยบายความปลอดภัย: ต้องกดยอมรับก่อน · บล็อกแอปการเงิน/รหัสผ่าน/แชต-โทร/ควบคุมเครื่อง/แอปติดตั้งนอกสโตร์ · ไม่รับเสียงทั้งหน้าจอ
 (เว็บไม่สามารถอ่านรายชื่อแอปในเครื่องได้ — รายชื่อจริงมาจาก window.AURA_CAPTURE.listApps ของ APK ถ้ามี) */
  const C = { consent: false, note: '', showBlocked: false, off: {}, key: '', peak: 0, silent: 0, minRed: 0, sig: '', pbuf: null };

  const DENY = [
    { id: 'fin', n: 'ธนาคาร · วอลเล็ต · คริปโต · หุ้น',
      re: /bank|krungthai|krungsri|bualuang|paotang|truemoney|promptpay|payment|paypal|wallet|venmo|cashapp|revolut|binance|bitkub|coinbase|crypto|broker|settrade|securities|ธนาคาร|กระเป๋าเงิน|เป๋าตัง|พร้อมเพย์|(^|[._\s-])(scb|ktb|ttb|gsb|ghb|bbl|uob|kkp|cimb|tisco|kbank|kplus)([._\s-]|$)/i },
    { id: 'auth', n: 'รหัสผ่าน · OTP · ยืนยันตัวตน · ราชการ',
      re: /authenticator|otp|keepass|bitwarden|1password|lastpass|dashlane|password|passkey|thaid|digitalid|\.gov\b|รหัสผ่าน|ยืนยันตัวตน|สรรพากร|ราชการ/i },
    { id: 'comm', n: 'โทรศัพท์ · แชต · ประชุมออนไลน์',
      re: /dialer|incallui|telecom|\.phone\b|messag|\.sms\b|whatsapp|signal|telegram|linecorp|zoom|skype|msteams|webex|โทรศัพท์|ข้อความ/i },
    { id: 'risk', n: 'ควบคุมเครื่องระยะไกล · VPN · แอปเสี่ยง',
      re: /anydesk|teamviewer|rustdesk|remote|vnc|vpn|proxy|antivirus|accessibility|device.?admin|mdm|magisk|\broot\b|crack|hack|spy|stalker|keylog|ควบคุมระยะไกล/i }
  ];
  const ALLOW = [
    ['Spotify', 'com.spotify.music'], ['YouTube Music', 'com.google.android.apps.youtube.music'], ['YouTube', 'com.google.android.youtube'],
    ['Apple Music', 'com.apple.android.music'], ['Amazon Music', 'com.amazon.mp3'], ['Deezer', 'deezer.android.app'],
    ['SoundCloud', 'com.soundcloud.android'], ['TIDAL', 'com.aspiro.tidal'], ['JOOX', 'com.tencent.ibg.joox'],
    ['Brave', 'com.brave.browser'], ['Chrome', 'com.android.chrome'], ['Netflix', 'com.netflix.mediaclient'], ['VLC', 'org.videolan.vlc'], ['Poweramp', 'com.maxmpz.audioplayer']
  ].map(([n, pkg]) => ({ n, pkg, cat: 'audio', side: false, native: false }));
  const OK_CAT = ['audio', 'music', 'video', 'game', 'media', 'podcast'];
  const PINNED = ['com.android.chrome', 'com.brave.browser', 'com.brave.browser_beta', 'com.brave.browser_nightly'];

  function vet(a) {
    if (a.side) return { ok: false, why: 'ติดตั้งนอกสโตร์' };
    const hay = (a.pkg + ' ' + a.n).toLowerCase();
    for (const d of DENY) if (d.re.test(hay)) return { ok: false, why: d.n };
    if (a.native && !OK_CAT.includes(a.cat) && !PINNED.includes(a.pkg)) return { ok: false, why: 'ไม่ใช่แอปเสียง/วิดีโอ' };
    return { ok: true, why: '' };
  }
  function nativeApps() {
    try {
      const A = window.AURA_CAPTURE;
      if (A && typeof A.listApps === 'function') {
        let r = A.listApps(); if (typeof r === 'string') r = JSON.parse(r);
        if (Array.isArray(r)) return r.filter(a => a && a.pkg).map(a => ({ pkg: String(a.pkg), n: String(a.name || a.pkg), cat: String(a.category || '').toLowerCase(), side: a.sideloaded === true, native: true }));
      }
    } catch (_) {}
    return null;
  }
  const getApps = () => { const n = nativeApps(); return (n || ALLOW).map(a => Object.assign({ v: vet(a) }, a)); };
  const isNative = () => !!(window.HanacNative && window.HanacNative.available);

  function policy() {
    const apps = getApps();
    return { v: 1, mode: 'allowlist', blockEntireScreen: true, blockSideloaded: true,
      allow: apps.filter(a => a.v.ok && !C.off[a.pkg]).map(a => a.pkg),
      deny: apps.filter(a => !a.v.ok).map(a => a.pkg),
      denyPatterns: DENY.map(d => ({ id: d.id, re: d.re.source })) };
  }
  /* ส่งนโยบายให้ฝั่ง Android (best effort) — ถ้าไม่มีช่องทางไหนรับ จะไม่เริ่มจับเสียงบน Android */
  function sendPolicy() {
    const p = policy(); let sent = false;
    try {
      if (window.flutter_inappwebview && window.flutter_inappwebview.callHandler) { window.flutter_inappwebview.callHandler('hanacxBridge', { cmd: 'SET_CAPTURE_POLICY', policy: p }); sent = true; }
      else if (window.AndroidHanacxBridge && window.AndroidHanacxBridge.postMessage) { window.AndroidHanacxBridge.postMessage(JSON.stringify({ cmd: 'SET_CAPTURE_POLICY', policy: p })); sent = true; }
      if (window.AURA_CAPTURE && typeof window.AURA_CAPTURE.setPolicy === 'function') { window.AURA_CAPTURE.setPolicy(JSON.stringify(p)); sent = true; }
    } catch (_) {}
    return sent;
  }
  /* เว็บ: ตรวจหลังผู้ใช้เลือกแหล่งแชร์ — ปฏิเสธทั้งหน้าจอ และแท็บ/หน้าต่างที่ชื่อเข้าข่ายการเงิน/ข้อมูลอ่อนไหว */
  function vetWebCapture() {
    const st = hxAudio.captureStream; if (!st) return;
    const v = st.getVideoTracks && st.getVideoTracks()[0]; if (!v) return;
    const label = String(v.label || ''), surf = v.getSettings && v.getSettings().displaySurface; let why = '';
    if (surf === 'monitor') why = 'การแชร์ทั้งหน้าจอจะรวมเสียงทุกแอป จึงไม่อนุญาต — เลือกแท็บหรือหน้าต่างเดียว';
    else { const d = DENY.find(x => x.re.test(label.toLowerCase())); if (d) why = 'แหล่งที่เลือกเข้าข่าย "' + d.n + '" จึงหยุดการจับเสียงให้'; }
    if (why) { try { stopBrowserCapture(true); } catch (_) {} C.note = why; toast(why); renderApp(); }
  }

  /* ---------- ตรวจคุณภาพเส้นทางเสียง (Web Audio) ---------- */
  const LV = { ok: '#22c55e', warn: '#f59e0b', bad: '#ef4444' };
  function pathChecks() {
    const rt = state.captureRuntime || {}, out = [], ctx = hxAudio.ctx, stream = hxAudio.captureStream;
    const trk = stream && stream.getAudioTracks && stream.getAudioTracks()[0], st = trk && trk.getSettings ? trk.getSettings() : {};
    const add = (id, label, lv, val) => out.push({ id, label, lv, val });
    // 1 ช่องสัญญาณ
    const ch = st.channelCount || rt.channels || 0;
    add('ch', 'ช่องสัญญาณ', ch >= 2 ? 'ok' : ch === 1 ? 'warn' : 'ok', ch >= 2 ? 'สเตอริโอ 2 ช่อง' : ch === 1 ? 'โมโน — จะคัดลอกเป็นซ้ายและขวา ไม่มีภาพเสียงสเตอริโอ' : 'ไม่ระบุจากต้นทาง');
    // 2 อัตราสุ่มตัวอย่าง
    if (ctx) { const sr = st.sampleRate, same = !sr || Math.abs(sr - ctx.sampleRate) < 1;
      add('sr', 'อัตราสุ่มตัวอย่าง', same ? 'ok' : 'warn', same ? (ctx.sampleRate / 1000).toFixed(1) + ' kHz ตรงกัน ไม่ต้องแปลง' : 'ต้นทาง ' + (sr / 1000).toFixed(1) + ' → ' + (ctx.sampleRate / 1000).toFixed(1) + ' kHz ต้องแปลงอัตราสุ่ม'); }
    // 3 การประมวลผลของเบราว์เซอร์
    const proc = ['echoCancellation', 'noiseSuppression', 'autoGainControl'].filter(k => st[k] === true);
    add('proc', 'การตัดเสียง/ปรับเกนของเบราว์เซอร์', proc.length ? 'warn' : 'ok', proc.length ? 'ยังเปิดอยู่ (' + proc.join(', ') + ') เสียงอาจแหว่งหรือเพี้ยน' : 'ปิดแล้ว ได้สัญญาณดิบ');
    // 4 ความหน่วง
    if (ctx) { const ms = ((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000;
      add('lat', 'ความหน่วงขาออก', !ms ? 'ok' : ms < 80 ? 'ok' : ms < 150 ? 'warn' : 'bad', !ms ? 'อุปกรณ์ไม่รายงาน' : Math.round(ms) + ' ms' + (ms >= 80 ? ' — ถ้าแอปต้นทางยังเล่นเสียงเอง จะได้ยินซ้อน' : '')); }
    // 5 ลิมิตเตอร์
    const red = hxAudio.sharedLimiter ? Math.min(C.minRed, 0) : 0;
    add('lim', 'ลิมิตเตอร์', red > -1 ? 'ok' : red > -4 ? 'ok' : 'warn', red > -1 ? 'ไม่ได้บีบสัญญาณ' : red > -4 ? 'ทำงานเบา (' + red.toFixed(1) + ' dB)' : 'บีบหนัก (' + red.toFixed(1) + ' dB) — ลดระดับเสียงหลังปรับแต่งหรือลดเกน EQ');
    // 6 สัญญาณต้นทาง
    const pk = C.peak, clip = pk >= 0.83, silent = C.silent >= 3;
    add('src', 'สัญญาณต้นทาง', clip ? 'bad' : silent ? 'warn' : 'ok', clip ? 'แตก (clip) ตั้งแต่ต้นทาง — ลดเสียงในแอปต้นทาง' : silent ? 'เงียบ ' + Math.round(C.silent) + ' วิ — ตรวจว่าแอปต้นทางกำลังเล่นอยู่' : 'ปกติ · พีค ' + (pk > 0 ? (20 * Math.log10(pk / 0.85)).toFixed(1) : '-∞') + ' dBFS');
    return out;
  }
  const checksHtml = list => {
    const n = list.filter(x => x.lv !== 'ok').length;
    return `<div class="flex items-center justify-between gap-3"><span class="text-sm font-semibold">คุณภาพเส้นทางเสียง</span><span class="micro-label px-2.5 py-1 aura-ctrl aura-subsurface" style="color: ${n ? LV.warn : LV.ok};">${n ? 'ควรตรวจ ' + n + ' ข้อ' : 'ปกติ'}</span></div>`
      + list.map(x => `<div class="flex items-start gap-3"><span style="width: 8px; height: 8px; border-radius: 50%; margin-top: 6px; flex-shrink: 0; background: ${LV[x.lv]};"></span><div class="min-w-0"><span class="text-xs font-semibold block">${x.label}</span><span class="micro-label block" style="color: var(--text-secondary);">${esc(x.val)}</span></div></div>`).join('');
  };

  /* ---------- paint ---------- */
  const fmtT = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
  const NT = 64, RING = [];
  for (let i = 0; i < NT; i++) { const a = i / NT * Math.PI * 2 - Math.PI / 2; RING.push([Math.cos(a), Math.sin(a)]); }
  const hue = str => { let h = 0; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360; return h; };
  const DICON = { fin: 'landmark', auth: 'key-round', comm: 'message-circle', risk: 'shield-alert' };
  const DSUB = { fin: 'แอปธนาคาร วอลเล็ต คริปโต หุ้น', auth: 'รหัสผ่าน OTP ยืนยันตัวตน ราชการ', comm: 'โทร แชต ประชุมออนไลน์', risk: 'ควบคุมเครื่อง VPN แอปเสี่ยง' };
  const DTITLE = { fin: 'การเงิน', auth: 'ข้อมูลยืนยันตัวตน', comm: 'การสื่อสารส่วนตัว', risk: 'ความปลอดภัยของเครื่อง' };

  function ringSvg(on) {
    const r0 = 80; let t = '';
    RING.forEach(([c, s], i) => { const l = 3 + 5 * Math.abs(Math.sin(i * 0.42));
      t += `<line class="hxc-tk" x1="${(120 + c * r0).toFixed(1)}" y1="${(120 + s * r0).toFixed(1)}" x2="${(120 + c * (r0 + l)).toFixed(1)}" y2="${(120 + s * (r0 + l)).toFixed(1)}"/>`; });
    return `<svg viewBox="0 0 240 240" class="hxc-ring ${on ? 'on' : ''}" aria-hidden="true"><circle cx="120" cy="120" r="68" class="hxc-base"/>${t}</svg>`;
  }

  function paintCap() {
    const el = $id('hxc-root'); if (!el) return;
    const rt = state.captureRuntime || {}, active = !!rt.active, req = rt.status === 'requested', nat = isNative();
    const nativeCaptureReady = !!(window.AURA_CAPTURE &&
      typeof window.AURA_CAPTURE.startCapture === 'function' &&
      typeof window.AURA_CAPTURE.stopCapture === 'function' &&
      typeof window.AURA_CAPTURE.setPolicy === 'function');
    C.key = [rt.active, rt.status, rt.error].join('|');
    const apps = getApps(), okA = apps.filter(a => a.v.ok), badA = apps.filter(a => !a.v.ok), pick = !!nativeApps();
    const busy = active || req;
    const unavailable = nat && !nativeCaptureReady;
    const title = active ? 'กำลังปรับเสียงสด' : req ? 'รอยืนยันบน Android' : unavailable ? 'ยังไม่รองรับใน APK นี้' : !C.consent ? 'ยอมรับเงื่อนไขก่อนเริ่ม' : 'พร้อมจับเสียง';
    const sub = active ? 'เสียงจากแอปอื่นกำลังผ่าน DSP ของ AURA' : req ? 'กดอนุญาตในหน้าต่างของระบบ' : unavailable ? 'Android App Audio Capture ยังไม่ได้ติดตั้ง — ไม่ใช้ไมโครโฟน' : rt.status === 'error' && rt.error ? rt.error : 'เปิดเพลงในแอปอื่นไว้ แล้วกดปุ่มตรงกลาง';
    const goIcon = busy ? 'square' : 'power';
    const goAct = busy ? 'hxc.stop()' : 'hxc.start()';
    const goLabel = busy ? 'หยุดจับเสียง' : unavailable ? 'ยังไม่พร้อมใช้งาน' : 'ขออนุญาตและเริ่มจับเสียง';
    const note = C.note ? `<div class="aura-card px-4 py-3 text-xs flex gap-2.5 items-start" style="border: 1px solid color-mix(in srgb, #f59e0b 45%, transparent);"><i data-lucide="info" class="w-4 h-4 shrink-0 mt-0.5" style="color: #f59e0b;"></i><span>${esc(C.note)}</span></div>` : '';

    const hero = `<div class="aura-card px-4 pt-5 pb-4 flex flex-col gap-4">
      <div class="hxc-stage">${ringSvg(active)}
        <button onclick="${goAct}" aria-label="${goLabel}" aria-disabled="${!busy && (!C.consent || unavailable)}" ${unavailable ? 'disabled' : ''} class="hxc-go aura-accent-pill"><i data-lucide="${goIcon}" class="w-8 h-8"></i></button></div>
      <div class="hxc-state"><span class="text-sm font-semibold">${title}</span><span class="micro-label" style="color: var(--text-secondary);">${esc(sub)}</span></div>
      ${busy ? '' : unavailable ? `<p class="micro-label text-center px-2" style="color: var(--text-muted);">ฟีเจอร์นี้ยังไม่พร้อมใน APK ปัจจุบัน · จะไม่มีการขอสิทธิ์ไมโครโฟน</p>` : `<button role="checkbox" aria-checked="${C.consent}" onclick="hxc.consent(${!C.consent})" class="hxc-consent"><span class="hxc-box"><i data-lucide="check" class="w-4 h-4"></i></span><span class="text-xs">ฉันยินยอมให้ AURA OS รับเสียงที่กำลังเล่นจากแอปที่อนุญาต เพื่อปรับแต่งเสียงเท่านั้น</span></button>
      <p class="micro-label text-center px-2" style="color: var(--text-muted);">ไม่ใช้ไมโครโฟน · ไม่อ่านหน้าจอหรือข้อความ · ไม่บันทึก · ไม่อัปโหลด<br>เว็บ: เลือกแท็บหรือหน้าต่างเดียวที่ต้องการแชร์เสียง</p>`}
    </div>`;

    const live = active ? `<div class="aura-card p-4 flex flex-col gap-4">
      <div class="hxc-stats"><div><span class="tnum text-base font-semibold block" id="hxc-elapsed">${fmtT(Date.now() - (rt.startedAt || Date.now()))}</span><span class="micro-label" style="color: var(--text-secondary);">เวลา</span></div>
        <div><span class="tnum text-base font-semibold block" id="hxc-db">-∞</span><span class="micro-label" style="color: var(--text-secondary);">ระดับ dB</span></div>
        <div><span class="tnum text-base font-semibold block">${((rt.sampleRate || 0) / 1000).toFixed(1)}</span><span class="micro-label" style="color: var(--text-secondary);">kHz</span></div></div>
      <div><div class="flex items-center justify-between mb-1.5"><span class="text-xs font-semibold">ระดับเสียงหลังปรับแต่ง</span><strong id="hxc-trim-v" class="tnum text-xs">${Number(state.dsp.browserCaptureGainDb || 0).toFixed(1)} dB</strong></div>
        <input type="range" min="-24" max="6" step="0.5" value="${Number(state.dsp.browserCaptureGainDb || 0)}" class="hx-slider w-full" aria-label="ปรับระดับเสียงหลังปรับแต่ง" oninput="updateDspParam('browserCaptureGainDb', this.value); const v=document.getElementById('hxc-trim-v'); if(v)v.textContent=Number(this.value).toFixed(1)+' dB';">
        <span class="micro-label block mt-1" style="color: var(--text-muted);">ใช้กับทั้งเสียงที่แต่งแล้วและเสียงต้นฉบับ ความดังจึงเท่ากันตอนสลับเทียบ</span></div>
      <div class="hxc-seg2"><button onclick="hxc.bypass(false)" aria-pressed="${!state.dsp.bypass}">เสียงที่แต่งแล้ว</button><button onclick="hxc.bypass(true)" aria-pressed="${!!state.dsp.bypass}">เสียงต้นฉบับ</button></div>
      <button onclick="hxc.lab()" class="py-2.5 aura-ctrl aura-subsurface text-xs font-semibold flex items-center justify-center gap-2"><i data-lucide="sliders" class="w-4 h-4"></i><span>ปรับ EQ ใน Sound Lab</span></button>
    </div>` : '';

    const checks = active ? `<div class="aura-card p-4 flex flex-col gap-3" id="hxc-checks">${nat && !hxAudio.captureStream ? '<span class="text-sm font-semibold">คุณภาพเส้นทางเสียง</span><span class="micro-label" style="color: var(--text-secondary);">เสียงวิ่งผ่านระบบเนทีฟ (Oboe) ตรวจรายละเอียดจากหน้านี้ไม่ได้</span>' : checksHtml(pathChecks())}</div>` : '';

    const chips = okA.map(a => { const i = apps.indexOf(a), av = `<span class="hxc-av" style="background: hsl(${hue(a.pkg)} 42% 40%);">${esc(a.n.trim().charAt(0).toUpperCase())}</span>`;
      return pick ? `<button class="hxc-app" aria-pressed="${!C.off[a.pkg]}" onclick="hxc.app(${i})" aria-label="อนุญาต ${esc(a.n)}">${av}<span>${esc(a.n)}</span></button>` : `<span class="hxc-app">${av}<span>${esc(a.n)}</span></span>`; }).join('');
    const appsCard = `<div class="aura-card p-4 flex flex-col gap-3">
      <div><span class="text-sm font-semibold block">แอปที่จับเสียงได้</span><span class="micro-label" style="color: var(--text-secondary);">${pick ? 'แตะเพื่อเปิดหรือปิดทีละแอป' : (nat ? 'รายชื่อเป็นเพียงตัวอย่าง — APK นี้ยังไม่มี Android App Audio Capture' : 'ตัวอย่างแอปเสียง — เว็บจะแสดงเฉพาะแหล่งที่ผู้ใช้เลือกแชร์')}</span></div>
      <div class="flex flex-wrap gap-2">${chips || '<span class="micro-label" style="color: var(--text-muted);">ไม่พบแอปเสียงที่อนุญาต</span>'}</div>
    </div>`;

    const rows = DENY.map(d => `<div class="flex items-center gap-3"><span class="hxc-sq"><i data-lucide="${DICON[d.id]}" class="w-4 h-4"></i></span><div class="min-w-0"><span class="text-xs font-semibold block">${DTITLE[d.id]}</span><span class="micro-label block" style="color: var(--text-secondary);">${DSUB[d.id]}</span></div></div>`).join('');
    const extra = `<div class="flex flex-wrap gap-2"><span class="micro-label px-2.5 py-1 aura-ctrl aura-subsurface">แอปติดตั้งนอกสโตร์</span><span class="micro-label px-2.5 py-1 aura-ctrl aura-subsurface">แชร์ทั้งหน้าจอ</span></div>`;
    const badList = badA.length ? `<div class="flex flex-col gap-1.5">${badA.map(a => `<div class="flex items-center justify-between gap-3"><span class="text-xs truncate">${esc(a.n)}</span><span class="micro-label shrink-0" style="color: var(--text-secondary);">${esc(a.v.why)}</span></div>`).join('')}</div>` : '';
    const shield = `<div class="aura-card p-4 flex flex-col gap-3.5">
      <button onclick="hxc.blocked()" aria-expanded="${C.showBlocked}" class="flex items-center gap-3 text-left"><span class="hxc-ico" style="width: 36px; height: 36px; border-radius: 12px;"><i data-lucide="shield-check" class="w-4 h-4" style="color: var(--accent);"></i></span>
        <span class="min-w-0 flex-1"><span class="text-sm font-semibold block">ปกป้องให้อัตโนมัติ</span><span class="micro-label" style="color: var(--text-secondary);">แอปการเงินและข้อมูลส่วนตัวจะไม่ถูกจับเสียง</span></span>
        <i data-lucide="${C.showBlocked ? 'chevron-up' : 'chevron-down'}" class="w-4 h-4 shrink-0" style="color: var(--text-muted);"></i></button>
      ${C.showBlocked ? rows + extra + badList : ''}
    </div>`;

    el.innerHTML = `<div class="px-1"><h2 class="text-base font-semibold">จับเสียงแอปอื่น</h2><p class="micro-label" style="color: var(--text-secondary);">เล่นเพลงจากแอปอื่น แล้วปรับเสียงในนี้แบบสด</p></div>` + note + hero + live + checks + appsCard + shield;
    C.ticks = [].slice.call(el.querySelectorAll('.hxc-tk')); C.sm = new Array(NT).fill(0);
    if (!active) { C.peak = 0; C.silent = 0; C.minRed = 0; }
    icons();
  }

  /* ---------- actions ---------- */
  window.hxc = {
    consent(v) { C.consent = !!v; C.note = ''; paintCap(); },
    async start() {
      if (!C.consent) { C.note = 'ติ๊กยอมรับเงื่อนไขก่อน จึงจะขออนุญาตจับเสียงได้'; paintCap(); return; }
      C.note = '';
      const nat = isNative();
      const ready = !!(window.AURA_CAPTURE &&
        typeof window.AURA_CAPTURE.startCapture === 'function' &&
        typeof window.AURA_CAPTURE.stopCapture === 'function' &&
        typeof window.AURA_CAPTURE.setPolicy === 'function');
      if (nat && !ready) { C.note = 'Android App Audio Capture ยังไม่ได้ติดตั้งใน APK นี้ — ไม่ได้ใช้ไมโครโฟนและจะไม่เริ่ม capture'; paintCap(); return; }
      if (nat && !sendPolicy()) { C.note = 'ส่งนโยบายความปลอดภัยไปยัง Android ไม่สำเร็จ — ไม่เริ่มจับเสียงเพื่อความปลอดภัย'; paintCap(); return; }
      await startBrowserCapture('tab');
      if (!nat) vetWebCapture();
      if (state.currentTab === 'capture') paintCap();
    },
    stop() { try { stopBrowserCapture(); } catch (_) {} C.note = ''; if (state.currentTab === 'capture') paintCap(); },
    app(i) { const a = getApps()[i]; if (!a) return; if (C.off[a.pkg]) delete C.off[a.pkg]; else C.off[a.pkg] = true; if (isNative()) sendPolicy(); paintCap(); },
    blocked() { C.showBlocked = !C.showBlocked; paintCap(); },
    bypass(want) { try { if (!!state.dsp.bypass !== !!want) toggleMasterDspBypass(); } catch (_) {} paintCap(); },
    lab() { switchTab('dsp'); }
  };

  /* วงแหวนสเปกตรัมสด + มิเตอร์ + เวลา (ทำงานเฉพาะตอนอยู่หน้านี้) */
  let fbuf = null, lastTxt = 0, lastChk = 0; const nat0 = () => isNative(); C.peakWin = 0; C.minRedWin = 0;
  setInterval(() => {
    if (state.currentTab !== 'capture' || !$id('hxc-root')) return;
    const rt = state.captureRuntime || {};
    if ([rt.active, rt.status, rt.error].join('|') !== C.key) { paintCap(); return; }
    if (!rt.active || !C.ticks || !C.ticks.length) return;
    try {
      const an = hxAudio.analyserL, tb = hxAudio.timeL; if (!an) return;
      if (!fbuf || fbuf.length !== an.frequencyBinCount) fbuf = new Uint8Array(an.frequencyBinCount);
      an.getByteFrequencyData(fbuf);
      const half = NT / 2, bins = fbuf.length;
      for (let i = 0; i < NT; i++) {
        const k = i < half ? i : NT - 1 - i, u = k / (half - 1), idx = Math.min(bins - 1, 1 + Math.floor(u * u * bins * 0.55));
        const v = fbuf[idx] / 255; C.sm[i] = Math.max(v, C.sm[i] * 0.84);
        const l = 3 + C.sm[i] * 30, r0 = 80, c = RING[i];
        C.ticks[i].setAttribute('x2', (120 + c[0] * (r0 + l)).toFixed(1)); C.ticks[i].setAttribute('y2', (120 + c[1] * (r0 + l)).toFixed(1));
      }
      try {
        const pa = hxAudio.preAnalyser;
        if (pa) { if (!C.pbuf || C.pbuf.length !== pa.fftSize) C.pbuf = new Float32Array(pa.fftSize); pa.getFloatTimeDomainData(C.pbuf);
          let m = 0; for (let i = 0; i < C.pbuf.length; i++) { const a = Math.abs(C.pbuf[i]); if (a > m) m = a; } if (m > C.peakWin) C.peakWin = m; }
        if (hxAudio.sharedLimiter && hxAudio.sharedLimiter.reduction < C.minRedWin) C.minRedWin = hxAudio.sharedLimiter.reduction;
      } catch (_) {}
      const now = performance.now();
      if (now - lastChk > 500) {
        lastChk = now; C.peak = C.peakWin; C.minRed = C.minRedWin; C.peakWin = 0; C.minRedWin = 0;
        C.silent = C.peak < 0.003 ? C.silent + 0.5 : 0;
        const box = $id('hxc-checks');
        if (box && !(nat0() && !hxAudio.captureStream)) { const list = pathChecks(), sig = list.map(x => x.lv + x.val).join('|'); if (sig !== C.sig) { C.sig = sig; box.innerHTML = checksHtml(list); } }
      }
      if (now - lastTxt > 200) {
        lastTxt = now;
        const t = $id('hxc-elapsed'); if (t) t.textContent = fmtT(Date.now() - (rt.startedAt || Date.now()));
        if (tb) { an.getByteTimeDomainData(tb); let sum = 0; for (let i = 0; i < tb.length; i++) { const x = (tb[i] - 128) / 128; sum += x * x; }
          const db = 20 * Math.log10(Math.sqrt(sum / tb.length) || 1e-6), d = $id('hxc-db'); if (d) d.textContent = db < -60 ? '-∞' : db.toFixed(0); }
      }
    } catch (_) {}
  }, 50);

  /* เคลียร์ข้อมูลเบราว์เซอร์เดิม (ประวัติ/บุ๊กมาร์ก/โทเคนพร็อกซี) ที่เคยเก็บไว้ในเครื่อง */
  try { localStorage.removeItem('aura.browser.v1'); } catch (_) {}

  /* ---------- boot: เริ่มที่หน้าหลัก ---------- */
  const boot = () => { try { switchTab('home'); } catch (err) { console.warn('boot', err); } };
  if (document.readyState === 'complete') setTimeout(boot, 0); else window.addEventListener('load', () => setTimeout(boot, 0));
})();
