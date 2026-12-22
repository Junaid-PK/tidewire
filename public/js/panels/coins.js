import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { table } from '../core/table.js';
import { spark } from '../core/plot.js';

/** Rounded first, so a stablecoin's hair of movement reads as a plain 0.00% and takes no colour */
const move = (v) => {
  const r = v == null ? v : Math.round(v * 100) / 100 || 0;
  return h('span', { class: fmt.dir(r) }, fmt.pct(r));
};
const COLS = [
  { key: 'rank', label: '#', firstDir: 1, title: 'Rank by market value' },
  {
    key: 'symbol',
    label: 'Coin',
    align: 'l',
    render: (c) =>
      h(
        'span',
        { class: 'num sy', title: c.market ? c.name : `${c.name}. No ${c.symbol}-USD market on Coinbase.` },
        c.symbol,
      ),
  },
  { key: 'name', label: 'Name', align: 'l', render: (c) => h('span', { class: 'name', title: c.name }, c.name) },
  {
    key: 'price',
    label: 'Price',
    title: 'US dollars, averaged across exchanges by CoinGecko',
    render: (c) => h('span', { title: `Updated ${fmt.asOf(c.asOf)}` }, fmt.price(c.price)),
  },
  { key: 'h1', label: '1h', title: 'Change over one hour', render: (c) => move(c.h1) },
  { key: 'h24', label: '24h', title: 'Change over 24 hours', render: (c) => move(c.h24) },
  { key: 'd7', label: '7d', title: 'Change over seven days', render: (c) => move(c.d7) },
  {
    key: 'spark',
    label: '7-day trend',
    sort: false,
    render: (c) => spark(c.spark, { height: 16, label: `${c.name}, seven-day trend, ${fmt.pct(c.d7)}` }),
  },
  {
    key: 'marketCap',
    label: 'Market value',
    title: 'Price times coins in circulation',
    render: (c) => fmt.big(c.marketCap),
  },
  {
    key: 'volume',
    label: 'Volume 24h',
    title: 'US dollars traded in the last 24 hours, as reported to CoinGecko',
    render: (c) => fmt.big(c.volume),
  },
  {
    key: 'athPct',
    label: 'From high',
    title: 'Distance from the all-time high',
    render: (c) =>
      h('span', { title: `All-time high ${fmt.price(c.ath)} on ${fmt.date(c.athDate)}` }, fmt.pct(c.athPct, 1)),
  },
];

export default {
  id: 'coins',
  title: 'Crypto markets',
  group: 'Crypto',
  commands: [{ name: 'COINS', help: 'The 50 largest coins by market value', example: 'COINS' }],
  mount(ctx) {
    ctx.loading();
    const sum = h('div', { class: 'sum' }),
      scroll = h('div', { class: 'scroll' });
    const tbl = table({
      label: 'The 50 largest coins by market value',
      columns: COLS,
      rowKey: (c) => c.id,
      sort: ctx.state.get('sort', { key: 'rank', dir: 1 }),
      onSort: (x) => ctx.state.set('sort', x),
      rowClass: (c) => (c.market ? '' : 'off'),
      onRow(c) {
        if (c.market) {
          ctx.setSymbol(c.market);
          ctx.status({ note: null });
        } else ctx.status({ note: `No ${c.symbol}-USD market on Coinbase, so nothing to open` });
      },
    });
    scroll.append(tbl.el);
    ctx.every(120e3, async () => {
      const d = await ctx.api('coins');
      if (ctx.signal.aborted) return;
      if (!scroll.isConnected) fill(ctx.el, sum, scroll);
      const fact = (k, v, title) => h('span', { title }, `${k} `, h('b', { class: 'num' }, v));
      fill(
        sum,
        fact(
          `Total value of these ${d.coins.length} coins`,
          `$${fmt.big(d.total)}`,
          'Sum of the market values below, stablecoins included',
        ),
        fact(
          'Bitcoin’s share of them',
          fmt.ratio(d.btcShare),
          'Bitcoin’s market value divided by that total, not by the whole crypto market',
        ),
      );
      tbl.set(d.coins);
      ctx.status({ source: d.source, asOf: d.asOf, stale: d.stale });
    });
  },
};
