import { createHash } from 'node:crypto';
import { ApiError, cached, getJSON, getText } from '../lib/upstream.js';

const cnbc = (id) => `https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=${id}`;
const mw = (id) => `https://feeds.content.dowjones.io/public/rss/${id}`;
// Order matters: when two feeds carry the same story, the link and headline come from the earlier one.
export const FEEDS = [
  { id: 'cnbc-top', source: 'CNBC', section: 'Top news', url: cnbc(100003114) },
  { id: 'cnbc-investing', source: 'CNBC', section: 'Investing', url: cnbc(15839069) },
  { id: 'cnbc-economy', source: 'CNBC', section: 'Economy', url: cnbc(20910258) },
  { id: 'cnbc-tech', source: 'CNBC', section: 'Technology', url: cnbc(19854910) },
  { id: 'cnbc-energy', source: 'CNBC', section: 'Energy', url: cnbc(19836768) },
  { id: 'cnbc-finance', source: 'CNBC', section: 'Finance', url: cnbc(10000664) },
  { id: 'mw-top', source: 'MarketWatch', section: 'Top stories', url: mw('mw_topstories') },
  { id: 'mw-bulletins', source: 'MarketWatch', section: 'Bulletins', url: mw('mw_bulletins') },
  { id: 'bbc', source: 'BBC', section: 'Business', url: 'https://feeds.bbci.co.uk/news/business/rss.xml' },
  {
    id: 'fed',
    source: 'Federal Reserve',
    section: 'Press releases',
    url: 'https://www.federalreserve.gov/feeds/press_all.xml',
    ttl: 5 * 60e3,
  },
  // The ECB stamps items that only have a date with midnight UTC.
  {
    id: 'ecb',
    source: 'ECB',
    section: 'Press releases and speeches',
    url: 'https://www.ecb.europa.eu/rss/press.html',
    ttl: 5 * 60e3,
    midnightIsDate: true,
  },
];
const TTL = 110e3,
  WAIT = 3000,
  MAX_BYTES = 2e6,
  MAX_ITEMS = 100,
  MAX_OUT = 400;

// ---------- text ----------
const NAMED = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  sbquo: '‚',
  bdquo: '„',
  laquo: '«',
  raquo: '»',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  bull: '•',
  middot: '·',
  pound: '£',
  euro: '€',
  yen: '¥',
  cent: '¢',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  times: '×',
  shy: '',
  zwnj: '',
  zwj: '',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  aacute: 'á',
  agrave: 'à',
  acirc: 'â',
  atilde: 'ã',
  auml: 'ä',
  aring: 'å',
  ccedil: 'ç',
  iacute: 'í',
  ntilde: 'ñ',
  oacute: 'ó',
  ocirc: 'ô',
  ouml: 'ö',
  oslash: 'ø',
  uacute: 'ú',
  uuml: 'ü',
  szlig: 'ß',
  Eacute: 'É',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
};
const W1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ'; // what browsers show for &#128; to &#159;
export function decode(t) {
  return t.replace(/&(?:#x([0-9a-f]{1,8})|#(\d{1,9})|([a-z][a-z0-9]{1,9}));/gi, (all, hex, dec, name) => {
    if (name) return Object.hasOwn(NAMED, name) ? NAMED[name] : all;
    const n = hex ? parseInt(hex, 16) : Number(dec);
    if (n >= 128 && n < 160) return W1252[n - 128];
    return n === 0 || n > 0x10ffff || (n >= 0xd800 && n < 0xe000) ? '' : String.fromCodePoint(n);
  });
}
/** Feed text to one plain line: HTML entities decoded, tags dropped, control and direction-override characters removed */
export function clean(t, max = 400) {
  const s = decode(t.slice(0, 5000))
    .replace(/<\/?[a-z][^<>]{0,300}>/gi, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}
export function safeUrl(v) {
  let u;
  try {
    u = new URL(String(v ?? '').trim());
  } catch {
    return null;
  }
  return /^https?:$/.test(u.protocol) && !u.username && !u.password && u.href.length <= 2000 ? u.href : null;
}

// ---------- dates ----------
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ZONES = {
  z: 0,
  ut: 0,
  utc: 0,
  gmt: 0,
  wet: 0,
  bst: 60,
  ist: null,
  cet: 60,
  cest: 120,
  eet: 120,
  eest: 180,
  est: -300,
  edt: -240,
  et: null,
  cst: -360,
  cdt: -300,
  mst: -420,
  mdt: -360,
  pst: -480,
  pdt: -420,
  jst: 540,
};
/** RSS and Atom dates -> { ms, dateOnly } or null. An unreadable or ambiguous zone gives null rather than a wrong time. */
export function parseDate(v) {
  const t = String(v ?? '')
    .trim()
    .slice(0, 64);
  let y, mo, d, rest, m;
  if ((m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](.+))?$/i.exec(t))) {
    [y, mo, d, rest] = [+m[1], +m[2] - 1, +m[3], m[4]];
  } else if (
    (m = /^(?:[a-z]{3,9}\.?,? )?(\d{1,2})[ -]([a-z]{3})[a-z]{0,6}\.?,?[ -](\d{4}|\d{2})(?: (.+))?$/i.exec(
      t.replace(/\s+/g, ' '),
    ))
  ) {
    [d, mo, y, rest] = [+m[1], MONTHS.indexOf(m[2].toLowerCase()), +m[3], m[4]];
    if (m[3].length === 2) y += y < 70 ? 2000 : 1900;
  } else return null;
  let h = 0,
    mi = 0,
    s = 0,
    off = 0;
  const dateOnly = !rest;
  if (rest) {
    m = /^(\d{1,2}):(\d\d)(?::(\d\d)(?:[.,]\d{1,9})?)? ?(?:([+-])(\d\d):?(\d\d)|([a-z]{1,4}))?$/i.exec(rest.trim());
    if (!m) return null;
    [h, mi, s] = [+m[1], +m[2], Math.min(+(m[3] ?? 0), 59)];
    if (m[4]) off = (m[4] === '-' ? -1 : 1) * (+m[5] * 60 + +m[6]);
    else if (m[7]) off = ZONES[m[7].toLowerCase()] ?? null; // no zone at all: read as UTC
    if (off == null || h > 23 || mi > 59 || Math.abs(off) > 14 * 60) return null;
  }
  const day = new Date(Date.UTC(y, mo, d));
  if (day.getUTCMonth() !== mo || day.getUTCDate() !== d) return null;
  return { ms: day.getTime() + ((h * 60 + mi - off) * 60 + s) * 1000, dateOnly };
}

// ---------- RSS and Atom ----------
// A forward-only scanner. Each character is visited a fixed number of times, entities declared in a DOCTYPE are never
// expanded, and nothing is matched by a backtracking pattern, so a hostile feed cannot stall or balloon it.
function* tokens(x) {
  let i = 0;
  const upTo = (mark, from) => {
    const k = x.indexOf(mark, from);
    return k < 0 ? x.length : k;
  };
  while (i < x.length) {
    const lt = upTo('<', i);
    if (lt > i) yield { text: x.slice(i, lt) };
    if (lt >= x.length) return;
    if (x.startsWith('<![CDATA[', lt)) {
      const e = upTo(']]>', lt + 9);
      yield { text: x.slice(lt + 9, e), raw: true };
      i = e + 3;
    } else if (x.startsWith('<!--', lt)) i = upTo('-->', lt + 4) + 3;
    else if (x[lt + 1] === '?') i = upTo('?>', lt + 2) + 2;
    else if (x[lt + 1] === '!') {
      const gt = upTo('>', lt),
        sub = x.slice(lt, gt).includes('[');
      i = sub ? upTo(']>', lt) + 2 : gt + 1;
    } else if (x[lt + 1] === '/') {
      const gt = upTo('>', lt);
      yield { close: x.slice(lt + 2, gt).trim() };
      i = gt + 1;
    } else if (/[a-z_]/i.test(x[lt + 1] ?? '')) {
      let gt = lt + 1,
        q = '';
      for (; gt < x.length; gt++) {
        const c = x[gt];
        if (q) {
          if (c === q) q = '';
        } else if (c === '"' || c === "'") q = c;
        else if (c === '>') break;
      }
      const self = x[gt - 1] === '/',
        body = x.slice(lt + 1, self ? gt - 1 : gt);
      let n = 0;
      while (n < body.length && !/\s/.test(body[n])) n++;
      yield { open: body.slice(0, n), attrs: body.slice(n), self };
      i = gt + 1;
    } else {
      yield { text: '<' };
      i = lt + 1;
    }
  }
}
function attributes(s) {
  const out = {};
  let i = 0;
  const ws = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  while (i < s.length) {
    ws();
    const a = i;
    while (i < s.length && !/[\s=]/.test(s[i])) i++;
    const name = s.slice(a, i);
    ws();
    if (s[i] !== '=') {
      if (!name) i++;
      continue;
    }
    i++;
    ws();
    const q = s[i];
    if (q !== '"' && q !== "'") continue;
    const e = s.indexOf(q, i + 1);
    if (e < 0) break;
    if (name) out[name] = decode(s.slice(i + 1, e));
    i = e + 1;
  }
  return out;
}
const NS = {
  'http://www.w3.org/2005/Atom': 'atom',
  'http://purl.org/rss/1.0/': '',
  'http://purl.org/dc/elements/1.1/': 'dc',
};
/** Feed text -> [{ title, link, time: ms|null, dateOnly }]. Throws when the text is not a feed. */
export function parseFeed(xml, { max = MAX_ITEMS } = {}) {
  if (xml.length > MAX_BYTES) throw new ApiError(502, 'The feed is too large', 'size');
  const items = [],
    prefix = { atom: 'atom', dc: 'dc' },
    stack = [];
  let item = null,
    base = 0,
    field = null,
    isFeed = false;
  const name = (q) => {
    const k = q.indexOf(':');
    if (k < 0) return q.toLowerCase();
    const p = prefix[q.slice(0, k)] ?? '?',
      local = q.slice(k + 1).toLowerCase();
    return p === '' || p === 'atom' ? local : `${p}:${local}`;
  };
  const end = () => {
    const f = field;
    field = null;
    if (f && item && f.text.trim())
      (f.key === 'link' ? item.links : f.key === 'guid' ? item.guids : (item[f.key] ??= [])).push(f.text);
  };
  const finish = () => {
    end();
    const it = item;
    item = null;
    if (!it) return;
    const title = clean(it.title?.[0] ?? ''),
      link = [...it.links, ...it.guids].map((l) => safeUrl(decode(l))).find(Boolean);
    if (!title || !link) return;
    const when = parseDate(clean((it.pubdate ?? it.published ?? it['dc:date'] ?? it.updated ?? [''])[0], 64));
    items.push({ title, link, time: when?.ms ?? null, dateOnly: when?.dateOnly ?? false });
  };
  for (const t of tokens(xml)) {
    if (items.length >= max) break;
    if (t.text != null) {
      if (field && stack.length >= field.depth && field.text.length < 5000)
        field.text += t.raw ? t.text : decode(t.text);
      continue;
    }
    if (t.open) {
      const at = t.attrs.includes('=') ? attributes(t.attrs) : {};
      for (const [k, v] of Object.entries(at))
        if (k.startsWith('xmlns:')) prefix[k.slice(6)] = Object.hasOwn(NS, v) ? NS[v] : '?';
      const n = name(t.open);
      if (n === 'rss' || n === 'feed' || n === 'rdf' || /:rdf$/i.test(t.open)) isFeed = true;
      if (!isFeed && stack.length > 3) break;
      if ((n === 'item' || n === 'entry') && !t.self) {
        finish();
        item = { links: [], guids: [] };
        base = stack.length + 1;
      } else if (item && stack.length === base) {
        // direct children only, so <media:group><title> or an Atom <source> cannot pose as the story
        if (n === 'link' && at.href) {
          if (!at.rel || at.rel === 'alternate') item.links.push(at.href);
        } else if (!t.self && ['title', 'link', 'pubdate', 'published', 'updated', 'dc:date'].includes(n)) {
          end();
          field = { key: n, text: '', depth: stack.length + 1 };
        } else if (!t.self && n === 'guid' && at.isPermaLink !== 'false') {
          end();
          field = { key: 'guid', text: '', depth: stack.length + 1 };
        }
      }
      if (!t.self) {
        if (stack.length >= 60) throw new ApiError(502, 'The feed is nested too deeply', 'parse');
        stack.push(t.open);
      }
    } else if (t.close != null) {
      const k = stack.lastIndexOf(t.close);
      if (k < 0) continue;
      stack.length = k;
      if (field && k < field.depth) end();
      if (item && k < base) finish();
    }
  }
  finish();
  if (!isFeed) throw new ApiError(502, 'The source sent something that is not a feed', 'parse');
  return items;
}

// ---------- merging ----------
/** One address per story: tracking parameters, scheme, "www." and the fragment do not make it a different page */
export function linkKey(url) {
  const u = new URL(url);
  for (const k of [...u.searchParams.keys()])
    if (/^(utm_.*|at_.*|mod|cmpid|ocid|ns_.*|__source|partner|taid)$/i.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  return `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '')}${u.search}`;
}
const wordsOf = (t) =>
  t
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f'’‘]/g, '')
    .match(/[\p{L}\p{N}.%$€£]+/gu)
    ?.map((w) => w.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean) ?? [];
// Words that change what a headline says. "Fed cuts by 25" and "Fed cuts by 50" are different stories.
const decisive = (w) => /\p{N}/u.test(w) || /^(not|no|never|without|wont|isnt|doesnt|didnt|cant)$/.test(w);
/** Same words, or the same words plus a few extra. Never merges headlines that differ in a number, a "not" or a swapped word. */
export function sameHeadline(a, b) {
  const [s, l] = a.size <= b.size ? [a, b] : [b, a];
  if (s.size < 5 ? s.size !== l.size : s.size < l.size * 0.8) return false;
  for (const w of s) if (!l.has(w)) return false;
  for (const w of l) if (!s.has(w) && decisive(w)) return false;
  return s.size > 0;
}
const DAY = 864e5;
/** lists: [{ feed, items }] in feed order -> merged, deduplicated, newest first. Undated and future-dated items sink to the end. */
export function merge(lists, now = Date.now()) {
  const byLink = new Map(),
    out = [];
  for (const { feed, items } of lists)
    for (const it of items) {
      const ok = it.time != null && it.time <= now + 5 * 60e3; // a few minutes ahead is clock drift, more is a wrong date
      const time = ok ? it.time : null,
        dateOnly = ok && (it.dateOnly || !!(feed.midnightIsDate && it.time % DAY === 0)),
        key = linkKey(it.link),
        words = new Set(wordsOf(it.title));
      const near = (o) => o.time == null || time == null || Math.abs(o.time - time) < 2 * DAY; // "FOMC statement" comes back every few weeks
      const hit = byLink.get(key) ?? out.find((o) => near(o) && sameHeadline(o.words, words));
      if (hit) {
        byLink.set(key, hit);
        if (!hit.feeds.includes(feed.id)) hit.feeds.push(feed.id);
        if (time != null && (hit.time == null || time < hit.time)) {
          hit.time = time;
          hit.dateOnly = dateOnly;
        }
        continue;
      }
      const o = {
        id: createHash('sha1').update(key).digest('base64url').slice(0, 10),
        title: it.title,
        url: it.link,
        source: feed.source,
        feeds: [feed.id],
        time,
        dateOnly,
        words,
      };
      byLink.set(key, o);
      out.push(o);
    }
  return out
    .map((o, i) => [o, i])
    .sort(([a, i], [b, j]) => (b.time ?? -Infinity) - (a.time ?? -Infinity) || i - j)
    .slice(0, MAX_OUT)
    .map(([{ words, time, dateOnly, ...o }]) => ({
      ...o,
      time: time == null ? null : dateOnly ? new Date(time).toISOString().slice(0, 10) : new Date(time).toISOString(),
    }));
}

// ---------- the merged stream ----------
const lastGood = new Map();
const loadFeed = (f, text = getText) =>
  cached(
    `news:${f.id}`,
    f.ttl ?? TTL,
    async () => parseFeed(await text(f.url, { timeout: 10000, maxBytes: MAX_BYTES })),
    { staleMs: DAY },
  );
/** load is a parameter so tests can make feeds fail or hang */
export async function newsStream({
  feeds = FEEDS,
  load = loadFeed,
  wait = WAIT,
  now = Date.now(),
  last = lastGood,
} = {}) {
  const done = new Map(),
    loads = feeds.map((f) =>
      load(f).then(
        (c) => {
          last.set(f.id, c);
          done.set(f.id, c);
          return true;
        },
        (e) => {
          done.set(f.id, { failed: e.message });
          return false;
        },
      ),
    );
  let timer;
  await Promise.race([
    Promise.all(loads),
    new Promise((r) => {
      timer = setTimeout(r, wait);
    }),
  ]);
  clearTimeout(timer);
  // Slow feeds join a later answer, unless there is nothing at all to show yet: then wait for the first one that works.
  if (!feeds.some((f) => last.has(f.id)))
    await Promise.any(loads.map((p) => p.then((ok) => ok || Promise.reject()))).catch(() => {});
  const got = feeds.map((feed) => {
    const c = done.get(feed.id),
      use = c?.value ? c : last.get(feed.id);
    return {
      feed,
      items: use?.value ?? [],
      at: use?.at ?? null,
      state: !c ? 'slow' : c.failed || c.stale ? 'failed' : 'ok',
      error: c?.failed ?? c?.error ?? null,
    };
  });
  if (got.every((g) => g.state === 'failed' && !g.at))
    throw new ApiError(502, 'None of the news feeds answered. Check the connection and try again.', 'upstream');
  const fresh = got.filter((g) => g.state === 'ok').map((g) => g.at);
  return {
    items: merge(got, now),
    source: 'Public RSS feeds',
    stale: !fresh.length && got.every((g) => g.state !== 'slow'),
    asOf: fresh.length
      ? new Date(Math.min(...fresh)).toISOString()
      : got.some((g) => g.at)
        ? new Date(Math.max(...got.map((g) => g.at ?? 0))).toISOString()
        : null,
    feeds: got.map(({ feed, at, state, error, items }) => ({
      id: feed.id,
      source: feed.source,
      section: feed.section,
      state,
      error,
      count: items.length,
      at: at ? new Date(at).toISOString() : null,
    })),
  };
}

// ---------- calendar ----------
const CAL_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const HOME = {
  USD: ['United States', 'America/New_York'],
  CAD: ['Canada', 'America/Toronto'],
  EUR: ['Euro area', 'Europe/Berlin'],
  GBP: ['United Kingdom', 'Europe/London'],
  CHF: ['Switzerland', 'Europe/Zurich'],
  JPY: ['Japan', 'Asia/Tokyo'],
  CNY: ['China', 'Asia/Shanghai'],
  AUD: ['Australia', 'Australia/Sydney'],
  NZD: ['New Zealand', 'Pacific/Auckland'],
};
const IMPACT = { high: 'high', medium: 'medium', low: 'low', holiday: 'holiday' };
/** The feed gives holidays a placeholder time of day. It is a whole day in that country, so keep only that country's date. */
export function calendarItems(rows) {
  if (!Array.isArray(rows)) throw new ApiError(502, 'The calendar source sent something unexpected', 'parse');
  const text = (v) => clean(String(v ?? ''), 160) || null,
    seen = new Set(),
    items = [];
  for (const r of rows.slice(0, 1000)) {
    const title = text(r?.title),
      raw = String(r?.date ?? '');
    if (!title) continue;
    const at = /^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d)?(\.\d+)?(Z|[+-]\d\d:?\d\d))?$/.test(raw)
      ? new Date(raw)
      : new Date(NaN);
    if (isNaN(at)) continue;
    const currency = /^[a-z]{2,5}$/i.test(r.country ?? '') ? r.country.toUpperCase() : null,
      [country, zone] = HOME[currency] ?? [null, null],
      importance = IMPACT[String(r.impact).toLowerCase()] ?? null;
    const allDay = importance === 'holiday' || raw.length === 10,
      day = !allDay
        ? null
        : raw.length > 10 && zone
          ? new Intl.DateTimeFormat('en-CA', {
              timeZone: zone,
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            }).format(at)
          : raw.slice(0, 10);
    const time = allDay ? null : at.toISOString(),
      id = `${currency}|${time ?? day}|${title}`;
    if (seen.has(id)) continue;
    seen.add(id);
    // Items with no fixed time carry odd minutes such as 02:02, the same ones holidays get. Minute 1 is real (auctions, 00:01 embargoes).
    items.push({
      id,
      title,
      currency,
      country,
      zone,
      importance,
      time,
      day,
      unfixed: !allDay && at.getUTCMinutes() !== 1 && at.getUTCMinutes() % 5 !== 0,
      forecast: text(r.forecast),
      previous: text(r.previous),
    });
  }
  return { items, hasActual: rows.some((r) => r?.actual != null && r.actual !== '') };
}

export default [
  { path: '/api/news', handler: () => newsStream() },
  {
    path: '/api/calendar',
    handler: async () => {
      const c = await cached(
        'calendar:week',
        45 * 60e3,
        async () => calendarItems(await getJSON(CAL_URL, { maxBytes: MAX_BYTES })),
        { staleMs: DAY },
      ).catch((e) => {
        throw e.code === 'rate'
          ? new ApiError(
              503,
              'The calendar source limits how often it can be read. This panel asks again every 10 minutes.',
              'rate',
            )
          : e;
      });
      return { ...c.value, source: 'Forex Factory weekly feed', asOf: new Date(c.at).toISOString(), stale: c.stale };
    },
  },
];
