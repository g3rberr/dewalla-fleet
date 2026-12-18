// One replaceable, authenticated snapshot in private R2. The encrypted body
// is rebuilt from public ledger fields, never an upstream response or session.
const OBJECT = 'fleet/fuel-report.v1';
const encoder = new TextEncoder();
const purpose = encoder.encode('dewalla/fuel-report/aes-gcm/v1');
const maxBytes = 10 * 1024 * 1024;
const sources = new Set(['auto', 'pc', 'extension', 'file']);
const warningCodes = new Set(['LUKOIL_AUTH', 'LUKOIL_NETWORK', 'LUKOIL_RATE', 'LUKOIL_REPORT',
  'LUKOIL_FORMAT', 'LUKOIL_SIZE', 'LUKOIL_CONFIG', 'LUKOIL_BALANCE', 'LUKOIL_REGISTRY',
  'LUKOIL_LIMITS', 'LUKOIL_SKIPPED', 'LUKOIL_AMBIGUOUS_CARD']);
function invalid() { throw Error('LUKOIL_FORMAT'); }
function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value;
}
function list(value, limit = 20000) {
  if (!Array.isArray(value) || value.length > limit) invalid();
  return value;
}
function number(value, min = -1e12) {
  if (!Number.isFinite(value) || value < min || value >= 1e12) invalid();
  return value;
}
const optional = value => value == null ? null : number(value);
function field(value, pattern) {
  if (value == null) return null;
  if (typeof value !== 'string' || !pattern.test(value)) invalid();
  return value;
}
const plate = value => field(value, /^\d{2}-[A-Z]{2}-\d{3}$/);
const cardId = value => field(value, /^\d{1,12}$/);
const suffixOf = value => field(value, /^\d{4}$/);
function instant(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) invalid();
  return new Date(value).toISOString();
}
function normalize(env, input, source) {
  if (!sources.has(source)) invalid();
  const data = record(input);
  const synced_at = instant(data.synced_at);
  let purchase_window;
  // Direct engine fetched both boundaries itself. An imported statement or
  // user-supplied connector payload cannot promote its own scope to verified.
  if(source==='auto' && data.purchase_window!=null){
    const w=record(data.purchase_window);
    const validDay=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
    const through=new Date(Date.parse(synced_at)+14400000).toISOString().slice(0,10);
    if(!validDay(w.from)||!validDay(w.to)||w.from>w.to||w.to>through)invalid();
    purchase_window={from:w.from,to:w.to};
  }
  const secrets = [env.LUKOIL_LOGIN, env.LUKOIL_USERNAME, env.LUKOIL_PASSWORD, env.GPS_PASSWORD,
    env.GPS_CACHE_KEY].filter(s => typeof s === 'string' && s.length);
  const sensitive = s => secrets.some(secret => s === secret || secret.length >= 5 && s.includes(secret));
  function text(value) {
    if (value == null) return null;
    if (typeof value !== 'string' || value.length > 512) invalid();
    if (sensitive(value) || /(?:pass(?:word)?|пароль|secret|bearer|cookie|token|pin)\s*[:= ]/i.test(value)) return null;
    return value.normalize('NFKC').replace(/[<>\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\d(?:[\s._/–—-]*\d){7,}/g, '••••').replace(/\s+/gu, ' ').trim().slice(0, 140);
  }
  let limitsLeft = 20000;
  function limit(entry) {
    const raw = record(entry);
    if (--limitsLeft < 0) invalid();
    const usages = record(raw.usage_by_period ?? {});
    const limit_value = optional(raw.limit_value), spent = optional(raw.spent), remaining = optional(raw.remaining);
    if (limit_value != null && limit_value <= 0) invalid();
    if (limit_value != null && spent != null && remaining != null && Math.abs(limit_value - spent - remaining) > .0001) invalid();
    const period = field(raw.period, /^(?:day|week|month)Limit$/);
    const unit = field(raw.unit, /^(?:л|AZN)$/);
    if (!unit) invalid();
    return {fuel_type:text(raw.fuel_type), period, unit, limit_value, spent, remaining,
      usage_by_period:{day:optional(usages.day), week:optional(usages.week), month:optional(usages.month)}};
  }
  const cards = Array.from(list(data.cards), item => {
    const c = record(item);
    return {suffix:suffixOf(c.suffix), card_id:cardId(c.card_id), vehicle_plate:plate(c.vehicle_plate),
      status:text(c.status), limits:Array.from(list(c.limits ?? [], 256), limit)};
  });
  const seen = new Set();
  const refuels = Array.from(list(data.refuels), (item, index) => {
    const sale = record(item);
    const suffix = suffixOf(sale.card_suffix ?? sale.suffix);
    if (sale.suffix != null && sale.suffix !== suffix) invalid();
    // Discard any supplied card_number and derive the display mask afresh.
    const rawId = field(sale.id, /^[\w.-]{1,40}$/);
    const id = rawId && !sensitive(rawId) && !/\d(?:[._-]?\d){12,}/.test(rawId) && rawId !== sale.card_number
      ? rawId : 'sale-' + index;
    if (seen.has(id)) invalid();
    seen.add(id);
    const liters = number(sale.liters, 0);
    if (!liters) invalid();
    return {id, vehicle_id:null, vehicle_plate:plate(sale.vehicle_plate), vehicle_name:null,
      card_number:suffix ? '•••• ' + suffix : null, card_id:cardId(sale.card_id),
      card_suffix:suffix, suffix, occurred_at:instant(sale.occurred_at), station:text(sale.station),
      fuel_type:text(sale.fuel_type), liters, amount_azn:number(sale.amount_azn, 0)};
  });
  const balance = optional(data.account_balance_azn ?? data.balance);
  if (data.balance != null && data.balance !== balance) invalid();
  const skipped = data.skipped ?? 0;
  if (!Number.isSafeInteger(skipped) || skipped < 0 || !refuels.length && (skipped || !cards.length && balance == null)) invalid();
  const warnings = [...new Set(list(data.warnings ?? [], 64).filter(w => warningCodes.has(w)))];
  if (skipped && !warnings.includes('LUKOIL_SKIPPED')) warnings.push('LUKOIL_SKIPPED');
  refuels.sort((a,b) => b.occurred_at.localeCompare(a.occurred_at));
  return {...(purchase_window?{purchase_window}:{}),refuels, cards, card_count:cards.length, available:cards.length > 0 || balance != null,
    balance, account_balance_azn:balance, synced_at, skipped, warnings, saved_source:source};
}
async function keyFor(env) {
  const account = env.LUKOIL_LOGIN || env.LUKOIL_USERNAME;
  if (!env.BUCKET || typeof env.GPS_CACHE_KEY !== 'string' || !env.GPS_CACHE_KEY.trim() ||
      typeof account !== 'string' || !account.trim()) throw Error('LUKOIL_CONFIG');
  const root = await crypto.subtle.importKey('raw', encoder.encode(env.GPS_CACHE_KEY), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({name:'HKDF', hash:'SHA-256', salt:purpose, info:encoder.encode(account.trim())},
    root, {name:'AES-GCM', length:256}, false, ['encrypt', 'decrypt']);
}
async function unpack(env, key, object) {
  if (!object || object.size > maxBytes + 28) return null;
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.length < 29 || bytes.length > maxBytes + 28) return null;
  try {
    const plain = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes.subarray(0,12), additionalData:purpose},
      key, bytes.subarray(12));
    const data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(plain));
    return normalize(env, data, data.saved_source);
  } catch { return null; }
}
export async function readFuel(env) {
  try {
    const key = await keyFor(env);
    return await unpack(env, key, await env.BUCKET.get(OBJECT));
  } catch { return null; }
}
export async function saveFuel(env, report, source) {
  const data = normalize(env, report, source);
  const body = encoder.encode(JSON.stringify(data));
  if (body.length > maxBytes) invalid();
  const key = await keyFor(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:purpose}, key, body);
  const bytes = new Uint8Array(cipher.byteLength + iv.length);
  bytes.set(iv);bytes.set(new Uint8Array(cipher),iv.length);
  // A slow connector must not replace a later report, nor hide sales behind
  // a successful card-only response. Recheck after a concurrent R2 writer.
  for (let retry=0; retry<3; retry++) {
    const object = await env.BUCKET.get(OBJECT);
    const prior = await unpack(env, key, object);
    if (prior && (data.synced_at < prior.synced_at || prior.refuels.length && !data.refuels.length)) invalid();
    if (object && !prior && !data.refuels.length) invalid();
    const onlyIf = object ? {etagMatches:object.etag} : {etagDoesNotMatch:'*'};
    const result = await env.BUCKET.put(OBJECT, bytes, {onlyIf});
    if (result !== null) return data;
  }
  throw Error('LUKOIL_NETWORK');
}
export async function forgetFuel(env) {
  if (!env.BUCKET) throw Error('LUKOIL_CONFIG');
  await env.BUCKET.delete(OBJECT);
}
