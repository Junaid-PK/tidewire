// Arithmetic behind the Desk panels: currencies, holdings, one-year risk, correlation and alert rules. No DOM and no network.
import { perYear } from './indicators.js';
const DAY = 864e5,
  ok = Number.isFinite;

// ---------- currencies ----------
const MINOR = { GBp: 'GBP', ZAc: 'ZAR', ILA: 'ILS' }; // prices in pence, cents and agorot: a hundredth of the currency
const PER_UNIT = new Set(['EUR', 'GBP', 'AUD', 'NZD']); // quoted as dollars per unit; every other currency as units per dollar
const NAMED = new Set(['JPY', 'CHF', 'CAD', 'CNY', 'INR', 'MXN', 'SEK', 'PKR']); // have a friendly USDxxx symbol
/** "gbp" -> "GBP", "GBp" or "GBX" -> "GBp", "" -> null, anything that is not a currency code -> undefined */
export function cleanCurrency(text) {
  const t = String(text ?? '').trim(),
    u = t.toUpperCase();
  if (!t) return null;
  if (t === 'GBp' || u === 'GBX') return 'GBp';
  if (u === 'ZAC') return 'ZAc';
  return /^[A-Z]{3}$/.test(u) ? u : undefined;
}
/** The symbol whose quote converts this currency to dollars. null for dollars. */
export function fxSymbol(ccy) {
  const c = MINOR[ccy] ?? ccy;
  return !c || c === 'USD' ? null : PER_UNIT.has(c) ? `${c}USD` : NAMED.has(c) ? `USD${c}` : `${c}=`;
}
/** Dollars per unit, given the last price of fxSymbol(ccy) */
export const fxRate = (ccy, last) => (PER_UNIT.has(MINOR[ccy] ?? ccy) ? last : 1 / last) / (MINOR[ccy] ? 100 : 1);
export function toUsd(ccy, quotes) {
  if (ccy === 'USD') return 1;
  const q = ccy ? quotes.get(fxSymbol(ccy)) : null;
  return q && !q.error && q.last > 0 ? fxRate(ccy, q.last) : null;
}
/** Currency a quote's price is in. Pairs carry none, and the feed labels Tel Aviv prices ILS although they are in agorot. */
export function quoteCurrency(q) {
  if (q?.type === 'fx') {
    const m = /^([A-Z]{3})?([A-Z]{3})=$/.exec(q.feed ?? '') ?? /^([A-Z]{3})([A-Z]{3})$/.exec(q.symbol ?? '');
    return !m ? null : m[1] ? m[2] : PER_UNIT.has(m[2]) ? 'USD' : m[2];
  }
  return q?.currency === 'ILS' && /tel aviv/i.test(q.exchange ?? '') ? 'ILA' : (q?.currency ?? null);
}

// ---------- holdings ----------
export const YIELD_ONLY = 'is quoted as a yield, not a price, so a holding in it cannot be valued';
/** holdings: [{ id, symbol, qty (negative = short), cost (per unit), ccy (currency of the cost, null = same as the quote) }], quotes: Map symbol -> quote.
 *  -> { rows, totals }. Money is in US dollars. Weight is the share of gross exposure, so it stays meaningful when shorts offset longs. */
export function valueHoldings(holdings, quotes) {
  const rows = holdings.map((h) => {
    const q = quotes.get(h.symbol),
      base = {
        ...h,
        q,
        quoteCcy: null,
        value: null,
        day: null,
        gain: null,
        gainPct: null,
        costValue: null,
        weight: null,
        error: null,
      };
    if (!q) return { ...base, pending: true };
    if (q.error) return { ...base, error: q.error, waiting: !!q.retry };
    if (q.unit === 'yield') return { ...base, error: `${h.symbol} ${YIELD_ONLY}` };
    const ccy = quoteCurrency(q),
      fx = toUsd(ccy, quotes);
    base.quoteCcy = ccy;
    if (!ccy) return { ...base, error: 'The source does not give a currency for this price' };
    if (fx == null)
      return {
        ...base,
        ...(quotes.has(fxSymbol(ccy))
          ? { error: `No ${ccy} rate to convert with`, waiting: !!quotes.get(fxSymbol(ccy)).retry }
          : { pending: true }),
      };
    const cfx = toUsd(h.ccy ?? ccy, quotes),
      value = h.qty * q.last * fx,
      costValue = cfx == null ? null : h.qty * h.cost * cfx,
      gain = costValue == null ? null : value - costValue;
    return {
      ...base,
      value,
      day: ok(q.change) ? h.qty * q.change * fx : null,
      costValue,
      gain,
      gainPct: costValue ? (gain / Math.abs(costValue)) * 100 : null,
    };
  });
  const sum = (f) => rows.reduce((a, r) => a + (f(r) ?? 0), 0),
    gross = sum((r) => Math.abs(r.value ?? 0)),
    short = sum((r) => Math.min(0, r.value ?? 0));
  for (const r of rows) if (r.value != null && gross) r.weight = (r.value / gross) * 100;
  const day = sum((r) => r.day),
    gain = sum((r) => r.gain),
    dayBase = sum((r) => (r.day == null ? 0 : Math.abs(r.value - r.day))),
    costBase = sum((r) => (r.gain == null ? 0 : Math.abs(r.costValue)));
  return {
    rows,
    totals: {
      net: gross + 2 * short,
      gross,
      long: gross + short,
      short,
      day,
      dayPct: dayBase ? (day / dayBase) * 100 : null,
      gain,
      gainPct: costBase ? (gain / costBase) * 100 : null,
      missing: rows.filter((r) => r.value == null && !r.pending && !r.waiting).length,
      waiting: rows.filter((r) => r.waiting).length,
      valued: rows.filter((r) => r.value != null).length,
    },
  };
}

/** "1,234.5", "$12", "(3)" and, where the comma is the decimal mark, "1.234,5" -> number, else null */
export function readNumber(text, comma = false) {
  let t = String(text ?? '')
    .trim()
    .replace(/\u2212/g, '-')
    .replace(/[\s$€£¥']/g, '');
  const paren = /^\((.+)\)$/.exec(t);
  if (paren) t = `-${paren[1]}`;
  t = comma ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,(?=\d{3}(\D|$))/g, '');
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t) ? Number(t) : null;
}
const COLS = {
  symbol: /^(symbol|ticker)/i,
  qty: /^(quantity|qty|shares|units)/i,
  cost: /^(average|avg|unit cost|cost per|cost\/|purchase price|price paid|cost$|price$)/i,
  ccy: /^(currency|ccy)/i,
};
function cells(line, sep) {
  const out = [''];
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === sep && !q) out.push('');
    else out[out.length - 1] += ch;
  }
  return out.map((c) => c.trim());
}
/** Holdings from CSV text, with or without a heading row -> { holdings, problems: ["Line 3: …"] } */
export function readCsv(text) {
  const src = String(text).replace(/^\uFEFF/, ''),
    lines = src.split(/\r\n|\r|\n/),
    holdings = [],
    problems = [];
  const sep = ['\t', ';'].find((c) => src.includes(c)) ?? ',',
    comma = sep === ';' && /\d,\d+\s*"?\s*(;|$)/m.test(src) && !/\d\.\d{1,2}\s*"?\s*(;|$)/m.test(src);
  const find = (line) => {
    const c = cells(line, sep);
    return Object.fromEntries(Object.entries(COLS).map(([k, re]) => [k, c.findIndex((x) => re.test(x))]));
  };
  const head = lines.findIndex((l) => {
      const f = find(l);
      return f.symbol >= 0 && f.qty >= 0;
    }),
    at = head < 0 ? { symbol: 0, qty: 1, cost: 2, ccy: 3 } : find(lines[head]);
  if (at.cost < 0)
    return {
      holdings,
      problems: ['There is no column for the average cost. Use the headings symbol, quantity, average cost, currency'],
    };
  lines.forEach((line, i) => {
    if (i <= head || !/[^,;\s"]/.test(line)) return;
    const c = cells(line, sep),
      h = makeHolding({ symbol: c[at.symbol], qty: c[at.qty], cost: c[at.cost], ccy: c[at.ccy] }, comma);
    if (h.error) problems.push(`Line ${i + 1}: ${h.error}`);
    else holdings.push(h);
  });
  if (!holdings.length && !problems.length) problems.push('The file has no rows');
  return { holdings, problems };
}
/** Typed or imported words -> { symbol, qty, cost, ccy } or { error: sentence } */
export function makeHolding({ symbol, qty, cost, ccy }, comma = false) {
  const s = String(symbol ?? '')
      .trim()
      .toUpperCase(),
    n = readNumber(qty, comma),
    c = readNumber(cost, comma),
    cur = cleanCurrency(ccy);
  if (!/^[A-Z0-9.@=\-/^]{1,24}$/.test(s))
    return { error: s ? `“${s.slice(0, 24)}” is not a symbol` : 'Enter a symbol' };
  if (!n) return { error: `Enter a quantity for ${s}. Use a minus sign for a short position` };
  if (c == null || c < 0) return { error: `Enter the average cost per unit for ${s}` };
  if (cur === undefined) return { error: `“${String(ccy).slice(0, 12)}” is not a three-letter currency code` };
  return { symbol: s, qty: n, cost: c, ccy: cur };
}
const quoted = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export const writeCsv = (holdings) =>
  [
    'symbol,quantity,average cost,currency',
    ...holdings.map((h) => [h.symbol, h.qty, h.cost, h.ccy ?? ''].map((v) => quoted(String(v))).join(',')),
  ].join('\r\n') + '\r\n';

// ---------- daily series: arrays of [date in ms, close], oldest first ----------
/** Closes of finished days only: today's bar still moves while its market is open */
export const closes = (bars, now = Date.now()) =>
  bars.filter((b) => ok(b.c) && b.t + DAY <= now).map((b) => [b.t, b.c]);
/** Foreign closes in dollars, using the latest exchange rate on or before each date */
export function closesInUsd(series, ccy, fx) {
  if (ccy === 'USD') return series;
  let i = -1;
  return series.flatMap(([t, c]) => {
    while (i + 1 < fx.length && fx[i + 1][0] <= t) i++;
    return i < 0 ? [] : [[t, c * fxRate(ccy, fx[i][1])]];
  });
}
/** Keep only the dates every series has -> { dates, values: [[…], …] } */
export function align(list) {
  if (!list.length) return { dates: [], values: [] };
  const maps = list.map((x) => new Map(x)),
    dates = list[0].map((p) => p[0]).filter((t) => maps.every((m) => m.has(t)));
  return { dates, values: maps.map((m) => dates.map((t) => m.get(t))) };
}
export const returns = (v) => v.slice(1).map((x, i) => x / v[i] - 1);
export const steps = (v) => v.slice(1).map((x, i) => x - v[i]);
export const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const cov = (a, b) => {
  const ma = mean(a),
    mb = mean(b);
  return a.reduce((s, x, i) => s + (x - ma) * (b[i] - mb), 0) / (a.length - 1);
};
export const stdev = (a) => (a.length > 1 ? Math.sqrt(cov(a, a)) : null);
/** a: daily results, per: results in a year (perYear of the close dates) */
export const annualVol = (r, per) => (r.length > 1 ? stdev(r) * Math.sqrt(per) : null);
export function beta(r, bench) {
  const v = r.length > 1 ? cov(bench, bench) : 0;
  return v > 0 ? cov(r, bench) / v : null;
}
export function correlation(a, b) {
  if (a.length < 3) return null;
  const d = Math.sqrt(cov(a, a) * cov(b, b));
  return d > 0 ? Math.max(-1, Math.min(1, cov(a, b) / d)) : null;
}
/** Correlation over each run of n days, lined up with its last day; null until there are n */
export const rolling = (a, b, n) =>
  a.map((_, i) => (i + 1 < n ? null : correlation(a.slice(i + 1 - n, i + 1), b.slice(i + 1 - n, i + 1))));
/** Quantile with linear interpolation between ranked values */
export function quantile(a, p) {
  if (!a.length) return null;
  const x = [...a].sort((m, n) => m - n),
    k = (x.length - 1) * p,
    i = Math.floor(k);
  return x[i] + (k - i) * ((x[i + 1] ?? x[i]) - x[i]);
}
/** Loss that daily results exceeded on (1 - level) of days, as a positive fraction. 0 when even that day was a gain. */
export const valueAtRisk = (r, level = 0.95) => (r.length ? Math.max(0, -quantile(r, 1 - level)) : null);
/** Deepest fall from a high to a later low -> { depth (0 or negative), from, to } as indexes into v */
export function drawdown(v) {
  let peak = 0,
    out = { depth: 0, from: 0, to: 0 };
  v.forEach((x, i) => {
    if (x > v[peak]) peak = i;
    const d = x / v[peak] - 1;
    if (d < out.depth) out = { depth: d, from: peak, to: i };
  });
  return out;
}

/** One year of history at today's weights. positions: [{ symbol, value (dollars, signed), series (dollar closes) | null, why? }], bench: series | null.
 *  Weights are held constant, as if the holdings were rebalanced every day. */
export function riskReport(positions, bench, { minCloses = 200 } = {}) {
  const enough = (p) => p.series?.length >= minCloses,
    used = positions.filter(enough);
  const leftOut = positions
    .filter((p) => !enough(p))
    .map((p) => ({
      symbol: p.symbol,
      why: p.why ?? `only ${p.series?.length ?? 0} daily closes in the past year, and ${minCloses} are needed`,
    }));
  const gross = used.reduce((a, p) => a + Math.abs(p.value), 0);
  if (!used.length || !gross) return { used: [], leftOut, n: 0 };
  const { dates, values } = align([...used.map((p) => p.series), ...(bench ? [bench] : [])]);
  if (dates.length < 30) return { used: [], leftOut, n: 0, few: dates.length };
  const rs = values.map(returns),
    b = bench ? rs.pop() : null,
    r = rs[0].map((_, i) => used.reduce((a, p, k) => a + (p.value / gross) * rs[k][i], 0));
  const grow = (x) => {
      let v = 100;
      return [100, ...x.map((y) => (v *= 1 + y))];
    },
    line = grow(r),
    dd = drawdown(line),
    per = perYear(dates),
    risk = valueAtRisk(r);
  return {
    used,
    leftOut,
    gross,
    n: r.length,
    perYear: per,
    dates,
    line,
    benchLine: b && grow(b),
    vol: annualVol(r, per),
    beta: b && beta(r, b),
    drawdown: { depth: dd.depth, from: dates[dd.from], to: dates[dd.to] },
    varPct: risk,
    varUsd: risk * gross,
  };
}

// ---------- alerts ----------
/** rule: { kind: 'above' | 'below' | 'move', level, side: null | 'out' | 'in', fired: null | {…} }.
 *  Returns the fields to change, or null. A rule fires only when it is seen going from out to in, so a price that is already
 *  past the level, a repeated last close, or a rule that has just been re-armed cannot set it off. */
export function checkRule(rule, q, now = Date.now()) {
  if (rule.fired || !q || q.error || q.stale || !ok(q.last)) return null;
  const v = rule.kind === 'move' ? Math.abs(q.changePct ?? NaN) : q.last;
  if (!ok(v)) return null;
  const side = (rule.kind === 'below' ? v <= rule.level : v >= rule.level) ? 'in' : 'out';
  if (side === rule.side) return null;
  return side === 'in' && rule.side === 'out'
    ? { side, fired: { at: now, price: q.last, changePct: q.changePct ?? null, asOf: q.asOf ?? null } }
    : { side };
}
export const rearm = (rule) => ({ ...rule, fired: null, last: rule.fired ?? rule.last ?? null, side: null });
