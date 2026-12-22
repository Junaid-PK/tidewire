import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { linePlot } from '../core/plot.js';

const KIND = {
  stock: 'Stock',
  etf: 'Fund',
  index: 'Index',
  bond: 'Government bond yield',
  future: 'Futures',
  fx: 'Currency pair',
  crypto: 'Crypto',
};
const MAIN = { GBp: 'GBP', ZAc: 'ZAR', ILA: 'ILS' },
  abroad = (q) => {
    const c = MAIN[q.currency] ?? q.currency;
    return c && c !== 'USD' ? ` ${c}` : '';
  }; // company totals are in pounds even when the price is in pence
const pos = (v) => (v > 0 ? v : null),
  coin = (q) => q.symbol.replace(/-USD$/, '');

/** Key figures that make sense for each kind of asset: [label, text or null, explanation] */
function figures(q) {
  const P = (v) => (v == null ? null : fmt.price(v, q.type)),
    B = (v) => (v == null ? null : fmt.big(v)),
    R = (v, d) => (v == null ? null : fmt.ratio(v, d)),
    X = (v) => (pos(v) ? fmt.fixed(v, 2) : null);
  const M = (v) => (v == null ? null : B(v) + abroad(q));
  const vol = [
    ['Volume', B(q.volume), q.type === 'future' ? 'Contracts traded today' : 'Shares traded in the latest session'],
    ['Average volume', B(q.avgVolume), 'Average over the last 10 trading days'],
    [
      'Volume against average',
      q.volume && q.avgVolume ? R((q.volume / q.avgVolume) * 100, 0) : null,
      'Latest session divided by the 10-day average. Below 100% early in the day is normal.',
    ],
  ];
  const day = [
    ['Previous close', P(q.prevClose)],
    ['Open', P(q.open)],
  ];
  if (q.type === 'crypto')
    return [
      ['24 hours ago', P(q.open)],
      ['24-hour high', P(q.high)],
      ['24-hour low', P(q.low)],
      [`24-hour volume, ${coin(q)}`, B(q.volume), 'Traded on Coinbase only'],
      ['24-hour volume, USD', q.volume ? B(q.volume * q.last) : null, 'Coins traded on Coinbase times the last price'],
    ];
  if (q.type === 'bond' || q.type === 'fx' || q.type === 'index') return day;
  if (q.type === 'future') return [...day, vol[0]];
  if (q.type === 'etf')
    return [
      ['Fund size', M(q.marketCap), 'Shares outstanding times price'],
      ['Dividend yield', R(q.dividendYield, 2)],
      ['Dividends, 12 months', pos(q.dividend) && P(q.dividend)],
      ['Beta', X(q.beta), 'How much it tends to move when the market moves 1%'],
      ...vol,
      ...day,
      ['Shares outstanding', B(q.sharesOut)],
    ];
  return [
    ['Market value', M(q.marketCap)],
    ['P/E, last 12 months', X(q.pe), 'Price divided by earnings per share'],
    ['P/E, forward', X(q.fwdPe), 'Price divided by analysts’ expected earnings per share'],
    ['EPS, last 12 months', q.eps == null ? null : fmt.fixed(q.eps, 2)],
    ['Price to sales', X(q.ps)],
    ['Dividend, yearly', pos(q.dividend) && P(q.dividend)],
    ['Dividend yield', pos(q.dividendYield) && R(q.dividendYield, 2)],
    ['Beta', q.beta == null ? null : fmt.fixed(q.beta, 2), 'How much it tends to move when the market moves 1%'],
    ...vol,
    ...day,
    ['Shares outstanding', B(q.sharesOut)],
    ['Revenue, 12 months', M(q.revenueTtm)],
    ['Gross margin', R(q.grossMargin)],
    ['Net margin', R(q.netMargin)],
    [
      'Return on equity',
      q.debtToEquity < 0 ? null : R(q.roe),
      'Net income over the last 12 months divided by shareholders’ equity',
    ],
    [
      'Debt to equity',
      q.debtToEquity == null ? null : q.debtToEquity < 0 ? 'Equity is negative' : R(q.debtToEquity),
      'Total debt as a percentage of shareholders’ equity',
    ],
  ];
}
function rangeBar(label, lo, hi, q, title) {
  if (!(hi > lo)) return null;
  const at = Math.max(0, Math.min(1, (q.last - lo) / (hi - lo))) * 100,
    P = (v) => fmt.price(v, q.type);
  return h(
    'div',
    {
      class: 'qt-range',
      title,
      role: 'img',
      'aria-label': `${label}: ${P(lo)} to ${P(hi)}. Now ${P(q.last)}, ${Math.round(at)}% of the way up.`,
    },
    h('span', { class: 'qt-range-l' }, label),
    h('span', { class: 'num r' }, P(lo)),
    h('span', { class: 'qt-track' }, h('i', { style: { width: `${at}%` } }), h('b', { style: { left: `${at}%` } })),
    h('span', { class: 'num' }, P(hi)),
  );
}

export default {
  id: 'quote',
  title: 'Snapshot',
  group: 'Stocks',
  usesSymbol: true,
  commands: [
    { name: 'QUOTE', help: 'Price, ranges, one-year line and key figures for any symbol', example: 'QUOTE AAPL' },
  ],
  mount(ctx) {
    let sym = ctx.symbol,
      q = null,
      hist = null,
      histError = null,
      ui = null,
      plot = null;
    const drop = () => {
      plot?.destroy();
      plot = null;
      ui = null;
    };
    function reset() {
      drop();
      q = null;
      hist = null;
      histError = null;
      ctx.loading();
    }
    function build() {
      const can = (cmd) =>
        ctx.panels().some((d) => d.commands.some((c) => c.name === cmd) && (!d.accepts || d.accepts(sym)));
      const us = q.type === 'stock' && (!q.country || q.country === 'US');
      const acts = [
        ['CHART', 'Chart', true],
        ['FIN', 'Financials', us],
        ['FILINGS', 'SEC filings', us],
        ['NEWS', 'News', q.type === 'stock' || q.type === 'etf'],
      ].filter(([cmd, , fits]) => fits && can(cmd));
      ui = {
        head: h('div', { class: 'qt-head' }),
        ranges: h('div', { class: 'qt-ranges' }),
        chart: h('div', { class: 'qt-chart' }),
        kv: h('dl', { class: 'kv' }),
      };
      ui.root = h(
        'div',
        { class: 'qt' },
        h(
          'div',
          { class: 'qt-main' },
          ui.head,
          ui.ranges,
          ui.chart,
          h(
            'div',
            { class: 'row qt-acts' },
            acts.map(([cmd, label]) =>
              h(
                'button',
                {
                  class: 'btn',
                  type: 'button',
                  title: `${cmd} ${sym}`,
                  onclick: () => ctx.run(`${cmd} ${sym}`, { fresh: true }),
                },
                label,
              ),
            ),
          ),
        ),
        ui.kv,
      );
      fill(ctx.el, ui.root);
      drawChart();
    }
    function draw() {
      if (!ui) build();
      const x = q.ext,
        bond = q.type === 'bond',
        when = (v) => fmt.asOf(v).replace(/^close/, 'Close,');
      fill(
        ui.head,
        h(
          'div',
          { class: 'qt-name' },
          h('b', {}, q.name),
          h(
            'span',
            { class: 'soft' },
            [
              KIND[q.type],
              !['INDEX', 'Exchange'].includes(q.exchange) && q.exchange,
              !bond && q.type !== 'fx' && q.type !== 'crypto' && q.currency,
            ]
              .filter(Boolean)
              .join(', '),
          ),
        ),
        h(
          'div',
          { class: 'qt-price' },
          h('strong', { class: 'num' }, fmt.price(q.last, q.type)),
          h(
            'span',
            { class: `num ${fmt.dir(q.change)}` },
            `${fmt.arrow(q.change)} ${fmt.change(q)}${bond || q.changePct == null ? '' : `  ${fmt.pct(q.changePct)}`}`,
          ),
          h('span', { class: 'muted' }, q.type === 'crypto' ? `over 24 hours, ${when(q.asOf)}` : when(q.asOf)),
        ),
        x && x.last != null
          ? h(
              'div',
              { class: 'qt-ext' },
              h('span', { class: 'soft' }, x.session === 'pre' ? 'Before the open' : 'After hours'),
              h('b', { class: 'num' }, fmt.price(x.last, q.type)),
              h(
                'span',
                { class: `num ${fmt.dir(x.change)}` },
                `${fmt.signed(x.change, fmt.decimals(x.last, q.type))}  ${fmt.pct(x.changePct)}`,
              ),
              h('span', { class: 'muted' }, fmt.asOf(x.asOf)),
            )
          : null,
      );
      drawRanges();
      fill(
        ui.kv,
        figures(q)
          .filter(([, v]) => v)
          .map(([k, v, t]) => h('div', { title: t }, h('dt', {}, k), h('dd', {}, v))),
      );
      ctx.status({
        source: q.source,
        asOf: q.asOf,
        stale: !!q.stale,
        note: q.type === 'crypto' || bond ? null : 'prices can be delayed',
      });
    }
    function drawRanges() {
      const bars = hist?.bars,
        z = bars?.at(-1),
        only = bars && bars.filter((b) => b.no?.includes('h') || b.no?.includes('l')).length > bars.length / 2,
        max = (k, f) => f(...bars.map((b) => (only ? b.c : b[k])));
      // Before the open the feed has no day range, so use the last session's bar and say so.
      const day =
        q.high && q.low
          ? rangeBar(
              q.type === 'crypto' ? '24-hour range' : 'Day range',
              Math.min(q.low, q.last),
              Math.max(q.high, q.last),
              q,
            )
          : z
            ? rangeBar(`Range on ${fmt.date(z.t, { short: true, utc: true })}`, z.l, z.h, q)
            : null;
      // The feed rounds yearly highs and lows to two decimals, too coarse for yields and currencies.
      const own = ['bond', 'fx', 'crypto'].includes(q.type) || !q.yearHigh || !q.yearLow;
      const year = own
        ? bars
          ? rangeBar(
              only ? '52-week closes' : '52-week range',
              Math.min(max('l', Math.min), q.last),
              Math.max(max('h', Math.max), q.last),
              q,
              only
                ? 'From daily closes. The source has no highs and lows for this symbol.'
                : 'From daily highs and lows',
            )
          : null
        : rangeBar(
            '52-week range',
            q.yearLow,
            q.yearHigh,
            q,
            [
              q.yearLowDate && `Low on ${fmt.date(q.yearLowDate)}`,
              q.yearHighDate && `High on ${fmt.date(q.yearHighDate)}`,
            ]
              .filter(Boolean)
              .join(', '),
          );
      fill(ui.ranges, day, year);
    }
    function drawChart() {
      if (!ui || !(hist || histError)) return;
      if (!hist) {
        fill(ui.chart, h('p', { class: 'tbl-empty' }, histError));
        return;
      }
      const series = [
          {
            id: sym,
            name: q.type === 'bond' ? 'Yield' : 'Close',
            points: hist.bars.map((b) => [b.t, b.c]),
            area: false,
          },
        ],
        y = { format: (v) => fmt.price(v, q.type) };
      const first = hist.bars[0].c,
        last = hist.bars.at(-1).c,
        moved = q.type === 'bond' ? fmt.bp((last - first) * 100, 0) : fmt.pct((last / first - 1) * 100, 1);
      const opts = {
        label: `${q.name}, one year of daily closes`,
        series,
        x: { type: 'time', utc: true },
        y,
        tools: h(
          'span',
          { class: 'qt-cap' },
          'One year, daily close ',
          h(
            'span',
            {
              class: `num ${fmt.dir(last - first)}`,
              title: `From ${fmt.price(first, q.type)} on ${fmt.date(hist.bars[0].t, { utc: true })}`,
            },
            moved,
          ),
        ),
      };
      if (plot) plot.update(opts);
      else {
        fill(ui.chart);
        plot = linePlot(ui.chart, opts);
      }
    }
    ctx.loading();
    const watch = ctx.quotes(
      [sym],
      (m) => {
        const n = m.get(sym);
        if (!n) return;
        if (n.error) {
          if (q) ctx.status({ error: n.error });
          else if (/^No quote|^Not a valid/.test(n.error)) {
            ctx.status({ source: null, asOf: null, note: null });
            ctx.empty(`No quote for ${sym}. Type part of the name in the command bar to find the right symbol.`);
          } else
            ctx.fail(n.error, () => {
              ctx.loading();
              watch.set([sym]);
            });
          return;
        }
        q = n;
        draw();
      },
      (e) => {
        if (!q)
          ctx.fail(e, () => {
            ctx.loading();
            watch.set([sym]);
          });
      },
    );
    let got = 0; // bars are good for 10 minutes, but a failure is tried again after one
    const bars = ctx.every(60e3, async () => {
      if (hist && Date.now() - got < 595e3) return;
      const want = sym;
      let d = null,
        err = null;
      try {
        d = await ctx.api('history', { symbol: want, range: '1Y' });
      } catch (e) {
        if (e.name === 'AbortError') return;
        err = e.message;
      }
      if (want !== sym || ctx.signal.aborted) return;
      if (d) {
        hist = d;
        histError = null;
        got = Date.now();
      } else if (!hist) histError = err;
      if (ui) {
        drawRanges();
        drawChart();
      }
    });
    return {
      onSymbol(next) {
        sym = next;
        reset();
        watch.set([sym]);
        bars.now();
      },
      destroy: drop,
    };
  },
};
