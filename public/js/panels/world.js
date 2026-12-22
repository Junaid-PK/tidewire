import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { table } from '../core/table.js';
import { settle, latest } from './watch.js';

// Friendly symbol and a name short enough for a dense board
export const GROUPS = [
  [
    'Americas',
    {
      SPX: 'S&P 500',
      NDX: 'Nasdaq 100',
      COMP: 'Nasdaq Composite',
      DJI: 'Dow Jones',
      RUT: 'Russell 2000',
      VIX: 'VIX volatility',
      TSX: 'Canada TSX',
      BOVESPA: 'Brazil Bovespa',
    },
  ],
  ['Europe', { STOXX: 'Europe 600', FTSE: 'UK FTSE 100', DAX: 'Germany DAX', CAC: 'France CAC 40' }],
  [
    'Asia-Pacific',
    {
      NIKKEI: 'Japan Nikkei 225',
      HSI: 'Hang Seng',
      SSEC: 'Shanghai Comp.',
      KOSPI: 'Korea KOSPI',
      ASX: 'Australia ASX 200',
      NIFTY: 'India Nifty 50',
    },
  ],
  ['US futures', { ES: 'S&P 500', NQ: 'Nasdaq 100', YM: 'Dow Jones' }],
  [
    'Rates',
    {
      US3M: 'US 3-month',
      US2Y: 'US 2-year',
      US5Y: 'US 5-year',
      US10Y: 'US 10-year',
      US30Y: 'US 30-year',
      DE10Y: 'Germany 10-year',
      UK10Y: 'UK 10-year',
      JP10Y: 'Japan 10-year',
    },
  ],
  [
    'Commodities',
    {
      WTI: 'WTI crude',
      BRENT: 'Brent crude',
      NATGAS: 'Natural gas',
      GOLD: 'Gold',
      SILVER: 'Silver',
      COPPER: 'Copper',
      PLATINUM: 'Platinum',
      CORN: 'Corn',
      WHEAT: 'Wheat',
      SOYBEANS: 'Soybeans',
    },
  ],
  [
    'Currencies',
    {
      DXY: 'US Dollar Index',
      EURUSD: 'EUR/USD',
      GBPUSD: 'GBP/USD',
      USDJPY: 'USD/JPY',
      USDCHF: 'USD/CHF',
      AUDUSD: 'AUD/USD',
      USDCAD: 'USD/CAD',
      USDCNY: 'USD/CNY',
      USDINR: 'USD/INR',
      USDMXN: 'USD/MXN',
    },
  ],
  [
    'Crypto',
    { 'BTC-USD': 'Bitcoin', 'ETH-USD': 'Ether', 'SOL-USD': 'Solana', 'XRP-USD': 'XRP', 'DOGE-USD': 'Dogecoin' },
  ],
].map(([title, names]) => ({ title, rows: Object.entries(names).map(([symbol, name]) => ({ symbol, name })) }));
const SYMBOLS = GROUPS.flatMap((g) => g.rows.map((r) => r.symbol));

const QUIET = 30 * 60e3,
  dayOnly = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v ?? '');
/** Not trading now: the feed gives only a date, or the last quote is over 30 minutes old (index feeds run up to 15 minutes late) */
export const isShut = (q, now = Date.now()) => !!q?.asOf && (dayOnly(q.asOf) || now - Date.parse(q.asOf) > QUIET);
/** "14:05", "close 21 Dec", or "close 11:45" for an index whose session has ended today */
export function when(q, now = Date.now()) {
  if (!q?.asOf) return '–';
  if (dayOnly(q.asOf)) return fmt.asOf(q.asOf);
  const t = now - Date.parse(q.asOf) < 18 * 3600e3 ? fmt.time(q.asOf) : fmt.asOf(q.asOf);
  return q.type === 'index' && isShut(q, now) && t.length < 6 ? `close ${t}` : t;
}

const COLUMNS = (title) => [
  {
    key: 'name',
    label: title,
    align: 'l',
    value: (r) => r.name,
    render: (r) => h('span', { title: `${r.symbol}, ${r.q?.name ?? r.name}` }, r.name),
  },
  {
    key: 'last',
    label: 'Last',
    value: (r) => r.q?.last,
    render: (r) => (r.q?.last == null ? h('span', { title: r.q?.error }, '–') : fmt.price(r.q.last, r.q.type)),
  },
  {
    key: 'change',
    label: 'Change',
    title: 'Against the previous close. Coins: over 24 hours. Yields: percentage points.',
    value: (r) => r.q?.change,
    render: (r) =>
      h(
        'span',
        { class: fmt.dir(r.q?.change), title: r.q?.note },
        r.q?.type === 'bond' ? fmt.signed(r.q.change, 3) : fmt.change(r.q),
      ),
  },
  {
    key: 'pct',
    label: title === 'Rates' ? 'Basis pts' : '%',
    title:
      title === 'Rates'
        ? 'Change in basis points (hundredths of a percentage point)'
        : 'Percent against the previous close. Coins: over 24 hours.',
    value: (r) => (r.q?.type === 'bond' ? r.q.change : r.q?.changePct),
    render: (r) => h('span', { class: fmt.dir(r.q?.change) }, fmt.move(r.q)),
  },
  {
    key: 'time',
    label: 'Time',
    title: 'When this price was set, in your time zone',
    value: (r) => (r.q?.asOf ? Date.parse(r.q.asOf) : null),
    render: (r) => [
      isShut(r.q)
        ? h('span', {
            class: 'ring',
            role: 'img',
            'aria-label': 'Not trading now',
            title: 'Not trading now. This is the last close, or a price over 30 minutes old.',
          })
        : null,
      when(r.q),
    ],
  },
];

export default {
  id: 'world',
  title: 'World markets',
  group: 'Markets',
  commands: [
    {
      name: 'WORLD',
      help: 'Indexes, futures, yields, commodities, currencies and coins on one board',
      example: 'WORLD',
    },
  ],
  mount(ctx) {
    const quotes = new Map(),
      closes = new Map(),
      asked = new Map();
    let tables = null,
      feed;
    const start = () => {
      ctx.loading();
      feed
        ? feed.set(SYMBOLS)
        : (feed = ctx.quotes(SYMBOLS, onQuotes, (e) => {
            if (!tables) ctx.fail(e, start);
          }));
    };
    function build() {
      tables = GROUPS.map((g) => ({
        g,
        t: table({
          label: g.title,
          columns: COLUMNS(g.title),
          rowKey: (r) => r.symbol,
          onRow: (r) => ctx.setSymbol(r.symbol),
          rowClass: (r) => (isShut(r.q) ? 'shut' : ''),
        }),
      }));
      fill(
        ctx.el,
        h(
          'div',
          { class: 'board' },
          tables.map(({ t }) => h('section', { class: 'grp' }, t.el)),
        ),
      );
    }
    function paint() {
      for (const { g, t } of tables)
        t.set(g.rows.map((r) => ({ ...r, q: settle(quotes.get(r.symbol), closes.get(r.symbol)) })));
      const good = [...quotes.values()].filter((q) => !q.error);
      ctx.status({
        source: [...new Set(good.map((q) => q.source))].sort().join(', '),
        asOf: latest(good.map((q) => q.asOf)),
        stale: good.some((q) => q.stale),
        note: 'Ring: last close, or no trade for 30 minutes',
      });
    }
    function onQuotes(map) {
      for (const [k, q] of map) {
        const was = quotes.get(k);
        quotes.set(k, q.error && was && !was.error ? { ...was, stale: true } : q);
      }
      const all = [...quotes.values()];
      if (all.every((q) => q.error)) {
        if (!tables) ctx.fail(all[0].error, start);
        return;
      }
      if (!tables) build();
      paint();
      repair();
    }
    /** Indexes whose change the feed has already reset to zero get it back from daily closes */
    async function repair() {
      const need = [...quotes]
        .filter(([k, q]) => q.change === 0 && dayOnly(q.asOf) && !(Date.now() - asked.get(k) < 5 * 60e3))
        .map(([k]) => k);
      if (!need.length) return;
      need.forEach((k) => asked.set(k, Date.now()));
      try {
        const { items } = await ctx.api('spark', { symbols: need, range: '1M' });
        if (ctx.signal.aborted) return;
        for (const k in items) if (items[k]) closes.set(k, items[k]);
        paint();
      } catch {
        /* tried again in five minutes */
      }
    }
    start();
  },
};
