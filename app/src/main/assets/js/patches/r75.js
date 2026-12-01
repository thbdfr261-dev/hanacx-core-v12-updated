(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var drawer = $('now-playing-drawer'), box = drawer && drawer.querySelector('.hx-np-cover'); if (!box || box.querySelector('.hx-csl-g')) return;
  var tryF = function (f) { try { return f(); } catch (e) {} };
  var T = function (a, b, c) { return typeof bsT === 'function' ? bsT(a, b, c) : a; };
  var clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };
  var mq = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var li = function () { var l = window.__LANG || 'th'; return l === 'ja' ? 2 : l === 'en' ? 1 : 0; };

  /* ---------- catalogue: every style ships with its own tuned motion ---------- */
  var ic = function (p) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>'; };
  var STY = {
    picdisc: { n: ['แผ่นภาพ', 'Picture disc', 'ピクチャー盤'], i: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/><path d="M12 5a7 7 0 0 1 7 7"/>', fx: ['spin', 'shine', 'glow', 'tilt', 'pulse'], rpm: 33 },
    vinyl: { n: ['แผ่นดำคลาสสิก', 'Classic vinyl', 'クラシック盤'], i: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".6"/>', fx: ['spin', 'shine', 'arm', 'dust', 'glow', 'tilt'], rpm: 33 },
    cd: { n: ['ซีดีโฮโลแกรม', 'Holo CD', 'ホログラムCD'], i: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/><path d="M6 8a8 8 0 0 1 5-3M18 16a8 8 0 0 1-5 3"/>', fx: ['spin', 'shine', 'glow', 'tilt'], rpm: 45 },
    sleeve: { n: ['แผ่นเสียงในซอง', 'Record sleeve', 'スリーブ盤'], i: '<rect x="3" y="5" width="13" height="14" rx="1.5"/><circle cx="16" cy="12" r="5"/>', fx: ['spin', 'tilt', 'pulse'], rpm: 33 },
    polaroid: { n: ['โพลารอยด์', 'Polaroid', 'ポラロイド'], i: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><rect x="7" y="5" width="10" height="10" rx=".5"/>', fx: ['sway', 'tilt'] },
    gallery: { n: ['กรอบแกลเลอรี', 'Gallery frame', 'ギャラリー額'], i: '<rect x="3" y="3" width="18" height="18" rx="1"/><rect x="7" y="7" width="10" height="10"/>', fx: ['tilt'] },
    jewel: { n: ['กล่องซีดี', 'Jewel case', 'ジュエルケース'], i: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M7 4v16"/>', fx: ['tilt'] },
    crystal: { n: ['คริสตัลกระจก', 'Crystal glass', 'クリスタル'], i: '<path d="M7 4h10l4 5-9 11L3 9z"/><path d="M3 9h18"/>', fx: ['aurora', 'glow', 'tilt'] },
    holo: { n: ['การ์ดโฮโลฟอยล์', 'Holo foil', 'ホロ箔'], i: '<path d="M12 3l2.2 5.6L20 9l-4.5 3.8L17 19l-5-3-5 3 1.5-6.2L4 9l5.8-.4z"/>', fx: ['tilt'] },
    float3d: { n: ['การ์ดลอย 3D', 'Floating 3D', '3D浮遊カード'], i: '<path d="M5 8l7-4 7 4v8l-7 4-7-4z"/><path d="M5 8l7 4 7-4M12 12v8"/>', fx: ['shine', 'aurora', 'glow', 'tilt', 'pulse'] },
    neon: { n: ['แอมบิไลท์', 'Ambilight', 'アンビライト'], i: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8 12h8M12 8v8" opacity=".5"/>', fx: ['aurora', 'pulse', 'tilt'] },
    clean: { n: ['มินิมอลคลีน', 'Clean', 'クリーン'], i: '<rect x="4" y="4" width="16" height="16" rx="5"/><rect x="8" y="8" width="8" height="8" rx="2"/>', fx: ['tilt'] },
    poster: { n: ['โปสเตอร์', 'Poster', 'ポスター'], i: '<rect x="5" y="3" width="14" height="18" rx="1"/><rect x="7.5" y="5.5" width="9" height="9"/><path d="M7.5 18h9"/>', fx: ['tilt'] },
    arch: { n: ['โค้งอาร์ช', 'Arch', 'アーチ'], i: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 17V11a4 4 0 0 1 8 0v6z"/>', fx: ['tilt'] },
    stack: { n: ['การ์ดซ้อน', 'Stack', 'スタック'], i: '<rect x="6" y="8" width="12" height="12" rx="2.5"/><path d="M8.5 5h7M10.5 2.5h3"/>', fx: ['tilt'] },
    card: { n: ['ปกเดิม', 'Original', 'オリジナル'], i: '<rect x="4" y="4" width="16" height="16" rx="3"/>', fx: [] }
  };
  var ORDER = ['picdisc', 'vinyl', 'cd', 'sleeve', 'card', 'clean', 'poster', 'arch', 'stack', 'polaroid', 'gallery', 'crystal', 'holo', 'float3d', 'neon', 'jewel'];
  var AMP = { clean: .9, poster: .8, arch: .9, float3d: 1.25, holo: 1.3, crystal: 1.1, gallery: .8, jewel: .9 };
  var KEY = 'hx.cs', st = { style: 'picdisc', motion: 1, bg: 'none' };  /* no cover colour behind the disc until the user picks one */
  tryF(function () { var o = JSON.parse(localStorage.getItem(KEY) || 'null'); if (o) { if (STY[o.style]) st.style = o.style; if (o.motion === 0) st.motion = 0; if (typeof o.bg === 'string' && (o.bg === 'none' || (o.v === 79 && o.bg === 'auto') || /^#[0-9a-f]{6}$/i.test(o.bg))) st.bg = o.bg; } });
  var save = function () { tryF(function () { localStorage.setItem(KEY, JSON.stringify(Object.assign({ v: 79 }, st))); }); };
  var fxOn = function (k) { return STY[st.style].fx.indexOf(k) >= 0; };
  var calm = function () { return mq || !st.motion; };
  window.hxCoverMotionOn = function () { return !calm(); };  /* single source of truth for 'Motion' */
  var syncMo = function () { tryF(function () { document.documentElement.classList.toggle('hx-motion-off', calm()); }); }; syncMo();   /* lets CSS stop every spin when Motion is off */
  var TONE = { polaroid: 'light', gallery: 'light', clean: 'dark', poster: 'light', arch: 'light' };
  var BACK = { polaroid: 1, gallery: 1, jewel: 1, crystal: 1, clean: 1, poster: 1, arch: 1, stack: 1 };
  var hex2 = function (c) { return '#' + c.map(function (v) { return ('0' + clamp(Math.round(v), 0, 255).toString(16)).slice(-2); }).join(''); };
  var rgbOf = function (h) { return [1, 3, 5].map(function (i) { return parseInt(h.substr(i, 2), 16); }); };

  /* ---------- layers ---------- */
  [['g'], ['s'], ['o'], ['d'], ['l'], ['gl'], ['u'], ['r'], ['t'], ['h'], ['v'], ['w'], ['a', '<i></i>']].forEach(function (a) { var d = document.createElement('div'); d.className = 'hx-csl-' + a[0]; d.setAttribute('aria-hidden', 'true'); if (a[1]) d.innerHTML = a[1]; box.appendChild(d); });
  var q = function (k) { return box.querySelector('.hx-csl-' + k); }, label = q('l'), dust = q('d');

  /* ---------- palette from the cover ---------- */
  var pal = [[255, 90, 200], [90, 200, 255], [255, 200, 90]], palKey = '', tiny = document.createElement('canvas'); tiny.width = tiny.height = 24;
  var tctx = tiny.getContext('2d', { willReadFrequently: true });
  function hsv(r, g, b) { var mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, h = 0; if (d) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; } return [h, mx ? d / mx : 0, mx / 255]; }
  function fromHue(h, s, v) { var C = v * s, X = C * (1 - Math.abs((h / 60) % 2 - 1)), m = v - C, t = [[C, X, 0], [X, C, 0], [0, C, X], [0, X, C], [X, 0, C], [C, 0, X]][Math.floor(h / 60) % 6]; return [Math.round((t[0] + m) * 255), Math.round((t[1] + m) * 255), Math.round((t[2] + m) * 255)]; }
  function boost(c) { var h = hsv(c[0], c[1], c[2]); return fromHue(h[0], Math.max(h[1], .6), Math.max(h[2], .88)); }
  var rgb = function (p, a) { return 'rgb(' + p[0] + ' ' + p[1] + ' ' + p[2] + (a != null ? ' / ' + a : '') + ')'; };
  function palette() {
    var im = $('np-cover-img'), ok = im && im.getAttribute('src') && im.complete && im.naturalWidth && !im.classList.contains('hidden');
    var key = ok ? (im.currentSrc || im.src) : 'none';
    if (key === palKey) return; palKey = key;
    if (ok) {
      tryF(function () {
        var d = window.hxCoverPixels(im);
        if (!d) { label.style.backgroundImage = 'url("' + key + '")'; box.style.setProperty('--cs-img', 'url("' + key + '")'); throw 0; }
        var bk = [], i; for (i = 0; i < 12; i++) bk.push({ w: 0, r: 0, g: 0, b: 0 });
        for (i = 0; i < d.length; i += 4) { var hh = hsv(d[i], d[i + 1], d[i + 2]), w = hh[1] * hh[1] * hh[2] + .001; if (hh[2] < .18) continue; var b = bk[Math.floor(hh[0] / 30) % 12]; b.w += w; b.r += d[i] * w; b.g += d[i + 1] * w; b.b += d[i + 2] * w; }
        var ord = bk.map(function (b, k) { return { k: k, b: b }; }).filter(function (o) { return o.b.w > .02; }).sort(function (a, b) { return b.b.w - a.b.w; }), out = [];
        ord.forEach(function (o) { if (out.length < 3 && out.every(function (p) { var dk = Math.abs(p.k - o.k); return Math.min(dk, 12 - dk) >= 2; })) out.push(o); });
        var res = out.map(function (o) { return boost([o.b.r / o.b.w, o.b.g / o.b.w, o.b.b / o.b.w]); });
        if (!res.length) res.push([255, 90, 200]);
        var h0 = hsv(res[0][0], res[0][1], res[0][2])[0]; while (res.length < 3) res.push(fromHue((h0 + 50 * res.length) % 360, .75, .95));
        pal = res;
        label.style.backgroundImage = 'url("' + key + '")'; box.style.setProperty('--cs-img', 'url("' + key + '")');
      });
    } else { var h1 = 320, cv = tryF(function () { return getComputedStyle(drawer).getPropertyValue('--hx-cov').trim(); }); label.style.backgroundImage = 'none'; box.style.setProperty('--cs-img', 'none'); pal = [fromHue(h1, .7, .95), fromHue((h1 + 60) % 360, .7, .95), fromHue((h1 + 300) % 360, .7, .95)]; }
    box.style.setProperty('--cs-c0', rgb(pal[0])); box.style.setProperty('--cs-c1', rgb(pal[1])); box.style.setProperty('--cs-c2', rgb(pal[2]));
    box.style.setProperty('--cs-g1', rgb(pal[0], .6)); box.style.setProperty('--cs-g2', rgb(pal[1], .55)); applyBg();
  }
  var imEl = $('np-cover-img'); if (imEl) { imEl.addEventListener('load', function () { palKey = ''; palette(); }); new MutationObserver(function () { palKey = ''; palette(); }).observe(imEl, { attributes: true, attributeFilter: ['src', 'class'] }); }

  /* ---------- motion ---------- */
  var ang = 0, vel = 0, last = 0, raf = 0, tx = 0, ty = 0, sx = 0, sy = 0, bass = 0, aang = 0, hover = false, gxv = null, gyv = null;
  var playing = function () { return drawer.getAttribute('data-playing') === 'true'; };
  function bassNow() { var f = tryF(function () { return hxAudio.postFft; }); if (!f || !f.length || !playing()) return 0; var s = 0; for (var i = 1; i < 7; i++) s += f[i]; return Math.pow(s / 6 / 255, 1.4); }
  var isDisc = function () { return st.style === 'picdisc' || st.style === 'vinyl' || st.style === 'cd'; };
  function frame(now) {
    raf = 0; if (st.style === 'card' || drawer.classList.contains('hidden')) return;
    var dt = Math.min(48, now - (last || now)); last = now;
    var pl = playing(), cm = calm(), A = AMP[st.style] || 1, hb = window.hxBeat || { bass: 0, kick: 0 };
    var ro = typeof window.hxReactOn === 'function' ? window.hxReactOn() : true;
    var Ik = clamp((typeof window.hxPulseInten === 'function' ? window.hxPulseInten() : .7) / .7, 0, 1.6);
    var live = ro && pl && !cm, kk = live ? hb.kick : 0, b = live ? Math.max(hb.bass, hb.kick) : 0;
    bass += (b - bass) * (b > bass ? .6 : .18);
    var top = fxOn('spin') && pl && !cm ? 360 / 60000 * (STY[st.style].rpm || 33) : 0;
    vel += (top - vel) * (1 - Math.exp(-dt / (top ? 650 : 1100))); ang = (ang + vel * dt) % 360;
    var spin = 'rotate(' + ang.toFixed(2) + 'deg)', disc = isDisc(), vv = q('v');
    [$('np-cover-img'), $('np-cover-fallback'), label, dust].forEach(function (e) { if (e) e.style.transform = disc ? spin : ''; });
    if (vv) vv.style.transform = st.style === 'sleeve' ? spin : '';
    var tilt = fxOn('tilt') && !cm, sway = fxOn('sway') && !cm;
    var wx = hover ? tx : gxv != null ? gxv : pl ? Math.sin(now / 2600) * .5 : 0, wy = hover ? ty : gyv != null ? gyv : pl ? Math.cos(now / 3300) * .4 : 0;
    if (cm && !pl) { /* motion off: let everything settle, then stop the loop entirely */ }
    sx += ((tilt ? wx : 0) - sx) * .08; sy += ((tilt ? wy : 0) - sy) * .08;
    var pu = fxOn('pulse') && !cm && ro, gl = (pu || fxOn('glow')) && !cm && ro, ps = pu ? (bass * .028 + kk * .03) * A * Ik : 0;
    box.style.setProperty('--cs-ry', (sx * 11 * A).toFixed(2) + 'deg'); box.style.setProperty('--cs-rx', (-sy * 9 * A).toFixed(2) + 'deg');
    box.style.setProperty('--cs-fy', ((sway || tilt) && pl ? Math.sin(now / 1700) * -4 : 0).toFixed(2) + 'px');
    box.style.setProperty('--cs-rot', (st.style === 'polaroid' ? -2.5 + (sway && pl ? Math.sin(now / 2400) * 1.4 : 0) : 0).toFixed(2) + 'deg');
    box.style.setProperty('--cs-s', (1 + ps).toFixed(4));
    box.style.setProperty('--cs-b', clamp(.2 + (cm || !pl ? 0 : .12 * Math.sin(now / 1600)) + (gl ? (bass * .75 + kk * .45) * A * Ik : 0), 0, 1.2).toFixed(3));
    box.style.setProperty('--hd-a', (-28 + sx * 34 + sy * 14 + (cm || !pl ? 0 : Math.sin(now / 5200) * 7)).toFixed(1) + 'deg');
    box.style.setProperty('--cs-gx', (50 + sx * 45).toFixed(1) + '%'); box.style.setProperty('--cs-gy', (35 + sy * 40).toFixed(1) + '%');
    box.style.setProperty('--cs-px', (sx * -7).toFixed(1) + 'px'); box.style.setProperty('--cs-py', (sy * -7).toFixed(1) + 'px');
    if (!cm && pl) aang += dt * .05; box.style.setProperty('--cs-ang', (aang % 360).toFixed(1) + 'deg');
    box.style.setProperty('--cs-arm', (pl ? 21 : 3) + 'deg');
    var idleNow = (cm || !pl) && !hover;   /* motion off or music paused: let it settle, then stop the loop completely */
    if (!idleNow) settled = 0;
    else if ((Math.abs(vel) < .0005 && Math.abs(sx) < .002 && Math.abs(sy) < .002 && Math.abs(bass) < .01) || settled++ > 90) { settled = 0; return; }
    raf = requestAnimationFrame(frame);
  }
  var settled = 0;
  function kick() { if (!raf && st.style !== 'card' && !drawer.classList.contains('hidden')) { last = 0; raf = requestAnimationFrame(frame); } }
  new MutationObserver(kick).observe(drawer, { attributes: true, attributeFilter: ['class', 'data-playing'] });
  box.addEventListener('pointermove', function (e) { var r = box.getBoundingClientRect(); tx = clamp((e.clientX - r.left) / r.width * 2 - 1, -1, 1); ty = clamp((e.clientY - r.top) / r.height * 2 - 1, -1, 1); hover = true; kick(); });
  box.addEventListener('pointerleave', function () { hover = false; settled = 0; kick(); });
  window.addEventListener('deviceorientation', function (e) { if (e.gamma != null) { gxv = clamp(e.gamma / 30, -1, 1); gyv = clamp((e.beta - 45) / 30, -1, 1); kick(); } }, { passive: true });

  function apply() {
    var cl = box.className.split(/\s+/).filter(function (c) { return !/^hx-cs(-|$)/.test(c) && !/^fx-/.test(c); });
    if (st.style !== 'card') { cl.push('hx-cs', 'hx-cs-' + st.style); STY[st.style].fx.forEach(function (k) { cl.push('fx-' + k); }); }
    box.className = cl.join(' ');
    if (st.style === 'card') { box.removeAttribute('style'); [$('np-cover-img'), $('np-cover-fallback'), label, dust, q('v')].forEach(function (e) { if (e) e.style.transform = ''; }); }
    save(); palKey = ''; palette(); syncUI(); kick();
  }

  /* ---------- controls: 3 tabs + style grid + background colour + motion ---------- */
  function applyBg() {
    var light = TONE[st.style] === 'light', col;
    if (st.bg === 'none') col = light ? [236, 235, 231] : [17, 17, 19];
    else if (st.bg === 'auto') { var h = hsv(pal[0][0], pal[0][1], pal[0][2])[0]; col = light ? fromHue(h, .12, .93) : fromHue(h, .42, .2); } else col = rgbOf(st.bg);
    var lum = .299 * col[0] + .587 * col[1] + .114 * col[2];
    box.style.setProperty('--cs-bg', hex2(col)); box.style.setProperty('--cs-ink', lum > 140 ? '#15130f' : '#f5f2ea');
    if (st.bg === 'none') { box.style.setProperty('--cs-g1', 'transparent'); box.style.setProperty('--cs-g2', 'transparent'); }
    else if (st.bg !== 'auto' && !BACK[st.style]) { var g = boost(col); box.style.setProperty('--cs-g1', rgb(g, .6)); box.style.setProperty('--cs-g2', rgb(g, .55)); }
  }
  var sec = document.createElement('div'); sec.id = 'hx-cs-sec'; sec.className = 'np-menu-block hx-cs-ctl'; sec.setAttribute('data-hx-key', 'cover');
  var scroll = document.querySelector('#np-tools-menu .np-menu-scroll');
  var GRP = [['rec', 'แผ่นเสียง', 'Records', 'レコード', ['picdisc', 'vinyl', 'cd', 'sleeve']], ['min', 'มินิมอล', 'Minimal', 'ミニマル', ['card', 'clean', 'poster', 'arch', 'stack', 'polaroid']], ['pre', 'พรีเมียม', 'Premium', 'プレミアム', ['gallery', 'crystal', 'holo', 'float3d', 'neon', 'jewel']]];
  var SW = ['#f1ece1', '#d9c6a5', '#e8d2cd', '#c8d4e3', '#1a1b1f', '#0f1b30', '#12281f', '#2b1318'];
  var styBtns = {}, segBtns = [], dots = {}, tab = 0, gridEl, bgRow, bgVal, custom, moBtn, lang = -1;
  function el(tg, cls, html) { var e = document.createElement(tg); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function groupOf(k) { for (var i = 0; i < GRP.length; i++) if (GRP[i][4].indexOf(k) >= 0) return i; return 0; }
  function fillGrid() {
    var L = li(); gridEl.innerHTML = ''; styBtns = {};
    GRP[tab][4].forEach(function (k) { var b = el('button', 'np-pill', ic(STY[k].i) + '<span>' + STY[k].n[L] + '</span>'); b.type = 'button'; b.addEventListener('click', function (e) { e.stopPropagation(); st.style = k; apply(); }); styBtns[k] = b; gridEl.appendChild(b); });
  }
  function setBg(v) { st.bg = v; save(); palKey = ''; palette(); syncUI(); }
  function randomBg() {
    var h = Math.random() * 360, light = Math.random() < .5;
    setBg(hex2(light ? fromHue(h, .1 + Math.random() * .12, .9 + Math.random() * .06) : fromHue(h, .3 + Math.random() * .25, .16 + Math.random() * .1)));
  }
  function buildCtl() {
    var L = li(); lang = L; sec.innerHTML = ''; tab = groupOf(st.style); segBtns = []; dots = {};
    sec.appendChild(el('div', 'np-field-head sub', T('สไตล์ปกอัลบั้ม', 'Cover style', 'ジャケットスタイル')));
    var seg = el('div', 'hx-seg'); GRP.forEach(function (g, i) { var b = el('button', '', g[1 + L]); b.type = 'button'; b.addEventListener('click', function (e) { e.stopPropagation(); tab = i; fillGrid(); syncUI(); }); segBtns.push(b); seg.appendChild(b); }); sec.appendChild(seg);
    gridEl = el('div', 'hx-grid'); sec.appendChild(gridEl); fillGrid();
    bgRow = el('div', ''); var hd = el('div', 'np-field-head sub hx-bg-h', '<span>' + T('สีพื้นหลัง', 'Background', '背景色') + '</span><span></span>'); bgVal = hd.lastChild; bgRow.appendChild(hd);
    var sw = el('div', 'hx-sw');
    var nn = el('button', 'hx-none'); nn.type = 'button'; nn.setAttribute('aria-label', T('ไม่มีสี', 'None', 'なし')); nn.addEventListener('click', function (e) { e.stopPropagation(); setBg('none'); }); dots.none = nn; sw.appendChild(nn);
    var au = el('button', 'hx-auto'); au.type = 'button'; au.setAttribute('aria-label', T('อัตโนมัติ', 'Auto', '自動')); au.addEventListener('click', function (e) { e.stopPropagation(); setBg('auto'); }); dots.auto = au; sw.appendChild(au);
    var rn = el('button', 'hx-rnd', ic('<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>')); rn.type = 'button'; rn.setAttribute('aria-label', T('สุ่มสี', 'Random', 'ランダム')); rn.addEventListener('click', function (e) { e.stopPropagation(); randomBg(); }); sw.appendChild(rn);
    SW.forEach(function (h) { var d = el('button', ''); d.type = 'button'; d.style.background = h; d.setAttribute('aria-label', h); d.addEventListener('click', function (e) { e.stopPropagation(); setBg(h); }); dots[h] = d; sw.appendChild(d); });
    custom = el('button', ''); custom.type = 'button'; custom.hidden = true; sw.appendChild(custom);
    bgRow.appendChild(sw); sec.appendChild(bgRow);
    moBtn = el('button', 'np-row hx-mo', '<span class="np-row-tx"><span class="np-row-t">' + T('เคลื่อนไหว', 'Motion', 'モーション') + '</span><span class="np-row-s">' + T('หมุน เอียง เต้นตามเบส', 'Spin, tilt, bass pulse', '回転・チルト') + '</span></span><span class="np-switch" aria-hidden="true"></span>');
    moBtn.type = 'button'; moBtn.setAttribute('role', 'switch'); moBtn.addEventListener('click', function (e) { e.stopPropagation(); st.motion = st.motion ? 0 : 1; save(); settled = 0; if (!st.motion) { vel = 0; sx = 0; sy = 0; bass = 0; } syncMo(); syncUI(); kick(); }); sec.appendChild(moBtn);
    syncUI();
  }
  function syncUI() {
    if (!moBtn) return; var isCard = st.style === 'card', inList = SW.indexOf(st.bg) >= 0;
    segBtns.forEach(function (b, i) { b.setAttribute('aria-pressed', i === tab ? 'true' : 'false'); });
    Object.keys(styBtns).forEach(function (k) { styBtns[k].setAttribute('aria-pressed', k === st.style ? 'true' : 'false'); });
    Object.keys(dots).forEach(function (k) { dots[k].setAttribute('aria-pressed', st.bg === k ? 'true' : 'false'); });
    custom.hidden = st.bg === 'auto' || st.bg === 'none' || inList; if (!custom.hidden) { custom.style.background = st.bg; custom.setAttribute('aria-pressed', 'true'); }
    bgVal.textContent = st.bg === 'none' ? T('ไม่มีสี', 'None', 'なし') : st.bg === 'auto' ? T('อัตโนมัติ (ตามปก)', 'Auto (from cover)', '自動（ジャケット）') : st.bg.toUpperCase();
    bgRow.hidden = isCard; moBtn.hidden = isCard; moBtn.setAttribute('aria-checked', st.motion ? 'true' : 'false');
  }
  setInterval(function () { if (li() !== lang) buildCtl(); }, 1200);

  /* ---------- 3-dot menu → drill-in pages ---------- */
  var root = null, pages = {}, order = [];
  var KEYS = [[/เนื้อเพลง|lyric|歌詞/i, 'lyrics'], [/รูปปก|cover|ジャケット|artwork|ปกอัลบั้ม/i, 'cover'], [/ความโปร่งใส|transparen|透明/i, 'glass'], [/ปลายทางเสียง|dac|出力/i, 'dac'], [/การเล่น|playback|再生/i, 'playback'], [/^เพลง$|^songs?$|^曲$|^music$/i, 'songs'], [/อื่นๆ|other|その他/i, 'other']];
  var META = {
    songs: [ic('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>'), ['เพิ่มเพลง สแกนโฟลเดอร์', 'Add songs, scan folders', '曲を追加']],
    lyrics: [ic('<path d="M4 6h16M7 12h10M4 18h16"/>'), ['แสดง ไฟล์ ค้นหาออนไลน์', 'Show, files, online search', '表示・ファイル・検索']],
    cover: [ic('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M12 5a7 7 0 0 1 7 7"/>'), ['16 สไตล์ และสีพื้นหลัง', '16 styles & background', '16スタイル・背景']],
    glass: [ic('<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M4 12h16" opacity=".5"/>'), ['ความโปร่งใส ภาพเบลอ', 'Transparency & blur', '透明度・ぼかし']],
    playback: [ic('<polygon points="6 4 20 12 6 20"/>'), ['เครื่องมือการเล่น', 'Playback tools', '再生ツール']],
    dac: [ic('<path d="M3 14v-2a9 9 0 0 1 18 0v2"/><rect x="3" y="14" width="4" height="6" rx="1"/><rect x="17" y="14" width="4" height="6" rx="1"/>'), ['ชื่ออุปกรณ์เสียง', 'Audio device name', 'デバイス名']],
    other: [ic('<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>'), ['Sleep, Sound Lab, การแสดงผล', 'Sleep, Sound Lab, display', 'スリープなど']]
  };
  var keyOf = function (t) { t = (t || '').trim(); for (var i = 0; i < KEYS.length; i++) if (KEYS[i][0].test(t)) return KEYS[i][1]; return t; };
  var chev = ic('<path d="M9 6l6 6-6 6"/>').replace('<svg', '<svg class="hx-mn-chev"');
  function page(k, title) {
    if (pages[k]) return pages[k];
    var meta = META[k] || [ic('<circle cx="12" cy="12" r="8"/>'), ['', '', '']];
    var p = el('div', 'hx-mn-page'); p.hidden = true;
    var back = el('button', 'hx-mn-back', ic('<path d="M15 6l-6 6 6 6"/>') + '<span></span>'); back.type = 'button'; back.querySelector('span').textContent = title; back.addEventListener('click', function (e) { e.stopPropagation(); home(); });
    p.appendChild(back); var body = el('div', ''); p.appendChild(body);
    var row = el('button', 'np-row hx-mn-row', '<span class="np-row-ic">' + meta[0] + '</span><span class="np-row-tx"><span class="np-row-t"></span><span class="np-row-s"></span></span>' + chev); row.type = 'button';
    row.querySelector('.np-row-t').textContent = title; row.querySelector('.np-row-s').textContent = meta[1][li()] || '';
    row.addEventListener('click', function (e) { e.stopPropagation(); show(k); });
    pages[k] = { el: p, body: body, row: row, n: 0 }; order.push(k);
    if (k === 'cover') root.insertBefore(row, root.firstChild); else root.appendChild(row);
    scroll.appendChild(p); return pages[k];
  }
  function show(k) { root.hidden = true; Object.keys(pages).forEach(function (x) { pages[x].el.hidden = x !== k; }); scroll.scrollTop = 0; }
  function home() { root.hidden = false; Object.keys(pages).forEach(function (x) { pages[x].el.hidden = true; }); scroll.scrollTop = 0; }
  function regroup() {
    if (!scroll) return;
    if (!root) { root = el('div', 'hx-mn-root'); scroll.insertBefore(root, scroll.firstChild); }
    var kids = [].slice.call(scroll.children).filter(function (n) { return n !== root && !n.classList.contains('hx-mn-page'); }), cur = null;
    kids.forEach(function (n) {
      if (n.matches && n.matches('h3.np-menu-h')) { var k = keyOf(n.textContent); cur = page(k, n.textContent.trim()); n.classList.toggle('hx-mn-h', cur.n === 0); cur.n++; cur.body.appendChild(n); }
      else if (n.getAttribute && n.getAttribute('data-hx-key')) { cur = page(n.getAttribute('data-hx-key'), T('ปกอัลบั้ม', 'Album cover', 'ジャケット')); cur.body.insertBefore(n, cur.body.firstChild); }
      else { if (!cur) cur = page('other', T('อื่นๆ', 'Other', 'その他')); cur.body.appendChild(n); }
    });
  }
  var menu = $('np-tools-menu');
  if (scroll) {
    scroll.insertBefore(sec, scroll.firstChild); buildCtl();
    setTimeout(regroup, 500); setTimeout(regroup, 2500); setTimeout(regroup, 6000);
    if (menu) new MutationObserver(function () { if (menu.classList.contains('hidden') && root) home(); }).observe(menu, { attributes: true, attributeFilter: ['class'] });
  }
  apply(false); box.addEventListener('click', function () { }, { passive: true });
  window.hxCover = { state: st, apply: apply, refresh: function () { palKey = ''; palette(); } };
  window.addEventListener('hx-cover-ready', function () { palKey = ''; palette(); });
})();
