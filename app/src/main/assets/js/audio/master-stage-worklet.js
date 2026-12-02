/* =====================================================================
 AURA OS — ADVANCED MASTER STAGE (AudioWorklet)
 Exciter (bass harmonics) -> Glue Compressor (linked, no makeup) -> 5 ms Lookahead Limiter
 Sits after sharedLimiter, before monitorGain. Bypass path is delay-matched (A/B stays aligned).
 ===================================================================== */
(() => {
  const SRC = `
  class AuraMaster extends AudioWorkletProcessor {
    constructor(){ super();
      this.N = Math.max(16, Math.round(sampleRate*0.005));
      this.b = [new Float32Array(this.N), new Float32Array(this.N)];
      this.pk = new Float32Array(this.N); this.w = 0; this.g = 1; this.env = 0;
      this.c = {ex:0, glue:0, ceil:-0.3, rel:80, lim:1, tp:1, air:0, exf:110, exw:0, ga:12, grl:220, gm:100, gs:20, gmk:0, ad:0, clip:0, vb:0, vbf:80, vbw:30, vd:0, vw:0, vm:100, vl:180, vh:6000, da:0, dt:22, dd:50, ds:80};
      this.lp = new Float32Array(4); this.hp = new Float32Array(2); this.vs = new Float32Array(14);
      this.a = 1-Math.exp(-2*Math.PI*110/sampleRate);
      this.a2 = 1-Math.exp(-2*Math.PI*150/sampleRate);
      this.ea = 1-Math.exp(-1/(sampleRate*0.012)); this.er = 1-Math.exp(-1/(sampleRate*0.22));
      this.at = 1-Math.exp(-1/(this.N*0.33)); this.k = 0; this.minG = 1;
      /* True-Peak: 4x oversampling (BS.1770 style polyphase, 3 inter-sample phases x 16 taps, Blackman-windowed sinc, each phase DC-normalised) */
      this.att = 1-Math.exp(-1/(this.N*0.18));
      this.T = 16; this.M = this.T-1; this.C = [];
      for(let q=1;q<=3;q++){
        const T = this.T, f = q/4, cf = new Float32Array(T); let sm = 0;
        for(let k=0;k<T;k++){
          const t = k-(T/2-1)-f, a = Math.PI*t, sn = Math.abs(t)<1e-9 ? 1 : Math.sin(a)/a, u = t/(T/2);
          cf[k] = sn*(0.42+0.5*Math.cos(Math.PI*u)+0.08*Math.cos(2*Math.PI*u)); sm += cf[k];
        }
        for(let k=0;k<T;k++) cf[k] /= sm;
        this.C.push(cf);
      }
      this.HI = [new Float32Array(this.T), new Float32Array(this.T)]; this.HO = [new Float32Array(this.T), new Float32Array(this.T)];
      this.hi = 0; this.ho = 0; this.tpo = 0;
      /* pro controls: air exciter, exciter freq/warmth, glue attack/release/mix/sidechain/makeup, adaptive release, soft-clip assist */
      this.ah = new Float32Array(2); this.sc = new Float32Array(2); this.gs = 1; this.au = new Float32Array(2); this.aF = new Float32Array(2);
      /* vocal tools (same maths as include/hanacx/dsp/vocal.hpp): 5 ramped biquads = vocal HP, LP, warmth tilt, doubler HP, LP */
      this.qc = new Float64Array(25); this.qt = new Float64Array(25); this.qs = new Float64Array(10); this.qi = 0;
      this.kc = 1-Math.exp(-1/(sampleRate*0.015)); this.ks = 1-Math.exp(-1/(sampleRate*0.025)); this.kt = 1-Math.exp(-1/(sampleRate*0.08)); this.kd = 1-Math.exp(-1/(sampleRate*0.04));
      this.vdc = 0; this.vwc = 0; this.vmc = 1; this.vIdle = true; this.vFirst = true; this.vu = 0; this.vb = 0; this.dcx = 0; this.dcy = 0; this.ei = 0; this.eo = 0;
      this.ec = 1-Math.exp(-1/(sampleRate*0.12)); this.dcR = 1-2*Math.PI*15/sampleRate;
      let dn = 1; while(dn < sampleRate*0.064+8) dn <<= 1; this.dl = new Float32Array(dn); this.dm = dn-1; this.dw = 0;
      this.dac = 0; this.dtc = 22; this.ddc = 0.5; this.dsc = 0.8; this.dIdle = true; this.pa = 0; this.pb = Math.PI/2; this.ia = 2*Math.PI*0.31/sampleRate; this.ib = 2*Math.PI*0.43/sampleRate;
      this.dlv = 0; this.drv = 0;
      this.port.onmessage = e => { Object.assign(this.c, e.data); this.cfgUpd(); }; this.cfgUpd();
    }
    rbj(i, hp, f){ const sr = sampleRate; f = Math.min(Math.max(f, 20), 0.45*sr); const w = 2*Math.PI*f/sr, cw = Math.cos(w), al = Math.sin(w)/1.4142135623730951, a0 = 1+al, b0 = (hp ? 1+cw : 1-cw)/2, b1 = hp ? -(1+cw) : 1-cw, t = this.qt, o = i*5;
      t[o] = b0/a0; t[o+1] = b1/a0; t[o+2] = b0/a0; t[o+3] = -2*cw/a0; t[o+4] = (1-al)/a0; }
    bq(i, x){ const c = this.qc, t = this.qt, s = this.qs, o = i*5, p = i*2;
      for(let k=0;k<5;k++) c[o+k] += (t[o+k]-c[o+k])*this.kc;
      const y = c[o]*x+s[p]; s[p] = c[o+1]*x-c[o+3]*y+s[p+1]; s[p+1] = c[o+2]*x-c[o+4]*y; return y; }
    vsat(x){ /* Vocal Drive: Mid band -> biased ADAA tanh -> RMS-matched -> only the difference is added (thicker, not louder) */
      const c = this.c, k = this.ks;
      this.vdc += (c.vd/100-this.vdc)*k; this.vwc += (c.vw/100-this.vwc)*k; this.vmc += (c.vm/100-this.vmc)*k;
      const b = this.bq(1, this.bq(0, x)), g = Math.pow(10, this.vdc), bias = 0.35*this.vwc, tb = Math.tanh(bias), u = g*b+bias;
      if(this.vFirst){ this.vu = u; this.vb = b; this.vFirst = false; }
      const du = u-this.vu, y = Math.abs(du) < 1e-6 ? Math.tanh(0.5*(u+this.vu)) : (this.lc(u)-this.lc(this.vu))/du, ref = 0.5*(b+this.vb);
      this.vu = u; this.vb = b;
      const yn = (y-tb)/(g*(1-tb*tb)), yd = yn-this.dcx+this.dcR*this.dcy; this.dcx = yn; this.dcy = yd;
      this.ei += this.ec*(ref*ref-this.ei); this.eo += this.ec*(yd*yd-this.eo);
      const mk = Math.min(4, Math.max(1, Math.sqrt((this.ei+1e-10)/(this.eo+1e-10))));
      return this.bq(2, this.vmc*(yd*mk-ref)); }
    tap(d){ const pos = this.dw-d, fl = Math.floor(pos), fr = pos-fl, i = fl|0, m = this.dm, L = this.dl, y0 = L[(i-1)&m], y1 = L[i&m], y2 = L[(i+1)&m], y3 = L[(i+2)&m];
      return (((0.5*(y3-y0)+1.5*(y1-y2))*fr+(y0-2.5*y1+2*y2-0.5*y3))*fr+0.5*(y2-y0))*fr+y1; }
    dbl(x){ /* Doubler: Mid band -> two modulated taps (0.86x left, 1.14x right of the time), dry path untouched, no latency */
      const c = this.c, k = this.ks, TP = 6.283185307179586;
      this.dac += (c.da/100-this.dac)*k; this.dtc += (c.dt-this.dtc)*this.kt; this.ddc += (c.dd/100-this.ddc)*this.kd; this.dsc += (c.ds/100-this.dsc)*this.kd;
      this.dl[this.dw] = this.bq(4, this.bq(3, x));
      const ms = sampleRate*0.001, mod = 2.5*this.ddc, dA = (this.dtc*0.86+mod*Math.sin(this.pa))*ms, dB = (this.dtc*1.14+mod*Math.sin(this.pb))*ms;
      this.pa += this.ia; if(this.pa > TP) this.pa -= TP; this.pb += this.ib; if(this.pb > TP) this.pb -= TP;
      const va = this.tap(dA), vb = this.tap(dB), cr = 1-this.dsc, nm = 0.4*this.dac/(1+cr);
      this.dlv = nm*(va+cr*vb); this.drv = nm*(vb+cr*va); this.dw = (this.dw+1)&this.dm; }
    vReset(){ this.qs.fill(0); this.vFirst = true; this.dcx = this.dcy = this.ei = this.eo = 0; }
    dReset(){ this.dl.fill(0); this.dw = 0; this.pa = 0; this.pb = Math.PI/2; this.qs[6] = this.qs[7] = this.qs[8] = this.qs[9] = 0; }
    cfgUpd(){ const c = this.c, sr = sampleRate, f = x => 1-Math.exp(-1/(sr*x/1000));
      this.a = 1-Math.exp(-2*Math.PI*c.exf/sr); this.a2 = 1-Math.exp(-2*Math.PI*c.exf*150/110/sr);
      this.ea = f(c.ga); this.er = f(c.grl); this.sa = 1-Math.exp(-2*Math.PI*c.gs/sr); this.aa = 1-Math.exp(-2*Math.PI*5000/sr);
      /* Virtual Bass coefficients */ this.va = 1-Math.exp(-2*Math.PI*c.vbf/sr); this.vh = 1-Math.exp(-2*Math.PI*c.vbf*1.3/sr); this.vl = 1-Math.exp(-2*Math.PI*450/sr); this.vea = 1-Math.exp(-1/(sr*0.003)); this.ver = 1-Math.exp(-1/(sr*0.08));
      this.rbj(0, 1, c.vl); this.rbj(1, 0, c.vh); this.rbj(2, 0, Math.min(Math.max(16000-90*c.vw, 6500), 0.45*sr)); this.rbj(3, 1, 180); this.rbj(4, 0, 7000);
      if(!this.qi){ this.qc.set(this.qt); this.qi = 1; }
      this.rcF = f(c.rel*0.3); this.rcS = f(c.rel*2.5); this.gsa = f(400); }
    lc(x){ const a = x<0 ? -x : x; return a + Math.log(1+Math.exp(-2*a)) - 0.6931471805599453; } /* ln cosh, overflow-safe (antiderivative of tanh) */
    tpk(H, h){
      let m = 0;
      for(let q=0;q<3;q++){
        const cf = this.C[q]; let s = 0;
        for(let k=0;k<this.T;k++) s += cf[k]*H[(h+1+k)&this.M];
        if(s<0) s = -s; if(s>m) m = s;
      }
      return m;
    }
    fz(a){ for(let q=0;q<a.length;q++){ const v = a[q]; if(v-v!==0 || (v<1e-30 && v>-1e-30)) a[q] = 0; } } /* NaN reset + denormal flush */
    process(inp, out){
      const x = inp[0], y = out[0]; if(!x || !x.length || !y || !y.length) return true;
      const nc = Math.min(x.length, y.length, 2), n = x[0].length, N = this.N, c = this.c;
      const exg = c.ex/100*0.55, thG = -8-c.glue*0.16, rat = 1+c.glue/100*2.5;
      const ag = c.air/100*1.2, bs = c.exw/100*0.15, tb = Math.tanh(bs*5), mixg = c.gm/100, mk = Math.pow(10, c.gmk/20);
      const vbg = c.vb/100*1.6, vbi = c.vbw/100*0.9, vtb = Math.tanh(vbi);
      const cl = Math.pow(10, c.ceil/20), rc = 1-Math.exp(-1/(sampleRate*c.rel/1000)), at = c.tp ? this.att : this.at, cd = c.tp ? cl*0.9772 : cl; /* TP: 0.2 dB detection margin for FIR estimate error */
      const vA = c.vd > 0 || this.vdc > 1e-5, dA = c.da > 0 || this.dac > 1e-5;
      if(vA && this.vIdle){ this.vReset(); this.vIdle = false; } else if(!vA) this.vIdle = true;
      if(dA && this.dIdle){ this.dReset(); this.dIdle = false; } else if(!dA) this.dIdle = true;
      for(let i=0;i<n;i++){
        let v0 = x[0][i], v1 = nc>1 ? x[1][i] : v0;
        if(v0-v0!==0) v0 = 0; if(v1-v1!==0) v1 = 0; /* R42-fix: NaN/Inf must never enter the IIR/envelope state */
        if(this.g-this.g!==0||this.g<=0) this.g = 1; if(this.env-this.env!==0) this.env = 0;
        if(exg>0){
          for(let ch=0; ch<2; ch++){
            const v = ch ? v1 : v0, L = this.lp, o = ch*2;
            L[o] += this.a*(v-L[o]); L[o+1] += this.a*(L[o]-L[o+1]);
            const h = (Math.tanh((L[o+1]+bs)*5)-tb)*0.5; this.hp[ch] += this.a2*(h-this.hp[ch]);
            const add = (h-this.hp[ch])*exg; if(ch) v1 += add; else v0 += add;
          }
        }
        if(vbg>0){ /* Virtual Bass (missing fundamental): sub band -> level-independent NLD (AGC-normalised tanh) -> harmonics only (HP above the fundamental, LP 450 Hz) -> added to the dry signal */
          for(let ch=0; ch<2; ch++){
            const v = ch ? v1 : v0, S = this.vs, o = ch*7;
            S[o] += this.va*(v-S[o]); S[o+1] += this.va*(S[o]-S[o+1]);
            const sb = S[o+1], ab = sb<0 ? -sb : sb;
            S[o+2] += (ab>S[o+2] ? this.vea : this.ver)*(ab-S[o+2]);
            const e = S[o+2], y = (Math.tanh(3*sb/(e+0.002)+vbi)-vtb)*e;
            S[o+3] += this.vh*(y-S[o+3]); const h1 = y-S[o+3];
            S[o+4] += this.vh*(h1-S[o+4]); const h2 = h1-S[o+4];
            S[o+5] += this.vl*(h2-S[o+5]); S[o+6] += this.vl*(S[o+5]-S[o+6]);
            const add = S[o+6]*vbg; if(ch) v1 += add; else v0 += add;
          }
        }
        if(ag>0){ /* Air exciter: saturate the >5 kHz band, add only the harmonic residue */
          for(let ch=0; ch<2; ch++){
            const v = ch ? v1 : v0; this.ah[ch] += this.aa*(v-this.ah[ch]); const hv = v-this.ah[ch];
            /* 1st-order ADAA tanh (anti-aliased saturation, ~2x-oversampling equivalent, no extra latency on the dry path); linear part removed with the matching half-sample midpoint */
            const u = hv*4, u1 = this.au[ch], Fu = this.lc(u), d = u-u1, y = Math.abs(d)<1e-5 ? Math.tanh((u+u1)*0.5) : (Fu-this.aF[ch])/d;
            this.au[ch] = u; this.aF[ch] = Fu;
            const add = (y/4-(hv+u1/4)*0.5)*ag; if(ch) v1 += add; else v0 += add;
          }
        }
        if(vA){ const r = this.vsat((v0+v1)*0.5); v0 += r; v1 += r; } /* Vocal Drive */
        if(dA){ this.dbl((v0+v1)*0.5); v0 += this.dlv; v1 += this.drv; } /* Doubler */
        if(c.glue>0){
          this.sc[0] += this.sa*(v0-this.sc[0]); this.sc[1] += this.sa*(v1-this.sc[1]); /* sidechain high-pass */
          const lv = Math.max(Math.abs(v0-this.sc[0]), Math.abs(v1-this.sc[1]));
          this.env += (lv>this.env ? this.ea : this.er)*(lv-this.env);
          const ov = 20*Math.log10(this.env+1e-9)-thG;
          const gr = ov<-3 ? 0 : (ov>3 ? ov : (ov+3)*(ov+3)/12)*(1-1/rat); /* 6 dB soft knee */
          let gd = Math.pow(10, -gr/20); gd = (1+(gd-1)*mixg)*mk; v0 *= gd; v1 *= gd; /* parallel mix + makeup */
        }
        if(c.lim && c.clip>0){ /* Soft-clip assist: unity below the knee, tanh toward the ceiling */
          const th = cl*(1-0.5*c.clip/100), rg = cl-th, a0 = Math.abs(v0), a1 = Math.abs(v1);
          if(a0>th) v0 = (v0<0?-1:1)*(th+rg*Math.tanh((a0-th)/rg)); if(a1>th) v1 = (v1<0?-1:1)*(th+rg*Math.tanh((a1-th)/rg));
        }
        const w = this.w, o0 = this.b[0][w], o1 = this.b[1][w];
        this.b[0][w] = v0; this.b[1][w] = v1;
        const p = Math.max(Math.abs(v0), Math.abs(v1)); this.pk[w] = p;
        this.hi = (this.hi+1)&this.M; this.HI[0][this.hi] = v0; this.HI[1][this.hi] = v1;
        if(c.tp){
          const t = Math.max(this.tpk(this.HI[0], this.hi), this.tpk(this.HI[1], this.hi));
          const s0 = (w-this.T/2+N)%N, s1 = (w-this.T/2+1+N)%N;
          if(t>this.pk[s0]) this.pk[s0] = t; if(t>this.pk[s1]) this.pk[s1] = t;
        }
        let m = 0; for(let j=0;j<N;j++){ if(this.pk[j]>m) m = this.pk[j]; }
        const tg = (c.lim && m>cd) ? cd/m : 1;
        let rce = rc; if(c.ad){ this.gs += (this.g-this.gs)*this.gsa; const dep = Math.min(1, Math.max(0, (1-this.gs)/0.25)); rce = this.rcF+(this.rcS-this.rcF)*dep; } /* adaptive release: fast on transients, slow under sustained GR */
        this.g += (tg-this.g)*(tg<this.g ? at : rce);
        if(this.g<this.minG) this.minG = this.g;
        let r0 = o0*this.g, r1 = o1*this.g;
        if(c.lim){ r0 = Math.max(-cl, Math.min(cl, r0)); r1 = Math.max(-cl, Math.min(cl, r1)); }
        this.ho = (this.ho+1)&this.M; this.HO[0][this.ho] = r0; this.HO[1][this.ho] = r1;
        const to = Math.max(this.tpk(this.HO[0], this.ho), this.tpk(this.HO[1], this.ho), Math.abs(r0), Math.abs(r1)); if(to>this.tpo) this.tpo = to;
        y[0][i] = r0; if(nc>1) y[1][i] = r1;
        this.w = (w+1)%N;
      }
      this.fz(this.lp); this.fz(this.hp); this.fz(this.ah); this.fz(this.sc); this.fz(this.au); this.fz(this.aF); this.fz(this.vs); this.fz(this.qs);
      if(++this.k>=12){ this.port.postMessage({gr: -20*Math.log10(this.minG+1e-9), glue: c.glue>0 ? Math.max(0,(20*Math.log10(this.env+1e-9)-(-8-c.glue*0.16))*(1-1/(1+c.glue/100*2.5))) : 0, tp: 20*Math.log10(this.tpo+1e-9)}); this.k = 0; this.minG = this.g; this.tpo = 0; }
      return true;
    }
  }
  registerProcessor('aura-master', AuraMaster);`;

  hxAudio.advGr = 0; hxAudio.advGlue = 0; hxAudio.advTp = -120; hxAudio.advMode = 'off'; hxAudio._advLast = '';

  hxAudio.initAdvancedStage = function () {
    if (this.advNode || this.advMode === 'loading' || !this.ctx.audioWorklet) { if (!this.ctx.audioWorklet) this.advMode = 'unsupported'; return; }
    this.advMode = 'loading';
    const url = URL.createObjectURL(new Blob([SRC], { type: 'application/javascript' }));
    this.ctx.audioWorklet.addModule(url).then(() => {
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(this.ctx, 'aura-master', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
      const lat = Math.max(16, Math.round(this.ctx.sampleRate * 0.005)) / this.ctx.sampleRate;
      const bypassDelay = this._bypassDelay || this.ctx.createDelay(0.05); bypassDelay.delayTime.value = lat + 0.006; /* Master lookahead + compressor pre-delay */
      try { this.sharedLimiter.disconnect(this.monitorGain); } catch (_) {}
      try { this.bypassGain.disconnect(this.monitorGain); } catch (_) {}
      this.sharedLimiter.connect(node); node.connect(this.monitorGain);
      this.bypassGain.connect(bypassDelay); bypassDelay.connect(this.monitorGain);
      node.port.onmessage = e => {
        this.advGr = e.data.gr || 0; this.advGlue = e.data.glue || 0;
        if (typeof e.data.tp === 'number') this.advTp = e.data.tp;
        const g = document.getElementById('adv-gr'); if (g) g.textContent = `Limiter -${this.advGr.toFixed(1)} dB · Glue -${this.advGlue.toFixed(1)} dB`;
        const t = document.getElementById('adv-tp'); if (t) t.textContent = this.advTp > -90 ? `Out ${this.advTp.toFixed(1)} dBTP` : 'Out — dBTP';
      };
      this.advNode = node; this.advMode = 'active'; this._advLast = '';
      this.syncDsp();
    }).catch(err => { this.advMode = 'failed'; console.warn('AURA master stage unavailable:', err); });
  };

  const baseSync = hxAudio.syncDsp.bind(hxAudio);
  hxAudio.syncDsp = function () {
    baseSync();
    if (!this.advNode) return;
    const d = state.dsp, off = d.bypass || d.autoBypassTriggered;
    const cfg = { ex: off ? 0 : d.exciterAmount, glue: off ? 0 : d.glueAmount, ceil: d.limiterCeiling, rel: d.advRelease, lim: (d.limiterOn && d.advLookahead && !off) ? 1 : 0, tp: d.truePeak ? 1 : 0, air: off ? 0 : d.airAmount, exf: d.exFreq, exw: d.exWarmth, ga: d.glueAttack, grl: d.glueRelease, gm: d.glueMix, gs: d.glueSc, gmk: off ? 0 : d.glueMakeup, ad: d.limAdaptive ? 1 : 0, clip: off ? 0 : d.limClip, vb: off ? 0 : (d.vBassAmount || 0), vbf: d.vBassFreq || 80, vbw: d.vBassWarm || 0,
      vd: off ? 0 : d.vocalDrive, vw: d.vocalWarmth, vm: d.vocalMix, vl: d.vocalLow, vh: d.vocalHigh, da: off ? 0 : d.dblAmount, dt: d.dblTime, dd: d.dblDepth, ds: d.dblSpread };
    const j = JSON.stringify(cfg);
    if (j !== this._advLast) { this._advLast = j; this.advNode.port.postMessage(cfg); }
  };

  const baseInit = hxAudio.init.bind(hxAudio);
  hxAudio._r92Setup = function () {
    if (this._r92Done || !this.ctx) return; this._r92Done = true;
    /* (1): the shared DynamicsCompressor has ~6 ms internal pre-delay; delay the Bypass branch to match so A/B stays phase-aligned
 (initAdvancedStage adds the 5 ms Master Stage lookahead on top of this). */
    try {
      const d = this.ctx.createDelay(0.05); d.delayTime.value = 0.006;
      this.bypassGain.disconnect(this.monitorGain);
      this.bypassGain.connect(d); d.connect(this.monitorGain);
      this._bypassDelay = d;
    } catch (e) { console.warn('bypass align:', e); }
    /* (2): resume the AudioContext after OS interruptions (call, Bluetooth switch, tab freeze) while playback is intended */
    let tries = 0, timer = 0;
    const need = () => { const c = this.ctx; return c && c.state !== 'running' && c.state !== 'closed' && state.isPlaying; };
    const tryResume = () => { if (!need()) { tries = 0; return; } try { this.ctx.resume().catch(() => {}); } catch (_) {} };
    const retry = () => { clearTimeout(timer); if (!need() || tries >= 8) { tries = 0; return; } tries++; tryResume(); timer = setTimeout(retry, 1000); };
    this.ctx.addEventListener('statechange', () => { if (this.ctx.state !== 'running') { tries = 0; setTimeout(retry, 250); } });
    ['pointerdown', 'touchend', 'keydown'].forEach(ev => document.addEventListener(ev, tryResume, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { tries = 0; retry(); } });
    window.addEventListener('pageshow', () => { tries = 0; retry(); });
    /* the De-esser gain is driven from a requestAnimationFrame loop, which stops while the page is hidden (screen off / background)
 and froze the filter at its last value. Drive the same maths from a timer only while hidden + playing. */
    setInterval(() => {
      if (!document.hidden || !state.isPlaying || !this.ready || !this.sibilanceAnalyser || !this.sibilanceBins) return;
      try {
        this.sibilanceAnalyser.getByteFrequencyData(this.sibilanceBins);
        let s = 0; for (let i = 0; i < this.sibilanceBins.length; i++) s += this.sibilanceBins[i];
        const sib = (s / this.sibilanceBins.length) / 255, dsp = state.dsp;
        const thr = Math.max(0.04, (dsp.deEsserThresh + 40) / 40 * 0.25);
        const tgt = dsp.deEsserOn && !dsp.bypass && !dsp.autoBypassTriggered ? Math.min(dsp.deEsserDepth, Math.max(0, (sib - thr) * 2.6 * dsp.deEsserDepth)) : 0;
        const nowT = performance.now(), dtS = Math.min(0.25, Math.max(0.001, (nowT - (this._deT || nowT)) / 1000));
        this._deT = nowT;
        this.liveDeEsserGrDb += (tgt - this.liveDeEsserGrDb) * (1 - Math.exp(-dtS / 0.058));
        this.deEsserFilter.gain.setTargetAtTime(-this.liveDeEsserGrDb, this.ctx.currentTime, 0.015);
      } catch (_) {}
    }, 80);
    try { if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', () => setTimeout(() => { tries = 0; retry(); }, 400)); } catch (_) {}
  };
  hxAudio.init = function () { const was = this.ready; baseInit(); if (!was && this.ready) { try { this._r92Setup(); } catch (e) { console.warn(e); } try { this.initAdvancedStage(); } catch (e) { console.warn(e); } } };
  if (hxAudio.ready) { try { hxAudio._r92Setup(); } catch (e) { console.warn('AudioContext recovery setup:', e); } hxAudio.initAdvancedStage(); }

  /* ---- UI: append card to Bass & Dynamics ---- */
  const baseDyn = renderProDynamicsSection;
  renderProDynamicsSection = function (d) {
    const sl = (k, label, min, max, step, val, unit, sub) => `
      <div class="flex flex-col gap-1.5">
        <div class="flex justify-between items-center text-xs">
          <span class="font-medium flex items-center gap-1.5">${label} ${statusBadgeHtml('connected')}</span>
          <span id="adv-v-${k}" class="tnum font-semibold">${val}${unit}</span>
        </div>
        <input type="range" min="${min}" max="${max}" step="${step}" value="${val}" class="hx-slider w-full"
          oninput="updateDspParam('${k}', this.value); document.getElementById('adv-v-${k}').textContent = this.value + '${unit}'">
        <span class="micro-label" style="color: var(--text-secondary);">${sub}</span>
      </div>`;
    return baseDyn(d) + `
      <div class="aura-card p-5 flex flex-col gap-4 mt-4">
        <div>
          <h3 class="text-xs font-semibold">Advanced Master Stage</h3>
          <p class="micro-label mt-0.5" style="color: var(--text-secondary);">Harmonic Exciter → Glue Compressor → Lookahead Limiter แบบ True-Peak (AudioWorklet, หน่วงเวลา 5 ms และจัดแนว Bypass ให้ตรงกัน)</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          ${sl('exciterAmount', 'Bass Harmonic Exciter', 0, 100, 5, d.exciterAmount, '%', 'สร้างฮาร์มอนิกของเบส ให้ได้ยินชัดบนลำโพงเล็ก')}
          ${sl('glueAmount', 'Glue Compressor', 0, 100, 5, d.glueAmount, '%', 'คอมเพรสเซอร์ลิงก์สเตอริโอ ไม่มี Makeup Gain')}
          ${sl('advRelease', 'Limiter Release', 20, 400, 10, d.advRelease, ' ms', 'สั้น = แน่นกระชับ · ยาว = นุ่มธรรมชาติ')}
          <div class="flex items-center justify-between p-3 aura-subsurface">
            <div>
              <span class="text-xs font-medium flex items-center gap-1.5">Lookahead Limiter ${statusBadgeHtml('connected')}</span>
              <span id="adv-gr" class="micro-label tnum" style="color: var(--text-secondary);">${hxAudio.advMode === 'active' ? 'Active' : hxAudio.advMode}</span>
            </div>
            <button onclick="updateDspParam('advLookahead', !state.dsp.advLookahead); renderApp();" class="px-3 py-1 aura-ctrl tnum micro-label font-semibold ${d.advLookahead ? 'aura-accent-pill' : 'aura-card'}">${d.advLookahead ? 'ON' : 'OFF'}</button>
          </div>
          <div class="flex items-center justify-between p-3 aura-subsurface">
            <div>
              <span class="text-xs font-medium flex items-center gap-1.5">True-Peak 4× Oversampling ${statusBadgeHtml('connected')}</span>
              <span id="adv-tp" class="micro-label tnum" style="color: var(--text-secondary);">${hxAudio.advTp > -90 ? 'Out ' + hxAudio.advTp.toFixed(1) + ' dBTP' : 'Out — dBTP'}</span>
              <span class="micro-label block" style="color: var(--text-secondary);">ตรวจยอดระหว่าง sample (ITU-R BS.1770) กันเกินเพดานหลังแปลงเป็นอนาล็อก</span>
            </div>
            <button onclick="updateDspParam('truePeak', !state.dsp.truePeak); renderApp();" class="px-3 py-1 aura-ctrl tnum micro-label font-semibold ${d.truePeak ? 'aura-accent-pill' : 'aura-card'}">${d.truePeak ? 'ON' : 'OFF'}</button>
          </div>
        </div>
      </div>`;
  };

  PR116_MATRIX_ITEMS.push(
    { group: 'Bass & Dynamics', name: 'Bass Harmonic Exciter (110 Hz tanh saturation)', status: 'connected', hook: 'AudioWorklet · LP → tanh → HP parallel add' },
    { group: 'Bass & Dynamics', name: 'Glue Compressor (linked stereo, soft ratio ≤ 3.5:1)', status: 'connected', hook: 'AudioWorklet · RMS-style envelope, no makeup' },
    { group: 'Bass & Dynamics', name: '5 ms Lookahead Limiter + Delay-Matched Bypass', status: 'connected', hook: 'AudioWorklet · windowed peak + safety clamp' },
    { group: 'Bass & Dynamics', name: 'True-Peak Limiter (4× oversampling, inter-sample peak detect, dBTP meter)', status: 'connected', hook: 'AudioWorklet · polyphase FIR 3×16 taps → windowed-max' }
  );
})();
