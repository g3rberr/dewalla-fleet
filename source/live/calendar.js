;((host)=>{
'use strict';
const by=id=>document.getElementById('sl-'+id);
const format=opt=>new Intl.DateTimeFormat('ru-RU',{timeZone:'UTC',...opt});
const full=format({weekday:'long',day:'numeric',month:'long',year:'numeric'});
const short=format({month:'short',year:'numeric',day:'numeric'});
const names=['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
const toDate=t=>new Date(t).toISOString().slice(0,10);
const today=()=>host.fleetHistory.dayOf(Date.now());
const day=86400000;
function monthShift(date,n){
  const [y,m,d]=date.split('-').map(Number);
  return toDate(Date.UTC(y,m-1+n,Math.min(d,new Date(Date.UTC(y,m+n,0)).getUTCDate())));
}
host.createFleetCalendar=({dialog,change})=>{
  const button=by('date'),picker=by('picker'),grid=by('dates'),title=by('month-title');
  let chosen='',focused='',months=false,vehicle=null;
  function place(){
    if(picker.hidden||!dialog.getBoundingClientRect)return;
    if(host.AtlasControls?.placeBelow&&dialog.classList.contains('atlas-map')){
      host.AtlasControls.placeBelow(button,picker,{center:true,reveal:!picker.style.position});
      return;
    }
    const hostBox=dialog.getBoundingClientRect(),anchor=button.getBoundingClientRect();
    const h=dialog.clientHeight,w=dialog.clientWidth;
    picker.style.maxHeight=Math.max(100,h-18)+'px';
    const px=anchor.left+(anchor.width-picker.offsetWidth)/2-hostBox.left-dialog.clientLeft;
    const above=anchor.top-hostBox.top-dialog.clientTop-8-picker.offsetHeight;
    const below=above+picker.offsetHeight+16+anchor.height;
    const py=above>=9||below+picker.offsetHeight>h-9?above:below;
    picker.style.left=Math.max(9,Math.min(w-9-picker.offsetWidth,px))+'px';
    picker.style.top=(dialog.scrollTop+Math.max(9,Math.min(h-9-picker.offsetHeight,py)))+'px';
  }
  function close(focus=false){
    if(picker.hidden)return;
    picker.hidden=true;
    if(picker.style?.position==='fixed')picker.removeAttribute('style');
    button.setAttribute('aria-expanded','false');
    if(focus)button.focus({preventScroll:true});
  }
  function commit(value){
    if(!host.fleetHistory.calendar(value))return;
    close(true);return change(value);
  }
  function navigate(date){
    if(date>today())date=today();
    if(date<'1000-01-01')return;
    focused=date;render(true);
  }
  function render(focus=false){
    if(picker.hidden)return;
    const [year,month]=focused.split('-').map(Number),now=today();
    const first=Date.UTC(year,month-1,1);
    const offset=(new Date(first).getUTCDay()+6)%7;
    const length=months?12:Math.ceil((offset+new Date(Date.UTC(year,month,0)).getUTCDate())/7)*7;
    picker.dataset.months=String(months);
    by('week').hidden=months;
    title.textContent=months?String(year):names[month-1]+' '+year;
    title.title=months?'Показать дни':'Выбрать месяц';
    by('month-back').setAttribute('aria-label',months?'Предыдущий год':'Предыдущий месяц');
    by('month-next').setAttribute('aria-label',months?'Следующий год':'Следующий месяц');
    by('month-next').disabled=focused.slice(0,months?4:7)>=now.slice(0,months?4:7);
    by('month-back').disabled=year<=1000&&(months||month===1);
    grid.replaceChildren();
    let target,anyTrips=false;
    for(let i=0;i<length;i++){
      const date=toDate(months?Date.UTC(year,i,1):first+(i-offset)*day);
      const n=document.createElement('button'),size=months?7:10;
      const count=months?0:host.fleetHistory.trips(vehicle,date).length;
      n.type='button';n.value=date;n.disabled=date>now;
      n.textContent=months?names[i]:String(Number(date.slice(-2)));
      n.dataset.adjacent=String(!months&&date.slice(0,7)!==focused.slice(0,7));
      n.dataset.trips=String(count>0);anyTrips||=count>0;
      const label=months?names[i]+' '+year:full.format(Date.parse(date))+(count?' · поездок '+count:'');
      n.title=label;n.setAttribute('aria-label',label);
      if(!months&&date===now)n.setAttribute('aria-current','date');
      n.setAttribute('aria-pressed',String(date.slice(0,size)===chosen.slice(0,size)));
      n.tabIndex=-1;
      if(date.slice(0,size)===focused.slice(0,size)){target=n;n.tabIndex=0}
      n.onclick=()=>{
        if(months){months=false;navigate(monthShift(focused,i-month+1))}
        else return commit(date);
      };
      grid.append(n);
    }
    by('days-key').dataset.empty=String(!anyTrips);
    by('days-key').textContent=anyTrips?'Есть поездки':'Время Баку';
    place();
    if(focus)target?.focus({preventScroll:true});
  }
  function show(){
    focused=chosen||today();months=false;picker.hidden=false;
    button.setAttribute('aria-expanded','true');render(true);
  }
  function update(date,car){
    vehicle=car;
    // Polling must never disturb an open calendar, the browsed month or focus.
    if(date===chosen)return;
    chosen=date;button.value=date;
    const t=Date.parse(date);
    by('date-label').textContent=short.format(t).replace(/\s*г\.$/,'');
    button.setAttribute('aria-label','Дата трека по Баку, '+full.format(t));
    close();
  }
  button.onclick=()=>picker.hidden?show():close(true);
  by('month-back').onclick=()=>navigate(monthShift(focused,months?-12:-1));
  by('month-next').onclick=()=>navigate(monthShift(focused,months?12:1));
  title.onclick=()=>{months=!months;render(true)};
  by('yesterday').onclick=()=>commit(toDate(Date.parse(today())-day));
  by('pick-today').onclick=()=>commit(today());
  grid.onkeydown=e=>{
    const unit=months?3:7,steps={ArrowLeft:-1,ArrowRight:1,ArrowDown:unit,ArrowUp:-unit};
    const step=steps[e.key];
    let date;
    if(Number.isInteger(step))date=months?monthShift(focused,step):toDate(Date.parse(focused)+step*day);
    if(e.key==='PageUp'||e.key==='PageDown')date=monthShift(focused,(months||e.shiftKey?12:1)*(e.key==='PageUp'?-1:1));
    if(e.key==='Home')date=focused.slice(0,months?4:7)+(months?'-01-01':'-01');
    if(e.key==='End')date=months?focused.slice(0,4)+'-12-01':toDate(Date.parse(monthShift(focused.slice(0,7)+'-01',1))-day);
    if(!date)return;
    e.preventDefault();e.stopPropagation();navigate(date);
  };
  function outside(e){
    if(!picker.hidden&&!picker.contains(e.target)&&!button.contains(e.target))close();
  }
  document.addEventListener('pointerdown',outside,true);
  dialog.addEventListener('focusin',outside);
  dialog.addEventListener('scroll',place,{passive:true});
  host.addEventListener('resize',place,{passive:true});
  document.addEventListener('scroll',place,{passive:true,capture:true});
  host.visualViewport?.addEventListener('resize',place,{passive:true});
  host.visualViewport?.addEventListener('scroll',place,{passive:true});
  dialog.addEventListener('keydown',e=>{
    if(!picker.hidden&&e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true)}
  });
  dialog.addEventListener('cancel',e=>{if(!picker.hidden){e.preventDefault();close(true)}});
  dialog.addEventListener('close',()=>close());
  return {update,close,show};
};
})(window);
