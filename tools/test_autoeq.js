const A = require('../app/src/main/assets/autoeq.js');
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const txt = `Preamp: -6.1 dB
Filter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70
Filter 2: ON PK Fc 2.5 kHz Gain -3.2 dB Q 2.10
Filter 3: OFF PK Fc 500 Hz Gain 1 dB Q 1.00
Filter 4: ON HSC Fc 8000 Hz Gain 4 dB Q 0.70
Filter 5: ON NO Fc 6000 Hz
Filter 6: ON PK Fc 1000 Hz Gain 30 dB BW Oct 1.0
`;
const r = A.parse(txt);
ok(r.preamp === -6.1, 'preamp read');
ok(r.bands.length === 4, 'OFF and notch skipped (' + r.bands.length + ')');
ok(r.bands[0].type === 'lowshelf' && r.bands[0].fc === 105 && r.bands[0].gain === 5.5 && r.bands[0].q === 0.7, 'LSC -> lowshelf');
ok(r.bands[1].type === 'peaking' && r.bands[1].fc === 2500 && r.bands[1].gain === -3.2, 'kHz and negative gain');
ok(r.bands[2].type === 'highshelf', 'HSC -> highshelf');
ok(r.bands[3].gain === 18 && Math.abs(r.bands[3].q - 1.41) < 0.01, 'gain clamped, BW 1 oct -> Q 1.41');
ok(r.warnings.some(w => /notch/.test(w)) && r.warnings.some(w => /clamped/.test(w)), 'warnings reported');
const many = Array.from({ length: 40 }, (_, i) => `Filter ${i + 1}: ON PK Fc ${100 + i * 50} Hz Gain 1 dB Q 1`).join('\n');
ok(A.parse(many).bands.length === 32, 'capped at 32 bands');
ok(A.parse('GraphicEQ: 20 -3; 25 -2').bands.length === 0 && A.parse('hello').warnings.length === 1, 'garbage / GraphicEQ rejected');
ok(A.parse('Filter 1: ON PK Fc 1000 Hz Gain 2 dB Q 1').bands.length === 1 && A.parse('\uFEFFFilter 1: ON PK Fc 1000 Hz Gain 2 dB Q 1').bands.length === 1, 'single line + BOM');
process.exit(fails ? 1 : 0);
