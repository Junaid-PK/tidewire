import { h, fill } from './dom.js';
/** Sortable, keyboard-navigable table that patches rows in place.
 * columns: [{ key, label, align?: 'l'|'r', value?: (row)=>sortable, render?: (row)=>string|Node|array, title?, width?, sort?: false, firstDir?: 1|-1 }]
 * opts: { columns, rowKey: (row)=>string, onRow?: (row, event)=>void, sort?: { key, dir }, onSort?, empty?: string, label: string, rowClass?: (row)=>string }
 * -> { el, set(rows), rows(), focus() } */
export function table(opts) {
  let rows = [],
    sort = opts.sort ?? null,
    active = null;
  const trs = new Map();
  const head = h('tr'),
    body = h('tbody'),
    note = h('p', { class: 'tbl-empty', hidden: true }, opts.empty ?? 'Nothing to show.');
  const tbl = h('table', { class: 'tbl', 'aria-label': opts.label }, h('thead', {}, head), body);
  const el = h('div', { class: 'tbl-wrap' }, tbl, note);
  const val = (c, r) => (c.value ? c.value(r) : r[c.key]);
  const right = (c) => (c.align ?? 'r') === 'r';
  const heads = opts.columns.map((c) => {
    const can = c.sort !== false;
    const th = h(
      'th',
      { scope: 'col', class: right(c) ? 'r' : 'l', title: c.title, style: c.width ? { width: c.width } : null },
      can
        ? h(
            'button',
            {
              type: 'button',
              class: 'th-btn',
              onclick: () => {
                sort =
                  sort?.key === c.key
                    ? { key: c.key, dir: -sort.dir }
                    : { key: c.key, dir: c.firstDir ?? (right(c) ? -1 : 1) };
                opts.onSort?.(sort);
                paint();
              },
            },
            c.label,
            h('span', { class: 'th-dir', 'aria-hidden': 'true' }),
          )
        : c.label,
    );
    head.append(th);
    return th;
  });
  function sorted() {
    const c = sort && opts.columns.find((x) => x.key === sort.key);
    if (!c) return rows;
    const none = (v) => v == null || (typeof v === 'number' && Number.isNaN(v));
    return rows
      .map((r) => [val(c, r), r])
      .sort(([a], [b]) =>
        none(a) || none(b) ? none(a) - none(b) : (typeof a === 'string' ? a.localeCompare(b) : a - b) * sort.dir,
      )
      .map((x) => x[1]);
  }
  function paint() {
    opts.columns.forEach((c, i) => {
      const on = sort?.key === c.key;
      heads[i].setAttribute('aria-sort', on ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none');
      const d = heads[i].querySelector('.th-dir');
      if (d) d.textContent = on ? (sort.dir > 0 ? '↑' : '↓') : '';
    });
    const order = sorted(),
      keep = new Set();
    order.forEach((r, i) => {
      const k = opts.rowKey(r);
      keep.add(k);
      let t = trs.get(k);
      if (!t) {
        t = {
          tr: h('tr', { tabindex: '-1', class: opts.onRow ? 'act' : '' }),
          tds: opts.columns.map((c) => h('td', { class: right(c) ? 'r' : 'l' })),
          last: [],
        };
        t.tr.append(...t.tds);
        trs.set(k, t);
        t.tr.addEventListener('click', (e) => {
          if (!e.target.closest('button,a,input,select')) {
            mark(k);
            opts.onRow?.(t.row, e);
          }
        });
        t.tr.addEventListener('focus', () => mark(k));
      }
      t.row = r;
      opts.columns.forEach((c, j) => {
        const v = c.render ? c.render(r) : (val(c, r) ?? '–');
        if (typeof v !== 'object' && t.last[j] === v) return;
        t.last[j] = typeof v === 'object' ? undefined : v;
        fill(t.tds[j], v);
      });
      t.tr.className = [opts.onRow ? 'act' : '', opts.rowClass?.(r) ?? '', k === active ? 'on' : ''].join(' ').trim();
      if (body.children[i] !== t.tr) body.insertBefore(t.tr, body.children[i] ?? null);
    });
    for (const [k, t] of trs)
      if (!keep.has(k)) {
        t.tr.remove();
        trs.delete(k);
      }
    if (!keep.has(active)) active = null;
    const first = body.firstElementChild;
    for (const t of trs.values()) t.tr.tabIndex = -1;
    const cur = trs.get(active)?.tr ?? first;
    if (cur) cur.tabIndex = 0;
    note.hidden = order.length > 0;
    tbl.hidden = order.length === 0;
  }
  function mark(k) {
    active = k;
    for (const [x, t] of trs) {
      t.tr.classList.toggle('on', x === k);
      t.tr.tabIndex = x === k ? 0 : -1;
    }
  }
  body.addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr');
    if (!tr || e.target !== tr || e.altKey || e.metaKey || e.ctrlKey) return;
    const all = [...body.children],
      i = all.indexOf(tr);
    const go = {
      ArrowDown: i + 1,
      ArrowUp: i - 1,
      Home: 0,
      End: all.length - 1,
      PageDown: Math.min(all.length - 1, i + 10),
      PageUp: Math.max(0, i - 10),
    }[e.key];
    if (go != null) {
      e.preventDefault();
      e.stopPropagation();
      all[go]?.focus();
      all[go]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && opts.onRow) {
      e.preventDefault();
      e.stopPropagation();
      for (const t of trs.values()) if (t.tr === tr) opts.onRow(t.row, e);
    }
  });
  return {
    el,
    set(next) {
      rows = next;
      paint();
    },
    rows: () => rows,
    focus() {
      (trs.get(active)?.tr ?? body.firstElementChild)?.focus();
    },
  };
}
