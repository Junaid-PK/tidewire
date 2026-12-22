import { h, s, fill } from './dom.js';
import * as fmt from './fmt.js';

export const SERIES = ['--s1', '--s2', '--s3', '--s4', '--s5', '--s6'].map((v) => `var(${v})`);

export function niceTicks(lo, hi, count = 5) {
  if (!(hi > lo)) {
    const p = Math.abs(lo) * 0.01 || 1;
    lo -= p;
    hi += p;
  }
  const raw = (hi - lo) / Math.max(1, count),
    mag = 10 ** Math.floor(Math.log10(raw)),
    step = [1, 2, 2.5, 5, 10].find((m) => m * mag >= raw * 0.999) * mag;
  const out = [];
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-9; i++) out.push(+(i * step).toPrecision(12));
  return out;
}
/** Calendar-aware ticks. utc: values are calendar dates at UTC midnight. */
export function timeTicks(lo, hi, count, utc) {
  const span = hi - lo,
    H = 3600e3,
    D = 24 * H,
    g = utc ? 'getUTC' : 'get',
    out = [];
  const mk = (y, m, d = 1, hh = 0, mm = 0) => (utc ? Date.UTC(y, m, d, hh, mm) : +new Date(y, m, d, hh, mm));
  const a = new Date(lo),
    Y = a[`${g}FullYear`](),
    M = a[`${g}Month`](),
    DD = a[`${g}Date`]();
  if (span < 3 * D) {
    const step = [5, 10, 15, 30, 60, 120, 180, 240, 360, 720].find((m) => span / (m * 60e3) <= count) ?? 1440;
    for (let i = 0; ; i++) {
      const t = mk(Y, M, DD, 0, i * step);
      if (t > hi) break;
      if (t >= lo) out.push(t);
    }
    return { ticks: out, label: (t) => fmt.time(t) };
  }
  if (span < 75 * D) {
    const step = Math.max(1, Math.ceil(span / D / count));
    for (let i = 0; ; i += step) {
      const t = mk(Y, M, DD + i);
      if (t > hi) break;
      if (t >= lo) out.push(t);
    }
    return { ticks: out, label: (t) => fmt.date(t, { short: true, utc }) };
  }
  const months = span / (30.44 * D),
    step = [1, 2, 3, 6, 12, 24, 60, 120].find((m) => months / m <= count) ?? 240,
    i0 = Math.floor((Y * 12 + M) / step) * step;
  for (let i = i0; ; i += step) {
    const t = mk(Math.floor(i / 12), i % 12);
    if (t > hi) break;
    if (t >= lo) out.push(t);
  }
  const mf = new Intl.DateTimeFormat('en-GB', { month: 'short', ...(utc ? { timeZone: 'UTC' } : {}) });
  return {
    ticks: out,
    label: (t) => {
      const d = new Date(t),
        y = d[`${g}FullYear`]();
      return step >= 12 ? String(y) : d[`${g}Month`]() === 0 ? String(y) : mf.format(d);
    },
  };
}
function nearest(xs, x) {
  let a = 0,
    b = xs.length - 1;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (xs[m] < x) a = m;
    else b = m;
  }
  return Math.abs(xs[a] - x) <= Math.abs(xs[b] - x) ? a : b;
}

/** Line or area plot with axes, legend, crosshair, tooltip, arrow-key reading and a table view.
 * opts: { label (what it shows, for screen readers), series: [{ id, name, points: [[x, y|null], ...] ascending x, color?, area? }],
 *         x: { type: 'time'|'number', utc?: bool, format?: (x)=>string, ticks?: [x], label? }, y: { format, zero?, domain?: [lo,hi] }, refs?: [{ value, name }], tools?: Node }
 * Colours default to the fixed series order; pass color to keep an entity's colour stable. At most six series. */
export function linePlot(host, opts) {
  const root = h('div', { class: 'plot' }),
    bar = h('div', { class: 'plot-bar' }),
    names = h('div', { class: 'legend' }),
    extra = h('span', { class: 'plot-tools' }),
    stage = h('div', { class: 'plot-stage', tabindex: '0', role: 'img' }),
    tip = h('div', { class: 'plot-tip', hidden: true }),
    alt = h('div', { class: 'plot-table', hidden: true });
  root.append(bar, stage, alt);
  host.append(root);
  let o = opts,
    asTable = false,
    geo = null,
    cur = null,
    layer = null;
  const col = (se, i) => se.color ?? SERIES[i % SERIES.length];
  const xf = (x) =>
    o.x?.format
      ? o.x.format(x)
      : o.x?.type === 'number'
        ? fmt.fixed(x, 2)
        : o.x?.utc
          ? fmt.date(x, { utc: true })
          : `${fmt.date(x, { short: true })} ${fmt.time(x)}`;
  const yf = (v) => (v == null ? fmt.DASH : (o.y?.format ?? ((n) => fmt.fixed(n)))(v));
  const toggle = h(
    'button',
    {
      type: 'button',
      class: 'btn quiet',
      'aria-pressed': 'false',
      onclick: () => {
        asTable = !asTable;
        toggle.setAttribute('aria-pressed', String(asTable));
        toggle.textContent = asTable ? 'Chart' : 'Table';
        draw();
      },
    },
    'Table',
  );
  bar.append(names, h('span', { class: 'grow' }), extra, toggle);
  let tools = null; // the button stays put on redraw, so it keeps keyboard focus
  function draw() {
    const many = o.series.length > 1;
    names.hidden = !many;
    fill(
      names,
      many
        ? o.series.map((se, i) => h('span', { class: 'key' }, h('i', { style: { background: col(se, i) } }), se.name))
        : null,
    );
    if (tools !== o.tools) {
      tools = o.tools;
      fill(extra, tools);
    }
    stage.hidden = asTable;
    alt.hidden = !asTable;
    const xs = [...new Set(o.series.flatMap((se) => se.points.map((p) => p[0])))].sort((a, b) => a - b),
      maps = o.series.map((se) => new Map(se.points));
    if (asTable) {
      fill(
        alt,
        h(
          'table',
          { class: 'tbl' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              h('th', { class: 'l', scope: 'col' }, o.x?.label ?? (o.x?.type === 'number' ? 'x' : 'Date')),
              o.series.map((se) => h('th', { class: 'r', scope: 'col' }, se.name)),
            ),
          ),
          h(
            'tbody',
            {},
            [...xs]
              .reverse()
              .slice(0, 600)
              .map((x) =>
                h(
                  'tr',
                  {},
                  h('td', { class: 'l' }, xf(x)),
                  maps.map((m) => h('td', { class: 'r' }, yf(m.get(x)))),
                ),
              ),
          ),
        ),
      );
      return;
    }
    const W = stage.clientWidth,
      H = stage.clientHeight;
    if (W < 40 || H < 40) return;
    const ys = o.series.flatMap((se) => se.points.map((p) => p[1])).filter(Number.isFinite);
    if (!ys.length) {
      geo = null;
      fill(stage, h('p', { class: 'tbl-empty' }, 'No data for this view.'));
      return;
    }
    let lo = Math.min(...minmax(ys), ...(o.refs ?? []).map((r) => r.value)),
      hi = Math.max(...minmax(ys), ...(o.refs ?? []).map((r) => r.value));
    if (o.y?.zero) {
      lo = Math.min(0, lo);
      hi = Math.max(0, hi);
    }
    if (o.y?.domain) [lo, hi] = o.y.domain;
    else {
      const p = (hi - lo) * 0.06 || Math.abs(hi) * 0.01 || 1;
      if (!(o.y?.zero && lo === 0)) lo -= p;
      if (!(o.y?.zero && hi === 0)) hi += p;
    }
    const yt = niceTicks(lo, hi, Math.max(2, Math.floor(H / 52))),
      padR = Math.max(...yt.map((t) => yf(t).length), 4) * 7 + 12,
      padB = 22,
      padT = 8,
      padL = 10;
    const x0 = xs[0],
      x1 = xs.at(-1) === x0 ? x0 + 1 : xs.at(-1),
      X = (x) => padL + ((x - x0) / (x1 - x0)) * (W - padL - padR),
      Y = (y) => padT + (1 - (y - lo) / (hi - lo)) * (H - padT - padB);
    const count = Math.max(2, Math.floor((W - padR) / 84)),
      xt = o.x?.ticks
        ? { ticks: o.x.ticks, label: o.x.format ?? xf }
        : o.x?.type === 'number'
          ? { ticks: niceTicks(x0, x1, count), label: o.x?.format ?? ((v) => fmt.fixed(v, 0)) }
          : timeTicks(x0, x1, count, o.x?.utc);
    const path = (pts) => {
      let d = '',
        pen = false;
      for (const [x, y] of pts) {
        if (!Number.isFinite(y)) {
          pen = false;
          continue;
        }
        d += `${pen ? 'L' : 'M'}${X(x).toFixed(1)} ${Y(y).toFixed(1)}`;
        pen = true;
      }
      return d;
    };
    const base = Y(Math.max(lo, Math.min(hi, 0)));
    layer = s('g');
    let lastLabel = -1e9;
    fill(
      stage,
      s(
        'svg',
        { width: W, height: H, 'aria-hidden': 'true' },
        yt.map((t) => [
          s('line', { x1: padL, x2: W - padR, y1: Y(t), y2: Y(t), class: 'grid' }),
          s('text', { x: W - padR + 6, y: Y(t) + 4, class: 'ax' }, yf(t)),
        ]),
        xt.ticks.map((t) => {
          const px = X(t);
          if (px - lastLabel < 44 || px < padL + 8 || px > W - padR - 4) return null;
          lastLabel = px;
          return s('text', { x: px, y: H - 6, class: 'ax', 'text-anchor': 'middle' }, xt.label(t));
        }),
        o.series.map((se, i) => {
          const c = col(se, i),
            fin = se.points.filter((p) => Number.isFinite(p[1])),
            z = fin.at(-1);
          return [
            se.area && fin.length
              ? s('path', {
                  d: `${path(fin)}L${X(z[0])} ${base}L${X(fin[0][0])} ${base}Z`,
                  style: `fill:${c};opacity:.1`,
                })
              : null,
            s('path', { d: path(se.points), class: 'ln', style: `stroke:${c}` }),
            z ? s('circle', { cx: X(z[0]), cy: Y(z[1]), r: 4, class: 'dot', style: `fill:${c}` }) : null,
          ];
        }),
        (o.refs ?? []).map((r) => [
          s('line', { x1: padL, x2: W - padR, y1: Y(r.value), y2: Y(r.value), class: 'ref' }),
          s('text', { x: padL + 2, y: Y(r.value) - 5, class: 'ax halo' }, `${r.name} ${yf(r.value)}`),
        ]),
        layer,
      ),
      tip,
    );
    geo = { xs, maps, X, Y, W, H, padT, padB, padR };
    stage.setAttribute(
      'aria-label',
      `${o.label ?? 'Chart'}. ${o.series
        .map((se) => {
          const z = se.points.findLast((p) => Number.isFinite(p[1]));
          return z ? `${se.name}: ${yf(z[1])} at ${xf(z[0])}` : '';
        })
        .join('. ')}. Use left and right arrows to read values.`,
    );
    if (cur != null) show(Math.min(cur, xs.length - 1));
  }
  function show(i) {
    if (!geo) return;
    cur = i;
    const { xs, maps, X, Y, W, H, padT, padB } = geo,
      x = xs[i],
      px = X(x);
    fill(
      layer,
      s('line', { x1: px, x2: px, y1: padT, y2: H - padB, class: 'cross' }),
      maps.map((m, k) => {
        const y = m.get(x);
        return Number.isFinite(y)
          ? s('circle', { cx: px, cy: Y(y), r: 4, class: 'dot', style: `fill:${col(o.series[k], k)}` })
          : null;
      }),
    );
    fill(
      tip,
      h('div', { class: 'tip-x' }, xf(x)),
      o.series.map((se, k) =>
        h(
          'div',
          { class: 'tip-row' },
          h('i', { style: { background: col(se, k) } }),
          h('b', {}, yf(maps[k].get(x))),
          h('span', {}, se.name),
        ),
      ),
    );
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = `${px + 14 + tw > W ? Math.max(0, px - tw - 14) : px + 14}px`;
    tip.style.top = `${padT + 4}px`;
  }
  const hide = () => {
    cur = null;
    tip.hidden = true;
    if (layer) layer.replaceChildren();
  };
  stage.addEventListener('pointermove', (e) => {
    if (!geo) return;
    const r = stage.getBoundingClientRect(),
      f = (e.clientX - r.left - 10) / (r.width - geo.padR - 10);
    const x = geo.xs[0] + Math.max(0, Math.min(1, f)) * (geo.xs.at(-1) - geo.xs[0]);
    show(nearest(geo.xs, x));
  });
  stage.addEventListener('pointerleave', hide);
  stage.addEventListener('blur', hide);
  stage.addEventListener('keydown', (e) => {
    if (!geo || e.altKey || e.metaKey || e.ctrlKey) return;
    const n = geo.xs.length,
      step = e.shiftKey ? 10 : 1,
      i = { ArrowLeft: (cur ?? n) - step, ArrowRight: (cur ?? -1) + step, Home: 0, End: n - 1 }[e.key];
    if (i == null) return;
    e.preventDefault();
    e.stopPropagation();
    show(Math.max(0, Math.min(n - 1, i)));
  });
  const ro = new ResizeObserver(() => draw());
  ro.observe(stage);
  draw();
  return {
    update(next) {
      o = { ...o, ...next };
      draw();
    },
    destroy() {
      ro.disconnect();
      root.remove();
    },
  };
}
function minmax(a) {
  let lo = Infinity,
    hi = -Infinity;
  for (const v of a) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

/** Horizontal bars in plain HTML. items: [{ label, value, color?, title? }]. diverging: grow both ways from zero in up/down colours. */
export function barList(items, { format = (v) => fmt.fixed(v), diverging = false, label = '' } = {}) {
  const max = Math.max(...items.map((i) => Math.abs(i.value) || 0), 1e-12);
  return h(
    'div',
    { class: `bars${diverging ? ' div' : ''}`, role: 'list', 'aria-label': label },
    items.map((it) => {
      const w = (Math.abs(it.value || 0) / max) * 100,
        c = it.color ?? (diverging ? (it.value < 0 ? 'var(--down-fill)' : 'var(--up-fill)') : 'var(--s1)');
      return h(
        'div',
        { class: 'bar-row', role: 'listitem', title: it.title ?? `${it.label}: ${format(it.value)}` },
        h('span', { class: 'bar-l' }, it.label),
        h(
          'span',
          { class: 'bar-t' },
          h('i', { class: it.value < 0 ? 'n' : 'p', style: { width: `${diverging ? w / 2 : w}%`, background: c } }),
        ),
        h('span', { class: 'bar-v num' }, format(it.value)),
      );
    }),
  );
}
/** Small trend line, coloured by its own direction unless color is given */
export function spark(values, { width = 72, height = 20, color, label } = {}) {
  const v = (values ?? []).filter(Number.isFinite);
  const svg = s('svg', {
    width,
    height,
    class: 'spark',
    role: 'img',
    'aria-label': label ?? (v.length > 1 ? `Trend ${fmt.pct((v.at(-1) / v[0] - 1) * 100)}` : 'No trend data'),
  });
  if (v.length < 2) return svg;
  const [lo, hi] = minmax(v),
    Y = (y) => 2 + (1 - (y - lo) / (hi - lo || 1)) * (height - 4);
  svg.append(
    s('path', {
      d: v
        .map((y, i) => `${i ? 'L' : 'M'}${((i / (v.length - 1)) * (width - 2) + 1).toFixed(1)} ${Y(y).toFixed(1)}`)
        .join(''),
      style: `fill:none;stroke-width:1.5;stroke-linejoin:round;stroke:${color ?? (v.at(-1) >= v[0] ? 'var(--up-fill)' : 'var(--down-fill)')}`,
    }),
  );
  return svg;
}
