const DASH = '–';
const nf = new Map();
const N = (min, max) => {
  const k = `${min}/${max}`;
  if (!nf.has(k)) nf.set(k, new Intl.NumberFormat('en-US', { minimumFractionDigits: min, maximumFractionDigits: max }));
  return nf.get(k);
};
const ok = (v) => typeof v === 'number' && Number.isFinite(v);
const neg = (s) => s.replace('-', '\u2212');

/** Sensible decimals for a price: 4 for FX, more for tiny coins, 2 for the rest */
export function decimals(v, type) {
  const a = Math.abs(v);
  if (type === 'bond') return 3;
  if (type === 'fx') return a >= 20 ? 2 : 4;
  return a === 0 || a >= 1 ? 2 : a >= 0.01 ? 4 : 8;
}
export const fixed = (v, d = 2) => (ok(v) ? neg(N(d, d).format(v)) : DASH);
export const price = (v, type) => (ok(v) ? fixed(v, decimals(v, type)) + (type === 'bond' ? '%' : '') : DASH);
export const signed = (v, d = 2) => {
  if (!ok(v)) return DASH;
  const r = Math.abs(v) < 0.5 / 10 ** d ? 0 : v;
  return (r > 0 ? '+' : '') + fixed(r, d);
};
export const pct = (v, d = 2) => (ok(v) ? `${signed(v, d)}%` : DASH); // change: +1.26%
export const ratio = (v, d = 1) => (ok(v) ? `${fixed(v, d)}%` : DASH); // level: 24.9%
export const bp = (v, d = 1) => (ok(v) ? `${signed(v, d)} bp` : DASH);
export const int = (v) => (ok(v) ? neg(N(0, 0).format(v)) : DASH);
export function big(v, d = 2) {
  if (!ok(v)) return DASH;
  const a = Math.abs(v);
  for (const [m, u] of [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ])
    if (a >= m) return fixed(v / m, d) + u;
  return fixed(v, a < 10 ? d : 0);
}
/** Change of a quote: bonds move in basis points, everything else in price */
export const change = (q) =>
  q?.type === 'bond'
    ? bp(ok(q.change) ? q.change * 100 : null)
    : signed(q?.change, ok(q?.last) ? decimals(q.last, q.type) : 2);
/** The one-number move of a quote: percent, or basis points for bonds */
export const move = (q) => (q?.type === 'bond' ? change(q) : pct(q?.changePct));
export const dir = (v) => (!ok(v) || v === 0 ? 'flat' : v > 0 ? 'up' : 'down');
export const arrow = (v) => ({ up: '▲', down: '▼', flat: '·' })[dir(v)];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const dt = (o) => new Intl.DateTimeFormat('en-GB', o);
const D1 = dt({ day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
  D2 = dt({ day: 'numeric', month: 'short', timeZone: 'UTC' });
const L1 = dt({ day: 'numeric', month: 'short', year: 'numeric' }),
  L2 = dt({ day: 'numeric', month: 'short' });
const T1 = dt({ hour: '2-digit', minute: '2-digit', hour12: false }),
  T2 = dt({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
/** Calendar dates ("2026-12-21", or ms at UTC midnight with utc=true) never shift with the viewer's timezone */
export const date = (v, { short = false, utc = DATE_ONLY.test(v) } = {}) => {
  const d = new Date(v);
  return isNaN(d) ? DASH : (utc ? (short ? D2 : D1) : short ? L2 : L1).format(d);
};
export const time = (v, { seconds = false } = {}) => {
  const d = new Date(v);
  return isNaN(d) ? DASH : (seconds ? T2 : T1).format(d);
};
export function asOf(v) {
  if (!v) return DASH;
  if (DATE_ONLY.test(v)) return `close ${date(v, { short: true })}`;
  const d = new Date(v);
  return isNaN(d)
    ? DASH
    : Date.now() - d < 18 * 3600e3
      ? time(d, { seconds: true })
      : `${date(d, { short: true })} ${time(d)}`;
}
export function ago(v) {
  const m = Math.round((Date.now() - new Date(v)) / 60e3);
  return !Number.isFinite(m)
    ? DASH
    : m < 1
      ? 'now'
      : m < 60
        ? `${m}m`
        : m < 1440
          ? `${Math.floor(m / 60)}h`
          : `${Math.floor(m / 1440)}d`;
}
export { DASH };
