/* · Now Playing tools: skip 10s, speed, sleep, Sound Lab shortcut, repeat-one. UI layer only. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var T = function (th, en, ja) { return typeof bsT === 'function' ? bsT(th, en, ja) : th; };
  var isStream = function () { return typeof state !== 'undefined' && state.sourceType === 'stream'; };
  var main = function () { return typeof hxAudio !== 'undefined' && hxAudio ? hxAudio.audioEl : null; };
  var els = function () {
    var l = []; if (typeof hxAudio !== 'undefined' && hxAudio) { l.push(hxAudio.audioEl, hxAudio.leadAudioEl); }
    return l.concat([].slice.call(document.querySelectorAll('audio'))).filter(function (e, i, a) { return e && a.indexOf(e) === i; });
  };
  var RATES = [0.75, 1, 1.25, 1.5, 2], ri = 1, rep = false, lastUser = 0;
  var ic = function (n) { return '<i data-lucide="' + n + '"></i>'; };

  var row = $('np-shuffle-btn') && $('np-shuffle-btn').parentElement;
  if (!row || $('hx54-tools')) return;

  /* tools strip above the transport row */
  var tools = document.createElement('div');
  tools.id = 'hx54-tools'; tools.className = 'hx-np-tools'; tools.setAttribute('role', 'toolbar');
  tools.setAttribute('aria-label', T('เครื่องมือเล่นเพลง', 'Playback tools', '再生ツール'));
  tools.innerHTML =
    '<button type="button" id="hx54-back"><span class="v">' + ic('rotate-ccw') + '</span><span class="l">' + T('ถอย 10 วิ', 'Back 10s', '10秒戻る') + '</span></button>' +
    '<button type="button" id="hx54-rate"><span class="v">1×</span><span class="l">' + T('ความเร็ว', 'Speed', '速度') + '</span></button>' +
    '<button type="button" id="hx54-sleep"><span class="v">OFF</span><span class="l">' + T('ตั้งเวลา', 'Sleep', 'スリープ') + '</span></button>' +
    '<button type="button" id="hx54-lab"><span class="v">' + ic('sliders-horizontal') + '</span><span class="l">Sound Lab</span></button>' +
    '<button type="button" id="hx54-fwd"><span class="v">' + ic('rotate-cw') + '</span><span class="l">' + T('ข้าม 10 วิ', 'Skip 10s', '10秒進む') + '</span></button>';
  row.parentElement.insertBefore(tools, row);

  /* repeat-one fills the empty slot at the right end of the transport row */
  var slot = row.lastElementChild, rb = document.createElement('button');
  rb.type = 'button'; rb.id = 'hx54-rep'; rb.setAttribute('aria-pressed', 'false');
  rb.title = rb.ariaLabel = T('วนเพลงนี้', 'Repeat this track', '1曲リピート');
  rb.className = 'np-glassbtn w-12 h-12 aura-ctrl aura-card flex items-center justify-center';
  rb.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg><b>1</b>';
  if (slot && slot.getAttribute('aria-hidden')) row.replaceChild(rb, slot); else row.appendChild(rb);
  if (window.lucide && lucide.createIcons) lucide.createIcons();

  function setRep(on) {
    rep = on; rb.setAttribute('aria-pressed', String(on));
    rb.classList.toggle('aura-accent-pill', on); rb.classList.toggle('aura-card', !on);
    els().forEach(function (a) { try { a.loop = on; } catch (e) {} });
    var m = on ? T('วนเพลงนี้: เปิด', 'Repeat one: on', '1曲リピート: オン') : T('วนเพลงนี้: ปิด', 'Repeat one: off', '1曲リピート: オフ');
    if (typeof showToast === 'function') showToast(m);
  }
  rb.addEventListener('click', function () { setRep(!rep); });

  /* automatic next-track calls are held back while repeat-one is on; the Next button still works */
  ['pointerdown', 'keydown'].forEach(function (ev) { document.addEventListener(ev, function () { lastUser = Date.now(); }, true); });
  var base = window.nextTrack;
  if (typeof base === 'function' && !base.__hx54) {
    var nt = function () {
      var a = main();
      if (rep && a && isFinite(a.duration) && a.duration - a.currentTime < 8 && Date.now() - lastUser > 700) return;
      return base.apply(this, arguments);
    };
    nt.__hx54 = 1; window.nextTrack = nt;
  }

  function skip(d) {
    var a = main(); if (!a || !isFinite(a.duration)) return;
    try { a.currentTime = Math.max(0, Math.min(a.duration, a.currentTime + d)); } catch (e) {}
  }
  $('hx54-back').addEventListener('click', function () { skip(-10); });
  $('hx54-fwd').addEventListener('click', function () { skip(10); });
  $('hx54-rate').addEventListener('click', function () { ri = (ri + 1) % RATES.length; refresh(); });
  $('hx54-sleep').addEventListener('click', function () { if (typeof window.cycleSleepTimer === 'function') window.cycleSleepTimer(); setTimeout(refresh, 60); });
  $('hx54-lab').addEventListener('click', function () { if (typeof window.runNowPlayingTool === 'function') window.runNowPlayingTool('audio'); });

  function refresh() {
    var st = isStream(), r = st ? 1 : RATES[ri];
    els().forEach(function (a) { try { if (a.playbackRate !== r) { a.defaultPlaybackRate = r; a.playbackRate = r; } a.preservesPitch = true; if (a.loop !== rep) a.loop = rep; } catch (e) {} });
    ['hx54-back', 'hx54-fwd', 'hx54-rate'].forEach(function (id) { $(id).disabled = st; });
    rb.disabled = st;
    var rt = $('hx54-rate'); rt.firstChild.textContent = (st ? 1 : RATES[ri]) + '×'; rt.classList.toggle('on', !st && RATES[ri] !== 1);
    var sl = $('np-sleep-label'), v = sl ? sl.textContent.replace(/^Sleep:\s*/i, '').trim() : 'OFF';
    var sb = $('hx54-sleep'); sb.firstChild.textContent = v || 'OFF'; sb.classList.toggle('on', !!v && v !== 'OFF');
  }
  document.addEventListener('loadedmetadata', refresh, true);
  setInterval(function () { if (!document.hidden) refresh(); }, 1000);
  refresh();

  /* cover colour -> glow on art, progress rail and play button */
  var img = $('np-cover-img'), dr = $('now-playing-drawer');
  function tint() {
    if (!img || !dr) return;
    try {
      if (window.hxCoverOn && !window.hxCoverOn()) { dr.style.removeProperty('--hx-cov'); return; }
      if (!img.getAttribute('src') || img.classList.contains('hidden') || !img.complete || !img.naturalWidth) { dr.style.removeProperty('--hx-cov'); return; }
      var c = document.createElement('canvas'); c.width = c.height = 8;
      var x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 8, 8);
      var d = x.getImageData(0, 0, 8, 8).data, r = 0, g = 0, b = 0, n = 0;
      for (var i = 0; i < d.length; i += 4) {
        var s = Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]), k = 1 + s / 32;
        r += d[i] * k; g += d[i + 1] * k; b += d[i + 2] * k; n += k;
      }
      dr.style.setProperty('--hx-cov', 'rgb(' + (r / n | 0) + ' ' + (g / n | 0) + ' ' + (b / n | 0) + ')');
    } catch (e) { dr.style.removeProperty('--hx-cov'); }
  }
  if (img) { img.addEventListener('load', tint); new MutationObserver(tint).observe(img, { attributes: true, attributeFilter: ['src', 'class'] }); window.addEventListener('hx-cov-change', tint); tint(); }
})();
