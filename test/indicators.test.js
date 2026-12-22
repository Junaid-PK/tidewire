import test from 'node:test';
import assert from 'node:assert/strict';
import * as I from '../public/js/lib/indicators.js';
const close = (a, b, msg, eps = 1e-9) =>
  assert.ok(a === b || Math.abs(a - b) < eps, `${msg ?? ''} expected ${b}, got ${a}`);
const all = (a, b, eps) => {
  assert.equal(a.length, b.length);
  a.forEach((x, i) => (b[i] == null ? assert.equal(x, null, `index ${i}`) : close(x, b[i], `index ${i}`, eps)));
};
const bar = (t, c, more) => ({ t, o: c, h: c, l: c, c, v: 1, ...more });
const MIN = 60e3,
  HOUR = 60 * MIN,
  DAY = 24 * HOUR;

test('SMA', () => {
  all(I.sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  all(I.sma([1, 2], 3), [null, null]);
});
test('EMA is seeded with the SMA', () => {
  all(I.ema([2, 4, 6, 8, 12], 3), [null, null, 4, 6, 9]); // k = 1/2: seed 4, then 8/2 + 4/2 = 6, 12/2 + 6/2 = 9
  all(I.ema([null, 2, 4, 6, 8], 3), [null, null, null, 4, 6]); // leading gaps shift the seed
  all(I.ema([1, 2], 3), [null, null]);
});
test('RSI uses Wilder smoothing', () => {
  // n = 2. Changes +1 -1 +2 +1. Seed: up .5, down .5 -> 50. Then up 1.25, down .25 -> 100 - 100/6. Then up 1.125, down .125 -> 90.
  all(I.rsi([10, 11, 10, 12, 13], 2), [null, null, 50, 100 - 100 / 6, 90]);
  assert.equal(I.rsi([1, 2, 3, 4], 2).at(-1), 100);
  assert.equal(I.rsi([4, 3, 2, 1], 2).at(-1), 0);
  assert.equal(I.rsi([5, 5, 5, 5], 2).at(-1), 50);
});
test('MACD: fast EMA minus slow EMA, with an EMA of that as signal', () => {
  // EMA2 (k 2/3), EMA3 (k 1/2) of 1 2 3 5 8: EMA2 = 1.5 2.5 25/6 121/18; EMA3 = 2 3.5 5.75
  const m = I.macd([1, 2, 3, 5, 8], 2, 3, 2),
    line = [2.5 - 2, 25 / 6 - 3.5, 121 / 18 - 5.75],
    s0 = (line[0] + line[1]) / 2,
    s1 = (line[2] * 2) / 3 + s0 / 3;
  all(m.line, [null, null, ...line]);
  all(m.signal, [null, null, null, s0, s1]);
  all(m.hist, [null, null, null, line[1] - s0, line[2] - s1]);
});
test('Bollinger bands use the population standard deviation', () => {
  const b = I.bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2); // the textbook set: mean 5, deviation exactly 2
  close(b.mid[7], 5);
  close(b.upper[7], 9);
  close(b.lower[7], 1);
  assert.equal(b.upper[6], null);
});
test('VWAP weights the typical price, restarts each session and leaves out extended hours', () => {
  const b = [
    bar(0, 10, { v: 100 }),
    { t: 1, h: 13, l: 10, c: 13, v: 300 },
    bar(2, 50, { v: 900, x: 1 }),
    bar(3, 20, { v: 5 }),
    bar(4, 30, { v: 0 }),
  ];
  all(I.vwap(b, [0, 3]), [10, (1000 + 12 * 300) / 400, null, 20, 20]);
  assert.equal(I.vwap([bar(0, 5, { v: 0 })])[0], null);
  const s = [...Array.from({ length: 20 }, (_, i) => bar(i, 10)), bar(20, 99, { v: 500 })];
  close(I.vwap(s, [0], { skipAuction: true }).at(-1), 10);
  close(I.vwap(s).at(-1), (200 + 99 * 500) / 520);
});
test('returns, volatility, drawdown, correlation', () => {
  all(I.returns([100, 110, 99]), [0.1, -0.1]);
  close(I.volatility([0.1, -0.1], 252), Math.sqrt(0.02 * 252) * 100);
  assert.equal(I.volatility([0.1]), null);
  assert.deepEqual({ ...I.drawdown([100, 120, 90, 130, 117]) }, { worst: (90 / 120 - 1) * 100, from: 1, to: 2 });
  assert.equal(I.drawdown([1, 2, 3]).worst, 0);
  close(I.correlation([1, 2, 3], [2, 4, 6]), 1);
  close(I.correlation([1, 2, 3], [3, 2, 1]), -1);
  close(I.correlation([1, 2, 3, 4], [1, 3, 2, 4]), 0.8);
  assert.equal(I.correlation([1, 2, 3], [5, 5, 5]), null);
  assert.equal(I.correlation([1, 2], [1, 2]), null);
});
test('align keeps only the dates every series has', () => {
  const a = I.align([
    [bar(1, 10), bar(2, 11), bar(4, 12)],
    [bar(4, 5), bar(1, 7), bar(3, 6)],
  ]);
  assert.deepEqual(a, {
    t: [1, 4],
    c: [
      [10, 12],
      [7, 5],
    ],
  });
  assert.deepEqual(I.align([]), { t: [], c: [] });
});

test('mend marks the placeholders the feed uses for missing prices', () => {
  const [a, b, c] = I.mend([bar(1, 8, { o: -9999401, h: 9, l: 0 }), bar(2, 5), bar(3, 7, { o: 0, h: 0, l: 0 })]);
  assert.deepEqual([a.o, a.h, a.l, a.no], [8, 9, 8, 'ol']);
  assert.equal(b.no, undefined);
  assert.deepEqual([c.o, c.h, c.l, c.no], [7, 7, 7, 'ohl']);
  assert.equal(I.mend([bar(1, 0.01, { o: 0, l: -0.02 })], true)[0].o, 0);
  assert.equal(I.mend([bar(1, -9999401)]).length, 0);
  assert.equal(I.group([bar(0, 5), bar(1, 6, { no: 'ol' })], MIN)[0].no, 'l'); // the first bar has the open; the low is unknown
});
test('clean drops heartbeats and gives the straddling bar back to regular hours', () => {
  const t0 = Date.parse('2026-12-21T14:22Z'),
    S = 5 * MIN,
    raw = [
      bar(t0, 9, { v: 50, x: 1 }),
      bar(t0 + S, 10, { h: 11, v: 900, x: 1 }),
      bar(t0 + 2 * S, 12, { v: 80 }),
      bar(t0 + 9 * HOUR, 12, { v: 0, x: 1 }),
      bar(t0 + 12 * HOUR, 12, { v: 2 }),
    ];
  const out = I.clean(raw, S);
  assert.equal(out.length, 3);
  assert.deepEqual(
    out.map((b) => b.x),
    [1, undefined, undefined],
  );
  const on = Date.parse('2026-12-21T14:30Z');
  assert.equal(I.clean([bar(on - S, 9, { x: 1 }), bar(on, 10)], S)[0].x, 1); // lined up with the open: stays extended
});
test('sessions: by regular hours, by overnight gap, by daily break, by UTC day', () => {
  const run = (from, n, step, more) => Array.from({ length: n }, (_, i) => bar(from + i * step, 1, more)),
    T = Date.UTC(2026, 11, 14);
  const flagged = [
    ...run(T, 2, HOUR, { x: 1 }),
    ...run(T + 2 * HOUR, 3, HOUR),
    ...run(T + 5 * HOUR, 2, HOUR, { x: 1 }),
    ...run(T + DAY, 2, HOUR),
  ];
  assert.deepEqual(I.sessions(flagged, HOUR), { starts: [2, 7], clock: false });
  assert.deepEqual(I.sessions([...run(T, 6, HOUR), ...run(T + DAY, 6, HOUR)], HOUR), { starts: [0, 6], clock: false });
  const futures = [0, 1, 2].flatMap((d) => run(T + d * DAY, 22 * 12, 5 * MIN)),
    f = I.sessions(futures, 5 * MIN);
  assert.deepEqual(f, { starts: [0, 264, 528], clock: true });
  const coin = run(T + 6 * HOUR, 48, HOUR),
    c = I.sessions(coin, HOUR);
  assert.deepEqual(c, { starts: [0, 18, 42], clock: true });
  assert.equal(I.lastDays(flagged, 1, I.sessions(flagged, HOUR), HOUR), 7);
  assert.equal(I.lastDays(flagged, 2, I.sessions(flagged, HOUR), HOUR), 0);
  assert.equal(I.lastDays(coin, 1, c, HOUR), 23);
});
test('group merges on the clock without mixing hours', () => {
  const T = Date.UTC(2026, 11, 21, 14, 30),
    g = I.group(
      [bar(T - MIN, 1, { x: 1 }), bar(T, 5, { w: 5 }), bar(T + MIN, 7, { l: 4, w: 6 }), bar(T + 2 * MIN, 6)],
      2 * MIN,
    );
  assert.deepEqual(
    g.map((b) => [b.t - T, b.o, b.h, b.l, b.c, b.v]),
    [
      [-MIN, 1, 1, 1, 1, 1],
      [0, 5, 7, 4, 7, 2],
      [2 * MIN, 6, 6, 6, 6, 1],
    ],
  );
  assert.equal(g[1].w, 6);
});
test('a newer trade moves the last bar or opens the next; an older one is ignored', () => {
  const b = [bar(0, 10), bar(MIN, 11)];
  assert.deepEqual(I.withTrade(b, { price: 12, t: MIN + 5e3 }, MIN).at(-1), {
    t: MIN,
    o: 11,
    h: 12,
    l: 11,
    c: 12,
    v: 1,
  });
  assert.deepEqual(I.withTrade(b, { price: 9, t: 3 * MIN + 5e3, x: true }, MIN).at(-1), {
    t: 3 * MIN,
    o: 9,
    h: 9,
    l: 9,
    c: 9,
    v: 0,
    no: 'v',
    x: 1,
  });
  assert.equal(I.withTrade(b, { price: 9, t: 0 }, MIN), b);
  assert.equal(I.withTrade(b, { price: 9, t: DAY }, MIN), b);
  assert.equal(I.withTrade(b, null, MIN), b);
});
test('the live quote lands on the right day', () => {
  const D = (s) => Date.parse(s),
    b = [bar(D('2026-12-17'), 98), bar(D('2026-12-18'), 100)],
    q = { type: 'stock', last: 103, open: 101, high: 104, low: 99, volume: 7, prevClose: 100 };
  assert.deepEqual(I.withQuote(b, { ...q, asOf: '2026-12-21T11:00:00.000-0500' }).at(-1), {
    t: D('2026-12-21'),
    o: 101,
    h: 104,
    l: 99,
    c: 103,
    v: 7,
  });
  assert.deepEqual(I.withQuote(b, { ...q, prevClose: 98, asOf: '2026-12-18' }).at(-1), {
    t: D('2026-12-18'),
    o: 100,
    h: 103,
    l: 100,
    c: 103,
    v: 1,
  });
  assert.equal(
    I.withQuote(b, { ...q, type: 'future', asOf: '2026-12-18T19:00:00.000-0500' }).at(-1).t,
    D('2026-12-21'),
  ); // Friday evening belongs to Monday
  assert.equal(I.withQuote(b, { ...q, open: null, asOf: '2026-12-21' }), b);
  assert.equal(I.withQuote(b, { error: 'x' }), b);
  assert.equal(I.withQuote(b, { ...q, type: 'crypto', asOf: '2026-12-19T00:01:00Z' }), b);
});
test('the current week and quarter are rebuilt from daily bars', () => {
  const D = (s) => Date.parse(s),
    daily = [
      ['2026-12-11', 1],
      ['2026-12-14', 5],
      ['2026-12-18', 9],
      ['2026-12-21', 7],
      ['2026-12-22', 8],
    ].map(([d, c]) => bar(D(d), c));
  const w = I.rebuild([bar(D('2026-12-06'), 1), bar(D('2026-12-13'), 4)], daily, '1w');
  assert.deepEqual(w.slice(1), [
    { t: D('2026-12-13'), o: 5, h: 9, l: 5, c: 9, v: 2 },
    { t: D('2026-12-20'), o: 7, h: 8, l: 7, c: 8, v: 2 },
  ]);
  assert.deepEqual(I.rebuild([bar(D('2026-07-01'), 1), bar(D('2026-10-01'), 4)], daily, '1q').at(-1), {
    t: D('2026-10-01'),
    o: 1,
    h: 9,
    l: 1,
    c: 8,
    v: 5,
  });
  assert.equal(I.rebuild([bar(0, 1)], [], '1w').length, 1);
});

test('results in a year follow the calendar the closes come from', () => {
  const D = 864e5,
    days = (n, keep) =>
      Array.from({ length: n }, (_, k) => Date.UTC(2026, 0, 1) + k * D).filter((t) => keep(new Date(t).getUTCDay(), t));
  assert.equal(I.perYear(days(365, (w) => w > 0 && w < 6)), 252);
  assert.equal(I.perYear(days(365, () => true)), 365);
  const some = I.perYear(days(365, (w, t) => (w > 0 && w < 6) || (w === 0 && new Date(t).getUTCDate() <= 7)));
  assert.ok(some > 268 && some < 278, String(some)); // a few Sunday bars must not mean 365
});
test('mend widens a high or low that misses the close', () => {
  const [b] = I.mend([bar(1, 12, { o: 10, h: 11, l: 10.5 })]);
  assert.deepEqual([b.h, b.l, b.no], [12, 10, undefined]);
});
test('a bar opened by a quote has no volume yet, until it joins one that does', () => {
  const live = I.withTrade([bar(0, 10)], { price: 11, t: MIN }, MIN);
  assert.equal(live.at(-1).no, 'v');
  assert.equal(I.group([live[1], bar(2 * MIN, 12)], 5 * MIN)[0].no, '');
  assert.equal(I.group(live, 5 * MIN)[0].no, undefined);
});
