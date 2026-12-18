const DAY = 86_400_000;
const BAKU = 4 * 60 * 60_000;
const WINDOW = 180_000;
const RADIUS = 300;
const MAX_DAYS = 31;
const MAX_VEHICLES = 24;
const MAX_READS = 120;

const text = value => typeof value === 'string' ? value.trim().slice(0, 180) : '';
const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const vehicleId = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,96}$/.test(value) ? value : '';
const plate = value => {
  const match = /^(\d{2})[ -]?([A-Z]{2})[ -]?(\d{3})$/.exec(text(value).toUpperCase());
  return match ? match.slice(1).join('-') : '';
};
const coords = value => {
  const latitude = number(value?.latitude), longitude = number(value?.longitude);
  return latitude === null || longitude === null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 ||
    (!latitude && !longitude) ? null : {latitude, longitude};
};
const pointTime = value => {
  if (typeof value !== 'string' || value.length > 40) return NaN;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : NaN;
};
const localDay = value => {
  const at = pointTime(value);
  return Number.isFinite(at) ? new Date(at + BAKU).toISOString().slice(0, 10) : '';
};
const dayRange = (now, count) => {
  const today = new Date(now + BAKU).toISOString().slice(0, 10);
  const start = new Date(Date.parse(today + 'T00:00:00Z') - (count - 1) * DAY).toISOString().slice(0, 10);
  return {today, start};
};

function normalizedName(value) {
  return text(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/ə/g, 'e').replace(/ı/g, 'i')
    .replace(/\b(?:lukoil|azs|ydm|station|fuel|yanacaqdoldurma|baki|baku|yolu|road|street|km)\b/gu, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function stationCode(value, purchase = false) {
  const source = text(value).toUpperCase().normalize('NFC').replace(/Ё/g, 'Е').replace(/Ф/g, 'F').replace(/А(?=\s*$)/g, 'A').replace(/[‐‑‒–—−]/g, '-');
  const pattern = purchase
    ? /^(?:АЗС|AZS)\s*[-:#№]?\s*(\d{1,3})\s*([AF])?$/u
    : /(?:№\s*(?:(?:АЗС|AZS)\s*)?|(?:АЗС|AZS)\s*(?:№|NO\.?)?\s*[-:#]?)(\d{1,3})\s*([AF])?$/u;
  const match = pattern.exec(source);
  return match ? match[1] + (match[2] || '') : '';
}

function isAzerbaijanStation(row) {
  const postcode = text(row?.post_code).toUpperCase();
  if (/^AZ(?:\b|\s|-)/u.test(postcode)) return true;
  const city = text(row?.city).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/ə/g, 'e').replace(/ı/g, 'i').replace(/[^a-z0-9]+/g, ' ').trim();
  const places = [
    'baku','baki','absheron','abseron','sumgayit','sumqayit','xirdalan','ganja','ganca',
    'gyandzha','goygol','yevlax','barda','xachmaz','khachmaz','tovuz','qazax','gazax',
    'guba','quba','shamakha','shamakhi','gabala','agjabedi','agdash','masalli','lankaran',
    'lenkoran','beylagan','sabirabad','salyan','bilasuvar','seki','sheki','mingachevir',
    'mingecevir','nakhchivan','naxcivan','jabrayil','shusha','susa','zagatala','balakan',
    'shamkir','samukh','imishli','agdam','agstafa','goychay','goycay','neftchala','ordubad',
  ];
  return places.some(place => city === place || city.startsWith(place + ' '));
}

function distance(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 12_742_017.6 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
}

function stationFor(name, stations) {
  const code = stationCode(name, true);
  const official = Array.isArray(stations?.candidates) ? stations.candidates.filter(row =>
    row?.source === 'lukoil_locator' && isAzerbaijanStation(row) && stationCode(row.name) === code
  ) : [];
  if (code && official.length) {
    const locations = [];
    for (const row of official) {
      const location = coords(row);
      if (location && !locations.some(item => distance(item, location) <= 12)) locations.push(location);
      if (locations.length > 1) return null;
    }
    return locations.length === 1 ? locations[0] : null;
  }
  const query = normalizedName(name);
  if (!query || !Array.isArray(stations?.candidates)) return null;
  const candidates = stations.candidates.filter(row => {
    const title = text(row?.name);
    return row?.source !== 'lukoil_locator' && /lukoil/i.test(title) && coords(row);
  });
  const exact = candidates.filter(row => normalizedName(row.name) === query);
  let matches = exact;
  if (!matches.length) {
    const wanted = query.split(' ').filter(Boolean);
    if (!wanted.length) return null;
    matches = candidates.filter(row => {
      const available = normalizedName(row.name).split(' ');
      return wanted.every(token => available.includes(token)) || available.every(token => wanted.includes(token));
    });
  }
  if (!matches.length) return null;
  const distinct = [];
  for (const row of matches) {
    const location = coords(row);
    if (!distinct.some(item => distance(item, location) <= 12)) distinct.push(location);
    if (distinct.length > 1) return null;
  }
  return distinct.length === 1 ? distinct[0] : null;
}

function strictStationFor(name, stations) {
  const code=stationCode(name,true);
  const official=code && Array.isArray(stations?.candidates) ? stations.candidates.filter(row=>
    row?.source==='lukoil_locator' && isAzerbaijanStation(row) && stationCode(row.name)===code) : [];
  if(!official.length){
    // A partner/unknown station name cannot be treated as a branch of
    // LUKOIL just because a tracker happened to pass one of its locations.
    return {station:null,blocked:!code};
  }
  const points=[];
  for(const row of official){
    const p=coords(row);
    if(!p)return {station:null,blocked:true};
    if(!points.some(other=>distance(p,other)<=12))points.push(p);
  }
  return points.length===1?{station:points[0],blocked:false}:{station:null,blocked:true};
}

function knownLukoilStations(stations) {
  if (!Array.isArray(stations?.candidates)) return [];
  const points=[];
  for (const row of stations.candidates) {
    const location=coords(row);
    if (!location || (row?.source==='lukoil_locator' ? !isAzerbaijanStation(row) : !/lukoil/i.test(text(row?.name)))) continue;
    if (!points.some(item=>distance(item,location)<=12)) points.push(location);
  }
  return points;
}

function nearestFix(track, occurredAt, stationary = true) {
  if (!Array.isArray(track)) return null;
  let best = null, delta = Infinity, ambiguous = false;
  for (const row of track) {
    const at = pointTime(row?.recorded_at), where = coords(row);
    if (!Number.isFinite(at) || !where || row?.lbs_corrected === true || row?.satellites === 0) continue;
    const offset = Math.abs(at - occurredAt);
    if (offset > WINDOW) continue;
    const speed = number(row?.speed_kmh);
    if (stationary && speed !== null && speed > 15) continue;
    if (offset < delta) {
      best = {...where, at, speed};
      delta = offset;
      ambiguous = false;
    } else if (offset === delta && best && (best.latitude !== where.latitude || best.longitude !== where.longitude)) {
      ambiguous = true;
    }
  }
  return best && !ambiguous ? {...best, delta} : null;
}

function transactionKey(sale) {
  return [text(sale?.id), text(sale?.card_id), text(sale?.card_suffix ?? sale?.suffix),
    text(sale?.occurred_at), text(sale?.station)].join('|');
}

function cacheWrite(cache, key, value, expires) {
  if (!(cache instanceof Map)) return;
  cache.set(key, {value, expires});
  while (cache.size > 3000) cache.delete(cache.keys().next().value);
}

/**
 * Attach a vehicle only when one GPS vehicle is uniquely near the purchase's
 * mapped LUKOIL station, or near a known LUKOIL station when its branch code is
 * absent from the locator. GPS tracks are read for the Baku day and discarded.
 */
export async function bindFuelReport(report, {
  vehicles = [], stations, readDay, now = Date.now(), cache = new Map(), requireAllFixes = false, strictStationEvidence = false,
} = {}) {
  if (!Array.isArray(report?.refuels) || typeof readDay !== 'function') return report;
  const range = dayRange(now, MAX_DAYS);
  const cars = vehicles.map(row => ({
    id: vehicleId(row?.id), plate: plate(row?.plate_number ?? row?.plate), name: text(row?.name),
  })).filter(row => row.id && row.plate);
  const output = report.refuels.map(sale => ({...sale}));
  const lukoilStations=knownLukoilStations(stations);
  const pending = new Map();
  let eligible = 0, stationUnmatched = 0, stationCodeUnmatched = 0, skipped = 0, reads = 0, matched = 0, negativeCache = 0;

  for (const sale of output) {
    if (sale.vehicle_id || plate(sale.vehicle_plate)) continue;
    const date = localDay(sale.occurred_at);
    if (!date || date < range.start || date > range.today) continue;
    eligible++;
    const strict=strictStationEvidence?strictStationFor(sale.station,stations):null;
    if(strict?.blocked){stationUnmatched++;stationCodeUnmatched++;continue}
    const station = strict?strict.station:stationFor(sale.station, stations);
    if (!station) {
      stationUnmatched++;
      if (stationCode(sale.station,true)) stationCodeUnmatched++;
      if (!lukoilStations.length) continue;
    }
    const key = transactionKey(sale), saved = cache.get(key);
    if (saved?.expires > now) {
      if (saved.value) { Object.assign(sale, saved.value); matched++; }
      else negativeCache++;
      continue;
    }
    if (!pending.has(date)) pending.set(date, []);
    pending.get(date).push({sale, station, locations:lukoilStations, key, at: pointTime(sale.occurred_at)});
  }

  const partialDates = new Set();
  for (const [date, sales] of pending) {
    if (!cars.length || cars.length > MAX_VEHICLES || reads + cars.length > MAX_READS) {
      skipped += sales.length;
      partialDates.add(date);
      continue;
    }
    const tracks = new Map();
    let complete = true;
    for (const car of cars) {
      reads++;
      let result;
      try { result = await readDay(car.id, date); }
      catch { result = null; }
      if (!Array.isArray(result?.track)) {
        complete = false;
        break;
      }
      tracks.set(car.id, result.track);
    }
    if (!complete) {
      skipped += sales.length;
      partialDates.add(date);
      continue;
    }

    for (const item of sales) {
      // The split bridge must be able to rule out all authorized fleet
      // vehicles. An empty/out-of-time track is not absence near this sale.
      if (requireAllFixes && !cars.every(car => nearestFix(tracks.get(car.id), item.at, false))) {
        skipped++;
        partialDates.add(date);
        continue;
      }
      const candidates = [];
      for (const car of cars) {
        const fix = nearestFix(tracks.get(car.id), item.at);
        if (!fix) continue;
        const locations=item.station?[item.station]:item.locations;
        const metres=Math.min(...locations.map(location=>distance(fix,location)));
        if (metres <= RADIUS) candidates.push({car, metres, seconds:fix.delta / 1000,
          method:item.station?'gps_station_code':'gps_station_location'});
      }
      if (candidates.length !== 1) {
        cacheWrite(cache, item.key, null, now + 60 * 60_000);
        continue;
      }
      const [{car, metres, seconds, method}] = candidates;
      const binding = {
        vehicle_id: car.id,
        vehicle_plate: car.plate,
        vehicle_name: car.name || null,
        binding_source: method,
        binding_distance_m: Math.round(metres),
        binding_time_delta_seconds: Math.round(seconds),
      };
      Object.assign(item.sale, binding);
      cacheWrite(cache, item.key, binding, now + DAY);
      matched++;
    }
  }

  const ambiguousOrUnmatched = Math.max(0, eligible - matched - skipped - stationUnmatched);
  return {
    ...report,
    refuels: output,
    binding_status: partialDates.size || stationUnmatched || stationCodeUnmatched || ambiguousOrUnmatched ||
      !Array.isArray(stations?.candidates) || !cars.length && eligible ? 'partial' : 'complete',
    binding_period: {from:range.start, to:range.today},
    binding_summary: {matched, ambiguous_or_unmatched:ambiguousOrUnmatched,
      station_unmatched:stationUnmatched,station_code_unmatched:stationCodeUnmatched,
      gps_unavailable:skipped,gps_days:pending.size,
      gps_vehicle_days:reads,cached_unmatched:negativeCache},
  };
}

