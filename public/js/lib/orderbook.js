// Order book and trade tape for one Coinbase product, fed with raw feed messages. No socket, clock or DOM in here.
const MAX_TRADES = 200;

/** One side of the book. Keys are price × sign in ascending order, so the best level is always the last one and
 *  almost every insert and delete happens near the end of the arrays, where it is cheap. */
class Side {
  constructor(sign, max) {
    this.sign = sign;
    this.max = max;
    this.clear();
  }
  clear() {
    this.k = [];
    this.q = [];
    this.floor = -Infinity;
  }
  find(k) {
    let a = 0,
      b = this.k.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (this.k[m] < k) a = m + 1;
      else b = m;
    }
    return a;
  }
  set(price, size) {
    const k = price * this.sign;
    if (!(price > 0) || !(size >= 0) || k < this.floor) return;
    const i = this.find(k),
      hit = this.k[i] === k;
    if (size === 0) {
      if (hit) {
        this.k.splice(i, 1);
        this.q.splice(i, 1);
      }
    } else if (hit) this.q[i] = size;
    else {
      this.k.splice(i, 0, k);
      this.q.splice(i, 0, size);
      if (this.k.length > this.max) this.trim();
    }
  }
  /** Forget the levels furthest from the market. The book is complete only down to `floor`, so later updates beyond it are ignored. */
  trim() {
    const n = this.k.length - Math.floor(this.max * 0.8);
    this.k.splice(0, n);
    this.q.splice(0, n);
    this.floor = this.k[0];
  }
  load(levels) {
    this.clear();
    const m = new Map();
    for (const [p, z] of levels ?? []) {
      const price = Number(p),
        size = Number(z);
      if (price > 0 && size > 0) m.set(price * this.sign, size);
    }
    this.k = [...m.keys()].sort((a, b) => a - b);
    this.q = this.k.map((k) => m.get(k));
    if (this.k.length > this.max) this.trim();
  }
  get best() {
    return this.k.length ? this.k.at(-1) * this.sign : null;
  }
}
const places = (s) => {
  const i = String(s).indexOf('.');
  return i < 0 ? 0 : String(s).length - i - 1;
};

export class OrderBook {
  constructor(product, { maxLevels = 60000 } = {}) {
    this.product = product;
    this.bids = new Side(1, maxLevels);
    this.asks = new Side(-1, maxLevels);
    this.trades = [];
    this.lastId = null;
    this.reset();
  }
  /** Forget the book but keep the tape: after a reconnect the first trade shows how many were missed */
  reset() {
    this.bids.clear();
    this.asks.clear();
    this.ready = false;
    this.decimals = 2;
  }
  /** Feed one message in. Returns what changed: 'book', 'trade' or null */
  apply(m) {
    if (!m || m.product_id !== this.product) return null;
    if (m.type === 'snapshot') {
      this.bids.load(m.bids);
      this.asks.load(m.asks);
      this.ready = true;
      this.decimals = 0;
      for (const [p] of [...(m.bids ?? []).slice(0, 200), ...(m.asks ?? []).slice(0, 200)])
        this.decimals = Math.max(this.decimals, places(p));
      return 'book';
    }
    if (m.type === 'l2update') {
      if (!this.ready) return null; // an update means nothing before its snapshot
      for (const [side, p, z] of m.changes ?? []) (side === 'buy' ? this.bids : this.asks).set(Number(p), Number(z));
      return 'book';
    }
    if (m.type === 'match' || m.type === 'last_match') {
      const id = m.trade_id,
        price = Number(m.price),
        size = Number(m.size);
      if (!(price > 0) || !(size > 0) || (this.lastId != null && id <= this.lastId)) return null;
      // Coinbase reports the maker's side. A resting sell order that trades was hit by a buyer, so the taker's side is the opposite.
      this.trades.unshift({
        id,
        price,
        size,
        side: m.side === 'sell' ? 'buy' : 'sell',
        time: m.time,
        missed: this.lastId == null ? 0 : id - this.lastId - 1,
      });
      this.lastId = id;
      if (this.trades.length > MAX_TRADES) this.trades.length = MAX_TRADES;
      return 'trade';
    }
    return null;
  }
  get bid() {
    return this.bids.best;
  }
  get ask() {
    return this.asks.best;
  }
  get mid() {
    return this.bid == null || this.ask == null ? null : +((this.bid + this.ask) / 2).toFixed(this.decimals + 1);
  }
  get spread() {
    return this.bid == null || this.ask == null ? null : +(this.ask - this.bid).toFixed(this.decimals);
  }
  get spreadBp() {
    return this.mid ? (this.spread / this.mid) * 1e4 : null;
  }
  /** Bid at or above ask cannot last in a correct book */
  get crossed() {
    return this.spread != null && this.spread <= 0;
  }
  /** Best `rows` price groups as [{ price, size, total }], best first. Bids round down and asks round up, so a group never looks better than what is in it. */
  levels(side, step, rows) {
    const s = this[side],
      scale = 10 ** this.decimals,
      unit = Math.max(1, Math.round(step * scale)),
      round = side === 'bids' ? Math.floor : Math.ceil,
      out = [];
    let last = null,
      total = 0;
    for (let i = s.k.length - 1; i >= 0; i--) {
      const g = round(Math.round(s.k[i] * s.sign * scale) / unit); // whole ticks, so 45341.01 / 0.01 cannot land one group off
      if (g !== last) {
        if (out.length === rows) break;
        out.push({ price: +((g * unit) / scale).toFixed(this.decimals), size: 0, total: 0 });
        last = g;
      }
      total += s.q[i];
      const o = out.at(-1);
      o.size += s.q[i];
      o.total = total;
    }
    return out;
  }
  /** Cumulative size at n evenly spaced prices from mid out to `pct` percent away: [[price, size], ...], nearest first */
  depth(side, pct, n = 80) {
    const s = this[side],
      mid = this.mid,
      out = [];
    if (mid == null) return out;
    let i = s.k.length - 1,
      total = 0;
    for (let j = 0; j <= n; j++) {
      const edge = mid * (1 - (s.sign * pct * j) / (100 * n));
      while (i >= 0 && s.k[i] >= edge * s.sign) total += s.q[i--];
      out.push([edge, total]);
    }
    return out;
  }
}

/** Price groupings that suit the price: the tick, then 1-2-5 steps from about 0.1 bp to 50 bp of it */
export function groupSteps(mid, decimals) {
  const tick = 10 ** -decimals,
    out = [tick],
    hi = Math.max(mid * 5e-3, tick * 5) * 1.0001;
  for (let e = Math.max(-decimals, Math.floor(Math.log10(mid * 1e-5))); 10 ** e <= hi; e++)
    for (const m of [1, 2, 5]) {
      const v = +(m * 10 ** e).toPrecision(6);
      if (v > tick * 1.0001 && v >= mid * 1e-5 && v <= hi) out.push(v);
    }
  return out.map((v) => +v.toPrecision(6));
}
/** Start near one basis point per row */
export const defaultStep = (steps, mid) => steps.find((v) => v >= mid * 1e-4) ?? steps.at(-1);
/** Seconds before reconnect attempt n (1, 2, 3...): 1, 2, 4, 8, 16, then 30 */
export const backoff = (n) => Math.min(30, 2 ** Math.max(0, n - 1));
