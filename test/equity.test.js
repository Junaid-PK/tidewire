import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildFinancials,
  describe,
  fiscalPeriods,
  mergeFacts,
  sameBooks,
  trimFacts,
  trimFilings,
} from '../server/routes/equity.js';
import { cikFor } from '../server/lib/ciks.js';
import { createApp } from '../server/index.js';
// Fixtures are cut from real data.sec.gov responses.
const load = (n) => JSON.parse(readFileSync(new URL(`./fixtures/sec-${n}.json`, import.meta.url)));
const M = 1e6,
  build = (n, freq) => buildFinancials(trimFacts(load(n)), freq);
const at = (o, key, label) => o.rows.find((r) => r.key === key).cells[o.periods.findIndex((p) => p.label === label)];

test('revenue is one line across three tags, and says which tag each year used', () => {
  const o = build('aapl-2017', 'annual');
  assert.equal(at(o, 'revenue', 'FY2017').v, 229234 * M);
  assert.equal(at(o, 'revenue', 'FY2018').v, 265595 * M);
  assert.equal(at(o, 'revenue', 'FY2019').v, 260174 * M);
  assert.equal(at(o, 'revenue', 'FY2019').tag, 'RevenueFromContractWithCustomerExcludingAssessedTax');
  assert.equal(at(o, 'revenueUp', 'FY2019').v.toFixed(2), '-2.04');
});
test('the fourth quarter is the year minus nine months, and cash flow quarters come from year-to-date amounts', () => {
  const o = build('aapl-2017', 'quarterly'),
    cash = ['Q1', 'Q2', 'Q3', 'Q4'].map((q) => at(o, 'ocf', `${q} FY2019`));
  assert.equal(cash[0].how, undefined);
  assert.equal(cash[1].how, 'First six months minus first quarter');
  assert.equal(cash[3].how, 'Full year minus first nine months');
  assert.equal(cash[3].v, (69391 - 49481) * M);
  const net = at(o, 'net', 'Q4 FY2019');
  assert.equal(net.v, (55256 - 41570) * M);
  assert.equal(net.how, undefined); // Apple’s 10-K still gave this quarter itself
  assert.equal(
    cash.reduce((s, c) => s + c.v, 0),
    69391 * M,
  );
});
test('periods link to the filing they came from', () => {
  const p = build('aapl-2017', 'annual').periods.at(-1);
  assert.equal(p.form, '10-K');
  assert.equal(p.end, '2019-09-28');
  assert.equal(
    p.url,
    'https://www.sec.gov/Archives/edgar/data/320193/000032019319000119/0000320193-19-000119-index.htm',
  );
});
test('fiscal years carry the company’s own name for them', () => {
  assert.deepEqual(
    build('hd-2025', 'annual').periods.map((p) => [p.label, p.end]),
    [
      ['FY2024', '2025-02-02'],
      ['FY2025', '2026-02-01'],
    ],
  ); // Home Depot names the year it starts in
  assert.deepEqual(build('nvda-2024', 'annual').periods.at(-1).label, 'FY2025'); // Nvidia names the year it ends in
  const { quarters } = fiscalPeriods(trimFacts(load('nvda-2024')).facts);
  assert.deepEqual(
    quarters.filter((q) => q.fy === 2025).map((q) => [q.n, q.end]),
    [
      [1, '2024-04-28'],
      [2, '2024-07-28'],
      [3, '2024-10-27'],
      [4, '2025-01-26'],
    ],
  );
});
test('after a stock split the latest filing wins, and the jump in EPS is flagged', () => {
  const y = build('nvda-2024', 'annual'),
    eps = at(y, 'eps', 'FY2024');
  assert.equal(eps.v, 1.19);
  assert.equal(eps.was, 11.93);
  assert.deepEqual(
    y.breaks.map((b) => [b.from, b.to, Math.round(b.ratio)]),
    [['FY2022', 'FY2023', 10]],
  );
  assert.equal(at(build('nvda-2024', 'quarterly'), 'eps', 'Q4 FY2024').v, 0.49); // not 11.93 minus a split-adjusted nine months
});
test('a quarter is left out when the year was recast and the nine months were not', () => {
  const o = build('hon-2025', 'quarterly'),
    q4 = at(o, 'capex', 'Q4 FY2025');
  assert.equal(q4.v, null);
  assert.match(q4.how, /not on the same basis/);
  assert.equal(at(o, 'capex', 'Q3 FY2025').v > 0, true);
  const q3 = at(o, 'revenue', 'Q3 FY2025');
  assert.equal(q3.v, 4929 * M);
  assert.equal(q3.was, 10408 * M);
  assert.ok(Math.abs(at(o, 'revenueUp', 'Q3 FY2026').v - (4994 / 4929 - 1) * 100) < 1e-9);
});
test('sameBooks accepts two untouched reports and refuses a recast year', () => {
  const r = (start, end, val, accn, filed) => ({ start, end, val, accn, filed }),
    y1 = r('2024-01-01', '2024-12-31', 100, 'k1', '2025-02-01'),
    n1 = r('2024-01-01', '2024-09-30', 75, 'q1', '2024-11-01'),
    n2 = r('2024-01-01', '2024-09-30', 75, 'q2', '2025-11-01'),
    nine = r('2025-01-01', '2025-09-30', 80, 'q2', '2025-11-01'),
    year = r('2025-01-01', '2025-12-31', 98, 'k2', '2026-02-01');
  assert.equal(
    sameBooks([n1, y1, n2, nine, r('2024-01-01', '2024-12-31', 100, 'k2', '2026-02-01'), year], year, nine),
    true,
  );
  assert.equal(
    sameBooks([n1, y1, n2, nine, r('2024-01-01', '2024-12-31', 90, 'k2', '2026-02-01'), year], year, nine),
    false,
  );
});
test('rounded figures from proxy statements are ignored', () => {
  assert.ok(
    load('jpm-2025').facts['us-gaap'].NetIncomeLoss.units.USD.some((r) => r.form === 'DEF 14A' && r.val === 57000 * M),
  );
  const o = build('jpm-2025', 'annual');
  assert.equal(at(o, 'net', 'FY2025').v, 57048 * M);
  assert.equal(at(o, 'revenue', 'FY2025').v, 182447 * M);
  assert.ok(o.missing.includes('Operating income'));
});
test('a holding company keeps the history filed under its old number', () => {
  const full = trimFacts(load('hd-2025')),
    half = (f) => ({ ...full, facts: { NetIncomeLoss: full.facts.NetIncomeLoss.filter(f) } });
  const both = mergeFacts(
    half((r) => r.filed >= '2026-01-01'),
    half((r) => r.filed < '2026-01-01'),
  );
  assert.equal(both.facts.NetIncomeLoss.length, full.facts.NetIncomeLoss.length);
  assert.equal(buildFinancials(both, 'annual').periods.length, 2);
});
test('IFRS filers and empty responses give no periods instead of a broken table', () => {
  const t = trimFacts({ cik: 1, entityName: 'X', facts: { 'ifrs-full': { Revenue: {} } } });
  assert.equal(t.ifrs, true);
  assert.deepEqual(buildFinancials(t, 'annual').periods, []);
  assert.deepEqual(buildFinancials(trimFacts({}), 'quarterly').rows, []);
});
test('filings get plain descriptions, links and groups', () => {
  const f = trimFilings([load('aapl-submissions')]);
  assert.equal(f.types.all.items[0].filed, '2026-12-17');
  assert.equal(f.types.insider.total, 2);
  assert.equal(f.types.current.total, 2);
  const k = f.types.annual.items[0];
  assert.equal(k.what, 'Annual report');
  assert.equal(k.period, '2026-09-26');
  assert.match(k.url, /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/320193\/\d{18}\/aapl-\d+\.htm$/);
  assert.equal(describe('8-K', '2.02,9.01'), 'Current report: results');
  assert.equal(describe('10-K/A'), 'Annual report (amended)');
  assert.equal(describe('ZZ-1'), 'Other filing');
});
test('tickers map to company numbers', () => {
  assert.equal(cikFor('aapl'), 320193);
  assert.equal(cikFor('BRK-B'), 1067983);
  assert.equal(cikFor('ZZZZ'), null);
});

test('a failing or blocked SEC gives a readable error', async (t) => {
  const real = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = real;
  });
  let status = 500;
  globalThis.fetch = (u, o) =>
    new URL(u).hostname === '127.0.0.1'
      ? real(u, o)
      : Promise.resolve(Object.defineProperty(new Response('no', { status }), 'url', { value: String(u) }));
  const server = await createApp();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const get = async (p) => {
    const r = await real(`http://127.0.0.1:${server.address().port}${p}`);
    return [r.status, (await r.json()).error];
  };
  const [s1, e1] = await get('/api/fin?symbol=AAPL');
  assert.equal(s1, 502);
  assert.match(e1.message, /data\.sec\.gov answered 500/);
  status = 404;
  const [s2, e2] = await get('/api/filings?cik=999');
  assert.equal(s2, 404);
  assert.equal(e2.code, 'nofiler');
  for (const p of [
    '/api/fin?cik=12x',
    '/api/fin?symbol=AAPL&freq=x',
    '/api/filings?symbol=AAPL&type=__proto__',
    '/api/fin?symbol=%3Cb%3E',
  ])
    assert.equal((await get(p))[0], 400, p);
});
