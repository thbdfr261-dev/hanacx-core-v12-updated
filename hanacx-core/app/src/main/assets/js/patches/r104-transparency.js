window.hxTrReset=function(){var l=window.__UI_LOOK||{};try{
 npSetGlass(22);setUiLook('np',100);setUiLook('ambient',45);setUiLook('cover',85);setUiLook('coverBlur',14);
 if(!l.ambientOn)toggleLookAmbient();if(l.coverBg)toggleLookCover();if(!l.clearBg)toggleLookClear();
 if(typeof showToast==='function')showToast('คืนค่าความโปร่งใสหน้านี้แล้ว');}catch(e){}};
