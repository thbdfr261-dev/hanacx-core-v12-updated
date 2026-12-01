// Node test: the web (AudioWorklet) Vocal Drive + Doubler in master-stage-worklet.js behave like the native ones (same maths, measured).
const fs = require('fs');
const src = fs.readFileSync(__dirname + '/../app/src/main/assets/js/audio/master-stage-worklet.js', 'utf8');
const raw = src.slice(src.indexOf('const SRC = `') + 13, src.indexOf('`;', src.indexOf('const SRC = `')));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const FS = 48000, db = x => 20 * Math.log10(Math.max(x, 1e-12));
function make(cfg) {
  const Cls = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', raw.replace(/\\\\/g, '\\') + '; return AuraMaster;')(
    class { constructor() { this.port = { postMessage() {}, onmessage: null }; } }, () => {}, FS);
  const w = new Cls(); w.port.onmessage({ data: Object.assign({ lim: 0, tp: 0, glue: 0, ex: 0, air: 0 }, cfg) }); return w;
}
function run(w, L, R) { const n = L.length, oL = new Float32Array(n), oR = new Float32Array(n);
  for (let p = 0; p < n; p += 128) { const m = Math.min(128, n - p); w.process([[L.subarray(p, p + m), R.subarray(p, p + m)]], [[oL.subarray(p, p + m), oR.subarray(p, p + m)]]); } return [oL, oR]; }
function amp(x, f, a, b) { let re = 0, im = 0; for (let n = a; n < b; n++) { const ph = 2 * Math.PI * f * n / FS; re += x[n] * Math.cos(ph); im -= x[n] * Math.sin(ph); } return 2 * Math.hypot(re, im) / (b - a); }
const tone = (f, a, n) => Float32Array.from({ length: n }, (_, i) => a * Math.sin(2 * Math.PI * f * i / FS));
const N = 96000;
let t = tone(1000, 0.25, N), [y] = run(make({ vd: 60, vw: 0 }), t, t);
let f1 = amp(y, 1000, 48000, N) / 0.25, h2 = amp(y, 2000, 48000, N) / 0.25, h3 = amp(y, 3000, 48000, N) / 0.25;
console.log(`   web Vocal Drive 60%: fundamental ${db(f1).toFixed(2)} dB, HD2 ${db(h2 / f1).toFixed(1)} dB, HD3 ${db(h3 / f1).toFixed(1)} dB`);
ok(Math.abs(db(f1)) < 0.5 && db(h3 / f1) > -26 && db(h3 / f1) < -10 && db(h2 / f1) < -100, 'web Vocal Drive: loudness-matched, odd harmonics (same numbers as native)');
[y] = run(make({ vd: 60, vw: 80 }), t, t); f1 = amp(y, 1000, 48000, N) / 0.25; h2 = amp(y, 2000, 48000, N) / 0.25;
ok(db(h2 / f1) > -30 && Math.abs(db(f1)) < 0.5, 'web Vocal Drive: warmth adds the 2nd harmonic');
t = tone(60, 0.3, N); [y] = run(make({ vd: 100 }), t, t);
ok(db(amp(y, 180, 48000, N) / amp(y, 60, 48000, N)) < -45, 'web Vocal Drive: 60 Hz bass stays clean');
t = tone(1000, 0.25, N); [y] = run(make({ vd: 0, da: 0 }), t, t); let md = 0; for (let i = 240; i < N; i++) md = Math.max(md, Math.abs(y[i] - t[i - 240]));   // the master stage has a fixed 5 ms (240-sample) lookahead
ok(md < 1e-6, 'web vocal tools: amounts 0 = untouched signal');
const z = new Float32Array(48000); z[24000] = 0.5; const w = make({ da: 100, dt: 22, dd: 0, ds: 100 }); run(w, new Float32Array(9600), new Float32Array(9600));
const [dl, dr] = run(w, z, z), [bl] = run(make({}), z, z); let pl = 0, pr = 0, ml = 0, mr = 0;
for (let n = 24001; n < 48000; n++) { const a = Math.abs(dl[n] - bl[n]), b = Math.abs(dr[n] - bl[n]); if (a > ml) { ml = a; pl = n - 24240; } if (b > mr) { mr = b; pr = n - 24240; } }   // wet = output minus the dry (delayed 240 samples) path
console.log(`   web Doubler 22 ms: left ${(pl / 48).toFixed(2)} ms, right ${(pr / 48).toFixed(2)} ms`);
ok(Math.abs(pl / 48 - 18.92) < 0.5 && Math.abs(pr / 48 - 25.08) < 0.5, 'web Doubler: voices at 0.86x / 1.14x of the time (18.9 / 25.1 ms)');
const sm = s => { t = tone(1000, 0.3, N); const [a, b] = run(make({ da: 100, ds: s }), t, t); let em = 0, es = 0; for (let n = 48000; n < N; n++) { const m = (a[n] + b[n]) / 2, d = (a[n] - b[n]) / 2; em += m * m; es += d * d; } return 10 * Math.log10(es / em + 1e-20); };
const s0 = sm(0), s1 = sm(100); console.log(`   web Doubler side/mid: spread 0 = ${s0.toFixed(1)} dB, 100% = ${s1.toFixed(1)} dB`);
ok(s0 < -100 && s1 > -14, 'web Doubler: spread 0 = mono double, 100 % = clearly stereo');
let fin = true; const w2 = make({ vd: 100, vw: 100, vm: 100, da: 100, dd: 100, dt: 50 }), nz = Float32Array.from({ length: 48000 }, () => Math.random() * 2 - 1);
const [q] = run(w2, nz, nz); for (const v of q) if (!isFinite(v) || Math.abs(v) > 6) fin = false; ok(fin, 'web vocal tools: full-scale noise at maximum settings stays finite');
console.log(fails ? fails + ' FAILED' : 'all vocal worklet tests passed'); process.exit(fails ? 1 : 0);
