import { h, fill, link } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { linePlot, spark } from '../core/plot.js';

const EVERY = 30 * 60e3,
  RANGES = [
    ['1Y', 1],
    ['5Y', 5],
    ['10Y', 10],
    ['All', null],
  ];
const HOW = {
  yoy: 'Percent change from the same month a year earlier, worked out here from the published level.',
  mom: 'Percent change from the month before, worked out here from the published level.',
  diff: 'Change from the month before, worked out here from the published level.',
};
const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
/** The period a reading covers. FRED dates monthly and quarterly readings by their first day. */
export function period(date, freq) {
  if (date == null) return fmt.DASH;
  const d = new Date(date);
  return freq === 'm'
    ? MONTH.format(d)
    : freq === 'q'
      ? `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`
      : fmt.date(d, { utc: true });
}
/** Units: % percent, K thousands, n a plain count shown in thousands, i index points */
export function reading(v, { unit, dp, how }) {
  if (v == null) return fmt.DASH;
  const moves = how === 'mom' || how === 'diff';
  if (unit === '%') return moves ? fmt.pct(v, dp) : fmt.ratio(v, dp);
  if (unit === 'i') return fmt.fixed(v, dp);
  return `${(moves ? fmt.signed : fmt.fixed)(unit === 'n' ? v / 1000 : v, 0)}K`;
}
export const delta = (v, { unit, dp }) =>
  v == null
    ? fmt.DASH
    : unit === '%'
      ? `${fmt.signed(v, dp)} pt`
      : unit === 'i'
        ? fmt.signed(v, dp)
        : `${fmt.signed(unit === 'n' ? v / 1000 : v, 0)}K`;
/** Points from the last n years of a series, counted back from its newest reading */
export function lastYears(points, n) {
  if (n == null || !points.length) return points;
  const d = new Date(points.at(-1)[0]),
    from = Date.UTC(d.getUTCFullYear() - n, d.getUTCMonth(), d.getUTCDate());
  return points.filter((p) => p[0] >= from);
}

export default {
  id: 'macro',
  title: 'Economic data',
  group: 'Rates and macro',
  commands: [
    {
      name: 'MACRO',
      help: 'US prices, jobs, growth, housing and money: latest readings and history',
      example: 'MACRO',
    },
  ],
  mount(ctx) {
    let data = null,
      ui = null,
      plot = null,
      chosen = ctx.state.get('series', 'CPIAUCNS'),
      range = ctx.state.get('range', '5Y'),
      shown = null,
      turn = 0;
    ctx.loading();
    function build() {
      ui = {
        body: h('table', { class: 'tbl', 'aria-label': 'US economic data' }),
        rows: new Map(),
        text: h('div', { class: 'about' }),
        host: h('div', { class: 'mc-plot' }),
        seg: h(
          'div',
          { class: 'seg', role: 'group', 'aria-label': 'Years shown' },
          RANGES.map(([id]) =>
            h(
              'button',
              {
                type: 'button',
                'data-r': id,
                onclick: () => {
                  range = id;
                  ctx.state.set('range', id);
                  draw();
                },
              },
              id,
            ),
          ),
        ),
      };
      ui.detail = h('section', { class: 'mc-detail', 'aria-label': 'History' }, ui.host);
      ui.root = h('div', { class: 'mc' }, h('div', { class: 'mc-list' }, ui.body), ui.detail);
      fill(ctx.el, ui.root);
      size(ctx.el.clientWidth, ctx.el.clientHeight);
    }
    function size(w, hgt) {
      if (!ui) return;
      ui.root.classList.toggle('wide', w >= 1000 && hgt >= 300);
      ui.root.classList.toggle('tall', w < 1000 && hgt >= 320);
    }
    function list() {
      const held = ui.body.contains(document.activeElement) ? chosen : null;
      ui.rows.clear();
      const row = (d) => {
        const bad = d.error,
          tr = h(
            'tr',
            { class: 'act', tabindex: '-1', onclick: () => choose(d.id) },
            h('td', { class: 'l' }, d.name),
            h('td', { class: 'r now' }, reading(d.latest, d)),
            h('td', { class: 'l soft', title: bad }, bad ? 'Did not load' : period(d.date, d.freq)),
            h(
              'td',
              { class: 'r prev soft', title: d.prevDate ? `Reading for ${period(d.prevDate, d.freq)}` : null },
              reading(d.prev, d),
              d.skipped ? h('small', {}, ` ${period(d.prevDate, d.freq)}`) : null,
            ),
            h('td', { class: 'r' }, h('span', { class: fmt.dir(d.change) }, delta(d.change, d))),
            h(
              'td',
              { class: 'r trend' },
              d.trend?.length > 1
                ? spark(d.trend, {
                    height: 16,
                    label: `Over two years, from ${reading(d.trend[0], d)} to ${reading(d.trend.at(-1), d)}`,
                  })
                : null,
            ),
          );
        ui.rows.set(d.id, tr);
        return tr;
      };
      fill(
        ui.body,
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            [
              ['l', 'Series'],
              ['r', 'Latest'],
              ['l', 'Period'],
              ['r prev', 'Previous', 'The reading before the latest one'],
              ['r', 'Change', 'Latest less previous. pt means percentage points.'],
              ['r trend', 'Two years'],
            ].map(([c, t, title]) => h('th', { class: c, scope: 'col', title }, t)),
          ),
        ),
        [...Map.groupBy(data.items, (d) => d.group)].map(([g, items]) =>
          h(
            'tbody',
            {},
            h('tr', { class: 'grp' }, h('th', { class: 'l', colspan: '6', scope: 'rowgroup' }, g)),
            items.map(row),
          ),
        ),
      );
      mark();
      if (held) ui.rows.get(held)?.focus({ preventScroll: true });
    }
    function mark() {
      for (const [id, tr] of ui.rows) {
        const on = id === chosen;
        tr.classList.toggle('on', on);
        tr.tabIndex = on ? 0 : -1;
        if (on) tr.setAttribute('aria-current', 'true');
        else tr.removeAttribute('aria-current');
      }
    }
    function choose(id, look = true) {
      chosen = id;
      ctx.state.set('series', id);
      mark();
      load();
      if (look) ui.detail.scrollIntoView({ block: 'nearest' });
    }
    async function load() {
      const id = chosen,
        my = ++turn,
        d = data.items.find((x) => x.id === id);
      if (shown?.id !== id) {
        plot?.destroy();
        plot = shown = null;
        fill(ui.host, h('p', { class: 'tbl-empty' }, `Loading ${d.name}…`));
      }
      try {
        const next = await ctx.api('macro/series', { id });
        if (my !== turn || ctx.signal.aborted) return;
        shown = next;
        draw();
      } catch (e) {
        if (my !== turn || ctx.signal.aborted || e.name === 'AbortError' || shown) return;
        fill(
          ui.host,
          h(
            'div',
            { class: 'notice' },
            h('p', {}, e.message),
            h('button', { type: 'button', class: 'btn', onclick: load }, 'Try again'),
          ),
        );
      }
    }
    function draw() {
      if (!shown) return;
      const d = shown,
        points = lastYears(d.points, RANGES.find((r) => r[0] === range)?.[1]),
        vals = points.map((p) => p[1]).filter((v) => v != null),
        gaps = d.gaps.filter((g) => points.length && Date.parse(g) >= points[0][0]);
      for (const b of ui.seg.children) b.setAttribute('aria-pressed', String(b.dataset.r === range));
      fill(
        ui.text,
        h('b', {}, d.name),
        '. ',
        HOW[d.how] ? `${HOW[d.how]} ` : '',
        d.text,
        ' ',
        gaps.length ? `No figure for ${gaps.map((g) => period(g, d.freq)).join(', ')}. ` : '',
        link(`https://fred.stlouisfed.org/series/${d.id}`, `FRED ${d.id}`),
      );
      if (!plot) fill(ui.host);
      const o = {
        label: d.name,
        series: [{ id: d.id, name: d.name, points, color: 'var(--s1)' }],
        x: { type: 'time', utc: true, format: (x) => period(x, d.freq) },
        y: { format: (v) => reading(v, d) },
        refs: vals.some((v) => v < 0) && vals.some((v) => v > 0) ? [{ value: 0, name: 'No change,' }] : [],
        tools: [ui.text, ui.seg],
      };
      if (plot) plot.update(o);
      else plot = linePlot(ui.host, o);
    }
    ctx.on(ctx.el, 'keydown', (e) => {
      const tr = e.target;
      if (!ui || !tr.matches?.('.mc-list tr.act') || e.altKey) return;
      const ids = [...ui.rows.keys()],
        i = ids.findIndex((id) => ui.rows.get(id) === tr);
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: ids.length - 1, Enter: i, ' ': i }[e.key];
      if (to == null) return;
      e.preventDefault();
      e.stopPropagation();
      if (!ids[to]) return;
      choose(ids[to], e.key === 'Enter' || e.key === ' ');
      ui.rows.get(ids[to]).focus({ preventScroll: true });
      if (e.key !== 'Enter' && e.key !== ' ') ui.rows.get(ids[to]).scrollIntoView({ block: 'nearest' });
    });
    const poll = ctx.every(EVERY, async () => {
      const next = await ctx.api('macro');
      if (ctx.signal.aborted) return;
      data = next;
      if (!data.items.some((d) => d.id === chosen)) chosen = data.items[0].id;
      if (!ui) build();
      list();
      load();
      const lost = data.items.filter((d) => d.error).length;
      ctx.status({
        source: data.source,
        asOf: data.asOf,
        stale: data.stale,
        note: lost ? `${lost} of ${data.items.length} series did not load` : 'Each reading shows its own period',
      });
    });
    ctx.on(document, 'visibilitychange', () => {
      if (!document.hidden && !data) poll.now();
    }); // opened in a background tab, the first run is skipped
    ctx.onResize(size);
    return {
      destroy() {
        plot?.destroy();
      },
    };
  },
};
