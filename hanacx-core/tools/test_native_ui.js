// Node test for the pure part of assets/native-ui.js (Sound Lab -> native mapping, status text).
const N = require('../app/src/main/assets/native-ui.js');
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) fails++; };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

const base = { bypass: false, bass: 0, bassFreq: 85, mid: 0, treble: 0, mudCut: 0, clarity: 0, bassEnhance: 0, monitorGain: 0, loudnessMatch: true,
               limiterOn: true, limiterCeiling: -0.3, width: 100, eq10: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
let m = N.mapDsp(base);
ok(m.eq.length === 37, 'eq array = 32 PEQ slots + 5 tone bands (' + m.eq.length + ')');
ok(m.on === true && m.stereoOn === false && m.width === 1 && m.outputGain === 0 && m.inputGain === 0, 'flat settings -> neutral');
ok(m.limiterOn && m.limiterCeiling === -0.3, 'limiter fields carried');
ok(m.eq.slice(0, 10).every((b, i) => b.on && b.type === 1 && b.freq === [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000][i] && b.q === 1.4), 'no peqBands -> legacy eq10 at its fixed centres, Q 1.4');
ok(m.eq.slice(10, 32).every(b => b.on === false), 'unused PEQ slots are off');

m = N.mapDsp({ ...base, bass: 4, treble: 3, clarity: 2, bassEnhance: 100, mudCut: 3, mid: -1, bassFreq: 100 });
const t = m.eq.slice(32);
ok(near(t[0].gain, -3) && t[0].freq === 280 && t[0].q === 1.65, 'mud cut = peak 280 Hz Q1.65, gain -|mudCut|');
ok(near(t[1].gain, 4 + 3.5) && t[1].type === 2 && t[1].freq === 100 && near(t[1].q, Math.SQRT1_2), 'bass shelf = bass + enhance*3.5 dB, shelf Q 1/sqrt2');
ok(t[2].freq === 1000 && t[2].gain === -1 && t[2].q === 1.1, 'mid peak 1 kHz Q1.1');
ok(t[3].type === 3 && t[3].freq === 10000 && t[3].gain === 3, 'treble high shelf 10 kHz');
ok(t[4].freq === 2800 && t[4].gain === 2 && t[4].q === 1.25, 'clarity peak 2.8 kHz Q1.25');
ok(near(m.inputGain, -(4 * 0.35 + 3 * 0.25 + 2 * 0.25)), 'loudness match trim same as the web chain (' + m.inputGain.toFixed(3) + ' dB)');
ok(N.mapDsp({ ...base, bass: 40, treble: 40, clarity: 40 }).inputGain === -6, 'loudness trim capped at -6 dB');
ok(N.mapDsp({ ...base, bass: 4, loudnessMatch: false }).inputGain === 0, 'loudnessMatch off -> no trim');

m = N.mapDsp({ ...base, width: 150, monitorGain: -2 });
ok(m.stereoOn && near(m.width, 1.5) && m.outputGain === -2 && near(m.midDb, -10 * Math.log10(1.5)) && near(m.sideDb, m.midDb), 'width 150%: compensation goes to mid/side, outputGain is the pure monitor gain (works in bypass)');
ok(N.mapDsp({ ...base, bypass: true, monitorGain: -3 }).outputGain === -3, 'bypass keeps the monitor gain (native applies it outside the master gate)');
m = N.mapDsp({ ...base, width: 60 });
ok(m.stereoOn && near(m.width, 0.6) && m.outputGain === 0 && m.midDb === 0, 'narrowing: no normalisation (web wn = 1 for w <= 1)');

const peq = [{ enabled: true, type: 'lowshelf', fc: 100, gain: 3, q: 5 }, { enabled: false, type: 'peaking', fc: 1000, gain: 9, q: 1 },
             { enabled: true, type: 'highpass', fc: 30, gain: 0, q: 0.9 }, { enabled: true, type: 'peaking', fc: 5, gain: 40, q: 99 }, { enabled: true, type: 'bogus', fc: 1, gain: 1, q: 1 }];
m = N.mapDsp({ ...base, peqBands: peq, eq10: [9, 9, 9, 9, 9, 9, 9, 9, 9, 9] });
ok(m.eq[0].type === 2 && near(m.eq[0].q, Math.SQRT1_2), 'PEQ low shelf: type 2, Q forced to 1/sqrt2 (web shelves ignore Q)');
ok(m.eq[1].on === false, 'disabled PEQ band -> off');
ok(m.eq[2].type === 5 && m.eq[2].q === 0.9, 'PEQ high-pass keeps linear Q');
ok(m.eq[3].freq === 20 && m.eq[3].gain === 18 && m.eq[3].q === 18, 'PEQ values clamped like the web chain (20 Hz..20 kHz, +-18 dB, Q <= 18)');
ok(m.eq[4].on === false, 'unknown filter type -> off, never guessed');
ok(m.eq.slice(5, 32).every(b => b.on === false), 'peqBands present: legacy eq10 is ignored (the page disconnects it too)');

const many = Array.from({ length: 40 }, (_, i) => ({ enabled: true, type: 'peaking', fc: 100 + i * 10, gain: 1, q: 4 }));
m = N.mapDsp({ ...base, peqBands: many });
ok(m.eq.length === 37 && m.eq.slice(0, 32).every(b => b.on), 'PEQ capped at 32 slots (page limit is 32)');

ok(N.mapDsp({ ...base, bypass: true }).on === false && N.mapDsp({ ...base, autoBypassTriggered: true }).on === false, 'bypass / auto-bypass -> native DSP off');
ok(N.mapDsp({}).eq.length === 37 && N.mapDsp(null).on === true, 'missing / null settings never throw');
ok(N.mapDsp({ ...base, bass: NaN, width: Infinity }).eq[33].gain === 0, 'NaN/Infinity inputs fall back to defaults');
ok(JSON.stringify(N.mapDsp(base)).length < 6000, 'payload stays small (' + JSON.stringify(N.mapDsp(base)).length + ' bytes)');


// --- v3 mappings: de-esser, exciter, glue/multiband, crossfeed, bass-mono ---
m = N.mapDsp({ ...base, deEsserOn: true, deEsserThresh: -22, deEsserDepth: 4.5 });
ok(m.deEsserOn && m.deEsserThresh === -22 && m.deEsserDepth === 4.5, 'de-esser mapped');
ok(N.mapDsp({ ...base, deEsserOn: false, deEsserDepth: 4 }).deEsserOn === false && N.mapDsp({ ...base, deEsserOn: true, deEsserDepth: 0 }).deEsserOn === false, 'de-esser off / zero depth -> off');
m = N.mapDsp({ ...base, exciterAmount: 60, exFreq: 120, exWarmth: 50 });
ok(m.exciterOn && near(m.exciterAmount, 0.6) && m.exciterHz === 120 && near(m.exciterWarmth, 0.5), 'exciter amount/freq/warmth mapped (0..100 -> 0..1)');
ok(N.mapDsp(base).exciterOn === false && N.mapDsp(base).mbcOn === false, 'defaults: exciter and compressor off');
m = N.mapDsp({ ...base, mbAmount: 50, mbLow: 4, glueAmount: 40, glueMakeup: 3, glueMix: 60, glueSc: 120, glueAttack: 20, glueRelease: 300, mbX1: 160, mbX2: 3200, mbThresh: 6 });
ok(m.mbcOn && m.bands.length === 3 && m.xover1 === 160 && m.xover2 === 3200, 'multiband -> mbcOn with 3 bands + crossovers');
ok(m.bands[0].makeup === 4 && m.bands[1].makeup === 0 && m.bands.every(b => near(b.ratio, 2.5)) && near(m.bands[0].threshold, -15 - 5 + 6) && near(m.bands[2].threshold, -21 - 5 + 6),
   'multiband: web constants (ratio 1+0.03*amount, base thresholds -15/-17/-21 - 0.1*amount + shift), trims = makeup; glue no longer leaks into the bands');
ok(m.bands[0].attack === 25 && m.bands[1].attack === 10 && m.bands[2].attack === 3 && m.bands[0].release === 220 && m.bands[2].release === 80, 'multiband attack / release as in the web worklet');
ok(m.glueOn && m.glueAmount === 40 && near(m.glueMix, 0.6) && m.glueSc === 120 && m.glueAttack === 20 && m.glueRelease === 300 && m.glueMakeup === 3, 'glue -> its own native stage (amount, mix 0..1, sidechain Hz, attack, release, makeup)');
ok(N.mapDsp(base).glueOn === false && N.mapDsp({ ...base, glueAmount: 0.005 }).glueOn === false && N.mapDsp({ ...base, glueAmount: 30 }).glueOn && !N.mapDsp({ ...base, glueAmount: 30 }).mbcOn, 'glue alone: glue stage on, multiband stays off');
ok(N.mapDsp({ ...base, glueAmount: 30 }).glueMix === 1 && N.mapDsp({ ...base, glueAmount: 30 }).glueSc === 20, 'glue defaults: mix 100 %, sidechain 20 Hz');
ok(N.mapDsp({ ...base, mbLow: 2 }).mbcOn && !N.mapDsp({ ...base, mbAmount: 0.005 }).mbcOn, 'a band trim alone enables the multiband stage (web does too); a ~0 amount does not');
ok(N.mapDsp({ ...base, mbAmount: 50, mbThresh: 10 }).bands[0].threshold > N.mapDsp({ ...base, mbAmount: 50, mbThresh: -10 }).bands[0].threshold, 'threshold shift: + = higher threshold (less compression)');
m = N.mapDsp({ ...base, crossfeedOn: true, crossfeedLevelDb: 6, crossfeedFc: 650, crossfeedDelayUs: 280 });
ok(m.crossfeedOn && m.crossfeedDb === -6 && m.crossfeedHz === 650 && m.crossfeedUs === 280, 'crossfeed: page "dB down" level -> negative native dB');
ok(N.mapDsp(base).crossfeedOn === false, 'crossfeed off by default');
m = N.mapDsp({ ...base, bassMonoHz: 120 });
ok(m.stereoOn && m.bassMono === 120 && N.mapDsp({ ...base, bassMonoHz: 10 }).stereoOn === false, 'bass-mono enables the stereo stage from 20 Hz');

let L = N.statusLines({ mode: 'NATIVE', rate: 48000, srcRate: 44100, intBits: 0, bitPerfect: false, underruns: 0, srcBits: 16, lossless: true, srcChannels: 2 }, { bp: false, dither: 1 });
ok(/Kaiser/.test(L.join('|')) && /44100/.test(L.join('|')), 'status: in-app SRC is reported with both rates');
L = N.statusLines({ mode: 'NATIVE', rate: 96000, srcRate: 96000, intBits: 24, bitPerfect: true, underruns: 0, srcBits: 24, lossless: true, srcChannels: 2 }, { bp: true });
ok(/^BIT-PERFECT/.test(L[0]) && /ไม่มีการแปลงอัตราสุ่ม/.test(L.join('|')), 'status: bit-perfect badge only when the engine says so');
L = N.statusLines({ mode: 'NATIVE', rate: 48000, srcRate: 48000, intBits: 0, bitPerfect: false, srcBits: 24, depthTruncated: true, lossless: true }, { bp: true });
ok(!/^BIT-PERFECT/.test(L[0]) && /ขอ bit-perfect แต่ไม่ได้ผล/.test(L[0]) && /ไม่นับเป็น bit-perfect/.test(L.join('|')), 'status: requested-but-not-effective and truncated depth are called out');
ok(N.statusLines(null, {})[0].length > 0 && /หลุด/.test(N.statusLines({ mode: 'NATIVE', deviceLost: true }, {}).join('|')), 'status: idle and device-lost texts');
// Vocal tools (layout v5): Vocal Drive + Doubler
m = N.mapDsp(base);
ok(m.vocalSatOn === false && m.doublerOn === false && m.vocalDrive === 0 && m.doublerAmount === 0, 'vocal tools: defaults are off');
ok(m.vocalMix === 1 && m.vocalLow === 180 && m.vocalHigh === 6000 && m.doublerTime === 22 && near(m.doublerDepth, 0.5) && near(m.doublerSpread, 0.8), 'vocal tools: default band / mix / doubler shape');
m = N.mapDsp({ ...base, vocalDrive: 60, vocalWarmth: 40, vocalMix: 80, vocalLow: 220, vocalHigh: 7000, dblAmount: 35, dblTime: 26, dblDepth: 70, dblSpread: 90 });
ok(m.vocalSatOn && near(m.vocalDrive, 0.6) && near(m.vocalWarmth, 0.4) && near(m.vocalMix, 0.8) && m.vocalLow === 220 && m.vocalHigh === 7000, 'Vocal Drive: percentages -> 0..1, band edges carried');
ok(m.doublerOn && near(m.doublerAmount, 0.35) && m.doublerTime === 26 && near(m.doublerDepth, 0.7) && near(m.doublerSpread, 0.9), 'Doubler: percentages -> 0..1, time in ms');
m = N.mapDsp({ ...base, vocalDrive: 999, vocalWarmth: -5, vocalMix: 'x', vocalLow: 1, vocalHigh: 1e9, dblAmount: 500, dblTime: 1000, dblDepth: NaN, dblSpread: Infinity });
ok(m.vocalDrive === 1 && m.vocalWarmth === 0 && m.vocalMix === 1 && m.vocalLow === 100 && m.vocalHigh === 10000, 'Vocal Drive: out-of-range / non-numeric values are clamped or defaulted');
ok(m.doublerAmount === 1 && m.doublerTime === 50 && near(m.doublerDepth, 0.5) && near(m.doublerSpread, 0.8), 'Doubler: out-of-range / NaN values are clamped or defaulted');
ok(N.mapDsp({ ...base, vocalDrive: 0.3, dblAmount: 0.4 }).vocalSatOn === false && N.mapDsp({ ...base, vocalDrive: 0.3, dblAmount: 0.4 }).doublerOn === false, 'amounts <= 0.5 % keep the stage off (no idle CPU)');
ok(N.mapDsp({ ...base, bypass: true, vocalDrive: 80, dblAmount: 80 }).on === false, 'bypass switches the whole native chain off, vocal tools included');
console.log(fails ? fails + ' FAILED' : 'all native-ui tests passed'); process.exit(fails ? 1 : 0);
