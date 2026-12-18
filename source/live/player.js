;((host)=>{
'use strict';
const by=id=>document.getElementById('sl-'+id);
const clock=t=>new Date(t+14400000).toISOString().slice(11,19);
const now=()=>typeof performance!=='undefined'?performance.now():Date.now();
// The x axis is shared across metrics. Empty readings break a series.
const axes={
  speed:{label:'Скорость',read:p=>p.speed,unit:' км/ч'},
  course:{label:'Курс',read:p=>p.point.course_deg,unit:'°'},
  ignition:{label:'Зажигание',read:p=>typeof p.point.ignition==='boolean'?+p.point.ignition:null},
  power:{label:'Питание',read:p=>p.point.voltage_mv==null?null:p.point.voltage_mv/1000,unit:' В'},
  sat:{label:'Спутники',read:p=>p.point.satellites,unit:''},
  altitude:{label:'Высота',read:p=>p.point.altitude_m,unit:' м'}
};
function reading(axis,v){
  if(axis==='ignition')return v===null?'—':v?'Вкл.':'Выкл.';
  const digits=axis==='power'?2:0;
  return (v===null?'—':v.toFixed(digits).replace('.',','))+axes[axis].unit;
}
const rates=[1,10,30,60,120,600];
const amount=n=>n+' '+(n%100>=11&&n%100<=14?'точек':n%10===1?'точка':n%10>=2&&n%10<=4?'точки':'точек');
function samplesOf(track,summary){
  if(!Array.isArray(track)||!track.length||track.length>7200)return [];
  const gaps=new Set();
  summary??=host.fleetTrip?.analyze(track);
  for(const part of summary?.parts||[]){
    if(part.kind==='gap')for(let i=part.from+1;i<=part.to;i++)gaps.add(i);
  }
  const samples=[];
  track.forEach((point,index)=>{
    const time=Date.parse(point?.recorded_at);
    if(!Number.isFinite(time))return;
    const {latitude:lat,longitude:lon,speed_kmh:v}=point;
    if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180||(!lat&&!lon))return;
    const prev=samples[samples.length-1];
    if(prev&&prev.time>=time)return;
    const estimate=summary?.estimates?.[index];
    const estimated=Number.isFinite(estimate);
    const speed=estimated?estimate:Number.isFinite(v)&&v>=0&&v<=220?v:null;
    const gap=prev&&(point.gap_before||gaps.has(index)||prev.index!==index-1||time-prev.time>300000);
    samples.push({point,index,time,speed,gap,estimated});
  });
  return samples;
}
function plot(samples,day,axis){
  let low=Infinity,high=-Infinity;
  for(const p of samples){
    const value=axes[axis].read(p);
    p.measure=Number.isFinite(value)?value:null;
    if(p.measure!==null){low=Math.min(low,value);high=Math.max(high,value)}
  }
  const spanNote=Number.isFinite(low)?' · '+(low===high?reading(axis,low):reading(axis,low)+' – '+reading(axis,high)):'';
  const note=axis==='speed'&&samples.some(s=>s.estimated)?' · ≈ оценка по соседним замерам за интервал до 8 с':'';
  by('graph').title=axes[axis].label+spanNote+note;
  by('slider').setAttribute('aria-label',axes[axis].label+' · Выбрать точку по времени');
  let min=0,max=1;
  if(axis==='speed')max=Math.max(10,high);
  else if(axis==='course')max=360;
  else if(axis==='sat')max=Math.max(1,high);
  else if((axis==='power'||axis==='altitude')&&Number.isFinite(low)){
    const pad=Math.max(axis==='power' ? .25 : 2,(high-low)*.08);
    min=low-pad;max=high+pad;
  }
  const start=samples[0]?.time,span=(samples.at(-1)?.time-start)||1;
  let stroke='',fill='',first=null,prev=null;
  function end(){
    if(first&&first!==prev)fill+='L'+prev.x+' 64H'+first.x+'Z';
    else if(first)fill+='Z';
    first=null;
  }
  for(const p of samples){
    p.x=Number((640*(p.time-start)/span).toFixed(3));
    p.y=p.measure===null?null:Number((61-56*(p.measure-min)/(max-min)).toFixed(2));
    if(p.gap||p.y===null||(axis==='course'&&first&&Math.abs(prev.measure-p.measure)>180))end();
    if(p.y===null)continue;
    const xy=p.x+' '+p.y;
    if(!first){
      first=p;
      // The zero-length round cap also shows isolated readings next to a gap.
      stroke+='M'+xy+'L'+xy;
      fill+='M'+xy;
    }else{
      const segment=axis==='ignition'?'H'+p.x+'V'+p.y:'L'+xy;
      stroke+=segment;
      fill+=segment;
    }
    prev=p;
  }
  end();
  by('line').setAttribute('d',stroke);
  by('future').setAttribute('d',stroke);
  by('fill').setAttribute('d',fill);
  by('empty').textContent=samples.length<2?'Недостаточно точек за '+(day?'день':'час'):axis==='speed'?'Скорость не передана':'Нет показаний за период';
  by('empty').hidden=samples.length>=2 && !!stroke;
}
host.createFleetPlayer=function({onPoint,onMetric=()=>{},onWindow=()=>{}}){
  let axis='speed';
  const play=by('play'),live=by('now'),slider=by('slider'),rate=by('rate'),cursor=by('cursor');
  let samples=[],pos=-1,playing=false,timer=null,anchor=0,offset=0,factor=60;
  const graph=by('graph');
  let dayMode=false,preview=-1,hoverFrame=null,pointerX=0;
  let rawTrack=[],windowRange=null;
  const form=by('range-form'),fromInput=by('range-from'),toInput=by('range-to'),
    rangeInfo=by('range-info'),rangeClear=by('range-clear'),highlight=by('range-highlight');
  const windowStart=()=>windowRange?.first??0;
  const windowEnd=()=>windowRange?.last??last();
  const formatDistance=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
  function paintWindow(){
    const span=(samples.at(-1)?.time-samples[0]?.time)||1;
    const pos=t=>Math.max(0,Math.min(640,640*(t-samples[0].time)/span));
    const a=windowRange?pos(windowRange.from):0;
    highlight?.setAttribute('x',String(a));
    highlight?.setAttribute('width',String(windowRange?Math.max(0,pos(windowRange.to)-a):0));
    if(rangeClear)rangeClear.disabled=!windowRange;
    if(!rangeInfo)return;
    if(!windowRange){rangeInfo.textContent='Выберите время по Баку на день трека.';return}
    const {stats,from,to}=windowRange;
    const title=clock(from)+'–'+clock(to)+' · ';
    const stop=windowRange.last<=windowRange.first?' · недостаточно точек для воспроизведения':'';
    if(stats?.distanceKm==null){
      rangeInfo.textContent=title+'нет подтверждённого пробега'+stop;return;
    }
    const missing=stats.missingSec>0?' · '+Math.ceil(stats.missingSec/60)+' мин вне наблюдения':'';
    rangeInfo.textContent=title+formatDistance.format(stats.distanceKm)+' км по треку · покрытие '+
      Math.round(100*stats.coverage)+'%'+missing+stop;
  }
  function applyBounds(){play.disabled=samples.length<2||windowEnd()<=windowStart();}
  function clearWindow(){
    pause();cancelPreview();windowRange=null;
    if(fromInput)fromInput.value='';
    if(toInput)toInput.value='';
    applyBounds();paintWindow();onWindow(null);show();
  }
  function setWindow(from,to){
    if(!dayMode||!Number.isFinite(from)||!Number.isFinite(to)||to<=from||!samples.length)return false;
    const first=samples.findIndex(p=>p.time>=from);
    let b=last();while(b>=0&&samples[b].time>to)b--;
    windowRange={from,to,first:first<0?0:first,last:first<0||b<first?-1:b,
      stats:host.fleetTrip?.windowStats(rawTrack,from,to)};
    pause();cancelPreview();applyBounds();paintWindow();onWindow(windowRange);
    if(windowRange.last>=windowRange.first)choose(windowRange.first);
    else {pos=-1;show()}
    return true;
  }
  if(form)form.onsubmit=event=>{
    event.preventDefault();
    if(!samples.length)return;
    const date=new Date(samples[0].time+14400000).toISOString().slice(0,10);
    const instant=s=>/^\d{2}:\d{2}(:\d{2})?$/.test(s)?Date.parse(date+'T'+s+'+04:00'):NaN;
    if(!setWindow(instant(fromInput.value),instant(toInput.value)))
      rangeInfo.textContent='Укажите время начала раньше конца в пределах выбранного дня по Баку.';
  };
  if(rangeClear)rangeClear.onclick=clearWindow;
  rate.value=String(factor);
  const last=()=>samples.length-1;
  function show(){
    const index=preview>=0?preview:pos;
    const review=index>=0,p=samples[review?index:last()];
    const x=last()>0?p.x:640;
    by('timeline').dataset.review=String(review);
    live.setAttribute('aria-pressed',String(!review));
    const estimated=axis==='speed'&&p?.estimated;
    by('velocity').textContent=(estimated?'≈ ':'')+reading(axis,p?.measure??null);
    by('velocity').title=estimated?'Скорость оценена по соседним замерам. '+
      (p.point.speed_kmh==null?'Трекер не передал скорость.':'Трекер передал 0 км/ч.'):'';
    by('stamp').textContent=p?clock(p.time):dayMode?'Трек за день':'Трек за час';
    by('count').textContent=review?(index+1)+' / '+samples.length:amount(samples.length);
    slider.value=String(Math.round(x*10000/640));
    slider.setAttribute('aria-valuetext',p?clock(p.time)+' Баку, '+(p.measure===null?'нет показаний':(estimated?'оценка ':'')+reading(axis,p.measure)):'Нет точек');
    by('progress').setAttribute('width',String(x));
    cursor.hidden=last()<1;
    cursor.style.left=x/6.4+'%';
    cursor.dataset.missing=String(p?.measure==null);
    cursor.style.setProperty('--height',(p?.y??64)/.64+'%');
  }
  function status(){
    play.setAttribute('aria-pressed',String(playing));
    play.title=playing?'Пауза':'Воспроизвести трек';
    play.setAttribute('aria-label',play.title);
  }
  // One deadline for the next observed fix. Wall time determines the next
  // index, so a busy tab skips late frames without inventing GPS locations.
  const virtualTime=()=>offset+(playing?(now()-anchor)*factor:0);
  function pause(){
    if(playing)offset=virtualTime();
    playing=false;
    clearTimeout(timer);
    timer=null;
    status();
  }
  function stop(){
    cancelPreview();
    pause();
    pos=-1;
    offset=0;
    show();
  }
  function setTrack(track,{day=false,summary}={}){
    dayMode=!!day;
    live.textContent=dayMode?'К концу':'Сейчас';
    live.title=dayMode?'К последней точке дня':'Вернуться к текущим координатам';
    samples=samplesOf(track,summary);
    rawTrack=Array.isArray(track)?track:[];
    windowRange=null;
    if(form)form.hidden=!dayMode||samples.length<2;
    if(fromInput)fromInput.value='';
    if(toInput)toInput.value='';
    paintWindow();
    plot(samples,dayMode,axis);
    play.disabled=slider.disabled=rate.disabled=samples.length<2;
    by('start').textContent=samples.length?clock(samples[0].time):'—';
    by('end').textContent=samples.length?clock(samples[last()].time):'—';
    stop();
  }
  function select(index){
    pos=index;
    show();
    const p=samples[index];
    onPoint(p.point,p.index);
  }
  function choose(target){
    cancelPreview();
    pause();
    offset=samples[target].time;
    select(target);
  }
  function seek(index){
    const target=samples.findIndex(p=>p.index===index);
    if(target>=0){if(windowRange&&(target<windowStart()||target>windowEnd()))clearWindow();choose(target)}
  }
  function next(){
    timer=null;
    if(!playing)return;
    if(document.hidden){pause();return}
    const at=virtualTime();
    let target=pos;
    while(target<windowEnd()&&samples[target+1].time<=at)target++;
    if(target!==pos)select(target);
    if(!playing)return;
    if(pos===windowEnd()){pause();return}
    const delay=(samples[pos+1].time-virtualTime())/factor;
    timer=setTimeout(next,Math.max(16,Math.ceil(delay)));
  }
  play.onclick=()=>{
    if(playing){pause();return}
    if(last()<1||windowEnd()<=windowStart()||document.hidden)return;
    restorePreview();
    if(pos<windowStart()||pos>=windowEnd()){pos=windowStart()-1;offset=samples[windowStart()].time}
    anchor=now();
    playing=true;
    status();
    next();
  };
  live.onclick=()=>{stop();onPoint(null,-1)};
  rate.onchange=()=>{
    const chosen=Number(rate.value);
    if(!rates.includes(chosen)){rate.value=String(factor);return}
    offset=virtualTime();
    anchor=now();
    factor=chosen;
    if(playing){clearTimeout(timer);next()}
  };
  // The graph uses real elapsed time. Binary search keeps even a full day
  // responsive and always resolves to a recorded fix, including near gaps.
  function nearest(x){
    let lo=0,hi=last();
    while(lo<hi){
      const mid=(lo+hi)>>1;
      if(x<(samples[mid].x+samples[mid+1].x)/2)hi=mid;
      else lo=mid+1;
    }
    return windowEnd()<windowStart()?-1:Math.max(windowStart(),Math.min(windowEnd(),lo));
  }
  function cancelPreview(){
    if(hoverFrame!==null)host.cancelAnimationFrame(hoverFrame);
    hoverFrame=null;
    preview=-1;
  }
  function restorePreview(){
    const restore=preview>=0;
    cancelPreview();
    if(!restore)return;
    show();
    const p=samples[pos];
    if(p)onPoint(p.point,p.index);
    else onPoint(null,-1);
  }
  function underPointer(){
    const {left,width}=graph.getBoundingClientRect();
    return width>0 ? nearest((pointerX-left)*640/width) : -1;
  }
  function hover(){
    hoverFrame=null;
    if(playing||document.hidden||last()<1)return;
    const next=underPointer();
    if(next<0||next===preview)return;
    if(next===pos){restorePreview();return}
    preview=next;
    show();
    onPoint(samples[next].point,samples[next].index);
  }
  graph.onpointermove=event=>{
    if(event.pointerType!=='mouse'||event.buttons||playing||last()<1)return;
    pointerX=event.clientX;
    if(hoverFrame!==null)return;
    if(host.requestAnimationFrame)hoverFrame=host.requestAnimationFrame(hover);
    else hover();
  };
  graph.onpointerleave=graph.onpointercancel=restorePreview;
  slider.onpointerdown=event=>{
    if(event.pointerType!=='mouse'||event.button!==0||last()<1)return;
    pointerX=event.clientX;
    const next=underPointer();
    if(next>=0)choose(next);
  };
  // A range input does not always fire input when its preview is clicked
  // at the exact same value. Commit that point explicitly.
  slider.onclick=()=>{if(preview>=0)choose(preview)};
  slider.oninput=()=>{
    if(last()<1)return;
    const target=nearest(Number(slider.value)*640/10000);
    if(target>=0&&(target!==pos||preview>=0))choose(target);
    else{pause();show()}
  };
  slider.onkeydown=event=>{
    if(last()<1)return;
    const current=pos<0?last():pos;
    const target={ArrowRight:current+1,ArrowUp:current+1,ArrowLeft:current-1,ArrowDown:current-1,
      PageDown:current-10,PageUp:current+10,Home:windowStart(),End:windowEnd()}[event.key];
    if(!Number.isInteger(target))return;
    event.preventDefault();
    if(windowEnd()>=windowStart())choose(Math.max(windowStart(),Math.min(windowEnd(),target)));
  };
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden)return;
    restorePreview();
    if(playing)pause();
  });
  function setMetric(name){
    if(!Object.hasOwn(axes,name)||name===axis)return;
    axis=name;
    by('metric').value=axis;
    plot(samples,dayMode,axis);
    show();
    if(!host.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
      graph.animate?.([{opacity:.42,transform:'translateY(3px)'},{opacity:1,transform:'none'}],{duration:195,easing:'ease-out'});
    onMetric(axis);
  }
  by('metric').value=axis;
  by('metric').onchange=()=>setMetric(by('metric').value);
  setTrack([]);
  return {setTrack,seek,stop,pause,setMetric,setWindow,clearWindow};
};
})(window);
