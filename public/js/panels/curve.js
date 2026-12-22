import { h, s, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { linePlot } from '../core/plot.js';
import { table } from '../core/table.js';

const EVERY = 15 * 60e3;
const COLOR = { '1D': 'var(--s2)', '1W': 'var(--s3)', '1M': 'var(--s4)', '3M': 'var(--s5)', '1Y': 'var(--s6)' };
// A log scale gives the months as much room as the decades
const X = (months) => Math.log(months);
const FIRST = [1, 360, 12, 120, 24, 60, 3, 6, 240, 36, 84, 2, 4, 1.5]; // which tenors keep their label when space is short

/** linePlot skips labels close to its edges, exactly where the 1-month and 30-year points are, so tenors are labelled here at their real positions. */
function drawTenors(stage, tenors) {
  const svg = stage.querySelector('svg'),
    grid = svg?.querySelector('.grid'),
    line = svg?.querySelector('.ln');
  if (!grid || !line) return;
  const a = Number(grid.getAttribute('x1')),
    b = Number(grid.getAttribute('x2')),
    H = svg.clientHeight,
    lo = X(tenors[0].months),
    hi = X(tenors.at(-1).months),
    used = [];
  const at = (t) => a + ((X(t.months) - lo) / (hi - lo)) * (b - a),
    rank = (t) => FIRST.indexOf(t.months) + 1 || 99;
  const labels = [...tenors]
    .sort((p, q) => rank(p) - rank(q))
    .filter((t) => {
      const x = at(t);
      return used.every((u) => Math.abs(u - x) >= 30) && used.push(x);
    });
  svg.insertBefore(
    s(
      'g',
      {},
      line.cloneNode(), // the latest curve again, on top of the older ones
      [...line.getAttribute('d').matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map(([, cx, cy]) =>
        s('circle', { cx, cy, r: 2.5, style: 'fill:var(--s1)' }),
      ),
      tenors.map((t) => s('line', { x1: at(t), x2: at(t), y1: H - 22, y2: H - 18, class: 'tick' })),
      labels.map((t) => s('text', { x: at(t), y: H - 6, class: 'ax', 'text-anchor': 'middle' }, t.label)),
    ),
    svg.lastElementChild,
  );
}

export default {
  id: 'curve',
  title: 'US Treasury yield curve',
  group: 'Rates and macro',
  commands: [
    {
      name: 'CURVE',
      help: 'US Treasury yields by maturity, against earlier dates, and the 10-year spreads',
      example: 'CURVE',
    },
  ],
  mount(ctx) {
    let data = null,
      ui = null,
      view = ctx.state.get('view', 'curve'),
      on = new Set(ctx.state.get('compare', ['1M', '1Y'])),
      plot = null,
      watch = null;
    ctx.loading();
    const seg = (id, text) =>
      h(
        'button',
        {
          type: 'button',
          'data-v': id,
          onclick: () => {
            view = id;
            ctx.state.set('view', id);
            draw();
          },
        },
        text,
      );
    function build() {
      const signedBp = (v) => (v == null ? fmt.DASH : h('span', { class: fmt.dir(v) }, fmt.signed(v, 0)));
      const col = (i) => ({
        key: data.compare[i].id,
        label: data.compare[i].label,
        sort: false,
        render: (r) => signedBp(r.change[i]),
        title: data.compare[i].date
          ? `Change in basis points since ${fmt.date(data.compare[i].date)}. 100 basis points are 1 percentage point.`
          : 'No earlier rate to compare with',
      });
      const make = (name, label, now) =>
        table({
          label: name,
          rowKey: (r) => r.key,
          empty: 'No rates for this date.',
          columns: [
            { key: 'key', label, align: 'l', sort: false, render: (r) => r.name },
            { key: 'now', label: now, sort: false, render: (r) => r.show },
            ...data.compare.map((_, i) => col(i)),
          ],
        });
      ui = {
        seg: h(
          'div',
          { class: 'seg', role: 'group', 'aria-label': 'View' },
          seg('curve', 'Curve'),
          seg('spread', 'Spreads'),
        ),
        cmp: h('div', { class: 'row cmp', role: 'group', 'aria-label': 'Compare with an earlier date' }),
        host: h('div', { class: 'cv-plot' }),
        tenors: make('Yield by maturity and change in basis points', 'Maturity', 'Yield'),
        spreads: make('Yield gaps and change in basis points', 'Gap', 'Now'),
        side: h('div', { class: 'cv-side' }),
        day: data.latest.date,
      };
      ui.root = h(
        'div',
        { class: 'cv' },
        h('div', { class: 'tools' }, ui.seg, ui.cmp),
        h('div', { class: 'cv-main' }, ui.host, ui.side),
      );
      fill(ctx.el, ui.root);
      size(ctx.el.clientWidth, ctx.el.clientHeight);
    }
    function size(w, hgt) {
      ui?.root.classList.toggle('wide', w >= 640 && hgt >= 240);
    }
    function draw() {
      const curve = view === 'curve',
        { tenors, latest, compare, spreads } = data;
      for (const b of ui.seg.children) b.setAttribute('aria-pressed', String(b.dataset.v === view));
      ui.cmp.hidden = !curve;
      ui.root.classList.toggle('gaps', !curve);
      fill(
        ui.cmp,
        h('span', { class: 'soft' }, 'Compare with'),
        compare.map((c) =>
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              'aria-pressed': String(on.has(c.id)),
              disabled: !c.date,
              title: c.date ? fmt.date(c.date) : 'No rates that far back',
              onclick: () => {
                on.has(c.id) ? on.delete(c.id) : on.add(c.id);
                ctx.state.set('compare', [...on]);
                draw();
              },
            },
            c.label,
          ),
        ),
      );
      watch?.disconnect();
      plot?.destroy();
      const pts = (y) => tenors.map((t, i) => [X(t.months), y[i]]),
        byX = new Map(tenors.map((t) => [X(t.months), t.label]));
      if (curve) {
        plot = linePlot(ui.host, {
          label: `US Treasury yields by maturity on ${fmt.date(latest.date)}`,
          x: { type: 'number', ticks: [], format: (x) => byX.get(x) ?? '', label: 'Maturity' },
          y: { format: (v) => fmt.ratio(v, 2) },
          series: [
            { id: 'now', name: fmt.date(latest.date), points: pts(latest.y), color: 'var(--s1)' },
            ...compare
              .filter((c) => on.has(c.id) && c.date)
              .map((c) => ({
                id: c.id,
                name: `${c.label} earlier, ${fmt.date(c.date)}`,
                points: pts(c.y),
                color: COLOR[c.id],
              })),
          ],
        });
        const stage = ui.host.querySelector('.plot-stage');
        watch = new MutationObserver(() => drawTenors(stage, tenors));
        watch.observe(stage, { childList: true });
        drawTenors(stage, tenors);
      } else
        plot = linePlot(ui.host, {
          label: 'Treasury yield gaps over time',
          x: { type: 'time', utc: true },
          y: { format: (v) => `${fmt.signed(v, 0)} bp` },
          refs: [{ value: 0, name: 'Equal yields,' }],
          series: spreads.map((p, i) => ({ id: p.id, name: p.name, points: p.points, color: `var(--s${i + 1})` })),
        });
      ui.tenors.set(
        tenors.map((t, i) => ({
          key: t.label,
          name: t.label,
          show: fmt.ratio(latest.y[i], 2),
          change: compare.map((c) => c.change[i]),
        })),
      );
      ui.spreads.set(spreads.map((p, i) => ({ key: p.id, name: p.name, show: fmt.bp(p.now, 0), change: p.change })));
      fill(
        ui.side,
        h(
          'p',
          { class: 'cap soft' },
          curve
            ? `Yield on ${fmt.date(latest.date)}, and its change in basis points over`
            : `Gap between two yields on ${fmt.date(latest.date)}, and its change in basis points over`,
        ),
        (curve ? ui.tenors : ui.spreads).el,
      );
    }
    const poll = ctx.every(EVERY, async () => {
      const next = await ctx.api('curve');
      if (ctx.signal.aborted) return;
      const fresh = !data || next.latest.date !== data.latest.date || next.missing !== data.missing;
      data = next;
      if (!ui || ui.day !== data.latest.date) build();
      if (fresh || !plot) draw();
      ctx.status({
        source: data.source,
        asOf: data.asOf,
        stale: data.stale,
        note: data.missing ?? 'Par yields, set from bid prices near 3:30 pm in New York',
      });
    });
    ctx.on(document, 'visibilitychange', () => {
      if (!document.hidden && !data) poll.now();
    }); // opened in a background tab, the first run is skipped
    ctx.onResize(size);
    return {
      destroy() {
        watch?.disconnect();
        plot?.destroy();
      },
    };
  },
};
