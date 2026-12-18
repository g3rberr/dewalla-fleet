(()=>{
'use strict';
const fleetOrigins=new Set([
  'https://dewalla-fleet-view-61894.nanazon137.chatgpt.site',
  'http://127.0.0.1:3000',
]);
const fleet=location.origin;
if(!fleetOrigins.has(fleet) || window.top!==window)return;
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(sender.id!==chrome.runtime.id||m?.type!=='receive-report'||!m.report?.refuels?.length)return false;
  const nonce=crypto.randomUUID();
  function finish(ok){
    window.removeEventListener('message',onReceipt);
    clearTimeout(deadline);
    reply({ok});
  }
  function onReceipt(event){
    if(event.source===window&&event.origin===fleet&&event.data?.type==='dewalla-tab-received'&&event.data.nonce===nonce)
      finish(event.data.ok===true);
  }
  const deadline=setTimeout(()=>finish(false),4000);
  window.addEventListener('message',onReceipt);
  window.postMessage({type:'dewalla-visible-report',nonce,report:m.report},fleet);
  return true;
});
})();
