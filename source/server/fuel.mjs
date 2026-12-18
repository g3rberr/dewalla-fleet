// Port of Dewalla's read-only lukoil_portal.py and FleetRefuel importer.
// The only writes to the portal are login and the report query. Never relay
// arbitrary requests, HTML, headers, PANs, PINs or upstream errors to the UI.
import { workbookRows } from './workbook.mjs';

const BASE = 'https://cabinet.lukoil.az/lk/lk_pages/';
const REPORT = 'reports/cards_transactions/';
const MAX_BYTES = 5 * 1024 * 1024;
const DAY = 86400000;
const BAKU = 4 * 3600000;
const day = ms => new Date(ms + BAKU).toISOString().slice(0, 10);
const fail = name => { throw new Error('LUKOIL_' + name); };
const safe = text => String(text ?? '').replace(/[<>\u0000-\u001F]/g, ' ').replace(/\s+/gu, ' ').trim()
  .replace(/\d(?:[ -]?\d){7,}/g, '••••').slice(0, 140);
const norm = text => String(text ?? '').trim().toLowerCase()
  .replace(/i\u0307/g, 'i').replace(/ı/g, 'i').replace(/\s+/gu, ' ');
const digits = s => String(s ?? '').replace(/\D/g, '');

function plate(value) {
  const match = /^([0-9]{2})[ -]?([A-Z]{2})[ -]?([0-9]{3})$/.exec(
    String(value ?? '').trim().toUpperCase().replace(/[–—]/g, '-'));
  return match ? match.slice(1).join('-') : null;
}

function amount(value) {
  let s = String(value ?? '').trim().replace(/\s+/gu, '').replace(/(AZN|₼)$/i, '');
  if (/^[+-]?\d{1,3}(,\d{3})+\.\d+$/.test(s)) s = s.replaceAll(',', '');
  if (/^[+-]?\d{1,3}(\.\d{3})+,\d+$/.test(s)) s = s.replaceAll('.', '');
  if (!/^[+-]?\d{1,12}([,.]\d{1,8})?$/.test(s)) return null;
  return Number(s.replace(',', '.'));
}

// Local time from the portal, including Excel's numeric calendar. Baku has
// used UTC+04:00 without DST since 2016. Respect explicit offsets in ISO dates.
function occurred(value) {
  let s = String(value ?? '').trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const ms = Math.round((Number(s) - 25569) * 86400) * 1000;
    s = new Date(ms).toISOString().slice(0, 19);
  }
  s = s.replace(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/,
    (_, d, m, y) => y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0'));
  const m = /^(\d{4}-\d\d-\d\d)(?:[ T](\d{1,2}:\d\d)(:\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/.exec(s);
  if (!m) return null;
  const local = m[1] + 'T' + (m[2] || '00:00').padStart(5, '0') + (m[3] || ':00');
  const check = Date.parse(local + 'Z');
  if (!Number.isFinite(check) || new Date(check).toISOString().slice(0, 10) !== m[1]) return null;
  const stamp = Date.parse(local + (m[4] || '+04:00'));
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
}

const fields = {
  number: ['номер карты', 'карта', 'kart nömrəsi', 'card number', 'card'],
  station: ['азс', 'станция', 'yanacaqdoldurma məntəqəsi', 'ydm', 'station'],
  fuel: ['товар', 'топливо', 'вид топлива', 'məhsul', 'fuel', 'product'],
  tx: ['номер транзакции', 'номер операции', 'əməliyyat nömrəsi', 'transaction id', 'transaction number', 'id'],
  date: ['дата и время', 'дата операции', 'дата', 'tarix və vaxt', 'date', 'date and time', 'datetime'],
  liters: ['количество', 'литры', 'объем', 'miqdar', 'liters', 'quantity'],
  azn: ['сумма продажи', 'сумма', 'satış məbləği', 'amount', 'sale amount', 'amount_azn'],
  holder: ['держатель карты', 'kart sahibi', 'card holder', 'cardholder'],
  plate: ['госномер', 'номер авто', 'гос. номер', 'гос.номер', 'номер машины', 'номер автомобиля', 'dövlət nömrə nişanı', 'avtomobil nömrəsi', 'plate', 'vehicle_plate', 'license plate'],
  type: ['тип транзакции', 'əməliyyat növü', 'transaction type'],
};
const names = new Map(Object.entries(fields).flatMap(([k, values]) => values.map(v => [norm(v), k])));
const required = ['number', 'station', 'fuel', 'tx', 'date', 'liters', 'azn'];
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unescapeText = s => s.replace(/&(amp|lt|gt|quot|apos|nbsp|#(?:\d{1,7}|x[a-f\d]{1,6}));/gi,
  (_, k) => {
    if (k[0] !== '#') return entities[k.toLowerCase()];
    const n = Number(k.slice(1).replace(/^x/i, '0x'));
    return n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
const attribute = (tag, name) => {
  const found = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag);
  return found ? unescapeText(found[1] ?? found[2] ?? found[3]) : '';
};
const visible = html => unescapeText(html.replace(/<[^<>]{0,2048}>/g, ' ')).replace(/\s+/gu, ' ').trim();

// Portal responses can include other tables, totals, and page navigation.
// Only the #report table is the transaction ledger in a model.php response.
// A user's standalone HTML export need not preserve the table id.
function transactionsTable(html, fromModel) {
  let start, depth = 0;
  for (const match of html.matchAll(/<\/?table\b[^<>]{0,2048}>/gi)) {
    const tag = match[0];
    if (start == null) {
      if (tag[1] !== '/' && attribute(tag, 'id') === 'report') {
        start = match.index;
        depth = 1;
      }
    } else if (tag[1] !== '/') depth++;
    else if (!--depth) return html.slice(start, match.index + tag.length);
  }
  if (fromModel || start != null) fail('FORMAT');
  return html;
}

// No DOM and no evaluation of report markup. Only the registry parser needs
// anchors. Other fields, including any card PIN column, never enter the result.
function htmlRows(html, registry = false) {
  const rows = [];
  let row, cell, count = 0;
  for (const token of html.matchAll(/<[^<>]{0,2048}>|[^<]+/g)) {
    const part = token[0];
    if (/^<tr[\s>]/i.test(part)) row = [];
    else if (!row) continue;
    else if (/^<t[dh][\s>]/i.test(part)) cell = { text: '' };
    else if (/^<\/tr\s*>/i.test(part)) {
      if (row.length) rows.push(row);
      row = cell = null;
    } else if (cell) {
      if (/^<\/t[dh]\s*>/i.test(part)) {
        if (row.length >= 100 || ++count > 200000) fail('SIZE');
        cell.text = unescapeText(cell.text).replace(/\s+/gu, ' ').trim();
        row.push(registry ? cell : cell.text);
        cell = null;
      } else if (part[0] !== '<') {
        if (cell.text.length + part.length > 4096) fail('SIZE');
        cell.text += part;
      } else if (/^<br[\s/>]/i.test(part)) cell.text += ' ';
      else if (registry && /^<a\s/i.test(part) && !cell.href) cell.href = attribute(part, 'href');
    }
  }
  return rows;
}

// Determine the delimiter from the actual heading, ignoring any title rows.
function csvRows(text) {
  const lines = text.slice(0, 16000).split(/\r?\n/, 12);
  const sep = [';', '\t', ','].find(delimiter => lines.some(line =>
    line.split(delimiter).filter(s => names.has(norm(s.replaceAll('"', '')))).length >= required.length));
  if (!sep) fail('FORMAT');
  const rows = [];
  let row = [], cell = '', quoted = false, cells = 0;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else if (quoted || cell.length === 0) quoted = !quoted;
      else cell += ch;
    } else if (!quoted && (ch === sep || ch === '\n' || ch === '\r')) {
      if (++cells > 200000 || row.length >= 100) fail('SIZE');
      row.push(cell.trim());
      cell = '';
      if (ch !== sep) {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else cell += ch;
    if (cell.length > 4096) fail('SIZE');
  }
  if (quoted) fail('FORMAT');
  return rows;
}

function payload(text, field) {
  let parsed;
  try { parsed = JSON.parse(text.trim()); } catch { fail('REPORT'); }
  if (parsed?.returnCode !== 'OK' || typeof parsed[field] !== 'string') fail('REPORT');
  if(field==='rows'){
    // The connector reads a single ledger result. A cabinet that explicitly
    // announces further pages has NOT returned a complete report. Never
    // follow arbitrary links or present that first page as the whole ledger.
    const pag=parsed.pagination&&typeof parsed.pagination==='object'?parsed.pagination:parsed;
    const more=v=>v===true||v===1||v==='true'||v==='1';
    if(more(parsed.hasMore)||more(pag.hasMore)||more(pag.has_more)||
       (Number.isSafeInteger(Number(pag.totalPages))&&Number(pag.totalPages)>1)){
      fail('REPORT');
    }
  }
  return parsed[field];
}

function reportRows(input) {
  if (typeof input !== 'string') fail('FORMAT');
  if (input.length > MAX_BYTES) fail('SIZE');
  let text = input.trim();
  if (text.startsWith('{')) return htmlRows(transactionsTable(payload(text, 'rows'), true));
  return text.startsWith('<') ? htmlRows(transactionsTable(text, false)) : csvRows(text);
}

function readRows(rows) {
  let columns, header = 0;
  for (const row of rows.slice(0, 12)) {
    header++;
    const indexes = {};
    row.forEach((v, i) => {
      const field = names.get(norm(v));
      if (field) indexes[field] = i;
    });
    if (required.every(k => k in indexes)) { columns = indexes; break; }
  }
  if (!columns) fail('FORMAT');
  const sales = new Map();
  let skipped = 0;
  for (const row of rows.slice(header)) {
    const get = k => String(row[columns[k]] ?? '').trim();
    const tx = get('tx');
    if (!row.some(Boolean) || /^(итого|total|cəmi|yekun)/i.test(get('number')) ||
        /^(итого|total|cəmi|yekun)/i.test(tx)) continue;
    if (!tx && !get('date')) continue; // totals footer
    const liters = amount(get('liters')), azn = amount(get('azn'));
    const at = occurred(get('date'));
    if (!tx || !at || liters == null || azn == null) { skipped++; continue; }
    // Same ledger as FleetRefuel: gross sale amounts only. Never count a
    // refund, reversal, or discount as fuel purchased.
    if (liters <= 0 || azn < 0 || /возврат|отмен|сторно|refund|reversal|void|ləğv|qaytar/i.test(get('type'))) continue;
    const raw = get('number');
    // Never use the final digits of an Excel exponent as a card suffix.
    const card = /^\d+[.,]?\d*e[+-]?\d+$/i.test(raw) ? '' :
      /^[\d\s-]{8,32}$/.test(raw) ? digits(raw) : raw;
    const sale = {
      card, at, liters, azn,
      plate: plate(get('plate')) ?? plate(get('holder')),
      station: safe(get('station')), fuel: safe(get('fuel')) || 'Топливо',
    };
    if (sales.has(tx)) {
      if (JSON.stringify(sale) !== JSON.stringify(sales.get(tx))) fail('FORMAT');
      continue;
    }
    sales.set(tx, sale);
  }
  if (!sales.size && skipped) fail('FORMAT');
  return {sales, skipped};
}

function normalize({sales, skipped}, registry = [], balance = null, warnings = new Set()) {
  const cards = new Map(), refuels = [];
  if (skipped) warnings.add('LUKOIL_SKIPPED');
  const known = new Map();
  for (const item of registry) {
    cards.set(item.number, item);
    const suffix = item.number.slice(-4);
    known.set(suffix, known.has(suffix) ? null : item.number);
  }
  const plateSets = new Map();
  for (const sale of sales.values()) {
    if (!sale.card || digits(sale.card).length < 4) continue;
    // Some reports mask all but the suffix. Match these against the registry
    // only when the visible digits identify a single card on this account.
    if (/^[•*xX\s-]*\d{4}$/.test(sale.card)) {
      const suffix = digits(sale.card);
      if (known.has(suffix) && !known.get(suffix)) {
        warnings.add('LUKOIL_AMBIGUOUS_CARD');
        continue;
      }
      sale.card = known.get(suffix) || suffix;
    }
    if (!cards.has(sale.card)) cards.set(sale.card, {number: sale.card});
    if (sale.plate) {
      if (!plateSets.has(sale.card)) plateSets.set(sale.card, new Set());
      plateSets.get(sale.card).add(sale.plate);
    }
  }
  const suffixes = new Map();
  for (const card of cards.values()) {
    card.suffix = digits(card.number).slice(-4);
    if (suffixes.has(card.suffix)) {
      suffixes.set(card.suffix, null);
      warnings.add('LUKOIL_AMBIGUOUS_CARD');
    } else suffixes.set(card.suffix, card);
  }
  const items = [];
  for (const card of cards.values()) {
    const candidates = plateSets.get(card.number);
    const vehicle_plate = card.plate ?? (candidates?.size === 1 ? [...candidates][0] : null);
    items.push({suffix: card.suffix, card_id: card.id ?? null, vehicle_plate,
      vehicle_group: card.group ?? null, status: card.status ?? null, limits: card.limits ?? []});
  }
  for (const [tx, sale] of sales) {
    const card = cards.get(sale.card);
    const suffix = card?.suffix ?? null;
    const id = /^[\w.-]{1,40}$/.test(tx) && tx !== sale.card && !/\d(?:[.-]?\d){12,}/.test(tx)
      ? tx : 'sale-' + refuels.length;
    refuels.push({
      id, vehicle_id: null, vehicle_plate: sale.plate ?? null, vehicle_name: null,
      card_number: suffix ? '•••• ' + suffix : null, card_id: card?.id ?? null,
      card_suffix: suffix, suffix, occurred_at: sale.at, station: sale.station,
      fuel_type: sale.fuel, liters: sale.liters, amount_azn: sale.azn,
    });
  }
  refuels.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  return {
    refuels, cards: items, card_count: items.length, available: items.length > 0 || balance != null,
    balance, account_balance_azn: balance, synced_at: new Date().toISOString(),
    skipped, warnings: [...warnings],
  };
}

/** UTF-8 RU/AZ/EN CSV, TSV, HTML or the cabinet's JSON report. */
export function parseReport(text) {
  return normalize(readRows(reportRows(text)));
}

/** First sheet of a bounded OOXML file. Dates follow the Excel 1900 system. */
export async function parseWorkbook(buffer) {
  return normalize(readRows(await workbookRows(buffer)));
}

function portalURL(path, base = BASE, landing = false) {
  let url;
  try { url = new URL(path, base); } catch { fail('FORMAT'); }
  // Login may land on the host's /lk/ entry page. Never replay credentials
  // or send cookies to an HTTP endpoint or a different origin.
  const allowedLanding = landing && url.origin === new URL(BASE).origin &&
    /^\/(lk\/)?(index\.php)?$/.test(url.pathname);
  if ((!url.href.startsWith(BASE) && !allowedLanding) || url.username || url.password) fail('FORMAT');
  return url;
}

async function bodyText(response) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(response.headers.get('content-type'))?.[1];
  let decoder;
  try { decoder = new TextDecoder(charset || 'utf-8', {fatal: true}); }
  catch { fail('FORMAT'); }
  const decode = (value, stream) => {
    try { return decoder.decode(value, {stream}); }
    catch { fail('FORMAT'); }
  };
  let n = 0, text = '';
  for (;;) {
    const {value, done} = await reader.read();
    if (done) return text + decode(undefined, false);
    n += value.byteLength;
    if (n > MAX_BYTES) { await reader.cancel(); fail('SIZE'); }
    text += decode(value, true);
  }
}

function saveCookies(jar, headers) {
  const values = headers.getSetCookie?.() ?? headers.getAll?.('Set-Cookie') ??
    (headers.get('Set-Cookie') || '').split(/,(?=\s*[^;,= ]+=)/);
  for (const entry of values) {
    const first = entry.split(';', 1)[0].trim();
    const i = first.indexOf('=');
    if (i <= 0) continue;
    const name = first.slice(0, i);
    if (first.length === i + 1 || /;\s*max-age=0\b/i.test(entry)) jar.delete(name);
    else jar.set(name, first);
  }
}

const LOGIN = 'index/model.php?login';
const transient = new Set([408, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
// Keep only a closed vocabulary of transport/result codes. No provider text,
// upstream URL, request field, cookie or card identifier belongs in diagnostics.
const safeStage = /^step[1-9]\d{0,2}_(?:tls|dns|timeout|refused|socket|fetch|budget|redirect|auth|challenge|report|format|size|rate|[1-5]\d\d)$/;
const stageError = (kind, step, reason) => Object.assign(new Error('LUKOIL_' + kind),
  {stage: 'step' + step + '_' + reason});
const network = (step, reason, retryable = false) => Object.assign(
  new Error('LUKOIL_NETWORK'), {stage: 'step' + step + '_' + reason, retryable});

// Node fetch wraps TLS/DNS/socket problems in a TypeError("fetch failed").
// Return only a safe diagnostic category, never its cause, URL or headers.
function transportError(error, signal, step) {
  const hint = [error?.name, error?.code, error?.message,
    error?.cause?.code, error?.cause?.message].join(' ');
  if (/UNABLE_TO_(?:VERIFY|GET_ISSUER)|SELF_SIGNED|CERT_|ERR_SSL|ERR_TLS|certificate|\bTLS\b|\bSSL\b/i.test(hint))
    return network(step, 'tls');
  if (signal.aborted || /timed?\s*out|ETIMEDOUT/i.test(hint)) return network(step, 'timeout', true);
  if (/ENOTFOUND|EAI_AGAIN/.test(hint)) return network(step, 'dns', true);
  if (/ECONNREFUSED/.test(hint)) return network(step, 'refused', true);
  if (/ECONNRESET|EPIPE|UND_ERR_SOCKET|terminated/.test(hint)) return network(step, 'socket', true);
  return network(step, 'fetch', true);
}

function challenge(text) {
  return /<input\b[^>]{0,1000}\b(?:name|id|autocomplete)\s*=\s*["']?(?:otp|captcha|sms-?code|one-time-code)\b/i.test(text) ||
    /<(?:div|iframe)\b[^>]{0,1000}\b(?:g-recaptcha|h-captcha|cf-turnstile)\b/i.test(text);
}

async function exchange(fetcher, budget, cookies, url, fields) {
  const ms = Math.min(45000, budget.deadline - Date.now());
  if (ms < 1) throw network(budget.count + 1, 'timeout');
  if (budget.count >= budget.max) throw network(budget.count, 'budget');
  const step = ++budget.count, signal = AbortSignal.timeout(ms);
  const headers = {};
  if (cookies.size) headers.cookie = [...cookies.values()].join('; ');
  if (fields) headers['content-type'] = 'application/x-www-form-urlencoded';
  let response;
  try {
    response = await fetcher(url.href, {
      method: fields ? 'POST' : 'GET', headers, redirect: 'manual', signal,
      body: fields ? new URLSearchParams(fields).toString() : undefined,
    });
    if (response.ok || response.status < 400) saveCookies(cookies, response.headers);
    if (response.ok) return {text: await bodyText(response), url};
    await response.body?.cancel();
  } catch (e) {
    if (e?.message === 'LUKOIL_FORMAT' || e?.message === 'LUKOIL_SIZE') throw e;
    throw transportError(e, signal, step);
  }
  const code = response.status;
  if (code >= 300 && code < 400) {
    const location = response.headers.get('location');
    if (!location || (fields && ![301, 302, 303].includes(code))) throw network(step, 'redirect');
    return {location};
  }
  if (code === 401 || code === 403) throw stageError('AUTH', step, code);
  if (code === 429) throw stageError('RATE', step, code);
  throw network(step, code, transient.has(code));
}

// The report updates the active page on the server. As in lukoil_portal.py,
// keep a fresh cookie jar per session. A transient read may be repeated once.
// The sign-in POST, an auth challenge and certificate errors are never retried.
async function openSession(fetcher, budget, login, password) {
  const cookies = new Map();
  async function request(path, fields) {
    budget.phase = path === 'index/index.php' ? 'landing' : path === LOGIN ? 'login' :
      path === REPORT ? 'report' : path === REPORT + 'model.php' ? 'purchases' :
      path === 'index/main_page.php' ? 'balance' :
      path === 'fuel_cards/cards/model.php?load' ? 'registry' : 'limits';
    let url = portalURL(path);
    for (let hop = 0; hop <= 4; hop++) {
      let result;
      try { result = await exchange(fetcher, budget, cookies, url, fields); }
      catch (e) {
        if (!e.retryable || path === LOGIN || !budget.retries ||
            budget.deadline - Date.now() <= 1500) throw e;
        budget.retries--;
        await new Promise(resolve => setTimeout(resolve, 300));
        result = await exchange(fetcher, budget, cookies, url, fields);
      }
      if (result.location) {
        fields = undefined;
        url = portalURL(result.location, url, path === LOGIN || path === 'index/index.php');
        continue;
      }
      if (challenge(result.text)) throw stageError('AUTH', budget.count, 'challenge');
      if (path !== 'index/index.php' && /password-input/i.test(result.text)) fail('AUTH');
      return result;
    }
    throw network(budget.count, 'redirect');
  }
  const page = await request('index/index.php');
  if (/password-input/i.test(page.text)) {
    const response = await request(LOGIN, {login: login.trim(), 'password-input': password});
    if (response.text.trimStart().startsWith('{')) {
      let value;
      try { value = JSON.parse(response.text); } catch { fail('AUTH'); }
      if (value?.captcha || value?.otpRequired) throw stageError('AUTH', budget.count, 'challenge');
      if (value?.success === false || value?.success === 'false' ||
          (value?.returnCode != null && value.returnCode !== 'OK')) fail('AUTH');
    }
  }
  return request;
}

function readRegistry(html) {
  const rows = htmlRows(html, true);
  let cols, head;
  for (head = 0; head < Math.min(rows.length, 10); head++) {
    const labels = rows[head].map(cell => norm(cell.text));
    cols = {
      number: labels.findIndex(s => /номер карты|kart nömrəsi|card number/.test(s)),
      group: labels.findIndex(s => /группа карт|карточная группа|card group|kart qrupu/.test(s)),
      status: labels.findIndex(s => /статус|status/.test(s)),
      limits: labels.findIndex(s => /лимит|limit/.test(s)),
      plate: labels.findIndex(s => names.get(s) === 'plate'),
      holder: labels.findIndex(s => names.get(s) === 'holder'),
    };
    if (cols.number >= 0) break;
  }
  if (!cols || cols.number < 0) fail('FORMAT');
  const cards = [];
  for (const row of rows.slice(head + 1)) {
    const number = digits(row[cols.number]?.text);
    if (!/^\d{8,19}$/.test(number) || /[•*xX]/.test(row[cols.number]?.text)) continue;
    const card = {
      number, status: safe(row[cols.status]?.text) || null,
      group: cols.group >= 0 ? safe(row[cols.group]?.text) || null : null,
      plate: plate(row[cols.plate]?.text) ?? plate(row[cols.holder]?.text),
    };
    cards.push(card);
    const href = row[cols.limits]?.href;
    if (!href) continue;
    try {
      const url = portalURL(href, BASE + 'fuel_cards/cards/');
      const id = url.searchParams.get('cardId');
      const pan = digits(url.searchParams.get('cardNumber') ?? number);
      const path = url.pathname;
      if (!/^\d{1,12}$/.test(id) || pan !== number || id === number ||
          !/^\/lk\/lk_pages\/(?:[\w-]+\/)*[\w-]*limit[\w-]*(?:\/[\w-]+)*(?:\/|\.php)?$/i.test(path)) continue;
      if ([...url.searchParams.keys()].some(k => !['mode', 'cardId', 'cardNumber', 'accountId'].includes(k))) continue;
      if (url.searchParams.has('mode') && url.searchParams.get('mode') !== 'one_card') continue;
      card.id = id;
      card.url = url;
    } catch { /* Missing/changed detail links must not prevent purchases loading. */ }
  }
  if (!cards.length) fail('FORMAT');
  return cards;
}

function accountTypes(html) {
  const names = new Map();
  let type = '', level = 0;
  for (const match of String(html ?? '').matchAll(/<[^<>]{0,2048}>|[^<]+/g)) {
    const s = match[0];
    if (/^<div[\s>]/i.test(s)) {
      if (level) level++;
      else if (attribute(s, 'class').split(/\s+/).includes('account-type-block')) {
        type = attribute(s, 'data-account-type-id');
        level = 1;
      }
    } else if (level && /^<\/div\s*>/i.test(s)) {
      if (!--level) type = '';
    } else if (type && s[0] !== '<' && s.trim()) {
      names.set(type, safe(unescapeText(s)));
      type = '';
    }
  }
  return names;
}

async function readLimits(request, card) {
  const detail = await request(card.url);
  const api = portalURL('model.php', detail.url);
  api.search = new URLSearchParams({
    mode: 'one_card', accountId: '', cardId: card.id, cardNumber: card.number,
  });
  const result = JSON.parse((await request(api)).text);
  if (result?.success !== true || !Array.isArray(result.limitsData)) fail('FORMAT');
  const types = accountTypes(result.accountTypes);
  const fields = new Map([['dayLimit', 'day'], ['weekLimit', 'week'], ['monthLimit', 'month']]);
  const optionalNumber = value => {
    if (value == null || value === '') return null;
    const n = amount(value);
    if (n == null) fail('FORMAT');
    return n;
  };
  return result.limitsData.filter(limit => limit && typeof limit === 'object' && !Array.isArray(limit)).map(limit => {
    const period = fields.get(limit.period);
    const usage = Object.fromEntries([...fields.values()].map(k => [k, optionalNumber(limit.chargesData?.[k])]));
    const value = optionalNumber(limit.value);
    const limit_value = value > 0 ? value : null;
    const spent = usage[period] ?? null;
    return {
      fuel_type: types.get(String(limit.accountTypeId)) ?? 'Топливо', period: period ? limit.period : null,
      unit: limit.type === 'LITERS' ? 'л' : 'AZN', limit_value, spent,
      remaining: limit_value != null && spent != null ? Number((limit_value - spent).toFixed(8)) : null,
      usage_by_period: usage,
    };
  });
}

// A failed secondary snapshot must never hide an already-read sales report.
// Stop immediately on blocked/expired sessions, even when the report succeeded.
async function snapshot(request, warnings) {
  let balance = null, registry = [];
  try {
    const home = visible((await request('index/main_page.php')).text);
    const match = /(?:баланс|balance|balans)\s*:?\s*([+-]?[\d\s.,]+)\s*(?:AZN|₼)/i.exec(home);
    if (match) balance = amount(match[1]);
  } catch (e) {
    if (e.message === 'LUKOIL_AUTH' || e.message === 'LUKOIL_RATE') throw e;
  }
  if (balance == null) warnings.add('LUKOIL_BALANCE');
  try {
    const data = await request('fuel_cards/cards/model.php?load');
    registry = readRegistry(payload(data.text, 'html'));
  } catch (e) {
    if (e.message === 'LUKOIL_AUTH' || e.message === 'LUKOIL_RATE') warnings.add(e.message);
    warnings.add('LUKOIL_REGISTRY');
  }
  // The cabinet stores active page state server-side. Keep requests sequential.
  for (const card of registry) {
    if (!card.url) { warnings.add('LUKOIL_LIMITS'); continue; }
    try { card.limits = await readLimits(request, card); }
    catch (e) {
      warnings.add('LUKOIL_LIMITS');
      if (e.message === 'LUKOIL_AUTH' || e.message === 'LUKOIL_RATE') {
        warnings.add(e.message);
        break;
      }
      if (e.message === 'LUKOIL_NETWORK') break;
    }
  }
  return {balance, registry};
}

/** Fetch one rolling year, then a separate snapshot as in the original app.
 * local:true allows 45 seconds per request and 3 minutes total. It does not
 * weaken TLS or enable any new endpoints. Cache only the normalized result. */
export async function fuel({login, password, local = false, timeoutMs = local ? 180000 : 20000} = {}, fetcher = fetch) {
  if (typeof login !== 'string' || !login.trim() || typeof password !== 'string' || !password ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) fail('CONFIG');
  const budget = {deadline: Date.now() + timeoutMs, count: 0, max: local ? 240 : 40, retries: 2};
  const warnings = new Set();
  try {
    const request = await openSession(fetcher, budget, login, password);
    await request(REPORT);
    const now = Date.now();
    const purchase_window = {from:day(now - 365 * DAY), to:day(now)};
    const data = await request(REPORT + 'model.php', {
      cardId: '', posTrxType: '', siteId: '',
      dateStart: purchase_window.from, timeStart: '00:00',
      dateEnd: purchase_window.to, timeEnd: '23:59',
    });
    const parsed = readRows(htmlRows(transactionsTable(payload(data.text, 'rows'), true)));
    let balance = null, registry = [];
    try {
      const fresh = await openSession(fetcher, budget, login, password);
      ({balance, registry} = await snapshot(fresh, warnings));
    } catch (e) {
      if (e.message === 'LUKOIL_AUTH' || e.message === 'LUKOIL_RATE') warnings.add(e.message);
      warnings.add('LUKOIL_BALANCE');
      warnings.add('LUKOIL_REGISTRY');
    }
    // Snapshot dates bound the query, not the first/last transaction. A current
    // fleet card registry cannot provide a vehicle for an old transaction.
    return {...normalize(parsed, registry, balance, warnings), purchase_window};
  } catch (e) {
    if (/^LUKOIL_(AUTH|NETWORK|REPORT|FORMAT|SIZE|RATE)$/.test(e?.message)) {
      const error = new Error(e.message);
      if (safeStage.test(e.stage)) error.stage = e.stage;
      else if (budget.count && e.message !== 'LUKOIL_NETWORK')
        error.stage = 'step' + budget.count + '_' + e.message.slice(7).toLowerCase();
      if (budget.phase) error.phase = budget.phase;
      throw error;
    }
    fail('NETWORK');
  }
}
