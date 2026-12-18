export const HOST = '127.0.0.1';
export const PORT = 38764;
export const ORIGIN = 'https://dewalla-fleet-view-61894.nanazon137.chatgpt.site';
const TEN_MINUTES = 600_000;
const failures = new Set(['LUKOIL_AUTH', 'LUKOIL_NETWORK', 'LUKOIL_RATE', 'LUKOIL_REPORT',
  'LUKOIL_FORMAT', 'LUKOIL_SIZE', 'LUKOIL_CONFIG']);
const warnings = new Set(['LUKOIL_BALANCE', 'LUKOIL_REGISTRY', 'LUKOIL_LIMITS',
  'LUKOIL_SKIPPED', 'LUKOIL_AMBIGUOUS_CARD', ...failures]);

// Validate diagnostic fields independently of the portal implementation.
export function diagnostic(error) {
  const stage = error?.stage;
  if (typeof stage !== 'string' ||
      !/^step[1-9]\d{0,2}_(?:tls|dns|timeout|refused|socket|fetch|budget|redirect|auth|challenge|report|format|size|rate|[1-5]\d\d)$/.test(stage))
    return {};
  const phase = error?.phase;
  return typeof phase === 'string' && /^(?:landing|login|report|purchases|balance|registry|limits)$/.test(phase)
    ? {stage, phase} : {stage};
}

const numeric = n => Number.isFinite(n) ? n : null;
const valid = (value, re) => typeof value === 'string' && re.test(value) ? value : null;
const plate = value => valid(value, /^\d{2}-[A-Z]{2}-\d{3}$/);
const suffixOf = value => valid(value, /^\d{4}$/);
const cardId = value => valid(value, /^\d{1,12}$/);

// Keep the HTTP response independent of any internal transport/session fields
// added to the shared client later. Never forward a provider-supplied PAN.
function publicReport(report, login, password) {
  if (!Array.isArray(report?.refuels) || !Array.isArray(report?.cards) ||
      !Number.isFinite(Date.parse(report.synced_at))) throw new Error('LUKOIL_FORMAT');
  function text(value) {
    if (typeof value !== 'string') return null;
    if ([login, password].some(s => s === value || (s.length >= 5 && value.includes(s)))) return null;
    return value.replace(/[<>\u0000-\u001f]/g, ' ').replace(/\d(?:[ -]?\d){7,}/g, '••••').slice(0, 140);
  }
  const refuels = report.refuels.map((sale, i) => {
    const suffix = suffixOf(sale.card_suffix ?? sale.suffix);
    if (!Number.isFinite(sale.amount_azn) || !Number.isFinite(sale.liters) ||
        !Number.isFinite(Date.parse(sale.occurred_at))) throw new Error('LUKOIL_FORMAT');
    return {
      id: valid(sale.id, /^(?!.*\d(?:[.-]?\d){12,})[\w.-]{1,40}$/) ?? 'sale-' + i,
      vehicle_id: null, vehicle_plate: plate(sale.vehicle_plate), vehicle_name: null,
      card_number: suffix ? '•••• ' + suffix : null, card_id: cardId(sale.card_id),
      card_suffix: suffix, suffix, occurred_at: new Date(sale.occurred_at).toISOString(),
      station: text(sale.station), fuel_type: text(sale.fuel_type),
      liters: sale.liters, amount_azn: sale.amount_azn,
    };
  });
  const cards = report.cards.map(card => ({
    suffix: suffixOf(card.suffix), card_id: cardId(card.card_id), vehicle_plate: plate(card.vehicle_plate),
    status: text(card.status),
    limits: (card.limits ?? []).map(item => ({
      fuel_type: text(item.fuel_type), period: valid(item.period, /^(day|week|month)Limit$/),
      unit: valid(item.unit, /^(л|AZN)$/), limit_value: numeric(item.limit_value),
      spent: numeric(item.spent), remaining: numeric(item.remaining),
      usage_by_period: Object.fromEntries(['day', 'week', 'month'].map(
        p => [p, numeric(item.usage_by_period?.[p])])),
    })),
  }));
  const balance = numeric(report.account_balance_azn ?? report.balance);
  return {
    refuels, cards, card_count: cards.length, available: cards.length > 0 || balance != null,
    balance, account_balance_azn: balance, synced_at: new Date(report.synced_at).toISOString(),
    skipped: Number.isSafeInteger(report.skipped) ? report.skipped : 0,
    warnings: (report.warnings ?? []).filter(code => warnings.has(code)),
  };
}

function answer(status, value) {
  return { status, body: JSON.stringify(value) };
}

function fetchOnDemand(login, password, read, clock) {
  let cached, expires = 0, pending, authBlocked = false;
  async function load() {
    try {
      const report = publicReport(await read({login, password, local: true}), login, password);
      // A completed sales report may still contain an auth failure for limits.
      if (report.warnings.includes('LUKOIL_AUTH')) authBlocked = true;
      cached = answer(200, report);
      expires = clock() + TEN_MINUTES;
    } catch (e) {
      const error = failures.has(e?.message) ? e.message : 'LUKOIL_NETWORK';
      if (error === 'LUKOIL_AUTH') authBlocked = true;
      cached = answer(authBlocked ? 401 : error === 'LUKOIL_RATE' ? 429 : 502,
        {error, ...diagnostic(e)});
      expires = clock() + (error === 'LUKOIL_RATE' ? TEN_MINUTES : 30_000);
    }
    return cached;
  }
  return () => {
    if (cached && clock() < expires) return cached;
    if (authBlocked) return answer(401, {error: 'LUKOIL_AUTH'});
    // Only one portal session sequence even when several tabs refresh together.
    pending ??= load().finally(() => { pending = undefined; });
    return pending;
  };
}

export function createHandler({login, password}, read, clock = Date.now) {
  if (!login?.trim() || !password || typeof read !== 'function') throw new Error('LUKOIL_CONFIG');
  const getReport = fetchOnDemand(login.trim(), password, read, clock);
  return async function handle(req, res) {
    const h = req.headers;
    const headers = {
      'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer', Vary: 'Origin',
    };
    function send({status, body}) {
      res.writeHead(status, headers);
      res.end(body);
    }
    const deny = () => send(answer(403, {error: 'LUKOIL_FORBIDDEN'}));
    if (req.socket.remoteAddress !== HOST || h.host !== HOST + ':' + PORT || h.origin !== ORIGIN ||
        req.headersDistinct?.host?.length > 1 || req.url !== '/report' ||
        h['transfer-encoding'] != null || (h['content-length'] != null && h['content-length'] !== '0')) return deny();

    if (req.method === 'OPTIONS') {
      if (h['access-control-request-method'] !== 'GET' ||
          h['access-control-request-headers']?.trim().toLowerCase() !== 'x-dewalla-fleet') return deny();
      headers['Access-Control-Allow-Origin'] = ORIGIN;
      headers['Access-Control-Allow-Methods'] = 'GET';
      headers['Access-Control-Allow-Headers'] = 'X-Dewalla-Fleet';
      headers['Access-Control-Max-Age'] = '600';
      if (h['access-control-request-private-network'] === 'true') {
        headers['Access-Control-Allow-Private-Network'] = 'true';
      }
      return send({status: 204});
    }
    if (req.method !== 'GET' || h['x-dewalla-fleet'] !== '1') return deny();
    headers['Access-Control-Allow-Origin'] = ORIGIN;
    send(await getReport());
  };
}
