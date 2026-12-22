export async function api(path, params = {}, { signal } = {}) {
  const u = new URL(`/api/${path}`, location.origin);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, Array.isArray(v) ? v.join(',') : v);
  let res;
  try {
    res = await fetch(u, { signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('The Tidewire server is not answering. Is it still running?');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const e = new Error(body?.error?.message ?? `Request failed (${res.status})`);
    e.code = body?.error?.code;
    e.status = res.status;
    throw e;
  }
  return body;
}

import { SYM } from './commands.js';
// One shared poller for every panel's quotes, so ten panels watching AAPL cost one request.
const subs = new Set(),
  last = new Map();
let timer = null,
  busy = false,
  again = false;
export const POLL_MS = 8000;
/** The last good quote for a symbol some panel has shown, if any */
export const known = (symbol) => last.get(symbol) ?? null;
async function tick() {
  clearTimeout(timer);
  timer = null;
  if (busy) {
    again = true;
    return;
  }
  const every = [...new Set([...subs].flatMap((x) => x.symbols))],
    all = every.filter((k) => SYM.test(k.toUpperCase()));
  if (!every.length) return;
  if (document.hidden) return;
  busy = true;
  try {
    const got = new Map(
      every.filter((k) => !all.includes(k)).map((k) => [k, { symbol: k, error: 'Not a valid symbol' }]),
    );
    for (let i = 0; i < all.length; i += 200)
      for (const q of (await api('quotes', { symbols: all.slice(i, i + 200) })).quotes) got.set(q.asked, q); // matched by name, never by position
    for (const [k, q] of got) if (q && !q.error) last.set(k, q);
    for (const x of subs) deliver(x, got);
  } catch (e) {
    for (const x of subs) x.onError?.(e);
  } finally {
    busy = false;
    if (again) {
      again = false;
      tick();
    } else if (subs.size) timer = setTimeout(tick, POLL_MS);
  }
}
function deliver(x, got) {
  const m = new Map();
  for (const k of x.symbols) if (got.has(k)) m.set(k, got.get(k));
  if (m.size)
    try {
      x.cb(m);
    } catch (e) {
      console.error(e);
    }
}
/** watchQuotes(["AAPL"], (map) => ..., onError) -> { set(symbols), stop() }. map: symbol as you passed it -> quote (may hold .error) */
export function watchQuotes(symbols, cb, onError) {
  const x = { symbols: [...new Set(symbols)], cb, onError };
  subs.add(x);
  const prime = () => {
    const m = new Map(x.symbols.filter((k) => last.has(k)).map((k) => [k, last.get(k)]));
    if (m.size) queueMicrotask(() => subs.has(x) && deliver(x, m));
  };
  const kick = () => {
    clearTimeout(timer);
    timer = setTimeout(tick, 30);
  };
  prime();
  kick();
  return {
    set(next) {
      x.symbols = [...new Set(next)];
      prime();
      kick();
    },
    stop() {
      subs.delete(x);
    },
  };
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) tick();
});
