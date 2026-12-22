import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { table } from '../core/table.js';
import { spark } from '../core/plot.js';

const KEY = 'watchlists',
  MAX = 100,
  DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const START = [
  { name: 'Main', symbols: ['SPX', 'AAPL', 'NVDA', 'JPM', 'WMT', 'XOM', 'US10Y', 'GOLD', 'EURUSD', 'BTC-USD'] },
];

/** Before some exchanges open, the feed already reports a change of 0 against its own last close.
 *  Work the last session's change out from the two latest daily closes instead, or leave it blank while there are none. */
export function settle(q, closes) {
  if (!q || q.change !== 0 || !DAY_ONLY.test(q.asOf ?? '')) return q;
  if (!(closes?.length > 1))
    return {
      ...q,
      change: null,
      changePct: null,
      note: 'The source shows 0 here before the open, and there are no daily closes to check it against',
    };
  const [prev, last] = closes.slice(-2);
  if (!(prev > 0) || Math.abs(last - q.last) > Math.abs(q.last) * 1e-5 || prev === last) return q;
  return {
    ...q,
    change: last - prev,
    changePct: q.type === 'bond' ? null : (last / prev - 1) * 100,
    note: 'Worked out from the last two daily closes',
  };
}
/** The pre-market or after-hours quote, only when it is newer than the regular one. A bare date means it is left over from an earlier day. */
export function extNow(q) {
  const e = q?.ext;
  return e &&
    e.last != null &&
    e.changePct != null &&
    e.asOf &&
    !DAY_ONLY.test(e.asOf) &&
    !(Date.parse(e.asOf) <= Date.parse(q.asOf))
    ? e
    : null;
}
export const rangePos = (q) =>
  q?.last != null && q.yearHigh > q.yearLow
    ? Math.max(0, Math.min(1, (q.last - q.yearLow) / (q.yearHigh - q.yearLow)))
    : null;
export const latest = (times) => times.reduce((a, b) => (b && !(Date.parse(b) <= Date.parse(a)) ? b : a), null);
export function moveItem(list, from, to) {
  const a = [...list];
  a.splice(to, 0, ...a.splice(from, 1));
  return a;
}
/** Whatever is in storage -> usable lists: named, unique names, unique symbols, never empty */
export function cleanLists(raw) {
  const seen = new Set(),
    out = [];
  for (const l of Array.isArray(raw) ? raw : []) {
    const name = typeof l?.name === 'string' ? l.name.trim().slice(0, 40) : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      symbols: [
        ...new Set((Array.isArray(l.symbols) ? l.symbols : []).filter((x) => typeof x === 'string' && x)),
      ].slice(0, MAX),
    });
  }
  return out.length ? out : structuredClone(START);
}

const ratio = (r) => (r.q?.volume != null && r.q.avgVolume ? r.q.volume / r.q.avgVolume : null);
const trend = (r) => (r.closes?.length > 1 && r.closes[0] ? (r.closes.at(-1) / r.closes[0] - 1) * 100 : null);
const range = (r) => {
  const p = rangePos(r.q);
  if (p == null) return '–';
  const { q } = r,
    day = (d) => (d ? ` on ${fmt.date(d)}` : '');
  const text = `${Math.round(p * 100)}% of the way from the 52-week low, ${fmt.price(q.yearLow, q.type)}${day(q.yearLowDate)}, to the high, ${fmt.price(q.yearHigh, q.type)}${day(q.yearHighDate)}`;
  return h(
    'span',
    { class: 'pos', role: 'img', 'aria-label': text, title: text },
    h('i', { style: { left: `${p * 100}%` } }),
  );
};
const COLUMNS = [
  { key: 'symbol', label: 'Symbol', align: 'l', render: (r) => h('b', { title: r.q?.name }, r.symbol) },
  {
    key: 'name',
    label: 'Name',
    align: 'l',
    value: (r) => r.q?.name,
    render: (r) => h('span', { class: 'name', title: r.q?.error ?? r.q?.name }, r.q?.error ?? r.q?.name ?? '–'),
  },
  {
    key: 'last',
    label: 'Last',
    value: (r) => r.q?.last,
    render: (r) =>
      h(
        'span',
        { class: r.flash ? `fl ${r.flash}` : null, title: r.q?.asOf ? `As of ${fmt.asOf(r.q.asOf)}` : null },
        fmt.price(r.q?.last, r.q?.type),
      ),
  },
  {
    key: 'change',
    label: 'Change',
    title: 'Against the previous close. Coins: over 24 hours. Yields: percentage points.',
    value: (r) => r.q?.change,
    render: (r) =>
      h(
        'span',
        { class: fmt.dir(r.q?.change), title: r.q?.note },
        r.q?.type === 'bond' ? fmt.signed(r.q.change, 3) : fmt.change(r.q),
      ),
  },
  {
    key: 'pct',
    label: 'Move',
    title: 'Percent against the previous close. Coins: over 24 hours. Yields: basis points.',
    value: (r) => r.q?.changePct,
    render: (r) => h('span', { class: fmt.dir(r.q?.change) }, fmt.move(r.q)),
  },
  {
    key: 'trend',
    label: '1 month',
    title: 'Daily closes over the last month. Sorts by the change over the month.',
    value: trend,
    render: (r) =>
      trend(r) == null
        ? r.closes === null
          ? h('span', { title: 'The source has no daily prices for this month' }, '–')
          : '–'
        : spark(r.closes, {
            width: 64,
            height: 16,
            label: `1-month trend, ${r.q?.type === 'bond' ? fmt.bp((r.closes.at(-1) - r.closes[0]) * 100) : fmt.pct(trend(r))}`,
          }),
  },
  {
    key: 'vol',
    label: 'Volume',
    title: 'Volume in the latest session as a multiple of the 10-day average',
    value: ratio,
    render: (r) =>
      ratio(r) == null
        ? '–'
        : h(
            'span',
            { title: `${fmt.big(r.q.volume)} against a 10-day average of ${fmt.big(r.q.avgVolume)}` },
            `${fmt.fixed(ratio(r))}×`,
          ),
  },
  {
    key: 'range',
    label: '52 weeks',
    title: 'Where the last price sits between the 52-week low (left) and high (right)',
    value: (r) => rangePos(r.q),
    render: range,
  },
  {
    key: 'ext',
    label: 'Pre/post',
    title: 'Move before the open or after the close, against the last close. Blank when nothing has traded since.',
    value: (r) => extNow(r.q)?.changePct,
    render: (r) => {
      const e = extNow(r.q);
      return e
        ? h(
            'span',
            {
              class: fmt.dir(e.changePct),
              title: `${fmt.price(e.last, r.q.type)} ${e.session === 'pre' ? 'before the open' : 'after the close'}, as of ${fmt.asOf(e.asOf)}`,
            },
            fmt.pct(e.changePct),
            h('small', { class: 'muted' }, e.session === 'pre' ? ' pre' : ' post'),
          )
        : '–';
    },
  },
  { key: 'edit', label: '', sort: false, render: () => '' },
];

export default {
  id: 'watch',
  title: 'Watchlist',
  group: 'Markets',
  commands: [{ name: 'WATCH', help: 'Your own lists of symbols, with live prices', example: 'WATCH' }],
  mount(ctx) {
    const { store, state } = ctx,
      quotes = new Map(),
      closes = new Map(),
      flash = new Map();
    let lists = cleanLists(store.get(KEY)),
      name = state.get('list'),
      sort = state.get('sort'),
      editing = false,
      t,
      feed,
      saving = false,
      naming = null;
    const list = () => lists.find((l) => l.name === name) ?? lists[0];
    function save() {
      saving = true;
      store.set(KEY, lists);
      saving = false;
    }

    // ---- table ----
    const box = h('div', { class: 'list' });
    function build() {
      t = table({
        label: 'Watchlist',
        columns: COLUMNS,
        rowKey: (r) => r.symbol,
        sort,
        onRow: (r) => ctx.setSymbol(r.symbol),
        rowClass: (r) => (r.q?.stale ? 'old' : ''),
        onSort: (x) => {
          sort = x;
          state.set('sort', x);
          tools();
        },
        empty: 'This list is empty. Type a symbol above to add one.',
      });
      fill(box, t.el);
      paint();
    }
    function paint() {
      t.set(
        list().symbols.map((symbol) => ({
          symbol,
          q: settle(quotes.get(symbol), closes.get(symbol)),
          closes: closes.get(symbol),
          flash: flash.get(symbol),
        })),
      );
      flash.clear();
      // The edit cell holds focusable controls, so it is filled once per row instead of on every refresh.
      for (const tr of box.querySelectorAll('tbody tr'))
        if (!tr.lastChild.childElementCount) {
          const sym = tr.cells[0].textContent;
          tr.lastChild.append(
            h(
              'button',
              {
                class: 'icon grip',
                type: 'button',
                'aria-label': `Move ${sym}. Drag, or use the up and down arrow keys.`,
                title: 'Drag, or use the arrow keys',
                onpointerdown: (e) => {
                  e.preventDefault();
                  e.currentTarget.focus();
                  drag = sym;
                },
                onkeydown: (e) => {
                  const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
                  if (d && !e.altKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    shift(sym, list().symbols.indexOf(sym) + d);
                    save();
                  }
                },
              },
              '⠿',
            ),
            h(
              'button',
              {
                class: 'icon',
                type: 'button',
                'aria-label': `Remove ${sym}`,
                title: 'Remove',
                onclick: () => {
                  list().symbols = list().symbols.filter((x) => x !== sym);
                  save();
                  changed();
                },
              },
              '×',
            ),
          );
        }
    }
    let drag = null;
    function shift(sym, to) {
      const l = list(),
        from = l.symbols.indexOf(sym);
      if (to < 0 || to >= l.symbols.length || to === from) return;
      l.symbols = moveItem(l.symbols, from, to);
      paint();
      box.querySelectorAll('tbody tr')[to]?.querySelector('.grip').focus();
    }
    ctx.on(window, 'pointermove', (e) => {
      if (!drag) return;
      const rows = [...box.querySelectorAll('tbody tr')],
        i = rows.findIndex((r) => e.clientY < r.getBoundingClientRect().bottom);
      shift(drag, i < 0 ? rows.length - 1 : i);
    });
    for (const type of ['pointerup', 'pointercancel'])
      ctx.on(window, type, () => {
        if (drag) {
          drag = null;
          save();
        }
      });

    // ---- data ----
    function onQuotes(map) {
      for (const [k, q] of map) {
        const was = quotes.get(k);
        if (q.error && was && !was.error) {
          quotes.set(k, { ...was, stale: true });
          continue;
        }
        if (was?.last != null && q.last != null && was.last !== q.last) flash.set(k, q.last > was.last ? 'up' : 'down');
        quotes.set(k, q);
      }
      paint();
      status();
      fillTrends();
    }
    function status() {
      const qs = list()
        .symbols.map((x) => quotes.get(x))
        .filter((q) => q && !q.error);
      const bad = list()
        .symbols.map((x) => quotes.get(x))
        .find((q) => q?.error);
      const closed = qs.filter((q) => DAY_ONLY.test(q.asOf ?? '')).length;
      if (!qs.length && bad) ctx.status({ error: bad.error });
      else
        ctx.status({
          source: [...new Set(qs.map((q) => q.source))].join(', ') || null,
          asOf: latest(qs.map((q) => q.asOf)),
          stale: qs.some((q) => q.stale),
          note: closed ? `${closed} of ${qs.length} at the last close` : null,
        });
    }
    async function trends(only) {
      const want = only ?? list().symbols;
      for (let i = 0; i < want.length; i += 50) {
        const { items } = await ctx.api('spark', { symbols: want.slice(i, i + 50), range: '1M' });
        if (ctx.signal.aborted) return;
        // Nothing for a symbol that does have a quote is a real gap. Otherwise the source is down, so ask again later.
        for (const [k, v] of Object.entries(items))
          if (v || (!closes.has(k) && quotes.get(k) && !quotes.get(k).error)) closes.set(k, v);
        paint();
      }
    }
    let filling = false;
    async function fillTrends() {
      const need = list().symbols.filter((x) => !closes.has(x) && quotes.get(x) && !quotes.get(x).error);
      if (!need.length || filling) return;
      filling = true;
      try {
        await trends(need);
      } catch {
        /* the next quotes try again */
      } finally {
        filling = false;
      }
    }
    function changed() {
      tools();
      paint();
      status();
      feed?.set(list().symbols);
      fillTrends();
    }

    // ---- adding ----
    const msg = h('p', { class: 'msg soft', role: 'status' });
    let found = [],
      sel = -1,
      seq = 0;
    const sugId = `watch-sug-${ctx.id}`,
      sug = h('ul', { class: 'sug', id: sugId, role: 'listbox', 'aria-label': 'Matching symbols', hidden: true });
    const input = h('input', {
      class: 'field',
      type: 'text',
      placeholder: 'Add a symbol',
      'aria-label': 'Add a symbol',
      role: 'combobox',
      'aria-expanded': 'false',
      'aria-autocomplete': 'list',
      'aria-controls': sugId,
      autocomplete: 'off',
      spellcheck: 'false',
      maxlength: 200,
    });
    function drop() {
      const open = found.length > 0 && document.activeElement === input;
      sug.hidden = !open;
      input.setAttribute('aria-expanded', String(open));
      if (open && sel >= 0) input.setAttribute('aria-activedescendant', `${sugId}-${sel}`);
      else input.removeAttribute('aria-activedescendant');
      fill(
        sug,
        found.map((r, i) =>
          h(
            'li',
            {
              id: `${sugId}-${i}`,
              role: 'option',
              'aria-selected': String(i === sel),
              onpointerdown: (e) => {
                e.preventDefault();
                add([r.symbol]);
              },
            },
            h('b', {}, r.symbol),
            h('span', {}, r.name ?? ''),
            h('small', {}, r.exchange ?? r.type ?? ''),
          ),
        ),
      );
      sug.children[sel]?.scrollIntoView({ block: 'nearest' });
    }
    async function add(words) {
      const l = list();
      seq++;
      found = [];
      sel = -1;
      drop();
      if (!words.length) return;
      if (l.symbols.length + words.length > MAX) {
        msg.textContent = `A list holds up to ${MAX} symbols.`;
        return;
      }
      msg.textContent = 'Checking…';
      try {
        const got = (await ctx.api('quotes', { symbols: words })).quotes;
        if (ctx.signal.aborted) return;
        const ok = got.filter((q) => !q.error),
          bad = got.filter((q) => q.error),
          fresh = ok.filter((q) => !l.symbols.includes(q.symbol));
        for (const q of fresh) {
          quotes.set(q.symbol, q);
          l.symbols.push(q.symbol);
        }
        msg.textContent = bad.length
          ? `${bad.map((q) => q.symbol).join(', ')}: ${bad[0].error.replace(/\.?$/, '.')}`
          : ok.length && !fresh.length
            ? `${ok[0].symbol} is already in this list.`
            : '';
        if (ok.length) input.value = '';
        if (fresh.length) {
          save();
          changed();
          [...box.querySelectorAll('tbody tr')]
            .find((r) => r.cells[0].textContent === fresh[0].symbol)
            ?.scrollIntoView({ block: 'nearest' });
        }
      } catch (e) {
        if (e.name !== 'AbortError') msg.textContent = e.message;
      }
    }
    ctx.on(input, 'input', () => {
      const q = input.value.trim(),
        my = ++seq;
      msg.textContent = '';
      sel = -1;
      if (!q || /[\s,]/.test(q)) {
        found = [];
        return drop();
      }
      setTimeout(async () => {
        if (my !== seq) return;
        try {
          const { results } = await ctx.api('search', { q });
          if (my === seq) {
            found = results.slice(0, 8);
            drop();
          }
        } catch {
          /* suggestions are optional */
        }
      }, 150);
    });
    ctx.on(input, 'keydown', (e) => {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && found.length && !e.altKey) {
        e.preventDefault();
        sel =
          (sel + (e.key === 'ArrowDown' ? 1 : -1) + found.length + (sel < 0 && e.key === 'ArrowUp' ? 1 : 0)) %
          found.length;
        drop();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        add(
          sel >= 0
            ? [found[sel].symbol]
            : [
                ...new Set(
                  input.value
                    .toUpperCase()
                    .split(/[\s,]+/)
                    .filter(Boolean),
                ),
              ],
        );
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        if (found.length) {
          found = [];
          sel = -1;
          drop();
        } else {
          input.value = '';
          input.blur();
        }
      }
    });
    ctx.on(input, 'blur', () => {
      sug.hidden = true;
      input.setAttribute('aria-expanded', 'false');
    });
    ctx.on(input, 'focus', drop);

    // ---- lists ----
    const bar = h('div', { class: 'row lists' }),
      manage = h('div', { class: 'row manage' });
    const btn = (text, onclick, attrs) => h('button', { class: 'btn quiet', type: 'button', onclick, ...attrs }, text);
    const pick = (n) => {
      name = n;
      state.set('list', n);
      naming = null;
      changed();
    };
    function tools() {
      const l = list(),
        typing = document.activeElement === input;
      fill(
        bar,
        h(
          'select',
          { class: 'field', 'aria-label': 'List', onchange: (e) => pick(e.target.value) },
          lists.map((x) => h('option', { value: x.name, selected: x === l }, x.name)),
        ),
        h('div', { class: 'adder' }, input, sug),
        sort
          ? btn(
              'Your order',
              () => {
                sort = null;
                state.set('sort', null);
                build();
                tools();
              },
              { title: 'Stop sorting by a column and go back to the order you set' },
            )
          : null,
        btn(
          'Edit',
          () => {
            editing = !editing;
            naming = null;
            tools();
          },
          { 'aria-pressed': String(editing) },
        ),
      );
      if (typing) input.focus();
      manage.hidden = !editing;
      root.classList.toggle('edit', editing);
      root.classList.toggle('sorted', !!sort);
      if (naming === 'delete')
        fill(
          manage,
          h('span', { class: 'soft' }, `Delete “${l.name}” and its ${l.symbols.length} symbols?`),
          btn('Delete list', () => {
            lists = lists.filter((x) => x !== l);
            save();
            pick(lists[0].name);
          }),
          btn('Keep it', () => {
            naming = null;
            tools();
          }),
        );
      else if (naming) {
        const f = h('input', {
          class: 'field',
          type: 'text',
          maxlength: 40,
          'aria-label': 'List name',
          placeholder: 'List name',
          value: naming === 'rename' ? l.name : '',
        });
        const done = () => {
          const n = f.value.trim();
          if (!n) return f.focus();
          if (lists.some((x) => x.name === n && !(naming === 'rename' && x === l))) {
            msg.textContent = `You already have a list called “${n}”.`;
            return f.focus();
          }
          msg.textContent = '';
          if (naming === 'rename') l.name = n;
          else lists.push({ name: n, symbols: [] });
          save();
          pick(n);
        };
        f.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            done();
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            naming = null;
            msg.textContent = '';
            tools();
          }
        });
        fill(
          manage,
          f,
          btn(naming === 'rename' ? 'Rename' : 'Create list', done),
          btn('Cancel', () => {
            naming = null;
            msg.textContent = '';
            tools();
          }),
        );
        f.focus();
        f.select();
      } else
        fill(
          manage,
          btn('New list', () => {
            naming = 'new';
            tools();
          }),
          btn('Rename', () => {
            naming = 'rename';
            tools();
          }),
          btn(
            'Delete',
            () => {
              naming = 'delete';
              tools();
            },
            { disabled: lists.length < 2, title: lists.length < 2 ? 'This is your only list' : null },
          ),
        );
    }

    const root = h(
      'div',
      { class: 'fillbox' },
      h('div', { class: 'tools' }, bar, manage, msg),
      h('div', { class: 'scroll' }, box),
    );
    fill(ctx.el, root);
    build();
    tools();
    if (!store.get(KEY)) save();
    feed = ctx.quotes(list().symbols, onQuotes);
    ctx.every(10 * 60e3, () => (quotes.size ? trends() : null)); // the first load follows the first quotes
    // Another watchlist panel changed the lists
    ctx.on(window, 'tidewire:store', (e) => {
      if (e.detail.key !== KEY || saving) return;
      lists = cleanLists(store.get(KEY));
      if (!drag && !naming) changed();
    });
  },
};
