import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { linePlot } from '../core/plot.js';

const EVERY = 30 * 60e3,
  START = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD', 'CNY', 'INR'];
const names = new Intl.DisplayNames('en', { type: 'currency' }),
  nameOf = (c) => {
    try {
      return names.of(c);
    } catch {
      return c;
    }
  };

// ---------- rates (pure) ----------
/** Dollars for one unit of each currency, now and at the previous close, from live pairs. EURUSD is dollars per euro and is used as it is; USDJPY is yen per dollar and is inverted. */
export function liveLegs(pairs, quotes) {
  const legs = new Map([['USD', { usd: 1, prev: 1, asOf: null }]]);
  for (const p of pairs) {
    const q = quotes.get(p.symbol);
    if (!q || q.error || !(q.last > 0)) continue;
    const inv = p.base === 'USD',
      prev = q.prevClose > 0 ? q.prevClose : null;
    legs.set(inv ? p.quote : p.base, {
      usd: inv ? 1 / q.last : q.last,
      prev: prev && (inv ? 1 / prev : prev),
      asOf: q.asOf,
    });
  }
  return legs.size > 1 ? legs : new Map();
}
/** Units of b for one unit of a on reference day i. The bank publishes units per euro. */
export const refRate = (ref, a, b, i) => {
  const x = ref?.rates[a]?.[i],
    y = ref?.rates[b]?.[i];
  return x > 0 && y > 0 ? y / x : null;
};
/** Units of b for one unit of a. Both sides come from live pairs or both from one reference day, never one of each: { rate, move %, basis: 'live' | 'ref' | null, asOf } */
export function cross(a, b, live, ref) {
  const x = live.get(a),
    y = live.get(b);
  if (x && y) {
    const rate = x.usd / y.usd;
    return {
      rate,
      move: x.prev && y.prev ? (rate / (x.prev / y.prev) - 1) * 100 : null,
      basis: 'live',
      asOf: [x.asOf, y.asOf].filter(Boolean).sort((p, q) => Date.parse(p) - Date.parse(q))[0] ?? null,
    };
  }
  const n = ref?.days.length ?? 0,
    rate = refRate(ref, a, b, n - 1),
    prev = refRate(ref, a, b, n - 2);
  return rate == null
    ? { rate: null, move: null, basis: null, asOf: null }
    : { rate, move: prev && (rate / prev - 1) * 100, basis: 'ref', asOf: ref.days[n - 1] };
}
/** Decimals for a rate: 172.90, 13.840, 1.0708, 0.7827, and four significant digits for small ones such as dollars per yen (0.006193) */
export const rateDp = (v) => {
  const a = Math.abs(v);
  return !(a > 0) ? 2 : a >= 1000 ? 1 : a >= 100 ? 2 : a >= 10 ? 3 : a >= 0.1 ? 4 : 3 - Math.floor(Math.log10(a));
};
export const LEVELS = [0.05, 0.25, 0.5, 1];
/** -4 to 4: how strongly a cell is coloured. Fixed steps, so a colour means the same move every day. */
export const level = (move) => (move == null ? 0 : Math.sign(move) * LEVELS.filter((l) => Math.abs(move) >= l).length);
/** "1,250.5" -> 1250.5, anything else -> null */
export const amount = (t) => {
  const x = t.trim().replace(/[,\s]/g, '');
  return /^(\d+\.?\d*|\.\d+)$/.test(x) ? Number(x) : null;
};

const rate = (v) => (v == null ? fmt.DASH : fmt.fixed(v, rateDp(v)));
const swatch = (n) => (n > 0 ? `u${n}` : n < 0 ? `d${-n}` : 'z');

export default {
  id: 'fx',
  title: 'Currencies',
  group: 'Rates and macro',
  commands: [
    {
      name: 'FX',
      args: '[base]',
      help: 'Cross rates between currencies, a converter and a one-year line',
      example: 'FX EUR',
    },
  ],
  mount(ctx) {
    const want = (ctx.args[0] ?? '').toUpperCase().replace('/', ''),
      first = want.slice(0, 3),
      second = want.slice(3);
    let list = ctx.state.get('list', START),
      pair = ctx.state.get('pair', ['EUR', 'USD']),
      text = ctx.state.get('amount', '1,000');
    let info = null,
      live = new Map(),
      quotes = new Map(),
      all = [],
      ui = null,
      plot = null,
      watch = null;
    ctx.loading();

    function begin() {
      all = [
        ...new Set([
          ...START,
          ...Object.keys(info.ref?.rates ?? {}).sort(),
          ...info.pairs.flatMap((p) => [p.base, p.quote]),
        ]),
      ];
      list = list.filter((c) => all.includes(c));
      pair = pair.every((c) => all.includes(c)) ? pair : ['EUR', 'USD'];
      if (want) {
        if (
          ![3, 6].includes(want.length) ||
          !all.includes(first) ||
          (second && !all.includes(second)) ||
          first === second
        ) {
          ctx.empty(
            `No source here has rates for “${want}”.`,
            h('button', { type: 'button', class: 'btn', onclick: () => ctx.run('FX') }, 'Show the main currencies'),
          );
          return false;
        }
        pair = second ? [first, second] : pair[0] === first ? pair : [first, first === 'USD' ? 'EUR' : 'USD'];
        list = [first, ...list.filter((c) => c !== first)];
        if (second && !list.includes(second)) list.push(second);
      }
      return true;
    }
    function build() {
      const pick = (i, label) =>
        h(
          'label',
          { class: 'lab' },
          label,
          h(
            'select',
            {
              class: 'field',
              onchange: (e) => {
                const v = e.target.value;
                select(...(i ? [pair[0] === v ? pair[1] : pair[0], v] : [v, pair[1] === v ? pair[0] : pair[1]]));
              },
            },
            all.map((c) => h('option', { value: c }, `${c}, ${nameOf(c)}`)),
          ),
        );
      ui = {
        choose: h(
          'button',
          {
            type: 'button',
            class: 'btn',
            'aria-expanded': 'false',
            onclick: () => {
              ui.picker.hidden = !ui.picker.hidden;
              ui.choose.setAttribute('aria-expanded', String(!ui.picker.hidden));
            },
          },
          'Choose currencies',
        ),
        key: h('div', { class: 'scale soft' }),
        picker: h('div', { class: 'picker', role: 'group', 'aria-label': 'Currencies in the table', hidden: true }),
        grid: h('table', {
          class: 'mx',
          role: 'grid',
          'aria-label': 'Cross rates: how much of each column currency one unit of the row currency buys',
        }),
        cells: new Map(),
        amt: h('input', {
          class: 'field num',
          inputmode: 'decimal',
          autocomplete: 'off',
          value: text,
          oninput: (e) => {
            text = e.target.value;
            ctx.state.set('amount', text);
            convert();
          },
        }),
        from: pick(0, 'From'),
        to: pick(1, 'To'),
        out: h('output', { class: 'out num' }),
        how: h('p', { class: 'soft how' }),
        cap: h('p', { class: 'soft cap', 'aria-live': 'polite' }),
        host: h('div', { class: 'fx-plot' }),
      };
      ui.root = h(
        'div',
        { class: 'fx' },
        h('div', { class: 'tools' }, ui.choose, ui.key),
        ui.picker,
        h('div', { class: 'mx-wrap' }, ui.grid),
        h(
          'div',
          { class: 'fx-low' },
          h(
            'div',
            { class: 'conv' },
            h('label', { class: 'lab' }, 'Amount', ui.amt),
            ui.from,
            ui.to,
            h('button', { type: 'button', class: 'btn swap', onclick: () => select(pair[1], pair[0]) }, 'Swap'),
            ui.out,
            ui.how,
          ),
          ui.host,
        ),
      );
      fill(ctx.el, ui.root);
      size(ctx.el.clientWidth, ctx.el.clientHeight);
      choices();
      matrix();
      paint();
      line();
    }
    function size(w, hgt) {
      ui?.root.classList.toggle('roomy', w >= 760 && hgt >= 620);
    }
    function choices() {
      fill(
        ui.picker,
        all.map((c) =>
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              'aria-pressed': String(list.includes(c)),
              title: nameOf(c),
              onclick: (e) => {
                if (list.includes(c)) {
                  if (list.length <= 2) return;
                  list = list.filter((x) => x !== c);
                } else list = [...list, c];
                ctx.state.set('list', list);
                e.currentTarget.setAttribute('aria-pressed', String(list.includes(c)));
                matrix();
                paint();
              },
            },
            c,
          ),
        ),
      );
    }
    function matrix() {
      ui.cells.clear();
      ui.grid.style.setProperty('--n', list.length);
      fill(
        ui.grid,
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('td', { class: 'corner soft' }, 'buys'),
            list.map((c) => h('th', { scope: 'col', title: nameOf(c) }, c)),
          ),
        ),
        h(
          'tbody',
          {},
          list.map((a) =>
            h(
              'tr',
              {},
              h('th', { scope: 'row', title: nameOf(a) }, `1 ${a}`),
              list.map((b) => {
                if (a === b) return h('td', { class: 'self', 'aria-label': 'Same currency' });
                const v = document.createTextNode(''),
                  m = h('small'),
                  td = h('td', { role: 'gridcell', tabindex: '-1', onclick: () => select(a, b, true) }, v, m);
                ui.cells.set(a + b, { td, v, m, a, b });
                return td;
              }),
            ),
          ),
        ),
      );
    }
    const describe = (x, a, b) =>
      x.rate == null
        ? `No source has both ${a} and ${b}`
        : `1 ${a} = ${rate(x.rate)} ${b}. ${x.basis === 'live' ? `Live, ${fmt.pct(x.move)} since the last close.` : `European Central Bank reference rate for ${fmt.date(x.asOf)}, ${fmt.pct(x.move)} from the day before.`}`;
    function paint() {
      if (!ui) return;
      const hasPair = ui.cells.has(pair.join(''));
      let k = 0;
      for (const { td, v, m, a, b } of ui.cells.values()) {
        const x = cross(a, b, live, info.ref),
          sel = a === pair[0] && b === pair[1];
        v.data = rate(x.rate);
        m.textContent = x.basis === 'live' ? fmt.pct(x.move) : x.basis ? 'ref' : '';
        td.className = [x.basis === 'live' ? swatch(level(x.move)) : 'ref', sel ? 'sel' : ''].join(' ').trim();
        td.title = describe(x, a, b);
        td.setAttribute('aria-label', td.title);
        td.setAttribute('aria-selected', String(sel));
        td.tabIndex = sel || (!hasPair && !k++) ? 0 : -1;
      }
      const refs = info.ref && [...ui.cells.values()].some(({ td }) => td.classList.contains('ref'));
      fill(
        ui.key,
        live.size
          ? [
              h('span', {}, 'Change since last close'),
              h('span', { class: 'num' }, `\u2212${LEVELS[3]}%`),
              h(
                'span',
                {
                  class: 'steps',
                  role: 'img',
                  'aria-label': `Colour steps at ${LEVELS.join(', ')} percent, down and up`,
                },
                [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((n) =>
                  h('i', {
                    class: swatch(n),
                    title: n
                      ? `${n < 0 ? 'Down' : 'Up'} ${LEVELS[Math.abs(n) - 1]}% or more`
                      : `Less than ${LEVELS[0]}% either way`,
                  }),
                ),
              ),
              h('span', { class: 'num' }, `+${LEVELS[3]}%`),
            ]
          : null,
        refs
          ? h(
              'span',
              {},
              `${live.size ? 'Not coloured: ' : 'Daily '}European Central Bank ${live.size ? 'rate' : 'rates'} for ${fmt.date(info.asOf, { short: true })}`,
            )
          : null,
      );
      convert();
    }
    function convert() {
      const [a, b] = pair,
        x = cross(a, b, live, info.ref),
        n = amount(text),
        v = n == null || x.rate == null ? null : n * x.rate;
      ui.from.querySelector('select').value = a;
      ui.to.querySelector('select').value = b;
      ui.amt.setAttribute('aria-invalid', String(n == null));
      ui.out.textContent =
        n == null
          ? 'Enter an amount'
          : v == null
            ? fmt.DASH
            : `${fmt.fixed(v, v >= 1 || v === 0 ? 2 : rateDp(v))} ${b}`;
      ui.how.textContent =
        x.rate == null
          ? describe(x, a, b)
          : `1 ${a} = ${rate(x.rate)} ${b}, 1 ${b} = ${rate(1 / x.rate)} ${a}. ${x.basis === 'live' ? `Live quote, ${fmt.asOf(x.asOf)}` : `Reference rate for ${fmt.date(x.asOf)}`}.`;
    }
    function line() {
      const [a, b] = pair,
        { ref } = info,
        pts = ref ? ref.days.map((d, i) => [Date.parse(d), refRate(ref, a, b, i)]) : [],
        got = pts.filter((p) => p[1] != null),
        z = got.at(-1),
        miss = [a, b].filter((c) => ref && !ref.rates[c]);
      fill(
        ui.cap,
        !ref
          ? `Reference rates did not load. ${info.refError ?? ''}`
          : miss.length
            ? `The European Central Bank publishes no rate for ${miss.map(nameOf).join(' or ')}, so there is no one-year line.`
            : [
                h('b', {}, `${b} for 1 ${a}`),
                `, daily reference rate. ${rate(z[1])} on ${fmt.date(z[0], { utc: true })}, `,
                h('span', { class: fmt.dir(z[1] - got[0][1]) }, fmt.pct((z[1] / got[0][1] - 1) * 100)),
                ` since ${fmt.date(got[0][0], { utc: true })}.`,
              ],
      );
      const dp = z ? rateDp(z[1]) : 2,
        o = {
          label: `${b} for 1 ${a}, one year of daily reference rates`,
          series: [{ id: 'pair', name: `${b} for 1 ${a}`, points: pts, color: 'var(--s1)' }],
          x: { type: 'time', utc: true },
          y: { format: (v) => fmt.fixed(v, dp) },
        };
      if (plot) plot.update(o);
      else plot = linePlot(ui.host, { ...o, tools: ui.cap });
    }
    function select(a, b, focus) {
      pair = [a, b];
      ctx.state.set('pair', pair);
      paint();
      line();
      if (focus) ui.cells.get(a + b)?.td.focus();
    }
    ctx.on(ctx.el, 'keydown', (e) => {
      const at = [...(ui?.cells.values() ?? [])].find((c) => c.td === e.target);
      if (!at || e.altKey || e.metaKey || e.ctrlKey) return;
      const d = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
      if (!d) return;
      e.preventDefault();
      e.stopPropagation();
      let i = list.indexOf(at.a),
        j = list.indexOf(at.b);
      do {
        i += d[0];
        j += d[1];
      } while (i === j); // step over the empty diagonal
      if (list[i] && list[j]) select(list[i], list[j], true);
    });
    function footer() {
      const got = [...quotes.values()].filter((q) => !q.error),
        newest = got
          .map((q) => q.asOf)
          .filter(Boolean)
          .sort((p, q) => Date.parse(p) - Date.parse(q))
          .at(-1);
      ctx.status({
        source: [got.length ? got[0].source : null, info.ref ? 'European Central Bank' : null]
          .filter(Boolean)
          .join(', '),
        asOf: newest ?? info.asOf,
        stale: info.stale || got.some((q) => q.stale) || (quotes.size > 0 && !got.length),
        note:
          quotes.size && !got.length
            ? 'Live rates did not load'
            : info.refError
              ? `Reference rates did not load: ${info.refError}`
              : `Reference rates for ${fmt.date(info.asOf)}`,
      });
    }
    const poll = ctx.every(EVERY, async () => {
      const next = await ctx.api('fx');
      if (ctx.signal.aborted) return;
      const start = !info;
      info = next;
      if (start) {
        if (!begin()) return;
        build();
      } else if (ui) {
        paint();
        line();
      } else return;
      if (!watch)
        watch = ctx.quotes(
          info.pairs.map((p) => p.symbol),
          (m) => {
            quotes = m;
            live = liveLegs(info.pairs, m);
            paint();
            footer();
          },
        );
      footer();
    });
    ctx.on(document, 'visibilitychange', () => {
      if (!document.hidden && !info) poll.now();
    }); // opened in a background tab, the first run is skipped
    ctx.onResize(size);
    return {
      destroy() {
        plot?.destroy();
      },
    };
  },
};
