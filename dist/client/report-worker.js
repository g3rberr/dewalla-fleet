const {workbookRows}=(()=>{
// Small, read-only XLSX importer for the transaction report. No filesystem,
// network access, evaluation of spreadsheet formulas or external XML entities.
const MiB = 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
function invalid() { throw new Error('LUKOIL_FORMAT'); }
function limit(condition) { if (condition) throw new Error('LUKOIL_SIZE'); }

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

async function inflate(bytes, size) {
  // Avoid feeding an entire compressed archive into a transform in one write.
  let pos = 0;
  const source = new ReadableStream({
    pull(controller) {
      if (pos >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(pos, pos + 4096));
      pos += 4096;
    },
  });
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const result = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      limit(offset + value.length > size);
      result.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (offset !== size) invalid();
  return result;
}

// Accept ordinary single-volume, unencrypted ZIPs. Only requested XML parts
// are read. ZIP64 and multipart archives are intentionally unsupported.
function archive(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  limit(bytes.byteLength > 5 * MiB);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = at => view.getUint16(at, true);
  const u32 = at => view.getUint32(at, true);
  let end = bytes.length - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end+20) !== bytes.length)) end--;
  if (end < min || u32(end+4) !== 0 || u16(end+8) !== u16(end+10)) invalid();
  let dir = u32(end+16), unpacked = 0;
  if (dir + u32(end+12) !== end) invalid();
  const files = new Map(), count = u16(end+10);
  limit(count > 256);
  for (let i = 0; i < count; i++) {
    if (u32(dir) !== 0x02014b50 || u16(dir+34) || (u16(dir+8) & 1)) invalid();
    const length = u16(dir+28);
    unpacked += u32(dir+24);
    limit(length > 1024 || unpacked > 12 * MiB);
    const name = utf8.decode(bytes.subarray(dir+46, dir+46+length));
    if (files.has(name)) invalid();
    files.set(name, dir);
    dir += 46 + length + u16(dir+30) + u16(dir+32);
  }
  if (dir !== end) invalid();
  return async name => {
    const entry = files.get(name);
    if (entry == null) return null;
    const local = u32(entry+42), method = u16(entry+10), size = u32(entry+24);
    const start = local + 30 + u16(local+26) + u16(local+28);
    const stop = start + u32(entry+20);
    if (u32(local) !== 0x04034b50 || u16(local+8) !== method || (u16(local+6) & 1)
        || stop > u32(end+16) || (method !== 0 && method !== 8)
        || utf8.decode(bytes.subarray(local+30, local+30+u16(local+26))) !== name) invalid();
    let data = bytes.subarray(start, stop);
    if (method === 8) data = await inflate(data, size);
    if (data.length !== size) invalid();
    let crc = -1;
    for (let i = 0; i < size; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255];
    if ((~crc >>> 0) !== u32(entry+16)) invalid();
    return utf8.decode(data);
  };
}

const named = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
function decode(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(amp|lt|gt|apos|quot|#x[0-9a-fA-F]{1,6}|#\d{1,7});|&/g, (_, key) => {
    if (!key) invalid();
    return named[key] ?? String.fromCodePoint(Number(key.slice(1).replace(/^x/, '0x')));
  });
}
const attributes = new Map();
function attr(tag, key) {
  // Only called with the fixed attribute names used below.
  if (!attributes.has(key)) {
    attributes.set(key, new RegExp(`\\s${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  }
  const value = attributes.get(key).exec(tag);
  return value ? decode(value[1] ?? value[2]) : '';
}

// A bounded XML event reader for plain SpreadsheetML, with no DTD support.
function xml(source, root, open, close, content) {
  if (!source) invalid();
  const stack = [];
  let found = false;
  for (let i = 0; i < source.length;) {
    const left = source.indexOf('<', i);
    if (left < 0) {
      if (source.slice(i).trim()) invalid();
      break;
    }
    if (left > i) {
      if (!stack.length && source.slice(i, left).trim()) invalid();
      content?.(stack.at(-1), source.slice(i, left));
    }
    if (source.startsWith('<!--', left)) {
      const end = source.indexOf('-->', left+4);
      if (end < 0) invalid();
      i = end+3;
      continue;
    }
    const right = source.indexOf('>', left+1);
    if (right < 0) invalid();
    limit(right-left > 65536 || stack.length > 64);
    const tag = source.slice(left+1, right).trim();
    i = right + 1;
    if (tag.startsWith('?')) continue;
    const name = /^\/?(?:[\w.-]+:)?([\w.-]+)(?=[\s/]|$)/.exec(tag)?.[1];
    if (!name) invalid();
    if (tag.startsWith('/')) {
      if (stack.pop() !== name) invalid();
      close?.(name);
    } else {
      if (!stack.length) {
        if (found || name !== root) invalid();
        found = true;
      }
      open(name, tag);
      if (tag.endsWith('/')) close?.(name);
      else stack.push(name);
    }
  }
  if (!found || stack.length) invalid();
}

async function firstSheet(read) {
  const book = await read('xl/workbook.xml');
  if (!book) return 'xl/worksheets/sheet1.xml';
  let id;
  xml(book, 'workbook', (name, tag) => {
    // Never silently move a 1904-system date by four years.
    if (name === 'workbookPr' && /^(1|true)$/i.test(attr(tag, 'date1904'))) invalid();
    if (name === 'sheet' && !id) id = attr(tag, 'r:id');
  });
  if (!id) invalid();
  let path;
  xml(await read('xl/_rels/workbook.xml.rels'), 'Relationships', (name, tag) => {
    if (name !== 'Relationship' || attr(tag, 'Id') !== id) return;
    path = attr(tag, 'Target').replace(/^\/xl\//, '');
    if (!/^worksheets\/[\w.-]+\.xml$/.test(path) || attr(tag, 'TargetMode') === 'External') invalid();
  });
  if (!path) invalid();
  return 'xl/' + path;
}

function strings(source) {
  const values = [];
  if (source == null) return values;
  let value = '', phonetic = false;
  xml(source, 'sst', name => {
    if (name === 'si') value = '';
    if (name === 'rPh') phonetic = true;
  }, name => {
    if (name === 'rPh') phonetic = false;
    if (name === 'si') {
      values.push(value);
      limit(values.length > 100000);
    }
  }, (name, text) => {
    if (name === 't' && !phonetic) {
      value += decode(text);
      limit(value.length > 32767);
    }
  });
  return values;
}

function sheet(source, shared) {
  const rows = [];
  let row, type, value, phonetic = false, cells = 0, chars = 0;
  xml(source, 'worksheet', (name, tag) => {
    if (name === 'row') {
      if (row) invalid();
      row = [];
    }
    if (name === 'rPh') phonetic = true;
    if (name !== 'c') return;
    if (!row || value !== undefined) invalid();
    const ref = attr(tag, 'r');
    if (ref) {
      const letters = /^([A-Z]{1,3})[1-9]\d{0,6}$/.exec(ref)?.[1];
      if (!letters) invalid();
      let column = 0;
      for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
      limit(column > 256);
      if (column <= row.length) invalid();
      while (row.length < column - 1) row.push('');
    }
    type = attr(tag, 't');
    value = '';
  }, name => {
    if (name === 'rPh') phonetic = false;
    if (name === 'c') {
      if (type === 's') {
        if (!/^\d+$/.test(value.trim())) invalid();
        value = shared[Number(value)];
        if (value === undefined) invalid();
      }
      chars += value.length;
      limit(chars > 8 * MiB || row.length >= 256);
      row.push(type === 'e' ? '' : value);
      value = undefined;
    }
    if (name === 'row') {
      cells += row.length;
      if (row.some(Boolean)) rows.push(row);
      limit(cells > 300000 || rows.length > 20000);
      row = undefined;
    }
  }, (name, text) => {
    if (value !== undefined && !phonetic && name === (type === 'inlineStr' ? 't' : 'v')) {
      value += decode(text);
      limit(value.length > 32767);
    }
  });
  return rows;
}

/** Return the first worksheet as strings, including raw Excel 1900 serials.
 * The report parser knows which column contains dates and applies Baku time. */
async function workbookRows(buffer) {
  try {
    if (!(buffer instanceof ArrayBuffer || buffer instanceof Uint8Array)) invalid();
    const read = archive(buffer);
    const path = await firstSheet(read);
    const shared = strings(await read('xl/sharedStrings.xml'));
    return sheet(await read(path), shared);
  } catch (error) {
    if (error?.message === 'LUKOIL_SIZE') throw error;
    invalid();
  }
}

return {workbookRows}})();
const {parseReport,parseWorkbook}=(()=>{
// Port of Dewalla's read-only lukoil_portal.py and FleetRefuel importer.
// The only writes to the portal are login and the report query. Never relay
// arbitrary requests, HTML, headers, PANs, PINs or upstream errors to the UI.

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
// A user's standalone HTML need not preserve the table id.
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
function parseReport(text) {
  return normalize(readRows(reportRows(text)));
}

/** First sheet of a bounded OOXML file. Dates follow the Excel 1900 system. */
async function parseWorkbook(buffer) {
  return normalize(readRows(await workbookRows(buffer)));
}


return {parseReport,parseWorkbook}})();

self.onmessage=async({data:file})=>{
  try{
    if(file.size>5*1024*1024)throw Error('LUKOIL_SIZE');
    const report=/\.xlsx$/i.test(file.name)?await parseWorkbook(await file.arrayBuffer()):parseReport(await file.text());
    self.postMessage({report});
  }catch(e){self.postMessage({error:e.message==='LUKOIL_SIZE'?e.message:'LUKOIL_FORMAT'})}
};
