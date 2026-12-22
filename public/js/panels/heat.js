import { h, fill, cssVar } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { extNow, latest } from './watch.js';

const LIMIT = 3;
/** Squarified treemap (Bruls, Huizing, van Wijk). items: [{ value }] -> [{ item, x, y, w, h }] filling the box, areas in proportion to value. */
export function squarify(items, x, y, w, h) {
  const list = items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value),
    out = [];
  let left = list.reduce((n, i) => n + i.value, 0);
  if (!(w > 0 && h > 0) || !left) return out;
  for (let i = 0; i < list.length;) {
    const side = Math.min(w, h),
      unit = (w * h) / left; // pixels per unit of value in what remains
    const worst = (sum, max, min) => {
      const s2 = (sum * unit) ** 2,
        d2 = side * side * unit;
      return Math.max((d2 * max) / s2, s2 / (d2 * min));
    };
    let n = 1,
      sum = list[i].value;
    while (i + n < list.length) {
      const v = list[i + n].value;
      if (worst(sum + v, list[i].value, v) > worst(sum, list[i].value, list[i + n - 1].value)) break;
      sum += v;
      n++;
    }
    const thick = (sum * unit) / side;
    let at = 0;
    for (const it of list.slice(i, i + n)) {
      const len = (it.value / sum) * side;
      out.push(w >= h ? { item: it, x, y: y + at, w: thick, h: len } : { item: it, x: x + at, y, w: len, h: thick });
      at += len;
    }
    if (w >= h) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
    left -= sum;
    i += n;
  }
  return out;
}
/** Sectors first, companies inside. -> { sectors: [{ name, x, y, w, h, head }], tiles: [{ item, x, y, w, h }] }. head is the height kept for the sector name. */
export function layout(items, w, h, headH = 16) {
  const by = Map.groupBy(
      items.filter((i) => i.value > 0),
      (i) => i.sector,
    ),
    groups = [...by].map(([name, kids]) => ({ name, kids, total: kids.reduce((n, k) => n + k.value, 0) })),
    all = groups.reduce((n, g) => n + g.total, 0);
  // A heading takes room from its sector, so give each sector that much more until the tiles compare fairly between sectors too.
  let boxes = [];
  for (const g of groups) g.value = g.total;
  const inner = (b) => b.w * (b.h - b.head);
  for (let i = 0; i < 12; i++) {
    boxes = squarify(groups, 0, 0, w, h).map((b) => ({ ...b, head: b.w >= 56 && b.h >= 48 ? headH : 0 }));
    const sum = boxes.reduce((n, b) => n + inner(b), 0);
    let off = 0;
    for (const b of boxes) {
      const want = b.item.total / all,
        have = inner(b) / sum;
      off = Math.max(off, Math.abs(have / want - 1));
      if (i < 11) b.item.value *= want / have;
    }
    if (off < 0.01) break;
  }
  const sectors = boxes.map((b) => ({ name: b.item.name, x: b.x, y: b.y, w: b.w, h: b.h, head: b.head })),
    tiles = boxes.flatMap((b) => squarify(b.item.kids, b.x, b.y + b.head, b.w, b.h - b.head));
  return { sectors, tiles };
}
/** Percent move -> -1..1 on a scale that stops at plus or minus 3% */
export const tone = (pct, limit = LIMIT) => Math.max(-1, Math.min(1, pct / limit));
/** Index of the nearest tile centre in a direction, or -1 */
export function nearest(tiles, i, key) {
  const c = (t) => [t.x + t.w / 2, t.y + t.h / 2],
    [cx, cy] = c(tiles[i]);
  let best = -1,
    score = Infinity;
  tiles.forEach((t, k) => {
    if (k === i) return;
    const [x, y] = c(t),
      dx = x - cx,
      dy = y - cy;
    const [along, across] = { ArrowRight: [dx, dy], ArrowLeft: [-dx, dy], ArrowDown: [dy, dx], ArrowUp: [-dy, dx] }[
      key
    ];
    if (along > 0.5 && along + 2 * Math.abs(across) < score) {
      score = along + 2 * Math.abs(across);
      best = k;
    }
  });
  return best;
}
export const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const lum = (c) => {
  const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
/** The theme ink that reads best on bg. In the middle of the scale none reaches 4.5:1, and only there plain black or white steps in. */
export function inkOn(bg, inks) {
  const best = (list) => list.reduce((a, b) => (contrast(b, bg) > contrast(a, bg) ? b : a));
  const i = best(inks);
  return contrast(i, bg) >= 4.5
    ? i
    : best([
        [0, 0, 0],
        [255, 255, 255],
      ]);
}

export default {
  id: 'heat',
  title: 'Heat map',
  group: 'Markets',
  commands: [
    {
      name: 'HEAT',
      help: 'Large US-listed companies by sector, sized by market value and coloured by today’s move',
      example: 'HEAT',
    },
  ],
  mount(ctx) {
    let data = null,
      tiles = [],
      ext = ctx.state.get('ext', false),
      at = ctx.state.get('at'),
      colors;
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Which move to show' }),
      legend = h('div', {
        class: 'scale',
        role: 'img',
        'aria-label': `Colour scale from ${fmt.pct(-LIMIT, 0)} or lower to ${fmt.pct(LIMIT, 0)} or higher`,
      });
    const map = h('div', {
        class: 'map',
        role: 'group',
        'aria-label': 'Companies by sector. Use the arrow keys to move between them.',
      }),
      tip = h('div', { class: 'plot-tip', hidden: true });
    const els = new Map();
    let root = null;

    const move = (x) => (ext ? (extNow(x)?.changePct ?? null) : x.changePct);
    function palette() {
      const v = (n) => rgb(cssVar(n));
      colors = {
        mid: v('--mid'),
        up: v('--up-fill'),
        down: v('--down-fill'),
        none: v('--land'),
        inks: ['--text', '--hull', '--raise'].map(v),
      };
    }
    function paintOf(pct) {
      const bg = pct == null ? colors.none : mix(colors.mid, pct < 0 ? colors.down : colors.up, Math.abs(tone(pct)));
      return { background: `rgb(${bg})`, color: `rgb(${inkOn(bg, colors.inks)})` };
    }
    function describe(x) {
      const e = extNow(x),
        closed = /^\d{4}-\d\d-\d\d$/.test(x.asOf ?? '');
      const row = (k, v, c) => [h('span', {}, k), h('b', { class: c }, v)];
      return [
        h('div', {}, h('b', { class: 'num' }, x.symbol), ` ${x.name}`),
        h('div', { class: 'tip-x' }, x.sector),
        h(
          'div',
          { class: 'facts' },
          row('Last', fmt.price(x.last, x.type)),
          row(closed ? fmt.date(x.asOf, { short: true }) : 'Today', fmt.pct(x.changePct), fmt.dir(x.changePct)),
          e
            ? row(e.session === 'pre' ? 'Pre-market' : 'After hours', fmt.pct(e.changePct), fmt.dir(e.changePct))
            : null,
          row('Market value', `$${fmt.big(x.marketCap)}`),
        ),
      ];
    }
    function showTip(t) {
      if (!t) {
        tip.hidden = true;
        return;
      }
      fill(tip, describe(t.item.x));
      tip.hidden = false;
      const { offsetWidth: w, offsetHeight: hh } = tip,
        W = map.clientWidth,
        H = map.clientHeight;
      const right = t.x + t.w + 6,
        x = right + w <= W ? right : t.x - w - 6 >= 0 ? t.x - w - 6 : Math.max(0, Math.min(W - w, t.x));
      tip.style.left = `${x}px`;
      tip.style.top = `${Math.max(0, Math.min(H - hh, t.y))}px`;
    }
    const tileOf = (e) => {
      const b = e.target.closest?.('.tile');
      return b ? tiles.find((t) => t.item.symbol === b.dataset.sym) : null;
    };

    function draw() {
      if (!data || !map.isConnected) return;
      const W = map.clientWidth,
        H = map.clientHeight;
      if (W < 20 || H < 20) return;
      palette();
      const res = layout(
        data.items.map((x) => ({ x, symbol: x.symbol, sector: x.sector, value: x.marketCap })),
        W,
        H,
      );
      tiles = res.tiles;
      map.querySelectorAll('.sector').forEach((e) => e.remove());
      for (const s of res.sectors)
        if (s.head)
          map.append(
            h(
              'div',
              {
                class: 'sector',
                title: s.name,
                style: { left: `${s.x}px`, top: `${s.y}px`, width: `${s.w}px`, height: `${s.head}px` },
              },
              s.name,
            ),
          );
      const keep = new Set(tiles.map((t) => t.item.symbol));
      for (const [k, b] of els)
        if (!keep.has(k)) {
          b.remove();
          els.delete(k);
        }
      if (!keep.has(at)) at = tiles[0]?.item.symbol;
      for (const t of tiles) {
        const { x, symbol } = t.item,
          v = move(x),
          big = t.w >= 74 && t.h >= 46,
          sz = big ? 14 : 11,
          cw = sz * 0.61;
        let b = els.get(symbol);
        if (!b) {
          b = h('button', { type: 'button', class: 'tile', data: { sym: symbol } });
          els.set(symbol, b);
        }
        if (b.parentNode !== map) map.append(b);
        b.tabIndex = symbol === at ? 0 : -1;
        b.setAttribute(
          'aria-label',
          `${symbol}, ${x.name}, ${x.sector}, ${v == null ? 'no move to show' : fmt.pct(v)}, market value ${fmt.big(x.marketCap)}`,
        );
        Object.assign(b.style, {
          left: `${t.x}px`,
          top: `${t.y}px`,
          width: `${t.w}px`,
          height: `${t.h}px`,
          fontSize: `${sz}px`,
          ...paintOf(v),
        });
        const name = t.h >= sz + 5 && t.w >= symbol.length * cw + 6,
          text = fmt.pct(v),
          second = name && t.h >= sz + 19 && t.w >= text.length * 6.7 + 6;
        fill(b, name ? h('b', {}, symbol) : null, second ? h('span', {}, text) : null);
      }
      map.append(tip);
      tip.hidden = true;
      if (map.contains(document.activeElement))
        showTip(tiles.find((t) => t.item.symbol === document.activeElement.dataset.sym));
      fill(
        legend,
        h('span', {}, fmt.pct(-LIMIT, 0)),
        [-3, -2, -1, 0, 1, 2, 3].map((v) => h('i', { style: { background: paintOf(v).background } })),
        h('span', {}, fmt.pct(LIMIT, 0)),
      );
    }
    function render() {
      const live = data.items.filter((x) => extNow(x)),
        day = /^\d{4}-\d\d-\d\d$/.test(data.asOf ?? '') ? `Close ${fmt.date(data.asOf, { short: true })}` : 'Today';
      if (!live.length) ext = false; // nothing outside regular hours, so the switch goes away and the map shows the session
      const pre = live[0] && extNow(live[0]).session === 'pre',
        label = pre ? 'Pre-market' : 'After hours';
      const btn = (text, on, title) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(ext === on),
            title,
            onclick: (e) => {
              ext = on;
              ctx.state.set('ext', on);
              render();
              seg.children[on ? 1 : 0]?.focus();
            },
          },
          text,
        );
      if (live.length) {
        const had = [...seg.children].indexOf(document.activeElement);
        fill(seg, btn(day, false), btn(label, true, 'Move since the last close'));
        if (had >= 0) seg.children[had]?.focus();
      } else fill(seg, h('button', { type: 'button', disabled: true, 'aria-pressed': 'true' }, day));
      const gone = data.items.filter((x) => !(x.marketCap > 0)).length + data.missing.length;
      const note = [
        ext
          ? `${live.length} of ${data.items.length} have traded ${pre ? 'before the open' : 'after the close'}`
          : `${data.total} large US-listed companies`,
        gone ? `${gone} not drawn, no quote or market value` : null,
      ]
        .filter(Boolean)
        .join(', ');
      ctx.status({
        source: data.source,
        asOf: ext ? latest(live.map((x) => extNow(x).asOf)) : data.asOf,
        stale: data.stale,
        note,
      });
      draw();
    }
    ctx.on(map, 'pointerover', (e) => showTip(tileOf(e)));
    ctx.on(map, 'pointerleave', () => showTip(null));
    ctx.on(map, 'focusin', (e) => {
      const t = tileOf(e);
      if (!t) return;
      els.get(at)?.setAttribute('tabindex', '-1');
      at = t.item.symbol;
      ctx.state.set('at', at);
      els.get(at).tabIndex = 0;
      showTip(t);
    });
    ctx.on(map, 'focusout', () => showTip(null));
    ctx.on(map, 'click', (e) => {
      const t = tileOf(e);
      if (t) ctx.setSymbol(t.item.symbol);
    });
    ctx.on(map, 'keydown', (e) => {
      if (e.altKey || !/^Arrow/.test(e.key)) return;
      const i = tiles.findIndex((t) => t.item.symbol === e.target.dataset?.sym);
      if (i < 0) return;
      e.preventDefault();
      e.stopPropagation();
      const k = nearest(tiles, i, e.key);
      if (k >= 0) els.get(tiles[k].item.symbol).focus();
    });
    ctx.on(window, 'tidewire:theme', draw);
    ctx.onResize(draw);
    ctx.loading();
    ctx.every(15e3, async () => {
      const next = await ctx.api('universe');
      if (ctx.signal.aborted) return;
      data = next;
      if (!root?.isConnected) {
        root = h('div', { class: 'fillbox' }, h('div', { class: 'tools' }, seg, legend), map);
        fill(ctx.el, root);
      }
      render();
    });
  },
};
