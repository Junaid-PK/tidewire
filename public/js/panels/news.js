import { h, fill, link } from '../core/dom.js';
import * as fmt from '../core/fmt.js';

const MINUTE = 60e3,
  SEEN = 'news:seen';
const plain = (t) =>
  t
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[‘’`]/g, "'")
    .replace(/[“”]/g, '"');
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every word typed must start a word of the headline: "oil" finds "Oil prices" but not "turmoil" */
export function wordFilter(text) {
  const res = plain(text)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .map((w) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(w)}`, 'iu'));
  return (title) => {
    const t = plain(title);
    return res.every((r) => r.test(t));
  };
}

const LEGAL =
  /^(inc|incorporated|corp|corporation|co|company|cos|companies|ltd|limited|llc|lp|plc|sa|se|ag|nv|ab|asa|spa|adr|ads|trust|reit|the|holding|holdings|group|index|class|cl|a|b|c|&|and|com|new)$/i;
const FILLER =
  /^(platforms|technology|technologies|motor|chase|systems|communications|wholesale|therapeutics|pharmaceuticals|interactive|entertainment|stores|brands|enterprises|international|industries|laboratories|resources)$/i;
const ALSO = { alphabet: ['Google'], exxonmobil: ['Exxon'] }; // headlines use a different name from the quote's
/** Company name from a quote -> the names to look for. "Apple Inc" -> ["Apple"], "JPMorgan Chase & Co" -> ["JPMorgan Chase", "JPMorgan"] */
export function companyNames(name, symbol = '') {
  const strip = (ws, re) => {
    const o = [...ws];
    while (o.length > 1 && re.test(o.at(-1).replace(/[.,]/g, ''))) o.pop();
    return o;
  };
  let ws = plain(name ?? '')
    .replace(/\([^)]{0,80}\)/g, ' ')
    .replace(/\.com\b/gi, '')
    .split(/[\s,]+/)
    .filter(Boolean);
  if (/^the$/i.test(ws[0])) ws = ws.slice(1);
  const full = strip(ws, LEGAL),
    short = strip(full, FILLER);
  if (!full.length) return [];
  const initials = full
    .map((w) => w[0])
    .join('')
    .toUpperCase();
  // A ticker counts only when it spells the name (AMD, IBM, GM). Others are ordinary words: ALL, NOW, AI.
  return [
    ...new Set([
      full.join(' '),
      short.join(' '),
      ...(ALSO[full[0].toLowerCase()] ?? []),
      ...(full.length > 1 && symbol === initials ? [symbol] : []),
    ]),
  ];
}
/** Whole-word match on any name. The headline has to use a capital, so "Target" never matches "price target". */
export function nameFilter(names) {
  const res = names.map((n) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(plain(n))}(?![\\p{L}\\p{N}])`, 'giu'));
  return (title) => {
    const t = plain(title);
    return res.some((r) => [...t.matchAll(r)].some((m) => /[\p{Lu}\p{N}]/u.test(m[0])));
  };
}

/** Put nodes into parent in this order while leaving the ones already in place alone, so scroll position and focus survive a refresh */
function patch(parent, nodes) {
  const keep = new Set(nodes);
  for (const c of [...parent.children]) if (!keep.has(c)) c.remove();
  nodes.forEach((n, i) => {
    if (parent.children[i] !== n) parent.insertBefore(n, parent.children[i] ?? null);
  });
}
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long' });
function dayName(d, now = new Date()) {
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const k = dayKey(d);
  return k === dayKey(now) ? 'Today' : k === dayKey(y) ? 'Yesterday' : WEEKDAY.format(d);
}

export default {
  id: 'news',
  title: 'News',
  group: 'News',
  commands: [
    {
      name: 'NEWS',
      args: '[words]',
      help: 'Headlines from public feeds, newest first. Add words to filter them.',
      example: 'NEWS fed rates',
    },
  ],
  mount(ctx) {
    const typed = ctx.args.join(' ').slice(0, 100),
      old = ctx.state.get('filters') ?? {};
    // Words after the command win, unless the box was edited since that same command was run.
    const f = {
      typed,
      words: old.typed === typed ? (old.words ?? typed) : typed,
      source: old.source ?? '',
      follow: !!old.follow,
    };
    let data = null,
      company = null,
      loadedAt = 0,
      looked = false,
      shown = [],
      poll = null;
    let seen = ctx.store.get(SEEN) ? new Set(ctx.store.get(SEEN)) : null;
    const save = () => ctx.state.set('filters', f),
      rows = new Map(),
      days = new Map();

    const box = h('input', {
      class: 'field words',
      type: 'search',
      value: f.words,
      placeholder: 'Filter words',
      'aria-label': 'Filter headlines by words',
      title: 'Every word must appear in the headline',
      maxlength: 100,
      spellcheck: 'false',
      oninput: () => {
        f.words = box.value;
        save();
        render();
      },
    });
    const pick = h(
      'select',
      {
        class: 'field',
        'aria-label': 'Source',
        onchange: () => {
          f.source = pick.value;
          save();
          render();
        },
      },
      h('option', { value: '' }, 'All sources'),
    );
    const follow = h('button', {
      type: 'button',
      class: 'btn',
      title: 'Only headlines that name the company of the linked symbol',
      onclick: () => {
        f.follow = !f.follow;
        save();
        render();
        lookUp();
      },
    });
    const say = h('div', { class: 'say', role: 'status', hidden: true }),
      list = h('ol', { class: 'stream', 'aria-label': 'Headlines, newest first' });
    const ui = [h('div', { class: 'tools' }, box, pick, follow), say, list];
    const symbol = () => String(ctx.store.get('symbol', 'AAPL')).toUpperCase();
    const clear = h(
      'button',
      {
        type: 'button',
        class: 'btn quiet',
        onclick: () => {
          f.words = box.value = '';
          f.source = '';
          f.follow = false;
          save();
          render();
        },
      },
      'Show all',
    );

    function rowFor(it) {
      let r = rows.get(it.id);
      if (!r) {
        r = { li: h('li') };
        rows.set(it.id, r);
      }
      const day = it.time?.length === 10,
        d = it.time ? new Date(day ? `${it.time}T00:00` : it.time) : null,
        isNew = !!seen && !seen.has(it.id),
        key = [it.title, it.url, it.time, isNew, it.feeds].join('|');
      if (r.key === key) return r.li;
      r.key = key;
      const where = [
        ...new Set(
          it.feeds
            .map((id) => data.feeds.find((x) => x.id === id))
            .map((x) => `${x.source}, ${x.section.toLowerCase()}`),
        ),
      ].join('; ');
      const a = link(it.url, it.title, { class: 'hl' }),
        had = r.li.contains(document.activeElement);
      r.li.className = isNew ? 'new' : '';
      fill(
        r.li,
        h(
          'time',
          {
            class: 'num',
            datetime: it.time,
            title: !d
              ? 'The feed gave no usable date'
              : day
                ? 'The feed gave a date without a time'
                : `${fmt.date(d)} ${fmt.time(d, { seconds: true })}`,
          },
          !d || day ? '–' : fmt.time(d),
        ),
        h(
          'span',
          { class: 'mark-new', title: isNew ? 'New since you last looked' : null },
          isNew ? h('span', { class: 'sr' }, 'New') : null,
        ),
        a,
        h('span', { class: 'src', title: where }, it.source),
      );
      if (had) a.focus({ preventScroll: true });
      return r.li;
    }
    function dayFor(it) {
      const d = it.time ? new Date(it.time.length === 10 ? `${it.time}T00:00` : it.time) : null,
        k = d ? dayKey(d) : 'none';
      if (!days.has(k)) days.set(k, h('li', { class: 'day' }));
      const li = days.get(k),
        text = d
          ? `${dayName(d)}, ${fmt.date(d, { short: d.getFullYear() === new Date().getFullYear() })}`
          : 'No usable date';
      if (li.textContent !== text) li.textContent = text;
      return li;
    }
    function render() {
      const sym = symbol();
      follow.setAttribute('aria-pressed', String(f.follow));
      fill(follow, 'Follow ', h('span', { class: 'num' }, sym));
      ctx.title(null, f.follow ? sym : '');
      if (!data) return;
      if (ui[2].parentNode !== ctx.el) fill(ctx.el, ui);
      pick.value = f.source;
      const words = wordFilter(f.words),
        names = f.follow && company?.symbol === sym ? company.names : null,
        named = !f.follow ? () => true : names?.length ? nameFilter(names) : () => false;
      const [src, feed] = f.source.split('/');
      shown = data.items.filter(
        (it) =>
          (!f.source ||
            (feed
              ? it.feeds.includes(feed)
              : it.source === src || it.feeds.some((id) => data.feeds.find((x) => x.id === id)?.source === src))) &&
          words(it.title) &&
          named(it.title),
      );
      const nodes = [];
      let last = null;
      for (const it of shown) {
        const d = dayFor(it);
        if (d !== last) nodes.push((last = d));
        nodes.push(rowFor(it));
      }
      patch(list, nodes);
      rove();
      const live = new Set(data.items.map((x) => x.id));
      for (const k of rows.keys()) if (!live.has(k)) rows.delete(k);
      const active = f.words.trim() || f.source || f.follow,
        quoted = names?.map((n) => `“${n}”`).join(' or ');
      const text =
        f.follow && !names
          ? company?.symbol === sym
            ? company.error
            : `Looking up the name of ${sym}…`
          : `${quoted ? `Naming ${quoted}${f.words.trim() || f.source ? ', with the other filters' : ''}` : 'Matching'}: ${shown.length} of ${data.items.length} headlines`;
      say.hidden = !active;
      if (active && say.firstChild?.textContent !== text) fill(say, h('span', {}, text), clear);
    }
    async function lookUp() {
      const sym = symbol();
      if (!f.follow || (company?.symbol === sym && company.names)) return;
      try {
        const q = (await ctx.api('quotes', { symbols: sym })).quotes?.[0],
          names = q && !q.error ? companyNames(q.name, sym) : [];
        company = names.length
          ? { symbol: sym, names }
          : { symbol: sym, error: `No company name found for ${sym}, so there is nothing to match.` };
      } catch (e) {
        if (ctx.signal.aborted) return;
        company = { symbol: sym, error: `Could not look up the name of ${sym}. ${e.message}` };
      }
      if (!ctx.signal.aborted) {
        if (symbol() !== sym) return lookUp();
        render();
      }
    }
    function remember(items) {
      seen = new Set([...items.map((x) => x.id), ...(seen ?? [])].slice(0, 1500));
      ctx.store.set(SEEN, [...seen]);
    }

    async function load() {
      const next = await ctx.api('news');
      if (ctx.signal.aborted) return;
      if (!seen) remember(next.items);
      else if (looked && data) remember(shown); // marks last until the first refresh after you used the panel
      looked = false;
      data = next;
      loadedAt = Date.now();
      const options = Object.entries(Object.groupBy(next.feeds, (x) => x.source)).map(([s, fs]) =>
        fs.length === 1
          ? h('option', { value: s }, s)
          : h(
              'optgroup',
              { label: s },
              h('option', { value: s }, `All ${s}`),
              fs.map((x) => h('option', { value: `${s}/${x.id}` }, `${s}: ${x.section.toLowerCase()}`)),
            ),
      );
      if (pick.options.length === 1) pick.append(...options);
      if (f.source && ![...pick.options].some((o) => o.value === f.source)) f.source = '';
      render();
      lookUp();
      const bad = next.feeds.filter((x) => x.state === 'failed'),
        slow = next.feeds.filter((x) => x.state === 'slow');
      const names = (xs) =>
        Object.entries(Object.groupBy(xs, (x) => x.source))
          .map(([s, fs]) =>
            fs.length === next.feeds.filter((x) => x.source === s).length
              ? s
              : `${s} ${fs.map((x) => x.section.toLowerCase()).join(' and ')}`,
          )
          .join(', ');
      ctx.status({
        source: next.source,
        asOf: next.asOf,
        stale: next.stale,
        note:
          [bad.length && `Not answering: ${names(bad)}`, slow.length && `Still loading: ${names(slow)}`]
            .filter(Boolean)
            .join('. ') || names(next.feeds),
      });
      if (slow.length) {
        clearTimeout(soon);
        soon = setTimeout(() => poll?.now(), 5000);
      }
    }
    let soon = null;
    ctx.onCleanup(() => clearTimeout(soon));

    // One tab stop for the whole stream; arrows move inside it.
    const links = () => [...list.querySelectorAll('.hl')];
    function rove(to) {
      const all = links(),
        cur = to ?? all.find((a) => a.tabIndex === 0 && a === document.activeElement) ?? all[0];
      for (const a of all) a.tabIndex = a === cur ? 0 : -1;
    }
    ctx.on(list, 'focusin', (e) => {
      if (e.target.matches('.hl')) rove(e.target);
    });
    ctx.on(list, 'keydown', (e) => {
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      const all = links(),
        i = all.indexOf(e.target);
      if (i < 0) return;
      const to = {
        ArrowDown: i + 1,
        ArrowUp: i - 1,
        PageDown: Math.min(all.length - 1, i + 10),
        PageUp: Math.max(0, i - 10),
        Home: 0,
        End: all.length - 1,
      }[e.key];
      if (to == null) return;
      e.preventDefault();
      all[to]?.focus({ preventScroll: true });
      all[to]?.closest('li').scrollIntoView({ block: 'nearest' });
    });
    for (const type of ['pointerdown', 'wheel', 'keydown'])
      ctx.on(
        ctx.el,
        type,
        () => {
          looked = true;
        },
        { passive: true },
      );
    ctx.on(window, 'tidewire:store', (e) => {
      if (e.detail?.key === 'symbol') {
        render();
        lookUp();
      }
    });
    ctx.on(window, 'pagehide', () => {
      if (data) remember(shown);
    });
    ctx.on(document, 'visibilitychange', () => {
      if (!document.hidden && data && Date.now() - loadedAt > 2 * MINUTE) poll.now();
    });
    ctx.loading('Loading headlines');
    render();
    poll = ctx.every(2 * MINUTE, load);
    return {
      destroy() {
        if (data) remember(shown);
      },
    };
  },
};
