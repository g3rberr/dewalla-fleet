'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {datedRules}=require('../atlas/schedule.js');
const name='.dewalla-schedule.json',maxBytes=65536,maxRules=512;
const shape=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>keys.includes(k));
function parseSchedule(text){
  const data=JSON.parse(text);
  if(!shape(data,['version','rules'])||data.version!==1||!Array.isArray(data.rules)||data.rules.length>maxRules)throw Error('FORMAT');
  for(const r of data.rules){
    if(!shape(r,['from','to','start','end','source','vehicleId'])||
      (r.to!==null&&typeof r.to!=='string')||
      (r.vehicleId!==undefined&&(typeof r.vehicleId!=='string'||!/^[A-Za-z0-9._:-]{1,96}$/.test(r.vehicleId))))throw Error('FORMAT');
  }
  const rules=datedRules(data.rules);
  if(rules.length!==data.rules.length)throw Error('FORMAT');
  // Requiring reviewed date bands for each fleet/vehicle scope avoids using a
  // rule chosen by row order. Vehicle bands may override a fleet band.
  const scopes=new Map();
  for(const rule of rules){
    if(!scopes.has(rule.vehicleId))scopes.set(rule.vehicleId,[]);
    scopes.get(rule.vehicleId).push(rule);
  }
  for(const bands of scopes.values()){
    bands.sort((a,b)=>a.from.localeCompare(b.from));
    for(let i=1;i<bands.length;i++)if(!bands[i-1].to||bands[i].from<=bands[i-1].to)throw Error('OVERLAP');
  }
  return rules;
}
function scheduleConfig(directory){
  let fd;
  try{
    const dir=fs.lstatSync(directory);
    if(!dir.isDirectory()||dir.isSymbolicLink())throw Error('PATH');
    const file=path.join(directory,name);
    const entry=fs.lstatSync(file);
    if(!entry.isFile()||entry.nlink!==1||entry.size>maxBytes)throw Error('PATH');
    fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
    const actual=fs.fstatSync(fd);
    if(!actual.isFile()||actual.nlink!==1||actual.size>maxBytes||actual.dev!==entry.dev||actual.ino!==entry.ino)throw Error('PATH');
    const raw=Buffer.alloc(maxBytes+1);
    let size=0;
    while(size<raw.length){
      const n=fs.readSync(fd,raw,size,raw.length-size,null);
      if(!n)break;
      size+=n;
    }
    if(size>maxBytes)throw Error('SIZE');
    const rules=parseSchedule(new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(0,size)));
    return {scheduleConfig:'ready',scheduleRules:rules};
  }catch(e){
    return {scheduleConfig:e.code==='ENOENT'?'missing':'invalid',scheduleRules:[]};
  }finally{if(fd!==undefined)fs.closeSync(fd)}
}
module.exports={parseSchedule,scheduleConfig};
