import { ApiError, cached, getJSON, pool } from '../lib/upstream.js';
import { num, numNZ } from '../lib/parse.js';
import { ALIASES, COINS, resolve } from '../lib/symbols.js';
import { mend } from '../../public/js/lib/indicators.js';

const CB = 'https://api.exchange.coinbase.com';

const DATE_ONLY = /^\d{4}-\d\d-\d\d$/;
/** Feed times end in -0500; ISO wants -05:00 and some browsers insist. The Sydney index is stamped with winter time all year, so its clock is read in Sydney's zone. */
export function feedTime(s, feed) {
  if (!s) return null;
  const m = /^(\d{4}-\d\d-\d\dT[\d:.]+)([+-]\d\d)(\d\d)$/.exec(s);
  if (!m) return s;
  if (feed === '.AXJO') {
    const summer =
      wall(Date.parse(`${m[1]}+10:00`), 'Australia/Sydney').hm !== wall(Date.parse(`${m[1]}+10:00`), null, 10).hm;
    return `${m[1]}${summer ? '+11:00' : '+10:00'}`;
  }
  return `${m[1]}${m[2]}:${m[3]}`;
}
/** Extended-hours quote, only when it is newer than the regular one. The feed keeps old ones around, some with just a date. */
function extended(e, asOf, feed) {
  const last = e ? num(e.last) : null,
    at = feedTime(e?.last_time, feed);
  if (last == null || !at || DATE_ONLY.test(at) || Date.parse(at) <= Date.parse(asOf)) return null;
  return {
    session: /^PRE/.test(e.type) ? 'pre' : 'post',
    last,
    change: num(e.change),
    changePct: num(e.change_pct),
    volume: numNZ(e.volume),
    asOf: at,
  };
}

const TYPE = { STOCK: 'stock', INDEX: 'index', BOND: 'bond', DERIVATIVE: 'future', CURRENCY: 'fx' };

/** Turn one raw quote from the feed into Tidewire's quote shape. Exported for tests. */
export function normalizeQuote(q, r) {
  const last = num(q.last);
  if ((q.code !== 0 && q.code !== '0') || last == null)
    return { symbol: r.symbol, feed: r.feed, error: 'No quote for this symbol' };
  let type = r.type ?? TYPE[q.type] ?? 'stock';
  if (type === 'stock' && /fund|etf/i.test(q.subType ?? '')) type = 'etf';
  const change = num(q.change);
  const asOf = feedTime(q.last_time, r.feed);
  // Tel Aviv prices are in agorot, a hundredth of a shekel, though the feed says ILS; its market value and price to sales inherit the error.
  const cents = q.currencyCode === 'ILS' && /tel aviv/i.test(q.exchange ?? '') ? 100 : 1,
    less = (v) => (v == null ? null : v / cents);
  return {
    symbol: r.symbol,
    feed: r.feed,
    type,
    name: r.name ?? q.name ?? r.symbol,
    // Bonds: last is a yield in percent and change is in percentage points, so changePct is meaningless.
    unit: type === 'bond' ? 'yield' : 'price',
    currency: cents === 100 ? 'ILA' : q.currencyCode || null,
    last,
    change,
    changePct: type === 'bond' ? null : num(q.change_pct),
    // The feed's own "previous_day_closing" already holds the latest close before the open, so derive it.
    prevClose: change == null ? null : +(last - change).toFixed(6),
    open: numNZ(q.open),
    high: numNZ(q.high),
    low: numNZ(q.low),
    volume: numNZ(q.volume),
    avgVolume: numNZ(q.tendayavgvol),
    marketCap: less(numNZ(q.mktcapView)),
    enterpriseValue: numNZ(q.enterpriseValue) == null || cents === 100 ? null : num(q.enterpriseValue) * 1e6,
    pe: numNZ(q.pe),
    fwdPe: numNZ(q.fpe),
    eps: num(q.eps),
    fwdEps: num(q.feps),
    ps: less(numNZ(q.psales)),
    dividend: num(q.dividend),
    dividendYield: num(q.dividendyield),
    beta: num(q.beta),
    sharesOut: numNZ(q.sharesout),
    revenueTtm: numNZ(q.revenuettm),
    ebitdaTtm: num(q.TTMEBITD),
    roe: num(q.ROETTM),
    netMargin: num(q.NETPROFTTM),
    grossMargin: num(q.GROSMGNTTM),
    debtToEquity: num(q.DEBTEQTYQ),
    yearHigh: numNZ(q.yrhiprice),
    yearHighDate: isoDate(q.yrhidate),
    yearLow: numNZ(q.yrloprice),
    yearLowDate: isoDate(q.yrlodate),
    exchange: q.exchange || null,
    country: q.countryCode || null,
    ext: extended(q.ExtendedMktQuote, asOf, r.feed),
    asOf,
    source: 'CNBC',
  };
}
function isoDate(s) {
  const m = /^(\d\d)\/(\d\d)\/(\d\d)$/.exec(s ?? '');
  return m ? `20${m[3]}-${m[1]}-${m[2]}` : null;
}

/** Each symbol's last good raw quote, whichever request brought it. A failed request then costs a symbol its freshness, not its price. */
const kept = new Map(),
  KEEP_MS = 15 * 60e3;
async function cnbcQuotes(rs) {
  try {
    return await freshQuotes(rs);
  } catch (e) {
    const old = rs.map((r) => {
      const k = kept.get(r.feed);
      return k && Date.now() - k.at < KEEP_MS ? { ...normalizeQuote(k.q, r), stale: true } : null;
    });
    if (!old.some(Boolean)) throw e;
    return old.map((q, i) => q ?? { symbol: rs[i].symbol, feed: rs[i].feed, error: e.message, retry: true });
  }
}
async function freshQuotes(rs) {
  const key = rs
    .map((r) => r.feed)
    .sort()
    .join('|');
  const c = await cached(
    `q:${key}`,
    4000,
    async () => {
      const u = `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(rs.map((r) => r.feed).join('|'))}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json`;
      const j = await getJSON(u);
      const list = j?.FormattedQuoteResult?.FormattedQuote;
      return Array.isArray(list) ? list : list ? [list] : [];
    },
    { staleMs: KEEP_MS },
  );
  if (!c.stale) {
    for (const q of c.value)
      if (q.code === 0 || q.code === '0') kept.set(String(q.symbol).toUpperCase(), { q, at: c.at });
    if (kept.size > 3000) for (const [k, x] of kept) if (Date.now() - x.at > KEEP_MS) kept.delete(k);
  }
  const by = new Map(c.value.map((q) => [String(q.symbol).toUpperCase(), q]));
  return rs.map((r) => {
    const q = by.get(r.feed);
    const out = q ? normalizeQuote(q, r) : { symbol: r.symbol, feed: r.feed, error: 'No quote for this symbol' };
    return c.stale ? { ...out, stale: true } : out;
  });
}

/** Before some exchanges open, the feed already reports "unchanged" against its own last close. The last session's real change is the
 *  difference between the two latest daily closes; if those are not to hand, the change is unknown rather than zero. */
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
/** True when no weekday lies between two dates, so the first is the session before the second. */
const nextSession = (a, b) => {
  const end = Date.parse(b);
  let t = Date.parse(a) + DAY;
  if (!(t <= end)) return false;
  for (; t < end; t += DAY) if (![0, 6].includes(new Date(t).getUTCDay())) return false;
  return true;
};
export function settle(q, closes, lastDay = null) {
  if (q.change !== 0 || !DATE_ONLY.test(q.asOf ?? '')) return q;
  let [prev, last] = (closes ?? []).slice(-2);
  if (lastDay && lastDay < q.asOf) [prev, last] = nextSession(lastDay, q.asOf) ? [last, q.last] : [null, null]; // the daily series can run one session behind the quote
  if (!(prev > 0) || last == null || Math.abs(last - q.last) > Math.abs(q.last) * 1e-5)
    return { ...q, change: null, changePct: null, prevClose: null };
  return {
    ...q,
    change: +(last - prev).toFixed(6),
    changePct: q.type === 'bond' ? null : (last / prev - 1) * 100,
    prevClose: prev,
  };
}
async function settled(q) {
  if (q.error || q.change !== 0 || !DATE_ONLY.test(q.asOf ?? '')) return q;
  const wait = new Promise((ok) => {
    setTimeout(ok, 2500, null).unref();
  });
  const bars = await Promise.race([
    getHistory(q.symbol, '1M').then(
      (d) => d.bars,
      () => null,
    ),
    wait,
  ]);
  return settle(
    q,
    bars?.map((b) => b.c),
    bars?.length ? isoDay(bars.at(-1).t) : null,
  );
}

async function coinQuote(r) {
  const c = await cached(`cb:${r.feed}`, 4000, () => getJSON(`${CB}/products/${encodeURIComponent(r.feed)}/stats`), {
    staleMs: 15 * 60e3,
  });
  const s = c.value,
    last = num(s.last),
    open = num(s.open);
  if (last == null) return { symbol: r.symbol, feed: r.feed, error: 'No quote for this symbol' };
  const change = open == null ? null : last - open;
  return {
    symbol: r.symbol,
    feed: r.feed,
    type: 'crypto',
    name: r.name,
    unit: 'price',
    currency: 'USD',
    last,
    change,
    changePct: open ? (change / open) * 100 : null,
    changeBasis: '24h',
    prevClose: open,
    open,
    high: num(s.high),
    low: num(s.low),
    volume: num(s.volume),
    ext: null,
    exchange: 'Coinbase',
    asOf: new Date(c.at).toISOString(),
    source: 'Coinbase',
    ...(c.stale ? { stale: true } : {}),
  };
}

/** getQuotes(["AAPL","BTC"]) -> quotes in the same order. One bad symbol never fails the batch. */
export async function getQuotes(symbols) {
  const rs = symbols.map((s) => resolve(s));
  const out = new Array(symbols.length);
  const stocks = [],
    coins = [];
  rs.forEach((r, i) => {
    if (!r) out[i] = { symbol: String(symbols[i]).toUpperCase(), error: 'Not a valid symbol' };
    else (r.source === 'coinbase' ? coins : stocks).push(i);
  });
  const chunks = [];
  for (let i = 0; i < stocks.length; i += 40) chunks.push(stocks.slice(i, i + 40));
  const fail = (i, e) => {
    out[i] = {
      symbol: rs[i].symbol,
      feed: rs[i].feed,
      // retry: the source did not answer, which says nothing about the symbol
      ...(e?.status === 404
        ? { error: 'No quote for this symbol' }
        : { error: e?.message ?? 'Unavailable', retry: true }),
    };
  };
  await Promise.all([
    pool(3, chunks, async (idx) => {
      try {
        (await Promise.all((await cnbcQuotes(idx.map((i) => rs[i]))).map(settled))).forEach((q, k) => {
          out[idx[k]] = q;
        });
      } catch (e) {
        idx.forEach((i) => fail(i, e));
      }
    }),
    pool(4, coins, async (i) => {
      try {
        out[i] = await coinQuote(rs[i]);
      } catch (e) {
        fail(i, e);
      }
    }),
  ]);
  return out;
}

const DAY = 86400e3;
export const RANGES = ['1D', '5D', '1M', '3M', '6M', 'YTD', '1Y', '2Y', '3Y', '5Y', '10Y', 'MAX'];
const FEED_RANGE = {
  '1D': '1D',
  '5D': '5D',
  '1M': '1Y',
  '3M': '1Y',
  '6M': '1Y',
  YTD: '1Y',
  '1Y': '1Y',
  '2Y': '1Y',
  '3Y': '6M',
  '5Y': '5Y',
  '10Y': '5Y',
  MAX: 'ALL',
};
const INTERVAL = {
  '1D': '1m',
  '5D': '5m',
  '1M': '1d',
  '3M': '1d',
  '6M': '1d',
  YTD: '1d',
  '1Y': '1d',
  '2Y': '1d',
  '3Y': '1d',
  '5Y': '1w',
  '10Y': '1w',
  MAX: '1q',
};

export function rangeStart(range, now) {
  const d = new Date(now),
    y = d.getUTCFullYear(),
    m = d.getUTCMonth(),
    day = d.getUTCDate();
  const back = (yy, mm) => {
    const last = new Date(Date.UTC(y - yy, m - mm + 1, 0)).getUTCDate();
    return Date.UTC(y - yy, m - mm, Math.min(day, last));
  };
  return (
    {
      '1M': () => back(0, 1),
      '3M': () => back(0, 3),
      '6M': () => back(0, 6),
      YTD: () => Date.UTC(y - 1, 11, 31),
      '1Y': () => back(1, 0),
      '2Y': () => back(2, 0),
      '3Y': () => back(3, 0),
      '5Y': () => back(5, 0),
      '10Y': () => back(10, 0),
    }[range]?.() ?? 0
  );
}

const ZONES = {
  EST: 'America/New_York',
  EDT: 'America/New_York',
  GMT: 'Europe/London',
  BST: 'Europe/London',
  CET: 'Europe/Paris',
  AET: 'Australia/Sydney',
  IST: 'Asia/Kolkata',
  JST: 'Asia/Tokyo',
};
// Cash-index hours the feed leaves out: [open, close, zone]
const US = [930, 1600, 'America/New_York'];
const INDEX_HOURS = {
  '.SPX': US,
  '.NDX': US,
  '.IXIC': US,
  '.DJI': US,
  '.RUT': US,
  '.VIX': US,
  '.FTSE': [800, 1630, 'Europe/London'],
  '.N225': [900, 1530, 'Asia/Tokyo'],
};
// The feed has Sao Paulo opening at 11:00, which cost it the first hour
const EXCHANGE_HOURS = { SAO: [1000, 1800, 'America/Sao_Paulo'] };
/** Minutes to take off intraday times. For these exchanges the feed stamps each bar when its delayed price arrives, not when it traded:
 *  Toronto's first bar reads 09:45 and Tokyo's last 15:45. Indian shares are late too, but the Nifty index is not. */
const lateBy = (exchange, feed) =>
  exchange === 'NSI' && feed.startsWith('.') ? 0 : ({ TOR: 15, SAO: 15, TYO: 15, NSI: 15, KSC: 20 }[exchange] ?? 0);
const clocks = new Map();
/** Wall clock at an exchange: { day: 20261222, hm: 930 } */
function wall(ms, zone, offset) {
  if (!zone) {
    const d = new Date(ms + (offset ?? 0) * 3600e3);
    return {
      day: d.getUTCFullYear() * 1e4 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(),
      hm: d.getUTCHours() * 100 + d.getUTCMinutes(),
    };
  }
  if (!clocks.has(zone))
    clocks.set(
      zone,
      new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
      }),
    );
  const p = Object.fromEntries(
    clocks
      .get(zone)
      .formatToParts(ms)
      .map((x) => [x.type, +x.value]),
  );
  return { day: p.year * 1e4 + p.month * 100 + p.day, hm: p.hour * 100 + p.minute };
}
/** Raw feed bars -> [{t,o,h,l,c,v,x?,no?}] oldest first. no lists fields the feed did not have ("ohl"); they hold a stand-in.
 *  Daily and longer: t is UTC midnight of the trading date. x marks extended hours.
 *  Intraday strings in the feed are New York time for every exchange, so sessions are worked out from the millisecond time instead. */
export function normalizeBars(barData, range, feed = '') {
  const intraday = range === '1D' || range === '5D',
    ex = barData?.exchange,
    hm = (s) => Number(String(s).slice(0, 5).replace(':', ''));
  let open = ex?.exchangeOpenTime ? hm(ex.exchangeOpenTime) : null,
    close = ex?.exchangeCloseTime ? hm(ex.exchangeCloseTime) : null,
    zone = ZONES[ex?.timeZone];
  const fixed = INDEX_HOURS[feed] ?? EXCHANGE_HOURS[ex?.display];
  if (fixed) [open, close, zone] = fixed;
  const sessions = open != null && close != null && open < close;
  const seen = new Set(),
    late = lateBy(ex?.display, feed) * 60e3,
    bars = [];
  for (const b of barData?.priceBars ?? []) {
    const c = num(b.close);
    if (c == null) continue;
    const s = String(b.tradeTime);
    const t = intraday ? b.tradeTimeinMills - late : Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
    if (seen.has(t)) continue;
    seen.add(t);
    const bar = { t, o: num(b.open) ?? c, h: num(b.high) ?? c, l: num(b.low) ?? c, c, v: b.volume || 0 };
    if (intraday && sessions) {
      const w = wall(t, zone, ex?.offset);
      bar.d = w.day;
      if (w.hm < open || w.hm > close) bar.x = 1;
    }
    bars.push(bar);
  }
  bars.sort((a, b) => a.t - b.t);
  if (range === '1D' && bars.length) {
    if (sessions) {
      // the latest day that has regular-hours trades, plus anything after it
      let i = bars.length - 1;
      while (i > 0 && bars[i].x) i--;
      const day = bars[i].d;
      bars.splice(
        0,
        bars.findIndex((b) => b.d === day),
      );
    } else {
      const from = bars.at(-1).t - 24 * 3600e3;
      bars.splice(
        0,
        bars.findIndex((b) => b.t >= from),
      );
    } // round-the-clock markets
  }
  bars.forEach((b) => delete b.d);
  return mend(bars, /^[A-Z]{2}\d+[MY](-[A-Z]{2})?$/.test(feed));
}

async function coinBars(product, range, now) {
  const G = { '1D': 300, '5D': 3600, '1M': 21600 }[range] ?? 86400;
  const start =
    range === '1D'
      ? now - DAY
      : range === '5D'
        ? now - 5 * DAY
        : Math.max(rangeStart(range, now), range === 'MAX' ? Date.UTC(2015, 0, 1) : 0);
  const step = G * 300e3,
    windows = [];
  for (let s = start; s < now; s += step) windows.push([s, Math.min(now, s + step - 1)]);
  const parts = await pool(3, windows, ([a, b]) =>
    getJSON(
      `${CB}/products/${encodeURIComponent(product)}/candles?granularity=${G}&start=${new Date(a).toISOString()}&end=${new Date(b).toISOString()}`,
    ),
  );
  const bad = parts.find((p) => p?.error);
  if (bad) throw bad.error;
  const m = new Map(parts.flat().map(([t, l, h, o, c, v]) => [t, { t: t * 1000, o, h, l, c, v }]));
  let bars = [...m.values()].sort((a, b) => a.t - b.t);
  if (['5Y', '10Y', 'MAX'].includes(range)) bars = bucket(bars, 7 * DAY, 4 * DAY); // weeks start on Monday
  return {
    bars,
    interval: { 300: '5m', 3600: '1h', 21600: '6h' }[G] ?? (['5Y', '10Y', 'MAX'].includes(range) ? '1w' : '1d'),
  };
}
export function bucket(bars, size, offset = 0) {
  const out = [];
  for (const b of bars) {
    const t = Math.floor((b.t - offset) / size) * size + offset,
      p = out.at(-1);
    if (p && p.t === t) {
      p.h = Math.max(p.h, b.h);
      p.l = Math.min(p.l, b.l);
      p.c = b.c;
      p.v += b.v;
    } else out.push({ ...b, t });
  }
  return out;
}

/** When the newest price is from: the last bar's time, the date of a finished day, or the fetch time while a bar is still growing */
export function barsAsOf(bars, interval, at) {
  const t = bars.at(-1).t,
    len = { '1d': DAY, '1w': 7 * DAY, '1q': 92 * DAY }[interval];
  if (!len) {
    // index feeds repeat the closing price for hours: date the series by the last real print
    let i = bars.length - 1;
    while (i > 0 && !bars[i].v && bars[i].h === bars[i].l && bars[i].c === bars[i - 1].c) i--;
    return new Date(Math.min(t - bars[i].t > 30 * 60e3 ? bars[i].t : t, at)).toISOString();
  }
  return t + len > at
    ? new Date(at).toISOString()
    : new Date(interval === '1w' ? t + 5 * DAY : t).toISOString().slice(0, 10);
}
/** Where else to look when a series is empty or failing: a few symbols lack the two-year file but have the three-year one,
 *  and the five-day file holds the latest session too, in wider bars. */
const FALLBACK = { '1Y': ['1Y', '6M'], '1D': ['1D', '5D'] };
/** The first of `files` that has bars, as { bars, file }. Null when the source answers but has none.
 *  The chart service reports its own failures inside a normal answer, so a failure must not be read as "no prices". */
export async function firstBars(files, range, feed, get) {
  let trouble = null;
  for (const file of files) {
    try {
      const body = await get(file);
      if (!body?.barData && /^error$/i.test(body?.status ?? '') && !/not found/i.test(body.statusMessage ?? ''))
        throw new ApiError(502, 'The chart service is having trouble. Try again in a minute.', 'upstream');
      const bars = normalizeBars(body?.barData, range === '1D' || range === '5D' ? range : 'daily', feed);
      if (bars.length) return { bars, file };
    } catch (e) {
      trouble ??= e;
    }
  }
  if (trouble) throw trouble;
  return null;
}
/** Daily bars with any later days from a second series added. Left alone when the two disagree on a shared day, as after a split. */
export function addDays(bars, more) {
  const last = bars.at(-1),
    same = more?.find((b) => b.t === last?.t);
  if (!same || Math.abs(same.c / last.c - 1) > 0.005) return bars;
  return [...bars, ...more.filter((b) => b.t > last.t)];
}
const newest = new Map(); // feed -> the last days of its last up-to-date series
/** The three-year file is a session behind while a market is open. The one-month file is not, and nor is what an earlier request brought.
 *  behind: neither helped, so ask again soon. */
export async function catchUp(got, feed, loadMonth) {
  if (got?.file === '1Y') newest.set(feed, got.bars.slice(-5));
  if (got?.file !== '6M') return got;
  const month = await loadMonth().then(
    (m) => m?.bars,
    () => null,
  );
  if (month) newest.set(feed, month.slice(-5));
  if (newest.size > 500) newest.delete(newest.keys().next().value);
  const more = month ?? newest.get(feed);
  return { ...got, bars: addDays(got.bars, more), behind: !more };
}
export async function getHistory(symbol, range = '1Y') {
  const r = resolve(symbol);
  range = String(range).toUpperCase();
  if (!r) throw new ApiError(400, 'Not a valid symbol', 'symbol');
  if (!RANGES.includes(range)) throw new ApiError(400, `Range must be one of ${RANGES.join(', ')}`, 'range');
  const intraday = range === '1D' || range === '5D',
    ttl = range === '1D' ? 30e3 : range === '5D' ? 120e3 : 10 * 60e3;
  let bars,
    interval = INTERVAL[range],
    c;
  if (r.source === 'coinbase') {
    c = await cached(`cbh:${r.feed}:${range}`, ttl, () => coinBars(r.feed, range, Date.now()));
    ({ bars, interval } = c.value);
  } else {
    const fr = FEED_RANGE[range];
    c = await cached(
      `h:${r.feed}:${fr}`,
      (v) => (v.behind ? 60e3 : ttl),
      async () => {
        const load = (x) =>
          getJSON(`https://ts-api.cnbc.com/harmony/app/charts/${x}.json?symbol=${encodeURIComponent(r.feed)}`, {
            timeout: 20000,
          });
        const got = await catchUp(await firstBars(FALLBACK[fr] ?? [fr], fr, r.feed, load), r.feed, () =>
          firstBars(['1M'], fr, r.feed, load),
        );
        if (!got)
          throw new ApiError(
            404,
            intraday
              ? `The source has no intraday prices for ${r.symbol}. Try 1M or longer.`
              : `No price history for ${r.symbol}`,
            'notfound',
          );
        return got;
      },
    );
    bars = c.value.bars;
    if (intraday) interval = INTERVAL[c.value.file];
    if (!intraday && range !== 'MAX') {
      // start at the last close on or before the first day, so the range counts that day's move too
      const from = rangeStart(range, Date.now()) - (interval === '1w' ? 5 * DAY : 0);
      bars = bars.slice(
        Math.max(
          0,
          bars.findLastIndex((b) => b.t <= from),
        ),
      );
    }
  }
  if (!bars.length) throw new ApiError(404, `No price history for ${r.symbol}`, 'notfound');
  return {
    symbol: r.symbol,
    range,
    interval,
    intraday: /[mh]$/.test(interval),
    bars,
    source: r.source === 'coinbase' ? 'Coinbase' : 'CNBC',
    asOf: barsAsOf(bars, interval, c.at),
    fetchedAt: new Date(c.at).toISOString(),
    stale: c.stale,
  };
}

async function search(q) {
  const s = q.trim().toUpperCase();
  if (!s) return [];
  const local = [...ALIASES, ...COINS]
    .filter((a) => a.symbol.startsWith(s) || a.name.toUpperCase().includes(s))
    .sort((a, b) => b.symbol.startsWith(s) - a.symbol.startsWith(s))
    .slice(0, 6)
    .map((a) => ({ symbol: a.symbol, name: a.name, type: a.type, exchange: null }));
  let remote = [];
  try {
    const c = await cached(`s:${s}`, 3600e3, () =>
      getJSON(
        `https://symlookup.cnbc.com/symservice/symlookup.do?prefix=${encodeURIComponent(s)}&partnerid=20064&pgok=1&pgsize=20`,
        { timeout: 5000 },
      ),
    );
    remote = (Array.isArray(c.value) ? c.value : [])
      .filter((x) => x.symbolName)
      .map((x) => ({
        symbol: x.symbolName,
        name: x.companyName,
        type: /ETF|FUND/i.test(x.issueType) ? 'etf' : String(x.issueType).toLowerCase(),
        exchange: x.exchangeName,
        country: x.countryCode,
      }))
      .sort((a, b) => (b.symbol === s) - (a.symbol === s) || (b.country === 'US') - (a.country === 'US'));
  } catch {
    /* local matches still help */
  }
  const seen = new Set();
  return [...remote.filter((x) => x.symbol === s), ...local, ...remote]
    .filter((x) => !seen.has(x.symbol) && seen.add(x.symbol))
    .slice(0, 12);
}

const list = (v, max) => {
  const a = [
    ...new Set(
      String(v ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (!a.length) throw new ApiError(400, 'Pass at least one symbol', 'symbol');
  if (a.length > max) throw new ApiError(400, `At most ${max} symbols at a time`, 'limit');
  return a;
};

export default [
  {
    path: '/api/quotes',
    handler: async ({ query }) => {
      const asked = list(query.symbols, 250);
      return {
        quotes: (await getQuotes(asked)).map((q, i) => ({ ...q, asked: asked[i] })),
        at: new Date().toISOString(),
      };
    },
  },
  { path: '/api/history', handler: ({ query }) => getHistory(query.symbol, query.range || '1Y') },
  {
    path: '/api/spark',
    handler: async ({ query }) => {
      const syms = list(query.symbols, 60),
        items = {};
      await pool(4, syms, async (s) => {
        try {
          items[s] = (await getHistory(s, query.range || '1M')).bars.map((b) => b.c);
        } catch (e) {
          if (e.code === 'notfound') items[s] = null; // really none. A failure is left out, so the page asks again
        }
      });
      return { items };
    },
  },
  {
    path: '/api/search',
    handler: async ({ query }) => ({ results: await search(String(query.q ?? '').slice(0, 40)) }),
  },
];
