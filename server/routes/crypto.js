import { ApiError, cached, getJSON } from '../lib/upstream.js';
import { num } from '../lib/parse.js';
import { COINS } from '../lib/symbols.js';

// ---------- coins ----------
/** Same ticker is not always the same coin, so a Coinbase market counts only when its last price is close to CoinGecko's */
export function onCoinbase(sym, price, stats) {
  if (!stats) return COINS.some((c) => c.symbol === `${sym}-USD`); // listing check failed: fall back to the well-known ones
  const last = num(stats[`${sym}-USD`]?.stats_24hour?.last);
  return last > 0 && price > 0 && Math.abs(last / price - 1) < 0.25;
}
/** A line 72px wide needs no more than every fourth hourly point, plus the last */
const thin = (a) =>
  Array.isArray(a) && a.length > 1
    ? a.filter((v, i) => i % 4 === 0 || i === a.length - 1).map((v) => (Number.isFinite(v) ? +v.toPrecision(6) : null))
    : null;
export function shapeCoins(rows, stats) {
  const coins = rows.map((c) => {
    const symbol = String(c.symbol ?? '').toUpperCase(),
      price = num(c.current_price);
    return {
      id: c.id,
      rank: num(c.market_cap_rank),
      symbol,
      name: c.name,
      price,
      marketCap: num(c.market_cap),
      volume: num(c.total_volume) || null,
      h1: num(c.price_change_percentage_1h_in_currency),
      h24: num(c.price_change_percentage_24h_in_currency ?? c.price_change_percentage_24h),
      d7: num(c.price_change_percentage_7d_in_currency),
      ath: num(c.ath),
      athPct: num(c.ath_change_percentage),
      athDate: c.ath_date?.slice(0, 10) ?? null,
      spark: thin(c.sparkline_in_7d?.price),
      market: onCoinbase(symbol, price, stats) ? `${symbol}-USD` : null,
      asOf: c.last_updated ?? null,
    };
  });
  const total = coins.reduce((n, c) => n + (c.marketCap ?? 0), 0) || null,
    btc = coins.find((c) => c.id === 'bitcoin')?.marketCap;
  return { coins, total, btcShare: total && btc ? (btc / total) * 100 : null };
}
async function coins() {
  const [c, st] = await Promise.all([
    cached('cg:top50', 120e3, async () => {
      const j = await getJSON(
        'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=50&page=1&sparkline=true&price_change_percentage=1h,24h,7d',
      );
      if (!Array.isArray(j) || !j.length) throw new ApiError(502, 'CoinGecko sent no coins', 'empty');
      return j;
    }),
    cached('cb:allstats', 600e3, () => getJSON('https://api.exchange.coinbase.com/products/stats'), {
      staleMs: 864e5,
    }).catch(() => null),
  ]);
  const out = shapeCoins(c.value, st?.value),
    newest = out.coins
      .map((x) => x.asOf)
      .filter(Boolean)
      .sort()
      .at(-1);
  return { ...out, source: 'CoinGecko', asOf: newest ?? new Date(c.at).toISOString(), stale: c.stale };
}

// ---------- options ----------
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const YEAR = 365 * 864e5;
/** "26MAR27" -> the instant it expires (08:00 UTC), or null when it is not a real date */
export function expiryTime(code) {
  const m = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(code ?? ''),
    mon = m ? MONTHS.indexOf(m[2]) : -1;
  if (mon < 0) return null;
  const t = Date.UTC(2000 + +m[3], mon, +m[1], 8);
  return new Date(t).getUTCDate() === +m[1] ? t : null;
}
/** "BTC-26MAR27-82000-C" -> { currency, code, expiry, strike, type: 'C' | 'P' }, or null */
export function parseInstrument(name) {
  const m = /^([A-Z]+)-(\d{1,2}[A-Z]{3}\d{2})-(\d+)-([CP])$/.exec(name ?? ''),
    expiry = m && expiryTime(m[2]);
  return expiry ? { currency: m[1], code: m[2], expiry, strike: +m[3], type: m[4] } : null;
}
/** Standard normal distribution function (Marsaglia's series, good to about 1e-15) */
export function normCdf(x) {
  if (x > 8) return 1;
  if (x < -8) return 0;
  let s = x,
    t = NaN,
    b = x,
    i = 1;
  while (s !== t) {
    t = s;
    b *= (x * x) / (i += 2);
    s += b;
  }
  return 0.5 + (s * Math.exp(-0.5 * x * x)) / Math.sqrt(2 * Math.PI);
}
/** Black-76 on a forward with no discounting (Deribit quotes a zero rate). vol 0.62 means 62% a year. Values are in dollars. */
export function black76({ forward: F, strike: K, years: T, vol }) {
  if (!(F > 0 && K > 0 && T > 0 && vol > 0)) return null;
  const sd = vol * Math.sqrt(T),
    d1 = Math.log(F / K) / sd + sd / 2,
    d2 = d1 - sd;
  return {
    call: F * normCdf(d1) - K * normCdf(d2),
    put: K * normCdf(-d2) - F * normCdf(-d1),
    callDelta: normCdf(d1),
    putDelta: -normCdf(-d1),
  };
}
/** The listed strike at which all open options together would pay their holders the fewest dollars at expiry. strikes: [{ strike, call: { oi }, put: { oi } }] */
export function maxPain(strikes) {
  let best = null,
    least = Infinity;
  if (!strikes.some((r) => r.call?.oi || r.put?.oi)) return null;
  for (const { strike: S } of strikes) {
    const pay = strikes.reduce(
      (n, r) => n + (r.call?.oi ?? 0) * Math.max(0, S - r.strike) + (r.put?.oi ?? 0) * Math.max(0, r.strike - S),
      0,
    );
    if (pay < least) {
      least = pay;
      best = S;
    }
  }
  return best;
}
/** Deribit's flat list of summaries -> one entry per expiry with calls and puts side by side */
export function shapeOptions(rows, now = Date.now()) {
  const by = new Map();
  let at = 0,
    index = null;
  for (const o of rows) {
    const p = parseInstrument(o.instrument_name),
      t = num(o.creation_timestamp) ?? now;
    if (!p || p.expiry <= t) continue;
    if (!by.has(p.code))
      by.set(p.code, { code: p.code, expiry: p.expiry, at: 0, forward: null, synthetic: false, strikes: new Map() });
    const e = by.get(p.code),
      F = num(o.underlying_price),
      iv = num(o.mark_iv) || null;
    if (t >= e.at && F) {
      e.at = t;
      e.forward = F;
      e.synthetic = /^SYN\./.test(o.underlying_index ?? '');
    }
    if (t >= at) {
      at = t;
      index = num(o.estimated_delivery_price) ?? index;
    }
    const b = black76({ forward: F, strike: p.strike, years: (p.expiry - t) / YEAR, vol: iv / 100 });
    if (!e.strikes.has(p.strike)) e.strikes.set(p.strike, { strike: p.strike, call: null, put: null });
    e.strikes.get(p.strike)[p.type === 'C' ? 'call' : 'put'] = {
      bid: num(o.bid_price),
      ask: num(o.ask_price),
      mark: num(o.mark_price),
      iv,
      delta: b ? +(p.type === 'C' ? b.callDelta : b.putDelta).toFixed(4) : null,
      oi: num(o.open_interest),
      volume: num(o.volume),
    };
  }
  const expiries = [...by.values()]
    .sort((a, b) => a.expiry - b.expiry)
    .map(({ at: _, ...e }) => {
      const strikes = [...e.strikes.values()].sort((a, b) => a.strike - b.strike),
        sum = (k) => strikes.reduce((n, r) => n + (r[k]?.oi ?? 0), 0),
        callOi = sum('call'),
        putOi = sum('put');
      const atm = e.forward
        ? strikes.reduce((a, r) => (Math.abs(r.strike - e.forward) < Math.abs(a - e.forward) ? r.strike : a), Infinity)
        : null;
      return {
        ...e,
        atm: Number.isFinite(atm) ? atm : null,
        callOi,
        putOi,
        putCall: callOi ? putOi / callOi : null,
        maxPain: maxPain(strikes),
        strikes,
      };
    });
  return { index, at: at || now, expiries };
}
async function options({ query }) {
  const currency = String(query.currency ?? 'BTC').toUpperCase();
  if (!/^(BTC|ETH)$/.test(currency)) throw new ApiError(400, 'Options are available for BTC and ETH', 'currency');
  const c = await cached(
    `deribit:${currency}`,
    25e3,
    async () => {
      const j = await getJSON(
        `https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${currency}&kind=option`,
      );
      if (!Array.isArray(j?.result) || !j.result.length)
        throw new ApiError(502, `Deribit sent no ${currency} options`, 'empty');
      return shapeOptions(j.result);
    },
    { staleMs: 30 * 60e3 },
  );
  const { at, ...data } = c.value;
  return { currency, ...data, source: 'Deribit', asOf: new Date(at).toISOString(), stale: c.stale };
}

export default [
  { path: '/api/coins', handler: coins },
  { path: '/api/options', handler: options },
];
