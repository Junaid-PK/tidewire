// Black-Scholes-Merton for European options. Rates, yields and volatility are decimals (0.05 = 5%), time is in years.
const poly = (c, x) => c.reduce((a, k) => a * x + k);
const NUM = [
  3.52624965998911e-2, 0.700383064443688, 6.37396220353165, 33.912866078383, 112.079291497871, 221.213596169931,
  220.206867912376,
];
const DEN = [
  8.83883476483184e-2, 1.75566716318264, 16.064177579207, 86.7807322029461, 296.564248779674, 637.333633378831,
  793.826512519948, 440.413735824752,
];
/** Cumulative normal (Hart 1968, as given by West 2005). Accurate in the far tails, which implied volatility needs. */
export function cdf(x) {
  const a = Math.abs(x);
  if (a > 37) return x > 0 ? 1 : 0;
  const e = Math.exp((-a * a) / 2),
    tail =
      a < 7.07106781186547
        ? (e * poly(NUM, a)) / poly(DEN, a)
        : e / (a + 1 / (a + 2 / (a + 3 / (a + 4 / (a + 0.65))))) / 2.506628274631;
  return x > 0 ? 1 - tail : tail;
}
const pdf = (x) => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);

/** -> { price, delta, gamma, theta (per calendar day), vega (per volatility point), rho (per rate point) }, or null when an input is unusable */
export function blackScholes({ call = true, S, K, T, r = 0, q = 0, v }) {
  if (![S, K, T, r, q, v].every(Number.isFinite) || S <= 0 || K <= 0 || T < 0 || v < 0) return null;
  const w = call ? 1 : -1,
    s = S * Math.exp(-q * T),
    k = K * Math.exp(-r * T),
    sd = v * Math.sqrt(T);
  if (sd === 0) {
    // no uncertainty left: worth its discounted payoff
    const on = w * (s - k) > 0 ? w : 0;
    return {
      price: on * (s - k),
      delta: on * Math.exp(-q * T),
      gamma: 0,
      theta: (on * (q * s - r * k)) / 365,
      vega: 0,
      rho: (on * T * k) / 100,
    };
  }
  const d1 = (Math.log(S / K) + (r - q) * T) / sd + sd / 2,
    d2 = d1 - sd,
    n1 = cdf(w * d1),
    n2 = cdf(w * d2),
    p = pdf(d1);
  return {
    price: Math.max(0, w * (s * n1 - k * n2)),
    delta: w * Math.exp(-q * T) * n1,
    gamma: (Math.exp(-q * T) * p) / (S * sd),
    theta: ((-s * p * v) / (2 * Math.sqrt(T)) + w * (q * s * n1 - r * k * n2)) / 365,
    vega: (s * p * Math.sqrt(T)) / 100,
    rho: (w * T * k * n2) / 100,
  };
}
/** Spot price at expiry where the buyer gets the premium back */
export const breakEven = ({ call = true, K, price }) => (call ? K + price : K - price);

/** Volatility that gives this price -> { vol }, or { error: 'input' | 'low' | 'high' | 'flat', bound? } */
export function impliedVol({ call = true, S, K, T, r = 0, q = 0, price }) {
  if (![S, K, T, r, q, price].every(Number.isFinite) || S <= 0 || K <= 0 || T <= 0 || price < 0)
    return { error: 'input' };
  const s = S * Math.exp(-q * T),
    k = K * Math.exp(-r * T),
    floor = Math.max(0, call ? s - k : k - s),
    top = call ? s : k,
    eps = Math.max(s, k) * 1e-12;
  if (price < floor - eps) return { error: 'low', bound: floor };
  if (price >= top) return { error: 'high', bound: top };
  // Solve on whichever of the call and put is out of the money: put-call parity gives it the same time value without the large intrinsic part.
  const time = price - floor;
  if (time <= (floor ? eps : 0)) return { error: 'flat' };
  const at = (v) => blackScholes({ call: s <= k, S, K, T, r, q, v }).price;
  let lo = 0,
    hi = 0.5;
  while (at(hi) < time) {
    lo = hi;
    hi *= 2;
    if (hi > 1000) return { error: 'high', bound: top };
  }
  for (let i = 0; i < 100 && hi - lo > 1e-12; i++) {
    const m = (lo + hi) / 2;
    if (at(m) < time) lo = m;
    else hi = m;
  }
  return { vol: (lo + hi) / 2 };
}
