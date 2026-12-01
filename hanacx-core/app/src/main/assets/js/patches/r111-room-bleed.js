/* · Room Early-Reflection Cross Bleed
 Early reflections are 2-channel (L->L, R->R), so with no crossfeed each ear hears only its own side's room.
 This adds a copy of the early field to the opposite ear (LPF 700 Hz, ~280 us, level = roomBleed %). Wet path only: the dry signal and stage width are untouched. */
(() => {
  'use strict';
  if (window.__hxR111Bleed) return; window.__hxR111Bleed = true;
  Object.assign(state.dsp, { roomBleed: 0, vBassAmount: 0, vBassFreq: 80, vBassWarm: 30 });
  Object.assign(NEW_DSP_RANGES, { roomBleed: [0, 60], vBassAmount: [0, 100], vBassFreq: [50, 120], vBassWarm: [0, 100] });
  try {
    const sv = JSON.parse(localStorage.getItem('hx.v3') || '{}');
    if (sv && sv.dsp) { const pick = {}; ['roomBleed', 'vBassAmount', 'vBassFreq', 'vBassWarm'].forEach(k => { if (sv.dsp[k] !== undefined) pick[k] = sv.dsp[k]; }); Object.assign(state.dsp, sanitizeDsp(pick)); }
  } catch (_) {}
  hxAudio.bleedGain = null;
  hxAudio.buildEarlyBleed = function () {
    if (this.bleedGain || !this.ready || !this.earlyMixGain || !this.integrationBus) return;
    const c = this.ctx, split = c.createChannelSplitter(2), merge = c.createChannelMerger(2);
    const lp = () => { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 700; f.Q.value = -3.0103; return f; };
    const lpL = lp(), lpR = lp(), dlL = c.createDelay(0.002), dlR = c.createDelay(0.002), gL = c.createGain(), gR = c.createGain();
    dlL.delayTime.value = dlR.delayTime.value = 280e-6; gL.gain.value = gR.gain.value = 0;
    this.earlyMixGain.connect(split);
    split.connect(lpL, 0); lpL.connect(dlL); dlL.connect(gL); gL.connect(merge, 0, 1);   // L reflections -> R ear
    split.connect(lpR, 1); lpR.connect(dlR); dlR.connect(gR); gR.connect(merge, 0, 0);   // R reflections -> L ear
    merge.connect(this.integrationBus);
    this.bleedGain = [gL, gR];
    this.syncDsp();
  };
  const baseSync = hxAudio.syncDsp.bind(hxAudio);
  hxAudio.syncDsp = function () {
    baseSync();
    if (!this.bleedGain) return;
    const g = Math.max(0, Math.min(0.6, (state.dsp.roomBleed || 0) / 100)), t = this.ctx.currentTime;
    this.bleedGain.forEach(n => n.gain.setTargetAtTime(g, t, 0.03));
  };
  const baseInit = hxAudio.init.bind(hxAudio);
  hxAudio.init = function () {
    const was = this.ready; baseInit();
    if (!was && this.ready) { try { this.buildEarlyBleed(); } catch (e) { console.warn('Room bleed unavailable:', e); } }
  };
  if (hxAudio.ready) { try { hxAudio.buildEarlyBleed(); } catch (_) {} }
})();
