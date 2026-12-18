;((host)=>{
'use strict';

// Local-only calculations for the single, ordered GPS window shown on the map.
// No extrapolation before the first or after the last sample.
const MAX_SAMPLES=7200, MAX_SPEED=220, MAX_INTERVAL=300000, SHORT_GAP=8000;
const EARTH_METRES=6371008.8, RAD=Math.PI/180, BAKU=14400000;
function number(input,min,max) {
  // Even a pasted string must be an entire decimal, not an expression,
  // exponent, hexadecimal number or locale-dependent spreadsheet formula.
  const n=typeof input==='number'?input:
    typeof input==='string' && input.length<=28 && /^-?\d+(?:\.\d+)?$/.test(input)?Number(input):NaN;
  return Number.isFinite(n) && n>=min && n<=max ? n : null;
}
function instant(value) {
  if(typeof value!=='string' || value.length>40)return null;
  const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):?(\d{2}))$/.exec(value);
  if(!m || +m[1]<1000 || +m[2]<1 || +m[2]>12 || +m[3]<1 ||
     +m[3]>new Date(Date.UTC(+m[1],+m[2],0)).getUTCDate() ||
     +m[4]>23 || +m[5]>59 || +m[6]>59 || +m[7]>14 || +m[8]>59 ||
     (+m[7]===14 && +m[8]!==0))return null;
  const time=Date.parse(value);
  return Number.isFinite(time)?time:null;
}
function read(row) {
  const lat=number(row?.latitude,-90,90),lon=number(row?.longitude,-180,180);
  const time=instant(row?.recorded_at);
  const valid=time!==null && lat!==null && lon!==null && (lat!==0 || lon!==0);
  const speed=number(row?.speed_kmh,0,MAX_SPEED);
  const course=number(row?.course_deg,0,360);
  return {lat,lon,time,valid,speed:valid?speed:null,course:course===360?0:course};
}
function rows(track) {
  if(!Array.isArray(track)||track.length>MAX_SAMPLES)return [];
  const samples=Array.from(track,read);
  // Cap each calendar day at 2400 readings across overnight shifts.
  if(samples.length>2400){
    let previous=-Infinity,day=-Infinity,count=0;
    for(const sample of samples){
      if(!sample.valid||sample.time<=previous)return [];
      previous=sample.time;
      const next=Math.floor((sample.time+BAKU)/86400000);
      if(next!==day)count=0;
      if(++count>2400)return [];
      day=next;
    }
  }
  return samples;
}
function metres(a,b) {
  // Haversine works across the antimeridian and near the poles.
  const y=Math.sin((b.lat-a.lat)*RAD/2),x=Math.sin((b.lon-a.lon)*RAD/2);
  const h=y*y+Math.cos(a.lat*RAD)*Math.cos(b.lat*RAD)*x*x;
  return 2*EARTH_METRES*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));
}
const highest=(x,y)=>x===null?y:y===null?x:Math.max(x,y);
const km=m=>Math.round(m*1000)/1000000;
function classify(a,b,elapsed,distance) {
  const peak=highest(a.speed,b.speed);
  const both=a.speed!==null && b.speed!==null;
  if(both && peak<=2)return distance<=35?'stop':'gap';
  if(both && a.speed>2 && b.speed>2)return 'move';
  // A transition with ambiguous displacement does not establish a stop.
  if(peak!==null && peak>2 && distance>=(both?10:25))return 'move';
  // A coarse track may still demonstrate travel through its coordinates.
  // This is a displacement measurement, not an instantaneous speed.
  if(!both && distance>=50 && distance*3600/elapsed>=3)return 'move';
  return 'gap';
}
function edgesOf(points,track){
  const edges=[];
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i];
    const elapsed=a.time!==null&&b.time!==null&&b.time>a.time?b.time-a.time:null;
    const length=a.valid&&b.valid?metres(a,b):null;
    // Never connect a genuine break, even if a speed reading looks fine.
    // Allow 12 metres of fix error on very short sampling intervals.
    const broken=!!track[i]?.gap_before||elapsed===null||elapsed>MAX_INTERVAL||
      length===null||length>MAX_SPEED*elapsed/3600+12;
    const missing=a.speed===null||b.speed===null;
    // A short lapse in the speed channel needs context. A start from rest,
    // a stop, or an unbounded run must not become movement by extrapolation.
    const kind=broken||missing&&elapsed<=SHORT_GAP?'gap':classify(a,b,elapsed,length);
    const ambiguous=kind==='gap'&&!broken&&(missing||(a.speed>2)!==(b.speed>2));
    edges.push({elapsed,length,kind,ambiguous,broken});
  }
  return edges;
}
function bearing(a,b){
  const u=a.lat*RAD,v=b.lat*RAD,d=(b.lon-a.lon)*RAD;
  return Math.atan2(Math.sin(d)*Math.cos(v),Math.cos(u)*Math.sin(v)-Math.sin(u)*Math.cos(v)*Math.cos(d))/RAD;
}
const angle=(a,b)=>Math.abs((a-b+540)%360-180);
// A measured zero normally means stopped. Treat just one zero as a possible
// dropout only if both GPS legs show a continuous drive in the same direction.
// These are conservative acceptance gates, not new speed or stop thresholds.
function throughZero(points,edges,reliable,i){
  const prior=points[i-2],a=points[i-1],z=points[i],b=points[i+1],next=points[i+2];
  if(!prior||!next||b.time-a.time>SHORT_GAP)return false;
  // Do not infer motion from a single moving fix at departure or arrival.
  if(!(prior.speed>=6&&a.speed>=6&&b.speed>=6&&next.speed>=6))return false;
  if(![i-2,i-1,i,i+1,i+2].every(reliable))return false;
  const before=edges[i-2],left=edges[i-1],right=edges[i],after=edges[i+1];
  if(before.kind!=='move'||after.kind!=='move'||before.broken||after.broken||
    left.broken||right.broken||before.length<=0||after.length<=0)return false;
  if(!left.elapsed||!right.elapsed||left.length<3||right.length<3)return false;
  const v=(a.speed+b.speed)/2;
  const first=left.length*3600/left.elapsed,second=right.length*3600/right.elapsed;
  // A real brake or restart leaves an appreciably shorter displacement on
  // at least one side. Check both legs independently, not only the chord.
  if(Math.abs(a.speed-b.speed)>.35*v||Math.abs(prior.speed-a.speed)>.5*v||
    Math.abs(next.speed-b.speed)>.5*v||Math.abs(first-v)>.3*v||Math.abs(second-v)>.3*v||
    Math.abs(first-second)>.35*v)return false;
  const incoming=bearing(a,z),outgoing=bearing(z,b);
  if(angle(incoming,outgoing)>25)return false;
  if(a.course!==null&&angle(a.course,incoming)>35||b.course!==null&&angle(b.course,outgoing)>35)return false;
  if(a.course!==null&&b.course!==null&&angle(a.course,b.course)>35)return false;
  // Course at a reported zero can itself have reset, so use successive
  // coordinate bearings plus the measured headings at moving endpoints.
  return true;
}
// Estimate the speed channel only at real, time-stamped GPS fixes. The 8 s
// limit applies to the whole bracket between two observed speeds, not every
// hop in a chain of missing values. Never manufacture a sampling cadence.
function estimateSpeeds(track,points,edges){
  const speeds=[];
  const reliable=i=>{
    const row=track[i];
    return points[i].valid&&row.ignition!==false&&!row.lbs_corrected&&
      number(row.satellites,0,255)!==0&&row.state!==2&&row.state!==3;
  };
  const interpolate=(left,right)=>{
    const a=points[left],b=points[right],span=b.time-a.time;
    for(let j=left+1;j<right;j++){
      speeds[j]=a.speed+(b.speed-a.speed)*(points[j].time-a.time)/span;
    }
    for(let j=left;j<right;j++){
      edges[j].kind='move';
      edges[j].estimated=true;
    }
  };
  for(let i=1;i<points.length;){
    if(points[i].speed===0&&throughZero(points,edges,reliable,i))interpolate(i-1,i+1);
    if(points[i].speed!==null){i++;continue}
    const left=i-1;
    while(i<points.length&&points[i].speed===null)i++;
    const right=i;
    if(left<1||right>=points.length)continue;
    const a=points[left],b=points[right],prior=points[left-1],span=b.time-a.time;
    // Two actual moving readings before the lapse distinguish sustained
    // motion from the first nonzero fix after a stop.
    if(!(prior.speed>2&&a.speed>2&&b.speed>2&&span>0&&span<=SHORT_GAP))continue;
    if(edges[left-1].kind!=='move'||edges[left-1].length<=0||!reliable(left-1)||!reliable(left))continue;
    // The GPS chord must support continued travel, not a few metres of
    // jitter while stopped. At least half of the integrated endpoint speed
    // must be backed by forward displacement over the whole interval.
    const expected=(a.speed+b.speed)*span/7200;
    if(metres(a,b)<expected/2)continue;
    let length=0,ok=true;
    for(let j=left+1;j<=right;j++){
      const edge=edges[j-1];
      // Corrupt readings and explicit discontinuities are not missing speed.
      if(edge.broken||!reliable(j)||j<right&&track[j].speed_kmh!=null){ok=false;break}
      length+=edge.length;
    }
    // A physically possible but large jump relative to both surrounding
    // speeds is still not credible evidence of continuous road travel.
    if(!ok||length>Math.max(a.speed,b.speed)*span/3600+12)continue;
    interpolate(left,right);
  }
  return speeds;
}
function analyze(track,{estimate=true}={}) {
  const points=rows(track);
  const parts=[],edges=edgesOf(points,track);
  const estimates=estimate?estimateSpeeds(track,points,edges):[];
  let maxSpeed=points[0]?.speed??null,distance=0,moving=0,stopped=0,unknown=0,estimated=0,hidden=0;
  let unknownDuration=false;
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i];
    maxSpeed=highest(maxSpeed,b.speed);
    const edge=edges[i-1],{elapsed,length,kind}=edge;
    if(kind==='move'){moving+=elapsed;distance+=length}
    else if(kind==='stop')stopped+=elapsed;
    else if(elapsed===null)unknownDuration=true;
    else unknown+=elapsed;
    // Keep original sample indices. Adjacent runs share one endpoint; their
    // time intervals and distances do not overlap.
    let part=parts[parts.length-1];
    if(!part || part.kind!==kind){
      part={kind,from:i-1,to:i,durationSec:0,distanceKm:kind==='gap'?null:0,maxSpeed:a.speed};
      if(edge.ambiguous&&kind==='gap')part.shortGap=true;
      parts.push(part);
    }
    if(!edge.ambiguous)delete part.shortGap;
    part.to=i;
    part.maxSpeed=highest(part.maxSpeed,b.speed);
    part.durationSec=elapsed===null||part.durationSec===null?null:part.durationSec+elapsed;
    if(kind==='move')part.distanceKm+=length;
    if(edge.estimated){
      estimated+=elapsed;
      part.estimatedSec=(part.estimatedSec||0)+elapsed;
    }
  }
  for(const part of parts){
    // Concise journal, full evidence. Explicit gaps and jumps keep their
    // gap classification and still break the map, graph and rule analysis.
    // Invalid timestamps have no known duration and must remain visible.
    if(part.kind==='gap'&&part.durationSec>0&&part.durationSec<=SHORT_GAP){
      part.omitFromLog=true;
      hidden+=part.durationSec;
    }else if(part.shortGap)delete part.shortGap;
    if(part.durationSec!==null)part.durationSec/=1000;
    if(part.estimatedSec)part.estimatedSec/=1000;
    if(part.distanceKm!==null)part.distanceKm=km(part.distanceKm);
  }
  const measured=moving+stopped>0;
  return {
    distanceKm:measured?km(distance):null,maxSpeed,
    movingSec:measured?moving/1000:null,stoppedSec:measured?stopped/1000:null,
    unknownSec:points.length<2||unknownDuration?null:unknown/1000,parts,
    ...(estimated?{estimatedSec:estimated/1000,estimates}:{}),
    ...(hidden?{hiddenSec:hidden/1000}:{})
  };
}

// The export contains only static headers, a generated UTC+4 timestamp and
// canonical finite numbers. No source strings are interpolated into cells.
const decimal=(n,digits)=>n===null?'':n.toFixed(digits).replace(/\.?0+$/,'').replace(/^-0$/,'0').replace('.',',');
function csv(track) {
  const lines=['Дата и время (Баку UTC+4);Широта;Долгота;Скорость (км/ч);Курс (°);Зажигание (1/0);Напряжение (мВ);Высота (м);Спутники'];
  // Export the entire capture, independent of the playback window and its
  // sampling resolution. False and zero are different from missing telemetry.
  for(const raw of Array.isArray(track)?track:[]){
    const p=read(raw);
    if(!p.valid)continue;
    const time=new Date(p.time+BAKU).toISOString().slice(0,19).replace('T',' ');
    const ignition=typeof raw.ignition==='boolean' ? Number(raw.ignition) : '';
    const voltage=number(raw.voltage_mv,0,100000);
    const altitude=number(raw.altitude_m,-12000,100000);
    const satellites=number(raw.satellites,0,255);
    lines.push([time,decimal(p.lat,7),decimal(p.lon,7),decimal(p.speed,2),decimal(p.course,2),
      ignition,decimal(voltage,3),decimal(altitude,3),Number.isInteger(satellites)?satellites:''].join(';'));
  }
  return '\uFEFF'+lines.join('\r\n')+'\r\n';
}
// Display-only window statistics using the same observed edges, never a
// guessed line through a GPS gap. Partial boundary edges are not prorated.
function windowStats(track,from,to){
  if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from)return null;
  const points=rows(track),edges=edgesOf(points,track);
  let covered=0,length=0,usable=0,lastEnd=from;
  for(let i=0;i<edges.length;i++){
    const a=points[i],b=points[i+1],e=edges[i];
    if(e.kind==='gap'||a.time<from||b.time>to||a.time<lastEnd)continue;
    lastEnd=b.time;covered+=e.elapsed;usable++;
    if(e.kind==='move')length+=e.length;
  }
  return {distanceKm:usable?km(length):null,coveredSec:covered/1000,
    missingSec:(to-from-covered)/1000,coverage:covered/(to-from)};
}
host.fleetTrip=Object.freeze({analyze,csv,windowStats});
})(typeof window==='undefined'?globalThis:window);
