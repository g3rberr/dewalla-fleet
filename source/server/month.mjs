// GlonassSoft API v3. Generated reports contain no credentials, coordinates,
// names, licence plates, addresses or inferred driver shifts.
const DAY=86400000, UTC4=14400000, TTL=1800000;
const midnight=ms=>Math.floor((ms+UTC4)/DAY)*DAY-UTC4;
const iso=ms=>new Date(ms).toISOString();
const localDay=ms=>iso(ms+UTC4).slice(0,10);
// On the 31st a rolling 30-date request drops the 1st. Keep the rolling
// baseline on all other dates. Never make a provider call larger than before.
const rollingStart=ms=>midnight(ms)-29*DAY;
const reportStart=ms=>rollingStart(ms)-(localDay(ms).endsWith('-31')?DAY:0);
const metric=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
function instant(v){
  if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT/.test(v))return NaN;
  // This installation echoes UTC request times without the trailing Z.
  return Date.parse(/(?:Z|[-+]\d\d:?\d\d)$/i.test(v)?v:v+'Z');
}
function list(rows,field){
  if(!Array.isArray(rows))throw Error('GPS_FORMAT');
  const grouped=new Map();
  for(const row of rows){
    if(row?.vehicleId==null||!Array.isArray(row[field]))continue;
    const id=String(row.vehicleId);
    grouped.set(id,grouped.has(id)?grouped.get(id).concat(row[field]):row[field]);
  }
  return grouped;
}
function moves(rows,from,to){
  const events=new Map();
  for(const row of rows||[]){
    const a=instant(row?.start),b=instant(row?.end);
    if(!(a>=from&&b>=a&&b<=to+1000))continue;
    // eventId describes an event type on some installations.
    const id=String(a)+'-'+String(b);
    events.set(id,{id,started_at:iso(a),ended_at:iso(b),distance_km:metric(row.mileage),
      moving_seconds:metric(row.duration)});
  }
  return [...events.values()].sort((a,b)=>a.started_at.localeCompare(b.started_at));
}
function periods(rows,from,to){
  const days=new Map();
  for(const row of rows||[]){
    const a=instant(row?.start),b=instant(row?.end);
    if(!(a>=from&&a<to&&b>a&&a===midnight(a)&&Math.abs(b-Math.min(to,a+DAY))<=1000))continue;
    const date=localDay(a);
    days.set(date, {date,distance_km:metric(row.mileage),
      engine_seconds:metric(row.motohours),idle_seconds:metric(row.idlingTime)});
  }
  return days;
}

// A cold start requests the newest five days first. Once all dates are
// present only the current open day and newly closed days need refreshing.
export async function collectMonth({items,post,now},prior,refresh=false) {
  const end=now,start=reportStart(now),moveStart=rollingStart(now),nDays=1+(midnight(now)-start)/DAY;
  const ids=items.map(x=>String(x.id));
  const usable=prior?.vehicles?.length===ids.length &&
    prior.vehicles.every(v=>ids.includes(v.id)) && Date.parse(prior.synced_at)<=now;
  const old=usable?prior:null;
  const sameDay=!!old&&midnight(Date.parse(old.synced_at))===midnight(now);
  const building=!!(old?.more && sameDay && Date.parse(old.range_start)===start);
  const recent=old && !old.more && sameDay && Date.parse(old.range_start)===start && end-Date.parse(old.synced_at)<TTL;
  if(recent&&!refresh)return old;
  const lastEnd=old?Date.parse(old.synced_at):0;
  let to=building?Date.parse(old.cursor):end;
  let from=Math.max(start,midnight(to-1)-4*DAY);
  if(!building && old && lastEnd>=start && midnight(lastEnd)>=from && !old.more)
    from=midnight(lastEnd);
  const vehicleIds=ids.map(x=>/^\d+$/.test(x)&&Number.isSafeInteger(+x)?Number(x):x);
  // Both boundaries are already UTC instants for local midnight in Baku.
  // GlonassSoft applies timezone to the query window AND returns wall times
  // with no offset. Request UTC so moves, daily totals and terminalMessages
  // all refer to the same instants. Convert only at the UI/calendar boundary.
  const base={vehicleIds,timezone:0};
  let events=null,prefix=null,warning;
  const savedFirst=v=>v && instant(v.coverage_from)<=start && instant(v.trips_as_of)>=moveStart &&
    instant(v.trips_as_of)<=instant(v.coverage_to) && instant(v.trips_as_of)<=now && Array.isArray(v.trips);
  const getMoves=async (a,b)=>list(await post('vehicles/moveStop',{...base,from:iso(a),to:iso(b),
    isAddStoppings:false,addressFormat:'[City]'}),'moves');
  const asOf=building?lastEnd:end;
  if(!building && ids.length){
    try{
      events=await getMoves(moveStart,end);
      // Warm rollover uses an already-observed closed first day. Cold starts
      // request an overlapping prefix, never a 31-day moveStop query. The two
      // series own disjoint *start* dates; conflicting fragments fail closed.
      if(moveStart>start && ids.some(id=>events.has(id)&&!savedFirst(old?.vehicles.find(v=>v.id===id))))
        prefix=await getMoves(start,midnight(now)-DAY);
    }catch(e){
      if(!['GPS_NETWORK','GPS_DENIED','GPS_FORMAT'].includes(e.message))throw e;
      warning=e.message;
    }
  }
  async function getDays(a,b){
    return list(await post('vehicles/mileageAndMotohours',{
      ...base,sampling:86400,from:iso(a),to:iso(b)}),'periods');
  }
  let stats=ids.length?await getDays(from,to):new Map();
  // A slice entirely before the first active day can return [] instead of
  // explicit zero rows. Include the first known active day for each missing
  // vehicle, then use only dated periods actually returned by the provider.
  const absent=ids.filter(id=>!stats.get(id)?.length);
  if(building && absent.length){
    const anchors=old.vehicles.filter(v=>absent.includes(v.id))
      .map(v=>v.days.find(d=>d.distance_km>0)?.date).filter(Boolean)
      .map(date=>instant(date+'T00:00:00+04:00')+DAY);
    if(anchors.length){
      const through=Math.min(asOf,start+30*DAY,Math.max(...anchors));
      if(through>to){
        const earlier=await getDays(start,through);
        // Keep the accepted overlap untouched. A partially returned vehicle
        // is not evidence that the whole fleet was stationary.
        if(ids.every(id=>earlier.get(id)?.length)){
          stats=earlier;from=start;
        }else for(const id of absent)if(earlier.get(id)?.length)stats.set(id,earlier.get(id));
      }
    }
  }
  if(ids.length&&!ids.some(id=>stats.has(id)))throw Error('GPS_FORMAT');
  // Backfill a missing historical slice during a later refresh. Keep this
  // separate from the open date to avoid repeatedly fetching all 30 days.
  let repair=null, missing;
  if(old && !building && !old.more && from>start){
    const sets=old.vehicles.map(v=>new Set(v.days.filter(d=>d.distance_km!=null).map(d=>d.date)));
    for(let d=start;d<from;d+=DAY){
      if(sets.some(set=>!set.has(localDay(d)))){missing=d;break}
    }
    if(missing!=null)try{
      repair=list(await post('vehicles/mileageAndMotohours',{...base,sampling:86400,
        from:iso(missing),to:iso(Math.min(missing+5*DAY,from))}),'periods');
    }catch(e){if(!['GPS_NETWORK','GPS_FORMAT'].includes(e.message))throw e;warning='GPS_GAP'}
  }
  const vehicles=ids.map(id=>{
    const prev=old?.vehicles.find(row=>row.id===id);
    const days=new Map((prev?.days||[]).filter(d=>d.date>=localDay(start)&&d.date<=localDay(end) &&
      (d.date<localDay(from)||instant(d.date+'T00:00:00+04:00')>=to)).map(d=>[d.date,d]));
    for(const [key,value] of periods(stats.get(id),from,to))days.set(key,value);
    if(repair)for(const [key,value] of periods(repair.get(id),missing,Math.min(missing+5*DAY,from))){
      if(value.distance_km!=null)days.set(key,value);
    }
    let coverFrom=moveStart;
    let trips;
    if(events?.has(id)){
      trips=moves(events.get(id),moveStart,end);
      if(moveStart>start){
        const prior=savedFirst(prev)?prev.trips:(prefix?.has(id)?moves(prefix.get(id),start,midnight(now)-DAY):null);
        if(prior){
          const first=prior.filter(t=>instant(t.started_at)>=start && instant(t.started_at)<moveStart &&
            instant(t.ended_at)>=instant(t.started_at) && instant(t.ended_at)<=end);
          // A provider that clips a trip at a range boundary can return a
          // second, overlapping fragment. Don't sum it or assert full coverage.
          if(!first.some(t=>instant(t.ended_at)>moveStart && trips.some(r=>r.started_at<t.ended_at))){
            trips=[...first,...trips];coverFrom=start;
          }
        }
      }
    }else{
      const previousFrom=instant(prev?.coverage_from);
      coverFrom=Number.isFinite(previousFrom)?Math.max(start,previousFrom):moveStart;
      trips=(prev?.trips||[]).filter(t=>instant(t.started_at)>=coverFrom);
    }
    return {id,days:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date)),
      trips,coverage_from:iso(coverFrom),coverage_to:iso(asOf),
      trips_as_of:events?.has(id)?iso(end):prev?.trips_as_of??null};
  });
  const more=!!ids.length && from>start && (building || !old || old.more ||
    Date.parse(old.range_start)>start || Date.parse(old.synced_at)<from);
  const incomplete=more||vehicles.some(v=>v.days.filter(d=>d.distance_km!=null).length!==nDays || v.trips_as_of!==iso(asOf) || instant(v.coverage_from)>start);
  return {vehicles,range_start:iso(start),synced_at:iso(asOf),more,cursor:iso(from),
    status:incomplete?'partial':'ok',warnings:warning?[warning]:building?old.warnings:[]};
}

// Persist a single replaceable encrypted summary in private R2. Keys are
// scoped to this installation and account, separately from session tokens.
export async function monthFile(env) {
  if(!env.BUCKET||!env.GPS_CACHE_KEY)return null;
  // Older encrypted reports were generated with a second +04:00 shift.
  // Make them unreadable to this build, replacing the same object on refresh.
  const enc=new TextEncoder(), keyName='fleet/rolling-30.v1';
  const raw=await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify(
    [keyName,'utc-v2',env.GPS_CACHE_KEY,env.GPS_LOGIN,env.GPS_PASSWORD])));
  const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
  return {
    async read(){
      const object=await env.BUCKET.get(keyName);
      if(!object)return null;
      const bytes=new Uint8Array(await object.arrayBuffer());
      const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},key,bytes.slice(12));
      const data=JSON.parse(new TextDecoder().decode(plain));
      return Array.isArray(data?.vehicles)&&Number.isFinite(Date.parse(data.synced_at))?data:null;
    },
    async save(data){
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,enc.encode(JSON.stringify(data)));
      const bytes=new Uint8Array(12+cipher.byteLength);
      bytes.set(iv);bytes.set(new Uint8Array(cipher),12);
      await env.BUCKET.put(keyName,bytes);
    },
  };
}

export function recentMonth(data,now){
  return data&&!data.more&&Date.parse(data.range_start)===reportStart(now)&&
    midnight(Date.parse(data.synced_at))===midnight(now)&&
    now-Date.parse(data.synced_at)<TTL && now>=Date.parse(data.synced_at);
}

// Keep daily provider totals and exact subperiods separate. Shift boundaries are
// read from the owner's ledger, never from URL parameters supplied by a viewer.
export async function dutyReport(report, shifts, run, limit=5){
  if(!Array.isArray(shifts)||!report?.vehicles?.length||report.more)return report;
  const jobs=[];
  let changed=!!report.intervals_more||!!report.intervals_incomplete;
  const vehicles=report.vehicles.map(v=>{
    const rows=shifts.filter(s=>String(s.vehicleId)===String(v.id));
    const days=v.days.map(d=>{
      const from=Date.parse(d.date+'T00:00:00+04:00'),to=Math.min(from+DAY,Date.parse(v.coverage_to||report.synced_at));
      const times=rows.map(s=>[Math.max(from,Date.parse(s.start?.at)),Math.min(to,s.end?Date.parse(s.end.at):to)])
        .filter(([a,b])=>Number.isFinite(b-a)&&b-a>=1000).sort((a,b)=>a[0]-b[0]);
      const spans=[];
      for(const [a,b] of times){
        const prev=spans.at(-1);
        if(prev&&prev[1]>=a)prev[1]=Math.max(prev[1],b);
        else spans.push([a,b]);
      }
      const cached=d.shift_intervals||[];
      if(!spans.length&&!cached.length)return d;
      const result={...d,shift_intervals:[]};
      for(const [a,b] of spans){
        const start=Math.floor(a/1000)*1000,end=Math.floor(b/1000)*1000;
        const old=cached.find(x=>instant(x.started_at)===start&&instant(x.ended_at)===end);
        if(old)result.shift_intervals.push(old);
        else jobs.push({start,end,id:String(v.id),row:result});
      }
      if(result.shift_intervals.length!==cached.length)changed=true;
      return result;
    });
    return {...v,days};
  });
  jobs.sort((x,y)=>y.start-x.start);
  let interrupted=false;
  if(jobs.length){
    try{
      await run(async ({items,post})=>{
        for(const {start,end,id,row} of jobs.slice(0,limit)){
          if(!items.some(c=>String(c.id)===id)||!/^\d{1,15}$/.test(id)){interrupted=true;continue}
          const reply=await post('vehicles/mileageAndMotohours',{
            vehicleIds:[Number(id)],timezone:0,sampling:86400,from:iso(start),to:iso(end)
          });
          const data=list(reply,'periods').get(id);
          const matches=data?.filter(p=>Math.abs(instant(p?.start)-start)<=1000&&Math.abs(instant(p?.end)-end)<=1000);
          // Some devices provide whole-day buckets regardless of the query.
          // Never classify these as work time or subtract them from the day.
          if(matches?.length!==1){interrupted=true;continue}
          const [p]=matches,seconds=(end-start)/1000;
          const engine=metric(p.motohours),idle=metric(p.idlingTime),distance=metric(p.mileage);
          const safeEngine=engine!=null&&engine<=seconds+1?engine:null;
          const safeIdle=idle!=null&&idle<=(safeEngine??seconds)+1?idle:null;
          if(distance==null&&safeEngine==null&&safeIdle==null){interrupted=true;continue}
          row.shift_intervals.push({started_at:iso(start),ended_at:iso(end),distance_km:distance,
            engine_seconds:safeEngine,idle_seconds:safeIdle});
          changed=true;
        }
      });
    }catch{interrupted=true}
  }
  if(!changed&&!jobs.length)return report;
  return {...report,vehicles,intervals_more:!interrupted&&jobs.length>limit,intervals_incomplete:interrupted};
}
