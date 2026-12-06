(() => {
  'use strict';
  const MAX = 6, STALL_FIRST = 12000, STALL_LIVE = 7000, REVIVE_PAUSE = 30000;
  const LIVE = 'LIVE STREAMING TO DSP';
  const S = { intent: false, base: '', variants: [], attempt: 0, timer: 0, offlineWait: false, failed: false, needGesture: false,
              lastOwnSrc: '', lastT: 0, stallSince: 0, healthy: 0, pausedAt: 0, endedAt: 0, status: null, announced: false,
              played: false, fakeStall: 0, noWatch: false, selfChange: false,
              watchdogEnabled: true, lastWatchdogAt: 0, stallCount: 0, lastStallAt: 0,
              lastRecoveryReason: '', lastRecoveryAt: 0 };
  const A = () => (typeof hxAudio !== 'undefined' && hxAudio && hxAudio.audioEl) || null;
  const isStream = () => typeof state !== 'undefined' && state && state.sourceType === 'stream';
  const active = () => isStream() && S.intent && !S.failed && !S.needGesture;
  const toast = m => { try { showToast(m); } catch (_) {} };
  const badge = txt => { S.status = txt; const b = document.getElementById('radio-status-badge'); if (b && b.textContent !== txt) b.textContent = txt; };
  const syncUi = () => { try { syncPlaybackControlState(); } catch (_) {} try { updateHeaderVisualIndicators(); } catch (_) {} };
  const clearTimer = () => { if (S.timer) { clearTimeout(S.timer); S.timer = 0; } };

  /* URL สำรอง: เพจ https บล็อก http (mixed content) -> ลอง https ก่อน; โฮสต์เปล่า -> ลอง /; (SHOUTcast v1) */
  function variantsOf(url) {
    const out = [], add = u => { if (u && !out.includes(u)) out.push(u); };
    let u; try { u = new URL(url); } catch (_) { return [url]; }
    const sec = new URL(u.href); sec.protocol = 'https:';
    if (location.protocol === 'https:' && u.protocol === 'http:') { add(sec.href); add(u.href); }
    else { add(u.href); if (u.protocol === 'http:') add(sec.href); }
    if (u.pathname === '/' || u.pathname === '') { const sc = new URL(u.href); sc.pathname = '/;'; add(sc.href); }
    return out;
  }
  const limit = () => (S.played ? MAX : Math.min(MAX, S.variants.length + 1));   // สถานีที่ยังไม่เคยเล่นได้ (เช่น CORS) ไม่ต้องลองนาน

  function fail() {
    clearTimer(); S.failed = true; badge('DISCONNECTED — TAP PLAY');
    toast('เชื่อมต่อสตรีมไม่สำเร็จ — กดเล่นเพื่อลองใหม่ หรือเลือกคลื่นอื่น');
    try { state.isPlaying = false; } catch (_) {} syncUi();
  }
  function needTap() {
    clearTimer(); S.needGesture = true; badge('TAP PLAY TO RESUME');
    toast('เบราว์เซอร์ให้แตะเล่นเอง — กดปุ่มเล่นเพื่อฟังต่อ');
    try { state.isPlaying = false; } catch (_) {} syncUi();
  }
  function doConnect() {
    const a = A(); if (!a || !active()) return;
    const url = S.variants[(S.attempt - 1 + S.variants.length) % S.variants.length] || S.base;
    S.selfChange = true; setTimeout(() => { S.selfChange = false; }, 250);
    S.lastOwnSrc = ''; a.src = url; S.lastOwnSrc = a.src;
    S.lastT = 0; S.stallSince = Date.now();
    const pr = a.play();
    if (pr && pr.catch) pr.catch(err => {
      if (!err) return;
      if (err.name === 'NotAllowedError') needTap();
      else if (err.name !== 'AbortError') reconnect('playfail');
    });
  }
  function reconnect(why) {
    if (!active() || S.timer) return;
    S.lastRecoveryReason = String(why || 'unknown');
    S.lastRecoveryAt = Date.now();
    if (why === 'stall') { S.stallCount++; S.lastStallAt = S.lastRecoveryAt; }
    const a = A();
    if (!navigator.onLine) { S.offlineWait = true; badge('OFFLINE — WAITING'); return; }
    if (S.attempt >= limit()) return fail();
    if (why === 'error' && a && a.error && a.error.code === 4 && S.attempt >= S.variants.length) return fail();   // รูปแบบไม่รองรับจริง
    const delay = S.attempt === 0 ? 400 : Math.round(Math.min(30000, 1000 * Math.pow(2, S.attempt - 1)) * (0.8 + Math.random() * 0.4));
    S.attempt++;
    badge('RECONNECTING ' + S.attempt + '/' + limit() + '…');
    if (S.attempt === 1) { S.announced = S.played; toast(S.played ? 'สัญญาณสตรีมสะดุด กำลังเชื่อมต่อใหม่อัตโนมัติ…' : 'กำลังลองเชื่อมต่อสตรีมอีกครั้ง…'); }
    S.timer = setTimeout(() => { S.timer = 0; doConnect(); }, delay);
  }
  function retry() {
    S.failed = false; S.needGesture = false; S.offlineWait = false; S.attempt = 0; S.intent = true; clearTimer();
    try { state.isPlaying = true; } catch (_) {} syncUi();
    if (!S.base) { const a = A(); if (a && a.src) { S.base = a.src; S.variants = variantsOf(a.src); } }
    reconnect('manual');
  }
  const reviveLive = () => {   // พักนานแล้วกดเล่น: ดึงสตรีมใหม่ให้เป็นสดปัจจุบัน ไม่ใช่ข้อมูลค้างเก่า
    const a = A(); if (!a) return;
    S.selfChange = true; setTimeout(() => { S.selfChange = false; }, 250);
    const url = a.src; S.lastOwnSrc = ''; a.src = url; S.lastOwnSrc = a.src; S.lastT = 0; S.stallSince = Date.now();
    const pr = a.play(); if (pr && pr.catch) pr.catch(() => {});
  };

  function bind(a) {
    a.addEventListener('loadstart', () => {
      if (!isStream() || a.src === S.lastOwnSrc) return;          // ไม่ใช่การต่อใหม่ของเราเอง = สถานีใหม่/ลิงก์ใหม่
      S.base = a.src; S.variants = variantsOf(a.src); S.attempt = 0; S.failed = false; S.needGesture = false; S.offlineWait = false;
      clearTimer(); S.lastT = 0; S.stallSince = 0; S.healthy = 0; S.played = false; S.announced = false; S.fakeStall = 0; S.noWatch = false; S.intent = true;
    });
    a.addEventListener('playing', () => {
      if (!isStream()) return;
      S.stallSince = 0; S.needGesture = false; S.failed = false; S.offlineWait = false; S.played = true;
      if (S.status && S.status !== LIVE) badge(LIVE);
      if (S.announced) { toast('เชื่อมต่อสตรีมกลับมาแล้ว'); S.announced = false; }
    });
    a.addEventListener('error', () => { if (active()) reconnect('error'); });
    a.addEventListener('ended', e => {                             // สตรีมสดไม่ควรจบ = เซิร์ฟเวอร์ตัดการเชื่อมต่อ -> ต่อใหม่ ไม่ข้ามไปเพลงในเครื่อง
      if (!isStream() || !S.intent) return;
      S.endedAt = Date.now(); e.stopImmediatePropagation(); S.stallSince = 0;
      if (!S.failed) reconnect('ended');
    }, true);
    a.addEventListener('pause', () => {
      if (!isStream() || S.selfChange || a.ended) return;
      if (!S.timer) { S.intent = false; S.pausedAt = Date.now(); clearTimer(); }
    });
    a.addEventListener('play', () => {
      if (!isStream()) return;
      S.intent = true;
      if (S.pausedAt && Date.now() - S.pausedAt > REVIVE_PAUSE && !S.timer && !S.selfChange) { S.pausedAt = 0; reviveLive(); }
      else S.pausedAt = 0;
    });
  }

  /* ---------- watchdog: สตรีมค้าง (เวลาไม่เดิน) ---------- */
  setInterval(() => {
    const a = A(); if (!a || !isStream() || !S.intent) return;
    try { if (hxAudio.ctx && hxAudio.ctx.state !== 'running' && !a.paused) hxAudio.ctx.resume().catch(() => {}); } catch (_) {}
    if (!active() || S.timer) return;
    const now = Date.now(), t = a.currentTime;
    S.lastWatchdogAt = now;
    if (!a.paused && a.readyState >= 2 && t > S.lastT + 0.05) {
      S.lastT = t; S.stallSince = 0; S.healthy++;
      if (S.healthy >= 15 && S.attempt > 0) {                      // เสถียรแล้ว: รีเซ็ตตัวนับ + จำ URL ที่ใช้ได้ไว้ก่อน
        S.attempt = 0; const w = a.src; if (S.variants.includes(w)) S.variants = [w, ...S.variants.filter(v => v !== w)];
      }
      return;
    }
    S.healthy = 0;
    if (S.noWatch) return;
    if (!S.stallSince) S.stallSince = now;
    if (now - S.stallSince > (S.lastT > 0 ? STALL_LIVE : STALL_FIRST)) {
      S.stallSince = 0;
      if (a.readyState >= 3 && !a.paused && ++S.fakeStall >= 2) { S.noWatch = true; return; }   // สตรีมที่ currentTime ไม่เดินแต่เล่นปกติ: เลิกใช้ตัวจับค้างกับลิงก์นี้
      reconnect('stall');
    }
  }, 1000);

  /* ---------- เครือข่าย / พื้นหลัง ---------- */
  window.addEventListener('offline', () => {
    if (!isStream() || !S.intent) return;
    clearTimer(); S.offlineWait = true; badge('OFFLINE — WAITING');
  });
  window.addEventListener('online', () => {
    if (!isStream() || !S.intent) return;
    if (S.offlineWait || S.failed || S.attempt > 0 || S.needGesture) {
      S.offlineWait = false; S.failed = false; S.needGesture = false; S.attempt = 0; clearTimer();
      toast('กลับมาออนไลน์ — กำลังต่อสตรีมใหม่'); try { state.isPlaying = true; } catch (_) {} syncUi(); reconnect('online');
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !isStream() || !S.intent) return;
    const a = A(); try { hxAudio.ctx.resume(); } catch (_) {}
    if (a && (a.paused || a.readyState < 2) && !S.timer) { S.attempt = 0; S.failed = false; reconnect('resume'); }
  });

  /* ---------- hooks: ปุ่มเล่นหลังหลุด = ลองใหม่ · กัน nextTrack ตอนสตรีมจบ ---------- */
  if (typeof togglePlayPause === 'function') {
    const baseToggle = togglePlayPause;
    window.togglePlayPause = function () { if (isStream() && (S.failed || S.needGesture)) { retry(); return; } return baseToggle.apply(this, arguments); };
  }
  if (typeof nextTrack === 'function') {
    const baseNext = nextTrack;
    window.nextTrack = function () { if (isStream() && S.intent && Date.now() - S.endedAt < 1500) return; return baseNext.apply(this, arguments); };
  }

  let bound = false;
  const tryBind = () => { const a = A(); if (a && !bound) { bound = true; bind(a); } };
  tryBind(); const iv = setInterval(() => { tryBind(); if (bound) clearInterval(iv); }, 500);
  window.AURA_RADIO = {
    S, retry, reconnect,
    monitorSnapshot: () => ({
      enabled: S.watchdogEnabled, intent: S.intent, active: active(), failed: S.failed,
      offlineWait: S.offlineWait, needGesture: S.needGesture, attempt: S.attempt,
      stallCount: S.stallCount, lastStallAt: S.lastStallAt,
      lastWatchdogAt: S.lastWatchdogAt, lastRecoveryAt: S.lastRecoveryAt,
      lastRecoveryReason: S.lastRecoveryReason
    })
  };
})();
