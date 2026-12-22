import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { OrderBook, groupSteps, defaultStep, backoff } from '../public/js/lib/orderbook.js';
import routes, {
  black76,
  expiryTime,
  maxPain,
  normCdf,
  onCoinbase,
  parseInstrument,
  shapeCoins,
  shapeOptions,
} from '../server/routes/crypto.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} is not within ${tol} of ${b}`);
const ID = 'BTC-USD',
  snap = (bids, asks) => ({ type: 'snapshot', product_id: ID, bids, asks }),
  upd = (...changes) => ({ type: 'l2update', product_id: ID, changes });
const made = (o) => {
  const b = new OrderBook(ID, o);
  b.apply(
    snap(
      [
        ['100.00', '1'],
        ['99.99', '2'],
        ['99.50', '3'],
      ],
      [
        ['100.02', '1.5'],
        ['100.03', '2'],
        ['101.00', '4'],
      ],
    ),
  );
  return b;
};

// ---------- order book ----------
test('snapshot, change, insert and remove', () => {
  const b = made();
  assert.deepEqual([b.bid, b.ask, b.spread, b.mid], [100, 100.02, 0.02, 100.01]);
  near(b.spreadBp, 1.9998, 1e-3);
  b.apply(
    upd(['buy', '100.01', '0.5'], ['sell', '100.02', '0.00000000'], ['buy', '99.99', '7'], ['buy', '42.00', '0']),
  );
  assert.deepEqual([b.bid, b.ask], [100.01, 100.03]);
  assert.deepEqual(b.levels('bids', 0.01, 3), [
    { price: 100.01, size: 0.5, total: 0.5 },
    { price: 100, size: 1, total: 1.5 },
    { price: 99.99, size: 7, total: 8.5 },
  ]);
});
test('a new snapshot replaces the book; updates before one, for another product or malformed are ignored', () => {
  const b = new OrderBook(ID);
  assert.equal(b.apply(upd(['buy', '1', '1'])), null);
  assert.equal(b.bid, null);
  assert.equal(b.spread, null);
  assert.deepEqual(b.depth('bids', 1), []);
  const c = made();
  c.apply({ ...upd(['buy', '100.01', '1']), product_id: 'ETH-USD' });
  c.apply(upd(['buy', 'x', '1'], ['buy', '100.01', 'x'], ['buy', '-5', '1']));
  assert.equal(c.bid, 100);
  assert.equal(c.apply(null), null);
  c.apply(snap([['50.0', '1']], []));
  assert.deepEqual([c.bid, c.ask, c.mid], [50, null, null]);
});
test('book stays equal to a plain map through random updates', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647,
    b = made(),
    bids = new Map([
      [100, 1],
      [99.99, 2],
      [99.5, 3],
    ]);
  for (let i = 0; i < 5000; i++) {
    const p = +(95 + Math.floor(rnd() * 500) / 100).toFixed(2),
      z = rnd() < 0.4 ? 0 : +rnd().toFixed(4);
    b.apply(upd(['buy', p.toFixed(2), String(z)]));
    if (z) bids.set(p, z);
    else bids.delete(p);
  }
  const want = [...bids].sort((x, y) => y[0] - x[0]);
  assert.deepEqual(
    b.levels('bids', 0.01, 1e4).map((l) => [l.price, l.size]),
    want,
  );
});
test('groups round bids down and asks up, on exact ticks', () => {
  const b = made();
  assert.deepEqual(
    b.levels('bids', 0.5, 5).map((l) => [l.price, l.size]),
    [
      [100, 1],
      [99.5, 5],
    ],
  );
  assert.deepEqual(
    b.levels('asks', 0.5, 5).map((l) => [l.price, l.size]),
    [
      [100.5, 3.5],
      [101, 4],
    ],
  );
  b.apply(snap([['45341.01', '1']], [['45341.02', '1']]));
  assert.equal(b.levels('bids', 0.01, 1)[0].price, 45341.01);
  assert.equal(b.levels('asks', 0.01, 1)[0].price, 45341.02);
  b.apply(snap([['0.00000311', '5']], [['0.00000312', '6']]));
  assert.equal(b.decimals, 8);
  assert.equal(b.levels('bids', 1e-8, 1)[0].price, 0.00000311);
  assert.equal(b.spread, 1e-8);
});
test('depth adds up size out to a distance from mid', () => {
  const b = made(),
    d = b.depth('bids', 1, 100);
  assert.deepEqual(d[0], [100.01, 0]);
  assert.equal(d.at(-1)[1], 6);
  assert.equal(b.depth('asks', 0.5, 10).at(-1)[1], 3.5);
});
test('far levels are dropped at the cap and later updates for them are ignored', () => {
  const b = new OrderBook(ID, { maxLevels: 100 });
  b.apply(
    snap(
      Array.from({ length: 150 }, (_, i) => [String(1000 - i), '1']),
      [['1001', '1']],
    ),
  );
  assert.equal(b.bids.k.length, 80);
  assert.equal(b.bid, 1000);
  b.apply(upd(['buy', '900', '9']));
  assert.equal(b.bids.k.length, 80);
  b.apply(upd(['buy', '1000.5', '9']));
  assert.equal(b.bid, 1000.5);
});
test('trade side is the taker, repeats are dropped, gaps are counted and memory is capped', () => {
  const b = made(),
    m = (id, side, type = 'match') => ({
      type,
      product_id: ID,
      trade_id: id,
      side,
      size: '0.1',
      price: '100.02',
      time: '2026-12-22T10:15:42Z',
    });
  b.apply(m(10, 'sell', 'last_match'));
  assert.equal(b.trades[0].side, 'buy');
  assert.equal(b.apply(m(10, 'sell')), null);
  b.apply(m(11, 'buy'));
  assert.deepEqual([b.trades[0].side, b.trades[0].missed], ['sell', 0]);
  b.reset();
  b.apply(m(15, 'buy', 'last_match'));
  assert.equal(b.trades[0].missed, 3);
  for (let i = 16; i < 400; i++) b.apply(m(i, 'buy'));
  assert.equal(b.trades.length, 200);
});
test('price groupings suit the price', () => {
  const s = groupSteps(45341, 2);
  assert.equal(s[0], 0.01);
  assert.equal(defaultStep(s, 45341), 5);
  assert.ok(s.every((v, i) => !i || v > s[i - 1]));
  assert.ok(s.length <= 12);
  const t = groupSteps(0.00000312, 8);
  assert.equal(t[0], 1e-8);
  assert.equal(defaultStep(t, 0.00000312), 1e-8);
  assert.ok(t.length >= 3);
  assert.equal(defaultStep(groupSteps(1467, 2), 1467), 0.2);
});
test('reconnect delays grow, then level off', () =>
  assert.deepEqual([1, 2, 3, 4, 5, 6, 40].map(backoff), [1, 2, 4, 8, 16, 30, 30]));

// ---------- options ----------
test('instrument names and 08:00 UTC expiry', () => {
  assert.deepEqual(parseInstrument('BTC-26MAR27-82000-C'), {
    currency: 'BTC',
    code: '26MAR27',
    expiry: Date.parse('2027-03-26T08:00:00Z'),
    strike: 82000,
    type: 'C',
  });
  assert.equal(parseInstrument('ETH-1JAN27-1500-P').expiry, Date.parse('2027-01-01T08:00:00Z'));
  for (const bad of ['BTC-PERPETUAL', 'BTC-26MAR27', 'BTC-31FEB27-1-C', 'BTC-26XXX27-1-C', '', null])
    assert.equal(parseInstrument(bad), null, String(bad));
  assert.equal(expiryTime('0JAN27'), null);
});
test('normal distribution', () => {
  for (const [x, p] of [
    [0, 0.5],
    [1, 0.841344746068543],
    [-1.96, 0.02499789514822],
    [3, 0.99865010196837],
    [-6, 9.865876450377e-10],
    [9, 1],
    [-9, 0],
  ])
    near(normCdf(x), p, 1e-14, x);
});
test('Black-76: textbook value, delta, parity and edge cases', () => {
  const o = black76({ forward: 100, strike: 100, years: 1, vol: 0.2 });
  near(o.call, 7.965567455405804, 1e-10);
  near(o.put, o.call, 1e-10);
  near(o.callDelta, 0.539827837277029, 1e-12);
  for (const [F, K, T, v] of [
    [100, 80, 0.5, 0.6],
    [45000, 82000, 0.26, 0.62],
    [1467, 1500, 0.01, 1.2],
  ]) {
    const b = black76({ forward: F, strike: K, years: T, vol: v });
    near(b.call - b.put, F - K, 1e-8 * F, 'parity');
    near(b.callDelta - b.putDelta, 1, 1e-12, 'delta parity');
    const e = F * 1e-5,
      up = black76({ forward: F + e, strike: K, years: T, vol: v }),
      dn = black76({ forward: F - e, strike: K, years: T, vol: v });
    near(b.callDelta, (up.call - dn.call) / (2 * e), 1e-6, 'delta is the slope');
  }
  for (const bad of [{ years: 0 }, { vol: 0 }, { vol: NaN }, { forward: null }])
    assert.equal(black76({ forward: 100, strike: 100, years: 1, vol: 0.2, ...bad }), null);
});
const chain = JSON.parse(await readFile(new URL('./fixtures/deribit-btc.json', import.meta.url), 'utf8')).result;
test('Black-76 with the mark volatility reproduces Deribit’s own mark price', () => {
  for (const o of chain) {
    const p = parseInstrument(o.instrument_name),
      b = black76({
        forward: o.underlying_price,
        strike: p.strike,
        years: (p.expiry - o.creation_timestamp) / (365 * 864e5),
        vol: o.mark_iv / 100,
      });
    near(
      (p.type === 'C' ? b.call : b.put) / o.underlying_price,
      o.mark_price,
      3e-5 + o.mark_price * 0.002,
      o.instrument_name,
    );
  }
});
test('chain pairs calls with puts, sorts, keeps gaps as null and marks the nearest strike', () => {
  const { index, expiries } = shapeOptions([...chain, { instrument_name: 'BTC-PERPETUAL' }]);
  assert.equal(index, 45339.33);
  assert.deepEqual(
    expiries.map((e) => e.code),
    ['25DEC26', '26DEC26', '26MAR27'],
  );
  const [thin, syn, mar] = expiries;
  assert.equal(syn.synthetic, true);
  assert.equal(syn.maxPain, null);
  assert.equal(syn.putCall, null);
  assert.equal(thin.strikes[0].put, null);
  assert.equal(thin.strikes[0].call.bid, null);
  assert.equal(syn.atm, 45500);
  assert.deepEqual(
    mar.strikes.map((r) => r.strike),
    [30000, 40000, 44000, 46000, 50000, 60000, 82000],
  );
  assert.equal(mar.atm, 46000);
  for (const r of mar.strikes) near(r.call.delta - r.put.delta, 1, 2e-4);
  assert.ok(mar.strikes.every((r, i, a) => !i || r.call.delta < a[i - 1].call.delta));
  assert.equal(
    shapeOptions(chain.map((o) => ({ ...o, creation_timestamp: Date.parse('2027-01-01') }))).expiries.length,
    1,
  );
  assert.deepEqual(shapeOptions([]).expiries, []);
});
test('max pain is the strike that costs least', () => {
  const r = (strike, c, p) => ({ strike, call: { oi: c }, put: p == null ? null : { oi: p } });
  // Settling at 90 pays 5×20 = 100, at 100 pays 1×10 + 5×10 = 60, at 110 pays 1×20 + 10×10 = 120
  assert.equal(maxPain([r(90, 1, 0), r(100, 10, 0), r(110, 0, 5)]), 100);
  assert.equal(maxPain([r(90, 0, 0), r(100, 0, null)]), null);
  assert.equal(maxPain([]), null);
});

// ---------- coins ----------
test('coins: totals, share of the coins shown, nulls and same-ticker look-alikes', () => {
  const raw = (id, symbol, price, cap, more) => ({
      id,
      symbol,
      name: id,
      current_price: price,
      market_cap: cap,
      market_cap_rank: 1,
      total_volume: 0,
      ...more,
    }),
    st = (last) => ({ stats_24hour: { last: String(last) } });
  const d = shapeCoins(
    [
      raw('bitcoin', 'btc', 45000, 900, { sparkline_in_7d: { price: Array.from({ length: 168 }, (_, i) => i + 1) } }),
      raw('clone', 'abc', 2, 100),
      raw('odd', 'xyz', null, null),
    ],
    { 'BTC-USD': st(45100), 'ABC-USD': st(0.01) },
  );
  assert.equal(d.total, 1000);
  assert.equal(d.btcShare, 90);
  assert.deepEqual(
    d.coins.map((c) => c.market),
    ['BTC-USD', null, null],
  );
  assert.equal(d.coins[0].spark.at(-1), 168);
  assert.equal(d.coins[2].spark, null);
  assert.equal(d.coins[0].volume, null);
  assert.equal(onCoinbase('BTC', 45000, null), true);
  assert.equal(onCoinbase('LEO', 9, null), false);
  assert.deepEqual(shapeCoins([], {}), { coins: [], total: null, btcShare: null });
});

test('routes: a failing source gives a readable error, and coins still show when only the listing check fails', async (t) => {
  const real = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = real;
  });
  const go = (path, query = {}) => routes.find((r) => r.path === path).handler({ query });
  globalThis.fetch = async () => {
    throw new Error('offline');
  };
  await assert.rejects(go('/api/options', { currency: 'BTC' }), /Could not reach www\.deribit\.com/);
  await assert.rejects(go('/api/coins'), /Could not reach api\.coingecko\.com/);
  await assert.rejects(go('/api/options', { currency: 'DOGE&x=1' }), { status: 400 });
  globalThis.fetch = async (u) => {
    if (u.hostname.includes('coinbase')) throw new Error('offline');
    const res = new Response(
      JSON.stringify([
        {
          id: 'bitcoin',
          symbol: 'btc',
          name: 'Bitcoin',
          current_price: 45000,
          market_cap: 9e11,
          last_updated: '2026-12-22T10:13:59.000Z',
        },
      ]),
    );
    Object.defineProperty(res, 'url', { value: u.href });
    return res;
  };
  const d = await go('/api/coins');
  assert.equal(d.coins[0].market, 'BTC-USD');
  assert.equal(d.asOf, '2026-12-22T10:13:59.000Z');
  assert.equal(d.stale, false);
});
