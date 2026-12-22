import test from 'node:test';
import assert from 'node:assert/strict';
import { num, numNZ, csv } from '../server/lib/parse.js';
import { resolve } from '../server/lib/symbols.js';
import {
  normalizeQuote,
  normalizeBars,
  rangeStart,
  bucket,
  settle,
  feedTime,
  barsAsOf,
  firstBars,
  addDays,
  catchUp,
  getQuotes,
} from '../server/routes/market.js';
import * as fmt from '../public/js/core/fmt.js';
import { indexCommands, parse } from '../public/js/core/commands.js';
import * as L from '../public/js/core/layout.js';
import { createApp } from '../server/index.js';

test('num reads feed formats', () => {
  for (const [i, o] of [
    ['4.97T', 4.97e12],
    ['+1.26%', 1.26],
    ['1,234.5', 1234.5],
    ['-0.08', -0.08],
    ['UNCH', 0],
    ['', null],
    ['N/A', null],
    [null, null],
    ['.5', 0.5],
  ])
    assert.equal(num(i), o, String(i));
  assert.equal(numNZ('0.00'), null);
});
test('csv handles quotes and CRLF', () =>
  assert.deepEqual(csv('a,"b c"\r\n1,"x, ""y"""\r\n'), [{ a: '1', 'b c': 'x, "y"' }]));
test('symbols resolve to feeds and round-trip', () => {
  assert.equal(resolve('btc').symbol, 'BTC-USD');
  assert.equal(resolve('spx').feed, '.SPX');
  assert.equal(resolve('.SPX').symbol, 'SPX');
  assert.equal(resolve('eur/usd').feed, 'EUR=');
  assert.equal(resolve('aapl').source, 'cnbc');
  assert.equal(resolve('<script>'), null);
  assert.equal(resolve(''), null);
});
test('previous close is derived, because the feed repeats the last close before the open', () => {
  const q = normalizeQuote(
    {
      code: 0,
      symbol: 'AAPL',
      type: 'STOCK',
      last: '342.01',
      change: '+4.25',
      change_pct: '+1.26%',
      previous_day_closing: '342.01',
      open: '0.00',
    },
    resolve('AAPL'),
  );
  assert.equal(q.prevClose, 337.76);
  assert.equal(q.open, null);
  assert.equal(q.changePct, 1.26);
});
test('bond quotes are yields and carry no percent change', () => {
  const q = normalizeQuote(
    { code: 0, symbol: 'US10Y', type: 'BOND', last: '5.011%', change: '+0.002', change_pct: '+0.0399%' },
    resolve('US10Y'),
  );
  assert.equal(q.unit, 'yield');
  assert.equal(q.last, 5.011);
  assert.equal(q.changePct, null);
});
test('unknown symbol becomes an error quote', () =>
  assert.ok(normalizeQuote({ code: 1, symbol: 'ZZZZ' }, resolve('ZZZZ')).error));
const bar = (iso) => ({
  tradeTime: '20261221000000',
  tradeTimeinMills: Date.parse(iso),
  open: '1',
  high: '1',
  low: '1',
  close: '1',
  volume: 1,
});
test('1D bars start at the latest day with regular trading and mark extended hours', () => {
  const ex = { timeZone: 'EST', offset: -5, exchangeOpenTime: '09:30:00', exchangeCloseTime: '16:00:00' };
  const out = normalizeBars(
    {
      exchange: ex,
      priceBars: [
        '2026-12-18T15:00Z',
        '2026-12-21T10:00Z',
        '2026-12-21T15:00Z',
        '2026-12-21T22:00Z',
        '2026-12-22T10:00Z',
      ].map(bar),
    },
    '1D',
  );
  assert.deepEqual(
    out.map((x) => x.x ?? 0),
    [1, 0, 1, 1],
  );
});
test('sessions use the exchange clock, not New York time', () => {
  const ex = { timeZone: 'AET', offset: 10, exchangeOpenTime: '10:00:00', exchangeCloseTime: '16:00:00' }; // Sydney is UTC+11 in December
  assert.deepEqual(
    normalizeBars(
      {
        exchange: ex,
        priceBars: ['2026-12-21T22:30Z', '2026-12-21T23:30Z', '2026-12-22T04:30Z', '2026-12-22T05:30Z'].map(bar),
      },
      '1D',
    ).map((x) => x.x ?? 0),
    [1, 0, 0, 1],
  );
});
test('round-the-clock markets show the last 24 hours', () =>
  assert.equal(
    normalizeBars(
      { exchange: null, priceBars: ['2026-12-20T10:00Z', '2026-12-21T12:00Z', '2026-12-22T10:00Z'].map(bar) },
      '1D',
    ).length,
    2,
  ));
test('month arithmetic clamps to the end of the month', () =>
  assert.equal(new Date(rangeStart('1M', Date.UTC(2026, 2, 31))).toISOString().slice(0, 10), '2026-02-28'));
test('weekly buckets keep open, extremes, close and volume', () => {
  const D = 864e5,
    w = bucket(
      [
        { t: 4 * D, o: 1, h: 3, l: 1, c: 2, v: 1 },
        { t: 5 * D, o: 2, h: 5, l: 0, c: 4, v: 2 },
      ],
      7 * D,
      4 * D,
    );
  assert.deepEqual(w, [{ t: 4 * D, o: 1, h: 5, l: 0, c: 4, v: 3 }]);
});
const defs = [
    { id: 'chart', usesSymbol: true, commands: [{ name: 'CHART' }] },
    { id: 'news', commands: [{ name: 'NEWS' }] },
  ],
  ix = indexCommands(defs);
test('commands parse in either order', () => {
  assert.deepEqual(parse('chart aapl 1y', ix).args, ['aapl', '1y']);
  assert.deepEqual(parse('aapl chart 1y', ix).args, ['aapl', '1y']);
  assert.deepEqual(parse('nvda', ix), { kind: 'symbol', symbol: 'NVDA' });
  assert.equal(parse('fed news', ix).kind, 'unknown');
  assert.equal(parse('  ', ix), null);
  assert.equal(parse('close', ix, new Set(['CLOSE'])).kind, 'shell');
});
test('layout split, remove, swap and neighbour', () => {
  const a = L.leaf('A'),
    b = L.leaf('B'),
    c = L.leaf('C');
  let t = L.splitAt(a, a.id, 'row', b);
  t = L.splitAt(t, b.id, 'col', c);
  assert.deepEqual(
    L.leaves(t).map((x) => x.cmd),
    ['A', 'B', 'C'],
  );
  assert.equal(L.neighbor(t, a.id, 'right') !== null, true);
  assert.equal(L.neighbor(t, c.id, 'up'), b.id);
  assert.equal(L.neighbor(t, a.id, 'left'), null);
  assert.deepEqual(
    L.leaves(L.swap(t, a.id, c.id)).map((x) => x.cmd),
    ['C', 'B', 'A'],
  );
  assert.equal(L.leaves(L.remove(t, b.id)).length, 2);
  assert.equal(L.remove(a, a.id), null);
  const { panels } = L.rects(t);
  assert.ok(Math.abs([...panels.values()].reduce((n, p) => n + p.w * p.h, 0) - 1) < 1e-9);
});
test('server refuses other hosts, cross-site reads, writes and path escapes', async (t) => {
  const app = await createApp();
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  t.after(() => app.close());
  const port = app.address().port;
  const { request } = await import('node:http');
  const go = (path, headers = {}, method = 'GET') =>
    new Promise((ok) => {
      const q = request({ port, path, method, headers, host: '127.0.0.1' }, (r) => {
        r.resume();
        ok(r.statusCode);
      });
      q.end();
    });
  assert.equal(await go('/', { host: 'evil.example' }), 403);
  assert.equal(await go('/api/search?q=', { host: 'localhost', 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await go('/', { host: 'localhost' }, 'POST'), 405);
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/%2e%2e%2f%2e%2e%2fetc/passwd'])
    assert.notEqual(await go(p, { host: 'localhost' }), 200, p);
  assert.equal(await go('/api/nope', { host: 'localhost' }), 404);
  assert.equal(await go('/%E0%A4%A', { host: 'localhost' }), 400);
});

const raw = (o) => ({
  code: 0,
  symbol: 'X',
  type: 'STOCK',
  last: '100',
  change: '+1',
  change_pct: '+1%',
  last_time: '2026-12-21',
  ...o,
});
test('a leftover after-hours quote is never shown as pre-market', () => {
  const ext = (e) =>
    normalizeQuote(raw({ ExtendedMktQuote: { last: '101', change: '+1', change_pct: '+1%', ...e } }), resolve('X')).ext;
  assert.equal(ext({ type: 'POST_MKT_PREV', last_time: '2026-12-21' }), null);
  assert.equal(ext({ type: 'POST_MKT_PREV', last_time: '2026-12-21T19:21:00.000-0500' }).session, 'post');
  assert.equal(ext({ type: 'PRE_MKT', last_time: '2026-12-22T05:02:12.707-0500' }).session, 'pre');
});
test('Tel Aviv prices are agorot and the market value is corrected', () => {
  const q = normalizeQuote(
    raw({
      currencyCode: 'ILS',
      exchange: 'Tel Aviv Stock Exchange',
      last: '13,200.00',
      mktcapView: '15.40T',
      psales: '269.38',
    }),
    resolve('TEVA-IL'),
  );
  assert.equal(q.currency, 'ILA');
  assert.equal(q.marketCap, 15.4e10);
  assert.ok(Math.abs(q.ps - 2.6938) < 1e-9);
  assert.equal(
    normalizeQuote(raw({ currencyCode: 'GBp', mktcapView: '29.51B' }), resolve('VOD-GB')).marketCap,
    29.51e9,
  );
});
test('unchanged before the open becomes the last session change, or unknown', () => {
  const q = { type: 'index', last: 34956.56, change: 0, changePct: 0, prevClose: 34956.56, asOf: '2026-12-21' },
    s = settle(q, [34779.31, 34956.56]);
  const b = settle(q, [34530.09, 34779.31], '2026-12-18');
  assert.equal(b.change, 177.25, 'series one session behind');
  assert.equal(b.prevClose, 34779.31);
  assert.equal(settle(q, [34530.09, 34779.31], '2026-12-17').change, null, 'a session is missing');
  assert.equal(s.change, 177.25);
  assert.equal(s.prevClose, 34779.31);
  assert.equal(settle(q, null).change, null);
  assert.equal(settle({ ...q, asOf: '2026-12-22T10:00:00.000-05:00' }, null).change, 0);
});
test('feed times are ISO, and the Sydney index is read on the Sydney clock', () => {
  assert.equal(feedTime('2026-12-22T05:09:30.000-0500'), '2026-12-22T05:09:30.000-05:00');
  assert.equal(feedTime('2026-12-21'), '2026-12-21');
  assert.equal(feedTime('', 'X'), null);
  assert.equal(new Date(feedTime('2026-12-22T16:26:44.000+1000', '.AXJO')).toISOString(), '2026-12-22T05:26:44.000Z');
  assert.equal(new Date(feedTime('2026-07-22T16:26:44.000+1000', '.AXJO')).toISOString(), '2026-07-22T06:26:44.000Z');
});
test('history says when its newest price is from', () => {
  const at = Date.UTC(2026, 11, 22, 11);
  assert.equal(barsAsOf([{ t: Date.UTC(2026, 11, 21) }], '1d', at), '2026-12-21');
  assert.equal(barsAsOf([{ t: Date.UTC(2026, 11, 22) }], '1d', at), new Date(at).toISOString());
});
test('placeholders for missing highs and lows never leave the server', () => {
  const [b] = normalizeBars(
    { priceBars: [{ tradeTime: '20261221000000', open: '-9999401', high: '-999301', low: '0', close: '275.95' }] },
    'daily',
    'PKR=',
  );
  assert.deepEqual([b.o, b.h, b.l, b.no], [275.95, 275.95, 275.95, 'ohl']);
});
test('two symbols in one word are refused, and common words find their panel', () => {
  assert.equal(parse('chart jpm,ko', ix).kind, 'unknown');
  assert.equal(parse('chart jpm,ko', ix).symbol, 'jpm,ko');
  assert.equal(parse('charts aapl', ix).name, 'CHART');
  assert.equal(parse('news rates, jobs', ix).kind, 'panel');
});
test('damaged layouts are recognised', () => {
  const a = L.leaf('A'),
    b = L.leaf('B');
  assert.ok(L.valid(L.splitAt(a, a.id, 'row', b)));
  for (const t of [
    null,
    {},
    'x',
    [],
    { dir: 'row', ratio: 0.5, a },
    { dir: 'row', ratio: 9, a, b },
    { dir: 'row', ratio: 0.5, a, b: a },
  ])
    assert.equal(L.valid(t), false);
});
test('a change that rounds to zero carries no sign', () => {
  assert.equal(fmt.signed(0.001), '0.00');
  assert.equal(fmt.signed(-0.001), '0.00');
  assert.equal(fmt.signed(1), '+1.00');
});

test('an intraday series is dated by its last real print, not by repeated closing prices', () => {
  const at = Date.parse('2026-12-22T06:00:00Z'),
    k = (iso, c, v = 0) => ({ t: Date.parse(iso), o: c, h: c, l: c, c, v });
  const bars = [
    k('2026-12-21T20:59:00Z', 7349.1),
    k('2026-12-21T21:00:00Z', 7349.16),
    k('2026-12-22T04:20:00Z', 7349.16),
    k('2026-12-22T05:05:00Z', 7349.16),
  ];
  assert.equal(barsAsOf(bars, '1m', at), '2026-12-21T21:00:00.000Z');
  assert.equal(
    barsAsOf([k('2026-12-22T05:58:00Z', 1.1), k('2026-12-22T05:59:00Z', 1.1)], '1m', at),
    '2026-12-22T05:59:00.000Z',
    'a quiet minute is still current',
  );
});

test('a failing chart service is not read as a symbol without prices', async () => {
  const bar = (h, c) => ({ tradeTime: '20261221', tradeTimeinMills: Date.UTC(2026, 11, 21, h), close: String(c) });
  const down = { status: 'ERROR', statusMessage: '503 Backend fetch failed' },
    none = { barData: { priceBars: [] } },
    good = { barData: { priceBars: [bar(15, 1), bar(16, 2)] } };
  const ask = (map) => firstBars(['1D', '5D'], '1D', 'X', async (f) => map[f]);
  const five = await ask({ '1D': down, '5D': good });
  assert.equal(five.file, '5D', 'the five-day file stands in');
  assert.equal(five.bars.length, 2);
  assert.equal((await ask({ '1D': good, '5D': down })).file, '1D');
  assert.equal(await ask({ '1D': none, '5D': none }), null, 'really no prices');
  const unknown = { status: 'ERROR', statusMessage: 'Security Master not found' };
  assert.equal(await ask({ '1D': unknown, '5D': unknown }), null, 'no such symbol');
  await assert.rejects(ask({ '1D': down, '5D': down }), { status: 502, code: 'upstream' });
  await assert.rejects(ask({ '1D': down, '5D': none }), { code: 'upstream' }, 'one failure is enough to be unsure');
});

test('bars that carry their arrival time are moved back to when they traded', () => {
  const first = (display, zone, iso, feed = 'X') =>
    new Date(
      normalizeBars(
        {
          exchange: { display, timeZone: zone, offset: 0 },
          priceBars: [{ close: '1', tradeTime: '20261222000000', tradeTimeinMills: Date.parse(iso) }],
        },
        '1D',
        feed,
      )[0].t,
    )
      .toISOString()
      .slice(11, 16);
  assert.equal(first('TOR', 'EST', '2026-12-22T14:45:00Z'), '14:30', 'Toronto opens at 09:30');
  assert.equal(first('TYO', 'JST', '2026-12-22T06:45:00Z'), '06:30', 'Tokyo closes at 15:30');
  assert.equal(first('KSC', 'JST', '2026-12-22T00:20:00Z'), '00:00', 'Seoul is 20 minutes late');
  assert.equal(first('NSI', 'IST', '2026-12-22T04:00:00Z', 'TCS-IN'), '03:45');
  assert.equal(first('NSI', 'IST', '2026-12-22T03:45:00Z', '.NSEI'), '03:45', 'the Nifty index is on time');
  assert.equal(first('NYQ', 'EST', '2026-12-22T14:30:00Z'), '14:30');
  const daily = { exchange: { display: 'TOR' }, priceBars: [{ close: '1', tradeTime: '20261222000000' }] };
  assert.equal(normalizeBars(daily, 'daily')[0].t, Date.UTC(2026, 11, 22), 'dates never move');
});

test('a daily series that is a session behind gets the missing days', () => {
  const d = (day, c) => ({ t: Date.UTC(2026, 11, day), c });
  const long = [d(17, 328.73), d(18, 337.76)];
  assert.deepEqual(addDays(long, [d(18, 337.76), d(21, 342.01)]), [...long, d(21, 342.01)]);
  assert.equal(addDays(long, [d(18, 168.88), d(21, 171)]), long, 'a split: the two are not on one scale');
  assert.equal(addDays(long, [d(21, 342.01)]), long, 'no shared day to compare');
  assert.equal(addDays(long, undefined), long);
});

test('when the newest files fail, days seen earlier are kept and the gap is retried soon', async () => {
  const d = (day, c) => ({ t: Date.UTC(2026, 11, day), c });
  const long = () => ({ file: '6M', bars: [d(17, 5), d(18, 6)] }),
    down = () => Promise.reject(new Error('503'));
  const first = await catchUp(long(), 'ZZ', down);
  assert.deepEqual([first.behind, first.bars.length], [true, 2]);
  const month = await catchUp(long(), 'ZZ', async () => ({ file: '1M', bars: [d(18, 6), d(21, 7)] }));
  assert.deepEqual([month.behind, month.bars.at(-1)], [false, d(21, 7)]);
  const later = await catchUp(long(), 'ZZ', down);
  assert.deepEqual([later.behind, later.bars.at(-1)], [false, d(21, 7)]);
  await catchUp({ file: '1Y', bars: [d(18, 6), d(21, 7), d(22, 8)] }, 'ZZ', down);
  assert.equal((await catchUp(long(), 'ZZ', down)).bars.at(-1).c, 8);
  assert.equal(await catchUp(null, 'ZZ', down), null);
});

test('São Paulo opens at 10:00, whatever the feed says', () => {
  const ex = {
    display: 'SAO',
    timeZone: 'BET',
    offset: -3,
    exchangeOpenTime: '11:00:00',
    exchangeCloseTime: '18:00:00',
  };
  const at = (iso) => ({ close: '1', tradeTime: '20261222000000', tradeTimeinMills: Date.parse(iso) });
  const bars = normalizeBars(
    { exchange: ex, priceBars: [at('2026-12-22T13:16:00Z'), at('2026-12-22T21:40:00Z')] },
    '1D',
    'PETR4-BR',
  );
  assert.deepEqual(
    bars.map((b) => !!b.x),
    [false, true],
    '10:01 is trading, 18:25 is after hours',
  );
});

test('a failed quote request keeps the last good price and says the rest can be retried', async (t) => {
  const real = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = real;
  });
  const raw = {
    symbol: 'AAPL',
    code: 0,
    last: '342.79',
    change: '+0.78',
    type: 'STOCK',
    last_time: '2026-12-22T10:08:39.000-0500',
  };
  globalThis.fetch = async (u) => {
    const res = new Response(
      JSON.stringify({ FormattedQuoteResult: { FormattedQuote: [raw, { symbol: 'NOPE', code: 1 }] } }),
    );
    Object.defineProperty(res, 'url', { value: String(u) });
    return res;
  };
  const [a, none] = await getQuotes(['AAPL', 'NOPE']);
  assert.equal(a.last, 342.79);
  assert.equal(a.stale, undefined);
  assert.deepEqual([none.error, none.retry], ['No quote for this symbol', undefined]);
  globalThis.fetch = async () => {
    throw new Error('offline');
  };
  const [b, c] = await getQuotes(['AAPL', 'MSFT']);
  assert.deepEqual([b.last, b.stale, b.asOf], [342.79, true, '2026-12-22T10:08:39.000-05:00']);
  assert.equal(c.retry, true);
  assert.match(c.error, /Could not reach/);
  assert.equal((await getQuotes(['KO']))[0].retry, true);
});
