/* AURA OS — PRO CONTROLS for Exciter / Glue / Lookahead Limiter (master worklet extended in place) */
(() => {
  const base = renderProDynamicsSection;
  renderProDynamicsSection = function (d) {
    const sl = (k, label, min, max, step, unit, sub) => `
      <div class="flex flex-col gap-1.5">
        <div class="flex justify-between items-center text-xs"><span class="font-medium">${label}</span><span id="r38-v-${k}" class="tnum font-semibold">${d[k]}${unit}</span></div>
        <input type="range" min="${min}" max="${max}" step="${step}" value="${d[k]}" class="hx-slider w-full"
          oninput="updateDspParam('${k}', this.value); document.getElementById('r38-v-${k}').textContent = this.value + '${unit}'">
        <span class="micro-label" style="color: var(--text-secondary);">${sub}</span>
      </div>`;
    const grp = (t, inner) => `<div class="flex flex-col gap-3"><span class="text-xs font-semibold" style="color: var(--text-secondary);">${t}</span><div class="grid grid-cols-1 sm:grid-cols-2 gap-4">${inner}</div></div>`;
    return base(d) + `
      <div class="aura-card p-5 flex flex-col gap-5 mt-4">
        <div><h3 class="text-xs font-semibold flex items-center gap-1.5">Master Stage · Pro Controls ${statusBadgeHtml('connected')}</h3>
          <p class="micro-label mt-0.5" style="color: var(--text-secondary);">ค่าเริ่มต้นเท่าเดิม ปรับเพิ่มเมื่อต้องการ มีผลเมื่อ Exciter / Glue / Limiter ด้านบนทำงานอยู่</p></div>
        ${grp('EXCITER', sl('exFreq', 'Bass Exciter Frequency', 60, 200, 5, ' Hz', 'ย่านเบสที่สร้างฮาร์มอนิก') + sl('exWarmth', 'Warmth (ฮาร์มอนิกคู่)', 0, 100, 5, '%', 'เพิ่มความอุ่นแบบหลอด/เทป') + sl('airAmount', 'Air Exciter (>5 kHz)', 0, 100, 5, '%', 'เติมประกายแหลมแบบนุ่ม ไม่ใช่การยก EQ') + sl('vBassAmount', 'Virtual Bass (Missing Fundamental)', 0, 100, 5, '%', 'หลอกสมองให้ได้ยินเบสต่ำด้วยฮาร์โมนิก คงที่ทุกระดับเสียง') + sl('vBassFreq', 'Virtual Bass Frequency', 50, 120, 5, ' Hz', 'ย่านเบสต้นกำเนิดที่ใช้สร้างฮาร์โมนิก') + sl('vBassWarm', 'Virtual Bass Warmth', 0, 100, 5, '%', 'เพิ่มฮาร์โมนิกคู่ (อ็อกเทฟ) ให้เบสนุ่มขึ้น'))}
        ${grp('GLUE COMPRESSOR', sl('glueAttack', 'Attack', 1, 100, 1, ' ms', 'เร็ว = จับทรานเชียนต์ · ช้า = คงพุ่งของกลอง') + sl('glueRelease', 'Release', 30, 1000, 10, ' ms', 'สั้น = แน่น · ยาว = ลื่น') + sl('glueMix', 'Parallel Mix', 0, 100, 5, '%', 'ผสมเสียงต้นฉบับ คงไดนามิก (New York)') + sl('glueSc', 'Sidechain High-Pass', 20, 300, 10, ' Hz', 'ไม่ให้เบสหนักๆ ทำให้เสียงยวบ') + sl('glueMakeup', 'Makeup Gain', 0, 12, 0.5, ' dB', 'ชดเชยความดังที่หายไป (Limiter ยังกันไว้)'))}
        ${grp('LIMITER', sl('limClip', 'Soft-Clip Assist', 0, 100, 5, '%', 'ปัดยอดแหลมก่อนเข้า Limiter ลดอาการยวบ') + `<div class="flex items-center justify-between p-3 aura-subsurface"><div><span class="text-xs font-medium">Adaptive Release</span><span class="micro-label block" style="color: var(--text-secondary);">เร็วตอนทรานเชียนต์ ช้าตอนโดนกดนาน</span></div><button onclick="updateDspParam('limAdaptive', !state.dsp.limAdaptive); renderApp();" class="px-3 py-1 aura-ctrl tnum micro-label font-semibold ${d.limAdaptive ? 'aura-accent-pill' : 'aura-card'}">${d.limAdaptive ? 'ON' : 'OFF'}</button></div>`)}
      </div>`;
  };
  PR116_MATRIX_ITEMS.push(
    { group: 'Bass & Dynamics', name: 'Exciter Pro (freq, warmth, air >5 kHz)', status: 'connected', hook: 'AuraMaster · biased tanh + HF residue' },
    { group: 'Bass & Dynamics', name: 'Glue Pro (attack/release, soft knee, parallel mix, sidechain HPF, makeup)', status: 'connected', hook: 'AuraMaster · linked detector' },
    { group: 'Bass & Dynamics', name: 'Limiter Pro (adaptive release, soft-clip assist)', status: 'connected', hook: 'AuraMaster · dual-rate release + tanh knee' }
  );
})();
