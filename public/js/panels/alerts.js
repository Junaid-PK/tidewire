import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { table } from '../core/table.js';
import { SYM } from '../core/commands.js';
import { checkRule, rearm } from '../lib/portfolio.js';

const KEY = 'alerts',
  NOTIFY = 'alerts:notify';
const good = (r) =>
  r &&
  typeof r === 'object' &&
  SYM.test(r.symbol ?? '') &&
  ['above', 'below', 'move'].includes(r.kind) &&
  Number.isFinite(r.level);
const read = (store) => {
  const { rules } = store.get(KEY) ?? {};
  return Array.isArray(rules) ? rules.filter(good) : [];
}; // storage can hold anything
const level = (r) => (r.kind === 'move' ? `${fmt.fixed(r.level, 2)}%` : fmt.price(r.level, r.type));
const rule = (r) =>
  ({ above: `Rises to ${level(r)}`, below: `Falls to ${level(r)}`, move: `Moves ${level(r)} in a day` })[r.kind];
const event = (r, f) =>
  r.kind === 'move'
    ? `${r.symbol} has moved ${fmt.pct(f.changePct)} ${r.type === 'crypto' ? 'in 24 hours' : 'since its previous close'}, to ${fmt.price(f.price, r.type)}`
    : `${r.symbol} ${r.kind === 'above' ? 'rose' : 'fell'} to ${fmt.price(f.price, r.type)}. Your level was ${level(r)}`;
const canNotify = () => 'Notification' in globalThis;

export default {
  id: 'alerts',
  title: 'Price alerts',
  group: 'Desk',
  commands: [
    { name: 'ALERTS', help: 'Tell me when a symbol reaches a price or moves by a percent', example: 'ALERTS' },
  ],
  background({ store, toast, run, api, quotes }) {
    const symbols = () => [
      ...new Set(
        read(store)
          .filter((r) => !r.fired)
          .map((r) => r.symbol),
      ),
    ];
    function check(map) {
      const hits = [];
      let dirty = false;
      const rules = read(store).map((r) => {
        const c = checkRule(r, map.get(r.symbol));
        if (!c) return r;
        dirty = true;
        const next = { ...r, ...c };
        if (c.fired) hits.push(next);
        return next;
      });
      if (dirty) store.set(KEY, { rules });
      for (const r of hits) {
        const text = event(r, r.fired),
          cmd = `CHART ${r.symbol}`;
        toast(text, { cmd, ms: document.hidden ? 0 : 60e3 }); // stays up if nobody was looking
        if (store.get(NOTIFY) && canNotify() && Notification.permission === 'granted') {
          const n = new Notification('Tidewire price alert', { body: text, tag: r.id });
          n.onclick = () => {
            window.focus();
            run(cmd, { fresh: true });
            n.close();
          };
        }
      }
    }
    let now = symbols();
    const watch = quotes(now, check),
      follow = () => {
        const next = symbols();
        if (next.join() !== now.join()) watch.set((now = next));
      };
    window.addEventListener('tidewire:store', (e) => {
      if (e.detail.key === KEY) follow();
    });
    window.addEventListener('storage', (e) => {
      if (e.key === `tidewire:${KEY}`) follow();
    });
    // The shared quotes pause while the tab is hidden, which is when an alert matters most, so ask directly once a minute.
    setInterval(async () => {
      if (!document.hidden || !now.length) return;
      const ask = now;
      try {
        const { quotes: q } = await api('quotes', { symbols: ask });
        check(new Map(q.map((x) => [x.asked, x])));
      } catch {
        /* the next minute tries again */
      }
    }, 60e3);
  },
  mount(ctx) {
    let rules = read(ctx.store);
    const live = new Map(),
      save = (next) => ctx.store.set(KEY, { rules: next });
    const sym = h('input', {
        class: 'field',
        type: 'text',
        size: 9,
        maxlength: 24,
        autocomplete: 'off',
        autocapitalize: 'characters',
        spellcheck: 'false',
      }),
      kind = h(
        'select',
        { class: 'field', onchange: () => label() },
        h('option', { value: 'above' }, 'rises to'),
        h('option', { value: 'below' }, 'falls to'),
        h('option', { value: 'move' }, 'moves in a day by'),
      ),
      lvl = h('input', { class: 'field', type: 'text', size: 9, inputmode: 'decimal', autocomplete: 'off' }),
      lab = h('span'),
      label = () => {
        lab.textContent = kind.value === 'move' ? 'Percent, either way' : 'Price, or yield in percent';
      };
    const err = h('p', { class: 'err', role: 'alert', hidden: true }),
      btn = h('button', { class: 'btn main', type: 'submit' }, 'Add alert'),
      no = (t) => {
        err.hidden = !t;
        err.textContent = t ?? '';
      };
    label();
    const form = h(
      'form',
      {
        class: 'add',
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          const s = sym.value.trim().toUpperCase(),
            n = Number(lvl.value.replace(/[,%$\s]/g, '') || NaN),
            k = kind.value;
          if (!s) return no('Enter a symbol.');
          if (!Number.isFinite(n)) return no(k === 'move' ? 'Enter a percent, for example 3.' : 'Enter a price.');
          if (k === 'move' && n <= 0) return no('Enter a percent above zero. It counts both rises and falls.');
          btn.disabled = true;
          no();
          try {
            const q = (await ctx.api('quotes', { symbols: s })).quotes[0];
            if (ctx.signal.aborted) return;
            if (!q || q.error)
              return no(
                /^(No quote|Not a valid)/.test(q?.error ?? '')
                  ? `No quote for ${s}. Check the symbol.`
                  : `${s} could not be checked. ${q?.error ?? ''}`,
              );
            if (k === 'move' && q.unit === 'yield')
              return no(`${q.symbol} is a yield, and yields move in basis points, not percent. Set a level instead.`);
            if (k !== 'move' && n <= 0 && q.unit !== 'yield') return no('Enter a price above zero.');
            const r = {
              id: crypto.randomUUID(),
              symbol: q.symbol,
              type: q.type,
              kind: k,
              level: n,
              side: null,
              fired: null,
              last: null,
            };
            live.set(q.symbol, q);
            save([...rules, { ...r, ...checkRule(r, q) }]);
            lvl.value = '';
            sym.value = '';
            sym.focus();
          } catch (e2) {
            if (!ctx.signal.aborted) no(`${s} could not be checked. ${e2.message}`);
          } finally {
            btn.disabled = false;
          }
        },
      },
      h('label', { class: 'lab' }, 'Symbol', sym),
      h('label', { class: 'lab' }, 'Alert me when it', kind),
      h('label', { class: 'lab' }, lab, lvl),
      btn,
      err,
    );

    const nodes = new Map(),
      node = (r, key, make) => {
        const k = `${r.id}:${key}`;
        if (!nodes.has(k)) nodes.set(k, make());
        return nodes.get(k);
      }; // kept, so a refresh does not drop keyboard focus
    const state = (r) => {
      const q = live.get(r.symbol);
      return r.fired
        ? ['Fired', 'Re-arm it to be told again']
        : q?.error
          ? ['No quote', q.error]
          : q?.stale
            ? ['Paused', 'The latest quote is old, so it is not used']
            : r.side === 'in'
              ? ['Already there', 'It is past this level now. It has to come back first, then reach it again.']
              : ['Watching', 'Checked whenever prices update'];
    };
    const tbl = table({
      label: 'Price alerts',
      rowKey: (r) => r.id,
      onRow: (r) => ctx.setSymbol(r.symbol),
      empty: 'No alerts yet. Add one above.',
      columns: [
        { key: 'symbol', label: 'Symbol', align: 'l', render: (r) => h('span', { class: 'num' }, r.symbol) },
        {
          key: 'rule',
          label: 'Alert when it',
          align: 'l',
          value: rule,
          title: 'Price levels use the regular-session price',
        },
        {
          key: 'now',
          label: 'Now',
          value: (r) => live.get(r.symbol)?.last,
          render: (r) => {
            const q = live.get(r.symbol);
            return !q || q.error
              ? fmt.DASH
              : r.kind === 'move'
                ? `${fmt.price(q.last, q.type)} (${fmt.pct(q.changePct)})`
                : fmt.price(q.last, q.type);
          },
        },
        {
          key: 'state',
          label: 'Status',
          align: 'l',
          value: (r) => state(r)[0],
          render: (r) => {
            const [t, why] = state(r);
            return h('span', { class: t === 'Fired' ? 'hit' : t === 'Watching' ? '' : 'soft', title: why }, t);
          },
        },
        {
          key: 'fired',
          label: 'Last fired',
          value: (r) => (r.fired ?? r.last)?.at,
          render: (r) => {
            const f = r.fired ?? r.last;
            return f
              ? h(
                  'span',
                  { title: f.asOf ? `Quote as of ${fmt.asOf(f.asOf)}` : null },
                  `${fmt.date(f.at, { short: true })} ${fmt.time(f.at, { seconds: true })} at ${fmt.price(f.price, r.type)}`,
                )
              : fmt.DASH;
          },
        },
        {
          key: 'act',
          label: '',
          sort: false,
          render: (r) => [
            r.fired
              ? node(r, 'arm', () =>
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'btn',
                      onclick: () => save(rules.map((x) => (x.id === r.id ? rearm(x) : x))),
                    },
                    'Re-arm',
                  ),
                )
              : null,
            node(r, 'rm', () =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'icon',
                  title: `Remove this ${r.symbol} alert`,
                  'aria-label': `Remove this ${r.symbol} alert`,
                  onclick: () => {
                    gone = rules.find((x) => x.id === r.id);
                    save(rules.filter((x) => x.id !== r.id));
                  },
                },
                '×',
              ),
            ),
          ],
        },
      ],
    });
    let gone = null;
    const undo = h('div', { class: 'msg', role: 'status', hidden: true }),
      note = h('div', { class: 'notes' });
    async function setNotify(on) {
      if (on && Notification.permission === 'default') await Notification.requestPermission();
      ctx.store.set(NOTIFY, on && Notification.permission === 'granted');
      paint();
    }
    function paint() {
      const ids = new Set(rules.map((r) => r.id));
      for (const k of nodes.keys()) if (!ids.has(k.split(':')[0])) nodes.delete(k);
      const at = document.activeElement;
      tbl.set(rules);
      if (at !== document.activeElement && at?.isConnected) at.focus({ preventScroll: true });
      undo.hidden = !gone;
      fill(
        undo,
        h('span', {}, 'Alert removed.'),
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: () => {
              const back = gone;
              gone = null;
              save([...rules, back]);
            },
          },
          'Undo',
        ),
      );
      const on = canNotify() && ctx.store.get(NOTIFY) && Notification.permission === 'granted',
        blocked = canNotify() && Notification.permission === 'denied';
      fill(
        note,
        h(
          'p',
          {},
          h('b', {}, 'Alerts only work while Tidewire is open in a browser tab.'),
          ' Prices are checked every few seconds, or about once a minute while the tab is in the background. Each alert fires once, then waits until you re-arm it. Alerts are stored only in this browser.',
        ),
        canNotify()
          ? h(
              'p',
              { class: 'row' },
              blocked
                ? 'System notifications are blocked for this page in the browser’s settings.'
                : `System notifications are ${on ? 'on' : 'off'}.`,
              blocked
                ? null
                : h(
                    'button',
                    { type: 'button', class: 'btn', onclick: () => setNotify(!on) },
                    on ? 'Turn off' : 'Turn on',
                  ),
            )
          : null,
      );
      const qs = rules.map((r) => live.get(r.symbol)).filter((q) => q && !q.error);
      ctx.status({
        source: qs.length ? [...new Set(qs.map((q) => q.source))].join(', ') : 'Your entries',
        asOf: qs
          .map((q) => q.asOf)
          .filter(Boolean)
          .sort((a, b) => new Date(a) - new Date(b))
          .at(-1),
        stale: qs.some((q) => q.stale),
      });
    }
    const watch = ctx.quotes(
      rules.map((r) => r.symbol),
      (m) => {
        for (const [k, q] of m) live.set(k, q);
        paint();
      },
    );
    const changed = () => {
      rules = read(ctx.store);
      watch.set(rules.map((r) => r.symbol));
      paint();
    };
    ctx.on(window, 'tidewire:store', (e) => {
      if (e.detail.key === KEY) changed();
    });
    ctx.on(window, 'storage', (e) => {
      if (e.key === `tidewire:${KEY}`) changed();
    });
    ctx.el.append(form, undo, tbl.el, note);
    paint();
  },
};
