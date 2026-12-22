import { h, fill, cssVar } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { niceTicks } from '../core/plot.js';
import { table } from '../core/table.js';
import * as ind from '../lib/indicators.js';

const MIN = 60e3,
  DAY = 86400e3,
  clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const RANGES = ['1D', '5D', '1M', '3M', '6M', 'YTD', '1Y', '2Y', '5Y', '10Y', 'MAX'];
const STEP = { '1m': MIN, '5m': 5 * MIN, '1h': 60 * MIN, '6h': 360 * MIN, '1d': DAY, '1w': 7 * DAY, '1q': 91 * DAY };
const UNIT = { '1h': '1-hour', '6h': '6-hour', '1d': 'daily', '1w': 'weekly', '1q': 'quarterly' };
// A longer history with the same bar size, fetched only when a study needs bars from before the visible range.
const WARM = { '1M': '2Y', '3M': '2Y', '6M': '2Y', YTD: '2Y', '1Y': '2Y', '2Y': '3Y', '5Y': '10Y' };
const STUDIES = [
  { id: 'sma20', name: 'SMA 20', color: 's3', calc: (c) => [ind.sma(c, 20)] },
  { id: 'sma50', name: 'SMA 50', color: 's4', calc: (c) => [ind.sma(c, 50)] },
  { id: 'sma200', name: 'SMA 200', color: 's5', calc: (c) => [ind.sma(c, 200)] },
  { id: 'ema12', name: 'EMA 12', color: 's3', dash: true, calc: (c) => [ind.ema(c, 12)] },
  { id: 'ema26', name: 'EMA 26', color: 's4', dash: true, calc: (c) => [ind.ema(c, 26)] },
  {
    id: 'bb',
    name: 'Bollinger 20, 2',
    color: 'text-2',
    band: true,
    calc: (c) => {
      const b = ind.bollinger(c, 20, 2);
      return [b.upper, b.lower, b.mid];
    },
  },
  { id: 'vwap', name: 'VWAP', color: 'text', calc: (c, bars) => [bars.map((b) => b.w ?? null)] },
  { id: 'rsi', name: 'RSI 14', strip: true, calc: (c) => [ind.rsi(c, 14)] },
  {
    id: 'macd',
    name: 'MACD 12, 26, 9',
    strip: true,
    calc: (c) => {
      const m = ind.macd(c);
      return [m.line, m.signal, m.hist];
    },
  },
];
const COLORS = [
  'surface',
  'land',
  'raise',
  'water',
  'rule',
  'rule-2',
  'text',
  'text-2',
  'muted',
  'up',
  'down',
  'up-fill',
  'down-fill',
  's1',
  's3',
  's4',
  's5',
];
const memo = new Map(); // recent histories, so going back to a symbol is instant
const instant = (v) => (/T/.test(v ?? '') ? Date.parse(String(v).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) : NaN);
const guess = (s) =>
  /^(US|DE|UK|JP)\d+[MY]$/.test(s) ? 'bond' : /^(EUR|GBP|AUD|NZD|USD)[A-Z]{3}$/.test(s) ? 'fx' : undefined; // right decimals before the first quote lands
const monthName = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });

let rerun = null;
/** What was last clicked in a panel beats the words of its command, until that command is typed again. */
export const recall = (ctx, typed) => {
  const s = ctx.state.get('view');
  return s?.typed === typed && rerun !== ctx.id ? s : null;
};
/** Call from destroy(): retyping a command remounts the panel within the same task, switching workspace does not. */
export const leaving = (ctx) => {
  rerun = ctx.id;
  queueMicrotask(() => {
    rerun = null;
  });
};

export default {
  id: 'chart',
  title: 'Price chart',
  group: 'Stocks',
  usesSymbol: true,
  commands: [
    {
      name: 'CHART',
      args: '<symbol> [range] [candles|line]',
      help: 'Price chart with volume and studies, from one day to all history',
      example: 'CHART AAPL 1Y',
    },
  ],
  mount(ctx) {
    const words = ctx.args.slice(1).map((w) => w.toUpperCase()),
      typed = words.join(' '),
      was = recall(ctx, typed),
      prefs = { log: false, ext: false, studies: [], ...ctx.state.get('prefs') };
    const S = {
      sym: ctx.symbol,
      range: was?.range ?? words.find((w) => RANGES.includes(w)) ?? ctx.state.get('view')?.range ?? '1Y',
      style:
        was?.style ??
        (words.includes('LINE')
          ? 'line'
          : words.includes('CANDLES')
            ? 'candles'
            : (ctx.state.get('view')?.style ?? 'candles')),
      ...prefs,
      on: new Set(prefs.studies),
      q: null,
      data: null,
      m: null,
      view: null,
      cur: null,
      measure: null,
      asTable: false,
      error: null,
    };
    const bad = words.filter((w) => !RANGES.includes(w) && w !== 'LINE' && w !== 'CANDLES');
    if (bad.length) ctx.toast(`CHART does not know “${bad.join(' ')}”. Ranges are ${RANGES.join(', ')}.`);
    const remember = () => {
      ctx.state.set('view', { typed, range: S.range, style: S.style });
      ctx.state.set('prefs', { log: S.log, ext: S.ext, studies: [...S.on] });
    };

    // ---------- controls ----------
    const btn = (label, title, onclick, cls = 'btn quiet') =>
      h('button', { type: 'button', class: cls, title, onclick }, label);
    const press = (list, on) => list.forEach((b) => b.setAttribute('aria-pressed', String(on)));
    const rangeBtns = RANGES.map((r) =>
      h('button', { type: 'button', onclick: () => setRange(r) }, r === 'MAX' ? 'Max' : r),
    );
    const rangeSel = h(
      'select',
      { class: 'field', 'aria-label': 'Range', onchange: () => setRange(rangeSel.value) },
      RANGES.map((r) => h('option', { value: r }, r === 'MAX' ? 'Max' : r)),
    );
    const view = () => ({
      // drawn twice: in the bar, and in the menu when the panel is too narrow for the bar
      candles: h('button', { type: 'button', onclick: () => setStyle('candles') }, 'Candles'),
      line: h('button', { type: 'button', onclick: () => setStyle('line') }, 'Line'),
      log: btn('Log', 'Logarithmic price scale: equal distances are equal percent moves', () => {
        S.log = !S.log;
        remember();
        paintControls();
        redraw();
      }),
      ext: btn('Extended hours', 'Show trading before the open and after the close, shaded', () => {
        S.ext = !S.ext;
        remember();
        rebuild();
      }),
    });
    const A = view(),
      B = view(),
      segOf = (v) => h('div', { class: 'seg', role: 'group', 'aria-label': 'Style' }, v.candles, v.line);
    const checks = new Map(
      STUDIES.map((st) => [
        st.id,
        h('input', {
          type: 'checkbox',
          checked: S.on.has(st.id),
          onchange: (e) => {
            e.target.checked ? S.on.add(st.id) : S.on.delete(st.id);
            remember();
            rebuild();
            extras();
          },
        }),
      ]),
    );
    const pick = (ids) =>
      ids.map((id) => {
        const st = STUDIES.find((x) => x.id === id);
        return h('label', { class: 'ch-pick' }, checks.get(id), swatch(st), st.name);
      });
    const vwapNote = h('p', { class: 'muted' }),
      menu = h(
        'div',
        { class: 'ch-menu', popover: 'auto', role: 'group', 'aria-label': 'Studies' },
        h('div', { class: 'ch-narrow row' }, segOf(B), B.log, B.ext),
        pick(['sma20', 'sma50', 'sma200', 'ema12', 'ema26', 'bb', 'vwap']),
        vwapNote,
        h('hr'),
        pick(['rsi', 'macd']),
        h('p', { class: 'muted' }, 'Studies count bars. On daily bars, SMA 50 covers 50 trading days.'),
      );
    const menuBtn = btn('Studies', 'Choose moving averages, bands, RSI and MACD', () => menu.togglePopover(), 'btn');
    menuBtn.setAttribute('aria-haspopup', 'true');
    ctx.on(menu, 'toggle', (e) => {
      menuBtn.setAttribute('aria-expanded', String(e.newState === 'open'));
    });
    ctx.on(menu, 'beforetoggle', (e) => {
      if (e.newState !== 'open') return;
      const r = menuBtn.getBoundingClientRect(),
        up = innerHeight - r.bottom < 220 && r.top > innerHeight - r.bottom;
      Object.assign(menu.style, {
        left: `${clamp(r.left, 8, Math.max(8, innerWidth - 268))}px`,
        top: up ? 'auto' : `${r.bottom + 4}px`,
        bottom: up ? `${innerHeight - r.top + 4}px` : 'auto',
        maxHeight: `${(up ? r.top : innerHeight - r.bottom) - 12}px`,
      });
    });
    const tableBtn = btn('Table', 'Show the bars as a table', () => {
      S.asTable = !S.asTable;
      tableBtn.textContent = S.asTable ? 'Chart' : 'Table';
      copyBtn.hidden = !S.asTable;
      paintAll();
    });
    const copyBtn = btn('Copy', 'Copy every row, ready to paste into a spreadsheet', copyRows);
    copyBtn.hidden = true;

    const quoteEl = h('div', { class: 'ch-quote' }),
      ohlcEl = h('div', { class: 'ch-ohlc num' }),
      legend = h('div', { class: 'ch-legend legend', hidden: true }),
      say = h('div', { class: 'ch-say', 'aria-live': 'polite' });
    const base = h('canvas', { 'aria-hidden': 'true' }),
      over = h('canvas', { 'aria-hidden': 'true' }),
      msg = h('div', { class: 'ch-msg', hidden: true }),
      stage = h(
        'div',
        { class: 'ch-stage wait', tabindex: '0', role: 'img', 'aria-label': `Price chart for ${S.sym}, loading` },
        base,
        over,
      ),
      tableEl = h('div', { class: 'ch-table', hidden: true });
    const head = h('div', { class: 'ch-head' }, quoteEl, ohlcEl);
    let grid = null;
    fill(
      ctx.el,
      h(
        'div',
        { class: 'ch' },
        h(
          'div',
          { class: 'tools' },
          h('div', { class: 'seg ch-wide', role: 'group', 'aria-label': 'Range' }, rangeBtns),
          h('span', { class: 'ch-narrow' }, rangeSel),
          h('span', { class: 'ch-wide' }, segOf(A)),
          menuBtn,
          h('span', { class: 'ch-wide' }, A.log, A.ext),
          h('span', { class: 'grow' }),
          copyBtn,
          tableBtn,
        ),
        menu,
        head,
        legend,
        h('div', { class: 'ch-main' }, stage, msg, tableEl),
        say,
      ),
    );

    function paintControls() {
      rangeBtns.forEach((b, i) => press([b], RANGES[i] === S.range));
      rangeSel.value = S.range;
      press([A.candles, B.candles], S.style === 'candles');
      press([A.line, B.line], S.style === 'line');
      const flat = S.m && S.m.low <= 0;
      for (const b of [A.log, B.log]) {
        b.disabled = !!flat;
        b.title = flat
          ? 'Not available: these prices reach zero or below'
          : 'Logarithmic price scale: equal distances are equal percent moves';
      }
      press([A.log, B.log], S.log && !flat);
      const short = isShort();
      for (const b of [A.ext, B.ext]) {
        b.hidden = !short;
        b.disabled = !!S.m && !S.m.hasX;
        b.title = b.disabled
          ? 'The source has no extended-hours prices for this symbol'
          : 'Show trading before the open and after the close, shaded';
      }
      press([A.ext, B.ext], S.ext && !(S.m && !S.m.hasX));
      const can = !S.m || S.m.canVwap;
      checks.get('vwap').disabled = !can;
      vwapNote.textContent = can
        ? 'VWAP restarts each trading day and leaves out extended hours and closing-auction prints.'
        : 'VWAP needs a 1D or 5D range and a symbol with volume.';
      menuBtn.textContent = S.on.size ? `Studies (${S.on.size})` : 'Studies';
    }
    /** Low and high for scaling. The feed has a few bad prints (a wick four times away from both open and close); they stay in the data but must not flatten the chart. */
    const ends = (b) => {
      const lo = Math.min(b.o, b.c),
        hi = Math.max(b.o, b.c);
      return [b.l > 0 && b.l < lo / 4 ? lo : b.l, hi > 0 && b.h > hi * 4 ? hi : b.h];
    };
    const isShort = () => S.range === '1D' || S.range === '5D';
    function setRange(r) {
      if (r === S.range && !S.error) return;
      S.range = r;
      S.view = S.measure = null;
      remember();
      paintControls();
      load();
    }
    function setStyle(s) {
      S.style = s;
      remember();
      rebuild();
    }

    // ---------- data ----------
    async function get(sym, range) {
      const r = await ctx.api('history', { symbol: sym, range }),
        k = `${sym} ${range}`;
      r.bars = ind.mend(r.bars, guess(sym) === 'bond');
      memo.delete(k);
      memo.set(k, r);
      if (memo.size > 60) memo.delete(memo.keys().next().value);
      return r;
    }
    async function load() {
      const { sym, range } = S,
        key = `${sym} ${range}`,
        mine = () => !ctx.signal.aborted && S.key === key;
      S.key = key;
      S.loadedAt = Date.now();
      if (S.data?.key !== key) {
        S.cur = null;
        const m = memo.get(key);
        if (m) take(key, m);
        else {
          S.error = null;
          msg.hidden = true;
          stage.classList.add('wait');
          stage.dataset.wait = `Loading ${sym} ${range}…`;
          stage.setAttribute('aria-label', summary());
          paintQuote();
          paintBar();
        }
      }
      try {
        let r = await get(sym, range);
        // Quarterly bars say little about a young company; ten years of weekly bars hold its whole life.
        if (r.interval === '1q' && r.bars.length < 40) r = await get(sym, '10Y').catch(() => r);
        if (mine()) take(key, r);
      } catch (e) {
        if (mine() && e.name !== 'AbortError') failed(e, key);
      }
    }
    function take(key, main) {
      S.error = S.lost = null;
      msg.hidden = true;
      stage.classList.remove('wait');
      S.data = S.data?.key === key ? { ...S.data, main } : { key, main };
      ctx.title(null, main.symbol);
      rebuild();
      extras();
    }
    /** Older bars for the studies, and daily bars for the week or quarter in progress. The chart is already up, so a failure only costs the extra detail. */
    async function extras() {
      const d = S.data;
      if (!d) return;
      const { main, key } = d,
        warm = !main.intraday && main.interval !== '1q' && S.on.size ? WARM[S.range] : null,
        want = [];
      if (warm && !d.pre) want.push(get(S.sym, warm).then((r) => ({ pre: r })));
      if (/1[wq]/.test(main.interval) && main.source !== 'Coinbase')
        want.push(get(S.sym, '6M').then((r) => ({ daily: r })));
      if (!want.length) return;
      const got = await Promise.allSettled(want);
      if (ctx.signal.aborted || S.data?.key !== key) return;
      for (const g of got) if (g.status === 'fulfilled') Object.assign(S.data, g.value);
      rebuild();
    }
    function failed(e, key) {
      if (S.data?.key === key) {
        S.lost = e.message;
        paintStatus();
        return;
      } // keep the chart we have; the footer says it is not updating
      S.error = e;
      S.lost = null;
      S.m = null;
      S.data = null;
      stage.classList.remove('wait');
      ctx.status({ source: null, asOf: null, note: null, stale: false });
      ctx.status({ error: e.message });
      fill(
        msg,
        h('p', {}, e.message),
        h(
          'div',
          { class: 'row' },
          isShort() && e.status === 404 ? btn('Show 1 month', null, () => setRange('1M'), 'btn main') : null,
          btn(
            'Try again',
            null,
            () => {
              fill(msg, h('p', {}, `Loading ${S.sym} ${S.range}…`));
              load();
            },
            'btn',
          ),
        ),
      );
      msg.hidden = false;
      paintAll();
    }
    /** What is drawn, unless it still belongs to the symbol or range before this one */
    const shown = () => (S.data?.key === S.key ? S.m : null);
    function trade() {
      const q = S.q;
      if (!q || q.error) return null;
      const e = S.ext && q.ext?.asOf ? q.ext : null;
      return e ? { price: e.last, t: instant(e.asOf), x: true } : { price: q.last, t: instant(q.asOf) };
    }
    /** Turn the raw histories, the live quote and the options into what is drawn */
    function rebuild() {
      const d = S.data;
      if (!d) {
        S.m = null;
        paintAll();
        return;
      }
      if (d.key !== S.key) {
        paintQuote();
        return;
      }
      const { main } = d,
        short = isShort();
      let step = STEP[main.interval] ?? DAY,
        bars = main.bars,
        from = 0,
        unit = UNIT[main.interval] ?? main.interval,
        hasX = false,
        days = null,
        canVwap = false;
      if (short) {
        bars = ind.clean(bars, step);
        hasX = bars.some((b) => b.x);
        if (!S.ext) bars = bars.filter((b) => !b.x);
        bars = ind.withTrade(bars, trade(), step);
        days = ind.sessions(bars, step);
        if (S.range === '5D') from = ind.lastDays(bars, 5, days, step);
        canVwap = share(bars) > 0.2;
        if (canVwap) {
          const w = ind.vwap(bars, days.starts, { skipAuction: true });
          bars = bars.map((b, i) => ({ ...b, w: w[i] }));
        }
        if (S.style === 'candles' && !bare(bars)) {
          // wide enough candles to read: merge minutes until they fit the panel
          const room = Math.max(40, (size.w || stage.clientWidth || 600) - 64) / 4,
            merged =
              [1, 2, 5, 10, 15, 30, 60]
                .map((m) => m * MIN)
                .find((s) => s >= step && s % step === 0 && ((bars.length - from) * step) / s <= room) ?? 60 * MIN;
          if (merged > step) {
            const early = ind.group(bars.slice(0, from), merged);
            bars = [...early, ...ind.group(bars.slice(from), merged)];
            from = early.length;
            step = merged;
            days = { ...ind.sessions(bars, step), clock: days.clock };
          }
        }
        unit = step < 60 * MIN ? `${step / MIN}-minute` : `${step / (60 * MIN)}-hour`;
      } else if (main.intraday) days = ind.sessions(bars, step);
      else {
        if (main.interval === '1d') bars = ind.withQuote(bars, S.q);
        else if (d.daily?.interval === '1d') bars = ind.rebuild(bars, ind.withQuote(d.daily.bars, S.q), main.interval);
        if (S.on.size && d.pre?.interval === main.interval) {
          const early = d.pre.bars.filter((b) => b.t < bars[0].t);
          from = early.length;
          bars = [...early, ...bars];
        }
      }
      if (from >= bars.length) from = 0;
      const seen = bars.slice(from),
        closes = bars.map((b) => b.c),
        studies = STUDIES.filter((st) => S.on.has(st.id) && (st.id !== 'vwap' || canVwap)).map((st) => ({
          ...st,
          v: st.calc(closes, bars),
        }));
      // Once the market shuts, the official close is in the quote, not in the last minute bar. A delayed quote is older than the bars and is ignored.
      const newer =
          !short ||
          (!(S.ext && hasX) &&
            (/^\d{4}-\d\d-\d\d$/.test(S.q?.asOf ?? '') || instant(S.q?.asOf) >= bars.at(-1).t + step)),
        now = (newer ? S.q?.last : null) ?? bars.at(-1).c,
        type = S.q?.type ?? guess(S.sym);
      const m = {
        bars,
        from,
        now,
        step,
        unit,
        hasX,
        canVwap,
        days,
        starts: new Set(days?.starts),
        studies,
        intraday: main.intraday,
        interval: main.interval,
        hasVol: share(seen) > 0.2,
        line: S.style === 'line' || bare(seen),
        low: Math.min(...seen.map((b) => b.l)),
        type,
        d: fmt.decimals(seen.at(-1).c, type),
      };
      follow(S.m, m);
      S.m = m;
      paintAll();
    }
    const bare = (bars) => bars.filter((b) => b.no?.includes('o')).length > bars.length / 2; // mostly closes: candles would say nothing
    const share = (bars) => bars.reduce((n, b) => n + (b.v > 0), 0) / (bars.length || 1);
    /** Keep the zoomed window and the cursor on the same moments when bars are added, dropped or regrouped */
    function follow(old, m) {
      if (!old || !old.bars.length) return;
      const n = m.bars.length,
        same = old.step === m.step;
      const at = (x) => {
        const i = clamp(Math.floor(x), 0, old.bars.length - 1),
          t = old.bars[i].t;
        let k = m.bars.findIndex((b) => b.t >= t);
        if (k < 0) k = n - 1;
        return k + (same && m.bars[k].t === t ? x - i : 0);
      };
      if (S.view) {
        const { a, b } = S.view,
          end = b >= old.bars.length - 0.01;
        const B = end ? n : at(b - 1) + 1;
        setView(same ? B - (b - a) : at(a), B, m);
      }
      if (S.cur) S.cur.i = Math.round(at(S.cur.i));
      if (S.measure) {
        S.measure.i = Math.round(at(S.measure.i));
        S.measure.j = Math.round(at(S.measure.j));
      }
    }
    const win = (m = S.m) => S.view ?? { a: m.from, b: m.bars.length };
    function setView(a, b, m = S.m) {
      const lo = m.from,
        hi = m.bars.length,
        w = clamp(b - a, Math.min(10, hi - lo), hi - lo);
      a = clamp(a, lo, hi - w);
      S.view = w >= hi - lo - 0.01 ? null : { a, b: a + w };
    }
    function zoom(f, x) {
      if (!S.m) return;
      const { a, b } = win(),
        g = S.geo,
        at = x == null || !g ? b : clamp(a + (x - g.left) / g.slot, a, b);
      setView(at - (at - a) * f, at + (b - at) * f);
      redraw();
    }

    // ---------- text around the plot ----------
    const P = (v) => (Number.isFinite(v) ? fmt.fixed(v, S.m?.d ?? 2) + (S.m?.type === 'bond' ? '%' : '') : fmt.DASH);
    const F = (b, k) => (b.no?.includes(k) ? fmt.DASH : P(b[k]));
    const vol = (b, f = V) => (b.no?.includes('v') ? fmt.DASH : f(b.v));
    const V = (v) => fmt.big(v, v < 1e3 ? 0 : 2);
    function when(b, m = S.m) {
      if (m.intraday) return `${fmt.date(b.t, { short: true })} ${fmt.time(b.t)}`;
      if (m.interval === '1q') {
        const d = new Date(b.t);
        return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`;
      }
      return (m.interval === '1w' ? 'Week of ' : '') + fmt.date(b.t, { utc: true });
    }
    /** Change over the selected range: first close to latest price (from the first trade on 5D) */
    function rangeMove(m = shown()) {
      if (!m || S.range === '1D') return null;
      const f = m.bars[m.from],
        z = m.now,
        was = S.range === '5D' ? f.o : f.c,
        bond = m.type === 'bond';
      if (f === m.bars.at(-1)) return null;
      return {
        v: bond ? z - was : z / was - 1,
        text: bond ? fmt.bp((z - was) * 100) : was > 0 ? fmt.pct((z / was - 1) * 100, z / was > 11 ? 0 : 2) : fmt.DASH,
        title: `From ${P(was)} (${S.range === '5D' ? 'first trade' : 'close'}, ${when(f, m)}) to ${P(z)}. Price only, without dividends.`,
      };
    }
    function paintQuote() {
      const q = S.q,
        m = shown(),
        r = rangeMove(),
        daily =
          q &&
          (/T/.test(q.asOf ?? '') && Date.now() - instant(q.asOf) < 18 * 3600e3
            ? `today${isShort() && Date.now() - instant(q.asOf) > 5 * MIN ? ` at ${fmt.time(instant(q.asOf))}` : ''}`
            : q.asOf
              ? `on ${fmt.date(q.asOf.slice(0, 10), { short: true })}`
              : '');
      const last = q && !q.error ? fmt.price(q.last, q.type) : m ? P(m.now) : fmt.DASH;
      fill(
        quoteEl,
        h(
          'b',
          {
            class: 'num',
            title: q?.asOf
              ? `${q.name ?? S.sym}, ${q.source}, ${fmt.asOf(q.asOf)}${q.currency ? `, ${q.currency}` : ''}`
              : null,
          },
          last,
        ),
        q && !q.error
          ? h(
              'span',
              {},
              h(
                'span',
                { class: `num ${fmt.dir(q.change)}` },
                `${fmt.arrow(q.change)} `,
                q.type === 'bond' ? null : h('span', { class: 'ch-abs' }, `${fmt.change(q)} `),
                fmt.move(q),
              ),
              ' ',
              h('span', { class: 'muted' }, q.changeBasis === '24h' ? 'in 24 hours' : daily),
            )
          : null,
        q?.ext
          ? h(
              'span',
              { class: 'ch-ext', title: `${fmt.asOf(q.ext.asOf)}, change from the last close` },
              h('span', { class: 'muted' }, q.ext.session === 'pre' ? 'Before open ' : 'After close '),
              h('span', { class: 'num' }, `${fmt.price(q.ext.last, q.type)} `),
              h('span', { class: `num ${fmt.dir(q.ext.change)}` }, fmt.pct(q.ext.changePct)),
            )
          : null,
        r
          ? h(
              'span',
              { title: r.title },
              h('span', { class: 'muted' }, `${S.range === 'MAX' ? 'All time' : S.range} `),
              h('span', { class: `num ${fmt.dir(r.v)}` }, r.text),
            )
          : null,
      );
    }
    function paintBar() {
      const m = shown(),
        i = S.cur?.i ?? (m ? m.bars.length - 1 : -1),
        b = m?.bars[i];
      if (!b) {
        fill(ohlcEl);
        legend.hidden = true;
        return;
      }
      const cell = (k, v) => h('span', {}, h('span', { class: 'muted' }, k), v);
      fill(
        ohlcEl,
        h('span', { class: 'soft' }, when(b)),
        cell('O', F(b, 'o')),
        cell('H', F(b, 'h')),
        cell('L', F(b, 'l')),
        cell('C', P(b.c)),
        m.hasVol ? cell('Vol', vol(b)) : null,
      );
      const lines = m.studies.filter((st) => !st.strip);
      legend.hidden = !lines.length || S.asTable;
      if (lines.length)
        fill(
          legend,
          lines.map((st) =>
            h(
              'span',
              { class: 'key' },
              swatch(st),
              st.name,
              h('span', { class: 'num' }, st.band ? `${P(st.v[1][i])} to ${P(st.v[0][i])}` : P(st.v[0][i])),
            ),
          ),
        );
    }
    function paintStatus() {
      const d = S.data,
        m = S.m;
      if (!d || !m) return;
      const cut = S.geo?.cut ?? [];
      const note = [
        `${m.unit[0].toUpperCase()}${m.unit.slice(1)} bars`,
        m.intraday ? 'times are local' : null,
        m.line && S.style !== 'line' ? 'closes only from this source, so drawn as a line' : null,
        cut.length && !S.asTable ? `no room for ${cut.join(' and ')}` : null,
      ]
        .filter(Boolean)
        .join(', ');
      const at =
        [d.main.intraday ? d.main.asOf : null, S.q?.asOf]
          .filter(Boolean)
          .sort((a, b) => Date.parse(a) - Date.parse(b))
          .at(-1) ?? d.main.asOf; // when the newest price is from, not when it was fetched
      ctx.status({ source: d.main.source, asOf: at, stale: d.main.stale, note });
      if (S.lost) ctx.status({ error: S.lost });
    }
    function summary() {
      const m = shown();
      if (!m)
        return S.error ? `No chart for ${S.sym} ${S.range}. ${S.error.message}` : `Price chart for ${S.sym}, loading`;
      const seen = m.bars.slice(m.from),
        hi = seen.reduce((a, b) => (ends(b)[1] > ends(a)[1] ? b : a)),
        lo = seen.reduce((a, b) => (ends(b)[0] < ends(a)[0] ? b : a)),
        r = rangeMove();
      return `${S.data.main.symbol}${S.q?.name ? `, ${S.q.name.replace(/\.$/, '')}` : ''}. ${S.range === 'MAX' ? 'All history' : S.range} price chart, ${seen.length} ${m.unit} bars from ${when(seen[0])} to ${when(seen.at(-1))}. Last ${P(m.now)}${r ? `, ${r.text} over the range` : ''}. High ${P(ends(hi)[1])} (${when(hi)}), low ${P(ends(lo)[0])} (${when(lo)}).${m.studies.length ? ` Studies: ${m.studies.map((x) => x.name).join(', ')}.` : ''} Left and right arrows read bars, plus and minus zoom, 0 resets. The Table button lists every bar.`.replace(
        /Week of/g,
        'week of',
      );
    }
    function paintAll() {
      paintControls();
      stage.hidden = S.asTable;
      tableEl.hidden = !S.asTable;
      stage.setAttribute('aria-label', summary());
      if (S.asTable && S.m) paintTable();
      draw();
      paintQuote();
      paintBar();
      paintStatus();
    }
    function paintTable() {
      const m = S.m;
      if (!grid) {
        const c = (key, label) => ({ key, label, render: (b) => F(b, key) });
        grid = table({
          label: 'Price bars',
          rowKey: (b) => String(b.t),
          sort: { key: 't', dir: -1 },
          columns: [
            { key: 't', label: 'Date', align: 'l', firstDir: -1, render: (b) => when(b) },
            c('o', 'Open'),
            c('h', 'High'),
            c('l', 'Low'),
            c('c', 'Close'),
            { key: 'v', label: 'Volume', render: (b) => (S.m.hasVol ? vol(b, fmt.int) : fmt.DASH) },
          ],
        });
        tableEl.append(grid.el);
      }
      grid.set(m.bars.slice(m.from));
    }
    async function copyRows() {
      const m = S.m;
      if (!m) return;
      const iso = (t) => {
        const d = new Date(t);
        return m.intraday ? d.toISOString() : d.toISOString().slice(0, 10);
      };
      const rows = [
        ['Date', 'Open', 'High', 'Low', 'Close', 'Volume'],
        ...m.bars
          .slice(m.from)
          .map((b) => [
            iso(b.t),
            ...['o', 'h', 'l'].map((k) => (b.no?.includes(k) ? '' : b[k])),
            b.c,
            m.hasVol && !b.no?.includes('v') ? b.v : '',
          ]),
      ];
      try {
        await navigator.clipboard.writeText(rows.map((r) => r.join('\t')).join('\n'));
        ctx.toast(`Copied ${rows.length - 1} bars.`);
      } catch {
        ctx.toast('The browser did not allow copying. Select the rows and copy them instead.');
      }
    }

    // ---------- drawing ----------
    let C = null,
      font = '',
      size = { w: 0, h: 0 },
      raf = 0,
      full = false;
    const g = base.getContext('2d'),
      o = over.getContext('2d');
    const theme = () => {
      C = Object.fromEntries(COLORS.map((c) => [c, cssVar(`--${c}`)]));
      font = `11px ${cssVar('--mono')}`;
    };
    theme();
    const frame = (all) => {
      full ||= all;
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          if (ctx.signal.aborted) return;
          if (full) draw();
          else drawOver();
          full = false;
        });
    };
    const redraw = () => frame(true);
    function fit(cv, c) {
      const r = devicePixelRatio || 1,
        W = Math.round(size.w * r),
        H = Math.round(size.h * r);
      if (cv.width !== W || cv.height !== H) {
        cv.width = W;
        cv.height = H;
      }
      c.setTransform(r, 0, 0, r, 0, 0);
      c.clearRect(0, 0, size.w, size.h);
      c.font = font;
      c.textBaseline = 'middle';
      return r;
    }
    const text = (c, s, x, y, color, align = 'left', halo = false) => {
      c.textAlign = align;
      if (halo) {
        c.lineJoin = 'round';
        c.lineWidth = 3;
        c.strokeStyle = C.surface;
        c.strokeText(s, x, y);
      }
      c.fillStyle = color;
      c.fillText(s, x, y);
    };
    const tag = (c, s, x, y, w, bg, fg) => {
      c.fillStyle = bg;
      c.fillRect(x, y - 8, w, 16);
      text(c, s, x + 5, y + 0.5, fg);
    };

    function priceTicks(lo, hi, n, log) {
      if (!log || hi / lo < 4) return niceTicks(lo, hi, n);
      for (const steps of [[1, 2, 5], [1, 3], [1]]) {
        const out = [];
        for (let e = Math.floor(Math.log10(lo)); e <= Math.log10(hi); e++)
          for (const s of steps) {
            const v = +(s * 10 ** e).toPrecision(6);
            if (v >= lo && v <= hi) out.push(v);
          }
        if (out.length <= n * 1.5 || steps.length === 1) return out;
      }
    }
    /** Date labels for an axis that skips closed hours: the largest calendar steps first, finer ones where there is room */
    function dateTicks(m, i0, i1, X, left, right) {
      const out = [],
        GAP = 58,
        span = X(i1) - X(i0),
        L = (t) => new Date(t),
        isDay = (i) =>
          m.days.clock ? !i || L(m.bars[i].t).toDateString() !== L(m.bars[i - 1].t).toDateString() : m.starts.has(i);
      const add = (hit, label, day) => {
        const c = [];
        for (let i = i0; i <= i1; i++) if (hit(i)) c.push(i);
        if (!c.length) return true;
        if (c.length > 1 && span / c.length < GAP) return false;
        for (const i of c) {
          const s = label(m.bars[i].t),
            half = g.measureText(s).width / 2,
            at = clamp(X(i), left + half, right - half);
          if (X(i) > left && X(i) < right && out.every((p) => Math.abs(p.at - at) >= p.half + half + 10))
            out.push({ x: X(i), at, half, label: s, day });
        }
        return true;
      };
      const turn = (key) => (i) => i > 0 && key(m.bars[i].t) !== key(m.bars[i - 1].t),
        D = (t) => fmt.date(t, { short: true, utc: !m.intraday });
      if (m.intraday) {
        if (m.days.clock) add((i) => isDay(i) && L(m.bars[i].t).getDay() === 1, D, true);
        if (!add(isDay, D, true)) return out;
        const mins = (t) => {
          const d = new Date(t);
          return d.getHours() * 60 + d.getMinutes();
        };
        for (const s of [360, 180, 60, 30, 15, 5, 1])
          if (
            s * MIN >= m.step &&
            !add(
              turn((t) => `${Math.floor(mins(t) / s)}`),
              (t) => fmt.time(t - (mins(t) % s) * MIN),
              false,
            )
          )
            break;
      } else {
        const y = (t) => new Date(t).getUTCFullYear(),
          mo = (t) => new Date(t).getUTCMonth(),
          month = (t) => (mo(t) ? monthName.format(t) : String(y(t)));
        for (const s of [10, 5, 2, 1])
          if (
            !add(
              turn((t) => Math.floor(y(t) / s)),
              (t) => String(y(t)),
              true,
            )
          )
            return out;
        if (
          m.interval === '1q' ||
          !add(
            turn((t) => Math.floor(mo(t) / 3)),
            month,
          ) ||
          !add(turn(mo), month)
        )
          return out;
        if (
          add(
            turn((t) => Math.floor((t - 4 * DAY) / (7 * DAY))),
            D,
          )
        )
          add((i) => i > 0, D);
      }
      return out;
    }
    /** Split the height into strips. Strips that would crowd out the price are dropped, last first. */
    function strips(m, H) {
      const want = [
          m.hasVol ? { id: 'vol', name: 'volume', f: 0.15, min: 26 } : null,
          ...m.studies
            .filter((s) => s.strip)
            .map((s) => ({ id: s.id, name: s.name.split(' ')[0], f: 0.18, min: 40, st: s })),
        ].filter(Boolean),
        cut = [];
      const tall = (s) => clamp(Math.round(H * s.f), s.min, 110);
      while (want.length && H - want.reduce((n, s) => n + tall(s) + 6, 0) < Math.min(120, H * 0.5))
        cut.unshift(want.pop().name);
      let y = H;
      for (const s of [...want].reverse()) {
        s.h = tall(s);
        y -= s.h;
        s.y = y;
        y -= 6;
      }
      return { price: { y: 0, h: y }, strips: want, cut };
    }
    function draw() {
      if (S.asTable) return;
      const r = fit(base, g),
        m = S.m,
        W = size.w,
        H = size.h;
      fit(over, o);
      S.geo = null;
      if (!m || W < 60 || H < 40) return;
      const { a, b } = win(),
        i0 = clamp(Math.floor(a), 0, m.bars.length - 1),
        i1 = clamp(Math.ceil(b) - 1, i0, m.bars.length - 1),
        { price, strips: rows, cut } = strips(m, H - 18),
        candles = !m.line,
        prev = S.range === '1D' && S.q && !S.q.error ? S.q.prevClose : null;
      const px = (v) => Math.round(v * r) / r,
        hair = 1 / r,
        log = S.log && m.low > 0;
      // price scale: fitted to the bars; studies and the previous close may stretch it, but not flatten the price
      let lo = Infinity,
        hi = -Infinity;
      for (let i = i0; i <= i1; i++) {
        const x = m.bars[i],
          [l, u] = candles ? ends(x) : [x.c, x.c];
        lo = Math.min(lo, l);
        hi = Math.max(hi, u);
      }
      if (prev) {
        lo = Math.min(lo, prev);
        hi = Math.max(hi, prev);
      }
      const reach = (hi - lo) * 0.35,
        lines = m.studies.filter((s) => !s.strip);
      let sl = lo,
        sh = hi;
      for (const s of lines)
        for (const v of s.v)
          for (let i = i0; i <= i1; i++)
            if (v[i] != null) {
              sl = Math.min(sl, v[i]);
              sh = Math.max(sh, v[i]);
            }
      lo = Math.max(sl, lo - reach);
      hi = Math.min(sh, hi + reach);
      if (hi - lo < 1e-9) {
        lo -= Math.abs(lo) * 0.005 || 1;
        hi += Math.abs(hi) * 0.005 || 1;
      }
      const T = log ? Math.log : (v) => v,
        U = log ? Math.exp : (v) => v,
        pad = (T(hi) - T(lo)) * 0.06,
        t0 = T(lo) - pad,
        t1 = T(hi) + pad,
        top = 4,
        ph = price.h - top;
      const Y = (v) => top + (1 - (T(v) - t0) / (t1 - t0)) * ph,
        inv = (y) => U(t0 + (1 - (y - top) / ph) * (t1 - t0));
      const yt = priceTicks(U(t0), U(t1), Math.max(2, Math.floor(ph / 44)), log),
        gapMin = Math.min(...yt.slice(1).map((v, i) => v - yt[i])),
        dec = (v) =>
          log && hi / lo >= 4
            ? Math.max(0, -Math.floor(Math.log10(v) + 1e-9))
            : clamp(
                Math.ceil(-Math.log10(gapMin) - 1e-9) +
                  (/^2.5|^25/.test(String(gapMin * 10 ** Math.ceil(-Math.log10(gapMin)))) ? 1 : 0),
                0,
                8,
              );
      const tick = (v) => fmt.fixed(v, Number.isFinite(gapMin) ? dec(v) : m.d) + (m.type === 'bond' ? '%' : ''),
        last = m.bars.at(-1),
        z = P(m.now);
      const axis = Math.ceil(Math.max(...yt.map((v) => g.measureText(tick(v)).width), g.measureText(z).width, 34)) + 12,
        left = 4,
        right = W - axis,
        slot = (right - left) / (b - a),
        X = (i) => left + (i - a + 0.5) * slot;
      const clip = (y, hh, fn) => {
        g.save();
        g.beginPath();
        g.rect(left, y, right - left, hh);
        g.clip();
        fn();
        g.restore();
      };
      const hline = (y, color) => {
        g.fillStyle = color;
        g.fillRect(left, px(y), right - left, hair);
      };
      S.geo = { left, right, slot, axis, X, Y, inv, price, rows, cut, H, W };

      if (S.ext && m.hasX) {
        g.globalAlpha = 0.5;
        g.fillStyle = C.land;
        for (let i = i0; i <= i1; i++)
          if (m.bars[i].x) {
            let j = i;
            while (j < i1 && m.bars[j + 1].x) j++;
            const x = Math.max(left, X(i) - slot / 2);
            g.fillRect(x, 0, Math.min(right, X(j) + slot / 2) - x, H - 18);
            i = j;
          }
        g.globalAlpha = 1;
      }
      for (const v of yt) hline(Y(v), C.rule);
      for (const t of dateTicks(m, i0, i1, X, left, right)) {
        g.fillStyle = t.day && m.intraday ? C['rule-2'] : C.rule;
        const x = m.intraday && t.day ? t.x - slot / 2 : t.x;
        g.fillRect(px(x), 0, hair, H - 18);
        text(g, t.label, t.at, H - 8, C.muted, 'center');
      }
      for (const s of rows) hline(s.y - 3, C['rule-2']);
      g.fillStyle = C.surface;
      g.fillRect(right, 0, axis, H - 18);
      g.fillStyle = C['rule-2'];
      g.fillRect(px(right), 0, hair, H - 18);
      for (const v of yt) {
        const y = Y(v);
        if (y > 6 && y < price.h - 5 && Math.abs(y - Y(m.now)) > 13) text(g, tick(v), right + 5, y, C.muted);
      }

      const path = (v, y) => {
        g.beginPath();
        let pen = false;
        for (let i = Math.max(0, i0 - 1); i <= Math.min(m.bars.length - 1, i1 + 1); i++) {
          if (v[i] == null) {
            pen = false;
            continue;
          }
          pen ? g.lineTo(X(i), y(v[i])) : g.moveTo(X(i), y(v[i]));
          pen = true;
        }
      };
      const stroke = (v, y, color, w = 1.5, dash = []) => {
        path(v, y);
        g.setLineDash(dash);
        g.lineWidth = w;
        g.lineJoin = 'round';
        g.strokeStyle = color;
        g.stroke();
        g.setLineDash([]);
      };
      clip(0, price.h, () => {
        for (const s of lines.filter((x) => x.band)) {
          g.beginPath();
          let on = false;
          for (let i = i0; i <= i1; i++)
            if (s.v[0][i] != null) {
              on ? g.lineTo(X(i), Y(s.v[0][i])) : g.moveTo(X(i), Y(s.v[0][i]));
              on = true;
            }
          for (let i = i1; i >= i0; i--) if (s.v[1][i] != null) g.lineTo(X(i), Y(s.v[1][i]));
          g.globalAlpha = 0.08;
          g.fillStyle = C['text-2'];
          g.fill();
          g.globalAlpha = 1;
        }
        if (candles) {
          const body = slot < 3 ? hair : Math.min(15, Math.max(1, Math.round(slot * 0.68 * r) / r));
          for (const side of ['up-fill', 'down-fill']) {
            g.fillStyle = C[side];
            for (let i = i0; i <= i1; i++) {
              const k = m.bars[i];
              if (k.c >= k.o !== (side === 'up-fill')) continue;
              const x = px(X(i) - body / 2),
                yh = px(Y(k.h)),
                yl = px(Y(k.l));
              g.fillRect(
                x + (body > hair ? Math.floor((body * r) / 2) / r : 0),
                yh,
                slot < 3 ? Math.max(hair, Math.min(1, slot)) : hair,
                Math.max(hair, yl - yh),
              );
              if (body > hair) {
                const y1 = px(Y(Math.max(k.o, k.c))),
                  y2 = px(Y(Math.min(k.o, k.c)));
                g.fillRect(x, y1, body, Math.max(hair, y2 - y1));
              }
            }
          }
        } else {
          const c = m.bars.map((k) => k.c);
          path(c, Y);
          const e = Math.min(m.bars.length - 1, i1 + 1);
          g.lineTo(X(e), price.h);
          g.lineTo(X(Math.max(0, i0 - 1)), price.h);
          g.globalAlpha = 0.08;
          g.fillStyle = C.s1;
          g.fill();
          g.globalAlpha = 1;
          stroke(c, Y, C.s1, 1.75);
        }
        for (const s of lines)
          if (s.band) {
            stroke(s.v[0], Y, C[s.color], 1);
            stroke(s.v[1], Y, C[s.color], 1);
            stroke(s.v[2], Y, C[s.color], 1, [2, 3]);
          } else stroke(s.v[0], Y, C[s.color], 1.5, s.dash ? [5, 3] : []);
        if (prev) {
          const y = px(Y(prev)) + hair / 2;
          g.setLineDash([2, 3]);
          g.lineWidth = 1;
          g.strokeStyle = C['text-2'];
          g.beginPath();
          g.moveTo(left, y);
          g.lineTo(right, y);
          g.stroke();
          g.setLineDash([]);
          text(
            g,
            `${S.q.changeBasis === '24h' ? '24 hours ago' : 'Previous close'} ${P(prev)}`,
            left + 4,
            y + (Y(m.now) > y ? -8 : 8),
            C['text-2'],
            'left',
            true,
          );
        }
      });
      // last price: a line across and a tag on the axis, coloured by the day's move
      const dirn = C[{ up: 'up', down: 'down', flat: 'text-2' }[fmt.dir(S.q?.change ?? last.c - last.o)]],
        ly = Y(m.now);
      if (ly > 0 && ly < price.h) {
        g.setLineDash([4, 3]);
        g.lineWidth = 1;
        g.strokeStyle = dirn;
        g.beginPath();
        g.moveTo(left, px(ly) + hair / 2);
        g.lineTo(right, px(ly) + hair / 2);
        g.stroke();
        g.setLineDash([]);
        tag(g, z, right + 1, clamp(ly, 8, price.h - 8), axis - 1, dirn, C.surface);
      }

      for (const s of rows) {
        const mid = (v) => text(g, v, right + 5, s.y + 6, C.muted);
        if (s.id === 'vol') {
          // The feed repeats auction prints around and after the close, so scale to regular hours and let the odd giant run off the top.
          const seen = m.bars.slice(i0, i1 + 1),
            day = seen.filter((k) => !k.x),
            sorted = (day.length ? day : seen).map((k) => k.v).sort((x, y) => x - y),
            top = Math.max(...seen.map((k) => k.v)),
            usual = sorted[sorted.length >> 1] * 5,
            max = (top > usual * 2 && usual ? usual : top) || 1;
          s.over = top > max;
          clip(s.y, s.h, () => {
            const w =
              slot < 3 ? Math.max(hair, Math.min(1, slot)) : Math.min(15, Math.max(1, Math.round(slot * 0.68 * r) / r));
            g.globalAlpha = 0.6;
            for (let i = i0; i <= i1; i++) {
              const k = m.bars[i],
                hh = Math.min(1, k.v / max) * (s.h - 2);
              if (!(k.v > 0)) continue;
              g.fillStyle = k.c >= k.o ? C['up-fill'] : C['down-fill'];
              g.fillRect(px(X(i) - w / 2), px(s.y + s.h - hh), w, px(s.y + s.h) - px(s.y + s.h - hh));
            }
            g.globalAlpha = 1;
          });
          mid(fmt.big(max, max >= 1e3 ? 1 : 0));
        } else if (s.id === 'rsi') {
          const y = (v) => s.y + 2 + (1 - v / 100) * (s.h - 4);
          for (const v of [30, 70]) {
            hline(y(v), C['rule-2']);
            text(g, String(v), right + 5, y(v), C.muted);
          }
          clip(s.y, s.h, () => stroke(s.st.v[0], y, C.s5, 1.5));
        } else {
          let ext = 1e-9;
          for (const v of s.st.v) for (let i = i0; i <= i1; i++) if (v[i] != null) ext = Math.max(ext, Math.abs(v[i]));
          const y = (v) => s.y + s.h / 2 - (v / ext) * (s.h / 2 - 2),
            w =
              slot < 3 ? Math.max(hair, Math.min(1, slot)) : Math.min(15, Math.max(1, Math.round(slot * 0.68 * r) / r)),
            dc = ext >= 100 ? 0 : m.d;
          hline(y(0), C['rule-2']);
          clip(s.y, s.h, () => {
            g.globalAlpha = 0.6;
            for (let i = i0; i <= i1; i++) {
              const v = s.st.v[2][i];
              if (v == null) continue;
              g.fillStyle = C[v >= 0 ? 'up-fill' : 'down-fill'];
              const y1 = px(Math.min(y(0), y(v)));
              g.fillRect(px(X(i) - w / 2), y1, w, Math.max(hair, px(Math.max(y(0), y(v))) - y1));
            }
            g.globalAlpha = 1;
            stroke(s.st.v[0], y, C.text, 1.5);
            stroke(s.st.v[1], y, C.s4, 1.5, [5, 3]);
          });
          text(g, fmt.fixed(ext, dc), right + 5, s.y + 6, C.muted);
          text(g, '0', right + 5, y(0), C.muted);
          if (s.h > 44) text(g, fmt.fixed(-ext, dc), right + 5, s.y + s.h - 6, C.muted);
        }
      }
      drawOver();
    }
    function drawOver() {
      const r = fit(over, o),
        m = S.m,
        G = S.geo;
      if (!m || !G) return;
      const { left, right, axis, X, Y, H, price } = G,
        px = (v) => Math.round(v * r) / r,
        cur = S.cur,
        i = clamp(cur?.i ?? m.bars.length - 1, 0, m.bars.length - 1),
        k = m.bars[i],
        D = (v) => fmt.fixed(v, m.d);
      const M = S.measure;
      if (M) {
        const p = m.bars[M.i],
          q = m.bars[M.j],
          x1 = X(M.i),
          x2 = X(M.j),
          y1 = Y(p.c),
          y2 = Y(q.c),
          up = q.c >= p.c,
          diff = q.c - p.c,
          n = Math.abs(M.j - M.i);
        o.save();
        o.beginPath();
        o.rect(left, 0, right - left, price.h);
        o.clip();
        o.globalAlpha = 0.16;
        o.fillStyle = C[up ? 'up-fill' : 'down-fill'];
        o.fillRect(Math.min(x1, x2), 0, Math.abs(x2 - x1), price.h);
        o.globalAlpha = 1;
        o.strokeStyle = C.text;
        o.lineWidth = 1.5;
        o.beginPath();
        o.moveTo(x1, y1);
        o.lineTo(x2, y2);
        o.stroke();
        o.fillStyle = C.text;
        for (const [x, y] of [
          [x1, y1],
          [x2, y2],
        ]) {
          o.beginPath();
          o.arc(x, y, 3, 0, 7);
          o.fill();
        }
        o.restore();
        const rows = [
            `${m.type === 'bond' ? fmt.bp(diff * 100) : `${fmt.signed(diff, m.d)}  ${p.c > 0 ? fmt.pct((q.c / p.c - 1) * 100) : ''}`}`,
            `${n} ${n === 1 ? 'bar' : 'bars'}, close to close`,
            `${when(p)} to ${when(q)}`,
          ],
          w = Math.max(...rows.map((s) => o.measureText(s).width)) + 14,
          bx = clamp((x1 + x2) / 2 - w / 2, left + 2, Math.max(left + 2, right - w - 2)),
          by = clamp(Math.min(y1, y2) - 62, 2, Math.max(2, price.h - 56));
        o.fillStyle = C.raise;
        o.fillRect(bx, by, w, 52);
        o.strokeStyle = C['rule-2'];
        o.lineWidth = 1;
        o.strokeRect(px(bx) + 0.5, px(by) + 0.5, w, 52);
        rows.forEach((s, j) => text(o, s, bx + 7, by + 11 + j * 15, j ? C['text-2'] : C[up ? 'up' : 'down']));
      }
      for (const s of G.rows) {
        const v = (j) => s.st?.v[j][i],
          label =
            s.id === 'vol'
              ? `Volume ${vol(k)}${s.over ? ', tallest bars cut off' : ''}`
              : s.id === 'rsi'
                ? `RSI 14  ${fmt.fixed(v(0), 1)}`
                : `MACD ${D(v(0))}  signal ${D(v(1))}  difference ${D(v(2))}`;
        o.save();
        o.beginPath();
        o.rect(left, s.y - 2, right - left, s.h + 2);
        o.clip();
        text(o, label, left + 4, s.y + 7, C['text-2'], 'left', true);
        o.restore();
      }
      if (!cur) return;
      const x = px(X(i));
      if (x < left || x > right) return;
      o.fillStyle = C['text-2'];
      o.fillRect(x, 0, 1 / r, H - 18);
      const y = cur.y ?? Y(k.c);
      if (y > 0 && y < price.h) {
        o.fillRect(left, px(y), right - left, 1 / r);
        tag(o, P(cur.y == null ? k.c : G.inv(y)), right + 1, clamp(y, 8, price.h - 8), axis - 1, C.text, C.surface);
      }
      const s = when(k),
        w = o.measureText(s).width + 10;
      tag(o, s, clamp(x - w / 2, left, right - w), H - 9, w, C.text, C.surface);
    }

    // ---------- pointer and keys ----------
    const spot = (e) => {
        const b = stage.getBoundingClientRect();
        return { x: e.clientX - b.left, y: e.clientY - b.top };
      },
      barAt = (x) => {
        const { a, b } = win();
        return clamp(
          Math.floor(a + (x - S.geo.left) / S.geo.slot),
          Math.max(S.m.from, Math.floor(a)),
          Math.ceil(b) - 1,
        );
      };
    const point = (cur) => {
        S.cur = cur;
        head.classList.toggle('reading', !!cur);
        paintBar();
        frame(false);
      },
      fingers = new Map();
    let drag = null;
    ctx.on(stage, 'pointerdown', (e) => {
      if (!S.geo || e.button) return;
      const p = spot(e);
      fingers.set(e.pointerId, p.x);
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone */
      }
      if (fingers.size === 2) {
        drag = { pinch: true };
        return;
      }
      S.measure = null;
      drag = e.shiftKey ? { from: barAt(p.x) } : { x: p.x, ...win() };
      point({ i: barAt(p.x), y: p.y });
    });
    ctx.on(stage, 'pointermove', (e) => {
      if (!S.geo) return;
      const p = spot(e);
      if (drag?.pinch) {
        const [u, v] = [...fingers.values()];
        fingers.set(e.pointerId, p.x);
        const [u2, v2] = [...fingers.values()];
        zoom(clamp((Math.abs(u - v) || 1) / (Math.abs(u2 - v2) || 1), 0.5, 2), (u2 + v2) / 2);
        return;
      }
      if (drag?.from != null) S.measure = { i: drag.from, j: barAt(p.x) };
      else if (drag && Math.abs(p.x - drag.x) > 3) {
        const d = (drag.x - p.x) / S.geo.slot;
        if (S.view) {
          setView(drag.a + d, drag.b + d);
          redraw();
        }
        stage.classList.add('drag');
      }
      point({ i: barAt(p.x), y: p.y });
    });
    const release = (e) => {
      fingers.delete(e.pointerId);
      if (!fingers.size) {
        drag = null;
        stage.classList.remove('drag');
      }
    };
    ctx.on(stage, 'pointerup', release);
    ctx.on(stage, 'pointercancel', release);
    ctx.on(stage, 'pointerleave', () => {
      if (!drag) point(null);
    });
    ctx.on(stage, 'blur', () => {
      if (!drag) point(null);
    });
    ctx.on(stage, 'dblclick', () => {
      S.view = S.measure = null;
      redraw();
    });
    ctx.on(
      stage,
      'wheel',
      (e) => {
        if (!S.geo) return;
        e.preventDefault();
        const k = e.deltaMode ? 16 : 1;
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.ctrlKey) {
          const { a, b } = win(),
            d = (e.deltaX * k) / S.geo.slot;
          if (S.view) setView(a + d, b + d);
          redraw();
        } else zoom(Math.exp(clamp(e.deltaY * k, -120, 120) * (e.ctrlKey ? 0.01 : 0.0022)), spot(e).x);
        point({ i: barAt(spot(e).x), y: spot(e).y });
      },
      { passive: false },
    );
    let pinch = 1;
    ctx.on(stage, 'gesturestart', (e) => {
      e.preventDefault();
      pinch = 1;
    });
    ctx.on(stage, 'gesturechange', (e) => {
      e.preventDefault();
      zoom(pinch / e.scale, spot(e).x);
      pinch = e.scale;
    }); // Safari trackpads
    ctx.on(stage, 'keydown', (e) => {
      const m = shown();
      if (!m || e.altKey || e.metaKey || e.ctrlKey) return;
      const n = m.bars.length - 1,
        at = S.cur?.i,
        by = e.shiftKey ? 10 : 1,
        { a, b } = win();
      const i = {
        ArrowLeft: at == null ? Math.ceil(b) - 1 : at - by,
        ArrowRight: at == null ? Math.ceil(b) - 1 : at + by,
        Home: m.from,
        End: n,
      }[e.key];
      if (i != null) {
        const to = clamp(i, m.from, n),
          w = b - a;
        if (to < a) setView(to, to + w);
        else if (to > b - 1) setView(to + 1 - w, to + 1);
        point({ i: to, y: null });
        redraw();
        const k = m.bars[to];
        say.textContent = `${when(k)}: close ${P(k.c)}, open ${F(k, 'o')}, high ${F(k, 'h')}, low ${F(k, 'l')}${m.hasVol ? `, volume ${vol(k)}` : ''}`;
      } else if (e.key === '+' || e.key === '=') zoom(0.8, at == null ? null : S.geo?.X(at));
      else if (e.key === '-') zoom(1.25, at == null ? null : S.geo?.X(at));
      else if (e.key === '0') {
        S.view = null;
        redraw();
      } else if (e.key === 'Escape') {
        S.measure = null;
        point(null);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });

    // ---------- start ----------
    ctx.onResize((w, hgt) => {
      ctx.el.classList.toggle('ch-low', hgt < 230);
    });
    const ro = new ResizeObserver(() => {
      const w = stage.clientWidth,
        hgt = stage.clientHeight;
      if (S.asTable || (w === size.w && hgt === size.h)) return;
      const wide = w !== size.w;
      size = { w, h: hgt };
      if (wide && S.style === 'candles' && isShort() && S.data) rebuild();
      else {
        draw();
        paintStatus();
      }
    });
    ro.observe(stage);
    ctx.onCleanup(() => ro.disconnect());
    ctx.on(window, 'tidewire:theme', () => {
      theme();
      draw();
    });
    ctx.on(window, 'resize', redraw); // resize also fires when the window moves to a screen with another density
    paintAll();
    const quotes = ctx.quotes([S.sym], (map) => {
      const q = map.get(S.sym);
      if (!q) return;
      S.q = q.error ? null : q;
      if (S.data) rebuild();
      else paintQuote();
    });
    let started = false;
    ctx.every(30e3, () =>
      !started || isShort() || Date.now() - S.loadedAt > 10 * MIN ? ((started = true), load()) : null,
    );
    return {
      onSymbol(sym) {
        if (sym === S.sym) return;
        S.sym = sym;
        S.q = null;
        S.view = S.measure = S.cur = null;
        S.error = null;
        quotes.set([sym]);
        load();
        paintQuote();
      },
      destroy() {
        leaving(ctx);
        cancelAnimationFrame(raf);
      },
    };
  },
};
function swatch(st) {
  return st.strip ? null : h('i', { class: `ch-sw${st.dash ? ' dash' : ''}`, style: { color: `var(--${st.color})` } });
}
