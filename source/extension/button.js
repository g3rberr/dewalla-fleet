(()=>{
'use strict';
if(location.origin!=='https://cabinet.lukoil.az' ||
   !/^\/lk\/lk_pages\/reports\/cards_transactions(?:\/(?:index\.php)?)?$/.test(location.pathname))return;

const host=document.createElement('div');
host.style.cssText='all:initial!important;position:fixed!important;z-index:2147483645!important;right:14px!important;bottom:14px!important';
const root=host.attachShadow({mode:'closed'});
const create=(tag,txt,parent=root)=>{
  const el=document.createElement(tag);el.textContent=txt;parent.append(el);return el;
};
create('style',`
aside{display:grid;gap:10px;width:min(320px,calc(100vw - 64px));padding:15px 16px;font:500 13px/1.5 system-ui,sans-serif;
box-shadow:0 6px 26px #160d0a33;color:#fff8f1;background:#282320;border:1px solid #49403b;border-radius:16px}
button,select{color:#282320;background:#fff8f1;font:650 13px/1.5 system-ui,sans-serif;cursor:pointer;border:none;padding:9px 14px;border-radius:9px}
button:hover{background:#ff8269}button:disabled{opacity:.6}
p{color:#e1d7cf;margin:0} b{color:#ff8269}label{cursor:pointer;display:flex;align-items:center;gap:6px}
input{accent-color:#ed553e}select{width:100%;font-weight:550}
button.close{float:right;padding:0 5px;background:none;color:white;font-size:16px;line-height:1}
@media print{aside{display:none}}
`);
const card=create('aside',''), heading=create('div','',card);
const close=create('button','×',heading);close.className='close';close.setAttribute('aria-label','Скрыть и остановить воркер');
create('b','Dewalla Fleet',heading);
const status=create('p','Открой и сформируй отчёт. В Fleet попадут строки, видимые в таблице LUKOIL.',card);
status.setAttribute('role','status');
const destinationLabel=create('label','Вкладка назначения',card);destinationLabel.style.display='grid';destinationLabel.style.gap='5px';
const destination=create('select','',destinationLabel);destination.setAttribute('aria-label','Вкладка Dewalla Fleet');
const label=create('label','',card), follow=create('input','',label);follow.type='checkbox';
create('span','Обновлять отчёт и передавать новые строки каждые 10 минут',label);
const button=create('button','Передать в Fleet',card);
const errors={
 NO_REPORT:'Открой отчёт по операциям и дождись появления таблицы.',
 EMPTY:'В текущем отчёте нет операций для передачи.',
 LUKOIL_FORMAT:'Не удалось распознать таблицу. Проверь заголовки отчёта.',
 LUKOIL_SIZE:'Сократи период отчёта и повтори.',
 PAGES:'Не удалось прочитать все страницы. Покажи все строки в кабинете и повтори.',
 TARGET:'Открой панель Dewalla Fleet в этом браузере и выбери её во вкладке назначения.',
 NO_TARGET:'Открой панель Dewalla Fleet в этом профиле Chrome или Edge.',
 MULTIPLE:'Выбери нужную вкладку Dewalla Fleet.',
 REFRESH:'Обнови панель Dewalla Fleet и повтори передачу.',
 FILTERS:'Заполни начало и конец периода в отчёте, затем нажми «Тətbiq et».'
};
let busy=false,worker=null,signature='';
const workerErrors=new Set(['NO_REPORT','EMPTY','LUKOIL_FORMAT','LUKOIL_SIZE','PAGES']);

function setStatus(value){status.textContent=value}
function readFilters(){
  const ids=['cardId','posTrxType','siteId','dateStart','timeStart','dateEnd','timeEnd'];
  const values=Object.fromEntries(ids.map(id=>[id,document.getElementById(id)?.value ?? '']));
  if(!values.dateStart||!values.dateEnd)return null;
  return values;
}
function listTargets(){
  return chrome.runtime.sendMessage({type:'get-targets'}).then(result=>{
    const current=destination.value;
    destination.replaceChildren();
    for(const target of result?.targets||[]){
      const option=document.createElement('option');option.value=String(target.id);
      option.textContent=target.title+(target.view==='fuel'?' · Топливо':'');
      destination.append(option);
    }
    if(Array.from(destination.options).some(option=>option.value===current))destination.value=current;
    else {
      const fuel=Array.from(destination.options).find(option=>option.textContent.includes('· Топливо'));
      if(fuel)destination.value=fuel.value;
    }
    return destination.options.length>0;
  }).catch(()=>false);
}
function selectedTarget(){
  const id=Number(destination.value);
  return Number.isSafeInteger(id)&&id>0?id:null;
}
function notifyWorker(statusCode,error=''){
  return chrome.runtime.sendMessage({type:'worker-result',status:statusCode,error}).catch(()=>{});
}
async function stopWorker(quiet=false){
  worker=null;destination.disabled=false;
  await chrome.runtime.sendMessage({type:'worker-stop'}).catch(()=>{});
  if(!quiet) setStatus('Автообновление выключено.');
}
function tableText(){
  const table=document.querySelector('table#report');
  return table&&table.checkVisibility?.()?table.innerText:'';
}
function nextPage(){
  const candidates=[
    '#report_next','#report_wrapper .paginate_button.next','#report_paginate .next',
    '#report_wrapper [aria-label="Next"]','#report_wrapper [title="Next"]',
  ];
  for(const selector of candidates){
    const node=document.querySelector(selector);
    if(!node||!node.checkVisibility?.())continue;
    const disabled=node.disabled||node.getAttribute('aria-disabled')==='true'||
      node.classList.contains('disabled')||node.closest('.disabled');
    if(!disabled)return node;
  }
  return null;
}
function morePagesExpected(){
  const info=document.querySelector('#report_info')?.innerText||'';
  const nums=(info.match(/\d+/g)||[]).map(Number);
  if(/nəticədən/i.test(info)&&nums.length>=3)return nums[2]<nums[0];
  if(/entries|records|results/i.test(info)&&nums.length>=3)return nums[1]<nums[2];
  return false;
}
function waitForTableChange(previous,timeout=90000){
  return new Promise((resolve,reject)=>{
    const rootNode=document.body;
    let settled=false;
    const observer=new MutationObserver(()=>{
      const current=tableText();
      if(current&&current!==previous){finish(true)}
    });
    const timer=setTimeout(()=>finish(false),timeout);
    function finish(ok){
      if(settled)return;settled=true;clearTimeout(timer);observer.disconnect();
      ok?resolve():reject(Error('NO_REPORT'));
    }
    observer.observe(rootNode,{childList:true,subtree:true,characterData:true});
    const current=tableText();
    if(current&&current!==previous)finish(true);
  });
}
function uniqueKey(item){
  return JSON.stringify([item.id,item.occurred_at,item.card_suffix,item.vehicle_plate,
    item.station,item.fuel_type,item.liters,item.amount_azn]);
}
async function collectAllPages(){
  const refuels=new Map(),cards=new Map(),warnings=new Set();
  let skipped=0,pages=0,last=null;
  for(;pages<200;pages++){
    const page=readVisibleLukoilReport(document);
    for(const row of page.refuels)refuels.set(uniqueKey(row),row);
    for(const card of page.cards||[])cards.set(card.suffix||card.vehicle_plate||String(cards.size),card);
    for(const warning of page.warnings||[])warnings.add(warning);
    skipped+=Number(page.skipped)||0;
    last=page;
    const next=nextPage();
    if(!next){if(morePagesExpected())throw Error('PAGES');break}
    const previous=tableText();
    next.click();
    await waitForTableChange(previous);
  }
  if(pages>=200&&nextPage())throw Error('LUKOIL_SIZE');
  if(!refuels.size)throw Error('EMPTY');
  return {...last,refuels:Array.from(refuels.values()),cards:Array.from(cards.values()),
    warnings:Array.from(warnings),skipped,synced_at:new Date().toISOString()};
}
async function transferReport(report,targetId){
  const receipt=await chrome.runtime.sendMessage({type:'transfer-report',report,targetTabId:targetId});
  if(!receipt?.ok)throw Error(receipt?.error||'REFRESH');
  return receipt;
}
async function send(isAutomatic=false){
  if(busy)return;
  busy=true;button.disabled=true;
  try{
    if(!isAutomatic&&worker)await stopWorker(true);
    const targetId=isAutomatic?worker?.targetTabId:selectedTarget();
    if(!targetId)throw Error('NO_TARGET');
    setStatus(isAutomatic?'Обновляю отчёт в кабинете и собираю все страницы…':'Собираю все страницы отчёта…');
    const report=await collectAllPages();
    const nextSignature=JSON.stringify(report.refuels.map(uniqueKey));
    if(isAutomatic&&nextSignature===signature){
      setStatus('Новых изменений нет. Следующая проверка через 10 минут.');
      await notifyWorker('ok');return;
    }
    const receipt=await transferReport(report,targetId);
    signature=nextSignature;
    const sum=report.refuels.reduce((a,b)=>a+Math.round(b.amount_azn*100),0)/100;
    setStatus('Передано операций: '+report.refuels.length+' · '+sum.toLocaleString('ru-RU',{minimumFractionDigits:2})+' ₼'+
      (report.skipped?' · пропущено строк: '+report.skipped:''));
    if(isAutomatic){
      await notifyWorker('ok');
      setStatus('Отчёт обновлён · '+report.refuels.length+' операций · следующая проверка через 10 минут.');
    }else if(follow.checked){
      const filters=readFilters();
      if(!filters)throw Error('FILTERS');
      const result=await chrome.runtime.sendMessage({type:'worker-start',targetTabId:receipt.tabId,filters});
      if(!result?.ok)throw Error(result?.error||'REFRESH');
      worker=result.worker;
      destination.disabled=true;
      setStatus('Воркер включён. Он обновит этот отчёт и передаст все страницы через 10 минут. Пароль остаётся только в сессии кабинета.');
    }
  }catch(error){
    const code=errors[error?.message]?error.message:'REFRESH';
    setStatus(errors[code]);
    if(isAutomatic){worker=null;follow.checked=false;await notifyWorker('error',workerErrors.has(code)?code:'REFRESH')}
    else if(follow.checked){follow.checked=false;await stopWorker(true)}
  }finally{busy=false;button.disabled=false}
}
async function applyFiltersAndRefresh(filters){
  const fields=['cardId','posTrxType','siteId','dateStart','timeStart','dateEnd','timeEnd'];
  for(const id of fields){
    const control=document.getElementById(id);
    if(!control)throw Error('NO_REPORT');
    control.value=filters[id];
    control.dispatchEvent(new Event(control.tagName==='SELECT'?'change':'input',{bubbles:true}));
    if(control.tagName==='INPUT')control.dispatchEvent(new Event('change',{bubbles:true}));
  }
  const button=document.getElementById('submitBtn');
  if(!button||button.disabled)throw Error('NO_REPORT');
  const previous=tableText();
  const wait=waitForTableChange(previous);
  button.click();
  await wait;
}
async function restoreWorker(){
  const result=await chrome.runtime.sendMessage({type:'worker-state'}).catch(()=>null);
  if(!result?.worker)return;
  worker=result.worker;
  destination.disabled=true;
  follow.checked=true;
  await listTargets();
  if(Array.from(destination.options).some(option=>option.value===String(worker.targetTabId)))
    destination.value=String(worker.targetTabId);
  setStatus('Воркер обновляет отчёт через браузерную сессию LUKOIL…');
  try{
    let haveRows=false;
    try{haveRows=readVisibleLukoilReport(document).refuels.length>0}catch{}
    if(!haveRows)await applyFiltersAndRefresh(worker.filters);
    await send(true);
  }catch(error){
    const code=errors[error?.message]?error.message:'REFRESH';
    worker=null;destination.disabled=false;follow.checked=false;setStatus(errors[code]);
    await chrome.runtime.sendMessage({type:'worker-result',status:'error',error:workerErrors.has(code)?code:'REFRESH'}).catch(()=>{});
  }
}
follow.onchange=async()=>{
  if(!follow.checked)await stopWorker();
  else setStatus('Сначала нажми «Передать в Fleet» на сформированном отчёте.');
};
button.onclick=event=>{if(event.isTrusted)send(false)};
close.onclick=()=>{follow.checked=false;stopWorker(true);host.remove()};
destination.onfocus=listTargets;
listTargets();
document.body.append(host);
restoreWorker();
})();
