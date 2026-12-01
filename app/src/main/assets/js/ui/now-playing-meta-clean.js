(function(){
  function clean(t){
    return String(t||'').split(/\s*[•·]\s*|\s*\/\/\s*/).filter(function(x){
      return x && !/float32|dsp|\bkhz\b|stream url|direct stream|\bhz\b/i.test(x);
    }).join(' • ');
  }
  function fix(){
    var el=document.getElementById('np-subtitle'); if(!el) return;
    var c=clean(el.textContent); if(c!==el.textContent) el.textContent=c;
  }
  function init(){
    var el=document.getElementById('np-subtitle'); if(!el) return;
    new MutationObserver(fix).observe(el,{childList:true,characterData:true,subtree:true});
    fix();
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
})();
