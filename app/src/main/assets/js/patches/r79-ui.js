/* · UI layer: aurora settings card, animated theme switching, accent chips, new Home, playing-row equaliser. UI only. */
(function () {
  'use strict';
  if (window.__hxR79ui) return; window.__hxR79ui = 1;
  var doc = document, root = doc.documentElement;
  var $ = function (id) { return doc.getElementById(id); };
  var tryF = function (f, d) { try { return f(); } catch (e) { return d; } };
  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var T = function (th, en, ja) { return typeof bsT === 'function' ? bsT(th, en, ja) : th; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var reduce = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var svg = function (p, cls) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"' + (cls ? ' class="' + cls + '"' : '') + '>' + p + '</svg>'; };
  var IC = {
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    radio: '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.4"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.4"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/>',
    cap: '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
    sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4"/>',
    play: '<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.2-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" fill="currentColor" stroke="none"/>',
    pause: '<rect x="6" y="4" width="4.2" height="16" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.8" y="4" width="4.2" height="16" rx="1.2" fill="currentColor" stroke="none"/>',
    prev: '<path d="M19 5.3v13.4a.8.8 0 0 1-1.25.66L8.1 12.66a.8.8 0 0 1 0-1.32l9.65-6.7A.8.8 0 0 1 19 5.3z" fill="currentColor" stroke="none"/><path d="M5 5v14"/>',
    next: '<path d="M5 5.3v13.4a.8.8 0 0 0 1.25.66l9.65-6.7a.8.8 0 0 0 0-1.32l-9.65-6.7A.8.8 0 0 0 5 5.3z" fill="currentColor" stroke="none"/><path d="M19 5v14"/>',
    go: '<path d="M5 12h14M13 6l6 6-6 6"/>', disc: '<circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="2.2"/><path d="M12 5a7 7 0 0 1 7 7" opacity=".5"/>',
    pad: '<path d="M6 12h4M8 10v4M15 13h.01M18 11h.01"/><rect x="2" y="6" width="20" height="12" rx="4"/>'
  };

  /* ================= 1 · aurora card in Theme & Appearance ================= */
  var CHIP_ORDER = function () { return (window.hxAurora && window.hxAurora.modes) || []; };
  function auCard() {
    var A = window.hxAurora; if (!A) return '';
    var chips = CHIP_ORDER().map(function (k) {
      var c = A.swatch(k);
      return '<button type="button" class="h79-chip" data-au="' + k + '" aria-pressed="' + (A.state.mode === k) + '" onclick="hxAuPick(\'' + k + '\')">' +
        '<span class="h79-orb" style="--o0:' + c[0] + ';--o1:' + c[1] + ';--o2:' + c[2] + '"><i></i><i></i><i></i></span><span class="h79-chip-n">' + esc(A.name(k)) + '</span></button>';
    }).join('');
    var inten = Math.round((parseFloat(getComputedStyle(root).getPropertyValue('--px-aurora')) || 1) * 100);
    var sld = function (id, label, sub, val, on) {
      return '<label class="np-field"><span class="np-field-head"><span class="font-medium">' + label + '</span><strong class="tnum" id="' + id + '-v">' + val + '%</strong></span>' +
        '<input type="range" class="hx-slider w-full" min="' + (id === 'h79-int' ? 0 : 10) + '" max="100" step="1" value="' + val + '" id="' + id + '" oninput="' + on + '(this.value)" aria-label="' + esc(label) + '">' +
        '<span class="micro-label" style="color:var(--text-secondary)">' + sub + '</span></label>';
    };
    return '<div class="aura-card p-5 flex flex-col gap-4" id="hx-au-card">' +
      '<span class="text-xs font-semibold block">' + T('แสงออโรร่าด้านหลัง', 'Aurora backdrop', 'オーロラ背景') + '</span>' +
      '<span class="micro-label" style="color:var(--text-secondary)">' +
      T('เริ่มต้นไม่มีสี — เลือกโทนสีทีหลังได้ แสงจะค่อย ๆ ไล่เฉดและเต้นตามเสียงเบส', 'Starts colourless — pick a tone later. It glides between hues and pulses with the bass.', '初期状態は無色。あとから色を選べます。低音に合わせて脈動します。') + '</span>' +
      '<div class="h79-chips" role="group" aria-label="Aurora">' + chips + '</div>' +
      sld('h79-int', T('ความสว่างของแสง', 'Brightness', '明るさ'), T('0 = ปิดแสงออโรร่า (ประหยัดแบตเตอรี่)', '0 = off (saves battery)', '0 = オフ（省電力）'), inten, 'hxAuInt') +
      sld('h79-spd', T('ความเร็วการไหล', 'Flow speed', '流れの速さ'), T('ยิ่งสูงยิ่งพลิ้วไวขึ้น', 'Higher = faster drift', '高いほど速く流れます'), A.state.speed, 'hxAuSpd') +
      '<div class="h79-row"><div><b>' + T('เต้นตามเสียง', 'Follow the music', '音に合わせる') + '</b><span class="s">' + T('แสงสว่างและพลิ้วตามเบส เสียงกลาง และจังหวะ', 'Light swells with bass, mids and beats', '低音・中音・ビートに合わせて光ります') + '</span></div>' +
      '<button type="button" class="h79-sw" id="h79-react" role="switch" aria-checked="' + A.state.react + '" aria-label="react" onclick="hxAuReact()"><i></i></button></div>' +
      '</div>';
  }
  window.hxAuPick = function (k) { if (window.hxAurora) window.hxAurora.set(k); };
  window.hxAuInt = function (v) { v = clamp(+v || 0, 0, 100); if (typeof pxSet === 'function') pxSet('aurora', v); var e = $('h79-int-v'); if (e) e.textContent = Math.round(v) + '%'; };
  window.hxAuSpd = function (v) { if (window.hxAurora) window.hxAurora.speed(v); var e = $('h79-spd-v'); if (e) e.textContent = Math.round(v) + '%'; };
  window.hxAuReact = function () { var A = window.hxAurora; if (A) A.react(!A.state.react); };
  window.hxAuSync = function () {
    var A = window.hxAurora; if (!A) return;
    doc.querySelectorAll('#hx-au-card .h79-chip').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-au') === A.state.mode)); });
    var r = $('h79-react'); if (r) r.setAttribute('aria-checked', String(A.state.react));
    var iv = $('h79-int'); if (iv) { var v = Math.round((parseFloat(getComputedStyle(root).getPropertyValue('--px-aurora')) || 0) * 100); iv.value = v; var e = $('h79-int-v'); if (e) e.textContent = v + '%'; }
  };
  var baseLook = window.renderUiLookControls;
  window.renderUiLookControls = function () { return auCard() + (typeof baseLook === 'function' ? baseLook.apply(this, arguments) : ''); };
  /* presets in the Premium Skin card also move the aurora brightness → keep the slider honest */
  setInterval(function () { if (!doc.hidden && $('hx-au-card')) { var iv = $('h79-int'); if (iv && doc.activeElement !== iv) window.hxAuSync(); } }, 900);

  /* ================= 2 · theme switch: circular reveal from the tap point ================= */
  var baseSetTheme = window.setTheme;
  if (typeof baseSetTheme === 'function') {
    window.setTheme = function (id) {
      var ev = window.event, x = innerWidth / 2, y = innerHeight / 2;
      if (ev && ev.clientX != null && (ev.clientX || ev.clientY)) { x = ev.clientX; y = ev.clientY; }
      else if (ev && ev.target && ev.target.getBoundingClientRect) { var r = ev.target.getBoundingClientRect(); x = r.left + r.width / 2; y = r.top + r.height / 2; }
      var run = function () { baseSetTheme.call(window, id); };
      if (reduce || typeof doc.startViewTransition !== 'function' || id === (tryF(function () { return state.theme; }))) { run(); return; }
      var rad = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      root.classList.add('h79-vt');
      var vt = doc.startViewTransition(run);
      vt.finished.then(function () { root.classList.remove('h79-vt'); }, function () { root.classList.remove('h79-vt'); });
      vt.ready.then(function () {
        root.animate({ clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + rad + 'px at ' + x + 'px ' + y + 'px)'] },
          { duration: 520, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' });
      }).catch(function () {});
    };
  }

  /* accent chips: apply instantly (colours glide via @property), no full re-render */
  window.h79Accent = function (hex, live) {
    hex = (hex || '').toLowerCase();
    try { state.customAccent = hex; applyThemeTokens(); } catch (e) {}
    var val = $('h79-acc-val'); if (val) val.textContent = hex || 'Theme Default';
    doc.querySelectorAll('#hx-theme-card .h79-dot[data-c]').forEach(function (b) { b.setAttribute('aria-pressed', String((b.getAttribute('data-c') || '') === hex)); });
    var pk = doc.querySelector('#hx-theme-card .h79-dot.pick'); if (pk) pk.setAttribute('aria-pressed', String(!!hex && !doc.querySelector('#hx-theme-card .h79-dot[data-c="' + hex + '"]')));
    var rs = $('h79-acc-reset'); if (rs) rs.style.display = hex ? '' : 'none';
    if (window.hxAurora && window.hxAurora.state.mode === 'accent') window.hxAurora.set('accent');
  };

  /* ================= 3 · HOME ================= */
  var lastSig = '', lastTab = '', homeTimer = 0;
  function nowInfo() {
    var st = tryF(function () { return state.radio && state.radio.activeStation; }), song = tryF(function () { return state.songs && state.songs[state.activeTrackIndex]; }), src = tryF(function () { return state.sourceType; });
    var miniImg = tryF(function () { var im = $('mini-cover-img'); return im && im.getAttribute('src') && !im.classList.contains('hidden') ? im.getAttribute('src') : ''; }, '');
    if (src === 'stream' && st) return { live: true, title: st.name, sub: T('วิทยุออนไลน์', 'Online radio', 'オンラインラジオ'), cover: miniImg };
    if (src === 'file' && song) return { live: true, title: song.title || song.name || song.fileName || 'Track', sub: song.artist || T('คลังเพลง', 'Library', 'ライブラリ'), cover: tryF(function () { return getTrackArtwork(song); }, '') || miniImg };
    if (st) return { live: false, title: st.name, sub: T('สถานีวิทยุล่าสุด', 'Last station', '最後のステーション'), cover: '' };
    return null;
  }
  function greet() {
    var h = new Date().getHours();
    if (h >= 5 && h < 11) return T('สวัสดีตอนเช้า', 'Good morning', 'おはようございます');
    if (h >= 11 && h < 16) return T('สวัสดีตอนบ่าย', 'Good afternoon', 'こんにちは');
    if (h >= 16 && h < 19) return T('สวัสดีตอนเย็น', 'Good evening', 'こんばんは');
    return T('สวัสดีตอนค่ำ', 'Good night', 'こんばんは');
  }
  function dateLine() {
    var l = window.__LANG || 'th';
    return tryF(function () { return new Date().toLocaleDateString(l === 'ja' ? 'ja-JP' : l === 'en' ? 'en-GB' : 'th-TH', { weekday: 'long', day: 'numeric', month: 'short' }); }, '');
  }
  function tile(id, ic, name, sub, i, anim) {
    return '<button type="button" class="h79-tile' + anim + '" style="--i:' + (i + 2) + '" onclick="switchTab(\'' + id + '\')"><span class="h79-ic">' + svg(IC[ic]) + '</span><span><b>' + name + '</b><span class="s">' + sub + '</span></span>' + svg(IC.go, 'go') + '</button>';
  }
  function homeHtml(info, fresh) {
    var n = info, playing = !!(n && n.live && tryF(function () { return state.isPlaying; })), animC = fresh ? ' h79-in' : '';
    var songs = tryF(function () { return state.songs.length; }, 0), nTrack = tryF(function () { return state.isScanned ? songs : 0; }, 0);
    var dspOff = tryF(function () { return state.dsp && state.dsp.bypass; });
    var games = tryF(function () { return window.AURA_HOME.games; }, []) || [];
    var gHtml = games.length
      ? '<div class="h79-tiles' + animC + '" style="--i:6">' + games.map(function (g) { return '<button type="button" class="h79-tile" onclick="AURA_HOME.open(\'' + esc(g.id) + '\')"><span class="h79-ic">' + svg(IC.pad) + '</span><span><b>' + esc(g.title || g.id) + '</b><span class="s">' + esc(g.desc || '') + '</span></span></button>'; }).join('') + '</div>'
      : '<div class="h79-games' + animC + '" style="--i:6">' + svg(IC.pad) + '<div><b>' + T('เกม · เร็ว ๆ นี้', 'Games · coming soon', 'ゲーム・近日公開') + '</b><span>' + T('พื้นที่สำรองสำหรับเกมใน AURA OS', 'Reserved space for AURA OS games', 'AURA OS ゲーム用スペース') + '</span></div></div>';
    var hero =
      '<div class="h79-hero' + animC + (window.hxCoverOn && window.hxCoverOn() ? ' cov' : '') + (n ? '' : ' empty') + (playing ? ' playing' : '') + '" id="h79-hero" style="--i:1;' + (n && n.cover ? '--h79-cv:url(&quot;' + esc(n.cover) + '&quot;)' : '') + '">' +
      '<div class="h79-hero-top"><div class="h79-art" id="h79-art">' + (n && n.cover ? '<img src="' + esc(n.cover) + '" alt="" onerror="this.remove()">' : svg(IC.disc)) + '</div>' +
      '<div class="h79-meta"><small><span class="h79-eq"><i></i><i></i><i></i><i></i></span><span id="h79-state">' + (n ? (playing ? T('กำลังเล่น', 'Now playing', '再生中') : n.live ? T('หยุดชั่วคราว', 'Paused', '一時停止') : T('เล่นต่อจากเดิม', 'Resume', '再開')) : T('เริ่มต้นใช้งาน', 'Get started', 'はじめる')) + '</span></small>' +
      '<h3 id="h79-title">' + (n ? esc(n.title) : T('ยังไม่ได้เล่นอะไร', 'Nothing playing yet', 'まだ再生していません')) + '</h3>' +
      '<p id="h79-sub">' + (n ? esc(n.sub) : T('เลือกเพลงจากคลัง หรือฟังวิทยุออนไลน์', 'Pick a song from the library or tune into online radio', 'ライブラリから選ぶか、ラジオを聴きましょう')) + '</p></div></div>' +
      '<div class="h79-bar"><span id="h79-cur">0:00</span><div class="h79-track"><b id="h79-fill"></b></div><span id="h79-dur">0:00</span></div>' +
      '<div class="h79-ctrl">' +
      '<button type="button" class="side" aria-label="prev" onclick="prevTrack()">' + svg(IC.prev) + '</button>' +
      (n ? '<button type="button" class="main" id="h79-pp" aria-label="play / pause" onclick="homeResume()">' + svg(playing ? IC.pause : IC.play) + '</button>'
         : '<button type="button" class="h79-cta" onclick="homeResume()">' + svg(IC.music) + '<span>' + T('เปิดคลังเพลง', 'Open library', 'ライブラリを開く') + '</span></button>') +
      '<button type="button" class="side" aria-label="next" onclick="nextTrack()">' + svg(IC.next) + '</button></div></div>';
    return '<div class="h79-home" id="h79-home">' +
      hero +
      '<div class="h79-tiles">' +
      tile('library', 'music', T('คลังเพลง', 'Library', 'ライブラリ'), nTrack ? nTrack + ' ' + T('เพลง', 'tracks', '曲') : T('สแกนหรือเลือกไฟล์เพลง', 'Scan or pick songs', '曲をスキャン'), 0, animC) +
      tile('radio', 'radio', T('วิทยุ', 'Radio', 'ラジオ'), T('ฟังสถานีออนไลน์', 'Online stations', 'オンライン局'), 1, animC) +
      tile('capture', 'cap', T('จับเสียงแอป', 'App audio', 'アプリ音声'), T('จับเสียงจากแอปอื่น', 'Capture other apps', '他アプリの音'), 2, animC) +
      tile('dsp', 'sliders', 'Sound Lab', dspOff ? T('DSP ปิดอยู่', 'DSP bypassed', 'DSPバイパス') : T('DSP พร้อมใช้งาน', 'DSP ready', 'DSP有効'), 3, animC) +
      '</div>' + gHtml + '</div>';
  }
  function sigOf(n) { return n ? (n.live ? 'L' : 'R') + '|' + n.title + '|' + n.cover + '|' + n.sub : ''; }
  function paintHome() {
    var vp = $('app-viewport'); if (!vp || tryF(function () { return state.currentTab; }) !== 'home') return;
    var info = nowInfo(), fresh = lastTab !== 'home';
    vp.innerHTML = homeHtml(info, fresh); lastSig = sigOf(info);
    if (window.hxHomeHook) window.hxHomeHook(vp);
    homeTick();
  }
  function homeTick() {
    if (tryF(function () { return state.currentTab; }) !== 'home') return;
    var hero = $('h79-hero'); if (!hero) return;
    var info = nowInfo(); if (sigOf(info) !== lastSig) { lastSig = sigOf(info); var vp = $('app-viewport'); if (vp) { vp.innerHTML = homeHtml(info, false); } hero = $('h79-hero'); if (!hero) return; }
    var playing = !!(info && info.live && tryF(function () { return state.isPlaying; }));
    if (hero.classList.contains('playing') !== playing) {
      hero.classList.toggle('playing', playing);
      var pp = $('h79-pp'); if (pp) pp.innerHTML = svg(playing ? IC.pause : IC.play);
      var st = $('h79-state'); if (st && info) st.textContent = playing ? T('กำลังเล่น', 'Now playing', '再生中') : info.live ? T('หยุดชั่วคราว', 'Paused', '一時停止') : T('เล่นต่อจากเดิม', 'Resume', '再開');
    }
    var f = $('h79-fill'), mf = $('mini-progress-fill'); if (f && mf) f.style.width = (parseFloat(mf.style.width) || 0) + '%';
    var c = $('h79-cur'), d = $('h79-dur'), mc = $('mini-time-cur'), md = $('mini-time-dur');
    if (c && mc && c.textContent !== mc.textContent) c.textContent = mc.textContent; if (d && md && d.textContent !== md.textContent) d.textContent = md.textContent;
  }
  window.addEventListener('hx-cov-change', function (e) { var h = $('h79-hero'); if (h) h.classList.toggle('cov', !!(e && e.detail)); });
  setInterval(function () { if (!doc.hidden) homeTick(); }, 450);

  /* ================= 4 · hook renderApp (home + playing-row equaliser) ================= */
  var baseRender = window.renderApp;
  window.renderApp = function () {
    var r = baseRender.apply(this, arguments), tab = tryF(function () { return state.currentTab; });
    if (tab === 'home') paintHome();
    else if (tab === 'library') {
      var vp = $('app-viewport');
      if (vp) vp.querySelectorAll('.aura-card-active.hx-radio-station-card .w-11.h-11').forEach(function (b) { if (!b.querySelector('.h79-eqcover')) b.insertAdjacentHTML('beforeend', '<span class="h79-eqcover" aria-hidden="true"><i></i><i></i><i></i></span>'); });
    }
    var cur = doc.querySelector('#hx-theme-card .h79-th[aria-pressed="true"]'), g = cur && cur.parentNode;
    if (g) g.scrollTo({ left: cur.offsetLeft - (g.clientWidth - cur.offsetWidth) / 2, behavior: g.__h79 ? 'smooth' : 'auto' }), g.__h79 = 1;
    lastTab = tab; return r;
  };
  if (tryF(function () { return state.currentTab; }) === 'home') { lastTab = ''; paintHome(); lastTab = 'home'; }
})();
