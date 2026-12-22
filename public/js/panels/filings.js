import { h, fill, link } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { table } from '../core/table.js';
import { cikOf, companyNotice, isTicker, typedCik } from './fin.js';

const TYPES = [
  ['all', 'All'],
  ['annual', 'Annual'],
  ['quarterly', 'Quarterly'],
  ['current', 'Current reports'],
  ['insider', 'Insider'],
];
export default {
  id: 'filings',
  title: 'SEC filings',
  group: 'Stocks',
  usesSymbol: true,
  accepts: isTicker,
  defaultSymbol: 'AAPL',
  commands: [
    {
      name: 'FILINGS',
      args: '[all|annual|quarterly|current|insider]',
      help: 'Recent SEC filings with links to each document',
      example: 'FILINGS AAPL',
    },
  ],
  mount(ctx) {
    const asked = TYPES.find(([k]) => k === ctx.args[1]?.toLowerCase())?.[0];
    let sym = ctx.symbol,
      type = asked ?? ctx.state.get('type', 'all'),
      run = 0,
      ui = null;
    const open = (r) => window.open(r.url, '_blank', 'noopener,noreferrer');
    async function load() {
      const my = ++run,
        want = sym;
      try {
        const d = await ctx.api('filings', { symbol: want, type, cik: cikOf(ctx, want) });
        if (my === run && !ctx.signal.aborted) draw(d);
      } catch (e) {
        if (my !== run || ctx.signal.aborted) return;
        if (companyNotice(ctx, e, want, restart)) ui = null;
        else throw e;
      }
    }
    function restart() {
      ui = null;
      ctx.loading('Loading SEC filings');
      timer.now();
    }
    function build() {
      ui = {
        seg: h(
          'div',
          { class: 'seg', role: 'group', 'aria-label': 'Kind of filing' },
          TYPES.map(([k, label]) =>
            h(
              'button',
              {
                type: 'button',
                data: { k },
                onclick: () => {
                  type = k;
                  ctx.state.set('type', k);
                  timer.now();
                },
              },
              label,
            ),
          ),
        ),
        name: h('span', { class: 'fin-name' }),
        note: h('p', { class: 'muted pad' }),
      };
      ui.tbl = table({
        label: 'SEC filings',
        rowKey: (r) => r.id,
        onRow: open,
        empty: 'No filings of this kind in the period the SEC lists here.',
        sort: { key: 'filed', dir: -1 },
        columns: [
          {
            key: 'filed',
            label: 'Filed',
            align: 'l',
            value: (r) => r.at,
            firstDir: -1,
            render: (r) =>
              h('span', { title: `Accepted ${fmt.date(r.at)} at ${fmt.time(r.at)}, your time` }, fmt.date(r.filed)),
          },
          { key: 'form', label: 'Form', align: 'l', render: (r) => link(r.url, r.form, { class: 'num' }) },
          { key: 'what', label: 'What it is', align: 'l', render: (r) => h('span', { title: r.what }, r.what) },
          {
            key: 'period',
            label: 'Period or event',
            align: 'l',
            render: (r) => (r.period ? fmt.date(r.period) : fmt.DASH),
          },
        ],
      });
      fill(
        ctx.el,
        h(
          'div',
          { class: 'filings' },
          h('div', { class: 'tools' }, ui.seg, ui.name, (ui.cik = h('span'))),
          h('div', { class: 'filings-scroll' }, ui.tbl.el, ui.note),
        ),
      );
    }
    function draw(d) {
      if (!ui) build();
      ui.seg.querySelectorAll('button').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.k === d.type));
        b.title = `${fmt.int(d.counts[b.dataset.k])} filings`;
      });
      ui.name.textContent = d.name;
      ui.name.title = `${d.name}, CIK ${d.cik}`;
      fill(ui.cik, typedCik(ctx, sym, restart));
      ui.tbl.set(d.items);
      const n = d.items.length,
        total = d.counts[d.type];
      fill(
        ui.note,
        n < total
          ? `Newest ${fmt.int(n)} of ${fmt.int(total)} filed since ${fmt.date(d.since)}. `
          : `Filed since ${fmt.date(d.since)}. `,
        link(d.more, 'Everything on sec.gov'),
      );
      ctx.status({ source: d.source, asOf: d.asOf, stale: d.stale });
    }
    ctx.loading('Loading SEC filings');
    const timer = ctx.every(10 * 60e3, load);
    return {
      onSymbol(next) {
        sym = next;
        restart();
      },
    };
  },
};
