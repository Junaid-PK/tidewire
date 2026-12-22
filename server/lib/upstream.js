// Every outbound request goes through here: host allowlist, timeout, per-host
// concurrency, back-off when a source says "slow down", and a cache that can
// serve the last good value (marked stale) when a source is failing.
const UA = 'Tidewire/0.1 (local personal terminal)';

const ALLOWED = new Set([
  'quote.cnbc.com',
  'ts-api.cnbc.com',
  'symlookup.cnbc.com',
  'search.cnbc.com',
  'api.exchange.coinbase.com',
  'api.coingecko.com',
  'www.deribit.com',
  'api.frankfurter.dev',
  'home.treasury.gov',
  'fred.stlouisfed.org',
  'api.bls.gov',
  'data.sec.gov',
  'nfs.faireconomy.media',
  'www.federalreserve.gov',
  'www.ecb.europa.eu',
  'feeds.bbci.co.uk',
  'feeds.content.dowjones.io',
]);

export class ApiError extends Error {
  constructor(status, message, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const PER_HOST = 4;
const hosts = new Map();
const hostState = (h) => {
  if (!hosts.has(h)) hosts.set(h, { active: 0, queue: [], holdUntil: 0 });
  return hosts.get(h);
};
async function acquire(st) {
  if (st.active < PER_HOST) {
    st.active++;
    return;
  }
  await new Promise((r) => st.queue.push(r)); // the slot is handed over by release()
}
function release(st) {
  const next = st.queue.shift();
  if (next) next();
  else st.active--;
}

export async function getText(url, { timeout = 12000, headers = {}, maxBytes = 12e6 } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !ALLOWED.has(u.hostname))
    throw new ApiError(500, `Host not allowed: ${u.hostname}`, 'host');
  const st = hostState(u.hostname);
  const held = st.holdUntil - Date.now();
  if (held > 0)
    throw new ApiError(503, `${u.hostname} asked us to slow down. Retrying in ${Math.ceil(held / 1000)}s.`, 'rate');
  await acquire(st);
  try {
    let res;
    try {
      res = await fetch(u, {
        headers: { 'user-agent': UA, accept: '*/*', ...headers },
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      throw new ApiError(
        504,
        e.name === 'TimeoutError'
          ? `${u.hostname} did not answer within ${timeout / 1000}s`
          : `Could not reach ${u.hostname}`,
        'network',
      );
    }
    if (!ALLOWED.has(new URL(res.url).hostname))
      throw new ApiError(502, `${u.hostname} redirected somewhere unexpected`, 'redirect');
    if (res.status === 429 || res.status === 503) {
      const ra = Number(res.headers.get('retry-after'));
      st.holdUntil = Date.now() + Math.min(600, ra > 0 ? ra : 60) * 1000;
      throw new ApiError(503, `${u.hostname} is rate limiting requests`, 'rate');
    }
    if (res.status === 404) throw new ApiError(404, 'Not found at the source', 'notfound');
    if (!res.ok) throw new ApiError(502, `${u.hostname} answered ${res.status}`, 'upstream');
    const parts = [];
    let size = 0;
    try {
      for await (const part of res.body ?? []) {
        size += part.length;
        if (size > maxBytes) break;
        parts.push(part);
      }
    } catch {
      throw new ApiError(504, `${u.hostname} stopped answering partway`, 'network');
    }
    if (size > maxBytes) throw new ApiError(502, `${u.hostname} sent too much data`, 'size');
    return new TextDecoder().decode(Buffer.concat(parts));
  } finally {
    release(st);
  }
}

export async function getJSON(url, opts) {
  const text = await getText(url, { ...opts, headers: { accept: 'application/json', ...opts?.headers } });
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(502, `${new URL(url).hostname} sent something that is not JSON`, 'parse');
  }
}

const cache = new Map();
const MAX_ENTRIES = 800;

/** cached(key, ttlMs, loader) -> { value, at, stale, error? }. Concurrent callers share one load. ttlMs may be a function of the value.
 *  If the loader fails and an older value is under staleMs old, that value comes back with stale: true. */
export async function cached(key, ttlMs, loader, { staleMs = 6 * 3600e3 } = {}) {
  let e = cache.get(key);
  const now = Date.now();
  if (e?.has && now - e.at < (typeof ttlMs === 'function' ? ttlMs(e.value) : ttlMs)) {
    cache.delete(key);
    cache.set(key, e);
    return { value: e.value, at: e.at, stale: false };
  }
  if (!e) {
    e = { has: false, at: 0, value: undefined, pending: null };
    cache.set(key, e);
  }
  if (!e.pending) {
    e.pending = Promise.resolve()
      .then(loader)
      .then((value) => {
        e.value = value;
        e.at = Date.now();
        e.has = true;
      })
      .finally(() => {
        e.pending = null;
      });
  }
  try {
    await e.pending;
  } catch (err) {
    if (e.has && Date.now() - e.at < staleMs) return { value: e.value, at: e.at, stale: true, error: err.message };
    if (!e.has) cache.delete(key);
    throw err;
  }
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return { value: e.value, at: e.at, stale: false };
}

/** Run fn over items with at most `limit` in flight. Results keep order; a failure becomes { error }. */
export async function pool(limit, items, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        try {
          out[k] = await fn(items[k], k);
        } catch (error) {
          out[k] = { error };
        }
      }
    }),
  );
  return out;
}
