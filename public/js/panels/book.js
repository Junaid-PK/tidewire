import { h, s, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';
import { niceTicks } from '../core/plot.js';
import { OrderBook, groupSteps, defaultStep, backoff } from '../lib/orderbook.js';

const FEED = 'wss://ws-feed.exchange.coinbase.com',
  FRAME = 125,
  SILENCE = 12e3,
  HIDDEN = 60e3,
  TAPE = 100,
  ROW = 18,
  RANGE = 2;
const VIEWS = { book: 'Book', trades: 'Trades', depth: 'Depth' };
const places = (step) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9));

export default {
  id: 'book',
  title: 'Order book and trades',
  group: 'Crypto',
  usesSymbol: true,
  accepts: (x) => /-USD$/.test(x),
  defaultSymbol: 'BTC-USD',
  commands: [
    { name: 'BOOK', help: 'Live order book, depth and trades for a coin on Coinbase', example: 'BOOK BTC-USD' },
  ],
  mount(ctx) {
    let sock = null,
      book,
      coin,
      ui,
      step,
      steps,
      view = ctx.state.get('view', 'book'),
      mode = '';
    let tries = 0,
      retry,
      dirty = false,
      timer = null,
      painted = 0,
      heard = 0,
      feedTime = null,
      liveSince = 0,
      crossedAt = 0,
      paused = false,
      state = 'connecting',
      nextTry = 0,
      hideTimer,
      tapeId = null;

    // ---------- connection ----------
    function start(sym) {
      const product = /-USD$/.test(sym) ? sym : `${sym}-USD`;
      stop();
      step = steps = ui = tapeId = feedTime = null;
      tries = 0;
      if (!/^[A-Z0-9]{1,12}-USD$/.test(product)) {
        state = 'refused';
        return ctx.fail(`“${sym}” is not a coin symbol.`);
      }
      ctx.title(null, product);
      coin = product.slice(0, -4);
      book = new OrderBook(product);
      ctx.loading('Connecting to Coinbase');
      connect();
    }
    function stop() {
      clearTimeout(retry);
      if (sock) {
        const w = sock;
        sock = null;
        w.onopen = w.onmessage = w.onclose = w.onerror = null;
        w.close();
      }
    }
    function connect() {
      stop();
      state = 'connecting';
      book.reset();
      heard = Date.now();
      footer();
      let w;
      try {
        w = sock = new WebSocket(FEED);
      } catch {
        return lost();
      }
      w.onopen = () =>
        w.send(
          JSON.stringify({
            type: 'subscribe',
            product_ids: [book.product],
            channels: ['level2_batch', 'matches', 'ticker', 'heartbeat'],
          }),
        );
      w.onmessage = (e) => {
        let m;
        try {
          m = JSON.parse(e.data);
        } catch {
          return;
        }
        heard = Date.now();
        receive(m);
      };
      w.onclose = w.onerror = lost; // whichever comes first; stop() drops both
    }
    function lost() {
      stop();
      if (ctx.signal.aborted || paused) return;
      if (liveSince && Date.now() - liveSince > 30e3) tries = 0;
      liveSince = 0; // a connection that lasted earns a quick first retry
      const wait = backoff(++tries) * (0.85 + Math.random() * 0.3);
      state = 'waiting';
      nextTry = Date.now() + wait * 1000;
      retry = setTimeout(connect, wait * 1000);
      if (!ui)
        ctx.fail('Coinbase’s live feed is not answering. Trying again automatically.', () => {
          ctx.loading('Connecting to Coinbase');
          connect();
        });
      footer();
    }
    function receive(m) {
      if (m.type === 'error') {
        stop();
        state = 'refused';
        ui = null;
        ctx.fail(
          /not a valid product|delisted/.test(m.reason ?? '')
            ? `Coinbase has no ${book.product} market.`
            : `Coinbase refused the request: ${m.reason ?? m.message}`,
          () => start(book.product),
        );
        return;
      }
      if (m.time && m.product_id === book.product) feedTime = m.time;
      if (m.type === 'ticker') {
        book.last = Number(m.price) || book.last;
        return wake();
      }
      const what = book.apply(m);
      if (!what) return;
      if (m.type === 'snapshot') {
        state = 'live';
        liveSince = Date.now();
        crossedAt = 0;
        if (!ui) build();
        regroup();
        fit();
      }
      wake();
    }
    /** Paint at most once per FRAME, and only when something changed */
    function wake() {
      dirty = true;
      if (!timer && !document.hidden)
        timer = setTimeout(
          () => {
            timer = null;
            if (dirty) paint();
          },
          Math.max(0, FRAME - (performance.now() - painted)),
        );
    }
    function footer() {
      if (state === 'refused') return;
      const age = Math.max(0, Date.now() - heard) / 1000,
        late = state === 'live' && age > 4;
      const note = {
        connecting: 'Connecting',
        live: late
          ? `No message for ${Math.round(age)} s`
          : `Live, last message ${age < 1 ? 'under 1' : Math.round(age)} s ago`,
        waiting: `Disconnected. Retrying in ${Math.max(0, Math.ceil((nextTry - Date.now()) / 1000))} s`,
        paused: 'Paused while this tab was hidden',
      }[state];
      if (ui) {
        ctx.status({ source: 'Coinbase', asOf: feedTime, stale: state !== 'live' || late, note });
        ui.root.classList.toggle('old', state !== 'live');
      }
    }
    const beat = setInterval(() => {
      if (state === 'live' || state === 'connecting') {
        if (Date.now() - heard > SILENCE) return lost(); // heartbeats come every second, so silence means the line is dead
        crossedAt = book.crossed ? crossedAt || Date.now() : 0;
        if (crossedAt && Date.now() - crossedAt > 3000) return connect(); // cannot be right for long: start again from a new snapshot
      }
      if (!document.hidden) footer();
    }, 1000);
    ctx.on(document, 'visibilitychange', () => {
      clearTimeout(hideTimer);
      if (document.hidden)
        hideTimer = setTimeout(() => {
          if (state === 'refused') return;
          paused = true;
          stop();
          state = 'paused';
          footer();
        }, HIDDEN);
      else if (paused) {
        paused = false;
        tries = 0;
        connect();
      } else wake();
    });

    // ---------- view ----------
    function build() {
      const col = (...t) =>
        h(
          'div',
          { class: 'lv hd' },
          t.map((x) => h('span', {}, x)),
        );
      ui = {
        asks: h('div', { class: 'side asks' }),
        bids: h('div', { class: 'side bids' }),
        mid: h('div', { class: 'mid' }),
        tape: h('div', {
          class: 'rows',
          tabindex: '0',
          role: 'log',
          'aria-live': 'off',
          'aria-label': 'Trades, newest first',
        }),
        depth: h('div', { class: 'stage', role: 'img', tabindex: '0' }),
        dsum: h('div', { class: 'dsum' }),
        rows: { asks: [], bids: [] },
      };
      ui.seg = h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': 'View' },
        Object.entries(VIEWS).map(([k, t]) =>
          h(
            'button',
            {
              type: 'button',
              'data-k': k,
              onclick: () => {
                view = k;
                ctx.state.set('view', k);
                fit();
              },
            },
            t,
          ),
        ),
      );
      ui.pick = h('select', {
        class: 'field',
        'aria-label': 'Price grouping in dollars',
        onchange: () => {
          step = +ui.pick.value;
          ctx.state.set('step', { ...ctx.state.get('step', {}), [coin]: step });
          wake();
        },
      });
      ui.root = h(
        'div',
        { class: 'bk' },
        h(
          'div',
          { class: 'tools' },
          ui.seg,
          h('span', { class: 'grow' }),
          h(
            'label',
            { class: 'grp soft', title: 'Orders are added up into price steps of this size, in dollars' },
            'Group by ',
            ui.pick,
          ),
        ),
        h(
          'div',
          { class: 'panes' },
          h(
            'section',
            { class: 'pane ladder', 'aria-label': 'Order book' },
            col('Price', `Size, ${coin}`, 'Total'),
            ui.asks,
            ui.mid,
            ui.bids,
          ),
          h(
            'section',
            { class: 'pane tape', 'aria-label': 'Trades' },
            col('Time', 'Taker', 'Price', `Size, ${coin}`),
            ui.tape,
          ),
          h('section', { class: 'pane curve', 'aria-label': 'Depth curve' }, ui.dsum, ui.depth),
        ),
      );
      ui.tape.previousElementSibling.children[1].title =
        'Buy: the buyer crossed the spread and took a resting sell order. Sell: the other way round.';
      ui.root.querySelector('.ladder .hd').lastElementChild.title =
        'Size added up from the best price outwards. The bars show the same thing.';
      ctx.on(ui.depth, 'pointermove', (e) => {
        ui.at = (e.clientX - ui.depth.getBoundingClientRect().left) / ui.depth.clientWidth;
        drawDepth();
      });
      const off = () => {
        ui.at = null;
        drawDepth();
      };
      ctx.on(ui.depth, 'pointerleave', off);
      ctx.on(ui.depth, 'blur', off);
      ctx.on(ui.depth, 'keydown', (e) => {
        const d = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key];
        if (!d || e.altKey || e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        e.stopPropagation();
        ui.at = Math.max(0, Math.min(1, (ui.at ?? 0.5) + d));
        drawDepth();
      });
      tapeId = null;
      fill(ctx.el, ui.root);
    }
    /** The groupings on offer depend on the price, so rebuild them only when a snapshot arrives */
    function regroup() {
      const mid = book.mid ?? book.bid ?? book.ask;
      if (mid == null) return;
      steps = groupSteps(mid, book.decimals);
      const kept = step ?? ctx.state.get('step', {})[coin];
      step = steps.includes(kept) ? kept : defaultStep(steps, mid);
      fill(
        ui.pick,
        steps.map((v) => h('option', { value: v }, fmt.fixed(v, places(v)))),
      );
      ui.pick.value = String(step);
      ui.root.style.setProperty('--pc', `${Math.ceil(fmt.fixed(mid, book.decimals).length * 7.4)}px`);
    }
    /** Show as many panes as fit; the switch picks among the rest */
    function fit() {
      if (!ui) return;
      const w = ctx.el.clientWidth,
        hh = ctx.el.clientHeight;
      mode = w >= 820 ? 'all wide' : w >= 460 ? (hh >= 460 ? 'all tall' : 'two') : 'one';
      const shown = mode === 'two' && view === 'book' ? 'trades' : view;
      ui.root.className = `bk ${mode} v-${shown}`;
      ui.seg.hidden = mode.startsWith('all');
      for (const b of ui.seg.children) {
        b.hidden = mode === 'two' && b.dataset.k === 'book';
        b.setAttribute('aria-pressed', String(b.dataset.k === shown));
      }
      paint();
      footer();
    }
    ctx.onResize(fit);

    /** Decimals so the last digit is worth roughly a dollar or a few; the tape shows one more */
    const size = (v, more = 0) => {
      const d = Math.max(0, Math.min(6, Math.floor(Math.log10(book.mid ?? 1)))) + more;
      return v >= 1e6 ? fmt.big(v) : v > 0 && v < 0.5 / 10 ** d ? `<${fmt.fixed(10 ** -d, d)}` : fmt.fixed(v, d);
    };
    const set = (n, t) => {
      if (n.data !== t) n.data = t;
    };
    function paint() {
      if (!ui || !book.ready || step == null || ctx.signal.aborted) return;
      dirty = false;
      painted = performance.now();
      const { root } = ui,
        on = (p) => root.querySelector(`.${p}`).clientHeight > 0;
      if (on('ladder')) drawLadder();
      if (on('tape')) drawTape();
      if (on('curve')) drawDepth();
    }
    function drawLadder() {
      const bp = book.spreadBp,
        last = book.trades[0]?.price ?? book.last;
      fill(
        ui.mid,
        h('span', { title: 'Price of the latest trade' }, 'Last ', h('b', {}, fmt.fixed(last, book.decimals))),
        h(
          'span',
          { title: 'Best ask minus best bid, in dollars and in hundredths of a percent of the middle price' },
          'Spread ',
          h('b', {}, fmt.fixed(book.spread, book.decimals)),
          bp == null ? '' : ` ${fmt.fixed(bp, bp < 0.1 ? 3 : bp < 10 ? 2 : 1)} bp`,
        ),
      );
      const box = ui.asks.parentElement,
        n = Math.max(1, Math.floor((box.clientHeight - 22 - ui.mid.offsetHeight) / 2 / ROW)),
        d = places(step),
        sides = { asks: book.levels('asks', step, n), bids: book.levels('bids', step, n) };
      const most = Math.max(sides.asks.at(-1)?.total ?? 0, sides.bids.at(-1)?.total ?? 0) || 1;
      for (const k of ['asks', 'bids']) {
        const rows = ui.rows[k];
        while (rows.length < n) {
          const t = [0, 1, 2].map(() => document.createTextNode('')),
            bar = h('i'),
            el = h(
              'div',
              { class: 'lv' },
              bar,
              t.map((x) => h('span', {}, x)),
            );
          rows.push({ el, bar, t });
          ui[k][k === 'asks' ? 'prepend' : 'append'](el);
        }
        while (rows.length > n) rows.pop().el.remove();
        rows.forEach((r, i) => {
          const l = sides[k][i];
          r.bar.style.transform = `scaleX(${l ? l.total / most : 0})`;
          set(r.t[0], l ? fmt.fixed(l.price, d) : '');
          set(r.t[1], l ? size(l.size) : '');
          set(r.t[2], l ? size(l.total) : '');
        });
      }
    }
    function drawTape() {
      const fresh = [];
      for (const t of book.trades) {
        if (t.id === tapeId || fresh.length >= TAPE) break;
        fresh.push(t);
      }
      if (!fresh.length) return;
      tapeId = fresh[0].id;
      const row = (t) => [
        h(
          'div',
          { class: 'lv', title: `Trade ${t.id}` },
          h('span', {}, fmt.time(t.time, { seconds: true })),
          h('span', { class: t.side === 'buy' ? 'up' : 'down' }, t.side === 'buy' ? 'Buy' : 'Sell'),
          h('span', {}, fmt.fixed(t.price, book.decimals)),
          h('span', {}, size(t.size, 1)),
        ),
        t.missed > 0 ? h('div', { class: 'gap' }, `${fmt.int(t.missed)} trades not received here`) : null,
      ];
      ui.tape.prepend(...fresh.flatMap(row).filter(Boolean));
      while (ui.tape.childElementCount > TAPE) ui.tape.lastElementChild.remove();
    }
    function drawDepth() {
      const mid = book.mid,
        W = ui.depth.clientWidth,
        H = ui.depth.clientHeight;
      if (mid == null || W < 60 || H < 40) return;
      const bids = book.depth('bids', RANGE),
        asks = book.depth('asks', RANGE),
        top = Math.max(bids.at(-1)[1], asks.at(-1)[1]) || 1,
        lo = bids.at(-1)[0],
        hi = asks.at(-1)[0];
      const yt = niceTicks(0, top * 1.05, Math.max(2, Math.floor(H / 48))),
        amt = (v) => (v >= 1e4 ? fmt.big(v, 1) : fmt.fixed(v, places(yt[1] - yt[0]))),
        padR = Math.max(...yt.map((v) => amt(v).length)) * 7 + 10,
        B = H - 20,
        X = (p) => ((p - lo) / (hi - lo)) * (W - padR - 2) + 1,
        Y = (v) => 6 + (1 - v / (top * 1.05)) * (B - 6);
      const line = (pts) =>
        pts
          .map(([p, v], i) => (i ? `H${X(p).toFixed(1)}V${Y(v).toFixed(1)}` : `M${X(p).toFixed(1)} ${Y(v).toFixed(1)}`))
          .join('');
      const shape = (pts, c) => [
        s('path', { d: `${line(pts)}V${B}H${X(mid).toFixed(1)}Z`, style: `fill:var(${c});opacity:.14` }),
        s('path', { d: line(pts), class: 'ln', style: `stroke:var(${c})` }),
      ];
      const dp = Math.min(book.decimals, places(mid * 1e-4));
      let hover = null;
      if (ui.at != null) {
        const p = lo + Math.max(0, Math.min(1, (ui.at * W - 1) / (W - padR - 2))) * (hi - lo),
          side = p < mid ? bids : asks,
          q = side.reduce((a, b) => (Math.abs(b[0] - p) < Math.abs(a[0] - p) ? b : a));
        hover = { q, side: p < mid ? 'bids' : 'asks' };
      }
      fill(
        ui.depth,
        s(
          'svg',
          { width: W, height: H, 'aria-hidden': 'true' },
          yt.map((v) => [
            s('line', { x1: 0, x2: W - padR, y1: Y(v), y2: Y(v), class: 'grid' }),
            s('text', { x: W - padR + 5, y: Y(v) + 4, class: 'ax' }, amt(v)),
          ]),
          niceTicks(lo, hi, Math.max(1, Math.floor((W - padR) / 90)))
            .filter((p) => X(p) > 24 && X(p) < W - padR - 24)
            .map((p) => s('text', { x: X(p), y: H - 5, class: 'ax', 'text-anchor': 'middle' }, fmt.fixed(p, dp))),
          shape(bids, '--up-fill'),
          shape(asks, '--down-fill'),
          hover
            ? [
                s('line', { x1: X(hover.q[0]), x2: X(hover.q[0]), y1: 6, y2: B, class: 'cross' }),
                s('circle', {
                  cx: X(hover.q[0]),
                  cy: Y(hover.q[1]),
                  r: 4,
                  class: 'dot',
                  style: `fill:var(${hover.side === 'bids' ? '--up-fill' : '--down-fill'})`,
                }),
              ]
            : null,
        ),
      );
      const b = `${size(bids.at(-1)[1])} ${coin}`,
        a = `${size(asks.at(-1)[1])} ${coin}`;
      fill(
        ui.dsum,
        hover
          ? h(
              'span',
              {},
              `${hover.side === 'bids' ? 'Bids' : 'Asks'} to ${fmt.fixed(hover.q[0], dp)} (${fmt.pct((hover.q[0] / mid - 1) * 100)}): `,
              h('b', {}, `${size(hover.q[1])} ${coin}`),
            )
          : [
              h('span', {}, `Within ${RANGE}% of mid`),
              h('span', {}, 'Bids ', h('b', { class: 'up' }, b)),
              h('span', {}, 'Asks ', h('b', { class: 'down' }, a)),
            ],
      );
      ui.depth.setAttribute(
        'aria-label',
        `Orders within ${RANGE}% of the middle price: ${b} of bids, ${a} of asks. Left and right arrows read the curve.`,
      );
    }

    start(ctx.symbol);
    return {
      onSymbol: start,
      destroy() {
        stop();
        clearInterval(beat);
        clearTimeout(timer);
        clearTimeout(hideTimer);
      },
    };
  },
};
