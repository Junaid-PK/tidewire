const MULT = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 };
/** "4.97T" -> 4.97e12, "+1.26%" -> 1.26, "1,234.5" -> 1234.5, "UNCH" -> 0, "" or "N/A" -> null */
export function num(v) {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim().replace(/[,$%]/g, '');
  if (s === '') return null;
  if (/^unch/i.test(s)) return 0;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([KMBT])?$/i.exec(s);
  if (!m) return null;
  return Number(m[1]) * (m[2] ? MULT[m[2].toUpperCase()] : 1);
}
/** Like num, but the feed uses 0 to mean "nothing yet" for fields such as open, high, low, P/E */
export const numNZ = (v) => {
  const n = num(v);
  return n === 0 ? null : n;
};

/** Minimal RFC-4180 CSV reader -> array of objects keyed by header */
export function csv(text) {
  const rows = [];
  let row = [],
    cell = '',
    q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const head = (rows.shift() || []).map((s) => s.replace(/^\uFEFF/, '').trim());
  return rows.map((r) => Object.fromEntries(head.map((k, i) => [k, r[i] ?? ''])));
}
