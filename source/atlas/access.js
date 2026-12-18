;(()=>{
'use strict';
// Credentials are submitted directly to the same-origin server. The only inter-tab
// message is a one-time event id; no credentials, account names or vehicle ids.
const changeKey='dewalla.session.changed.v1';
let navigating=false, signingOut=false, channel;
function leave(route=''){
 if(navigating)return;
 navigating=true;
 document.documentElement.classList.add('auth-moving');
 location.replace(location.pathname+route);
}
function changed(route){
 const event=crypto.randomUUID?.()||String(Date.now());
 try{localStorage.setItem(changeKey,event)}catch{}
 try{channel?.postMessage(event)}catch{}
 leave(route)
}
function watch(){
 window.addEventListener('storage',e=>{if(e.key===changeKey&&e.newValue)leave()});
 try{
  channel=new BroadcastChannel(changeKey);
  channel.onmessage=()=>leave();
 }catch{}
 // Protect back/forward snapshots even if a different tab changed the account.
 window.addEventListener('pagehide',e=>{
  if(e.persisted)document.documentElement.classList.add('auth-moving');
 });
 window.addEventListener('pageshow',e=>{
  if(e.persisted)location.reload()
 })
}
async function request(action,data){
 return fetch('/api/auth/'+action,{
  method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
  referrerPolicy:'same-origin',signal:AbortSignal.timeout(20000),
  headers:{'X-Fleet-View':'1','Content-Type':'application/json','Accept':'application/json'},
  body:JSON.stringify(data)
 })
}
function exit(icon,variant=''){
 return '<button type="button" class="auth-out '+variant+'" data-ui="logout" aria-label="Выйти из аккаунта" title="Выйти из аккаунта">'+icon('log-out',19)+'<span>Выйти</span></button>'
}
async function logout(ctx,button){
 if(signingOut||!ctx.crew?.passwordLogin)return;
 signingOut=true;
 if(button)button.disabled=true;
 try{
  const res=await request('logout',{});
  if(!res.ok&&res.status!==401)throw Error('logout');
  changed('');
 }catch{
  signingOut=false;
  if(button)button.disabled=false;
  ctx.toast('Не удалось выйти. Проверьте подключение и повторите.')
 }
}
// The same curves define the contour lines, the routes and the moving lights.
const north='M-35 232C126 240 18 105 165 103S296 -10 402 -25';
const south='M65 545C178 397 320 512 351 367S484 315 522 194';
const contour=(path,dir)=>Array.from({length:13},(_,i)=>
 '<path d="'+path+'" transform="translate('+dir*(i*6-26)+' '+dir*(i*9-27)+')" opacity="'+(.25+Math.sin(i/13*Math.PI)*.65).toFixed(2)+'"/>').join('');
function lane(path,dir,x,y){
 return '<div class="auth-lane" aria-hidden="true">'+
  '<svg class="auth-road" viewBox="0 0 480 500" preserveAspectRatio="none" fill="none">'+
  '<g class="auth-terrain" stroke="currentColor" stroke-width=".92">'+contour(path,dir)+'</g>'+
  '<g class="auth-route" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path pathLength="1" d="'+path+'"/></g>'+
  '<circle class="auth-stops" stroke-width="2" stroke="currentColor" cx="'+x+'" cy="'+y+'" r="4.3"/></svg>'+
  '<i class="auth-ray"></i><i class="auth-ray"></i><i class="auth-beacon"></i></div>'
}
const road='<div class="auth-landscape">'+lane(north,-1,165,103)+lane(south,1,351,367)+'</div>';
// Read the actual SVG only during setup. Project samples onto the responsive
// card and use screen-space distances to keep the lights at constant speed.
const routeSamples=new WeakMap();
function routeFrames(path,reverse,w,h){
 if(!routeSamples.has(path)){
  const length=path.getTotalLength();
  routeSamples.set(path,Array.from({length:101},(_,i)=>path.getPointAtLength(length*i/100)))
 }
 const curve=routeSamples.get(path),samples=[],frames=[[],[],[]];
 let total=0;
 for(let i=0;i<curve.length;i++){
  const p=curve[reverse?curve.length-1-i:i];
  const x=p.x*w/480,y=p.y*h/500,prev=samples.at(-1);
  if(prev)total+=Math.hypot(x-prev.x,y-prev.y);
  samples.push({x,y,at:total})
 }
 if(!total)return null;
 const step=Math.min(13,total*.026);
 function behind(i,amount){
  const at=Math.max(0,samples[i].at-amount);
  while(i>1&&samples[i-1].at>=at)i--;
  const p=samples[i-1],q=samples[i],t=(at-p.at)/(q.at-p.at||1);
  return {x:p.x+(q.x-p.x)*t,y:p.y+(q.y-p.y)*t}
 }
 const place=p=>'translate3d('+p.x.toFixed(2)+'px,'+p.y.toFixed(2)+'px,0)';
 for(let i=0;i<samples.length;i++){
  const p=samples[i],offset=p.at/total;
  const mid=i?behind(i,step):p,tail=i?behind(i,2*step):p;
  function ray(a,b){
   const dx=b.x-a.x,dy=b.y-a.y;
   let angle=Math.atan2(dy,dx);
   // The returning lane faces left. Avoid a full turn at the -π / π seam.
   if(reverse&&angle<0)angle+=Math.PI*2;
   return {offset,transform:place(a)+' rotate('+angle+'rad) scaleX('+Math.hypot(dx,dy)/14+')'}
  }
  frames[0].push(ray(tail,mid));
  frames[1].push(ray(mid,p));
  frames[2].push({offset,transform:place(p)})
 }
 return frames
}
function animateHero(hero,icon){
 const control=hero.querySelector('.auth-motion-toggle');
 const sign=hero.querySelector('.auth-sign'),land=hero.querySelector('.auth-landscape');
 const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
 const lanes=Array.from(land.children);
 let paused=false,onscreen=true,runs=[],size='',frame=0;
 const stopped=()=>motion.matches||paused||!onscreen||document.hidden;
 function center(){
  if(frame)cancelAnimationFrame(frame);
  frame=0;sign.style.removeProperty('transform');land.style.removeProperty('transform')
 }
 function rebuild(){
  if(motion.matches||!lanes[0].animate)return;
  const w=lanes[0].offsetWidth,h=lanes[0].offsetHeight;
  if(!w||!h||size===w+'x'+h)return;
  const old=runs;
  runs=[];
  try{
   lanes.forEach((lane,i)=>{
    const frames=routeFrames(lane.querySelector('.auth-route path'),i===1,w,h);
    if(!frames)throw Error('empty path');
    const duration=i?11900:9800;
    const time=old[i*3]?.currentTime??duration*(i ? .33 : .47);
    lane.querySelectorAll('i').forEach((el,k)=>{
     const anim=el.animate(frames[k],{duration,iterations:Infinity,easing:'linear'});
     runs.push(anim);
     anim.currentTime=time;
     if(stopped())anim.pause()
    })
   });
   size=w+'x'+h;land.classList.add('auth-running')
  }catch{
   for(const a of runs)a.cancel();
   runs=[];size='';land.classList.remove('auth-running')
  }
  for(const a of old)a.cancel()
 }
 function sync(){
  control.hidden=motion.matches;
  control.title=paused?'Продолжить анимацию':'Приостановить анимацию';
  control.setAttribute('aria-label',control.title);
  control.innerHTML=icon(paused?'play':'pause',15);
  hero.dataset.paused=String(stopped());
  if(motion.matches){
   for(const a of runs)a.cancel();
   runs=[];size='';land.classList.remove('auth-running')
  }else if(!runs.length)rebuild();
  for(const a of runs)stopped()?a.pause():a.play();
  if(stopped())center()
 }
 control.onclick=()=>{paused=!paused;sync()};
 hero.addEventListener('pointermove',e=>{
  if(e.pointerType!=='mouse'||stopped()||frame)return;
  frame=requestAnimationFrame(()=>{
   frame=0;
   const box=hero.getBoundingClientRect();
   if(!box.width||!box.height||stopped())return;
   const x=(e.clientX-box.left)/box.width-.5,y=(e.clientY-box.top)/box.height-.5;
   sign.style.transform='translate3d('+10*x+'px,'+8*y+'px,0)';
   land.style.transform='translate3d('+-16*x+'px,'+-12*y+'px,0)'
  })
 });
 hero.addEventListener('pointerleave',center);
 document.addEventListener('visibilitychange',sync);
 motion.addEventListener?.('change',sync);
 if(window.ResizeObserver)new ResizeObserver(rebuild).observe(lanes[0]);
 else window.addEventListener('resize',rebuild);
 if(window.IntersectionObserver)new IntersectionObserver(([entry])=>{
  if(onscreen!==entry.isIntersecting){onscreen=entry.isIntersecting;sync()}
 }).observe(hero);
 sync()
}
function login(app,ctx){
 document.title='Вход · Dewalla Fleet';
 document.documentElement.dataset.page='login';
 const {icon}=ctx;
 // The startup logo may still be fading in when the identity check completes.
 // Reuse the elapsed time instead of replaying the entrance over the form.
 const intro=app.querySelector('.a-loading .auth-sign img');
 const elapsed=intro?.getAnimations?.()[0]?.currentTime??0;
 app.innerHTML='<section class="auth-screen"><div class="auth-card">'+
  '<div class="auth-hero">'+road+'<div class="auth-sign"><div class="auth-emblem"><img src="/dewalla.svg" width="108" height="108" alt="" fetchpriority="high"></div>'+
  '<div class="auth-brand">Dewalla<span>Fleet</span></div></div>'+
  '<button class="auth-motion-toggle" type="button" hidden></button></div>'+
  '<button class="auth-theme" data-ui="theme" type="button" title="Сменить тему" aria-label="Сменить тему">'+icon(document.documentElement.classList.contains('light')?'moon':'sun',20)+'</button>'+
  '<form class="auth-form" method="post" autocomplete="on" aria-labelledby="auth-title">'+
  '<h1 id="auth-title">Вход в кабинет</h1>'+
  '<div class="auth-group"><label for="auth-login">Госномер или имя владельца</label><div class="auth-entry">'+icon('user-round',19)+
   '<input id="auth-login" name="login" type="text" required autocapitalize="off" spellcheck="false" autocorrect="off" autocomplete="username" placeholder="Номер или имя" aria-describedby="auth-message"></div></div>'+
  '<div class="auth-group"><label for="auth-password">Пароль</label><div class="auth-entry">'+icon('lock',18)+
   '<input id="auth-password" name="password" type="password" required autocomplete="current-password" placeholder="Введите пароль" aria-describedby="auth-message">'+
   '<button class="auth-eye" type="button" aria-label="Показать пароль" aria-pressed="false" title="Показать пароль">'+icon('eye',19)+'</button></div></div>'+
  '<p id="auth-message" role="alert"></p>'+
  '<button class="auth-send" type="submit">Войти</button></form></div></section>';
 const field=s=>app.querySelector(s), form=field('.auth-form'), eye=field('.auth-eye');
 const user=field('#auth-login'),pass=field('#auth-password'),alert=field('#auth-message'),send=field('.auth-send');
 let waiting=false;
 function visible(show){
  pass.type=show?'text':'password';
  eye.setAttribute('aria-pressed',String(show));
  eye.title=show?'Скрыть пароль':'Показать пароль';eye.setAttribute('aria-label',eye.title)
 }
 eye.onclick=()=>visible(pass.type==='password');
 function clear(){
  alert.textContent='';user.setCustomValidity('');
  user.removeAttribute('aria-invalid');pass.removeAttribute('aria-invalid')
 }
 form.oninput=clear;
 form.onsubmit=async e=>{
  e.preventDefault();
  if(waiting)return;
  clear();
  if(!user.value.trim())user.setCustomValidity('Введите госномер или имя владельца.');
  if(!form.reportValidity())return;
  waiting=true;
  visible(false);
  send.disabled=eye.disabled=user.readOnly=pass.readOnly=true;
  send.textContent='Проверяем…';form.setAttribute('aria-busy','true');
  try{
   const res=await request('login',{login:user.value.trim(),password:pass.value});
   if(res.ok){
    const data=await res.json();
    if(data.role==='driver'||data.role==='owner'){
     pass.value='';user.value='';
     changed(data.role==='driver'?'?view=driver':'?view=overview');
     return
    }
   }
   if(res.status===401){
    pass.value='';
    user.setAttribute('aria-invalid','true');pass.setAttribute('aria-invalid','true');
    alert.textContent='Проверьте номер или имя и пароль.';
   }else if(res.status===429)alert.textContent='Слишком много попыток. Попробуйте позже.';
   else alert.textContent='Вход временно недоступен. Повторите попытку позже.';
  }catch{alert.textContent='Не удалось подключиться. Проверьте интернет и повторите.'}
  finally{
   if(!navigating){
    send.disabled=eye.disabled=user.readOnly=pass.readOnly=false;
    waiting=false;send.textContent='Войти';form.removeAttribute('aria-busy');
    if(!pass.value)pass.focus()
   }
  }
 };
 animateHero(field('.auth-hero'),icon);
 const sign=field('.auth-sign');
 if(elapsed>0)sign.style.setProperty('--auth-elapsed',-Math.min(800,elapsed)+'ms');
 window.addEventListener('pagehide',()=>{pass.value='';user.value=''},{once:true});
}
window.AtlasAccess=Object.freeze({login,logout,exit,watch,leave});
})();
