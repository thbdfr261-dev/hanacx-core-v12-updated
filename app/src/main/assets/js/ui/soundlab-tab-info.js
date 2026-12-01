(function(){
  var INFO={
    quick:['','Quick Lab','ลากกราฟ EQ ปรับเสียงทันที กดค้างเทียบต้นฉบับ และโหลดพรีเซ็ตในที่เดียว'],
    tone:['≋','Tone & EQ','ปั้นโทนเสียงด้วย Bass / Mid / Treble และ EQ หลายแบนด์'],
    vocal:['◉','Vocal & Clarity','เสียงร้องชัด ลดเสียงเสียดแทรกด้วย De-esser'],
    dynamics:['▰','Bass & Dynamics','เบสหนักแน่น คุมไดนามิก ลิมิตเตอร์กันแตก'],
    spatial:['◎','Spatial & Room','เวทีเสียง ความกว้าง ห้อง และตำแหน่งเสียง'],
    neural:['','Neural & Monitor','ผู้ช่วยวิเคราะห์เสียงและมอนิเตอร์ระบบ']
  };
  try{
    var base=renderSoundLabTab;
    renderSoundLabTab=function(){
      var html=base.apply(this,arguments), m=INFO[state.labMode], mark='<!-- 3. ACTIVE SUB-MODE WORKSPACE -->';
      if(!m||html.indexOf(mark)<0)return html;
      return html;
    };
    if(typeof renderApp==='function')renderApp();
  }catch(e){console.warn('UI layer skipped',e)}
})();
