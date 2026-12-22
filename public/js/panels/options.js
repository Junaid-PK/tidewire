import { h, s, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { linePlot, niceTicks, SERIES } from '../core/plot.js';

const VIEWS = { chain: 'Chain', smile: 'Smile', oi: 'Open interest' },
  MON = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
const zero = (t) => h('span', { class: 'muted' }, t);
const coin = (v) => (v > 0 && v < 5e-5 ? '<0.0001' : fmt.fixed(v, 4));
const usd = (v) => fmt.fixed(v, v >= 100 ? 0 : 2);
const lots = (v) => (v === 0 ? zero('0') : v >= 1e4 ? fmt.big(v, 1) : fmt.fixed(v, v < 100 ? 1 : 0));
const day = (e) => fmt.date(e.expiry, { utc: true });
const left = (ms) => {
  const m = Math.max(0, Math.floor((ms - Date.now()) / 60e3)),
    d = Math.floor(m / 1440),
    hr = Math.floor((m % 1440) / 60);
  return d ? `${d} d ${hr} h` : hr ? `${hr} h ${m % 60} min` : `${m} min`;
};
/** "26MAR27", "26-mar-27" or "2027-03-26" -> "26MAR27" */
const code = (a) => {
  const m = /^20(\d\d)-(\d\d)-(\d\d)$/.exec(a);
  return m
    ? `${+m[3]}${MON[m[2] - 1]}${m[1]}`
    : a
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .replace(/^0/, '');
};

/** Columns of the calls side, from the outer edge towards the strike. Puts mirror them, but keep the bid left of the ask. */
const columns = (cur, index) => [
  ['Open int.', `Open interest, ${cur}`, (o) => lots(o.oi)],
  ['Vol 24h', `Traded in the last 24 hours, ${cur}`, (o) => lots(o.volume)],
  ['IV %', 'Implied volatility a year, from Deribit’s mark price', (o) => fmt.fixed(o.iv, 1)],
  [
    'Delta',
    'Black-76 delta to this expiry’s forward price, worked out here from the mark volatility. Not adjusted for the premium being paid in coin.',
    (o) => fmt.fixed(o.delta, 2),
  ],
  [
    'Mark $',
    `Mark price in dollars: coin price times the ${cur} index (${fmt.price(index)})`,
    (o) => usd(o.mark == null || index == null ? null : o.mark * index),
  ],
  ['Mark', `Deribit’s mark price, ${cur}`, (o) => coin(o.mark)],
  ['Bid', `Best bid, ${cur}`, (o) => coin(o.bid)],
  ['Ask', `Best ask, ${cur}`, (o) => coin(o.ask)],
];

export default {
  id: 'options',
  title: 'Crypto options',
  group: 'Crypto',
  commands: [
    {
      name: 'OPTIONS',
      help: 'Bitcoin and ether options: chain, volatility smile and open interest. Add BTC or ETH and an expiry',
      example: 'OPTIONS BTC',
    },
  ],
  mount(ctx) {
    const args = ctx.args.map((a) => a.toUpperCase().replace(/-USD$/, '')),
      key = args.join(' '),
      kept = ctx.state.get('at'),
      at =
        kept?.key === key
          ? kept
          : {
              key,
              currency: args.find((a) => /^[A-Z]{2,6}$/.test(a)) ?? 'BTC',
              expiry: args.filter((a) => /\d/.test(a)).map(code)[0] ?? null,
              view: kept?.view ?? 'chain',
              smile: null,
            };
    if (!/^(BTC|ETH)$/.test(at.currency)) {
      ctx.fail(`Deribit options are shown here for BTC and ETH only, not ${at.currency}.`);
      return;
    }
    const save = () => ctx.state.set('at', at);
    let data = null,
      plot = null,
      centred = null,
      hover = null;

    const seg = (label, items, get, pick) => {
      const el = h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': label },
        Object.entries(items).map(([k, t]) =>
          h(
            'button',
            {
              type: 'button',
              'data-k': k,
              onclick: () => {
                pick(k);
                save();
              },
            },
            t,
          ),
        ),
      );
      el.sync = () => {
        for (const b of el.children) b.setAttribute('aria-pressed', String(b.dataset.k === get()));
      };
      el.sync();
      return el;
    };
    const curSeg = seg(
      'Coin',
      { BTC: 'BTC', ETH: 'ETH' },
      () => at.currency,
      (k) => {
        if (k === at.currency) return;
        at.currency = k;
        at.smile = null;
        curSeg.sync();
        wait();
        refresh();
      },
    );
    const viewSeg = seg(
      'View',
      VIEWS,
      () => at.view,
      (k) => {
        at.view = k;
        viewSeg.sync();
        draw(true);
      },
    );
    const pick = h('select', {
        class: 'field',
        'aria-label': 'Expiry',
        onchange: () => {
          at.expiry = pick.value;
          save();
          draw(true);
        },
      }),
      chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Expiries to plot, up to four at a time' }),
      facts = h('div', { class: 'facts' }),
      stage = h('div', { class: 'stage' });
    fill(ctx.el, h('div', { class: 'tools' }, curSeg, viewSeg, pick), chips, facts, stage);
    const notice = (...kids) => {
      plot?.destroy();
      plot = null;
      centred = null;
      stage.className = 'stage';
      fill(stage, h('div', { class: 'notice' }, kids));
    };
    function wait() {
      data = null;
      pick.hidden = chips.hidden = true;
      fill(facts);
      notice(h('p', {}, 'Loading…'));
    }

    async function load() {
      const cur = at.currency;
      let d;
      try {
        d = await ctx.api('options', { currency: cur });
      } catch (e) {
        if (!ctx.signal.aborted && cur === at.currency && !data)
          notice(
            h('p', {}, e.message),
            h(
              'button',
              {
                class: 'btn',
                type: 'button',
                onclick: () => {
                  wait();
                  refresh();
                },
              },
              'Try again',
            ),
          );
        throw e;
      }
      if (ctx.signal.aborted || cur !== at.currency) return;
      const first = !data;
      data = d;
      let note = null;
      const has = (c) => d.expiries.some((e) => e.code === c),
        busiest = [...d.expiries].sort((a, b) => b.callOi + b.putOi - a.callOi - a.putOi);
      if (!has(at.expiry)) {
        const was = at.expiry;
        at.expiry = busiest[0]?.code;
        if (was) note = `No ${was} expiry, showing ${at.expiry}`;
      }
      at.smile = (at.smile ?? []).filter((x) => has(x.code));
      if (!at.smile.length)
        at.smile = [...new Set([at.expiry, ...busiest.map((e) => e.code)])]
          .slice(0, 4)
          .map((c, slot) => ({ code: c, slot }));
      ctx.status({ source: d.source, asOf: d.asOf, stale: d.stale, note });
      draw(first);
    }
    const refresh = () =>
      load().catch((e) => {
        if (e.name !== 'AbortError') ctx.status({ error: e.message });
      });

    const fact = (k, v, title) => h('span', { title }, `${k} `, h('b', {}, v));
    function draw(fresh) {
      if (!data) return;
      const e = data.expiries.find((x) => x.code === at.expiry);
      if (!e) return notice(h('p', {}, `Deribit lists no ${at.currency} options right now.`));
      pick.hidden = at.view === 'smile';
      facts.classList.toggle('note', at.view === 'smile');
      chips.hidden = at.view !== 'smile';
      const names = data.expiries.map((x) => `${day(x)} (${left(x.expiry).split(' ').slice(0, 2).join(' ')})`),
        sig = names.join();
      if (pick.sig !== sig) {
        pick.sig = sig;
        fill(
          pick,
          data.expiries.map((x, i) => h('option', { value: x.code }, names[i])),
        );
      }
      pick.value = at.expiry; // rebuilding would close an open list
      if (at.view !== 'smile' && plot) {
        plot.destroy();
        plot = null;
      }
      ({ chain, smile, oi })[at.view](e, fresh);
    }

    // ---------- chain ----------
    function chain(e, fresh) {
      const atm = e.strikes.find((r) => r.strike === e.atm),
        cols = columns(at.currency, data.index),
        back = [cols[6], cols[7], ...cols.slice(0, 6).reverse()],
        iv = atm?.call?.iv ?? atm?.put?.iv;
      fill(
        facts,
        fact(
          'Forward',
          fmt.price(e.forward),
          e.synthetic
            ? 'Deribit works this forward out from neighbouring expiries, because no future expires that day'
            : `Price of the ${at.currency} future that expires with these options`,
        ),
        fact('Index', fmt.price(data.index), `Deribit’s ${at.currency} index in dollars`),
        h(
          'span',
          { title: 'The strike nearest the forward price' },
          h('i', { class: 'swatch' }),
          'At the money ',
          h('b', {}, fmt.int(e.atm)),
          ' at ',
          h('b', {}, fmt.ratio(iv)),
          ' volatility',
        ),
        fact('Expires in', left(e.expiry), `${day(e)}, 08:00 UTC`),
      );
      const th = ([t, title]) => h('th', { class: 'r', scope: 'col', title }, t),
        td = (o, c) => h('td', { class: 'r' }, o ? c[2](o) : fmt.DASH);
      const tbl = h(
        'table',
        { class: 'tbl', 'aria-label': `${at.currency} options expiring ${day(e)}` },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { class: 'r', colspan: 8, scope: 'colgroup' }, 'Calls'),
            h('td', { class: 'k' }),
            h('th', { class: 'l', colspan: 8, scope: 'colgroup' }, 'Puts'),
          ),
          h(
            'tr',
            {},
            cols.map(th),
            h('th', { class: 'k', scope: 'col', title: 'Strike price in dollars' }, 'Strike'),
            back.map(th),
          ),
        ),
        h(
          'tbody',
          {},
          e.strikes.map((r) =>
            h(
              'tr',
              { class: r.strike === e.atm ? 'atm' : null },
              cols.map((c) => td(r.call, c)),
              h('th', { class: 'k', scope: 'row' }, fmt.int(r.strike)),
              back.map((c) => td(r.put, c)),
            ),
          ),
        ),
      );
      const top = stage.scrollTop,
        x = stage.scrollLeft;
      stage.className = 'stage chain';
      stage.tabIndex = 0;
      fill(stage, tbl);
      if (fresh || !centred) centre();
      else stage.scrollTo(x, top);
    }
    /** The strike column sticks to the edges, so its true place is read from the cell beside it */
    function centre() {
      const k = stage.querySelector('.atm .k');
      if (!k) return;
      const b = stage.getBoundingClientRect(),
        r = k.getBoundingClientRect(),
        beside = k.previousElementSibling.getBoundingClientRect().right,
        head = stage.querySelector('thead').offsetHeight;
      stage.scrollTo(
        stage.scrollLeft + beside + r.width / 2 - b.left - stage.clientWidth / 2,
        stage.scrollTop + r.top + r.height / 2 - b.top - head - (stage.clientHeight - head) / 2,
      );
      centred = [stage.scrollLeft, stage.scrollTop];
    }

    // ---------- smile ----------
    function smile() {
      const on = new Map(at.smile.map((x) => [x.code, x.slot]));
      const flip = (c) => {
        // a fifth takes the place, and the colour, of the one picked longest ago
        const rest = at.smile.filter((x) => x.code !== c);
        if (rest.length < at.smile.length) {
          if (rest.length) at.smile = rest;
        } else {
          const keep = rest.slice(-3);
          at.smile = [...keep, { code: c, slot: [0, 1, 2, 3].find((n) => !keep.some((x) => x.slot === n)) }];
        }
        save();
        draw();
      };
      const sig = at.currency + data.expiries.map((e) => e.code);
      if (chips.sig !== sig) {
        chips.sig = sig;
        fill(
          chips,
          data.expiries.map((e) =>
            h(
              'button',
              { type: 'button', class: 'btn', title: day(e), 'data-code': e.code, onclick: () => flip(e.code) },
              `${new Date(e.expiry).getUTCDate()} ${MONTH.format(e.expiry)} ${e.code.slice(-2)}`,
            ),
          ),
        );
      }
      for (const b of chips.children) b.setAttribute('aria-pressed', String(on.has(b.dataset.code)));
      const series = data.expiries
        .filter((e) => on.has(e.code))
        .map((e) => ({
          id: e.code,
          name: day(e),
          color: SERIES[on.get(e.code)],
          points: e.strikes
            .filter((r) => {
              const d = r.call?.delta ?? (r.put?.delta == null ? null : 1 + r.put.delta);
              return d >= 0.02 && d <= 0.98;
            })
            .map((r) => [r.strike, r.call?.iv ?? r.put?.iv ?? null]),
        }));
      fill(
        facts,
        h(
          'span',
          {},
          'Implied volatility a year by strike in dollars, from Deribit’s mark prices. Strikes with a call delta from 0.02 to 0.98.',
        ),
      );
      const o = {
        label: `${at.currency} implied volatility by strike`,
        series,
        x: { type: 'number', format: fmt.int, label: 'Strike, $' },
        y: { format: (v) => fmt.ratio(v, 1) },
      };
      if (plot) plot.update(o);
      else {
        centred = null;
        stage.className = 'stage';
        stage.removeAttribute('tabindex');
        fill(stage);
        plot = linePlot(stage, o);
      }
    }

    // ---------- open interest ----------
    function oi(e, fresh) {
      if (fresh) hover = null;
      const cur = at.currency,
        all = e.callOi + e.putOi,
        pain =
          'The listed strike at which all open options of this expiry together would pay their holders the fewest dollars. Worked out here from open interest.',
        ratio = 'Open put contracts divided by open call contracts, this expiry';
      fill(
        facts,
        h(
          'span',
          { class: 'key' },
          h('i', { style: { background: SERIES[0] } }),
          'Calls ',
          h('b', {}, `${lotsText(e.callOi)} ${cur}`),
        ),
        h(
          'span',
          { class: 'key' },
          h('i', { style: { background: SERIES[1] } }),
          'Puts ',
          h('b', {}, `${lotsText(e.putOi)} ${cur}`),
        ),
        fact('Put/call ratio', fmt.fixed(e.putCall, 2), ratio),
        fact('Max pain', fmt.int(e.maxPain), pain),
        fact('Forward', fmt.price(e.forward)),
      );
      if (!all) return notice(h('p', {}, `No open interest yet for ${day(e)}.`));
      centred = null;
      if (!stage.classList.contains('oi')) {
        stage.className = 'stage oi';
        stage.tabIndex = 0;
        fill(
          stage,
          h('div', { class: 'bars-stage', role: 'img' }),
          h(
            'p',
            { class: 'how' },
            h('b', {}, 'Max pain: '),
            'the listed strike at which all open options of this expiry together would pay their holders the fewest dollars. ',
            h('b', {}, 'Put/call ratio: '),
            'open puts divided by open calls. Strikes are evenly spaced, whatever the gap between them.',
          ),
        );
      }
      drawOi(e);
    }
    const lotsText = (v) => (v >= 1e4 ? fmt.big(v, 1) : fmt.int(v));
    function drawOi(e) {
      const host = stage.firstElementChild,
        W = host.clientWidth,
        H = host.clientHeight;
      if (W < 60 || H < 50) return;
      const rows = e.strikes,
        n = rows.length,
        up = Math.max(...rows.map((r) => r.call?.oi ?? 0)),
        dn = Math.max(...rows.map((r) => r.put?.oi ?? 0)),
        yt = niceTicks(-dn, up, Math.max(2, Math.floor(H / 44)));
      const padR = Math.max(...yt.map((v) => lotsText(Math.abs(v)).length)) * 7 + 12,
        T = H > 130 ? 32 : 18,
        B = H - 20,
        band = (W - padR - 8) / n,
        bw = Math.max(1, Math.min(16, band * 0.72)),
        X = (i) => 8 + (i + 0.5) * band,
        Y = (v) => T + ((up - v) / (up + dn)) * (B - T);
      const place = (v) => {
        const i = rows.findIndex((r) => r.strike >= v);
        return i < 0 ? n - 1 : i === 0 ? 0 : i - 1 + (v - rows[i - 1].strike) / (rows[i].strike - rows[i - 1].strike);
      };
      const mark = (v, text, y, cls) => {
        if (v == null) return null;
        const x = X(place(v)),
          end = x > (W - padR) / 2;
        return [
          s('line', { x1: x, x2: x, y1: y - 8, y2: B, class: cls }),
          s(
            'text',
            { x: x + (end ? -5 : 5), y, class: 'ax halo', 'text-anchor': end ? 'end' : 'start' },
            `${text} ${fmt.int(v)}`,
          ),
        ];
      };
      const every = Math.max(1, Math.ceil(58 / band)),
        r = rows[hover];
      fill(
        host,
        s(
          'svg',
          { width: W, height: H, 'aria-hidden': 'true' },
          yt.map((v) => [
            s('line', { x1: 8, x2: W - padR, y1: Y(v), y2: Y(v), class: v === 0 ? 'base' : 'grid' }),
            s('text', { x: W - padR + 6, y: Y(v) + 4, class: 'ax' }, lotsText(Math.abs(v))),
          ]),
          r ? s('rect', { x: X(hover) - band / 2, y: T, width: band, height: B - T, class: 'lit' }) : null,
          rows.map((q, i) => [
            q.call?.oi
              ? s('rect', {
                  x: X(i) - bw / 2,
                  y: Y(q.call.oi),
                  width: bw,
                  height: Y(0) - Y(q.call.oi),
                  style: `fill:${SERIES[0]}`,
                })
              : null,
            q.put?.oi
              ? s('rect', {
                  x: X(i) - bw / 2,
                  y: Y(0),
                  width: bw,
                  height: Y(-q.put.oi) - Y(0),
                  style: `fill:${SERIES[1]}`,
                })
              : null,
          ]),
          rows.map((q, i) =>
            i % every === Math.floor(every / 2) && X(i) > 24 && X(i) < W - padR - 18
              ? s('text', { x: X(i), y: H - 5, class: 'ax', 'text-anchor': 'middle' }, fmt.int(q.strike))
              : null,
          ),
          mark(e.maxPain, 'Max pain', 10, 'ref'),
          H > 130 ? mark(e.forward, 'Forward', 24, 'cross') : null,
        ),
      );
      if (r) {
        const tip = h(
          'div',
          { class: 'plot-tip' },
          h('div', { class: 'tip-x' }, `Strike ${fmt.int(r.strike)}`),
          [
            ['Calls', r.call, 0],
            ['Puts', r.put, 1],
          ].map(([t, o, c]) =>
            h(
              'div',
              { class: 'tip-row' },
              h('i', { style: { background: SERIES[c] } }),
              h('b', {}, o ? fmt.fixed(o.oi, 1) : fmt.DASH),
              h('span', {}, t),
            ),
          ),
        );
        host.append(tip);
        const x = X(hover);
        tip.style.top = `${T}px`;
        tip.style.left = `${x + 14 + tip.offsetWidth > W ? Math.max(0, x - tip.offsetWidth - 14) : x + 14}px`;
      }
      host.setAttribute(
        'aria-label',
        `Open interest by strike, ${day(e)}. Calls ${fmt.int(e.callOi)}, puts ${fmt.int(e.putOi)} ${at.currency}. Max pain ${fmt.int(e.maxPain)}. Left and right arrows read each strike.`,
      );
      host.geo = { band, n };
    }
    const reOi = (i) => {
      const e = data?.expiries.find((x) => x.code === at.expiry);
      if (!e || at.view !== 'oi' || !stage.classList.contains('oi') || i === hover) return;
      hover = i;
      drawOi(e);
    };
    ctx.on(stage, 'pointermove', (ev) => {
      const host = stage.firstElementChild;
      if (at.view !== 'oi' || !host?.geo) return;
      const i = Math.floor((ev.clientX - host.getBoundingClientRect().left - 8) / host.geo.band);
      reOi(i >= 0 && i < host.geo.n ? i : null);
    });
    ctx.on(stage, 'pointerleave', () => reOi(null));
    ctx.on(stage, 'blur', () => reOi(null));
    ctx.on(stage, 'keydown', (ev) => {
      const d = { ArrowLeft: -1, ArrowRight: 1 }[ev.key],
        g = stage.firstElementChild?.geo;
      if (at.view !== 'oi' || !d || !g) return;
      ev.preventDefault();
      ev.stopPropagation();
      reOi(Math.max(0, Math.min(g.n - 1, (hover ?? (d > 0 ? -1 : g.n)) + d)));
    });

    ctx.onResize(() => {
      if (!data) return;
      const e = data.expiries.find((x) => x.code === at.expiry);
      if (at.view === 'oi' && stage.classList.contains('oi')) drawOi(e);
      else if (
        at.view === 'chain' &&
        centred &&
        Math.abs(stage.scrollLeft - centred[0]) < 2 &&
        Math.abs(stage.scrollTop - centred[1]) < 2
      )
        centre(); // only while the reader has not scrolled
    });
    wait();
    ctx.every(30e3, load);
    return {
      destroy() {
        plot?.destroy();
      },
    };
  },
};
