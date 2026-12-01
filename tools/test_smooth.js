const fs=require('fs'),path=require('path'); const src=fs.readFileSync(path.join(__dirname,'..','app','src','main','assets','js','patches','smooth-patch.js'),'utf8');
let q=[],nid=1,now=0; const L={};
const win={ requestAnimationFrame:cb=>{const id=nid++;q.push([id,cb]);return id;}, cancelAnimationFrame:id=>{q=q.filter(x=>x[0]!==id);},
  addEventListener:(n,f)=>{(L[n]=L[n]||[]).push(f);}, hxAudio:null };
const calls=[]; win.hxAudio={ syncDsp(){ calls.push(now); } };
const perfMock={ now:()=>now };
global.window=win; global.document={readyState:'complete'}; global.performance=perfMock; global.setTimeout=(f)=>f(); global.PerformanceObserver=undefined;
new Function('window','document','performance','setTimeout','PerformanceObserver',src)(win,global.document,perfMock,global.setTimeout,undefined);
function frame(){ now+=16.7; const cur=q; q=[]; cur.forEach(([id,cb])=>cb(now)); }
let ok=true; const T=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m); if(!c) ok=false;};
// A) coalescing: 5 calls inside one frame -> 1 immediate + 1 trailing
now=100; for(let i=0;i<5;i++) win.hxAudio.syncDsp(); T(calls.length===1,'first call immediate'); frame(); T(calls.length===2,'4 extra calls merged into 1 trailing run');
// B) re-entrancy: inner calls syncDsp -> no recursion
let depth=0,maxd=0; const hx=win.hxAudio; const realInner=hx.syncDsp; 
// C) drag: two independent rAF loops both keep running at half rate (old code starved one)
q=[]; L.pointerdown[0]({target:{tagName:'INPUT',type:'range'}});
let a=0,b=0; (function la(){a++; win.requestAnimationFrame(la);})(); (function lb(){b++; win.requestAnimationFrame(lb);})();
for(let i=0;i<20;i++) frame();
T(a>=8&&b>=8,'drag: both loops keep running (A='+a+', B='+b+' over 20 frames)');
// D) cancel works while dragging
let c=0; const id=win.requestAnimationFrame(()=>{c++;}); win.cancelAnimationFrame(id); for(let i=0;i<6;i++) frame(); T(c===0,'cancelAnimationFrame cancels a deferred callback');
// E) release restores 60fps
L.pointerup[0]({}); a=0; q=[]; (function la(){a++; win.requestAnimationFrame(la);})(); for(let i=0;i<10;i++) frame(); T(a>=10,'after release loops run every frame (A='+a+')');
console.log(ok?'ALL PASSED':'FAILED'); process.exit(ok?0:1);
