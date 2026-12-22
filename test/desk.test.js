import test from 'node:test';
import assert from 'node:assert/strict';
import { cdf, blackScholes, impliedVol, breakEven } from '../public/js/lib/blackscholes.js';
import * as P from '../public/js/lib/portfolio.js';

const near = (a, b, tol = 1e-9, m) => assert.ok(Math.abs(a - b) <= tol, `${m ?? ''} ${a} is not within ${tol} of ${b}`);
const DAY = 864e5,
  base = { S: 100, K: 100, T: 1, r: 0.05, q: 0, v: 0.2 };

test('cumulative normal matches published values, tails included', () => {
  near(cdf(0), 0.5, 1e-15);
  near(cdf(1.96), 0.9750021048517795, 1e-14);
  near(cdf(-1), 0.15865525393145705, 1e-15);
  for (const [x, p] of [
    [-5, 2.866515718791939e-7],
    [-8, 6.220960574271785e-16],
    [-10, 7.61985302416047e-24],
  ])
    near(cdf(x) / p, 1, 1e-7, `tail ${x}`);
});
test('Black-Scholes textbook prices', () => {
  near(blackScholes({ ...base, call: true }).price, 10.4506, 5e-5);
  near(blackScholes({ ...base, call: false }).price, 5.5735, 5e-5);
  // Hull, Options, Futures and Other Derivatives: S=42 K=40 r=10% vol=20% T=0.5; and an index option with a 3% yield
  const hull = { S: 42, K: 40, T: 0.5, r: 0.1, v: 0.2 };
  near(blackScholes({ ...hull, call: true }).price, 4.76, 5e-3);
  near(blackScholes({ ...hull, call: false }).price, 0.81, 5e-3);
  near(blackScholes({ call: true, S: 930, K: 900, T: 2 / 12, r: 0.08, q: 0.03, v: 0.2 }).price, 51.83, 5e-3);
});
test('put-call parity holds with a dividend yield', () => {
  const o = { S: 95, K: 110, T: 0.7, r: 0.04, q: 0.02, v: 0.35 };
  near(
    blackScholes({ ...o, call: true }).price - blackScholes({ ...o, call: false }).price,
    95 * Math.exp(-0.014) - 110 * Math.exp(-0.028),
    1e-12,
  );
});
test('Greeks agree with finite differences', () => {
  for (const call of [true, false])
    for (const o of [
      base,
      { S: 80, K: 100, T: 0.25, r: 0.03, q: 0.02, v: 0.4 },
      { S: 130, K: 100, T: 2, r: 0.01, q: 0.05, v: 0.15 },
    ]) {
      const f = (d) => blackScholes({ ...o, call, ...d }).price,
        g = blackScholes({ ...o, call }),
        e = 1e-5,
        slope = (k, d) => (f({ [k]: o[k] + d }) - f({ [k]: o[k] - d })) / (2 * d);
      near(g.delta, slope('S', e), 1e-7, 'delta');
      near(g.gamma, (f({ S: o.S + 0.01 }) - 2 * f({}) + f({ S: o.S - 0.01 })) / 1e-4, 1e-6, 'gamma');
      near(g.theta, -slope('T', e) / 365, 1e-7, 'theta');
      near(g.vega, slope('v', e) / 100, 1e-7, 'vega');
      near(g.rho, slope('r', e) / 100, 1e-7, 'rho');
    }
});
test('expiry, zero volatility and unusable inputs', () => {
  assert.equal(blackScholes({ call: true, S: 110, K: 100, T: 0, r: 0.05, v: 0.2 }).price, 10);
  assert.equal(blackScholes({ call: false, S: 110, K: 100, T: 0, r: 0.05, v: 0.2 }).price, 0);
  near(blackScholes({ ...base, v: 0 }).price, 100 - 100 * Math.exp(-0.05), 1e-12);
  assert.equal(blackScholes({ ...base, S: 0 }), null);
  assert.equal(blackScholes({ ...base, v: NaN }), null);
  assert.equal(blackScholes({ ...base, T: -1 }), null);
  assert.equal(breakEven({ call: true, K: 100, price: 4 }), 104);
  assert.equal(breakEven({ call: false, K: 100, price: 4 }), 96);
});
test('implied volatility round trip, deep in and out of the money', () => {
  for (const call of [true, false])
    for (const K of [40, 60, 80, 100, 125, 170, 260])
      for (const T of [0.1, 1])
        for (const v of [0.15, 0.45, 1.2]) {
          const o = { call, S: 100, K, T, r: 0.05, q: 0.01 },
            { price } = blackScholes({ ...o, v }),
            s = 100 * Math.exp(-0.01 * T),
            k = K * Math.exp(-0.05 * T),
            time = price - Math.max(0, call ? s - k : k - s);
          if (time < 1e-9) continue; // nothing left in a double to solve from
          near(impliedVol({ ...o, price }).vol, v, 1e-5, `${call ? 'call' : 'put'} K=${K} T=${T} v=${v}:`);
        }
});
test('implied volatility refuses prices the model cannot reach', () => {
  const o = { call: true, S: 100, K: 60, T: 1, r: 0.05 };
  assert.equal(impliedVol({ ...o, price: 30 }).error, 'low');
  assert.equal(impliedVol({ ...o, price: 100 }).error, 'high');
  assert.equal(impliedVol({ ...o, price: NaN }).error, 'input');
  assert.equal(impliedVol({ ...o, T: 0, price: 41 }).error, 'input');
  assert.equal(impliedVol({ ...o, price: 100 - 60 * Math.exp(-0.05) }).error, 'flat');
  assert.equal(impliedVol({ ...o, K: 160, price: 0 }).error, 'flat');
});

test('currencies: codes, pence, direction of the pair', () => {
  assert.deepEqual(['gbp', 'GBp', 'gbx', ' eur ', '', 'dollars'].map(P.cleanCurrency), [
    'GBP',
    'GBp',
    'GBp',
    'EUR',
    null,
    undefined,
  ]);
  assert.deepEqual(['USD', 'EUR', 'GBp', 'JPY', 'HKD', 'ILA'].map(P.fxSymbol), [
    null,
    'EURUSD',
    'GBPUSD',
    'USDJPY',
    'HKD=',
    'ILS=',
  ]);
  const fx = new Map([
    ['GBPUSD', { last: 1.25 }],
    ['USDJPY', { last: 160 }],
    ['EURUSD', { error: 'x' }],
  ]);
  near(P.toUsd('GBp', fx), 0.0125);
  near(P.toUsd('JPY', fx), 1 / 160);
  assert.equal(P.toUsd('EUR', fx), null);
  assert.equal(P.toUsd(null, fx), null);
  assert.equal(P.quoteCurrency({ type: 'fx', feed: 'JPY=' }), 'JPY');
  assert.equal(P.quoteCurrency({ type: 'fx', feed: 'EUR=' }), 'USD');
  assert.equal(P.quoteCurrency({ type: 'fx', feed: 'EURJPY=' }), 'JPY');
  assert.equal(P.quoteCurrency({ type: 'stock', currency: 'ILS', exchange: 'Tel Aviv Stock Exchange' }), 'ILA');
});
const quotes = new Map(
  Object.entries({
    AAA: { last: 110, change: 1, currency: 'USD' },
    BBB: { last: 50, change: -2, currency: 'USD' },
    'VOD-GB': { last: 120, change: 2, currency: 'GBp' },
    'SAP-DE': { last: 200, change: null, currency: 'EUR' },
    US10Y: { last: 5, change: 0.01, unit: 'yield', type: 'bond' },
    NOPE: { error: 'No quote for this symbol' },
    EURUSD: { last: 1.1 },
    GBPUSD: { last: 1.25 },
  }),
);
test('portfolio sums with a short, pence and euros', () => {
  const { rows, totals: t } = P.valueHoldings(
    [
      { symbol: 'AAA', qty: 10, cost: 100, ccy: null },
      { symbol: 'BBB', qty: -20, cost: 60, ccy: null },
      { symbol: 'VOD-GB', qty: 1000, cost: 1, ccy: 'GBP' },
      { symbol: 'SAP-DE', qty: 5, cost: 250, ccy: null },
      { symbol: 'US10Y', qty: 1, cost: 5 },
      { symbol: 'NOPE', qty: 1, cost: 5 },
      { symbol: 'LATE', qty: 1, cost: 5 },
    ],
    quotes,
  );
  assert.deepEqual(
    rows.slice(0, 4).map((r) => Math.round(r.value)),
    [1100, -1000, 1500, 1100],
  );
  assert.deepEqual(
    rows.slice(0, 4).map((r) => r.gain && Math.round(r.gain)),
    [100, 200, 250, -275],
  ); // the short gains as the price falls
  near(rows[1].gainPct, (200 / 1200) * 100);
  near(rows[1].day, 40);
  assert.equal(rows[3].day, null);
  near(t.net, 2700);
  near(t.gross, 4700);
  near(t.long, 3700);
  near(t.short, -1000);
  near(t.gain, 275);
  near(t.gainPct, (275 / (1000 + 1200 + 1250 + 1375)) * 100);
  near(t.day, 10 + 40 + 25);
  near(
    rows.reduce((a, r) => a + Math.abs(r.weight ?? 0), 0),
    100,
  );
  near(rows[1].weight, -1000 / 47);
  assert.match(rows[4].error, /yield/);
  assert.equal(rows[5].error, 'No quote for this symbol');
  assert.ok(rows[6].pending);
  assert.equal(t.missing, 2);
  assert.equal(t.valued, 4);
});
test('zero cost and an empty portfolio do not divide by zero', () => {
  const { rows } = P.valueHoldings([{ symbol: 'AAA', qty: 1, cost: 0, ccy: null }], quotes);
  assert.equal(rows[0].gain, 110);
  assert.equal(rows[0].gainPct, null);
  const { totals } = P.valueHoldings([], quotes);
  assert.equal(totals.net, 0);
  assert.equal(totals.dayPct, null);
  assert.equal(totals.gainPct, null);
});
test('CSV: round trip, broker headings, preamble, decimal commas, bad rows', () => {
  const own = [
    { symbol: 'AAPL', qty: 10, cost: 150.5, ccy: null },
    { symbol: 'VOD-GB', qty: -3000, cost: 0.92, ccy: 'GBP' },
    { symbol: 'ISF-GB', qty: 5, cost: 900, ccy: 'GBp' },
  ];
  assert.deepEqual(P.readCsv(P.writeCsv(own)), { holdings: own, problems: [] });
  assert.deepEqual(
    P.readCsv(
      '\uFEFFPositions for account 1\r\nTicker,Name,Shares,Total,Avg cost\r\nmsft,"Microsoft, Inc.","1,200",9,"$310.25"\r\n',
    ).holdings,
    [{ symbol: 'MSFT', qty: 1200, cost: 310.25, ccy: null }],
  );
  assert.deepEqual(P.readCsv('symbol;quantity;average cost;currency\nSAP-DE;1.200;131,50;EUR\n').holdings, [
    { symbol: 'SAP-DE', qty: 1200, cost: 131.5, ccy: 'EUR' },
  ]);
  const bad = P.readCsv('AAPL,5,100\nMSFT,,100\n,,\nX Y,1,1\nTSLA,1,2,EURO\nIBM,1,-4');
  assert.equal(bad.holdings.length, 1);
  assert.deepEqual(
    bad.problems.map((p) => p.slice(0, 7)),
    ['Line 2:', 'Line 4:', 'Line 5:', 'Line 6:'],
  );
  assert.equal(P.readCsv('').problems.length, 1);
  assert.match(P.readCsv('symbol,quantity\nA,1').problems[0], /average cost/);
  assert.equal(P.readNumber('(1,234.5)'), -1234.5);
  assert.equal(P.readNumber('1,23'), null);
  assert.equal(P.readNumber('abc'), null);
  assert.equal(P.readNumber('\u22125'), -5);
});

test('value at risk on a small known series', () => {
  const r = [
    0.01, -0.02, 0.03, -0.05, 0.0, 0.02, -0.01, 0.015, -0.03, 0.005, 0.01, -0.04, 0.02, 0.01, -0.015, 0.025, 0.0,
    -0.005, 0.03, 0.01, -0.025,
  ];
  near(P.valueAtRisk(r, 0.95), 0.04, 1e-12); // 21 results: the 5% point is exactly the second worst
  near(P.valueAtRisk(r, 0.9), 0.03, 1e-12);
  assert.equal(P.valueAtRisk([0.01, 0.02]), 0);
  assert.equal(P.valueAtRisk([]), null);
});
test('statistics on hand-worked series', () => {
  near(P.stdev([2, 4, 4, 4, 5, 5, 7, 9]), Math.sqrt(32 / 7));
  near(P.beta([0.02, -0.04, 0.06], [0.01, -0.02, 0.03]), 2);
  near(P.correlation([1, 2, 3, 4], [2, 4, 6, 8]), 1);
  near(P.correlation([1, 2, 3], [3, 2, 1]), -1);
  near(P.correlation([1, 2, 3, 4, 5], [2, 1, 4, 3, 5]), 0.8);
  assert.equal(P.correlation([1, 1, 1], [1, 2, 3]), null);
  assert.equal(P.correlation([1, 2], [1, 2]), null);
  const d = P.drawdown([100, 120, 90, 110, 130, 117]);
  near(d.depth, -0.25);
  assert.deepEqual([d.from, d.to], [1, 2]);
  const roll = P.rolling([1, 2, 3, 2], [1, 2, 3, 4], 3);
  assert.deepEqual(roll.slice(0, 2), [null, null]);
  near(roll[2], 1);
  near(roll[3], 0);
  near(P.quantile([1, 2, 3, 4], 0.5), 2.5);
  const r = (n) => Array.from({ length: n }, (_, i) => (i % 2 ? 0.01 : -0.01));
  near(P.annualVol(r(250), 252) / P.stdev(r(250)), Math.sqrt(252));
  near(P.annualVol(r(364), 365) / P.stdev(r(364)), Math.sqrt(365)); // crypto trades every day
});
test('series: finished days only, shared dates, exchange rate carried forward', () => {
  const now = 10 * DAY + 5;
  assert.deepEqual(
    P.closes(
      [
        { t: 8 * DAY, c: 1 },
        { t: 9 * DAY, c: 2 },
        { t: 10 * DAY, c: 3 },
      ],
      now,
    ),
    [
      [8 * DAY, 1],
      [9 * DAY, 2],
    ],
  );
  assert.deepEqual(
    P.align([
      [
        [1, 10],
        [2, 20],
        [3, 30],
      ],
      [
        [2, 5],
        [3, 6],
        [4, 7],
      ],
    ]),
    {
      dates: [2, 3],
      values: [
        [20, 30],
        [5, 6],
      ],
    },
  );
  assert.deepEqual(
    P.closesInUsd(
      [
        [1, 100],
        [2, 100],
        [4, 100],
      ],
      'GBp',
      [
        [2, 1.2],
        [3, 1.3],
      ],
    ),
    [
      [2, 1.2],
      [4, 1.3],
    ],
  );
});
test('risk report: a short offsets a long, short histories are left out', () => {
  const n = 220,
    wave = (k) => Array.from({ length: n }, (_, i) => [i * DAY, 100 * (1 + 0.02 * Math.sin(i * k))]),
    a = wave(1),
    bench = wave(1);
  const flat = P.riskReport(
    [
      { symbol: 'A', value: 500, series: a },
      { symbol: 'B', value: -500, series: a },
    ],
    bench,
  );
  near(flat.vol, 0);
  near(flat.beta, 0);
  near(flat.line.at(-1), 100, 1e-9);
  const long = P.riskReport(
    [
      { symbol: 'A', value: 500, series: a },
      { symbol: 'NEW', value: 500, series: a.slice(-40) },
      { symbol: 'GONE', value: 1, series: null, why: 'no history' },
    ],
    bench,
  );
  near(long.beta, 1);
  near(long.line[1] - 100, (a[1][1] / a[0][1]) * 100 - 100);
  assert.deepEqual(
    long.leftOut.map((x) => x.symbol),
    ['NEW', 'GONE'],
  );
  assert.match(long.leftOut[0].why, /only 40/);
  near(long.varUsd, long.varPct * 500);
  assert.equal(P.riskReport([], bench).n, 0);
  assert.equal(P.riskReport([{ symbol: 'A', value: 500, series: a }], null).beta, null);
});

const run = (rule, ...qs) => {
  const fires = [];
  for (const q of qs) {
    const c = P.checkRule(rule, typeof q === 'number' ? { last: q } : q, 1);
    if (c) rule = { ...rule, ...c };
    if (c?.fired) fires.push(c.fired.price);
  }
  return { rule, fires };
};
test('an alert fires once per crossing and waits to be re-armed', () => {
  const up = { kind: 'above', level: 100, side: null, fired: null };
  let x = run(up, 98, 99, 100, 101, 99, 102);
  assert.deepEqual(x.fires, [100]);
  const again = P.rearm(x.rule);
  assert.equal(again.last.price, 100);
  assert.deepEqual(run(again, 102, 102, 103).fires, []);
  assert.deepEqual(run(again, 102, 99, 104).fires, [104]); // past the level already: it must come back first
  assert.deepEqual(run(up, 105, 106).fires, []);
  assert.deepEqual(run({ ...up, kind: 'below' }, 105, 99).fires, [99]);
});
test('stale, failed and repeated closing quotes never fire', () => {
  const r = { kind: 'above', level: 100, side: 'out', fired: null };
  assert.deepEqual(run(r, { last: 120, stale: true }, { error: 'x' }, { last: null }, undefined).fires, []);
  const close = { last: 120, asOf: '2026-12-21' },
    x = run(r, close, close, close);
  assert.deepEqual(x.fires, [120]);
  assert.deepEqual(run(P.rearm(x.rule), close, close).fires, []);
});
test('daily move alerts work both ways and ignore quotes without a percent', () => {
  const r = { kind: 'move', level: 3, side: null, fired: null };
  assert.deepEqual(run(r, { last: 10, changePct: 1 }, { last: 9, changePct: -3.2 }).fires, [9]);
  assert.deepEqual(run(r, { last: 5, changePct: null }).rule, r);
});
test('a price source that does not answer is not a holding without a price', () => {
  const q = new Map([
    ['AAA', { error: 'quote.cnbc.com did not answer within 12s', retry: true }],
    ['BBB', { error: 'No quote for this symbol' }],
    ['SAP-DE', { last: 200, change: 1, currency: 'EUR' }],
    ['EURUSD', { error: 'Could not reach quote.cnbc.com', retry: true }],
  ]);
  const { rows, totals } = P.valueHoldings(
    ['AAA', 'BBB', 'SAP-DE'].map((symbol) => ({ symbol, qty: 1, cost: 1, ccy: null })),
    q,
  );
  assert.deepEqual(
    rows.map((r) => !!r.waiting),
    [true, false, true],
  );
  assert.equal(totals.waiting, 2);
  assert.equal(totals.missing, 1);
});
