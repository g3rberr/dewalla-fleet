import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { workbookRows } from '../workbook.mjs';

// Generate tiny ZIP fixtures without Excel or files on disk.
function zip(entries, method = 8) {
  const parts = [], directory = [];
  let offset = 0;
  for (const [path, content] of Object.entries(entries)) {
    const name = Buffer.from(path), data = Buffer.from(content);
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    parts.push(local, name, compressed);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const end = Buffer.alloc(22), index = Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, index, end]);
}

const table = cells => '<worksheet><sheetData><row>' + cells + '</row></sheetData></worksheet>';
const fixture = (cells, method) => zip({ 'xl/worksheets/sheet1.xml': table(cells) }, method);

test('reads first sheet by relationship, shared and inline strings, serial dates, blank cells and cached values', async () => {
  const bytes = zip({
    'xl/workbook.xml': '<workbook><sheets><sheet r:id="rId3"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId3" Target="/xl/worksheets/sheet3.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><r><t>Kart </t></r><r><t>nömrəsi</t></r></si><si><t>00023</t></si></sst>',
    'xl/worksheets/sheet1.xml': table('<c><v>100</v></c>'),
    'xl/worksheets/sheet3.xml': `<worksheet><sheetData>
      <row><c r="A1" t="s"><v>0</v></c>
        <c r="C1" t="inlineStr"><is><t>Дата &amp; время &#x20bc;</t></is></c>
        <c t="inlineStr"><is><r><t>Сумма </t></r><r><t>продажи</t></r></is></c></row>
      <row><c r="A2" t="s"><v>1</v></c><c r="B2"/><c r="C2"><v>45908.3125</v></c>
        <c r="D2"><f>DO_NOT_EXECUTE()</f><v>1.50</v></c></row></sheetData></worksheet>`,
  });
  const expected = [['Kart nömrəsi', '', 'Дата & время ₼', 'Сумма продажи'], ['00023', '', '45908.3125', '1.50']];
  assert.deepEqual(await workbookRows(bytes), expected);
  assert.deepEqual(await workbookRows(Uint8Array.from(bytes).buffer), expected);
});

test('reads uncompressed data and aligned wide columns', async () => {
  const rows = await workbookRows(fixture('<c r="AA1"><v>0</v></c>', 0));
  assert.deepEqual(rows, [[...Array(26).fill(''), '0']]);
});

test('rejects invalid archives, malformed XML, unsupported date system and invalid string references', async () => {
  const badCrc = fixture('<c><v>1</v></c>', 0);
  badCrc[badCrc.indexOf('<v>1')+3] = 50;
  for (const invalid of [
    new Uint8Array(), badCrc, fixture('').subarray(1), fixture('<c></v>'),
    fixture('<c t="s"><v>3</v></c>'), fixture('<!DOCTYPE x SYSTEM "file:///ignored">'),
    zip({ 'xl/workbook.xml': '<workbook><workbookPr date1904="1"/></workbook>' }),
    zip({ 'xl/workbook.xml': '<workbook><sheet r:id="R"/></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="R" Target="../sheet.xml"/></Relationships>' }),
  ]) await assert.rejects(workbookRows(invalid), { message: 'LUKOIL_FORMAT' });
});

test('limits both declared and actual expanded length, input bytes and excessive dimensions', async () => {
  const forged = fixture('<c><v>' + '9'.repeat(100000) + '</v></c>');
  const index = forged.readUInt32LE(forged.length - 6);
  forged.writeUInt32LE(32, index + 24);
  const oversized = fixture('');
  oversized.writeUInt32LE(13000000, oversized.readUInt32LE(oversized.length - 6) + 24);
  for (const invalid of [forged, oversized, new Uint8Array(5 * 1024 * 1024 + 1), fixture('<c r="XFD1"/>')]) {
    await assert.rejects(workbookRows(invalid), { message: 'LUKOIL_SIZE' });
  }
});
