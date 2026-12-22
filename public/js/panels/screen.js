import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { table } from '../core/table.js';

const pos = (v) => (v > 0 ? v : null);
/** One company from /api/universe -> the figures you can filter on. A loss gives a negative P/E in the feed; that is not a multiple, so it is left blank. */
export function metrics(x) {
  return {
    ...x,
    cap: x.marketCap == null ? null : x.marketCap / 1e9,
    pe: pos(x.pe),
    fwdPe: pos(x.fwdPe),
    yield: x.dividendYield,
    move: x.changePct,
    below: x.last != null && x.yearHigh > 0 ? Math.max(0, (1 - x.last / x.yearHigh) * 100) : null,
    margin: x.netMargin,
  };
}
export const FILTERS = [
  { key: 'cap', label: 'Market value', unit: '$ billion' },
  { key: 'move', label: 'Move', unit: '%', title: 'Percent change against the previous close' },
  { key: 'pe', label: 'P/E', unit: 'last 12 months' },
  { key: 'fwdPe', label: 'Forward P/E', unit: 'next year' },
  { key: 'yield', label: 'Dividend yield', unit: '%' },
  { key: 'beta', label: 'Beta', unit: '1 = market' },
  {
    key: 'below',
    label: 'Below 52-week high',
    unit: '%',
    title: 'How far the last price is under the highest price of the past 52 weeks',
  },
  { key: 'margin', label: 'Net margin', unit: '%', title: 'Net profit as a share of revenue over the last 12 months' },
];
export const PRESETS = [
  { name: 'Pays over 3%', filters: { yield: [3, null] }, sort: { key: 'yield', dir: -1 } },
  { name: 'Within 5% of its high', filters: { below: [null, 5] }, sort: { key: 'below', dir: 1 } },
  { name: 'P/E under 15', filters: { pe: [null, 15] }, sort: { key: 'pe', dir: 1 } },
  { name: 'Beta under 0.5', filters: { beta: [null, 0.5] }, sort: { key: 'beta', dir: 1 } },
  { name: 'Net margin over 30%', filters: { margin: [30, null] }, sort: { key: 'margin', dir: -1 } },
  { name: 'Moved down 2% or more', filters: { move: [null, -2] }, sort: { key: 'move', dir: 1 } },
];
/** "1,200" -> 1200, "3%" -> 3, "" -> null, anything else -> NaN */
export function bound(text) {
  const t = String(text ?? '')
    .replace(/[,%$\s]/g, '')
    .replace('\u2212', '-');
  return t === '' ? null : /^-?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN;
}
/** Drops empty, unknown and unreadable limits, so two filter sets that do the same thing compare equal */
export function tidy(f) {
  const out = {};
  if (typeof f?.sector === 'string' && f.sector) out.sector = f.sector;
  for (const { key } of FILTERS) {
    const r = Array.isArray(f?.[key])
      ? [0, 1].map((i) => (Number.isFinite(f[key][i]) ? f[key][i] : null))
      : [null, null];
    if (r[0] != null || r[1] != null) out[key] = r;
  }
  return out;
}
/** Rows that meet every limit. Limits include their own value. A company without a figure is left out while that figure is being filtered. */
export function screen(rows, filters) {
  const f = tidy(filters),
    limits = FILTERS.filter((x) => f[x.key]).map((x) => [x.key, ...f[x.key]]);
  return rows.filter(
    (r) =>
      (!f.sector || r.sector === f.sector) &&
      limits.every(([k, lo, hi]) => r[k] != null && (lo == null || r[k] >= lo) && (hi == null || r[k] <= hi)),
  );
}
const same = (a, b) => JSON.stringify(tidy(a)) === JSON.stringify(tidy(b));

const plain = (key, label, d, title, o) => ({
  key,
  label,
  title,
  value: (r) => r[key],
  render: (r) => fmt.fixed(r[key], d),
  ...o,
});
const share = (key, label, title, o) => ({
  key,
  label,
  title,
  value: (r) => r[key],
  render: (r) => fmt.ratio(r[key], key === 'yield' ? 2 : 1),
  ...o,
});
const COLUMNS = [
  { key: 'symbol', label: 'Symbol', align: 'l', render: (r) => h('b', { title: r.name }, r.symbol) },
  { key: 'name', label: 'Name', align: 'l' },
  { key: 'sector', label: 'Sector', align: 'l' },
  { key: 'last', label: 'Last', value: (r) => r.last, render: (r) => fmt.price(r.last, r.type) },
  {
    key: 'move',
    label: 'Move',
    title: 'Percent against the previous close',
    value: (r) => r.move,
    render: (r) => h('span', { class: fmt.dir(r.move) }, fmt.pct(r.move)),
  },
  { key: 'cap', label: 'Market value', title: 'US dollars', value: (r) => r.cap, render: (r) => fmt.big(r.marketCap) },
  plain('pe', 'P/E', 1, 'Price divided by the last 12 months of earnings. Blank after a loss.', { firstDir: 1 }),
  plain('fwdPe', 'Fwd P/E', 1, 'Price divided by forecast earnings. Blank when a loss is forecast.', { firstDir: 1 }),
  share('yield', 'Yield', 'Yearly dividend as a share of the price. Blank when the feed lists none.'),
  plain('beta', 'Beta', 2, 'How much the price tends to move for each 1% in the market'),
  share('below', 'Below high', 'How far the last price is under its 52-week high', { firstDir: 1 }),
  share('margin', 'Net margin', 'Net profit as a share of revenue over the last 12 months'),
];

export default {
  id: 'screen',
  title: 'Stock screener',
  group: 'Stocks',
  commands: [
    {
      name: 'SCREEN',
      help: 'Filter a list of large US-listed companies by size, value, yield and more',
      example: 'SCREEN',
    },
  ],
  mount(ctx) {
    const { state } = ctx;
    let data = null,
      rows = [],
      filters = tidy(state.get('filters')),
      sort = state.get('sort', { key: 'cap', dir: -1 }),
      open = state.get('open', false),
      root = null,
      t;
    const bar = h('div', { class: 'row' }),
      grid = h('div', { class: 'limits', id: `screen-limits-${ctx.id}` }),
      count = h('p', { class: 'count', role: 'status' }),
      box = h('div', { class: 'scroll' }),
      inputs = new Map();

    function build() {
      t = table({
        label: 'Companies that match',
        columns: COLUMNS,
        rowKey: (r) => r.symbol,
        sort,
        onRow: (r) => ctx.setSymbol(r.symbol),
        onSort: (x) => {
          sort = x;
          state.set('sort', x);
        },
        empty: 'No company in this list meets every limit.',
      });
      fill(box, t.el);
    }
    for (const f of FILTERS) {
      const make = (i) => {
        const el = h('input', {
          class: 'field num',
          type: 'text',
          inputmode: 'decimal',
          autocomplete: 'off',
          maxlength: 12,
          placeholder: i ? 'max' : 'min',
          'aria-label': `${f.label}, ${i ? 'highest' : 'lowest'}, ${f.unit}`,
        });
        el.addEventListener('input', () => {
          const v = bound(el.value),
            bad = Number.isNaN(v);
          el.setAttribute('aria-invalid', String(bad));
          el.title = bad ? 'Type a number' : '';
          const r = [...(filters[f.key] ?? [null, null])];
          r[i] = bad ? null : v;
          set({ ...filters, [f.key]: r }, false);
        });
        return el;
      };
      inputs.set(f.key, [make(0), make(1)]);
      grid.append(
        h(
          'div',
          { class: 'limit', title: f.title },
          h('span', {}, f.label, h('small', { class: 'muted' }, ` ${f.unit}`)),
          h('div', {}, inputs.get(f.key)[0], h('span', { class: 'muted' }, 'to'), inputs.get(f.key)[1]),
        ),
      );
    }
    const sync = () => {
      for (const [k, els] of inputs)
        els.forEach((el, i) => {
          const v = filters[k]?.[i];
          el.value = v ?? '';
          el.removeAttribute('aria-invalid');
          el.title = '';
        });
    };
    function set(next, refill = true) {
      filters = tidy(next);
      state.set('filters', filters);
      if (refill) sync();
      tools();
      paint();
    }

    const sector = h('select', {
      class: 'field',
      'aria-label': 'Sector',
      onchange: () => set({ ...filters, sector: sector.value }),
    });
    const preset = h(
      'select',
      {
        class: 'field',
        'aria-label': 'Starting point',
        onchange: () => {
          const p = PRESETS[preset.value];
          if (!p) return;
          sort = p.sort;
          state.set('sort', sort);
          build();
          set(p.filters);
        },
      },
      h('option', { value: '' }, 'Start from…'),
      PRESETS.map((x, i) => h('option', { value: i }, x.name)),
    );
    const more = h('button', {
      class: 'btn',
      type: 'button',
      'aria-controls': grid.id,
      onclick: () => {
        open = !open;
        state.set('open', open);
        tools();
      },
    });
    const clear = h(
      'button',
      {
        class: 'btn quiet',
        type: 'button',
        onclick: () => {
          set({});
          sector.focus();
        },
      },
      'Clear',
    );
    function tools() {
      const n = FILTERS.filter((f) => filters[f.key]).length,
        p = PRESETS.findIndex((x) => same(x.filters, filters));
      preset.value = p < 0 ? '' : String(p);
      fill(more, n ? `Limits (${n})` : 'Limits');
      more.setAttribute('aria-expanded', String(open));
      more.setAttribute('aria-pressed', String(open));
      grid.hidden = !open;
      clear.hidden = !n && !filters.sector;
      if (!data) return;
      const names = [...new Set(data.items.map((x) => x.sector))].sort();
      if (sector.childElementCount !== names.length + 1)
        fill(
          sector,
          h('option', { value: '' }, 'All sectors'),
          names.map((x) => h('option', { value: x }, x)),
        );
      sector.value = filters.sector ?? '';
    }
    function paint() {
      if (!data) return;
      const hit = screen(rows, filters);
      t.set(hit);
      fill(
        count,
        h('b', { class: 'num' }, `${hit.length} of ${rows.length}`),
        ' large US-listed companies. A fixed list, not the whole market.',
      );
    }
    fill(bar, sector, preset, more, clear);
    ctx.loading();
    ctx.every(15e3, async () => {
      const next = await ctx.api('universe');
      if (ctx.signal.aborted) return;
      data = next;
      rows = data.items.map(metrics);
      if (!root?.isConnected) {
        root = h('div', { class: 'fillbox' }, h('div', { class: 'tools' }, bar, count, grid), box);
        build();
        sync();
        fill(ctx.el, root);
        tools();
      }
      paint();
      ctx.status({
        source: data.source,
        asOf: data.asOf,
        stale: data.stale,
        note: data.missing.length ? `No quote for ${data.missing.join(', ')}` : null,
      });
    });
  },
};
