(function(){
  function go(){
    var nav=document.querySelector('.hx-soundlab-mode-grid');
    if(!nav||!nav.parentElement)return;
    var root=document.documentElement;
    root.classList.add('hx-lab-scrolled');           /* measure with the compact bar */
    var best=null,bo=1e9,kids=nav.parentElement.children;
    for(var i=0;i<kids.length;i++){
      var k=kids[i];
      if(k===nav||k.offsetHeight===0)continue;
      var o=parseInt(getComputedStyle(k).order,10)||0;
      if(o<bo){bo=o;best=k}
    }
    if(!best)return;
    var y=best.getBoundingClientRect().top+(window.pageYOffset||root.scrollTop)-nav.getBoundingClientRect().height-8;
    window.scrollTo(0,Math.max(0,y));
  }
  document.addEventListener('click',function(e){
    var b=e.target.closest&&e.target.closest('.hx-soundlab-mode-btn');
    if(!b)return;
    setTimeout(go,0);
    requestAnimationFrame(function(){requestAnimationFrame(go)});
  });
})();
