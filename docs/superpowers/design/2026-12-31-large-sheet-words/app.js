const $=s=>document.querySelector(s),esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const GROUPS=[["names","Похожи на имена и места","Имена, фамилии, города, слова на «-ский». Чаще это сорта и марки, но начните отсюда."],["other","Остальные русские слова",""],["latin","Латиницей",""]];
const LIMIT=20;let S;
const fresh=()=>({tab:"words",open:false,all:false,hidden:[],skipped:new Set,sel:null});
const fmt=n=>String(n).replace(/\B(?=(\d{3})+$)/g," ");
const plural=(n,a,b,c)=>n%10==1&&n%100!=11?a:n%10>1&&n%10<5&&(n%100<12||n%100>14)?b:c;
const list=()=>DATA.words.map(x=>({...x,r:x.r.filter(n=>!S.skipped.has(n))})).filter(x=>x.r.length&&!S.hidden.includes(x.w));
const visible=()=>{const l=list();return [...GROUPS.map(g=>g[0]),...(S.open?["plain"]:[])].flatMap(g=>l.filter(x=>x.g==g))};
const hit=(t,w)=>esc(t).split(esc(w)).join(`<mark>${esc(w)}</mark>`);
const chip=x=>`<li><button class="w" data-w="${esc(x.w)}" aria-pressed="${x.w==S.sel}" tabindex="${x.w==S.sel?0:-1}">${esc(x.w)}${x.r.length>1?`<small>${x.r.length}</small>`:""}</button></li>`;
function draw(){
  const l=list(),keep=$(".words")?.scrollTop||0;
  if(!l.some(x=>x.w==S.sel))S.sel=visible()[0]?.w??null;
  $("#tabs").innerHTML=[["words",`Незнакомые слова ${l.length}`],["text",`Весь текст ${fmt(4448-S.skipped.size)}`],["hidden",`Скрыто ${S.hidden.length+2}`],["held",`Не уйдут ${S.skipped.size+16}`]].map(([k,t])=>`<button role="tab" data-t="${k}" aria-selected="${S.tab==k}">${t}</button>`).join("");
  if(S.tab=="hidden"){$("#body").innerHTML=`<ul class="hid">${["Пример Девелопмент","Пример-Девелопмент"].map(w=>`<li><b>${w}</b><span>уйдёт «[заказчик]»</span><span></span></li>`).join("")}${S.hidden.map(w=>`<li><b>${esc(w)}</b><span>уйдёт «[скрыто]»</span><button class="btn" data-back="${esc(w)}">Вернуть</button></li>`).join("")}</ul>`;return}
  if(S.tab!="words"){$("#body").innerHTML='<p class="empty">Эта вкладка не меняется, в макете её нет.</p>';return}
  const plain=l.filter(x=>x.g=="plain"),cur=l.find(x=>x.w==S.sel);
  $("#body").innerHTML=`<div class="split"><div class="words"><p class="note">Слова с большой буквы и латиницей, которых нет в других наших ведомостях. Просмотрите их подряд и нажмите на то, что похоже на имя: откроются его строки. Цифра у слова — сколько строк.</p>
  ${GROUPS.map(([k,t,p])=>{const g=l.filter(x=>x.g==k);return g.length?`<section class="grp ${k}"><h2>${t}<span>${g.length}</span></h2>${p?`<p>${p}</p>`:""}<ul class="flow">${g.map(chip).join("")}</ul></section>`:""}).join("")}
  ${plain.length?`<section class="grp"><button class="fold" aria-expanded="${S.open}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg><span><b>Обычные слова в начале фразы</b> ${plain.length}. Просмотрите и их: среди них может быть фамилия.</span></button>${S.open?`<ul class="flow">${plain.map(chip).join("")}</ul>`:""}</section>`:""}</div>
  <aside aria-label="Строки слова">${cur?panel(cur):'<p class="empty">Незнакомых слов не осталось.</p>'}</aside></div>`;
  $(".words").scrollTop=keep;
}
function panel(x){const n=x.r.length,rs=S.all?x.r:x.r.slice(0,LIMIT);return `<div class="ph"><h3>${esc(x.w)}</h3><div><button class="btn" data-act="hide">Скрыть слово</button><button class="btn" data-act="skip">${n>1?`Не отправлять строки (${n})`:"Не отправлять строку"}</button></div></div><ul class="rows">${rs.map(no=>{const [t,u,q,c]=DATA.rows[no];return `<li><span class="n">${no}</span><span>${hit(t,x.w)}${c?`<small>Комментарий: ${hit(c,x.w)}</small>`:""}<small>${esc(q??"")} ${hit(u??"",x.w)}</small></span></li>`}).join("")}${n>rs.length?`<li style="display:block;padding:0"><button class="link" data-act="all">Показать все строки (${n})</button></li>`:""}</ul>`}
const focusSel=()=>{const b=$('.w[aria-pressed=true]');b?.focus({preventScroll:true});b?.scrollIntoView({block:"nearest"})};
const pick=w=>{S.sel=w;S.all=false;draw();focusSel()};
document.addEventListener("click",e=>{const b=e.target.closest("button");if(!b)return;const d=b.dataset;
  if(b.id=="theme")document.documentElement.classList.toggle("dark");
  else if(b.id=="reset"){S=fresh();draw()}
  else if(d.t){S.tab=d.t;draw();$(`[data-t=${d.t}]`).focus()}
  else if(d.w)pick(d.w)
  else if(d.back){S.hidden=S.hidden.filter(w=>w!=d.back);draw();$('[data-t=hidden]').focus()}
  else if(b.classList.contains("fold")){S.open=!S.open;if(!visible().some(x=>x.w==S.sel)){S.sel=null;S.all=false}draw();$(".fold").focus()}
  else if(d.act=="all"){S.all=true;draw();$(".rows").focus()}
  else if(d.act){const v=visible(),i=v.findIndex(x=>x.w==S.sel),x=v[i],next=v[i+1]?.w??v[i-1]?.w;
    d.act=="hide"?S.hidden.push(x.w):x.r.forEach(n=>S.skipped.add(n));S.sel=next;S.all=false;draw();focusSel();
    $("#live").textContent=d.act=="hide"?`Слово «${x.w}» скрыто`:`Не уйдут строки: ${x.r.length}`}});
document.addEventListener("keydown",e=>{if(!e.target.classList?.contains("w"))return;const v=visible(),i=v.findIndex(x=>x.w==e.target.dataset.w),t={ArrowRight:i+1,ArrowDown:i+1,ArrowLeft:i-1,ArrowUp:i-1,Home:0,End:v.length-1}[e.key];if(t===undefined)return;e.preventDefault();if(v[t])pick(v[t].w)});
S=fresh();if(location.hash=="#dark")document.documentElement.classList.add("dark");draw();
