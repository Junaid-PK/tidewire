import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import routes, {
  SERIES,
  addMonths,
  buildCurve,
  parseCurve,
  parseFred,
  pickDate,
  refTable,
  summarize,
  tidy,
  transform,
} from '../server/routes/macro.js';
import { amount, cross, level, liveLegs, rateDp, refRate } from '../public/js/panels/fx.js';
import { delta, lastYears, period, reading } from '../public/js/panels/macro.js';

const read = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);
const handler = (path) => routes.find((r) => r.path === path).handler;
async function withFetch(fn, run) {
  const real = globalThis.fetch;
  globalThis.fetch = fn;
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}
const page = (url, body, status = 200) => {
  const r = new Response(body, { status });
  Object.defineProperty(r, 'url', { value: String(url) });
  return r;
};

// ---------- curve ----------
test('months are added by calendar and clamp to the end of the month', () => {
  for (const [d, n, out] of [
    ['2026-03-31', -1, '2026-02-28'],
    ['2024-02-29', -12, '2023-02-28'],
    ['2026-01-15', -3, '2025-10-15'],
    ['2026-12-21', -12, '2025-12-21'],
    ['2025-11-01', 1, '2025-12-01'],
  ])
    assert.equal(addMonths(d, n), out);
});
test('Treasury files parse with and without the 1.5-month column, oldest first', () => {
  const a = parseCurve(read('treasury-2026.csv')),
    b = parseCurve(read('treasury-2025.csv')),
    c = parseCurve(read('treasury-2024.csv'));
  assert.equal(a.at(-1).date, '2026-12-21');
  assert.equal(a[0].date, '2026-01-02');
  assert.deepEqual(a.at(-1).y, {
    1: 4.31,
    1.5: 4.38,
    2: 4.45,
    3: 4.45,
    4: 4.54,
    6: 4.65,
    12: 4.76,
    24: 4.86,
    36: 4.86,
    60: 4.86,
    84: 4.93,
    120: 5.02,
    240: 5.44,
    360: 5.41,
  });
  assert.equal(b[0].date, '2025-01-02');
  assert.ok(!('1.5' in b[0].y), 'a blank is missing, not zero');
  assert.equal(b[0].y[2], 4.36);
  assert.ok(!('1.5' in c[0].y));
  assert.equal(c[0].y[2], 5.54);
  assert.deepEqual(parseCurve('Date,"1 Mo"\n'), []);
});
test('comparison dates are the nearest earlier business day', () => {
  const dates = [...parseCurve(read('treasury-2025.csv')), ...parseCurve(read('treasury-2026.csv'))].map((r) => r.date),
    at = (b, d = '2026-12-21') => pickDate(dates, d, b);
  assert.deepEqual(
    ['1D', '1W', '1M', '3M', '1Y'].map((b) => at(b)),
    ['2026-12-18', '2026-12-14', '2026-11-20', '2026-09-21', '2025-12-19'],
  ); // 21 Nov 2026 is a Saturday, 21 Dec 2025 a Sunday
  assert.equal(at('1D', '2026-01-02'), '2025-12-31');
  assert.equal(at('1Y', '2025-12-31'), null);
});
test('curve changes and spreads are in basis points', () => {
  const c = buildCurve([...parseCurve(read('treasury-2025.csv')), ...parseCurve(read('treasury-2026.csv'))]),
    i = (l) => c.tenors.findIndex((t) => t.label === l),
    by = (id) => c.compare.find((x) => x.id === id);
  assert.deepEqual(
    c.tenors.map((t) => t.label),
    ['1M', '1.5M', '2M', '3M', '4M', '6M', '1Y', '2Y', '3Y', '5Y', '7Y', '10Y', '20Y', '30Y'],
  );
  assert.equal(by('1Y').change[i('2Y')], 138);
  assert.equal(by('1D').change[i('1M')], 0);
  assert.equal(by('1W').change[i('10Y')], 16);
  const [two, three] = c.spreads;
  assert.equal(two.now, 16);
  assert.equal(three.now, 57);
  assert.equal(two.change[4], -52);
  assert.equal(two.points[0][1], 32);
  assert.equal(two.points.length, 19);
});
test('a tenor that did not exist earlier has no change', () => {
  const c = buildCurve([
      ...parseCurve(read('treasury-2024.csv')),
      { date: '2025-01-02', y: { 1: 4.45, 1.5: 4.4, 120: 4.57 } },
    ]),
    k = c.tenors.findIndex((t) => t.months === 1.5);
  assert.equal(c.compare[0].date, '2024-12-31');
  assert.equal(c.compare[0].change[k], null);
  assert.equal(c.spreads[0].now, null);
});

// ---------- currencies ----------
const pairs = [
  ['EURUSD', 'EUR', 'USD'],
  ['GBPUSD', 'GBP', 'USD'],
  ['USDJPY', 'USD', 'JPY'],
  ['USDCNY', 'USD', 'CNY'],
].map(([symbol, base, quote]) => ({ symbol, base, quote }));
const quotes = new Map([
  ['EURUSD', { last: 1.08, prevClose: 1.07, asOf: '2026-12-22T10:18:00Z' }],
  ['GBPUSD', { error: 'No quote' }],
  ['USDJPY', { last: 160, prevClose: 162, asOf: '2026-12-22T10:17:00Z' }],
  ['USDCNY', { last: 6.7, prevClose: null }],
]);
const ref = refTable({
    base: 'EUR',
    rates: {
      '2026-12-21': { USD: 1.07, GBP: 0.84, JPY: 173, SGD: 1.4 },
      '2026-12-18': { USD: 1.06, GBP: 0.83, JPY: 172, SGD: 1.39, XXX: 5 },
    },
  }),
  live = liveLegs(pairs, quotes);
test('live crosses: EURUSD is dollars per euro, USDJPY is yen per dollar', () => {
  near(cross('EUR', 'USD', live, ref).rate, 1.08);
  near(cross('USD', 'EUR', live, ref).rate, 1 / 1.08);
  near(cross('USD', 'JPY', live, ref).rate, 160);
  near(cross('JPY', 'USD', live, ref).rate, 1 / 160);
  near(cross('EUR', 'JPY', live, ref).rate, 172.8);
  near(cross('EUR', 'USD', live, ref).move, (1.08 / 1.07 - 1) * 100);
  near(cross('USD', 'JPY', live, ref).move, (160 / 162 - 1) * 100);
  assert.ok(cross('JPY', 'USD', live, ref).move > 0, 'fewer yen per dollar means a stronger yen');
  near(cross('EUR', 'JPY', live, ref).move, ((1.08 * 160) / (1.07 * 162) - 1) * 100);
  assert.equal(cross('EUR', 'JPY', live, ref).asOf, '2026-12-22T10:17:00Z');
  assert.equal(cross('USD', 'CNY', live, ref).move, null);
});
test('a cell is all live or all reference, never a mix', () => {
  const x = cross('EUR', 'GBP', live, ref);
  assert.equal(x.basis, 'ref');
  near(x.rate, 0.84);
  near(x.move, (0.84 / 0.83 - 1) * 100);
  assert.equal(x.asOf, '2026-12-21');
  near(cross('USD', 'SGD', live, ref).rate, 1.4 / 1.07);
  assert.deepEqual(cross('CNY', 'SGD', live, ref), { rate: null, move: null, basis: null, asOf: null });
  assert.equal(cross('EUR', 'USD', new Map(), null).rate, null);
  assert.equal(liveLegs(pairs, new Map()).size, 0);
  assert.ok(!('XXX' in ref.rates), 'currencies no longer published are dropped');
  near(refRate(ref, 'GBP', 'JPY', 0), 172 / 0.83);
});
test('rates, colour steps and typed amounts', () => {
  assert.deepEqual([172.9, 13.84, 1.07, 0.7827, 0.006193, 0.0108, 18380].map(rateDp), [2, 3, 4, 4, 6, 5, 1]);
  assert.deepEqual([null, 0, 0.04, 0.05, -0.3, 0.99, -1, 7].map(level), [0, 0, 0, 1, -2, 3, -4, 4]);
  assert.deepEqual(['1,250.5', ' 10 ', '.5', '', 'abc', '-4', '1e5'].map(amount), [
    1250.5,
    10,
    0.5,
    null,
    null,
    null,
    null,
  ]);
});

// ---------- economic data ----------
test('FRED files: blanks and dots are missing readings', () => {
  assert.deepEqual(parseFred('observation_date,X\n2026-01-01,1.5\n2026-02-01,.\n2026-03-01,\n'), [
    ['2026-01-01', 1.5],
    ['2026-02-01', null],
    ['2026-03-01', null],
  ]);
  assert.throws(() => parseFred('<!doctype html>\n<p>Sorry</p>'), /other than a data file/);
});
test('year on year is matched by calendar month, so a missing month leaves a gap and shifts nothing', () => {
  const obs = parseFred(read('fred-CPIAUCNS.csv')),
    at = (o, d) => new Map(transform(o, 'yoy')).get(d);
  near(at(obs, '2026-11-01'), (336.04 / 324.122 - 1) * 100);
  near(at(obs, '2025-09-01'), (324.8 / 315.301 - 1) * 100);
  assert.equal(at(obs, '2025-10-01'), null);
  assert.equal(at(obs, '2026-10-01'), null, 'its base month was never published');
  assert.equal(at(obs, '2024-08-01'), null);
  const absent = obs.filter(([d]) => d !== '2025-10-01');
  near(at(absent, '2026-11-01'), at(obs, '2026-11-01'));
  near(at(absent, '2026-09-01'), (336.94 / 324.8 - 1) * 100);
  assert.equal(at(absent, '2026-10-01'), null);
});
test('monthly changes need the month before', () => {
  assert.deepEqual(
    transform(parseFred(read('fred-PAYEMS.csv')), 'diff').map((p) => p[1]),
    [null, 186, 3, 144, -6],
  );
  assert.deepEqual(
    transform(
      [
        ['2026-01-01', 100],
        ['2026-03-01', 110],
        ['2026-04-01', 121],
      ],
      'mom',
    ).map((p) => p[1] && Math.round(p[1])),
    [null, null, 10],
  );
});
test('summary: latest, previous and change add up as shown, and a skipped period is flagged', () => {
  const cpi = summarize(transform(parseFred(read('fred-CPIAUCNS.csv')), 'yoy'), { freq: 'm', dp: 2 });
  assert.deepEqual(
    [cpi.latest, cpi.date, cpi.prev, cpi.prevDate, cpi.skipped, cpi.change],
    [3.68, '2026-11-01', 3.74, '2026-09-01', true, -0.06],
  );
  const inf = summarize(parseFred(read('fred-T10YIE.csv')), { freq: 'd', dp: 2 });
  assert.deepEqual(
    [inf.latest, inf.prev, inf.prevDate, inf.skipped, inf.change],
    [2.15, 2.12, '2026-11-25', false, 0.03],
  );
  assert.deepEqual(summarize([], { freq: 'm', dp: 1 }), {
    latest: null,
    date: null,
    prev: null,
    prevDate: null,
    skipped: false,
    change: null,
    trend: [],
  });
  assert.equal(
    summarize(
      Array.from({ length: 500 }, (_, i) => [new Date(Date.UTC(2025, 6, 1 + i)).toISOString().slice(0, 10), i]),
      { freq: 'd', dp: 0 },
    ).trend.at(-1),
    499,
    'thinning keeps the newest reading',
  );
});
test('drawn points keep a one-month hole and drop holidays and long blanks', () => {
  const p = [
    ['a', 1],
    ['b', null],
    ['c', 2],
    ['d', null],
    ['e', null],
    ['f', 3],
  ];
  assert.deepEqual(
    tidy(p, 'm').map((x) => x[0]),
    ['a', 'b', 'c', 'f'],
  );
  assert.deepEqual(
    tidy(p, 'd').map((x) => x[0]),
    ['a', 'c', 'f'],
  );
});
test('periods, units and ranges read correctly', () => {
  assert.equal(period('2026-11-01', 'm'), 'Nov 2026');
  assert.equal(period('2026-07-01', 'q'), 'Q3 2026');
  assert.equal(period(Date.UTC(2026, 11, 12), 'w'), '12 Dec 2026');
  assert.equal(period(null, 'm'), '–');
  const d = (id) => SERIES.find((x) => x.id === id);
  assert.equal(reading(-6, d('PAYEMS')), '−6K');
  assert.equal(reading(144, d('PAYEMS')), '+144K');
  assert.equal(reading(181000, d('ICSA')), '181K');
  assert.equal(reading(3.68, d('CPIAUCNS')), '3.68%');
  assert.equal(reading(0.29, d('RSAFS')), '+0.29%');
  assert.equal(reading(null, d('DFF')), '–');
  assert.equal(delta(-14000, d('ICSA')), '−14K');
  assert.equal(delta(-0.06, d('CPIAUCNS')), '−0.06 pt');
  assert.equal(delta(3.5, d('UMCSENT')), '+3.5');
  const pts = ['2020-11-01', '2025-10-01', '2025-11-01', '2026-11-01'].map((x) => [Date.parse(x), 1]);
  assert.equal(lastYears(pts, 1).length, 2);
  assert.equal(lastYears(pts, null).length, 4);
  assert.deepEqual(lastYears([], 5), []);
});

// ---------- routes with failing sources (no network) ----------
test('FRED down: a clear error, and it stops asking after a few tries', async () => {
  let calls = 0;
  await withFetch(
    async () => {
      calls++;
      throw new Error('offline');
    },
    () => assert.rejects(handler('/api/macro')(), /fred\.stlouisfed\.org|FRED/),
  );
  assert.ok(calls <= 8, `${calls} calls`);
  await assert.rejects(handler('/api/macro/series')({ query: { id: 'NOPE' } }), (e) => e.status === 400);
});
test('one FRED series failing leaves the rest', async () => {
  const out = await withFetch(
    async (u) =>
      String(u).endsWith('PAYEMS')
        ? page(u, 'no', 500)
        : page(u, `observation_date,X\n2025-10-01,1\n2026-09-01,2\n2026-10-01,3\n`),
    () => handler('/api/macro')(),
  );
  assert.deepEqual(
    out.items.filter((i) => i.error).map((i) => i.id),
    ['PAYEMS'],
  );
  assert.equal(out.items.find((i) => i.id === 'CPIAUCNS').latest, 200);
});
test('currencies still list live pairs when the reference rates fail', async () => {
  const out = await withFetch(
    async () => {
      throw new Error('offline');
    },
    () => handler('/api/fx')(),
  );
  assert.equal(out.ref, null);
  assert.match(out.refError, /frankfurter/);
  assert.ok(out.pairs.some((p) => p.symbol === 'USDJPY' && p.base === 'USD' && p.quote === 'JPY'));
});
test('curve survives a missing file for last year and says so', async () => {
  const year = new Date().getFullYear();
  await withFetch(
    async () => {
      throw new Error('offline');
    },
    () => assert.rejects(handler('/api/curve')(), /home\.treasury\.gov/),
  );
  const out = await withFetch(
    async (u) => (String(u).includes(`csv/${year}/`) ? page(u, read('treasury-2026.csv')) : page(u, 'no', 500)),
    () => handler('/api/curve')(),
  );
  assert.equal(out.latest.date, '2026-12-21');
  assert.equal(out.compare.at(-1).date, null);
  assert.match(out.missing, new RegExp(String(year - 1)));
});
