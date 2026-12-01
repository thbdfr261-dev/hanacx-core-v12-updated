/* · UI layer. Reads file headers for the spec line; touches no audio graph. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var T = function (a, b, c) { return typeof bsT === 'function' ? bsT(a, b, c) : a; };
  var dr = $('now-playing-drawer'), art = dr && dr.querySelector('.np-art'), meta = dr && dr.querySelector('.np-meta');
  var card = $('np-lyrics-card'), menu = $('np-tools-menu'), scroll = menu && menu.querySelector('.np-menu-scroll');
  if (!dr || !art || !meta || $('hx55-spec')) return;
  var mid = art.parentElement; mid.classList.add('hx-np-mid');
  var toast = function (m) { if (typeof showToast === 'function') showToast(m); };
  var ico = function (p) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>'; };

  /* 1 · long title / artist scroll instead of clipping */
  function mq(el) {
    if (!el || !el.clientWidth) return;
    var w = el.querySelector(':scope > .hx-mqw');
    if (!w) { var t = el.textContent; el.textContent = ''; w = document.createElement('span'); w.className = 'hx-mqw'; w.textContent = t; el.appendChild(w); }
    var d = w.offsetWidth - el.clientWidth;
    el.classList.toggle('is-mq', d > 2);
    if (d > 2) { el.style.setProperty('--mq-d', d + 'px'); el.style.setProperty('--mq-t', Math.max(6, d / 28 + 3).toFixed(1) + 's'); }
  }
  var mqAll = function () { mq($('np-title')); mq($('np-subtitle')); };
  ['np-title', 'np-subtitle'].forEach(function (id) {
    var el = $(id); if (!el) return;
    new MutationObserver(function () { mq(el); }).observe(el, { childList: true, characterData: true, subtree: true });
    if (window.ResizeObserver) new ResizeObserver(function () { mq(el); }).observe(el);
  });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(mqAll);
  mqAll();

  /* 2 · audio spec line + DAC chip under the title */
  var wrap = document.createElement('div'); wrap.className = 'hx-spec-wrap';
  wrap.innerHTML = '<div id="hx55-spec" class="hx-spec" hidden></div>' +
    '<button type="button" id="hx55-dac" class="hx-dac is-empty">' + ico('<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>') + '<span></span></button>';
  meta.parentNode.insertBefore(wrap, meta.nextSibling);
  var spec = $('hx55-spec'), chip = $('hx55-dac');
  var main = function () { return typeof hxAudio !== 'undefined' && hxAudio ? hxAudio.audioEl : null; };
  var cache = Object.create(null), cur = '';

  function parse(u) {
    var s = function (i, n) { var o = ''; for (var k = 0; k < n; k++) o += String.fromCharCode(u[i + k] || 0); return o; };
    var le32 = function (i) { return (u[i] | u[i + 1] << 8 | u[i + 2] << 16 | u[i + 3] << 24) >>> 0; };
    var le16 = function (i) { return u[i] | u[i + 1] << 8; };
    var be32 = function (i) { return (u[i] << 24 | u[i + 1] << 16 | u[i + 2] << 8 | u[i + 3]) >>> 0; };
    if (s(0, 4) === 'fLaC') return { f: 'FLAC', sr: u[18] << 12 | u[19] << 4 | u[20] >> 4, bits: ((u[20] & 1) << 4 | u[21] >> 4) + 1, lossless: 1 };
    if (s(0, 4) === 'RIFF' && s(8, 4) === 'WAVE') {
      for (var p = 12; p < u.length - 8;) { var sz = le32(p + 4);
        if (s(p, 4) === 'fmt ') return { f: 'WAV', sr: le32(p + 12), bits: le16(p + 22), flt: le16(p + 8) === 3, lossless: 1, br: le32(p + 16) * 8 / 1000 };
        p += 8 + sz + (sz & 1); }
    }
    if (s(0, 4) === 'OggS') { var h = s(0, 160), i = h.indexOf('OpusHead'); if (i >= 0) return { f: 'Opus', sr: 48000 };
      i = h.indexOf('vorbis'); return i >= 0 ? { f: 'Vorbis', sr: le32(i + 11) } : { f: 'OGG' }; }
    if (s(4, 4) === 'ftyp') { var str = s(0, Math.min(u.length, 262144)), a = str.indexOf('alac');
      if (a >= 0) { var a2 = str.indexOf('alac', a + 1); if (a2 >= 0) return { f: 'ALAC', sr: be32(a2 + 28), bits: u[a2 + 13], lossless: 1 }; }
      a = str.indexOf('mp4a'); return a >= 0 ? { f: 'AAC', sr: u[a + 28] << 8 | u[a + 29] } : { f: 'M4A' }; }
    for (var j = 0; j < u.length - 4; j++) if (u[j] === 255 && (u[j + 1] & 224) === 224) {
      var v = u[j + 1] >> 3 & 3, l = u[j + 1] >> 1 & 3, r = u[j + 2] >> 2 & 3;
      if (v !== 1 && l !== 0 && r !== 3) return { f: l === 1 ? 'MP3' : 'MPEG', sr: ({ 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] })[v][r] }; }
    return null;
  }
  async function head(url, skip, n) {
    var r = await fetch(url), size = +r.headers.get('content-length') || 0, rd = r.body.getReader(), ch = [], got = 0, seen = 0;
    while (got < n) { var x = await rd.read(); if (x.done) break; var v = x.value;
      if (seen < skip) { var cut = Math.min(skip - seen, v.length); seen += cut; v = v.subarray(cut); if (!v.length) continue; }
      ch.push(v); got += v.length; }
    try { rd.cancel(); } catch (e) {}
    var u = new Uint8Array(got), o = 0; ch.forEach(function (c) { u.set(c, o); o += c.length; });
    return { u: u, size: size };
  }
  async function load(t) {
    var url = t.fileUrl, info = { spec: null, size: 0 };
    try { var h = await head(url, 0, 262144), b = h.u; info.size = h.size;
      if (b[0] === 73 && b[1] === 68 && b[2] === 51) { var off = 10 + ((b[6] & 127) << 21 | (b[7] & 127) << 14 | (b[8] & 127) << 7 | (b[9] & 127));
        b = off + 4096 > b.length ? (await head(url, off, 16384)).u : b.subarray(off); }
      info.spec = parse(b); } catch (e) {}
    return cache[url] = info;
  }
  function render() {
    var t = null; try { var s = state.songs[state.activeTrackIndex]; if (state.sourceType === 'file' && s && s.isFile && s.fileUrl) t = s; } catch (e) {}
    if (!t) { spec.hidden = true; cur = ''; return; }
    var info = cache[t.fileUrl];
    if (!info) { if (cur !== t.fileUrl) { cur = t.fileUrl; load(t).then(render); } spec.hidden = true; return; }
    var s2 = info.spec || {}, a = main(), dur = a && isFinite(a.duration) ? a.duration : 0, parts = [];
    var f = s2.f || String(t.format || '').split(/[\s|·•]/)[0].toUpperCase(); if (f) parts.push(f);
    if (s2.sr) parts.push((s2.sr % 1000 ? (s2.sr / 1000).toFixed(1) : s2.sr / 1000) + ' kHz');
    if (s2.bits) parts.push(s2.bits + 'bit' + (s2.flt ? ' float' : ''));
    var br = s2.br || (info.size && dur ? info.size * 8 / dur / 1000 : 0); if (br) parts.push(Math.round(br) + ' kbps');
    var key = parts.join('|') + (s2.lossless && (s2.bits > 16 || s2.sr > 44100) ? 'HR' : '');
    if (spec.dataset.k !== key) {
      spec.dataset.k = key; spec.textContent = '';
      parts.forEach(function (p) { var e = document.createElement('span'); e.textContent = p; spec.appendChild(e); });
      if (/HR$/.test(key)) { var hr = document.createElement('span'); hr.className = 'hx-hr'; hr.textContent = 'HR'; spec.appendChild(hr); }
    }
    spec.hidden = !parts.length;
  }
  document.addEventListener('loadedmetadata', render, true);
  setInterval(function () { if (!document.hidden) render(); }, 1000);

  /* DAC name: saved name > browser-reported output label > prompt to name it */
  var DK = 'hx.dacName.v1', saved = '', auto = '';
  try { saved = localStorage.getItem(DK) || ''; } catch (e) {}
  var inp = null;
  function dacRender() {
    var n = saved || auto;
    chip.lastChild.textContent = n || T('ตั้งชื่อ DAC', 'Set DAC name', 'DAC名を設定');
    chip.classList.toggle('is-empty', !n); if (inp) inp.value = saved;
  }
  async function detect() {
    try { if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return '';
      var o = (await navigator.mediaDevices.enumerateDevices()).filter(function (d) { return d.kind === 'audiooutput' && d.label; });
      var p = o.find(function (d) { return d.deviceId !== 'default' && d.deviceId !== 'communications'; }) || o[0];
      auto = p ? p.label.replace(/^(default|communications)\s*-\s*/i, '') : ''; } catch (e) { auto = ''; }
    dacRender(); return auto;
  }
  window.hxSetDacName = function (n) { saved = String(n || '').slice(0, 40); try { saved ? localStorage.setItem(DK, saved) : localStorage.removeItem(DK); } catch (e) {} dacRender(); };
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', detect);
  dacRender(); detect();

  /* 3 · menu: playback tools (moved from the main screen) + DAC name */
  if (scroll) {
    var h1 = document.createElement('h3'); h1.className = 'np-menu-h'; h1.textContent = T('การเล่น', 'Playback', '再生');
    var tools = $('hx54-tools'), sec = document.createElement('div'); sec.className = 'np-menu-block';
    if (tools) sec.appendChild(tools);
    var h2 = document.createElement('h3'); h2.className = 'np-menu-h'; h2.textContent = T('ปลายทางเสียง (DAC)', 'Audio output (DAC)', '出力 (DAC)');
    var box = document.createElement('div'); box.className = 'np-menu-block';
    box.innerHTML = '<input id="hx55-dac-in" class="hx-dac-in" type="text" maxlength="40" autocomplete="off" spellcheck="false" placeholder="' + T('เช่น FiiO KA11, Qudelix 5K', 'e.g. FiiO KA11, Qudelix 5K', '例: FiiO KA11') + '" aria-label="' + T('ชื่อ DAC', 'DAC name', 'DAC名') + '">' +
      '<div class="np-pillrow" style="margin-top:8px"><button type="button" class="np-pill" id="hx55-dac-auto">' + T('ตรวจจับอัตโนมัติ', 'Auto-detect', '自動検出') + '</button><button type="button" class="np-pill" id="hx55-dac-save" aria-pressed="true">' + T('บันทึก', 'Save', '保存') + '</button></div>';
    [h1, sec, h2, box].reverse().forEach(function (n) { scroll.insertBefore(n, scroll.firstChild); });
    inp = $('hx55-dac-in'); inp.value = saved;
    $('hx55-dac-save').addEventListener('click', function () { window.hxSetDacName(inp.value.trim()); toast(saved ? T('บันทึกชื่อ DAC แล้ว', 'DAC name saved', 'DAC名を保存しました') : T('ล้างชื่อ DAC แล้ว', 'DAC name cleared', 'DAC名を消去しました')); });
    $('hx55-dac-auto').addEventListener('click', async function () {
      window.hxSetDacName(''); var n = await detect();
      toast(n ? T('พบอุปกรณ์: ', 'Found: ', '検出: ') + n : T('อ่านชื่ออุปกรณ์ไม่ได้ พิมพ์ชื่อเองได้เลย', 'Could not read the device name. Type it in.', 'デバイス名を取得できません。手入力してください'));
    });
  }
  chip.addEventListener('click', function () {
    if (menu && menu.classList.contains('hidden') && typeof window.toggleNowPlayingToolsMenu === 'function') window.toggleNowPlayingToolsMenu();
    setTimeout(function () { if (inp) { inp.scrollIntoView({ block: 'nearest' }); inp.focus(); } }, 140);
  });

  /* 4 · tap the cover: big lyrics view (small box otherwise) */
  var hasLyr = function () { return card && !card.classList.contains('hidden') && card.dataset.off !== '1'; };
  var rm = window.matchMedia && matchMedia('(prefers-reduced-motion:reduce)').matches;
  function lyx(on) {
    if (on === undefined) on = !dr.classList.contains('hx-lyx');
    if (on && !hasLyr()) { toast(T('ยังไม่มีเนื้อเพลง ค้นหาได้จากเมนู ⋮', 'No lyrics yet. Search from the ⋮ menu.', '歌詞がありません。⋮メニューから検索できます')); return; }
    var run = function () { dr.classList.toggle('hx-lyx', on); art.setAttribute('aria-expanded', String(on)); requestAnimationFrame(function () { mqAll(); var a = document.querySelector('#np-lyrics-body .is-active'); if (a && a.scrollIntoView) a.scrollIntoView({ block: 'center' }); }); };
    var named = [[art, 'hx-np-art'], [meta, 'hx-np-meta'], [card, 'hx-np-lyr']];
    if (document.startViewTransition && !rm) {
      named.forEach(function (p) { if (p[0]) p[0].style.viewTransitionName = p[1]; });
      var vt = document.startViewTransition(run), clr = function () { named.forEach(function (p) { if (p[0]) p[0].style.viewTransitionName = ''; }); };
      vt.finished.then(clr, clr);
    } else run();
  }
  art.setAttribute('role', 'button'); art.tabIndex = 0; art.setAttribute('aria-expanded', 'false');
  art.setAttribute('aria-label', T('แตะเพื่อขยายเนื้อเพลง', 'Tap to expand lyrics', 'タップして歌詞を拡大'));
  art.addEventListener('click', function () { lyx(); });
  art.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); lyx(); } });
  var head2 = card && card.querySelector('.np-lyrics-head');
  if (head2) {
    var b = document.createElement('button'); b.type = 'button'; b.className = 'hx-lyx-btn'; b.setAttribute('aria-label', T('ขยาย / ย่อเนื้อเพลง', 'Expand / collapse lyrics', '歌詞を拡大/縮小'));
    b.innerHTML = '<span class="mx">' + ico('<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/>') + '</span><span class="mn">' + ico('<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" x2="21" y1="10" y2="3"/><line x1="3" x2="10" y1="21" y2="14"/>') + '</span>';
    b.addEventListener('click', function () { lyx(); }); head2.appendChild(b);
  }
})();
