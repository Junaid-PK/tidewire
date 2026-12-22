# Adding a panel or a data source

Tidewire has no dependencies and no build step. The server in `server/` fetches, checks and caches the data. The page in `public/` draws it. A new panel is usually two files: a route in `server/routes/` and a panel in `public/js/panels/`. Both are picked up by themselves when the server starts.

## House rules

1. **Real data only.** Never invent, simulate or hard-code a market value, headline or event. A missing value shows as `–`. A failed source shows an error with "Try again". Anything computed says how, in a short note or a `title`.
2. **Every panel says where its numbers came from and when**, by calling `ctx.status({ source, asOf, stale })`.
3. **Feed text is untrusted.** Build the page with `h()` and `s()`, never `innerHTML`. External links go through `link()`.
4. **All outside requests go through `server/lib/upstream.js`**, which has a list of allowed hosts. Cache generously. Never work around a block, a captcha or a rate limit.
5. **No dependencies, web fonts, external assets or telemetry.**
6. **Plain, short copy in sentence case.** Use the common word where one exists, and label what a number is.
7. **Tidewire shows information.** It never recommends a trade.
8. **Tidewire has its own look and commands.** Do not copy another terminal's branding, function codes, colours or screens.

## A route file: `server/routes/<name>.js`
```js
import { ApiError, cached, getJSON, getText, pool } from '../lib/upstream.js';
import { num, numNZ, csv } from '../lib/parse.js';
export default [{ path: '/api/thing', handler: async ({ query }) => {
  const c = await cached('thing', 60e3, () => getJSON('https://…'));   // { value, at, stale, error? }
  return { items: transform(c.value), source: 'Name', asOf: new Date(c.at).toISOString(), stale: c.stale };
} }];
```
Throw `new ApiError(status, 'Sentence for the user', 'code')` for expected failures. Validate every query parameter against an allowlist or a strict regex. Export transforms as pure functions and unit-test them. `getQuotes(symbols)` and `getHistory(symbol, range)` are exported from `./market.js`; use them, do not refetch quotes or bars.

## A panel file: `public/js/panels/<id>.js` (lowercase letters only; loaded automatically)
```js
import { h, s, fill, link, cssVar } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
export default {
  id: 'thing', title: 'Thing', group: 'Markets',          // Markets | Stocks | News | Rates and macro | Crypto | Desk
  commands: [{ name: 'THING', help: 'What it shows, in one line', example: 'THING AAPL' }],
  usesSymbol: true,                                        // args[0] is a symbol; follows the linked symbol
  accepts: (sym) => /-USD$/.test(sym), defaultSymbol: 'BTC-USD',   // optional, for panels limited to some symbols
  mount(ctx) { …; return { onSymbol(sym) {…}, destroy() {…} }; },   // both optional. Without onSymbol the panel is remounted.
  background({ store, toast, run, api, quotes }) {},       // optional, runs once at start even if the panel is closed
};
```
`ctx`: `el` (the scrollable body, `.panel-body`), `args` (words after the command, raw case), `symbol` (upper case), `signal`,
`api(path, params)` (GET /api/path, throws Error with a readable message), `quotes(symbols, (map) => …)` (shared live quotes every 8 s; map key = symbol as you passed it; a quote may carry `.error`; returns `{ set(symbols), stop() }`),
`every(ms, asyncFn)` (runs now and repeats; pauses when hidden; handles errors; returns `{ now() }`), `on(target, type, fn)`, `onResize((w, h) => …)`, `onCleanup(fn)`,
`run('CHART NVDA', { fresh: true })` (fresh = new panel), `setSymbol('NVDA')` (points every linked panel at it), `state.get/set(key)` (remembered for this panel), `store.get/set(key)` (shared, localStorage), `toast(text, { cmd })`,
`title(text, sub)`, `status({ source, asOf, stale, note })`, `loading()`, `fail(error, retryFn)`, `empty(text, ...nodes)`.
Everything registered through ctx is cleaned up for you. After an `await`, check `ctx.signal.aborted` before touching the DOM.
A row click on a symbol calls `ctx.setSymbol(sym)`.

## Shared pieces
- `core/table.js` `table({ label, columns, rowKey, onRow, sort, empty })` -> `{ el, set(rows) }`. Sortable, arrow-key navigable, patches in place. Read the comment at the top of the file.
- `core/plot.js` `linePlot(host, opts)` -> `{ update, destroy }` (host needs a height), `barList(items, opts)`, `spark(values, opts)`, `niceTicks`, `timeTicks`. linePlot already has axes, legend, crosshair, tooltip, arrow keys and a table view.
- `core/fmt.js`: `price(v, type) signed pct ratio bp int big change(q) move(q) dir(v) arrow(v) date time asOf ago`. Use these for every number.
- CSS classes from `base.css`: `num up down flat muted soft r l pad row tools stick btn (main quiet, aria-pressed) seg (buttons with aria-pressed) field lab tbl kv sec notice legend key bars`. Read base.css before writing CSS. Put your own CSS in your css file, scoped under `[data-kind="<panel id>"]`, using only the CSS variables from base.css (both themes must work).

## Quote shape (`/api/quotes`, `ctx.quotes`)
`{ symbol, feed, type: stock|etf|index|bond|future|fx|crypto, name, unit: price|yield, currency, last, change, changePct, prevClose, open, high, low, volume, avgVolume, marketCap, enterpriseValue, pe, fwdPe, eps, fwdEps, ps, dividend, dividendYield, beta, sharesOut, revenueTtm, ebitdaTtm, roe, netMargin, grossMargin, debtToEquity, yearHigh, yearHighDate, yearLow, yearLowDate, exchange, country, ext: { session: pre|post, last, change, changePct, volume, asOf } | null, asOf, source, stale?, error?, asked }`
`asked` is the symbol as the caller wrote it: match on it, never on position. A quote dated by day whose feed says "unchanged" gets its change from the daily closes, or null when they cannot settle it.
Any field can be null. Percent fields are already in percent (1.26 means 1.26%). Bonds: `last` is a yield in percent, `change` is in percentage points, `changePct` is null: use `fmt.change(q)` / `fmt.move(q)`. Crypto change is over 24 hours. `asOf` may be a bare date (last close).
## Bars (`/api/history?symbol=&range=`)
Ranges `1D 5D 1M 3M 6M YTD 1Y 2Y 3Y 5Y 10Y MAX` -> `{ symbol, range, interval: 1m|5m|1h|6h|1d|1w|1q, intraday, bars: [{ t, o, h, l, c, v, x? }], source, asOf, fetchedAt, stale }`. `asOf` is when the newest price is from; `fetchedAt` is when it was asked for. Intraday `t` is a real instant. Otherwise `t` is UTC midnight of the trading date: format it with `{ utc: true }`. `x: 1` marks extended hours. YTD includes last year's final close as its first bar. Weekly and quarterly bars carry the period's start date. Volume is 0 where the feed has none.
Also `/api/spark?symbols=a,b&range=1M` -> `{ items: { a: [closes] | null } }` and `/api/search?q=`.
Friendly symbols (SPX, WTI, EURUSD, US10Y, BTC-USD…) are in `server/lib/symbols.js`.

## Look
Nautical chart: buff land, deep water, chart magenta (`--accent`) for focus and the primary action only. Dense but calm. Type sizes 11 to 14px in data areas; one larger number per panel at most.
Up is blue, down is orange (safe for colour-blind readers), always with a sign or arrow. Text in up/down colour uses `--up/--down`; filled marks use `--up-fill/--down-fill`. Series colours `--s1`…`--s6` in fixed order, and an entity keeps its colour. Never put two y scales on one plot. Heat maps: two-ended scale from `--down-fill` through `--mid` to `--up-fill`.
No gradients for decoration, no shadows inside panels, no cards inside panels, no coloured stripe down one side of a box, no emoji.
Panels are resized to anything from 300×200 to 1400×900. Nothing may overflow sideways except a wide table inside its own scroller. Use container queries (`.panel-in` is a size container).

## Checking your work

- Run `PORT=4300 npm run dev`. The server restarts when a route changes; reload the page for panel and style changes.
- `npm test` runs every test. Tests must not touch the network: put small, trimmed samples in `test/fixtures/`.
- `npm run format` tidies the code. The checks on GitHub fail if it has not been run.
- `node tools/shot.mjs --port 4300 --cmd "THING AAPL" --out thing.png --width 700 --height 460 --theme night` draws one panel in headless Chrome, saves a picture, and prints console errors and sideways overflow. Set `CHROME` to the browser's path if you are not on a Mac.
- Before you finish, try both themes, a small panel (320×240), a large one (1100×700), a symbol that does not exist, and a source that is down.
