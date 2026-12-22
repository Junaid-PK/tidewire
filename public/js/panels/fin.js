import { h, fill, link } from '../core/dom.js';
import * as fmt from '../core/fmt.js';

/** Company panels follow anything that looks like a stock ticker, not pairs, yields or futures */
export const isTicker = (sym) => /^[A-Z]{1,5}([.-][A-Z]{1,2})?$/.test(sym);
export const cikOf = (ctx, sym) => /^\d{1,10}$/.exec(ctx.store.get('ciks')?.[sym] ?? '')?.[0];
const setCik = (ctx, sym, cik) => {
  const all = { ...ctx.store.get('ciks', {}) };
  if (cik) all[sym] = cik;
  else delete all[sym];
  ctx.store.set('ciks', all);
};

/** Errors that are about which company this is, not about the network. Returns false when the error is something else. */
export function companyNotice(ctx, e, sym, reload) {
  const typed = cikOf(ctx, sym),
    other = ctx.name === 'FIN' ? 'FILINGS' : 'FIN';
  if (!['nocik', 'cik', 'nofiler', 'nofacts', 'nodata', 'ifrs', 'notcompany'].includes(e.code)) return false;
  ctx.status({ source: 'SEC', asOf: null, stale: false, note: null });
  if (e.code === 'notcompany') {
    ctx.empty(e.message);
    return true;
  }
  const more = [];
  if (e.code === 'ifrs' || (ctx.name === 'FIN' && ['nodata', 'nofacts'].includes(e.code)))
    more.push(
      h(
        'button',
        { class: 'btn', type: 'button', onclick: () => ctx.run(`${other} ${sym}`, { fresh: true }) },
        'Show its filings',
      ),
    );
  if (typed || e.code === 'nocik') {
    const input = h('input', {
      class: 'field num',
      inputmode: 'numeric',
      pattern: '[0-9]{1,10}',
      maxlength: 10,
      required: true,
      size: 11,
      'aria-label': 'CIK number',
      placeholder: 'CIK number',
      value: typed ?? '',
    });
    more.push(
      h(
        'form',
        {
          class: 'row',
          onsubmit: (ev) => {
            ev.preventDefault();
            setCik(ctx, sym, input.value.trim());
            reload();
          },
        },
        input,
        h('button', { class: 'btn', type: 'submit' }, 'Open'),
      ),
      link('https://www.sec.gov/edgar/searchedgar/companysearch', 'Find a CIK on sec.gov', { class: 'soft' }),
    );
  }
  ctx.empty(e.message, more);
  return true;
}
/** Shown beside the company name when the user supplied the number, since it may be the wrong company */
export const typedCik = (ctx, sym, reload) =>
  cikOf(ctx, sym)
    ? h(
        'button',
        {
          class: 'btn quiet',
          type: 'button',
          title: `You entered CIK ${cikOf(ctx, sym)} for ${sym}`,
          onclick: () => {
            setCik(ctx, sym, null);
            reload();
          },
        },
        'Forget this CIK',
      )
    : null;

const GROUPS = { income: 'Income statement', cash: 'Cash flow', balance: 'Balance sheet', ratio: 'Margins and growth' };

export default {
  id: 'fin',
  title: 'Financials',
  group: 'Stocks',
  usesSymbol: true,
  accepts: isTicker,
  defaultSymbol: 'AAPL',
  commands: [
    {
      name: 'FIN',
      args: '[annual|quarterly]',
      help: 'Income, cash flow and balance sheet from SEC filings',
      example: 'FIN AAPL quarterly',
    },
  ],
  mount(ctx) {
    let sym = ctx.symbol,
      freq = /^q/i.test(ctx.args[1] ?? '')
        ? 'quarterly'
        : /^a/i.test(ctx.args[1] ?? '')
          ? 'annual'
          : ctx.state.get('freq', 'annual'),
      key = ctx.state.get('row', 'revenue'),
      data = null,
      run = 0,
      scale = 1e6,
      atEnd = true;
    if (ctx.args[1] && !/^[aq]/i.test(ctx.args[1]))
      ctx.toast(`FIN does not know “${ctx.args[1]}”. Use annual or quarterly.`);
    const money = (v) => fmt.int(v / scale);
    const show = (row, v) =>
      row.unit === 'money'
        ? money(v)
        : row.unit === 'share'
          ? fmt.fixed(v, 2)
          : row.unit === 'growth'
            ? fmt.pct(v, 1)
            : fmt.ratio(v, 1);
    const about = (row, c) => {
      if (!c) return 'Not in the SEC data for this period';
      if (c.v == null) return c.how;
      return [
        c.how ?? row.how,
        c.tag && `SEC tag: ${c.tag}`,
        c.form && `From the ${c.form} filed ${fmt.date(c.filed)}`,
        c.was != null && `Restated. First reported as ${show(row, c.was)}`,
      ]
        .filter(Boolean)
        .join('\n');
    };
    // A later filing changed the figure by enough to see
    const restated = (c) => c?.was != null && Math.abs(c.v - c.was) > Math.abs(c.was) * 0.005;

    async function load() {
      const my = ++run,
        want = sym,
        f = freq;
      try {
        const d = await ctx.api('fin', { symbol: want, freq: f, cik: cikOf(ctx, want) });
        if (my !== run || ctx.signal.aborted) return;
        const first = data?.freq !== d.freq || data?.symbol !== d.symbol;
        data = d;
        draw(first);
      } catch (e) {
        if (my !== run || ctx.signal.aborted) return;
        if (!companyNotice(ctx, e, want, restart)) throw e;
      }
    }
    function restart() {
      data = null;
      ctx.loading('Loading SEC filings');
      timer.now();
    }
    function setFreq(f) {
      if (f === freq) return;
      freq = f;
      ctx.state.set('freq', f);
      timer.now();
    }
    function pick(k, focus) {
      key = k;
      ctx.state.set('row', k);
      draw(false);
      if (focus) ctx.el.querySelector(`[data-row="${k}"]`)?.focus();
    }

    function chart(row) {
      const vals = row.cells.map((c) => c?.v ?? null),
        fin = vals.filter((v) => v != null),
        hi = Math.max(0, ...fin),
        lo = Math.min(0, ...fin),
        range = hi - lo || 1;
      return h(
        'tr',
        { class: `fin-chart${lo < 0 ? ' low' : ''}`, 'aria-hidden': 'true' },
        h('th', { class: 'l' }, h('b', {}, row.label)),
        vals.map((v, i) =>
          h(
            'th',
            { title: `${data.periods[i].label}: ${v == null ? 'no figure' : show(row, v)}` },
            h(
              'div',
              { class: 'fin-plot' },
              v == null
                ? null
                : [
                    h('i', {
                      class: row.unit === 'growth' ? (v < 0 ? 'neg' : 'pos') : null,
                      style: {
                        top: `${((hi - Math.max(v, 0)) / range) * 100}%`,
                        height: `${(Math.abs(v) / range) * 100}%`,
                      },
                    }),
                    h(
                      'span',
                      {
                        style:
                          v < 0 ? { top: `${((hi - v) / range) * 100}%` } : { bottom: `${((v - lo) / range) * 100}%` },
                      },
                      show(row, v),
                    ),
                  ],
              h('u', { style: { top: `${(hi / range) * 100}%` } }),
            ),
          ),
        ),
      );
    }
    function draw(first) {
      const { periods, rows } = data,
        old = ctx.el.querySelector('.fin-scroll'),
        at = old && !first ? [old.scrollLeft, old.scrollTop] : null;
      scale =
        Math.max(...rows.filter((r) => r.unit === 'money').flatMap((r) => r.cells.map((c) => Math.abs(c?.v ?? 0)))) >=
        1e9
          ? 1e6
          : 1e3;
      const on = rows.find((r) => r.key === key) ?? rows[0],
        cut = new Set(data.breaks.map((b) => b.to));
      const seg = h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': 'Period' },
        ['annual', 'quarterly'].map((f) =>
          h(
            'button',
            { type: 'button', 'aria-pressed': String(f === data.freq), onclick: () => setFreq(f) },
            f === 'annual' ? 'Annual' : 'Quarterly',
          ),
        ),
      );
      const body = [];
      let group = null;
      for (const r of rows) {
        if (r.group !== group) {
          group = r.group;
          body.push(
            h(
              'tr',
              { class: 'fin-group' },
              h('th', { class: 'l', scope: 'colgroup' }, GROUPS[group]),
              h('td', { colspan: periods.length }),
            ),
          );
        }
        const go = (e, d) => {
          const i = rows.indexOf(r) + d;
          if (rows[i]) {
            e.preventDefault();
            e.stopPropagation();
            pick(rows[i].key, true);
          }
        };
        body.push(
          h(
            'tr',
            {
              class: `act${r === on ? ' on' : ''}`,
              onclick: (e) => {
                if (!e.target.closest('a')) pick(r.key, true);
              },
            },
            h(
              'th',
              { class: 'l', scope: 'row', title: r.how },
              h(
                'button',
                {
                  type: 'button',
                  class: 'th-btn',
                  data: { row: r.key },
                  tabindex: r === on ? '0' : '-1',
                  'aria-pressed': String(r === on),
                  onkeydown: (e) => (e.key === 'ArrowDown' ? go(e, 1) : e.key === 'ArrowUp' ? go(e, -1) : null),
                },
                r.label,
              ),
            ),
            r.cells.map((c, i) =>
              h(
                'td',
                {
                  class: [
                    'r',
                    c?.v == null && 'muted',
                    r.unit === 'growth' && c?.v != null && fmt.dir(c.v),
                    restated(c) && 'was',
                    r.key === 'eps' && cut.has(periods[i].label) && 'cut',
                  ]
                    .filter(Boolean)
                    .join(' '),
                  title: about(r, c),
                },
                c?.v == null ? fmt.DASH : restated(c) ? h('span', {}, show(r, c.v)) : show(r, c.v),
              ),
            ),
          ),
        );
      }
      const late = data.newest && Date.now() - Date.parse(data.newest.filed) > 130 * 86400e3;
      const whole = (x) => (x > 1.8 ? Math.round(x) : Math.round(x * 10) / 10),
        split = (b) =>
          `${b.from} and ${b.to} (${b.ratio >= 1 ? `${whole(b.ratio)} to 1` : `1 to ${whole(1 / b.ratio)}`})`;
      const sales = rows.find((r) => r.key === 'revenue')?.cells ?? [],
        recast = periods
          .filter((_, i) => sales[i]?.was && Math.abs(sales[i].v / sales[i].was - 1) > 0.05)
          .map((p) => p.label);
      const notes = [
        late &&
          h(
            'p',
            {},
            `The SEC’s data set for this company ends with the ${data.newest.form} filed ${fmt.date(data.newest.filed)}. Newer reports may already be out: `,
            h(
              'button',
              { class: 'fin-link', type: 'button', onclick: () => ctx.run(`FILINGS ${sym}`, { fresh: true }) },
              'see its filings',
            ),
            '.',
          ),
        data.breaks.length > 0 &&
          rows.some((r) => r.key === 'eps') &&
          h(
            'p',
            {},
            `EPS is as each filing reported it, so a stock split shows as a jump between ${data.breaks.map(split).join(', and between ')}. Figures on either side of the dotted line are not comparable.`,
          ),
        recast.length > 0 &&
          h(
            'p',
            {},
            `Revenue for ${recast.join(', ')} was recast by more than 5% after it was first reported, usually because a business was sold or spun off. Other periods can be on the older basis. The growth rows compare like with like.`,
          ),
        rows.some((r) => r.cells.some(restated)) &&
          h(
            'p',
            {},
            h('span', { class: 'was' }, h('span', {}, 'Dotted')),
            ' means a later filing changed the figure. The latest is shown.',
          ),
        rows.some((r) => r.cells.some((c) => c && c.v == null)) &&
          h(
            'p',
            {},
            'Some quarters are left out because the two reports needed to work them out are not on the same basis.',
          ),
        data.missing.length > 0 &&
          h(
            'p',
            {},
            `Not reported under a standard tag: ${data.missing.map((m) => (/^EPS|^Diluted EPS/.test(m) ? 'diluted EPS' : m.toLowerCase())).join(', ')}.`,
          ),
        h('p', {}, 'Point at a figure to see its SEC tag, the filing it came from and how it was worked out.'),
      ];
      fill(
        ctx.el,
        h(
          'div',
          { class: 'fin' },
          h(
            'div',
            { class: 'tools' },
            seg,
            h('span', { class: 'fin-name', title: `${data.name}, CIK ${data.cik}` }, data.name),
            typedCik(ctx, sym, restart),
            h('span', { class: 'grow' }),
            h(
              'span',
              { class: 'muted fin-unit' },
              `${data.currency} ${scale === 1e6 ? 'millions' : 'thousands'}, except per share`,
            ),
          ),
          h(
            'div',
            { class: 'fin-scroll', tabindex: '-1' },
            h(
              'table',
              { class: 'tbl', 'aria-label': `${data.name} financials, ${data.freq}` },
              h(
                'thead',
                {},
                h(
                  'tr',
                  {},
                  h('th', { class: 'l', scope: 'col' }, 'Period ending'),
                  periods.map((p) =>
                    h(
                      'th',
                      {
                        class: 'r',
                        scope: 'col',
                        title: p.form
                          ? `${p.comparison ? 'Shown as a comparison in the' : 'Open the'} ${p.form} filed ${fmt.date(p.filed)}`
                          : null,
                      },
                      p.url ? link(p.url, p.label) : p.label,
                      h('small', {}, fmt.date(p.end)),
                    ),
                  ),
                ),
                chart(on),
              ),
              h('tbody', {}, body),
            ),
            h('div', { class: 'fin-notes' }, notes),
          ),
        ),
      );
      size(ctx.el.clientWidth, ctx.el.clientHeight);
      const sc = ctx.el.querySelector('.fin-scroll');
      [sc.scrollLeft, sc.scrollTop] = at ?? [sc.scrollWidth, 0];
      if (!at) atEnd = true;
      sc.addEventListener('scroll', () => {
        atEnd = sc.scrollLeft >= sc.scrollWidth - sc.clientWidth - 2;
      });
      ctx.status({
        source: data.source,
        asOf: data.asOf,
        stale: data.stale,
        note: data.newest ? `newest report: ${data.newest.form} filed ${fmt.date(data.newest.filed)}` : null,
      });
    }
    function size(w, H) {
      const el = ctx.el.querySelector('.fin');
      if (!el) return;
      const set = (k, v) => el.style.setProperty(k, `${v}px`);
      set('--plot', H < 260 ? 0 : H < 380 ? 44 : H < 700 ? 76 : 120);
      el.classList.toggle('short', H < 260);
      // A whole number of columns beside the pinned one, so scrolling never leaves a figure cut to a wrong, shorter one.
      const W = ctx.el.querySelector('.fin-scroll').clientWidth || w,
        name = w <= 460 ? 112 : 150,
        fit = Math.max(1, Math.min(data.periods.length, Math.floor((W - name) / 82))),
        col = Math.floor((W - name) / fit);
      set('--w', W);
      set('--col', col);
      set('--name', W - col * fit);
      const sc = ctx.el.querySelector('.fin-scroll');
      if (atEnd) sc.scrollLeft = sc.scrollWidth; // keep the newest period in view when the panel narrows
    }
    ctx.onResize(size);
    ctx.loading('Loading SEC filings');
    const timer = ctx.every(3600e3, load);
    return {
      onSymbol(next) {
        sym = next;
        restart();
      },
    };
  },
};
