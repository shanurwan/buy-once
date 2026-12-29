/** Turns a popup definition into the script a shop page loads. A shop without a popup loads an empty one. */
import type { Widget } from './core.ts';

export function siteScript(widget: Widget | null, far: string): string {
  if (!widget) return '(()=>{})();\n';
  return `(()=>{
const post=d=>fetch('/t/e',{method:'POST',keepalive:true,headers:{'content-type':'application/json'},body:JSON.stringify(d)});
const where=${JSON.stringify(widget.meta.where)},follows=${Boolean(widget.follows)};
const roots=[];
const frame=()=>new Promise(r=>requestAnimationFrame(()=>r()));
const w={
  far:${JSON.stringify(far)},
  since:0,
  put(html,css,tag){const s=document.createElement('style');s.textContent=css||'';document.head.append(s);const d=document.createElement(tag||'div');d.innerHTML=html;document.body.append(d);roots.push(d);return d},
  own(d){roots.push(d);return d},
  look(){const el=w.el;if(w.told||!el||!el.isConnected)return;const b=el.getBoundingClientRect();
    if(b.width>20&&b.height>10&&b.bottom>0&&b.top<innerHeight&&b.right>0&&b.left<innerWidth&&el.checkVisibility({opacityProperty:true,visibilityProperty:true})){w.told=true;post({k:'v'})}},
  async seen(el){w.el=el;for(let i=0;i<600&&!w.told;i++){await frame();w.look()}},
  hit(c){return post({k:'a',c})},
  done(){w.look();localStorage.setItem('sw','1');roots.splice(0).forEach(r=>r.remove())},
  changed(){return window.refreshBasket?window.refreshBasket():location.reload()},
  mail(v){return /^\\S+@\\S+\\.\\S+$/.test(v.trim())},
  cta(re){const all=[...document.querySelectorAll('main button,main input[type=submit],main [role=button],main a')].filter(e=>re.test(e.innerText||e.value||'')&&e.checkVisibility()&&!roots.some(r=>r.contains(e)));return all[all.length-1]},
  inside(e){return roots.some(r=>r.contains(e))},
};
const run=()=>{${widget.script}
};
let on=false;
const go=()=>{
  if(on||localStorage.getItem('sw')==='1')return;
  const here=document.body.dataset.view===where;
  const t0=Number(sessionStorage.getItem('sw0')||0);
  if(!here&&!(follows&&t0))return;
  if(!t0)sessionStorage.setItem('sw0',String(Date.now()));
  w.since=t0?Date.now()-t0:0;
  on=true;run();
};
go();addEventListener('view',go);
})();
`;
}
