import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { linePlot } from '../core/plot.js';
import { closes, align, returns, steps, correlation, rolling } from '../lib/portfolio.js';

const DEFAULT = ['SPX', 'NDX', 'GOLD', 'WTI', 'US10Y', 'DXY', 'BTC-USD'],
  RANGES = ['3M', '6M', '1Y', '2Y', '3Y'],
  MAX = 12,
  WINDOW = 60; // the ranges that come as daily bars
/** "SPX, gold 6m" -> { symbols, range, notes } */
export function readArgs(words) {
  const all = [...new Set(words.flatMap((w) => w.toUpperCase().split(',')).filter(Boolean))],
    asked = all.findLast((w) => /^(\d{1,2}[DMY]|YTD|MAX)$/.test(w)),
    list = all.filter((w) => w !== asked),
    notes = [];
  if (asked && !RANGES.includes(asked))
    notes.push(`${asked} is not available here: daily closes cover ${RANGES.join(', ')}. Showing 1Y.`);
  if (list.length > MAX) notes.push(`Showing the first ${MAX} symbols of ${list.length}.`);
  return { symbols: (list.length ? list : DEFAULT).slice(0, MAX), range: RANGES.includes(asked) ? asked : '1Y', notes };
}

export default {
  id: 'corr',
  title: 'Correlation',
  group: 'Desk',
  commands: [
    {
      name: 'CORR',
      help: 'How closely up to 12 symbols move together, day by day',
      example: 'CORR SPX GOLD BTC-USD 1Y',
    },
  ],
  async mount(ctx) {
    const { symbols, range, notes } = readArgs(ctx.args),
      two = (r) => fmt.fixed(r == null ? null : +r.toFixed(2) || 0);
    let plot = null;
    ctx.onCleanup(() => plot?.destroy());
    const go = (list, r) => ctx.run(`CORR ${list.join(' ')} ${r}`);
    async function load() {
      ctx.loading(`Loading ${range} of daily closes`);
      const [{ quotes }, ...bars] = await Promise.all([
        ctx.api('quotes', { symbols }).catch(() => ({ quotes: [] })),
        ...symbols.map((symbol) => ctx.api('history', { symbol, range }).catch((error) => ({ error }))),
      ]);
      if (ctx.signal.aborted) return;
      const unitOf = (s, i) => quotes[i]?.unit ?? (/^[A-Z]{2}\d+[MY](-[A-Z]{2})?$/.test(s) ? 'yield' : 'price');
      const all = symbols.map((s, i) => ({
          symbol: bars[i].symbol ?? s,
          name: quotes[i]?.name ?? s,
          yield: unitOf(s, i) === 'yield',
          series: bars[i].error ? [] : closes(bars[i].bars),
          error: bars[i].error,
        })),
        used = all.filter((x) => x.series.length >= 30),
        out = all.filter((x) => !used.includes(x));
      const box = h('input', {
        class: 'field grow',
        type: 'text',
        value: symbols.join(' '),
        'aria-label': 'Symbols, up to 12',
        autocomplete: 'off',
        spellcheck: 'false',
      });
      const bar = h(
        'form',
        {
          class: 'tools',
          onsubmit: (e) => {
            e.preventDefault();
            const list = box.value.split(/[\s,]+/).filter(Boolean);
            if (list.length) go(list, range);
          },
        },
        box,
        h('button', { class: 'btn', type: 'submit' }, 'Compare'),
        h(
          'div',
          { class: 'seg', role: 'group', 'aria-label': 'Range' },
          RANGES.map((r) =>
            h('button', { type: 'button', 'aria-pressed': String(r === range), onclick: () => go(symbols, r) }, r),
          ),
        ),
      );
      if (used.length < 2) {
        const first = out.find((x) => x.error)?.error;
        if (first && first.status !== 404 && out.length === all.length) throw first;
        fill(
          ctx.el,
          bar,
          h(
            'div',
            { class: 'notice' },
            h(
              'p',
              {},
              out.length
                ? `Correlation needs two symbols with daily history. ${out.map((x) => x.symbol).join(', ')} ${out.length > 1 ? 'have' : 'has'} none.`
                : 'Correlation needs at least two symbols.',
            ),
          ),
        );
        ctx.status({ source: 'CNBC' });
        return;
      }
      const { dates, values } = align(used.map((x) => x.series)),
        moves = values.map((v, i) => (used[i].yield ? steps(v) : returns(v))),
        n = moves[0].length,
        m = moves.map((a) => moves.map((b) => correlation(a, b)));
      if (n < 20) {
        fill(
          ctx.el,
          bar,
          h(
            'div',
            { class: 'notice' },
            h('p', {}, `These symbols share only ${dates.length} trading dates in this range, too few to compare.`),
          ),
        );
        return;
      }

      let pair = ctx.state.get('pair', []).map((s) => used.findIndex((x) => x.symbol === s));
      if (pair.length !== 2 || pair.includes(-1) || pair[0] === pair[1]) pair = [0, 1];
      const cell = (i, j) => {
        const r = m[i][j],
          same = i === j;
        return h(
          'td',
          { class: same ? 'same' : r > 0 ? 'p' : 'n', style: same ? null : { '--a': Math.abs(r ?? 0).toFixed(3) } },
          same
            ? '1'
            : h(
                'button',
                {
                  type: 'button',
                  tabindex: '-1',
                  data: { at: `${i}-${j}` },
                  title: `${used[i].name} and ${used[j].name}`,
                  'aria-label': `${used[i].symbol} and ${used[j].symbol}: ${two(r)}`,
                  onclick: () => choose(i, j),
                },
                two(r),
              ),
        );
      };
      const grid = h(
        'table',
        { class: 'mx', 'aria-label': 'Correlation matrix. Use the arrow keys to move, Enter to chart a pair.' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('td'),
            used.map((x) => h('th', { scope: 'col', title: x.name }, x.symbol)),
          ),
        ),
        h(
          'tbody',
          {},
          used.map((x, i) =>
            h(
              'tr',
              {},
              h('th', { scope: 'row', title: x.name }, x.symbol),
              used.map((_, j) => cell(i, j)),
            ),
          ),
        ),
      );
      const at = (i, j) => grid.querySelector(`[data-at="${i}-${j}"]`);
      grid.addEventListener('keydown', (e) => {
        const d = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key],
          from = e.target.dataset?.at;
        if (!d || !from || e.altKey) return;
        e.preventDefault();
        e.stopPropagation();
        let [i, j] = from.split('-').map(Number);
        do {
          i += d[0];
          j += d[1];
        } while (i === j);
        const to = at(i, j);
        if (to) {
          e.target.tabIndex = -1;
          to.tabIndex = 0;
          to.focus();
        }
      });
      const head = h('h3', { class: 'sec' }),
        host = h('div', { class: 'host' });
      function choose(i, j) {
        pair = [i, j];
        ctx.state.set('pair', [used[i].symbol, used[j].symbol]);
        for (const b of grid.querySelectorAll('button')) {
          const on = b.dataset.at === `${i}-${j}`;
          b.setAttribute('aria-pressed', String(on));
          b.tabIndex = on ? 0 : -1;
        }
        fill(
          head,
          `${used[i].symbol} and ${used[j].symbol}, over the previous ${WINDOW} shared days `,
          h('span', { class: 'muted' }, `${two(m[i][j])} over the whole range`),
        );
        plot?.destroy();
        plot = null;
        fill(host);
        if (n <= WINDOW) {
          fill(
            host,
            h(
              'p',
              { class: 'tbl-empty' },
              `A rolling line needs more than ${WINDOW} shared days. Pick a longer range.`,
            ),
          );
          return;
        }
        plot = linePlot(host, {
          label: `Rolling ${WINDOW}-day correlation`,
          series: [
            {
              id: 'r',
              name: 'Correlation',
              points: rolling(moves[i], moves[j], WINDOW)
                .map((y, k) => [dates[k + 1], y])
                .slice(WINDOW - 1),
            },
          ],
          x: { type: 'time', utc: true },
          y: { format: (v) => fmt.fixed(v), domain: [-1, 1] },
        });
      }
      const ylds = used.filter((x) => x.yield).map((x) => x.symbol),
        most = Math.max(...used.map((x) => x.series.length)),
        short = used.filter((x) => x.series.length < most * 0.6);
      fill(
        ctx.el,
        bar,
        h(
          'div',
          { class: 'lay' },
          h(
            'div',
            { class: 'left' },
            h('div', { class: 'scroll' }, grid),
            h(
              'div',
              { class: 'scale', 'aria-hidden': 'true' },
              h('span', {}, 'Opposite'),
              [-1, -0.5, 0, 0.5, 1].map((v) =>
                h('i', { class: v > 0 ? 'p' : 'n', style: { '--a': Math.abs(v) } }, String(v).replace('-', '\u2212')),
              ),
              h('span', {}, 'Together'),
            ),
          ),
          h('div', { class: 'right' }, head, host),
          h(
            'div',
            { class: 'notes' },
            [
              ...notes,
              out.length
                ? `Left out, no daily history: ${out.map((x) => `${x.symbol}${x.error && x.error.status !== 404 ? ` (${x.error.message})` : ''}`).join(', ')}.`
                : null,
              short.length
                ? `${short.map((x) => `${x.symbol} has only ${x.series.length} closes`).join(', ')} in this range, which shortens every pair.`
                : null,
            ]
              .filter(Boolean)
              .map((t) => h('p', { class: 'bad' }, t)),
            h(
              'p',
              {},
              `Correlation of daily percent changes over ${n} shared days, ${fmt.date(dates[0], { utc: true })} to ${fmt.date(dates.at(-1), { utc: true })}. `,
              ylds.length
                ? `${ylds.join(', ')} ${ylds.length > 1 ? 'use' : 'uses'} the daily change in yield instead, and bond prices move the other way. `
                : null,
              'Markets that close at different hours look less related than they are.',
            ),
          ),
        ),
      );
      choose(...pair);
      const ok = bars.filter((b) => !b.error);
      ctx.status({
        source: [...new Set(ok.map((b) => b.source))].join(', '),
        asOf: new Date(dates.at(-1)).toISOString().slice(0, 10),
        stale: ok.some((b) => b.stale),
      });
    }
    const start = () => load().catch((e) => ctx.fail(e, start));
    await start();
  },
};
