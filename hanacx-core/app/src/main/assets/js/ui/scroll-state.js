(function(){
  var root=document.documentElement,ticking=false;
  function upd(){
    ticking=false;
    var has=!!document.querySelector('.hx-soundlab-mode-grid');
    var y=window.pageYOffset||root.scrollTop||document.body.scrollTop||0;
    var on=has&&(y>(root.classList.contains('hx-lab-scrolled')?20:70));
    root.classList.toggle('hx-lab-scrolled',on);
  }
  function req(){if(!ticking){ticking=true;requestAnimationFrame(upd)}}
  window.addEventListener('scroll',req,{passive:true});
  document.addEventListener('scroll',req,{passive:true,capture:true});
  window.addEventListener('resize',req);
  new MutationObserver(req).observe(document.body,{childList:true,subtree:true});
  upd();
})();
