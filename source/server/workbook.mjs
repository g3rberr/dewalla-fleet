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
export async function workbookRows(buffer) {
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
