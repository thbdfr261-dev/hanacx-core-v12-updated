/* · knob style picker in Settings > Theme & Appearance (saved on this device) */
(function () {
  'use strict';
  var KEY = 'hx.knobStyle.v1';
  var bt = function (th, en, ja) { return typeof bsT === 'function' ? bsT(th, en, ja) : th; };
  var STYLES = {
    alu: { n: ['อลูมิเนียม', 'Aluminum', 'アルミ'], v: {
      '--kb-in': '#2a2d33', '--kb-out': '#0b0c0e', '--kb-rim': 'rgba(255,255,255,.14)',
      '--kc-top': '#eef0f4', '--kc-mid': '#aab0ba', '--kc-bot': '#5c626d', '--kc-rim': 'rgba(255,255,255,.7)',
      '--kc-ring': 'rgba(20,24,30,.55)', '--kc-tex': '.5', '--kc-spec': '.22', '--kc-sheen': '.35', '--kn-ind': '#12141a' } },
    onyx: { n: ['ดำด้าน', 'Matte black', 'マットブラック'], v: {
      '--kb-in': '#1d1f23', '--kb-out': '#050506', '--kb-rim': 'rgba(255,255,255,.08)',
      '--kc-top': '#33353b', '--kc-mid': '#1a1b1f', '--kc-bot': '#0a0a0c', '--kc-rim': 'rgba(255,255,255,.16)',
      '--kc-ring': 'rgba(255,255,255,.06)', '--kc-tex': '1', '--kc-spec': '.06', '--kc-sheen': '.1' } },
    gold: { n: ['โกลด์', 'Champagne', 'シャンパン'], v: {
      '--kb-in': '#2b2417', '--kb-out': '#0c0a05', '--kb-rim': 'rgba(255,226,150,.2)',
      '--kc-top': '#f6e4b4', '--kc-mid': '#c9a557', '--kc-bot': '#6b5222', '--kc-rim': 'rgba(255,236,185,.7)',
      '--kc-ring': 'rgba(70,45,5,.5)', '--kc-tex': '.5', '--kc-spec': '.2', '--kc-sheen': '.3',
      '--kn-arc': '#f2c660', '--kn-ind': '#2b1d06' } },
    rose: { n: ['โรสโกลด์', 'Rose gold', 'ローズゴールド'], v: {
      '--kb-in': '#2e2123', '--kb-out': '#0d0809', '--kb-rim': 'rgba(255,200,184,.24)',
      '--kc-top': '#f8dcd2', '--kc-mid': '#d49b8d', '--kc-bot': '#7b4a43', '--kc-rim': 'rgba(255,228,218,.72)',
      '--kc-ring': 'rgba(86,38,32,.42)', '--kc-tex': '.45', '--kc-spec': '.2', '--kc-sheen': '.34',
      '--kc-knurl': '.6', '--kc-knurl-c': 'rgba(255,214,198,.55)',
      '--kn-arc': '#f2a999', '--kn-ind': '#3a1812' } },
    sapphire: { n: ['ไทเทเนียมแซฟไฟร์', 'Sapphire titanium', 'サファイアチタン'], v: {
      '--kb-in': '#1a2331', '--kb-out': '#05080e', '--kb-rim': 'rgba(150,196,255,.24)',
      '--kc-top': '#66789a', '--kc-mid': '#2b364b', '--kc-bot': '#0e1522', '--kc-rim': 'rgba(176,210,255,.42)',
      '--kc-ring': 'rgba(150,190,255,.14)', '--kc-tex': '.85', '--kc-spec': '.12', '--kc-sheen': '.2',
      '--kc-knurl': '.55', '--kc-knurl-c': 'rgba(150,196,255,.4)',
      '--kn-arc': '#5cb8ff', '--kn-ind': '#b6dcff' } },
    emerald: { n: ['มรกตนัวร์', 'Emerald noir', 'エメラルドノワール'], v: {
      '--kb-in': '#15251f', '--kb-out': '#040807', '--kb-rim': 'rgba(120,255,204,.2)',
      '--kc-top': '#33604f', '--kc-mid': '#12342a', '--kc-bot': '#05120d', '--kc-rim': 'rgba(150,255,212,.34)',
      '--kc-ring': 'rgba(120,255,204,.12)', '--kc-tex': '.9', '--kc-spec': '.1', '--kc-sheen': '.18',
      '--kc-knurl': '.55', '--kc-knurl-c': 'rgba(130,255,205,.38)',
      '--kn-arc': '#3fe3a2', '--kn-ind': '#b4f7d9' } }
  };
  var ORDER = ['alu', 'onyx', 'gold', 'rose', 'sapphire', 'emerald'];
  STYLES.alu.d = ['อลูมิเนียมขัดเงา ขอบสว่าง', 'Brushed aluminum, bright rim', 'ブラッシュドアルミ、明るいリム'];
  STYLES.onyx.d = ['ดำด้านนุ่ม ลายวงแหวนละเอียด', 'Soft matte black, fine rings', 'マットブラック、細かなリング'];
  STYLES.gold.d = ['แชมเปญโกลด์ โทนอุ่น', 'Warm champagne gold', '温かなシャンパンゴールド'];
  STYLES.rose.d = ['ทองชมพูหรู ขอบเฟือง', 'Warm rose gold, knurled rim', '上品なローズゴールド、ローレット縁'];
  STYLES.sapphire.d = ['ไทเทเนียมน้ำเงินเข้ม เรืองสีฟ้า', 'Deep blue titanium, ice-blue glow', '深いブルーチタン、アイスブルーの光'];
  STYLES.emerald.d = ['เขียวมรกตเข้ม เรืองสีเขียว', 'Dark emerald, green glow', 'ダークエメラルド、グリーンの光'];
  var VARS = {};
  ORDER.forEach(function (k) { if (STYLES[k].v) Object.keys(STYLES[k].v).forEach(function (n) { VARS[n] = 1; }); });

  var P = { style: 'onyx', glow: true };
  try { var sv = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (sv && STYLES[sv.style]) P.style = sv.style;
    if (sv && typeof sv.glow === 'boolean') P.glow = sv.glow; } catch (e) {}
  var save = function () { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (e) {} };

  function apply() {
    var root = document.documentElement, st = root.style, v = STYLES[P.style].v;
    Object.keys(VARS).forEach(function (n) { st.removeProperty(n); });
    if (v) Object.keys(v).forEach(function (n) { st.setProperty(n, v[n]); });
    root.setAttribute('data-knob', P.style);
    root.setAttribute('data-knob-glow', P.glow ? 'on' : 'off');
  }

  var polar = function (a, r) { var t = a * Math.PI / 180; return [50 + r * Math.sin(t), 50 - r * Math.cos(t)]; };
  function mini(id, sfx) {
    var g = 'km-' + id + (sfx || ''), w = function (a1, a2) {
      var p1 = polar(a1, 25), p2 = polar(a2, 25);
      return 'M50 50L' + p1[0] + ' ' + p1[1] + 'A25 25 0 0 1 ' + p2[0] + ' ' + p2[1] + 'Z'; };
    var rings = ''; for (var r = 5; r <= 23; r += 2) rings += '<circle cx="50" cy="50" r="' + r + '"/>';
    var fb = function (a, b) { return 'color-mix(in srgb,' + a + ',' + b + ')'; };
    var ringC = 'var(--kc-ring,' + fb('var(--text-primary) 10%', 'transparent') + ')';
    var own = STYLES[id].v || {}, vs = Object.keys(VARS).map(function (n) { return n + ':' + (own[n] !== undefined ? own[n] : 'initial'); }).join(';');
    return '<svg viewBox="0 0 100 100" aria-hidden="true" style="' + vs + '">' +
      '<defs><radialGradient id="' + g + 'b" cx="50%" cy="30%" r="80%"><stop offset="0" style="stop-color:var(--kb-in,' + fb('var(--text-primary) 9%', 'var(--bg-elevated)') + ')"/><stop offset="1" style="stop-color:var(--kb-out,' + fb('#000 50%', 'var(--bg-elevated)') + ')"/></radialGradient>' +
      '<linearGradient id="' + g + 'c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--kc-top,' + fb('var(--text-primary) 30%', 'var(--bg-elevated)') + ')"/><stop offset=".5" style="stop-color:var(--kc-mid,' + fb('var(--text-primary) 10%', 'var(--bg-elevated)') + ')"/><stop offset="1" style="stop-color:var(--kc-bot,' + fb('#000 35%', 'var(--bg-elevated)') + ')"/></linearGradient>' +
      '<radialGradient id="' + g + 's" cx="35%" cy="25%" r="75%"><stop offset="0" stop-color="#fff" style="stop-opacity:var(--kc-sheen,.22)"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>' +
      '<path d="M16 76A45 45 0 1 1 84 76" fill="none" stroke-width="4" stroke-linecap="round" style="stroke:' + fb('var(--text-primary) 14%', 'transparent') + '"/>' +
      '<path d="M50 5A45 45 0 0 1 84 76" fill="none" stroke-width="4" stroke-linecap="round" style="stroke:var(--kn-arc,var(--accent))"/>' +
      '<circle cx="50" cy="50" r="29" fill="url(#' + g + 'b)" style="stroke:var(--kb-rim,' + fb('var(--text-primary) 12%', 'transparent') + ')" stroke-width=".8"/>' +
      '<circle cx="50" cy="50" r="27" fill="none" stroke-width="2.6" stroke-dasharray=".6 1.1" style="stroke:var(--kc-knurl-c,#fff);opacity:var(--kc-knurl,0)"/>' +
      '<circle cx="50" cy="50" r="25" fill="url(#' + g + 'c)" style="stroke:var(--kc-rim,' + fb('var(--text-primary) 24%', 'transparent') + ')" stroke-width=".8"/>' +
      '<g fill="none" stroke-width=".35" style="stroke:' + ringC + ';opacity:var(--kc-tex,0)">' + rings + '</g>' +
      '<path d="' + w(-70, -28) + '" fill="#fff" style="opacity:var(--kc-spec,0)"/><path d="' + w(110, 152) + '" fill="#fff" style="opacity:var(--kc-spec,0)"/>' +
      '<circle cx="50" cy="50" r="25" fill="url(#' + g + 's)"/>' +
      '<line x1="50" y1="30.5" x2="50" y2="38.5" transform="rotate(40 50 50)" style="stroke:var(--kn-ind,var(--kn-arc,var(--accent)))" stroke-width="3.4" stroke-linecap="round"/></svg>';
  }

  function curName() { var n = STYLES[P.style].n; return bt(n[0], n[1], n[2]); }

  function card() {
    var opts = ORDER.map(function (id) {
      var st = STYLES[id];
      return '<button type="button" role="radio" class="hx-ks-opt" data-ks="' + id + '" aria-checked="' + (P.style === id) + '" onclick="hxKnobStyle(\'' + id + '\')">' +
        '<span class="hx-ks-chk" aria-hidden="true"><svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.3l2.3 2.3 4.7-5"/></svg></span>' +
        mini(id) + '<span class="hx-ks-name">' + bt(st.n[0], st.n[1], st.n[2]) + '</span><span class="hx-ks-desc">' + bt(st.d[0], st.d[1], st.d[2]) + '</span></button>';
    }).join('');
    return '<div class="aura-card p-5 flex flex-col gap-4" id="hx-knobstyle-card">' +
      '<div class="hx-ks-head"><div class="hx-ks-txt"><span class="hx-ks-title font-semibold">' + bt('สไตล์ปุ่มหมุน (Knob Style)', 'Knob style', 'ノブのスタイル') + '</span>' +
      '<span class="hx-ks-sub">' + bt('วัสดุของปุ่มใน Quick Lab: Bass, Vocal Clarity, Stereo Width, Room Mix', 'Material of the Quick Lab knobs: Bass, Vocal Clarity, Stereo Width, Room Mix', 'Quick Lab のノブ素材: Bass / Vocal Clarity / Stereo Width / Room Mix') + '</span></div>' +
      '<span class="hx-ks-cur">' + curName() + '</span></div>' +
      '<div class="hx-ks-grid" role="radiogroup">' + opts + '</div>' +
      '<div class="hx-ks-glowrow"><div class="min-w-0"><b>' + bt('แสงเรืองรอบปุ่ม', 'Knob glow', 'ノブの発光') + '</b><span>' + bt('แสงที่เส้นโค้งและตอนหมุนปุ่ม', 'Glow on the arc and while turning', '弧と操作中の発光') + '</span></div>' +
      '<button type="button" id="hx-ks-glow" role="switch" aria-checked="' + P.glow + '" aria-label="' + bt('แสงเรืองรอบปุ่ม', 'Knob glow', 'ノブの発光') + '" onclick="hxKnobGlow()" class="hx-sw"><i></i></button></div>' +
      '</div>';
  }

  // update in place: no renderApp => the Theme page keeps its scroll position
  window.hxKnobStyle = function (id) {
    if (!STYLES[id]) return;
    P.style = id; apply(); save();
    document.querySelectorAll('#hx-knobstyle-card .hx-ks-opt').forEach(function (b) { b.setAttribute('aria-checked', String(b.dataset.ks === id)); });
    var cur = document.querySelector('#hx-knobstyle-card .hx-ks-cur'); if (cur) cur.textContent = curName();
  };
  window.hxKnobGlow = function () {
    P.glow = !P.glow; apply(); save();
    var b = document.getElementById('hx-ks-glow'); if (b) b.setAttribute('aria-checked', String(P.glow));
  };

  var base = window.renderUiLookControls;
  window.renderUiLookControls = function () { return card() + (typeof base === 'function' ? base.apply(this, arguments) : ''); };
  apply();
})();
