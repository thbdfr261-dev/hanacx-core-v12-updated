// HANAC-X — AutoEq / Equalizer APO "ParametricEQ.txt" import (pure parser + small page glue).
// Parses lines such as:  "Preamp: -6.2 dB"  /  "Filter 1: ON PK Fc 31 Hz Gain 5.7 dB Q 1.00"
// Output bands use the Sound Lab True-PEQ shape: { id, enabled, type, fc, gain, q }.
(function (root) {
  'use strict';
  var MAX_BANDS = 32, GAIN_LIM = 18;
  var TYPES = { PK: 'peaking', PEQ: 'peaking', LS: 'lowshelf', LSC: 'lowshelf', HS: 'highshelf', HSC: 'highshelf',
                LP: 'lowpass', LPQ: 'lowpass', HP: 'highpass', HPQ: 'highpass' };
  var UNSUPPORTED = { NO: 'notch', BP: 'band-pass', AP: 'all-pass' };

  function qFromBw(bw) { var x = Math.pow(2, bw); return Math.sqrt(x) / (x - 1); }          // octave bandwidth -> Q
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function r2(v) { return Math.round(v * 100) / 100; }

  // parse(text) -> { preamp: dB|null, bands: [...], warnings: [string] }
  function parse(text) {
    var out = { preamp: null, bands: [], warnings: [] };
    var lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/), i, m;
    if (/^\s*GraphicEQ\s*:/im.test(text)) { out.warnings.push('GraphicEQ format is not supported; use the ParametricEQ.txt file'); return out; }
    for (i = 0; i < lines.length; i++) {
      var ln = lines[i].trim();
      if (!ln) continue;
      if ((m = /^Preamp\s*:\s*([-+]?\d*\.?\d+)\s*dB/i.exec(ln))) { out.preamp = parseFloat(m[1]); continue; }
      if (!/^Filter\b/i.test(ln)) continue;
      m = /^Filter\s*\d*\s*:\s*(ON|OFF)\s+([A-Z]+)\b(.*)$/i.exec(ln);
      if (!m) { out.warnings.push('line ' + (i + 1) + ': unreadable filter'); continue; }
      if (m[1].toUpperCase() === 'OFF') continue;
      var code = m[2].toUpperCase(), rest = m[3];
      if (UNSUPPORTED[code]) { out.warnings.push('line ' + (i + 1) + ': ' + UNSUPPORTED[code] + ' filter skipped'); continue; }
      var type = TYPES[code];
      if (!type) { out.warnings.push('line ' + (i + 1) + ': unknown filter type ' + code); continue; }
      var fc = /Fc\s+([-+]?\d*\.?\d+)\s*(k?)Hz/i.exec(rest);
      if (!fc) { out.warnings.push('line ' + (i + 1) + ': no frequency'); continue; }
      var f = parseFloat(fc[1]) * (fc[2] ? 1000 : 1);
      var g = /Gain\s+([-+]?\d*\.?\d+)\s*dB/i.exec(rest);
      var q = /\bQ\s+(\d*\.?\d+)/i.exec(rest), bw = /BW\s*Oct\s+(\d*\.?\d+)/i.exec(rest);
      var qv = q ? parseFloat(q[1]) : (bw ? qFromBw(parseFloat(bw[1])) : (type === 'peaking' ? 1.41 : Math.SQRT1_2));
      var gain = g ? parseFloat(g[1]) : 0;
      if (!(f > 0) || !isFinite(qv) || !isFinite(gain)) { out.warnings.push('line ' + (i + 1) + ': bad numbers'); continue; }
      if (Math.abs(gain) > GAIN_LIM) out.warnings.push('line ' + (i + 1) + ': gain clamped to ±' + GAIN_LIM + ' dB');
      if (out.bands.length >= MAX_BANDS) { out.warnings.push('more than ' + MAX_BANDS + ' filters: the rest were ignored'); break; }
      out.bands.push({ id: Date.now() + out.bands.length, enabled: true, type: type,
                       fc: r2(clamp(f, 20, 20000)), gain: r2(clamp(gain, -GAIN_LIM, GAIN_LIM)), q: r2(clamp(qv, 0.1, 18)) });
    }
    if (!out.bands.length && !out.warnings.length) out.warnings.push('no filters found');
    return out;
  }

  var API = { parse: parse, MAX_BANDS: MAX_BANDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.AutoEq = API;
})(typeof window !== 'undefined' ? window : globalThis);
