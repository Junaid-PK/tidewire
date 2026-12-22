import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { linePlot, SERIES } from '../core/plot.js';
import { table } from '../core/table.js';
import { align, correlation, drawdown, perYear, returns, volatility } from '../lib/indicators.js';
import { leaving, recall } from './chart.js';

const RANGES = ['1M', '3M', '6M', 'YTD', '1Y', '2Y', '3Y'],
  OTHER = { '1D': '1M', '5D': '1M', '5Y': '3Y', '10Y': '3Y', MAX: '3Y' },
  FIRST = ['SPX', 'NDX', 'GOLD', 'BTC-USD'],
  MAX = 6,
  DAY = 86400e3;
// Which histories hold the daily closes: coins get 6-hour bars at 1M, and the three-year feed stops a session early.
const FROM = { '1M': ['3M'], '3Y': ['3Y', '3M'] };
const memo = new Map(),
  FRESH = 10 * 60e3;

export default {
  id: 'compare',
  title: 'Compare performance',
  group: 'Stocks',
  commands: [
    {
      name: 'COMPARE',
      args: '<symbols> [range]',
      help: 'Up to six symbols as percent change from the same day, with volatility and correlation',
      example: 'COMPARE AAPL MSFT SPX 1Y',
    },
  ],
  mount(ctx) {
    const words = ctx.args
        .join(' ')
        .toUpperCase()
        .split(/[\s,]+/)
        .filter(Boolean),
      typed = words.join(' '),
      was = recall(ctx, typed),
      asked = words.find((w) => RANGES.includes(w) || OTHER[w]);
    let syms = was?.syms ?? [...new Set(words.filter((w) => !RANGES.includes(w) && !OTHER[w]))];
    if (syms.length > MAX) {
      ctx.toast(`Compare holds up to ${MAX} symbols. Showing the first ${MAX}.`);
      syms = syms.slice(0, MAX);
    }
    if (!syms.length && !was) syms = FIRST;
    let range = was?.range ?? OTHER[asked] ?? asked ?? '1Y',
      hint = !was && OTHER[asked] ? `Daily closes cover 1M to 3Y, so this shows ${OTHER[asked]}, not ${asked}. ` : '';
    const slots = new Map(Object.entries(was?.slots ?? {})),
      bad = new Map(),
      names = new Map();
    let seq = 0,
      plot = null,
      stats = null,
      again = 0;
    const remember = () => ctx.state.set('view', { typed, syms, range, slots: Object.fromEntries(slots) });
    /** A symbol keeps its colour for as long as it is in the list */
    function colors() {
      for (const k of slots.keys()) if (!syms.includes(k)) slots.delete(k);
      for (const k of syms)
        if (!slots.has(k))
          slots.set(
            k,
            SERIES.findIndex((_, i) => ![...slots.values()].includes(i)),
          );
    }
    const color = (k) => SERIES[slots.get(k) ?? 0];

    const chips = h('div', { class: 'row cmp-chips', role: 'list', 'aria-label': 'Symbols' }),
      input = h('input', {
        class: 'field',
        type: 'text',
        size: 9,
        maxlength: 24,
        placeholder: 'Add symbol',
        'aria-label': 'Add a symbol',
        autocomplete: 'off',
        autocapitalize: 'characters',
        spellcheck: 'false',
      });
    const seg = RANGES.map((r) =>
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            range = r;
            hint = '';
            remember();
            paint();
            load();
          },
        },
        r,
      ),
    );
    const note = h('p', { class: 'cmp-note soft' }),
      host = h('div', { class: 'cmp-plot' }),
      msg = h('div', { class: 'notice cmp-msg' }, h('p', {}, 'Loading…')),
      warn = h('p', { class: 'cmp-warn', hidden: true }),
      foot = h('div', { class: 'cmp-table' });
    ctx.on(input, 'keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      addSymbol();
    });
    fill(
      ctx.el,
      h(
        'div',
        { class: 'cmp' },
        h(
          'div',
          { class: 'tools' },
          chips,
          input,
          h('span', { class: 'grow' }),
          h('div', { class: 'seg', role: 'group', 'aria-label': 'Range' }, seg),
        ),
        warn,
        msg,
        host,
        foot,
      ),
    );

    function addSymbol() {
      const add = [
          ...new Set(
            input.value
              .toUpperCase()
              .split(/[\s,]+/)
              .filter(Boolean),
          ),
        ],
        odd = add.find((k) => !/^[A-Z0-9.@=\-/^]{1,24}$/.test(k));
      if (!add.length) return;
      if (odd) {
        ctx.toast(`“${odd}” is not a symbol.`);
        return;
      }
      const next = [...new Set([...syms, ...add])];
      if (next.length > MAX) {
        ctx.toast(`Compare holds up to ${MAX} symbols. Remove one first.`);
        return;
      }
      input.value = '';
      if (next.length === syms.length) return;
      syms = next;
      remember();
      paint();
      load();
    }
    function drop(k) {
      syms = syms.filter((x) => x !== k);
      bad.delete(k);
      paint();
      remember();
      load();
      input.focus();
    }
    function paint() {
      colors();
      seg.forEach((b, i) => b.setAttribute('aria-pressed', String(RANGES[i] === range)));
      input.hidden = syms.length >= MAX;
      fill(
        chips,
        syms.map((k) =>
          h(
            'span',
            { class: `cmp-chip${bad.has(k) ? ' bad' : ''}`, role: 'listitem', title: bad.get(k) ?? names.get(k) },
            h('i', { style: { background: color(k) } }),
            h('span', { class: 'num' }, k),
            h(
              'button',
              {
                type: 'button',
                class: 'cmp-x',
                'aria-label': `Remove ${k}`,
                title: `Remove ${k}`,
                onclick: () => drop(k),
              },
              '×',
            ),
          ),
        ),
      );
      warn.hidden = !bad.size;
      if (bad.size)
        fill(
          warn,
          [...bad].map(([k, m]) => `${k} is left out: ${m.replace(/\.$/, '')}. `),
          h('button', { type: 'button', class: 'btn', onclick: () => load() }, 'Try again'),
        );
    }

    /** Daily closes for one symbol. A coin's current UTC day is not over, so it has no close yet. */
    async function closes(sym) {
      const parts = await Promise.all(
        (FROM[range] ?? [range]).map(async (r) => {
          const k = `${sym} ${r}`,
            m = memo.get(k);
          if (m && Date.now() - m.at < FRESH) return m.v;
          const v = await ctx.api('history', { symbol: sym, range: r });
          memo.set(k, { at: Date.now(), v });
          if (memo.size > 60) memo.delete(memo.keys().next().value);
          return v;
        }),
      );
      const by = new Map(parts.flatMap((p) => p.bars).map((b) => [b.t, b])),
        now = new Date(),
        today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      const y = now.getUTCFullYear(),
        mo = now.getUTCMonth(),
        from =
          range === '1M'
            ? Date.UTC(y, mo - 1, Math.min(now.getUTCDate(), new Date(Date.UTC(y, mo, 0)).getUTCDate()))
            : 0;
      return {
        sym,
        since: from,
        id: parts[0].symbol,
        source: parts[0].source,
        stale: parts.some((p) => p.stale),
        bars: [...by.values()]
          .sort((a, b) => a.t - b.t)
          .filter((b) => b.t >= from - 10 * 864e5 && (parts[0].source !== 'Coinbase' || b.t < today)),
      };
    }
    async function load() {
      const my = ++seq,
        list = syms,
        live = () => my === seq && !ctx.signal.aborted;
      clearTimeout(again);
      if (!list.length) {
        clear(h('p', {}, 'Add a symbol to start comparing.'));
        warn.hidden = true;
        return;
      }
      if (!plot) fill(msg, h('p', {}, 'Loading…'));
      ctx.el.setAttribute('aria-busy', 'true');
      const got = await Promise.allSettled(list.map(closes));
      if (!live()) return;
      ctx.el.removeAttribute('aria-busy');
      bad.clear();
      const ok = [];
      got.forEach((g, i) =>
        g.status === 'fulfilled' ? ok.push(g.value) : bad.set(list[i], g.reason?.message ?? 'Unavailable'),
      );
      paint();
      if (!ok.length) {
        clear(
          h('p', {}, [...new Set(bad.values())].join(' ')),
          h('button', { type: 'button', class: 'btn', onclick: load }, 'Try again'),
        );
        ctx.status({ error: [...bad.values()][0] });
        warn.hidden = true;
        return;
      }
      show(ok);
      if (bad.size) again = setTimeout(load, FRESH / 10);
      const want = ok.filter((s) => !names.has(s.sym));
      if (!want.length) return; // names are a nicety: no error if they fail
      try {
        const { quotes } = await ctx.api('quotes', { symbols: want.map((s) => s.sym) });
        quotes.forEach((q, i) => {
          if (q?.name) names.set(want[i].sym, q.name);
          if (q?.type) names.set(`${want[i].sym} type`, q.type);
        });
        if (live()) {
          paint();
          show(ok);
        }
      } catch {
        /* symbols alone will do */
      }
    }
    function clear(...kids) {
      plot?.destroy();
      plot = null;
      stats = null;
      host.hidden = true;
      fill(foot);
      msg.hidden = false;
      fill(msg, kids);
    }
    function show(ok) {
      let { t, c } = align(ok.map((s) => s.bars));
      const since = ok[0].since,
        cut = since
          ? Math.max(
              0,
              t.findLastIndex((x) => x <= since),
            )
          : 0;
      if (cut) {
        t = t.slice(cut);
        c = c.map((v) => v.slice(cut));
      }
      if (t.length < 2) {
        clear(
          h(
            'p',
            {},
            `${ok.map((s) => s.sym).join(', ')} have no trading days in common over ${range}. Try a longer range.`,
          ),
        );
        ctx.status({ source: [...new Set(ok.map((s) => s.source))].join(', ') });
        return;
      }
      const rets = c.map(returns),
        weekends = t.some((x) => [0, 6].includes(new Date(x).getUTCDay())),
        year = perYear(t),
        day = (x) => fmt.date(x, { utc: true });
      const rows = ok.map((s, i) => {
        const d = drawdown(c[i]);
        return {
          sym: s.sym,
          name: names.get(s.sym),
          change: (c[i].at(-1) / c[i][0] - 1) * 100,
          first: c[i][0],
          last: c[i].at(-1),
          vol: volatility(rets[i], year),
          dd: d.worst,
          ddText:
            d.worst < 0
              ? `From the close on ${day(t[d.from])} to ${day(t[d.to])}`
              : 'Never closed below an earlier close',
          corr: i ? correlation(rets[i], rets[0]) : 1,
        };
      });
      const yields = ok.filter((s) => names.get(`${s.sym} type`) === 'bond').map((s) => s.sym);
      fill(note, `${hint}Percent change from the close on ${day(t[0])}, the first date they all share.`);
      const o = {
        label: `Percent change since ${day(t[0])}`,
        x: { type: 'time', utc: true },
        y: { format: (v) => fmt.pct(v, 1) },
        refs: [{ value: 0, name: 'Start' }],
        tools: note,
        series: ok.map((s, i) => ({
          id: s.sym,
          name: s.sym,
          color: color(s.sym),
          points: t.map((x, k) => [x, (c[i][k] / c[i][0] - 1) * 100]),
        })),
      };
      msg.hidden = true;
      host.hidden = false;
      if (plot) plot.update(o);
      else plot = linePlot(host, o);
      const key = `${ok[0].sym} ${year}`;
      if (stats?.key !== key) {
        stats = { key, ...grid(ok[0].sym, year) };
        fill(foot, stats.el, h('p', { class: 'cmp-how muted' }));
      }
      stats.set(rows);
      foot.lastChild.textContent = `Worked out from ${t.length} daily closes on dates all of them have, ${day(t[0])} to ${day(t.at(-1))}. Price only, each in its own currency, without dividends.${yields.length ? ` ${yields.join(' and ')}: change in the yield itself, not the return on a bond.` : ''}${weekends ? '' : ok.some((s) => s.source === 'Coinbase') ? ' Coins close at midnight UTC, and their weekend moves count on the next shared date.' : ''}`;
      ctx.status({
        source: [...new Set(ok.map((s) => s.source))].join(', '),
        asOf: new Date(t.at(-1)).toISOString().slice(0, 10),
        stale: ok.some((s) => s.stale),
        note: null,
      });
    }
    const grid = (first, year) =>
      table({
        label: 'Performance statistics from daily closes',
        rowKey: (r) => r.sym,
        onRow: (r) => ctx.setSymbol(r.sym),
        columns: [
          {
            key: 'sym',
            label: 'Symbol',
            align: 'l',
            render: (r) =>
              h(
                'span',
                { class: 'key', title: r.name },
                h('i', { style: { background: color(r.sym) } }),
                h('span', { class: 'num' }, r.sym),
                h('span', { class: 'cmp-name muted' }, r.name ?? ''),
              ),
          },
          {
            key: 'change',
            label: 'Change',
            title: 'First shared close to last shared close',
            render: (r) =>
              h(
                'span',
                { class: fmt.dir(r.change), title: `${fmt.price(r.first)} to ${fmt.price(r.last)}` },
                fmt.pct(r.change),
              ),
          },
          {
            key: 'vol',
            label: 'Volatility a year',
            title: `Annualised volatility: standard deviation of daily percent changes, times the square root of ${year}`,
            render: (r) => fmt.ratio(r.vol),
          },
          {
            key: 'dd',
            label: 'Worst drawdown',
            title: 'Largest fall from an earlier high, close to close',
            firstDir: 1,
            render: (r) => h('span', { title: r.ddText }, fmt.ratio(r.dd)),
          },
          {
            key: 'corr',
            label: `Correlation with ${first}`,
            title: `How closely daily percent changes move with ${first}: 1 is in step, 0 is unrelated, −1 is opposite`,
            render: (r) => fmt.fixed(r.corr),
          },
        ],
      });
    paint();
    ctx.every(FRESH, load);
    ctx.onCleanup(() => {
      clearTimeout(again);
      plot?.destroy();
    });
    return {
      destroy() {
        leaving(ctx);
      },
    };
  },
};
