// Runs in Chrome's isolated world, alongside the read-only report normalizer.
// Never evaluate page code, read markup, or inspect a form control's value.
function readVisibleLukoilReport(document) {
  const reject = code => { throw new Error(code); };
  try {
    const location = document?.location;
    if (location?.origin !== 'https://cabinet.lukoil.az' ||
        !/^\/lk\/lk_pages\/reports\/cards_transactions(?:\/(?:index\.php)?)?$/.test(location.pathname))
      reject('NO_REPORT');

    const visibility = {opacityProperty: true, visibilityProperty: true,
      checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true};
    function displayed(el) {
      if (!el || el.isContentEditable || el.closest('[hidden],[inert],[aria-hidden="true" i]') ||
          !el.checkVisibility?.(visibility)) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }
    const table = document.querySelector('table#report');
    if (!displayed(table)) reject('NO_REPORT');
    const rows = table.rows;
    if (rows.length > 20000) reject('LUKOIL_SIZE');

    // Read text nodes and simple visual formatting only. In particular,
    // innerText on a hidden element could fall back to its full textContent.
    const formatting = new Set(['A','ABBR','B','BDI','CENTER','CODE','DIV','EM',
      'FONT','I','NOBR','P','SMALL','SPAN','STRONG','TIME','U']);
    let total = 0, nodes = 0;
    function label(cell) {
      if (!displayed(cell)) return null;
      let text = '';
      function append(parent, depth) {
        if (depth > 16) reject('LUKOIL_SIZE');
        for (const child of parent.childNodes) {
          if (++nodes > 500000) reject('LUKOIL_SIZE');
          if (child.nodeType === 3) text += child.data;
          else if (child.nodeType === 1) {
            if (child.tagName === 'BR') text += ' ';
            else if (formatting.has(child.tagName) && displayed(child)) append(child, depth + 1);
          }
          if (text.length > 4096) reject('LUKOIL_SIZE');
        }
      }
      append(cell, 0);
      total += text.length;
      if (total > 5 * 1024 * 1024) reject('LUKOIL_SIZE');
      return text.replace(/\s+/gu, ' ').trim();
    }

    let fields, width, seen = false, firstRow = true;
    const values = [];
    for (const row of rows) {
      if (!displayed(row) || row.parentElement?.tagName === 'TFOOT') continue;
      seen = true;
      const cells = row.cells;
      if (cells.length > 100) reject('LUKOIL_SIZE');
      if (cells.length < required.length) continue;
      // A merged row can shift an unrelated column into a whitelisted slot.
      if (Array.from(cells).some(c => c.colSpan !== 1 || c.rowSpan !== 1)) continue;
      if (!fields) {
        // Older versions use plain TDs for the first row. Accept those only
        // with a recognized first heading and a full set of required labels.
        if (row.parentElement?.tagName !== 'THEAD' && !Array.from(cells).every(c => c.tagName === 'TH') &&
            !(firstRow && rows.length>1 && names.has(norm(label(cells[0]))))) reject('LUKOIL_FORMAT');
        firstRow=false;
        const selected = new Map();
        for (let i = 0; i < cells.length; i++) {
          const title = label(cells[i]);
          const key = title && names.get(norm(title));
          if (!key) continue;
          if (selected.has(key)) reject('LUKOIL_FORMAT');
          selected.set(key, {key, index:i, title});
        }
        if (!required.every(key => selected.has(key))) continue;
        fields = [...selected.values()];
        width = cells.length;
        values.push(fields.map(f => f.title));
      } else {
        if (cells.length !== width || row.parentElement?.tagName === 'THEAD') continue;
        const record = fields.map(f => label(cells[f.index]));
        if (record.some((v,i) => v == null && required.includes(fields[i].key))) continue;
        values.push(record);
      }
    }
    if (!seen) reject('EMPTY');
    if (!fields) reject('LUKOIL_FORMAT');
    const report = normalize(readRows(values));
    if (!report.refuels.length) reject('EMPTY');
    return report;
  } catch (e) {
    // DOM and parser exceptions must not expose page data to the extension.
    reject(['NO_REPORT','EMPTY','LUKOIL_SIZE'].includes(e?.message) ? e.message : 'LUKOIL_FORMAT');
  }
}
