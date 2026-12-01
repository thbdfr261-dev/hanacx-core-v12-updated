window.hxToggleStem=function(){
  var b=document.getElementById('hx-stem-body'),h=document.getElementById('hx-stem-head');if(!b)return;
  var open=b.hasAttribute('hidden');
  if(open)b.removeAttribute('hidden');else b.setAttribute('hidden','');
  if(h)h.setAttribute('aria-expanded',String(open));
  try{localStorage.setItem('hx-stem-open',open?'1':'0')}catch(e){}
};
