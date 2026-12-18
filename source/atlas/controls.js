;((host)=>{
'use strict';
if(!host.AtlasFinance&&typeof require==="function")require("./finance.js");
const {add,esc,valid}=host.AtlasFinance;
function fmt(d,options={day:'numeric',month:'short'}){return new Date(d+'T12:00Z').toLocaleDateString('ru-RU',{timeZone:'UTC',...options}).replace(/ г\.$/,'').replace(/\.$/,'')}
function range(f,t){
 if(f===t)return fmt(f,{day:'numeric',month:'long',year:'numeric'});
 if(f.slice(0,7)===t.slice(0,7))return Number(f.slice(-2))+' – '+fmt(t,{day:'numeric',month:'long',year:'numeric'});
 return fmt(f,{day:'numeric',month:'short',...(f.slice(0,4)!==t.slice(0,4)?{year:'numeric'}:{})})+' – '+fmt(t,{day:'numeric',month:'short',year:'numeric'})
}
const monthStart=d=>d.slice(0,7)+'-01';
const weekStart=d=>add(d,-(new Date(d+'T12:00Z').getUTCDay()+6)%7);
function datePresets(today){
 const week=weekStart(today),first=monthStart(today),last=add(first,-1);
 return [
  ['today','Сегодня',today,today],['yesterday','Вчера',add(today,-1),add(today,-1)],
  ['week','Эта неделя',week,today],['previous-week','Прошлая неделя',add(week,-7),add(week,-1)],
  ['rolling-7','Последние 7 дней',add(today,-6),today],
  ['month','Этот месяц',first,today],['previous-month','Прошлый месяц',monthStart(last),last],
  ['rolling-30','Последние 30 дней',add(today,-29),today]
 ].map(([id,label,from,to])=>({id,label,from,to}))
}
// Resolve the URL once for all views. Plain links follow the Baku calendar;
// a shared link with dates is a snapshot and never slides on a later visit.
function resolveScope(params,today){
 const presets=datePresets(today),month=presets.find(p=>p.id==='month');
 const named=presets.find(p=>p.id===params.get('period'));
 const from=params.get('from'),to=params.get('to');
 if(valid(from)&&valid(to)&&from<=to&&to<=today){
  const matching=named&&named.from===from&&named.to===to?named:
   (!params.has('period')&&month.from===from&&month.to===to?month:null);
  return {from,to,period:matching?.id||'custom'}
 }
 const chosen=!params.has('from')&&!params.has('to')&&named?named:month;
 return {from:chosen.from,to:chosen.to,period:chosen.id}
}
// Default dashboard dates and an explicitly tapped "Этот месяц" follow Baku's
// calendar. A dated bookmark or a detail/route link remains a snapshot.
function followsMonth(params){
 return !params.has('from')&&!params.has('to')&&(!params.has('period')||params.get('period')==='month')
}
function isDatedDetail(q){
 return ['receipt','shift','calculated','at','until','date','origin','shiftday','purchase'].some(k=>q.has(k))
}
// Save just the date selection that opened the drilldown, never a previous car
// or private route. Browser Back continues to follow its own exact URL.
function overviewParent(ctx,source,state,next){
 if(!isDatedDetail(next))return null;
 if(isDatedDetail(source))return state?.ownerScope||null;
 return ctx.followMonth?{live:true}:{from:ctx.from,to:ctx.to,period:ctx.params.get('period')||'custom'}
}
function overviewReturn(source,state,today){
 if(!isDatedDetail(source))return null;
 const saved=state?.ownerScope;
 if(saved?.live===true)return {...resolveScope(new URLSearchParams(),today),live:true};
 if(saved&&valid(saved.from)&&valid(saved.to)&&saved.from<=saved.to&&saved.to<=today){
  return {...resolveScope(new URLSearchParams({from:saved.from,to:saved.to,period:saved.period||'custom'}),today),live:false}
 }
 // An external day-object link has no saved parent: its date binds the detail,
 // not the default home. An explicitly chosen preset still wins.
 if(source.get('from')===source.get('to')&&valid(source.get('from'))&&
   (!source.has('period')||source.get('period')==='custom')&&
   (source.has('origin')||source.has('shift')||source.has('calculated')||source.has('receipt')||source.has('date'))){
  return {...resolveScope(new URLSearchParams(),today),live:true}
 }
 return null
}
function scopeQuery(ctx,next,params,live=ctx.followMonth){
 const own=(k)=>Object.hasOwn(params,k);
 const same=(!own('from')||params.from===ctx.from)&&(!own('to')||params.to===ctx.to);
 const q=new URLSearchParams({view:next,from:ctx.from,to:ctx.to,car:ctx.carId,
  ...(same&&ctx.params.get('period')?{period:ctx.params.get('period')}:{}),...params});
 for(const [k,v] of [...q])if(!v||v==='undefined'||v==='null')q.delete(k);
 // The exact dated scope is required by receipts, selected shifts and GPS
 // replay. Never carry a live pivot into an object checked against its dates.
 const analytical=['overview','cars','fuel','shifts','reports'].includes(next)&&
  !['receipt','shift','calculated','at','until','date','origin','shiftday','purchase','create','driver'].some(k=>q.has(k));
 if(live&&analytical&&q.get('period')==='month'&&q.get('from')===monthStart(ctx.today)&&q.get('to')===ctx.today){
  q.delete('from');q.delete('to')
 }
 return q
}
function periodChoice(ctx){
 const all=datePresets(ctx.today),matches=p=>p.from===ctx.from&&p.to===ctx.to;
 const explicit=ctx.params?.get?.('period');
 if(explicit==='custom')return null;
 if(explicit)return all.find(p=>p.id===explicit&&matches(p))||null;
 return all.find(p=>p.id==='month'&&matches(p))||null;
}
function comparison(ctx){
 const {from,to}=ctx, days=host.AtlasFinance.span(from,to);
 const kind=periodChoice(ctx)?.id;
 if(kind==='week'||kind==='previous-week')return {from:add(from,-7),to:add(to,-7),label:'Предыдущая календарная неделя'};
 if(kind==='month'||kind==='previous-month'){
  const end=add(from,-1),start=monthStart(end);
  return {from:start,to:kind==='previous-month'?end:add(start,Math.min(days,host.AtlasFinance.span(start,end))-1),label:'Предыдущий календарный месяц'};
 }
 return {from:add(from,-days),to:add(from,-1),label:'Предыдущий период той же длины'}
}
function scopeHtml(ctx){
 const set=datePresets(ctx.today),choice=periodChoice(ctx),active=choice?.id;
 return '<div class="a-quick-scope"><span class="a-scope-date"><b>'+esc(choice?.label||'Свой период')+'</b> · '+esc(range(ctx.from,ctx.to))+' · Баку'+(ctx.to===ctx.today?' · день идёт':'')+'</span><div class="a-quick-periods" role="group" aria-label="Быстрый выбор периода">'+
 ['today','week','previous-week','month','previous-month'].map(id=>set.find(p=>p.id===id)).map(p=>'<button type="button" data-quick-period="'+p.id+'" aria-pressed="'+String(p.id===active)+'">'+p.label+'</button>').join('')+
 '<button type="button" data-ui="calendar" aria-expanded="false">Другие даты</button></div></div>'
}
function applyQuick(ctx,id){
 const p=datePresets(ctx.today).find(x=>x.id===id);
 if(p)ctx.filter({from:p.from,to:p.to,period:p.id})
}
let dispose=null;
function hide(){dispose?.();dispose=null}
// All controls, including the GPS day picker, use the same visual viewport.
function placeBelow(anchor,el,options={}){
 const vv=window.visualViewport, gap=7, edge=8;
 const left=(vv?.offsetLeft||0)+edge, top=(vv?.offsetTop||0)+edge;
 const width=Math.max(1,Math.min(vv?.width||innerWidth,document.documentElement.clientWidth||innerWidth)-edge*2);
 const height=Math.max(1,(vv?.height||innerHeight)-edge*2), bottom=top+height;
 const set=(name,value)=>el.style.setProperty(name,value,'important');
 set('position','fixed');set('z-index','30000');set('bottom','auto');set('right','auto');
 set('max-width',width+'px');
 let rect=anchor.getBoundingClientRect();
 if(options.width)set('width',Math.max(210,rect.width)+'px');
 // Make room once in a scrollable form. Never fight a user scrolling the page.
 const minSpace=Math.min(options.width?142:225,Math.round(height*.52));
 if(options.reveal&&bottom-rect.bottom-gap<minSpace&&!anchor.closest('.a-bottom')){
  for(let parent=anchor.parentElement;parent;parent=parent.parentElement){
   if(getComputedStyle(parent).position==='fixed')break;
   if(parent!==document.scrollingElement&&!/auto|scroll/.test(getComputedStyle(parent).overflowY))continue;
   const shift=Math.min(rect.top-top,minSpace-(bottom-rect.bottom-gap));
   if(shift<=0)break;
   if(parent.scrollHeight>parent.clientHeight){
    parent.scrollBy({top:shift,behavior:'instant'});
    rect=anchor.getBoundingClientRect()
   }
  }
 }
 const below=Math.min(height,bottom-rect.bottom-gap), above=Math.min(height,rect.top-top-gap);
 const flip=below<Math.min(110,minSpace)&&above>below;
 const space=Math.max(1,flip?above:below);
 set('max-height',space+'px');
 set('overflow-y','auto');
 const w=el.offsetWidth,h=el.offsetHeight;
 const ideal=options.center?rect.left+(rect.width-w)/2:options.left?rect.left:rect.right-w;
 set('left',Math.max(left,Math.min(left+width-w,ideal))+'px');
 set('top',Math.min(bottom-h,Math.max(top,flip?rect.top-gap-h:rect.bottom+gap))+'px');
 el.style.transformOrigin=flip?'center bottom':'center top';
}
function popup(anchor,html,options={}){
 hide();
 const el=document.createElement('div'), ac=new AbortController();
 el.className='a-pop '+(options.cls||'');
 el.setAttribute('role','dialog');
 el.setAttribute('aria-label',options.name||'Выбор');
 el.innerHTML=html;
 const modal=anchor.closest('dialog[open]');
 (modal||document.body).append(el);
 anchor.setAttribute('aria-expanded','true');
 let initial=true;
 const place=()=>{
  if(!anchor.isConnected||!el.isConnected){hide();return}
  placeBelow(anchor,el,{...options,reveal:initial});
  initial=false
 };
 const listen=(target,type,fn)=>target.addEventListener(type,fn,{capture:true,signal:ac.signal});
 dispose=()=>{el.remove();anchor.setAttribute('aria-expanded','false');ac.abort()};
 if(modal)listen(modal,'close',hide);
 const outside=e=>{if(!el.contains(e.target)&&!anchor.contains(e.target))hide()};
 listen(document,'pointerdown',outside);
 listen(document,'focusin',outside);
 // The select handler already toggles on pointerdown. Other launchers use click.
 if(!options.width)listen(document,'click',e=>{
  if(anchor.contains(e.target)){e.stopPropagation();e.preventDefault();hide();anchor.focus({preventScroll:true})}
 });
 listen(document,'keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();hide();anchor.focus({preventScroll:true})}});
 listen(window,'resize',place);
 if(window.visualViewport){
  listen(window.visualViewport,'resize',place);
  listen(window.visualViewport,'scroll',place)
 }
 listen(document,'scroll',e=>{if(e.target===document||e.target.contains?.(anchor))place()});
 place();el.reposition=place;return el
}
function picker(anchor,ctx){
 let start=ctx.from,end=ctx.to,view=end.slice(0,7)+'-01',phase=0,mode=0,preset=periodChoice(ctx)?.id||'custom';
 const {icon,today}=ctx;
 const first=today.slice(0,7)+'-01';
 const choices=datePresets(today);
 const el=popup(anchor,'',{cls:'a-calendar',name:'Период отчёта'});
 const dots=new Set(ctx.allTx.filter(x=>!ctx.carId||x.vehicleId===ctx.carId).map(t=>t.day));
 const move=m=>{const x=new Date(view);x.setUTCMonth(x.getUTCMonth()+m);const d=x.toISOString().slice(0,10);if(valid(d))view=d>today?first:d};
 function draw(){
  const D=new Date(view),year=D.getUTCFullYear(),offset=(D.getUTCDay()+6)%7;
  const dateButtons=Array.from({length:42},(_,i)=>{
   const date=add(view,i-offset),active=date===start||date===end;
   return '<button data-date="'+date+'" aria-label="'+fmt(date,{day:'numeric',month:'long',year:'numeric'})+'" aria-pressed="'+active+'" '+(date===today?'aria-current="date" ':'')+(date>today||!valid(date)?'disabled ':'')+'class="'+(date.slice(0,7)!==view.slice(0,7)?'outside ':'')+(active?'on ':date>start&&date<end?'mid ':'')+(dots.has(date)?'has ':'')+(date===today?'today':'')+'">'+Number(date.slice(-2))+'</button>'
  }).join('');
  const months=Array.from({length:12},(_,i)=>{
   const d=year+'-'+String(i+1).padStart(2,'0')+'-01';
   return '<button data-month="'+d+'" '+(d>today?'disabled':'')+' class="'+(d===view?'on':'')+'">'+fmt(d,{month:'short'})+'</button>'
  }).join('');
  el.innerHTML='<div class="a-presets">'+choices.map(({id,label},i)=>'<button data-idx="'+i+'" aria-pressed="'+(preset===id)+'" class="'+(preset===id?'chosen':'')+'">'+label+'</button>').join('')+'</div>'+
  '<div class="a-caltop"><button data-move="-1" aria-label="Назад" '+((mode?year===2000:view==='2000-01-01')?'disabled':'')+'>'+icon('chevron-left')+'</button><button data-toggle>'+ (mode?year:fmt(view,{month:'long',year:'numeric'}))+'</button><button data-move="1" aria-label="Вперёд" '+((mode?String(year)===today.slice(0,4):view===first)?'disabled':'')+'>'+icon('chevron-right')+'</button></div>'+
  (mode?'<div class="a-months">'+months+'</div>':'<div class="a-days">'+['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d=>'<span>'+d+'</span>').join('')+dateButtons+'</div>')+
  '<div class="a-cal-note">'+(phase?'Выберите конец периода или оставьте один день':dots.size?'• Дни с покупками топлива · Баку':'По времени Баку · UTC+4')+'</div><div class="a-calfoot"><small>'+range(start,end)+'</small><button class="a-btn primary" data-save>Применить</button></div>';
  el.reposition()
 }
 el.onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  const p=b.dataset;
  if('save' in p){hide();anchor.focus({preventScroll:true});ctx.filter({from:start,to:end,period:preset});return}
  if('move' in p)move(Number(p.move)*(mode?12:1));
  if('toggle' in p)mode=1-mode;
  if(p.month){view=p.month;mode=0}
  if('idx' in p){const choice=choices[Number(p.idx)];start=choice.from;end=choice.to;preset=choice.id;view=end.slice(0,7)+'-01';phase=0;mode=0}
  if(p.date){preset='custom';if(!phase){start=end=p.date;phase=1}else{[start,end]=[start,p.date].sort();phase=0}}
  draw();
  const target=p.date?'[data-date="'+p.date+'"]':'move' in p?'[data-move="'+p.move+'"]:enabled':'idx' in p?'[data-idx="'+p.idx+'"]':'[data-toggle]';
  (el.querySelector(target)||el.querySelector('[data-toggle]')).focus({preventScroll:true})
 };
 el.onkeydown=e=>{
  const date=e.target.dataset.date;
  if(!date||e.altKey||e.ctrlKey||e.metaKey)return;
  const weekday=(new Date(date).getUTCDay()+6)%7;
  const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:-weekday,End:6-weekday}[e.key];
  if(delta===undefined)return;
  e.preventDefault();
  const next=add(date,delta);
  if(!valid(next)||next>today)return;
  if(next.slice(0,7)!==view.slice(0,7)){view=next.slice(0,7)+'-01';draw()}
  el.querySelector('[data-date="'+next+'"]')?.focus()
 };
 draw();el.querySelector('button.chosen,button.on')?.focus({preventScroll:true});
}
function upgrade(icon){
 function choices(s){
  const search=s.options.length>=8,title=s.getAttribute('aria-label')||s.title||'Выберите значение';
  const p=popup(s,(search?'<input class="a-field" placeholder="Поиск" aria-label="Поиск">':'')+'<div role="listbox"></div>',{cls:'a-choice',left:true,width:true,name:title});
  const list=p.lastElementChild;
  list.setAttribute('aria-label',title);
  function show(query=''){
   list.innerHTML=Array.from(s.options).map((o,i)=>o.hidden||!o.text.toLocaleLowerCase().includes(query.toLocaleLowerCase())?'':'<button type="button" role="option" aria-selected="'+o.selected+'" data-opt="'+i+'" '+(o.disabled?'disabled':'')+'><span>'+esc(o.text)+'</span>'+(o.selected?icon('check',16):'')+'</button>').join('')||'<small>Совпадений нет</small>';
   p.reposition();
   const selected=list.querySelector('[aria-selected=true]');
   list.scrollTop=0;
   if(selected&&!query){
    const row=selected.getBoundingClientRect(),box=list.getBoundingClientRect();
    if(row.bottom>box.bottom)list.scrollTop=row.bottom-box.bottom
   }
  }
  show();
  if(search){p.firstChild.oninput=e=>show(e.target.value);if(!matchMedia('(pointer:coarse)').matches)p.firstChild.focus({preventScroll:true})}
  else (list.querySelector('[aria-selected=true]')||list.querySelector('button'))?.focus({preventScroll:true});
  p.onclick=e=>{const b=e.target.closest('[data-opt]');if(!b)return;
   const before=s.selectedIndex;s.selectedIndex=+b.dataset.opt;hide();s.focus({preventScroll:true});
   if(s.selectedIndex!==before){s.dispatchEvent(new Event('input',{bubbles:true}));s.dispatchEvent(new Event('change',{bubbles:true}))}
  };
  p.onkeydown=e=>{
   if(['ArrowDown','ArrowUp'].includes(e.key)){
    e.preventDefault();const rows=[...list.querySelectorAll('button:not(:disabled)')];const j=rows.indexOf(document.activeElement);
    rows[((j<0&&e.key==='ArrowUp'?0:j)+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length]?.focus()
   }else if(e.key==='Enter'&&e.target.tagName==='INPUT'){
    e.preventDefault();list.querySelector('button:enabled')?.click()
   }else if(e.key==='Tab'){hide();s.focus({preventScroll:true})}
  };
 }
 const select=e=>{const s=e.target.closest?.('select');return s&&!s.disabled&&!s.multiple&&s.size<=1?s:null};
 document.addEventListener('pointerdown',e=>{
  const s=select(e);if(!s||e.button!==0)return;
  e.preventDefault();s.focus({preventScroll:true});if(s.getAttribute('aria-expanded')==='true')hide();else choices(s)
 },true);
 document.addEventListener('mousedown',e=>{if(select(e))e.preventDefault()},true);
 document.addEventListener('click',e=>{if(select(e))e.preventDefault()},true);
 document.addEventListener('keydown',e=>{const s=select(e);if(s&&[' ','Enter','ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();choices(s)}},true)
}
const api={placeBelow,picker,popup,hide,range,fmt,upgrade,datePresets,resolveScope,followsMonth,scopeQuery,overviewParent,overviewReturn,periodChoice,comparison,scopeHtml,applyQuick};
host.AtlasControls=api;
if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window==='undefined'?globalThis:window);
