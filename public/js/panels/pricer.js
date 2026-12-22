import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { linePlot, niceTicks } from '../core/plot.js';
import { blackScholes, impliedVol, breakEven } from '../lib/blackscholes.js';
import { closes, returns, annualVol } from '../lib/portfolio.js';
import { perYear } from '../lib/indicators.js';

const YIELD = /^[A-Z]{2}\d+[MY](-[A-Z]{2})?$/;
const FIELDS = [
  ['S', 'Spot price'],
  ['K', 'Strike'],
  ['days', 'Days to expiry'],
  ['v', 'Volatility, %'],
  ['r', 'Interest rate, %'],
  ['q', 'Dividend yield, %'],
];
/** Option values need more decimals than their underlying */
const premium = (v, spot) => fmt.fixed(v, spot < 20 ? 5 : v !== 0 && Math.abs(v) < 1 ? 4 : 2);
const parse = (t) => {
  const s = String(t)
    .trim()
    .replace(/[,%$\s]/g, '');
  return s === '' ? NaN : Number(s);
};

export default {
  id: 'pricer',
  title: 'Option calculator',
  group: 'Desk',
  usesSymbol: true,
  accepts: (s) => !YIELD.test(s),
  defaultSymbol: 'SPX',
  commands: [{ name: 'PRICER', help: 'Value a European option and its sensitivities', example: 'PRICER AAPL' }],
  mount(ctx) {
    const sym = ctx.symbol,
      kept = ctx.state.get('inputs', {}),
      own = kept.symbol === sym ? { ...kept.own } : {}; // own: what the user typed. Everything else follows its source.
    let call = kept.symbol === sym ? (kept.call ?? true) : true,
      market = '',
      quote = null,
      plot = null,
      type = null;
    const src = { days: { v: 30, text: 'Calendar days' }, q: { v: 0, text: 'Not given, so 0', short: '0' } };
    const keep = () => ctx.state.set('inputs', { symbol: sym, own, call });
    const boxes = {},
      hints = {},
      val = (k) => (k in own ? parse(own[k]) : (src[k]?.v ?? NaN));
    const field = ([k, label]) =>
      h(
        'div',
        { class: 'f' },
        h(
          'label',
          { class: 'lab' },
          label,
          (boxes[k] = h('input', {
            class: 'field num',
            type: 'text',
            inputmode: 'decimal',
            autocomplete: 'off',
            oninput: () => {
              own[k] = boxes[k].value;
              keep();
              hint(k);
              solve();
            },
          })),
        ),
        (hints[k] = h('div', { class: 'hint' })),
      );
    const side = h('div', { class: 'seg', role: 'group', 'aria-label': 'Option type' }),
      top = h('div', { class: 'top' }),
      results = h('dl', { class: 'out' }),
      ivOut = h('div', { class: 'iv', role: 'status' }),
      why = h('p', { class: 'err', role: 'alert', hidden: true }),
      host = h('div', { class: 'host' });
    const ivIn = h('input', {
      class: 'field num',
      type: 'text',
      inputmode: 'decimal',
      autocomplete: 'off',
      oninput: () => {
        market = ivIn.value;
        implied();
      },
    });
    function sides() {
      fill(
        side,
        [
          [true, 'Call'],
          [false, 'Put'],
        ].map(([c, t]) =>
          h(
            'button',
            {
              type: 'button',
              'aria-pressed': String(call === c),
              onclick: () => {
                call = c;
                keep();
                sides();
                side.children[c ? 0 : 1].focus();
                solve();
              },
            },
            t,
          ),
        ),
      );
    }
    function hint(k) {
      const typed = k in own,
        s = src[k],
        exp =
          k === 'days' && val('days') >= 0 && val('days') < 36500
            ? `Expires ${fmt.date(Date.now() + val('days') * 864e5)}`
            : null;
      fill(
        hints[k],
        typed && s && k !== 'days'
          ? h(
              'button',
              {
                type: 'button',
                class: 'back',
                title: `Go back to ${s.text}`,
                onclick: () => {
                  delete own[k];
                  keep();
                  show(k);
                  solve();
                  boxes[k].focus();
                },
              },
              `Use ${s.short ?? s.text}`,
            )
          : (exp ?? (typed ? 'Typed in' : (s?.text ?? 'Type a value'))),
      );
      hints[k].title = typed ? '' : (s?.title ?? '');
    }
    function show(k) {
      if (document.activeElement !== boxes[k] || !(k in own)) boxes[k].value = k in own ? own[k] : (src[k]?.v ?? '');
      hint(k);
    }
    function feed(k, v, text, title, short) {
      src[k] = { v, text, title, short };
      show(k);
    }
    const inputs = () => ({
      call,
      S: val('S'),
      K: val('K'),
      T: val('days') / 365,
      r: val('r') / 100,
      q: val('q') / 100,
      v: val('v') / 100,
    });
    function solve() {
      const o = inputs(),
        g = blackScholes(o),
        px = (v) => premium(v, o.S);
      const wrong = FIELDS.filter(([k]) => {
        const x = val(k);
        return !Number.isFinite(x) || ((k === 'S' || k === 'K') && x <= 0) || ((k === 'days' || k === 'v') && x < 0);
      }).map(([, l]) => l.replace(', %', '').toLowerCase());
      for (const [k] of FIELDS) boxes[k].toggleAttribute('aria-invalid', k in own && !Number.isFinite(parse(own[k])));
      const waiting = wrong.length && !Object.keys(own).length && !quote;
      why.hidden = !wrong.length || waiting;
      why.textContent = `Needs a valid ${wrong.join(', ')}.`;
      const be = g && breakEven({ call, K: o.K, price: g.price }),
        row = (l, v, t) => h('div', { title: t }, h('dt', {}, l), h('dd', {}, v));
      const fine = (v) => {
        const n = v !== 0 && Math.abs(v) < 0.01 ? 6 : 4;
        return fmt.fixed(v == null ? null : +v.toFixed(n) || 0, n);
      }; // || 0 turns -0 into 0
      fill(
        top,
        h(
          'span',
          { title: 'Model value of the option on one unit' },
          `${call ? 'Call' : 'Put'} value `,
          h('b', { class: 'num' }, px(g?.price)),
        ),
      );
      fill(
        results,
        row(
          'Break-even at expiry',
          g ? `${fmt.price(be, type)} (${fmt.pct((be / o.S - 1) * 100, 1)})` : fmt.DASH,
          'Strike plus or minus the value above: where a buyer at that price gets it back. In brackets, the move from the spot price.',
        ),
        row('Delta', fine(g?.delta), 'Change in value for a rise of 1 in the spot price'),
        row('Gamma', fine(g?.gamma), 'Change in delta for a rise of 1 in the spot price'),
        row('Theta, per day', fine(g?.theta), 'Change in value as one calendar day passes'),
        row(
          'Vega, per volatility point',
          fine(g?.vega),
          'Change in value when volatility rises by 1 point, for example from 20% to 21%',
        ),
        row('Rho, per rate point', fine(g?.rho), 'Change in value when the interest rate rises by 1 point'),
      );
      implied();
      draw(o, g);
    }
    function implied() {
      const o = inputs(),
        p = parse(market),
        x = market.trim() ? impliedVol({ ...o, price: p }) : null,
        px = (v) => premium(v, o.S);
      fill(
        ivOut,
        !x
          ? h('span', { class: 'soft' }, 'Enter a price to solve for its volatility')
          : x.vol
            ? [
                h('b', { class: 'num' }, fmt.ratio(x.vol * 100, 2)),
                h('span', { class: 'soft' }, 'implied volatility'),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn',
                    onclick: () => {
                      own.v = String(+(x.vol * 100).toFixed(4));
                      keep();
                      show('v');
                      solve();
                    },
                  },
                  'Use it',
                ),
              ]
            : h(
                'span',
                { class: 'bad' },
                {
                  low: `Below ${px(x.bound)}, the least this option can be worth in the model`,
                  high: `Above ${px(x.bound)}, the most this option can be worth in the model`,
                  flat: 'This price has no time value, so no single volatility fits it',
                  input: 'Needs a price and valid inputs above',
                }[x.error],
              ),
      );
    }
    function draw(o, g) {
      if (!g) {
        plot?.destroy();
        plot = null;
        fill(host, h('p', { class: 'tbl-empty' }, 'The chart appears once the inputs are filled in.'));
        return;
      }
      const reach = Math.min(1.2, Math.max(0.08, 2.5 * o.v * Math.sqrt(o.T))),
        lo = Math.min(o.S, o.K) * Math.exp(-reach),
        hi = Math.max(o.S, o.K) * Math.exp(reach);
      const xs = [...new Set([...Array.from({ length: 121 }, (_, i) => lo + ((hi - lo) * i) / 120), o.S, o.K])].sort(
          (a, b) => a - b,
        ),
        at = (S) => blackScholes({ ...o, S }).price,
        end = (S) => Math.max(0, call ? S - o.K : o.K - S);
      const step = niceTicks(lo, hi, 6),
        d = step[1] - step[0] < 1 ? 2 : 0;
      const opts = {
        label: `${call ? 'Call' : 'Put'} value across spot prices`,
        series: [
          { id: 'now', name: 'Value today', points: xs.map((x) => [x, at(x)]) },
          { id: 'end', name: 'Value at expiry', points: xs.map((x) => [x, end(x)]) },
          { id: 'spot', name: `Spot ${fmt.price(o.S, type)}`, color: 'var(--text)', points: [[o.S, g.price]] },
        ],
        x: {
          type: 'number',
          label: 'Spot price',
          format: (v) => (type === 'fx' ? fmt.price(v, 'fx') : fmt.fixed(v, d)),
        },
        y: { format: (v) => fmt.fixed(v, o.S < 20 ? 4 : 2), zero: true },
      };
      if (plot) plot.update(opts);
      else {
        fill(host);
        plot = linePlot(host, opts);
      }
    }

    let poll = null; // runs until the past year's volatility is in, then stops asking
    async function reload() {
      if (src.v) return;
      if (!('v' in own)) fill(hints.v, 'Loading…');
      try {
        const j = await ctx.api('history', { symbol: sym, range: '1Y' }),
          cs = closes(j.bars),
          per = perYear(cs.map((p) => p[0])),
          v = annualVol(returns(cs.map((p) => p[1])), per);
        if (ctx.signal.aborted) return;
        if (v) {
          feed(
            'v',
            +(v * 100).toFixed(2),
            'Past year, realised',
            `Standard deviation of the past year’s daily returns times the square root of ${per}. The market’s own estimate for this option may differ.`,
            'past year',
          );
          solve();
        }
      } catch (e) {
        if (e.name === 'AbortError' || ctx.signal.aborted || 'v' in own) return;
        if (e.status === 404) {
          fill(hints.v, 'No history, type a value');
          src.v = undefined;
          return;
        }
        fill(
          hints.v,
          'Not loaded. ',
          h('button', { type: 'button', class: 'back', title: e.message, onclick: () => poll.now() }, 'Try again'),
        );
      }
    }
    function onQuotes(m) {
      const r = m.get('US3M'),
        q = m.get(sym);
      let dirty = false;
      if (r && !r.error && src.r?.v !== r.last) {
        feed(
          'r',
          r.last,
          'US 3-month Treasury',
          `Live yield, as of ${fmt.asOf(r.asOf)}. Treated as a continuously compounded rate.`,
          'US3M',
        );
        dirty = true;
      }
      if (q && q.error && !quote) {
        hints.S.textContent = 'No quote, type a price';
        if (!('K' in own)) hints.K.textContent = 'Type a value';
      } else if (q && !q.error && q.unit === 'yield') {
        hints.S.textContent = 'A yield, type a price';
      } else if (q && !q.error && src.S?.v !== q.last) {
        type = q.type;
        feed(
          'S',
          q.last,
          `${sym} last${q.currency && q.currency !== 'USD' ? `, ${q.currency}` : ''}`,
          `Regular-session price, as of ${fmt.asOf(q.asOf)}`,
          `${sym} last`,
        );
        if (!src.K) {
          const step = niceTicks(0, q.last, 40)[1];
          feed('K', +(Math.round(q.last / step) * step).toPrecision(8), 'Round number near spot', '', 'near spot');
        }
        if (Number.isFinite(q.dividendYield))
          feed('q', q.dividendYield, `${sym} quote`, 'Dividend yield from the quote', `${sym} quote`);
        dirty = true;
      }
      if (q && !q.error) quote = q;
      if (dirty) solve();
      const one = [q, r].filter((x) => x && !x.error);
      if (one.length)
        ctx.status({
          source: [...new Set(one.map((x) => x.source))].join(', '),
          asOf: (q && !q.error ? q : r).asOf,
          stale: one.some((x) => x.stale),
        });
    }
    ctx.onResize((_, height) => ctx.el.style.setProperty('--h', `${height}px`)); // keeps the chart in view beside a longer column of inputs
    ctx.el.append(
      h(
        'div',
        { class: 'pr' },
        h(
          'div',
          { class: 'in' },
          h('div', { class: 'row' }, side, top),
          h('div', { class: 'fields' }, FIELDS.map(field)),
          why,
          results,
          h('div', { class: 'ivrow' }, h('label', { class: 'lab' }, 'Market price of the option', ivIn), ivOut),
        ),
        h('div', { class: 'pic' }, h('h3', { class: 'sec' }, 'Value across spot prices'), host),
        h(
          'p',
          { class: 'notes' },
          'Black-Scholes-Merton model: exercise only at expiry, constant volatility, rate and dividend yield, prices that move without jumps, no costs. Options on US stocks can be exercised early, so their prices can differ.',
        ),
      ),
    );
    sides();
    for (const [k] of FIELDS) show(k);
    solve();
    if (!YIELD.test(sym)) poll = ctx.every(60e3, reload);
    ctx.quotes([sym, 'US3M'], onQuotes);
    ctx.status({ source: 'CNBC' });
    ctx.onCleanup(() => plot?.destroy());
  },
};
