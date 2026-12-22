// Pure maths for the CHART and COMPARE panels: no DOM, no network.
// Study inputs are arrays of numbers; null in an output means "not enough bars yet".
const MIN = 60e3,
  HOUR = 60 * MIN,
  DAY = 24 * HOUR,
  fin = Number.isFinite;
const blank = (n) => new Array(n).fill(null);
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;

export function sma(v, n) {
  const out = blank(v.length);
  let sum = 0;
  for (let i = 0; i < v.length; i++) {
    sum += v[i];
    if (i >= n) sum -= v[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}
/** Exponential average, seeded with the simple average of the first n values. Leading nulls are skipped. */
export function ema(v, n) {
  const out = blank(v.length),
    s = v.findIndex(fin),
    k = 2 / (n + 1);
  if (s < 0 || v.length - s < n) return out;
  let e = mean(v.slice(s, s + n));
  out[s + n - 1] = e;
  for (let i = s + n; i < v.length; i++) out[i] = e = v[i] * k + e * (1 - k);
  return out;
}
/** Wilder's RSI: plain averages over the first n changes, then smoothed by (previous * (n - 1) + change) / n */
export function rsi(v, n = 14) {
  const out = blank(v.length);
  let up = 0,
    dn = 0;
  for (let i = 1; i < v.length; i++) {
    const d = v[i] - v[i - 1],
      u = Math.max(d, 0),
      w = Math.max(-d, 0);
    if (i <= n) {
      up += u / n;
      dn += w / n;
    } else {
      up = (up * (n - 1) + u) / n;
      dn = (dn * (n - 1) + w) / n;
    }
    if (i >= n) out[i] = dn < 1e-12 ? (up < 1e-12 ? 50 : 100) : 100 - 100 / (1 + up / dn);
  }
  return out;
}
export function macd(v, fast = 12, slow = 26, sig = 9) {
  const a = ema(v, fast),
    b = ema(v, slow),
    line = v.map((_, i) => (a[i] == null || b[i] == null ? null : a[i] - b[i])),
    signal = ema(line, sig);
  return { line, signal, hist: line.map((x, i) => (signal[i] == null ? null : x - signal[i])) };
}
/** Bands k population standard deviations either side of the n-bar average */
export function bollinger(v, n = 20, k = 2) {
  const mid = sma(v, n),
    upper = blank(v.length),
    lower = blank(v.length);
  for (let i = n - 1; i < v.length; i++) {
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += (v[j] - mid[i]) ** 2;
    const d = k * Math.sqrt(s / n);
    upper[i] = mid[i] + d;
    lower[i] = mid[i] - d;
  }
  return { mid, upper, lower };
}
/** Average price weighted by volume, (high + low + close) / 3 per bar, restarting at each index in starts. Extended-hours bars are left out.
 *  skipAuction drops a bar that is bigger than the whole session before it: the feed repeats auction prints, which would yank the line. */
export function vwap(bars, starts = [0], { skipAuction = false } = {}) {
  const at = new Set(starts);
  let pv = 0,
    vol = 0,
    n = 0;
  return bars.map((b, i) => {
    if (at.has(i)) pv = vol = n = 0;
    if (b.x) return null;
    if (!(skipAuction && n >= 20 && b.v > vol)) {
      pv += ((b.h + b.l + b.c) / 3) * b.v;
      vol += b.v;
    }
    n++;
    return vol > 0 ? pv / vol : null;
  });
}

/** Change from each value to the next as a fraction: 0.01 is +1% */
export const returns = (v) => v.slice(1).map((x, i) => x / v[i] - 1);
/** Sample standard deviation of returns, scaled to a year, in percent */
export function volatility(rets, perYear = 252) {
  if (rets.length < 2) return null;
  const m = mean(rets);
  return Math.sqrt((rets.reduce((s, r) => s + (r - m) ** 2, 0) / (rets.length - 1)) * perYear) * 100;
}
/** Daily results in a year for a list of close dates (ms): 252 for weekday markets, 365 for ones that never close, and the count
 *  actually seen for those in between, such as currency feeds with a few Sunday bars. */
export function perYear(t) {
  const share = t.reduce((n, x) => n + [0, 6].includes(new Date(x).getUTCDay()), 0) / (t.length || 1),
    days = (t.at(-1) - t[0]) / DAY;
  return share === 0 ? 252 : share > 0.25 ? 365 : days >= 180 ? Math.round((t.length - 1) / (days / 365.25)) : 260;
}
/** Largest fall from a running high, in percent (0 or negative), with the indexes of the high and the low */
export function drawdown(v) {
  let top = 0,
    worst = 0,
    from = 0,
    to = 0;
  if (!v.length) return null;
  for (let i = 1; i < v.length; i++) {
    if (v[i] > v[top]) top = i;
    const d = v[i] / v[top] - 1;
    if (d < worst) {
      worst = d;
      from = top;
      to = i;
    }
  }
  return { worst: worst * 100, from, to };
}
/** Pearson correlation; null when there are under three pairs or a series does not move */
export function correlation(a, b) {
  const n = Math.min(a.length, b.length);
  if (n < 3) return null;
  a = a.slice(0, n);
  b = b.slice(0, n);
  const ma = mean(a),
    mb = mean(b);
  let ab = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma,
      y = b[i] - mb;
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  return aa < 1e-20 || bb < 1e-20 ? null : Math.max(-1, Math.min(1, ab / Math.sqrt(aa * bb)));
}
/** Keep only the dates every series has. lists: [[{ t, c }]] -> { t: [...], c: [[closes of series 0], ...] } */
export function align(lists) {
  const maps = lists.map((l) => new Map(l.map((b) => [b.t, b.c]))),
    t = !maps.length ? [] : [...maps[0].keys()].filter((x) => maps.every((m) => fin(m.get(x)))).sort((a, b) => a - b);
  return { t, c: maps.map((m) => t.map((x) => m.get(x))) };
}

// ---------- shaping bars: { t, o, h, l, c, v, x? }, oldest first ----------
/** The feed writes 0 or a number like -9999401 where it has no open, high or low. Those fields get a stand-in that draws harmlessly,
 *  and `no` lists them ("ohl") so they are shown as missing. Yields can really be zero, so zeroOk keeps those. */
export function mend(bars, zeroOk = false) {
  const has = (v) => fin(v) && v > -9e5 && (zeroOk || v !== 0);
  return bars
    .filter((b) => has(b.c))
    .map((b) => {
      if (has(b.o) && has(b.h) && has(b.l))
        return b.no || (b.h >= Math.max(b.o, b.c) && b.l <= Math.min(b.o, b.c))
          ? b
          : { ...b, h: Math.max(b.o, b.h, b.c), l: Math.min(b.o, b.l, b.c) };
      const o = has(b.o) ? b.o : b.c;
      return {
        ...b,
        o,
        h: has(b.h) ? b.h : Math.max(o, b.c),
        l: has(b.l) ? b.l : Math.min(o, b.c),
        no: ['o', 'h', 'l'].filter((k) => !has(b[k])).join(''),
      };
    });
}
/** Fold a later bar into p. A high or low is only known when every part has one. */
function fold(p, b) {
  p.h = Math.max(p.h, b.h);
  p.l = Math.min(p.l, b.l);
  p.c = b.c;
  p.v += b.v;
  const no = ['h', 'l'].filter((k) => b.no?.includes(k) && !p.no?.includes(k)).join('');
  if (no) p.no = (p.no ?? '') + no;
  if (p.no?.includes('v') && !b.no?.includes('v')) p.no = p.no.replace('v', '');
}
/** Drop the feed's heartbeat bars (flat, repeating the last price, almost no volume, outside trading) and count a bar that straddles the open as regular hours. */
export function clean(bars, step) {
  const out = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i],
      p = out.at(-1),
      next = bars[i + 1];
    if (p && b.h === b.l && b.c === p.c && b.v <= 3 && (b.x || b.t - p.t > 15 * MIN)) continue;
    // 5-minute bars in the feed do not start on the hour. Opens fall on quarter hours, so if the first regular bar does not, the open is inside this one.
    if (b.x && next && !next.x && next.t - b.t <= step && next.t % (15 * MIN)) {
      const { x, ...rest } = b;
      out.push(rest);
    } else out.push(b);
  }
  return out;
}
/** Where each trading day begins -> { starts: [index], clock }. clock: the market runs round the clock, so days are a matter of time zone. */
export function sessions(bars, step) {
  if (!bars.length) return { starts: [], clock: false };
  const gap = (i) => bars[i].t - bars[i - 1].t,
    cut = (min) => bars.flatMap((b, i) => (!i || gap(i) >= min ? [i] : []));
  if (bars.some((b) => b.x) && bars.some((b) => !b.x))
    return {
      starts: bars.flatMap((b, i) => (!b.x && (!i || bars[i - 1].x || gap(i) >= 4 * HOUR) ? [i] : [])),
      clock: false,
    };
  const nights = cut(4 * HOUR),
    open = bars.at(-1).t - bars[0].t - nights.slice(1).reduce((s, i) => s + gap(i), 0);
  if (open / nights.length <= 20 * HOUR) return { starts: nights, clock: false };
  const breaks = cut(Math.max(45 * MIN, 3 * step)); // futures stop for about an hour a day; coins never do, so their day is UTC
  return {
    starts:
      breaks.length > nights.length
        ? breaks
        : bars.flatMap((b, i) => (!i || Math.floor(b.t / DAY) !== Math.floor(bars[i - 1].t / DAY) ? [i] : [])),
    clock: true,
  };
}
/** Index where the last n trading days begin, including that day's early trading */
export function lastDays(bars, n, { starts, clock }, step) {
  if (clock) {
    let left = n * DAY,
      i = bars.length - 1;
    while (i > 0) {
      const g = bars[i].t - bars[i - 1].t;
      if (g < 4 * HOUR) left -= g;
      if (left < 0) break;
      i--;
    }
    return i;
  }
  let i = starts.at(-n) ?? 0;
  while (i > 0 && bars[i - 1].x && bars[i].t - bars[i - 1].t < Math.max(45 * MIN, 3 * step)) i--;
  return i;
}
/** Merge intraday bars into clock-aligned buckets of size ms; regular and extended hours never mix. w (a running value) keeps its latest. */
export function group(bars, size) {
  const out = [];
  let key = null;
  for (const b of bars) {
    const k = Math.floor(b.t / size) * 2 + (b.x ? 1 : 0),
      p = out.at(-1);
    if (p && k === key) {
      fold(p, b);
      p.w = b.w ?? p.w;
    } else {
      out.push({ ...b });
      key = k;
    }
  }
  return out;
}
/** Intraday bars with a newer trade { price, t, x } applied: moves the last bar, or opens the next one, whose volume is not known yet */
export function withTrade(bars, trade, step) {
  const last = bars.at(-1);
  if (!last || !trade || !fin(trade.price) || !(trade.t >= last.t) || trade.t - last.t > 30 * MIN) return bars;
  const { price: c, x } = trade;
  if (trade.t < last.t + step)
    return [...bars.slice(0, -1), { ...last, c, h: Math.max(last.h, c), l: Math.min(last.l, c) }];
  return [
    ...bars,
    {
      t: last.t + Math.floor((trade.t - last.t) / step) * step,
      o: c,
      h: c,
      l: c,
      c,
      v: 0,
      no: 'v',
      ...(x ? { x: 1 } : {}),
    },
  ];
}
const near = (a, b) => fin(a) && fin(b) && Math.abs(a - b) <= Math.abs(b) * 1e-7;
/** Daily bars with the live quote applied: updates that day's bar, or adds the day when the history does not have it yet */
export function withQuote(bars, q) {
  const last = bars.at(-1);
  if (!last || !q || q.error || !fin(q.last) || !q.asOf) return bars;
  let day = Date.parse(String(q.asOf).slice(0, 10)); // the exchange's own calendar date
  // Futures reopen in the evening, still on the old date. A quote measured against the last bar's own close belongs to the day after it.
  if (q.type !== 'crypto' && day === last.t && near(q.prevClose, last.c) && !near(q.last, last.c))
    do day += DAY;
    while ([0, 6].includes(new Date(day).getUTCDay()));
  if (day === last.t)
    return [...bars.slice(0, -1), { ...last, c: q.last, h: Math.max(last.h, q.last), l: Math.min(last.l, q.last) }];
  if (!(day > last.t) || q.type === 'crypto' || ![q.open, q.high, q.low].every(fin)) return bars; // a coin quote covers 24 hours, not a calendar day
  return [
    ...bars,
    {
      t: day,
      o: q.open,
      h: Math.max(q.high, q.last),
      l: Math.min(q.low, q.last),
      c: q.last,
      v: last.v ? (q.volume ?? 0) : 0,
    },
  ];
}
/** Weekly or quarterly bars with the latest periods rebuilt from daily bars, because the feed leaves out the current one */
export function rebuild(bars, daily, interval) {
  const last = bars.at(-1),
    W = 7 * DAY,
    fresh = new Map();
  if (!last || !daily?.length) return bars;
  const start =
    interval === '1w'
      ? (t) => last.t + Math.floor((t - last.t) / W) * W
      : (t) => {
          const d = new Date(t);
          return Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3);
        };
  for (const b of daily) {
    const t = start(b.t),
      p = fresh.get(t);
    if (t < last.t) continue;
    if (p) fold(p, b);
    else fresh.set(t, { ...b, t });
  }
  return [...(fresh.has(last.t) ? bars.slice(0, -1) : bars), ...fresh.values()];
}
