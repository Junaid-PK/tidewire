import { h, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { table } from '../core/table.js';
import { linePlot, barList } from '../core/plot.js';
import * as P from '../lib/portfolio.js';

// Quantities only. The cost of each sample row is the real closing price one year earlier, fetched when it is loaded.
const SAMPLE = [
  ['AAPL', 40],
  ['JPM', 30],
  ['SAP-DE', 35],
  ['VOD-GB', 4000],
  ['TSLA', -15],
  ['BTC-USD', 0.1],
];
const WHERE = 'Holdings are kept only in this browser, on this computer. Export a CSV to keep a copy.';
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const tone = (v, text) => h('span', { class: fmt.dir(v) }, text);

export default {
  id: 'port',
  title: 'Portfolio',
  group: 'Desk',
  commands: [{ name: 'PORT', help: 'Your holdings: value, gains, weights and one-year risk', example: 'PORT' }],
  mount(ctx) {
    const read = () => {
      const { holdings: list } = ctx.store.get('portfolio') ?? {};
      return Array.isArray(list)
        ? list.filter((x) => x && typeof x.symbol === 'string' && Number.isFinite(x.qty) && Number.isFinite(x.cost))
        : [];
    };
    let holdings = read(),
      view = ctx.state.get('view', 'holdings'),
      adding = false,
      editing = false,
      down = null,
      plot = null,
      run = 0,
      shown = null;
    const quotes = new Map(),
      hist = new Map(),
      nodes = new Map();
    const save = (next) => ctx.store.set('portfolio', { holdings: next });

    // ---------- frame ----------
    const file = h('input', {
      type: 'file',
      accept: '.csv,.tsv,.txt,text/csv',
      hidden: true,
      onchange: () => {
        const f = file.files[0];
        file.value = '';
        if (f) importFile(f);
      },
    });
    const pick = () =>
      h(
        'button',
        {
          type: 'button',
          class: 'btn',
          title: 'Columns: symbol, quantity, average cost, currency (optional). Replaces the holdings shown here.',
          onclick: () => file.click(),
        },
        holdings.length ? 'Import' : 'Import a CSV',
      );
    const tab = (id, text) =>
      h(
        'button',
        {
          type: 'button',
          'aria-pressed': String(view === id),
          onclick: () => {
            view = id;
            ctx.state.set('view', id);
            paint();
          },
        },
        text,
      );
    const bar = h('div', { class: 'tools' }),
      msg = h('div', { class: 'msg', role: 'status', hidden: true }),
      body = h('div', { class: 'view' });
    ctx.el.append(bar, msg, body, file);
    function say(text, before, list) {
      msg.hidden = !text;
      if (!text) return;
      fill(
        msg,
        h('span', {}, text),
        before
          ? h(
              'button',
              {
                type: 'button',
                class: 'btn',
                onclick: () => {
                  save(before);
                  say('');
                },
              },
              'Undo',
            )
          : null,
        h('button', { type: 'button', class: 'btn quiet', onclick: () => say('') }, 'Dismiss'),
        list?.length
          ? h(
              'ul',
              {},
              list.slice(0, 20).map((p) => h('li', {}, p)),
              list.length > 20 ? h('li', {}, `and ${list.length - 20} more`) : null,
            )
          : null,
      );
    }

    // ---------- changes ----------
    /** Look every symbol up before it is stored: yields and unknown symbols cannot be valued */
    async function vet(list) {
      const ask = [...new Set(list.flatMap((x) => [x.symbol, P.fxSymbol(x.ccy)]).filter(Boolean))],
        got = new Map(),
        kept = [],
        problems = [];
      for (let i = 0; i < ask.length; i += 200) {
        const part = ask.slice(i, i + 200);
        (await ctx.api('quotes', { symbols: part })).quotes.forEach((q, j) => got.set(part[j], q));
      }
      const unknown = (q) => /^(No quote|Not a valid)/.test(q?.error ?? '');
      for (const x of list) {
        const q = got.get(x.symbol),
          fx = got.get(P.fxSymbol(x.ccy));
        if (unknown(q))
          problems.push(
            `No quote for ${x.symbol}. Check the symbol; markets outside the US use a suffix, as in SAP-DE or VOD-GB.`,
          );
        else if (q?.unit === 'yield') problems.push(`${x.symbol} ${P.YIELD_ONLY}.`);
        else if (unknown(fx)) problems.push(`There is no dollar rate for ${x.ccy}.`);
        else kept.push({ id: crypto.randomUUID(), ...x, symbol: q?.symbol ?? x.symbol });
      }
      return { kept, problems };
    }
    async function importFile(f) {
      try {
        if (f.size > 2e6) throw new Error('That file is over 2 MB, too large for a list of holdings.');
        const { holdings: list, problems } = P.readCsv(await f.text());
        say(`Checking ${count(list.length, 'row')}…`);
        const v = await vet(list);
        if (ctx.signal.aborted) return;
        const bad = [...problems, ...v.problems],
          before = holdings;
        if (v.kept.length) save(v.kept);
        say(
          `${v.kept.length ? `Imported ${count(v.kept.length, 'holding')}${before.length ? `, replacing ${before.length}` : ''}.` : 'Nothing was imported.'}${bad.length ? ` ${count(bad.length, 'row')} skipped:` : ''}`,
          v.kept.length && before.length ? before : null,
          bad,
        );
      } catch (e) {
        if (e.name !== 'AbortError') say(`The file could not be imported. ${e.message}`);
      }
    }
    function exportFile() {
      const a = h('a', {
        href: URL.createObjectURL(new Blob([P.writeCsv(holdings)], { type: 'text/csv' })),
        download: `tidewire-portfolio-${new Date().toISOString().slice(0, 10)}.csv`,
      });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    async function loadSample(e) {
      const b = e.currentTarget;
      b.disabled = true;
      b.textContent = 'Loading…';
      try {
        const rows = await Promise.all(
          SAMPLE.map(async ([symbol, qty]) => ({
            id: crypto.randomUUID(),
            symbol,
            qty,
            cost: (await ctx.api('history', { symbol, range: '1Y' })).bars[0].c,
            ccy: null,
            sample: true,
          })),
        );
        save([...holdings, ...rows]);
      } catch (err) {
        if (ctx.signal.aborted) return;
        b.disabled = false;
        b.textContent = 'Load a sample portfolio';
        say(`The sample could not be loaded. ${err.message}`);
      }
    }
    function remove(id) {
      const x = holdings.find((a) => a.id === id),
        before = holdings;
      save(holdings.filter((a) => a.id !== id));
      say(`Removed ${x.symbol}.`, before);
    }

    // ---------- add form ----------
    const input = (name, extra) =>
      h('input', { class: 'field', name, type: 'text', autocomplete: 'off', spellcheck: 'false', ...extra });
    const symIn = input('symbol', { size: 9, autocapitalize: 'characters', maxlength: 24 }),
      qtyIn = input('qty', { size: 8, inputmode: 'decimal', title: 'Use a minus sign for a short position' }),
      costIn = input('cost', { size: 8, inputmode: 'decimal', title: 'Average price paid for one unit' });
    const ccyIn = input('ccy', {
        size: 5,
        maxlength: 3,
        placeholder: 'auto',
        title: 'Currency of the cost, for example EUR. Leave empty to use the currency of the quote. GBX means pence.',
      }),
      addBtn = h('button', { class: 'btn main', type: 'submit' }, 'Add holding'),
      err = h('p', { class: 'err', role: 'alert', hidden: true });
    const form = h(
      'form',
      {
        class: 'add',
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          const no = (t) => {
              err.hidden = !t;
              err.textContent = t ?? '';
            },
            x = P.makeHolding({ symbol: symIn.value, qty: qtyIn.value, cost: costIn.value, ccy: ccyIn.value });
          if (x.error) return no(`${x.error}.`);
          addBtn.disabled = true;
          no();
          try {
            const { kept, problems } = await vet([x]);
            if (ctx.signal.aborted) return;
            if (problems.length) no(problems[0]);
            else {
              form.reset();
              say('');
              adding = true;
              save([...holdings, ...kept]);
              symIn.focus();
            }
          } catch (e2) {
            if (!ctx.signal.aborted) no(`${x.symbol} could not be checked. ${e2.message}`);
          } finally {
            addBtn.disabled = false;
          }
        },
      },
      h('label', { class: 'lab' }, 'Symbol', symIn),
      h('label', { class: 'lab' }, 'Quantity', qtyIn),
      h('label', { class: 'lab' }, 'Average cost', costIn),
      h('label', { class: 'lab' }, 'Currency', ccyIn),
      addBtn,
      err,
    );

    // ---------- holdings ----------
    /** Buttons live inside cells, so keep one per row and field: replacing them on every quote would drop keyboard focus */
    function node(r, key, text, label, onclick) {
      const k = `${r.id}:${key}`;
      let b = nodes.get(k);
      if (!b)
        nodes.set(
          k,
          (b = h('button', { type: 'button', class: key === 'rm' ? 'icon' : 'cell', onclick: () => onclick(b) })),
        );
      b.textContent = text;
      b.setAttribute('aria-label', label);
      b.title = label;
      return b;
    }
    const unit = (c) => (c && c !== 'USD' ? ` ${c}` : '');
    let dec = 0;
    const usd = (v) => fmt.fixed(v, dec),
      gain = (v, text) => (v == null ? fmt.DASH : tone(v, text));
    const tbl = table({
      label: 'Holdings',
      rowKey: (r) => r.id,
      onRow: (r) => ctx.setSymbol(r.symbol),
      sort: ctx.state.get('sort', { key: 'weight', dir: -1 }),
      onSort: (x) => ctx.state.set('sort', x),
      columns: [
        {
          key: 'symbol',
          label: 'Symbol',
          align: 'l',
          render: (r) =>
            h(
              'span',
              { class: 'num', title: r.q?.name ?? '' },
              r.symbol,
              r.sample ? h('i', { class: 'tag' }, 'sample') : null,
            ),
        },
        {
          key: 'qty',
          label: 'Quantity',
          render: (r) =>
            node(
              r,
              'qty',
              fmt.fixed(r.qty, Math.min(8, (String(r.qty).split('.')[1] ?? '').length)),
              `Edit the quantity of ${r.symbol}`,
              (b) => edit(r.id, 'qty', b),
            ),
        },
        {
          key: 'cost',
          label: 'Cost',
          title: 'Average cost of one unit',
          render: (r) =>
            node(
              r,
              'cost',
              fmt.price(r.cost, r.q?.type) + unit(r.ccy ?? r.quoteCcy),
              `Edit the average cost of ${r.symbol}`,
              (b) => edit(r.id, 'cost', b),
            ),
        },
        {
          key: 'last',
          label: 'Last',
          value: (r) => r.q?.last,
          title: 'Latest regular-session price',
          render: (r) =>
            r.error
              ? h(
                  'span',
                  { class: 'bad', title: r.error },
                  r.q?.unit === 'yield' ? 'Yield only' : r.waiting ? 'No answer' : 'No price',
                )
              : r.q
                ? fmt.price(r.q.last, r.q.type) + unit(r.quoteCcy)
                : fmt.DASH,
        },
        {
          key: 'value',
          label: 'Value, $',
          title: 'Quantity times last price, in US dollars',
          render: (r) => usd(r.value),
        },
        {
          key: 'day',
          label: 'Day, $',
          title: 'Gain or loss since the previous close, from the latest session. Crypto: over 24 hours.',
          render: (r) => gain(r.day, fmt.signed(r.day, dec)),
        },
        {
          key: 'gain',
          label: 'Gain, $',
          title: 'Value less cost, both converted at the current exchange rate',
          render: (r) => gain(r.gain, fmt.signed(r.gain, dec)),
        },
        {
          key: 'gainPct',
          label: 'Gain, %',
          title: 'Gain divided by cost',
          render: (r) => gain(r.gainPct, fmt.pct(r.gainPct, 1)),
        },
        {
          key: 'weight',
          label: 'Weight',
          value: (r) => (r.weight == null ? null : Math.abs(r.weight)),
          title: 'Share of gross exposure: all positions added up without their sign',
          render: (r) => fmt.ratio(r.weight),
        },
        {
          key: 'rm',
          label: '',
          sort: false,
          render: (r) => node(r, 'rm', '×', `Remove ${r.symbol}`, () => remove(r.id)),
        },
      ],
    });
    function edit(id, key, btn) {
      const x = holdings.find((a) => a.id === id),
        box = h('input', {
          class: 'field cell-in',
          type: 'text',
          autocomplete: 'off',
          value: key === 'qty' ? String(x.qty) : `${x.cost}${x.ccy ? ` ${x.ccy}` : ''}`,
          'aria-label': btn.title,
          title:
            key === 'cost'
              ? 'A number, then a currency if it is not the one of the quote'
              : 'Use a minus sign for a short position',
        });
      let open = true;
      const done = (keep, next) => {
        if (!open) return;
        let y = x;
        if (keep) {
          const m = /^(.*?)\s*([a-z]{3})?$/i.exec(box.value.trim());
          y = P.makeHolding(key === 'qty' ? { ...x, qty: box.value } : { ...x, cost: m[1], ccy: m[2] });
          if (y.error) {
            say(`${y.error}.`);
            if (keep === 'key') {
              box.setAttribute('aria-invalid', 'true');
              return;
            }
            y = x;
          } else say('');
        }
        open = false;
        editing = false;
        if (y !== x) save(holdings.map((a) => (a.id === id ? { ...x, ...y } : a)));
        else paint();
        const to = nodes.get(`${id}:${next ?? key}`);
        if (next) to?.click();
        else if (keep !== 'blur') to?.focus();
      };
      editing = true;
      btn.replaceWith(box);
      box.focus();
      box.select();
      box.addEventListener('blur', () => done('blur'));
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          done('key');
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          done(false);
        } else if (e.key === 'Tab' && !e.shiftKey && key === 'qty') {
          e.preventDefault();
          done('key', 'cost');
        }
      });
    }
    const sums = h('dl', { class: 'sums' }),
      notes = h('div', { class: 'notes' }),
      sampleBar = h(
        'div',
        { class: 'msg' },
        h('span', {}, 'The rows marked sample are not yours. Their cost is the closing price one year ago.'),
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: () => {
              const before = holdings;
              save(holdings.filter((x) => !x.sample));
              say('Cleared the sample.', before);
            },
          },
          'Clear the sample',
        ),
      );
    function paintHoldings() {
      if (editing) return;
      const { rows, totals: t } = P.valueHoldings(holdings, quotes);
      dec = t.gross >= 1e4 ? 0 : 2;
      const ids = new Set(holdings.map((x) => x.id));
      for (const k of nodes.keys()) if (!ids.has(k.split(':')[0])) nodes.delete(k);
      const at = document.activeElement;
      tbl.set(rows);
      if (at !== document.activeElement && at?.isConnected) at.focus({ preventScroll: true });
      const item = (label, title, ...v) => h('div', { title }, h('dt', {}, label), h('dd', {}, v)),
        gl = (v, p) => (t.valued ? tone(v, `${fmt.signed(v, dec)} (${fmt.pct(p, 2)})`) : fmt.DASH);
      fill(
        sums,
        item(
          t.short ? 'Net value' : 'Value',
          'All positions in US dollars, shorts counted as negative',
          h('b', {}, t.valued ? `$${usd(t.net)}`.replace('$\u2212', '\u2212$') : fmt.DASH),
        ),
        item(
          'Day',
          'Since the previous close of each market; 24 hours for crypto. Percent of the previous gross value.',
          gl(t.day, t.dayPct),
        ),
        item('Total gain', 'Value less cost. Percent of what was paid, or received for shorts.', gl(t.gain, t.gainPct)),
        t.short
          ? [
              item('Long', 'Positions with a positive quantity', usd(t.long)),
              item('Short', 'Positions with a negative quantity', usd(t.short)),
            ]
          : null,
      );
      const cur = [
        ...new Set(
          rows
            .flatMap((r) => [r.quoteCcy, r.ccy])
            .filter((c) => c && c !== 'USD')
            .map((c) => ({ GBp: 'GBP', ZAc: 'ZAR', ILA: 'ILS' })[c] ?? c),
        ),
      ]
        .map((c) => [c, P.toUsd(c, quotes)])
        .filter((x) => x[1]);
      fill(
        notes,
        t.waiting
          ? h(
              'p',
              { class: 'bad' },
              `The price source is not answering for ${t.waiting === 1 ? 'one holding' : `${t.waiting} holdings`}. ${t.waiting === 1 ? 'It is' : 'They are'} left out of the totals until it does.`,
            )
          : null,
        t.missing
          ? h(
              'p',
              { class: 'bad' },
              `${t.missing === 1 ? 'One holding has' : `${t.missing} holdings have`} no usable price and ${t.missing === 1 ? 'is' : 'are'} left out of the totals.`,
            )
          : null,
        cur.length
          ? h(
              'p',
              {},
              `Converted to US dollars at live rates: ${cur.map(([c, r]) => `1 ${c} = ${fmt.fixed(r, r < 0.1 ? 5 : 4)}`).join(', ')}. Costs use the same rates, so currency gains since you bought are not counted.`,
            )
          : null,
        rows.some((r) => /^(GBp|ILA|ZAc)$/.test(r.quoteCcy))
          ? h('p', {}, 'GBp, ILA and ZAc are pence, agorot and cents: a hundredth of a pound, shekel or rand.')
          : null,
        rows.some((r) => r.q?.type === 'future')
          ? h(
              'p',
              {},
              'Futures are valued as quantity times price. Include the contract size in the quantity: one gold contract is 100 ounces.',
            )
          : null,
        h('p', {}, WHERE),
      );
      sampleBar.hidden = !holdings.some((x) => x.sample);
      const qs = rows.map((r) => r.q).filter((q) => q && !q.error);
      if (qs.length)
        ctx.status({
          source: [...new Set(qs.map((q) => q.source))].join(', '),
          asOf: qs
            .map((q) => q.asOf)
            .filter(Boolean)
            .sort((a, b) => new Date(a) - new Date(b))
            .at(-1),
          stale: qs.some((q) => q.stale),
        });
    }

    // ---------- analysis ----------
    const series = (sym) => {
      const c = hist.get(sym);
      if (c && Date.now() - c.at < 30 * 60e3) return c.p;
      const p = ctx
        .api('history', { symbol: sym, range: '1Y' })
        .then((j) => ({ closes: P.closes(j.bars), source: j.source, stale: j.stale }));
      hist.set(sym, { at: Date.now(), p });
      p.catch(() => hist.delete(sym));
      return p;
    };
    async function analyse() {
      const { rows } = P.valueHoldings(holdings, quotes),
        key = JSON.stringify(holdings);
      if (shown === key || !rows.length || rows.some((r) => r.pending)) return;
      shown = key;
      const my = ++run,
        by = new Map();
      for (const r of rows) {
        const p = by.get(r.symbol) ?? {
          symbol: r.symbol,
          value: 0,
          ccy: r.quoteCcy,
          why: r.error?.replace(`${r.symbol} `, 'it '),
        };
        p.value += r.value ?? 0;
        by.set(r.symbol, p);
      }
      const got = [],
        load = async (sym) => {
          const x = await series(sym);
          got.push(x);
          return x.closes;
        };
      const [bench, ...list] = await Promise.all([
        load('SPX').catch(() => null),
        ...[...by.values()].map(async (p) => {
          if (p.why) return { ...p, series: null };
          const fx = P.fxSymbol(p.ccy),
            miss = (what) => (e) => {
              throw e.status === 404 ? new Error(`no daily ${what} at the source`) : e;
            };
          try {
            const [c, x] = await Promise.all([
              load(p.symbol).catch(miss('history')),
              fx ? load(fx).catch(miss(`exchange rate for ${p.ccy}`)) : [],
            ]);
            return { ...p, series: P.closesInUsd(c, p.ccy, x) };
          } catch (e) {
            return { ...p, series: null, why: e.message };
          }
        }),
      ]);
      if (ctx.signal.aborted || my !== run || view !== 'analysis') return;
      const r = P.riskReport(
        list.filter((p) => p.value || p.why),
        bench,
      );
      if (r.leftOut.length && !r.used.length) shown = null;
      const left = r.leftOut.length
        ? h('p', { class: 'bad' }, `Left out: ${r.leftOut.map((x) => `${x.symbol} (${x.why})`).join('; ')}.`)
        : null;
      plot?.destroy();
      plot = null;
      if (!r.used.length) {
        fill(
          body,
          h(
            'div',
            { class: 'notice' },
            h(
              'p',
              {},
              r.few != null
                ? `These holdings share only ${r.few} trading dates in the past year, too few to measure risk.`
                : 'No holding has enough daily history to measure risk.',
            ),
            left,
            h(
              'button',
              {
                type: 'button',
                class: 'btn',
                onclick: () => {
                  shown = null;
                  paint();
                },
              },
              'Try again',
            ),
          ),
        );
        return;
      }
      const d = (t) => fmt.date(t, { utc: true, short: true }),
        pc = (v, n = 1) => fmt.ratio(v == null ? null : v * 100, n),
        stat = (label, value, ...text) =>
          h('div', {}, h('h3', {}, label), h('b', { class: 'num' }, value), h('p', {}, text)),
        host = h('div', { class: 'host' }),
        short = r.used.some((p) => p.value < 0),
        pts = (v) => v.map((y, i) => [r.dates[i], y]);
      fill(
        body,
        h(
          'div',
          { class: 'an' },
          h(
            'section',
            { class: 'line' },
            h('h3', { class: 'sec' }, 'Value over the past year at today’s weights, start = 100'),
            host,
          ),
          h(
            'section',
            { class: 'alloc' },
            h('h3', { class: 'sec' }, 'Allocation, share of gross exposure'),
            barList(
              r.used
                .map((p) => ({
                  label: p.symbol,
                  value: (p.value / r.gross) * 100,
                  title: `${p.symbol}: $${fmt.fixed(p.value, 0)}`,
                }))
                .sort((a, b) => b.value - a.value),
              { format: (v) => fmt.ratio(v), diverging: short, label: 'Allocation' },
            ),
          ),
          h(
            'section',
            { class: 'stats' },
            stat(
              'Annualised volatility',
              pc(r.vol),
              `How widely the value swings in a typical year. Standard deviation of daily results times the square root of ${r.perYear}.`,
            ),
            stat(
              'Beta against SPX',
              fmt.fixed(r.beta, 2),
              r.beta == null
                ? 'The S&P 500 history could not be loaded.'
                : `When the S&P 500 moved 1%, these holdings moved about ${fmt.fixed(r.beta, 2)}% on average. Covariance with its daily returns divided by their variance.`,
            ),
            stat(
              'Worst drawdown',
              pc(r.drawdown.depth),
              r.drawdown.depth
                ? `Largest fall from a high to a later low: ${d(r.drawdown.from)} to ${d(r.drawdown.to)}.`
                : 'The line never fell below an earlier high.',
            ),
            stat(
              'One-day value at risk, 95%',
              `$${fmt.fixed(r.varUsd, 0)} (${pc(r.varPct, 2)})`,
              `On one day in twenty over the past year, these holdings would have lost more than this. Historical simulation: the 5th percentile of ${r.n} daily results.`,
            ),
          ),
          h(
            'div',
            { class: 'notes' },
            left,
            h(
              'p',
              {},
              `From ${r.n} daily results, ${fmt.date(r.dates[0], { utc: true })} to ${fmt.date(r.dates.at(-1), { utc: true })}, on dates when every holding${r.beta == null ? '' : ' and SPX'} has a close. Today’s weights are held constant, so this is not your trading history. Prices in other currencies are converted at each day’s rate.${short ? ' Percentages are of gross exposure: longs plus shorts without their sign.' : ''}`,
            ),
          ),
        ),
      );
      plot = linePlot(host, {
        label: 'Value at today’s weights, start = 100',
        series: [
          { id: 'p', name: 'Holdings', points: pts(r.line) },
          ...(r.benchLine ? [{ id: 'spx', name: 'S&P 500', points: pts(r.benchLine) }] : []),
        ],
        x: { type: 'time', utc: true },
        y: { format: (v) => fmt.fixed(v, 1) },
      });
      ctx.status({
        source: [...new Set(got.map((x) => x.source))].join(', '),
        asOf: new Date(r.dates.at(-1)).toISOString().slice(0, 10),
        stale: got.some((x) => x.stale),
      });
    }

    // ---------- paint ----------
    const waiting = () =>
      fill(
        body,
        h(
          'div',
          { class: 'notice' },
          h(
            'p',
            {},
            down
              ? `${down.message.replace(/\.$/, '')}. The analysis needs current prices and starts as soon as they arrive.`
              : 'Loading one year of daily closes…',
          ),
        ),
      );
    function paint() {
      fill(
        bar,
        h('div', { class: 'seg' }, tab('holdings', 'Holdings'), tab('analysis', 'Analysis')),
        h('span', { class: 'grow' }),
        view === 'holdings'
          ? h(
              'button',
              {
                type: 'button',
                class: 'btn',
                'aria-expanded': String(adding),
                onclick: () => {
                  adding = !adding;
                  paint();
                  if (adding) symIn.focus();
                },
              },
              'Add',
            )
          : null,
        pick(),
        h(
          'button',
          { type: 'button', class: 'btn', title: 'Save the holdings as a CSV file', onclick: exportFile },
          'Export',
        ),
      );
      bar.hidden = !holdings.length;
      plot?.destroy();
      plot = null;
      shown = null;
      run++;
      if (!holdings.length) {
        fill(
          body,
          h(
            'div',
            { class: 'start' },
            h('h3', {}, 'Add your first holding'),
            h(
              'p',
              { class: 'soft' },
              'A symbol, how many you own and what you paid for one. Use a minus sign for a short position.',
            ),
            form,
            h(
              'div',
              { class: 'row' },
              pick(),
              h('button', { type: 'button', class: 'btn', onclick: loadSample }, 'Load a sample portfolio'),
            ),
            h('p', { class: 'muted' }, WHERE),
          ),
        );
        ctx.status({ source: 'Your entries', asOf: null, stale: false });
      } else if (view === 'analysis') {
        waiting();
        analyse();
      } else {
        fill(body, adding ? form : null, sums, tbl.el, sampleBar, notes);
        paintHoldings();
      }
    }
    const wanted = () => [
      ...new Set(
        holdings
          .flatMap((x) => {
            const q = quotes.get(x.symbol);
            return [x.symbol, P.fxSymbol(x.ccy), q && !q.error ? P.fxSymbol(P.quoteCurrency(q)) : null];
          })
          .filter(Boolean),
      ),
    ];
    let asked = wanted().join();
    const watch = ctx.quotes(
      wanted(),
      (m) => {
        down = null;
        for (const [k, q] of m) {
          const was = quotes.get(k);
          quotes.set(k, q.retry && was && !was.error ? { ...was, stale: true } : q);
        }
        follow();
        if (!holdings.length) return;
        if (view === 'analysis') analyse();
        else paintHoldings();
      },
      (e) => {
        down = e;
        if (view === 'analysis' && holdings.length && !shown) waiting();
      },
    );
    function follow() {
      const w = wanted();
      if (w.join() !== asked) {
        asked = w.join();
        watch.set(w);
      }
    } // foreign quotes reveal which exchange rates are needed
    const changed = () => {
      holdings = read();
      editing = false;
      follow();
      paint();
    };
    ctx.on(window, 'tidewire:store', (e) => {
      if (e.detail.key === 'portfolio') changed();
    });
    ctx.on(window, 'storage', (e) => {
      if (e.key === 'tidewire:portfolio') changed();
    });
    ctx.onCleanup(() => plot?.destroy());
    paint();
  },
};
