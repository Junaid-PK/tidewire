import { ApiError, cached, getJSON, getText, pool } from '../lib/upstream.js';
import { num, csv } from '../lib/parse.js';
import { ALIASES } from '../lib/symbols.js';

const DAY = 864e5,
  MIN = 60e3,
  KEEP = { staleMs: 7 * DAY };
const iso = (t) => new Date(t).toISOString().slice(0, 10),
  ms = (d) => Date.parse(`${d}T00:00:00Z`);
const round = (v, dp) => (v == null ? null : Number(v.toFixed(dp)));
/** Calendar months, clamped to the end of the month: 31 March less one month is 28 February */
export function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number),
    last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return iso(Date.UTC(y, m - 1 + n, Math.min(d, last)));
}

// ---------- Treasury curve ----------
/** Treasury CSV -> [{ date, y: { months: yield } }], oldest first. Files differ in columns ("1.5 Month" starts in 2025) and blanks. */
export function parseCurve(text) {
  const rows = csv(text),
    cols = Object.keys(rows[0] ?? {}).flatMap((k) => {
      const m = /^([\d.]+)\s*(mo|yr)/i.exec(k);
      return m ? [[k, m[1] * (/^y/i.test(m[2]) ? 12 : 1)]] : [];
    });
  return rows
    .flatMap((r) => {
      const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(r.Date ?? '');
      if (!m) return [];
      const y = Object.fromEntries(cols.map(([k, months]) => [months, num(r[k])]).filter(([, v]) => v != null));
      return Object.keys(y).length ? [{ date: `${m[3]}-${m[1]}-${m[2]}`, y }] : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}
export const BACK = [
  ['1D', '1 day'],
  ['1W', '1 week'],
  ['1M', '1 month'],
  ['3M', '3 months'],
  ['1Y', '1 year'],
];
/** The business day to compare with: the last published date on or before the target. null if the data does not go back that far. */
export function pickDate(dates, latest, back) {
  const target = {
    '1D': () => iso(ms(latest) - DAY),
    '1W': () => iso(ms(latest) - 7 * DAY),
    '1M': () => addMonths(latest, -1),
    '3M': () => addMonths(latest, -3),
    '1Y': () => addMonths(latest, -12),
  }[back]();
  return dates.findLast((d) => d <= target) ?? null;
}
const bps = (a, b) => (a == null || b == null ? null : Math.round((a - b) * 1000) / 10);
export function buildCurve(rows) {
  const last = rows.at(-1),
    dates = rows.map((r) => r.date),
    byDate = new Map(rows.map((r) => [r.date, r.y]));
  const months = [...new Set(rows.flatMap((r) => Object.keys(r.y).map(Number)))].sort((a, b) => a - b);
  const compare = BACK.map(([id, label]) => {
    const date = pickDate(dates, last.date, id),
      y = byDate.get(date) ?? {};
    return { id, label, date, y: months.map((m) => y[m] ?? null), change: months.map((m) => bps(last.y[m], y[m])) };
  });
  const spreads = [
    ['2', '10-year minus 2-year', 24],
    ['3', '10-year minus 3-month', 3],
  ].map(([id, name, m]) => {
    const at = (date) => bps(byDate.get(date)?.[120], byDate.get(date)?.[m]),
      now = at(last.date);
    return {
      id,
      name,
      now,
      change: compare.map((c) => {
        const then = c.date && at(c.date);
        return now == null || then == null ? null : round(now - then, 1);
      }),
      points: rows.map((r) => [ms(r.date), at(r.date)]),
    };
  });
  return {
    tenors: months.map((m) => ({ months: m, label: m < 12 ? `${m}M` : `${m / 12}Y` })),
    latest: { date: last.date, y: months.map((m) => last.y[m] ?? null) },
    compare,
    spreads,
  };
}
const curveURL = (y) =>
  `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${y}&page&_format=csv`;
async function curve() {
  const [year, month] = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
  })
    .format()
    .split('-')
    .map(Number);
  // Early in January the newest curve can still be last year's, and a year before that sits one file further back.
  const years = month === 1 ? [year, year - 1, year - 2] : [year, year - 1];
  const got = await pool(3, years, (y) =>
    cached(
      `curve:${y}`,
      y === year ? 15 * MIN : DAY,
      async () => {
        const text = await getText(curveURL(y), { timeout: 25000 }).catch((e) => {
          if (e.code === 'notfound' && y === year) return 'Date';
          throw e;
        }); // no file until the first rates of the year
        if (!/^\W*Date\b/.test(text))
          throw new ApiError(502, 'The Treasury sent something other than its rate file', 'parse');
        return parseCurve(text);
      },
      KEEP,
    ),
  );
  const rows = got.flatMap((c) => c.value ?? []).sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length)
    throw (
      got.find((c) => c.error instanceof Error)?.error ??
      new ApiError(502, 'The Treasury file has no rates in it', 'empty')
    );
  const lost = years.filter((_, i) => !got[i].value);
  return {
    ...buildCurve(rows),
    source: 'US Treasury',
    asOf: rows.at(-1).date,
    stale: got[0].stale || !got[0].value,
    missing: lost.length ? `The Treasury file for ${lost.join(' and ')} did not load` : null,
  };
}

// ---------- Currencies ----------
/** Frankfurter time series (units per euro) -> { days, rates: { USD: [...] } } on one shared calendar, for currencies that are still published */
export function refTable(json) {
  const days = Object.keys(json.rates).sort(),
    codes = Object.keys(json.rates[days.at(-1)] ?? {});
  return {
    days,
    rates: Object.fromEntries([
      ['EUR', days.map(() => 1)],
      ...codes.map((c) => [c, days.map((d) => num(json.rates[d][c]))]),
    ]),
  };
}
const PAIRS = ALIASES.filter((a) => a.type === 'fx').map((a) => ({
  symbol: a.symbol,
  base: a.symbol.slice(0, 3),
  quote: a.symbol.slice(3),
}));
async function fx() {
  try {
    // Euro-based, as the bank publishes it. A dollar-based request comes back already divided and rounded.
    const c = await cached(
      'fx:ref',
      30 * MIN,
      async () => refTable(await getJSON(`https://api.frankfurter.dev/v1/${addMonths(iso(Date.now()), -12)}..`)),
      KEEP,
    );
    return { pairs: PAIRS, ref: c.value, asOf: c.value.days.at(-1), stale: c.stale };
  } catch (e) {
    return { pairs: PAIRS, ref: null, asOf: null, stale: false, refError: e.message };
  } // live pairs still work without it
}

// ---------- Economic data ----------
const S = (id, group, name, freq, how, unit, dp, text) => ({ id, group, name, freq, how, unit, dp, text });
export const SERIES = [
  S(
    'CPIAUCNS',
    'Prices',
    'CPI, yearly change',
    'm',
    'yoy',
    '%',
    2,
    'Consumer price index for all urban consumers, all items, not seasonally adjusted.',
  ),
  S(
    'CPILFENS',
    'Prices',
    'Core CPI, yearly change',
    'm',
    'yoy',
    '%',
    2,
    'Consumer price index without food and energy, not seasonally adjusted.',
  ),
  S(
    'PCEPILFE',
    'Prices',
    'Core PCE prices, yearly change',
    'm',
    'yoy',
    '%',
    2,
    'Price index of personal consumption without food and energy, seasonally adjusted.',
  ),
  S(
    'T10YIE',
    'Prices',
    '10-year breakeven inflation',
    'd',
    'level',
    '%',
    2,
    'As published: the 10-year Treasury yield minus the yield on 10-year inflation-protected Treasuries.',
  ),
  S(
    'UNRATE',
    'Jobs',
    'Unemployment rate',
    'm',
    'level',
    '%',
    1,
    'As published: unemployed people as a share of the labor force, seasonally adjusted.',
  ),
  S(
    'PAYEMS',
    'Jobs',
    'Payrolls, monthly change',
    'm',
    'diff',
    'K',
    0,
    'Jobs outside farming, in thousands, seasonally adjusted.',
  ),
  S(
    'ICSA',
    'Jobs',
    'Initial jobless claims',
    'w',
    'level',
    'n',
    0,
    'As published: new claims for unemployment insurance in the week ending on the date shown, seasonally adjusted.',
  ),
  S(
    'A191RL1Q225SBEA',
    'Growth',
    'GDP growth, annual rate',
    'q',
    'level',
    '%',
    1,
    'As published: change in real gross domestic product from the quarter before, at an annual rate, seasonally adjusted.',
  ),
  S(
    'RSAFS',
    'Growth',
    'Retail sales, monthly change',
    'm',
    'mom',
    '%',
    2,
    'Retail and food services sales in dollars, seasonally adjusted, not adjusted for inflation.',
  ),
  S(
    'INDPRO',
    'Growth',
    'Industrial output, monthly change',
    'm',
    'mom',
    '%',
    2,
    'Industrial production index, seasonally adjusted.',
  ),
  S(
    'UMCSENT',
    'Growth',
    'Consumer sentiment',
    'm',
    'level',
    'i',
    1,
    'As published: University of Michigan index, where the first quarter of 1966 is 100.',
  ),
  S(
    'HOUST',
    'Housing',
    'Housing starts',
    'm',
    'level',
    'K',
    0,
    'As published: new homes started, in thousands at an annual rate, seasonally adjusted.',
  ),
  S(
    'MORTGAGE30US',
    'Housing',
    '30-year mortgage rate',
    'w',
    'level',
    '%',
    2,
    'As published: Freddie Mac weekly average for a 30-year fixed-rate mortgage.',
  ),
  S(
    'DFF',
    'Money',
    'Federal funds rate',
    'd',
    'level',
    '%',
    2,
    'As published: effective rate, the average banks paid each other for overnight loans that day.',
  ),
  S(
    'M2SL',
    'Money',
    'M2 money supply, yearly change',
    'm',
    'yoy',
    '%',
    2,
    'M2 money stock in dollars, seasonally adjusted.',
  ),
];
const byId = new Map(SERIES.map((d) => [d.id, d]));

/** FRED CSV -> [[date, value | null]]. A missing reading is "." or blank. */
export function parseFred(text) {
  const rows = csv(text),
    [d, v] = Object.keys(rows[0] ?? {});
  if (!/^(observation_)?date$/i.test(d ?? '') || !v)
    throw new ApiError(502, 'FRED sent something other than a data file', 'parse');
  return rows.map((r) => [r[d], num(r[v])]);
}
/** Changes look up the calendar month they compare with, so a missing month leaves a gap instead of shifting the base. */
export function transform(obs, how) {
  if (how === 'level') return obs;
  const at = new Map(obs),
    back = how === 'yoy' ? -12 : -1;
  return obs.map(([d, v]) => {
    const b = at.get(addMonths(d, back));
    return [d, v == null || b == null ? null : how === 'diff' ? v - b : (v / b - 1) * 100];
  });
}
/** Points to draw. A single missing month stays as a break in the line. Runs of blanks (holidays, years when a survey was quarterly) are dropped. */
export const tidy = (pts, freq) =>
  pts.filter(([, v], i) => v != null || (freq !== 'd' && pts[i - 1]?.[1] != null && pts[i + 1]?.[1] != null));
const STEP = { m: -1, q: -3 };
export function summarize(pts, { freq, dp }) {
  const full = pts.filter((p) => p[1] != null),
    [date, v] = full.at(-1) ?? [null, null],
    [prevDate, p] = full.at(-2) ?? [null, null];
  const latest = round(v, dp),
    prev = round(p, dp),
    recent = date ? full.filter(([d]) => d >= addMonths(date, -24)).map((x) => round(x[1], 4)) : [],
    n = Math.ceil(recent.length / 60);
  return {
    latest,
    date,
    prev,
    prevDate,
    skipped: !!prevDate && freq in STEP && addMonths(date, STEP[freq]) !== prevDate,
    change: latest == null || prev == null ? null : round(latest - prev, dp),
    trend: recent.filter((_, i) => (recent.length - 1 - i) % n === 0),
  };
}
const loadFred = (id, before) =>
  cached(
    `fred:${id}`,
    30 * MIN,
    async () => {
      before?.();
      return parseFred(await getText(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`));
    },
    KEEP,
  );
async function macro() {
  let fails = 0,
    at = Infinity,
    stale = false; // after two failures to connect, stop asking: each would wait out its own timeout
  const got = await pool(4, SERIES, async (d) => {
    const c = await loadFred(d.id, () => {
      if (fails >= 2) throw new ApiError(504, 'FRED is not answering', 'network');
    }).catch((e) => {
      if (e.code === 'network') fails++;
      throw e;
    });
    at = Math.min(at, c.at);
    stale ||= c.stale;
    return summarize(transform(c.value, d.how), d);
  });
  if (got.every((g) => g.error)) throw got[0].error;
  return {
    items: SERIES.map((d, i) => ({ ...d, ...(got[i].error ? { error: got[i].error.message } : got[i]) })),
    source: 'FRED, Federal Reserve Bank of St. Louis',
    asOf: new Date(at).toISOString(),
    stale,
  };
}
async function macroSeries({ query }) {
  const d = byId.get(query.id);
  if (!d) throw new ApiError(400, 'That series is not in the list', 'series');
  const c = await loadFred(d.id),
    pts = transform(c.value, d.how),
    since = addMonths(iso(Date.now()), -120);
  return {
    ...d,
    points: tidy(pts, d.freq).map(([t, v]) => [ms(t), round(v, 4)]),
    gaps: d.freq === 'd' ? [] : pts.filter(([t, v]) => v == null && t >= since).map((p) => p[0]),
    source: 'FRED, Federal Reserve Bank of St. Louis',
    asOf: new Date(c.at).toISOString(),
    stale: c.stale,
  };
}

export default [
  { path: '/api/curve', handler: curve },
  { path: '/api/fx', handler: fx },
  { path: '/api/macro', handler: macro },
  { path: '/api/macro/series', handler: macroSeries },
];
