import { h, s, fill, ALT } from './core/dom.js';
import * as fmt from './core/fmt.js';
import { api, watchQuotes, known } from './core/net.js';
import { store } from './core/store.js';
import { indexCommands, parse, SYM } from './core/commands.js';
import * as L from './core/layout.js';
import { mountTide } from './core/tide.js';

const $ = (id) => document.getElementById(id),
  qs = new URLSearchParams(location.search),
  solo = qs.get('solo');
const SHELL = {
  SPLIT: 'Add an empty panel',
  CLOSE: 'Close the focused panel',
  MAX: 'Fill the workspace with this panel',
  THEME: 'Switch between day and night',
  RESET: 'Restore this workspace',
};
const shellSet = new Set(Object.keys(SHELL)),
  MAX_PANELS = 12;
const { leaf, split } = L;
const SPACES = [
  [
    'Markets',
    () =>
      split(
        'row',
        0.36,
        split('col', 0.62, leaf('WORLD', false), leaf('CAL', false)),
        split('col', 0.52, leaf('CHART SPX 1D'), split('row', 0.5, leaf('HEAT', false), leaf('NEWS', false))),
      ),
  ],
  [
    'Stocks',
    () =>
      split(
        'row',
        0.3,
        split('col', 0.55, leaf('WATCH', false), leaf('NEWS', false)),
        split('col', 0.55, leaf('CHART AAPL 1Y'), split('row', 0.5, leaf('QUOTE AAPL'), leaf('FIN AAPL'))),
      ),
  ],
  [
    'Crypto',
    () =>
      split(
        'row',
        0.34,
        split('col', 0.6, leaf('COINS', false), leaf('BOOK BTC-USD')),
        split('col', 0.5, leaf('CHART BTC-USD 5D'), leaf('OPTIONS BTC', false)),
      ),
  ],
  [
    'Rates and macro',
    () =>
      split(
        'row',
        0.5,
        split('col', 0.55, leaf('CURVE', false), leaf('FX', false)),
        split('col', 0.6, leaf('MACRO', false), leaf('CAL', false)),
      ),
  ],
  [
    'Portfolio',
    () =>
      split(
        'row',
        0.58,
        split('col', 0.6, leaf('PORT', false), leaf('CORR', false)),
        split('col', 0.42, leaf('ALERTS', false), leaf('PRICER', false)),
      ),
  ],
];

let defs = [],
  index = new Map(),
  space = 0,
  tree = null,
  focus = null,
  maxed = null;
const live = new Map(); // leaf id -> { root, body, inst, ... }
let symbol = store.get('symbol', 'AAPL');
if (typeof symbol !== 'string' || !SYM.test(symbol)) symbol = 'AAPL';
const narrow = matchMedia('(max-width: 760px)');
const host = $('space'),
  input = $('cmd-in'),
  listEl = $('cmd-list');
const save = () => {
  if (!solo) store.set(`space:${space}`, tree);
};

/** A repeated message replaces itself, and only the last four passing ones stay. Messages that last (alerts) scroll. */
export function toast(text, { cmd, ms = 9000, action = 'Open', fresh = true } = {}) {
  const box = $('toasts');
  [...box.children].find((x) => x.dataset.text === text)?.remove();
  const el = h(
    'div',
    { class: 'toast', data: { text, passing: ms && ms < 30e3 ? '1' : '' } },
    h('p', {}, text),
    cmd
      ? h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onclick: () => {
              el.remove();
              run(cmd, { fresh });
            },
          },
          action,
        )
      : null,
    h('button', { class: 'icon', type: 'button', 'aria-label': 'Dismiss', onclick: () => el.remove() }, icon('x')),
  );
  box.append(el);
  [...box.children]
    .filter((x) => x.dataset.passing)
    .slice(0, -4)
    .forEach((x) => x.remove());
  box.scrollTop = box.scrollHeight;
  if (ms) setTimeout(() => el.remove(), ms);
  return el;
}
const ICON = {
  x: 'M3 3l8 8M11 3l-8 8',
  right: 'M1.5 2.5h11v9h-11zM7 2.5v9',
  down: 'M1.5 2.5h11v9h-11zM1.5 7h11',
  max: 'M2 5V2h3M9 2h3v3M12 9v3H9M5 12H2V9',
  link: 'M6 8.5l3-3M5 6L3.4 7.6a2.2 2.2 0 003.1 3.1L8 9M6 5l1.5-1.6a2.2 2.2 0 013.1 3.1L9 8',
};
function icon(n) {
  return s(
    'svg',
    { viewBox: '0 0 14 14', 'aria-hidden': 'true' },
    s('path', { d: ICON[n], 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
}

// ---------- panels ----------
function makeCtx(p, name, args) {
  const ac = new AbortController(),
    cleanup = [];
  const { def } = p;
  const mine = () => !ac.signal.aborted;
  const sym = def.usesSymbol
    ? (args[0] ?? (def.accepts && !def.accepts(symbol) ? def.defaultSymbol : symbol) ?? symbol).toUpperCase()
    : null;
  const setState = (st) => {
    if (mine()) p.root.dataset.state = st;
  };
  const ctx = {
    id: p.id,
    el: p.body,
    name,
    args,
    symbol: sym,
    signal: ac.signal,
    store,
    panels: () => defs,
    state: {
      get: (k, d) => store.get(solo ? `solo:${def.id}:${k}` : `panel:${p.id}:${def.id}:${k}`, d),
      set: (k, v) => store.set(solo ? `solo:${def.id}:${k}` : `panel:${p.id}:${def.id}:${k}`, v),
    },
    api: (path, params) => api(path, params, { signal: ac.signal }),
    quotes(symbols, cb, onError) {
      const w = watchQuotes(
        symbols,
        (m) => {
          if (mine()) cb(m);
        },
        (e) => {
          if (mine()) {
            ctx.status({ error: e.message });
            onError?.(e);
          }
        },
      );
      cleanup.push(() => w.stop());
      return w;
    },
    /** Run fn now, then again ms after each run ends. Only the newest run schedules the next. While the tab is hidden runs wait, and one happens on return. */
    every(ms, fn) {
      let t,
        seq = 0,
        missed = false;
      const go = async () => {
        const my = ++seq;
        clearTimeout(t);
        if (!mine()) return;
        missed = document.hidden;
        if (!missed)
          try {
            await fn();
          } catch (e) {
            if (!mine() || my !== seq || e.name === 'AbortError') return;
            if (p.body.childElementCount && !p.body.querySelector(':scope > .notice')) ctx.status({ error: e.message });
            else
              ctx.fail(e, () => {
                ctx.loading();
                go();
              });
          }
        if (mine() && my === seq) t = setTimeout(go, ms);
      };
      ctx.on(document, 'visibilitychange', () => {
        if (missed && !document.hidden) go();
      });
      go();
      cleanup.push(() => clearTimeout(t));
      return { now: go };
    },
    on(target, type, fn, o) {
      target.addEventListener(type, fn, { ...o, signal: ac.signal });
    },
    onResize(fn) {
      const ro = new ResizeObserver(() => {
        if (mine()) fn(p.body.clientWidth, p.body.clientHeight);
      });
      ro.observe(p.body);
      cleanup.push(() => ro.disconnect());
    },
    onCleanup(fn) {
      cleanup.push(fn);
    },
    run: (cmd, o) => run(cmd, { from: p.id, ...o }),
    setSymbol: (x) => broadcast(x, p.id),
    toast,
    title(t, sub) {
      if (mine()) {
        p.h2.textContent = t ?? def.title;
        p.symEl.textContent = sub ?? p.symEl.textContent;
      }
    },
    /** status({ source, asOf, stale, error, note }) fills the footer. asOf: ISO string, ms, or "YYYY-MM-DD" */
    status(x) {
      if (!mine()) return;
      p.st = x.error ? { ...p.st, error: x.error } : { ...p.st, error: null, ...x };
      const { source, asOf, stale, error, note } = p.st;
      setState(error ? 'error' : stale ? 'stale' : 'live');
      fill(
        p.foot,
        error ? h('span', { class: 'st' }, 'Not updating') : stale ? h('span', { class: 'st' }, 'Old data') : null,
        source ? h('span', { class: 'src', title: source }, source) : null,
        asOf ? h('span', {}, `as of ${fmt.asOf(asOf)}`) : null,
        error || note ? h('span', { class: 'note', title: error || note }, error || note) : null,
      );
    },
    loading(t = 'Loading') {
      if (mine()) {
        setState('loading');
        fill(p.body, h('div', { class: 'notice' }, h('p', {}, `${t}…`)));
      }
    },
    fail(e, retry) {
      if (!mine() || e?.name === 'AbortError') return;
      const msg = typeof e === 'string' ? e : (e?.message ?? 'Something went wrong');
      ctx.status({ error: msg });
      fill(
        p.body,
        h(
          'div',
          { class: 'notice' },
          h('p', {}, msg),
          retry ? h('button', { class: 'btn', type: 'button', onclick: retry }, 'Try again') : null,
        ),
      );
    },
    empty(t, ...more) {
      if (mine()) {
        setState('live');
        fill(p.body, h('div', { class: 'notice' }, h('p', {}, t), more));
      }
    },
  };
  p.stop = () => {
    ac.abort();
    cleanup.forEach((f) => {
      try {
        f();
      } catch (e) {
        console.error(e);
      }
    });
  };
  return ctx;
}
function drop(p) {
  try {
    p.inst?.destroy?.();
  } catch (e) {
    console.error(e);
  }
  p.stop?.();
  p.stop = null;
  p.inst = null;
}
async function load(p, l) {
  drop(p);
  p.cmd = l.cmd;
  p.st = {};
  fill(p.foot);
  p.body.scrollTop = 0;
  p.body.className = 'panel-body';
  delete p.body.dataset.kind;
  const c = l.cmd ? parse(l.cmd, index, shellSet) : null;
  p.def = c?.kind === 'panel' ? c.def : null;
  p.linkBtn.hidden = !p.def?.usesSymbol;
  if (!p.def) {
    p.h2.textContent = l.cmd ? 'Unknown command' : 'Empty panel';
    p.symEl.textContent = '';
    p.root.dataset.state = 'live';
    fill(
      p.body,
      h(
        'div',
        { class: 'notice' },
        h('p', {}, l.cmd ? `“${l.cmd}” is not a command here.` : 'Type a command, or pick one from the list.'),
        h('button', { class: 'btn', type: 'button', onclick: () => run('HELP', { from: p.id }) }, 'Show all commands'),
      ),
    );
    return;
  }
  const ctx = makeCtx(p, c.name, c.args);
  p.ctx = ctx;
  p.body.dataset.kind = p.def.id;
  p.h2.textContent = p.def.title;
  p.symEl.textContent = ctx.symbol ?? '';
  p.root.dataset.state = 'loading';
  fill(p.body);
  try {
    const inst = await p.def.mount(ctx);
    if (ctx.signal.aborted) inst?.destroy?.();
    else p.inst = inst ?? {};
  } catch (e) {
    if (e?.name !== 'AbortError') {
      console.error(e);
      ctx.fail(e, () => load(p, L.find(tree, p.id) ?? l));
    }
  }
}
function makePanel(l) {
  const p = { id: l.id };
  const act = (n, label, fn) =>
    h(
      'button',
      {
        class: 'icon',
        type: 'button',
        'aria-label': label,
        title: label,
        onclick: (e) => {
          e.stopPropagation();
          fn();
        },
      },
      icon(n),
    );
  p.h2 = h('h2');
  p.symEl = h('span', { class: 'sym' });
  p.body = h('div', { class: 'panel-body' });
  p.foot = h('div', { class: 'panel-foot' });
  p.linkBtn = act('link', 'Follow the symbol you type', () => {
    const cur = L.find(tree, p.id);
    tree = L.patch(tree, p.id, { linked: !cur.linked });
    save();
    sync();
  });
  p.root = h(
    'section',
    { class: 'panel', tabindex: '-1' },
    h(
      'div',
      { class: 'panel-in' },
      h(
        'header',
        { class: 'panel-head' },
        p.h2,
        p.symEl,
        p.linkBtn,
        solo
          ? null
          : h(
              'div',
              { class: 'acts' },
              act('right', 'Split right', () => addPanel('', { dir: 'row', at: p.id })),
              act('down', 'Split down', () => addPanel('', { dir: 'col', at: p.id })),
              act('max', 'Fill workspace', () => toggleMax(p.id)),
              act('x', 'Close panel', () => close(p.id)),
            ),
      ),
      p.body,
      p.foot,
    ),
  );
  p.root.addEventListener('pointerdown', () => setFocus(p.id, false));
  p.root.addEventListener('focusin', () => setFocus(p.id, false));
  live.set(l.id, p);
  host.append(p.root);
  return p;
}
function sync() {
  const ls = L.leaves(tree),
    ids = new Set(ls.map((l) => l.id)),
    { panels, bars } = L.rects(tree);
  for (const [id, p] of live)
    if (!ids.has(id)) {
      drop(p);
      p.root.remove();
      live.delete(id);
    }
  if (!ids.has(focus)) focus = ls[0]?.id ?? null;
  if (!ids.has(maxed)) maxed = null;
  for (const [i, l] of ls.entries()) {
    const fresh = !live.has(l.id),
      p = live.get(l.id) ?? makePanel(l),
      r = panels.get(l.id),
      st = p.root.style;
    st.left = `${r.x * 100}%`;
    st.top = `${r.y * 100}%`;
    st.width = `${r.w * 100}%`;
    st.height = `${r.h * 100}%`;
    st.order = i;
    p.root.inert = !!maxed && l.id !== maxed; // panels behind a filled one are out of reach until it is put back
    p.root.classList.toggle('focus', l.id === focus && ls.length > 1);
    p.root.classList.toggle('max', l.id === maxed);
    p.linkBtn.setAttribute('aria-pressed', String(!!l.linked));
    if (fresh || p.cmd !== l.cmd) load(p, l);
    p.root.setAttribute('aria-label', `${p.h2.textContent} ${p.symEl.textContent}`.trim());
  }
  host.querySelectorAll('.bar, .vacant').forEach((b) => b.remove());
  if (!ls.length)
    host.append(
      h(
        'div',
        { class: 'vacant' },
        h('p', {}, 'This workspace is empty. Type a command above to add a panel.'),
        h(
          'button',
          { class: 'btn main', type: 'button', onclick: () => shellRun('RESET', []) },
          'Restore the original panels',
        ),
      ),
    );
  if (!maxed) for (const b of bars) host.append(makeBar(b));
}
function makeBar(b) {
  const ratio = b.dir === 'row' ? (b.x - b.box.x) / b.box.w : (b.y - b.box.y) / b.box.h;
  const el = h('div', {
    class: `bar ${b.dir}`,
    role: 'separator',
    tabindex: '0',
    'aria-orientation': b.dir === 'row' ? 'vertical' : 'horizontal',
    'aria-label': 'Resize panels',
    'aria-valuenow': Math.round(ratio * 100),
    'aria-valuemin': 12,
    'aria-valuemax': 88,
    style: {
      left: `${b.x * 100}%`,
      top: `${b.y * 100}%`,
      ...(b.dir === 'row' ? { height: `${b.h * 100}%` } : { width: `${b.w * 100}%` }),
    },
  });
  const set = (r) => {
    tree = L.setRatio(tree, b.path, r);
    const { panels, bars } = L.rects(tree);
    for (const [id, q] of panels) {
      const st = live.get(id).root.style;
      st.left = `${q.x * 100}%`;
      st.top = `${q.y * 100}%`;
      st.width = `${q.w * 100}%`;
      st.height = `${q.h * 100}%`;
    }
    const me = bars.find((x) => x.path === b.path);
    el.style.left = `${me.x * 100}%`;
    el.style.top = `${me.y * 100}%`;
    el.setAttribute('aria-valuenow', Math.round(b.path.split('').reduce((t, k) => t[k], tree).ratio * 100));
  };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add('drag');
    const box = host.getBoundingClientRect();
    const mv = (m) =>
      set(
        b.dir === 'row'
          ? ((m.clientX - box.left) / box.width - b.box.x) / b.box.w
          : ((m.clientY - box.top) / box.height - b.box.y) / b.box.h,
      );
    el.addEventListener('pointermove', mv);
    el.addEventListener(
      'lostpointercapture',
      () => {
        el.removeEventListener('pointermove', mv);
        save();
        sync();
      },
      { once: true },
    );
  });
  el.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -0.03, ArrowUp: -0.03, ArrowRight: 0.03, ArrowDown: 0.03 }[e.key];
    if (!d || e.altKey) return;
    e.preventDefault();
    const cur = b.path.split('').reduce((t, k) => t[k], tree).ratio;
    set(cur + d);
    save();
  });
  return el;
}
function setFocus(id, dom = true) {
  if (!live.has(id)) return;
  focus = id;
  for (const [k, p] of live) p.root.classList.toggle('focus', k === id && live.size > 1);
  if (dom) live.get(id).root.focus({ preventScroll: true });
}
/** Where a new panel goes: the focused panel if half of it is still usable, otherwise the biggest one that has room */
function room(at, dir) {
  if (!tree || narrow.matches) return { at: at ?? L.leaves(tree).at(-1)?.id, dir: dir ?? 'col' };
  const { panels } = L.rects(tree),
    W = host.clientWidth,
    H = host.clientHeight,
    [minW, minH] = dir ? [220, 150] : [300, 200],
    area = (r) => r.w * r.h;
  const way = (r) =>
    (dir ? [dir] : r.w * W < r.h * H * 1.35 ? ['col', 'row'] : ['row', 'col']).find(
      (d) => (r.w * W) / (d === 'row' ? 2 : 1) >= minW && (r.h * H) / (d === 'col' ? 2 : 1) >= minH,
    );
  for (const id of dir
    ? [at]
    : [at, ...[...panels.keys()].filter((k) => k !== at).sort((a, b) => area(panels.get(b)) - area(panels.get(a)))]) {
    const r = panels.get(id),
      d = r && way(r);
    if (d) return { at: id, dir: d };
  }
  return null;
}
function addPanel(cmd, { dir, at = focus } = {}) {
  if (L.leaves(tree).length >= MAX_PANELS) {
    toast(`A workspace holds up to ${MAX_PANELS} panels. Close one first.`);
    return;
  }
  const to = room(at, dir);
  if (!to) {
    toast(
      dir
        ? 'This panel is too small to split.'
        : 'There is no room for another panel. Close one first, or press Enter to use the focused panel.',
    );
    return;
  }
  maxed = null;
  const fresh = leaf(cmd, true);
  tree = L.splitAt(tree, to.at, to.dir, fresh);
  focus = fresh.id;
  save();
  sync();
  live.get(fresh.id)?.root.focus({ preventScroll: true });
  reveal(fresh.id);
}
const reveal = (id) => {
  const el = live.get(id)?.root;
  if (narrow.matches && !maxed && el)
    host.scrollTop += el.getBoundingClientRect().top - host.getBoundingClientRect().top;
};
function close(id) {
  tree = L.remove(tree, id);
  save();
  sync();
  store.prune(`panel:${id}:`);
  if (focus) setFocus(focus);
}
let scrolled = 0;
function toggleMax(id) {
  if (!maxed) scrolled = host.scrollTop;
  maxed = maxed === id ? null : id;
  focus = id;
  sync();
  host.scrollTop = maxed ? 0 : scrolled;
}

// ---------- commands ----------
function broadcast(x, from) {
  lookup++;
  symbol = String(x).toUpperCase();
  store.set('symbol', symbol);
  let hits = 0;
  for (const l of L.leaves(tree)) {
    const p = live.get(l.id);
    if (!l.linked || l.id === from || !p?.def?.usesSymbol || (p.def.accepts && !p.def.accepts(symbol))) continue;
    hits++;
    const c = parse(l.cmd, index);
    retarget(l, p, [c.name, symbol, ...c.args.slice(1)].join(' '));
  }
  save();
  return hits;
}
function retarget(l, p, cmd) {
  if (l.cmd === cmd) return;
  tree = L.patch(tree, l.id, { cmd });
  const sym = cmd.split(' ')[1];
  if (p.inst?.onSymbol) {
    p.cmd = cmd;
    p.symEl.textContent = sym;
    p.ctx.symbol = sym;
    p.st = {};
    p.inst.onSymbol(sym);
    p.root.setAttribute('aria-label', `${p.h2.textContent} ${sym}`);
  } else sync();
}
/** A word that is not a command may be a symbol. Check it exists before moving every linked panel to it. */
let lookup = 0; // whatever the user does next cancels a lookup that is still waiting
async function pointAt(sym, fresh) {
  const mine = ++lookup;
  let q = known(sym);
  if (!q) {
    let note = null;
    const slow = setTimeout(() => (note = toast(`Looking up ${sym}…`, { ms: 0 })), 500);
    try {
      [q] = (await api('quotes', { symbols: sym })).quotes;
    } catch {
      /* the source is down: the panels will say so */
    }
    clearTimeout(slow);
    note?.remove();
    if (mine !== lookup) return;
  }
  if (/^No(t a valid| quote)/.test(q?.error ?? '')) {
    let best = null;
    try {
      [best] = (await api('search', { q: sym })).results;
    } catch {
      /* no suggestion then */
    }
    toast(
      best && best.symbol !== sym
        ? `There is no symbol ${sym}. Did you mean ${best.symbol}, ${best.name}?`
        : `There is no symbol or command called ${sym}.`,
      best && best.symbol !== sym ? { cmd: best.symbol, action: `Use ${best.symbol}`, fresh: false } : {},
    );
    return;
  }
  const to = q?.symbol ?? sym;
  if (!broadcast(to) || fresh) addPanel(`QUOTE ${to}`);
}
export function run(text, { fresh = false, from } = {}) {
  const c = parse(text, index, shellSet);
  if (!c) return;
  lookup++;
  const target = from ?? focus;
  if (c.kind === 'shell') return shellRun(c.name, c.args);
  if (c.kind === 'symbol') return pointAt(c.symbol, fresh);
  if (c.kind === 'unknown') {
    toast(
      c.symbol
        ? `“${c.symbol}” is not a symbol. Enter one at a time, or use COMPARE for several.`
        : `“${c.text}” is not a symbol or a command. Type HELP to see them all.`,
    );
    return;
  }
  let args = c.args;
  if (c.def.usesSymbol)
    args = args.length
      ? [args[0].toUpperCase(), ...args.slice(1)]
      : [(c.def.accepts && !c.def.accepts(symbol) ? c.def.defaultSymbol : symbol) ?? symbol];
  const cmd = [c.name, ...args].join(' ');
  if (fresh || !target || !live.has(target)) return addPanel(cmd);
  tree = L.patch(tree, target, { cmd });
  save();
  focus = target;
  const p = live.get(target);
  if (p.cmd === cmd) load(p, L.find(tree, target));
  else sync();
  reveal(target);
}
function shellRun(name, args) {
  if (name === 'SPLIT') addPanel('', { dir: /^d/i.test(args[0] ?? '') ? 'col' : 'row' });
  else if (name === 'CLOSE') close(focus);
  else if (name === 'MAX') toggleMax(focus);
  else if (name === 'THEME') setTheme(document.documentElement.dataset.theme === 'day' ? 'night' : 'day');
  else if (name === 'RESET') {
    const old = L.leaves(tree);
    tree = SPACES[space][1]();
    maxed = null;
    focus = null;
    save();
    sync();
    for (const l of old) store.prune(`panel:${l.id}:`);
  }
}
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  store.set('theme', t);
  $('theme').textContent = t === 'day' ? 'Night' : 'Day';
  window.dispatchEvent(new CustomEvent('tidewire:theme'));
}
function openSpace(i) {
  if (!SPACES[i]) return;
  lookup++;
  space = i;
  store.set('space', i);
  maxed = null;
  focus = null;
  const t = store.get(`space:${i}`);
  if (L.valid(t)) tree = t;
  else {
    tree = SPACES[i][1]();
    save();
  }
  $('tabs')
    .querySelectorAll('button')
    .forEach((b, k) => b.setAttribute('aria-current', String(k === i)));
  sync();
}

// ---------- command bar ----------
let items = [],
  sel = -1,
  seq = 0;
const recent = () => {
  const r = store.get('recent', []);
  return Array.isArray(r) ? r.filter((x) => typeof x === 'string') : [];
};
function suggest() {
  const q = input.value.trim(),
    my = ++seq,
    words = q.toUpperCase().split(/\s+/),
    out = [];
  if (!q) {
    items = recent()
      .slice(0, 6)
      .map((c) => ({ run: c, text: c, note: 'Recent' }));
    return paint();
  }
  if (words.length === 1) {
    for (const [name, { def, cmd }] of index)
      if (name.startsWith(words[0]) || def.title.toUpperCase().includes(words[0]))
        out.push({
          run: def.usesSymbol ? `${name} ` : name,
          text: name,
          info: cmd.help,
          note: def.group,
          fill: def.usesSymbol,
        });
    for (const [name, info] of Object.entries(SHELL))
      if (name.startsWith(words[0])) out.push({ run: name, text: name, info, note: 'Workspace' });
    out.sort((a, b) => b.text.startsWith(words[0]) - a.text.startsWith(words[0]));
  }
  items = out.slice(0, 7);
  paint();
  const cmd = index.get(words[0]),
    term = words.length === 1 ? q : words.length === 2 && cmd?.def.usesSymbol ? words[1] : '';
  if (!term) return;
  setTimeout(async () => {
    if (my !== seq) return;
    try {
      const { results } = await api('search', { q: term });
      if (my !== seq) return;
      const pre = words.length === 2 ? `${words[0]} ` : '';
      items = [
        ...items,
        ...results
          .filter((r) => !pre || !cmd.def.accepts || cmd.def.accepts(r.symbol))
          .slice(0, 8)
          .map((r) => ({
            run: pre + r.symbol,
            text: pre + r.symbol,
            info: r.name,
            note: [r.type, r.exchange].filter(Boolean).join(', '),
          })),
      ];
      paint();
    } catch {
      /* suggestions are optional */
    }
  }, 140);
}
function paint() {
  if (sel >= items.length) sel = -1;
  const open = document.activeElement === input && items.length > 0;
  listEl.hidden = !open;
  input.setAttribute('aria-expanded', String(open));
  if (sel >= 0 && open) input.setAttribute('aria-activedescendant', `sug-${sel}`);
  else input.removeAttribute('aria-activedescendant');
  fill(
    listEl,
    items.map((it, i) =>
      h(
        'li',
        {
          id: `sug-${i}`,
          role: 'option',
          'aria-selected': String(i === sel),
          onpointerdown: (e) => {
            e.preventDefault();
            choose(it, e.shiftKey);
          },
        },
        h('b', {}, it.text),
        h('i', {}, it.info ?? ''),
        h('small', {}, it.note ?? ''),
      ),
    ),
  );
  listEl.children[sel]?.scrollIntoView({ block: 'nearest' });
}
function choose(it, fresh) {
  if (it.fill) {
    input.value = it.run;
    input.focus();
    sel = -1;
    suggest();
    return;
  }
  commit(it.run, fresh);
}
function commit(text, fresh) {
  const t = text.trim();
  if (!t) return;
  const rec = recent().filter((x) => x !== t.toUpperCase());
  store.set('recent', [t.toUpperCase(), ...rec].slice(0, 12));
  input.value = '';
  seq++;
  items = [];
  sel = -1;
  input.blur();
  paint();
  run(t, { fresh });
  if (focus) setFocus(focus);
}
input.addEventListener('input', () => {
  sel = -1;
  suggest();
});
input.addEventListener('focus', () => {
  input.select();
  suggest();
});
input.addEventListener('blur', () => {
  seq++;
  listEl.hidden = true;
  input.setAttribute('aria-expanded', 'false');
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!items.length) return;
    e.preventDefault();
    sel = e.key === 'ArrowDown' ? (sel + 1) % items.length : sel <= 0 ? items.length - 1 : sel - 1;
    paint();
  } else if (
    e.key === 'Tab' &&
    !e.shiftKey &&
    input.value.trim() &&
    items.length &&
    items[Math.max(0, sel)].run.trim() !== input.value.trim().toUpperCase()
  ) {
    e.preventDefault();
    const it = items[Math.max(0, sel)];
    input.value = it.run;
    sel = -1;
    suggest();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (sel >= 0) choose(items[sel], e.shiftKey);
    else commit(input.value, e.shiftKey);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    input.blur();
    if (focus) setFocus(focus);
  }
});
document.addEventListener('keydown', (e) => {
  if (solo) return;
  const t = e.target,
    typing = t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    input.focus();
    return;
  }
  if (e.altKey && !e.metaKey && !e.ctrlKey) {
    if (typing) return; // Option with a letter or digit types a character
    const way = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.key];
    if (way) {
      e.preventDefault();
      /* even at the edge: Alt+Left is Back on Windows and Linux */ const to = L.neighbor(tree, focus, way);
      if (to) {
        if (e.shiftKey) {
          tree = L.swap(tree, focus, to);
          save();
          sync();
        } else if (maxed) {
          maxed = to;
          focus = to;
          sync();
          setFocus(to);
        } else setFocus(to);
      }
      return;
    }
    const d = /^Digit([1-9])$/.exec(e.code);
    if (d && SPACES[d[1] - 1]) {
      e.preventDefault();
      openSpace(d[1] - 1);
      return;
    }
    if (e.code === 'KeyF' && focus) {
      e.preventDefault();
      toggleMax(focus);
      return;
    }
    if (e.code === 'KeyW' && focus) {
      e.preventDefault();
      close(focus);
    }
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.defaultPrevented) return;
  if (e.key === '/') {
    e.preventDefault();
    input.focus();
  } else if (/^[a-z.@]$/i.test(e.key)) {
    e.preventDefault();
    input.focus();
    input.value = e.key;
    suggest();
  } // typing anywhere goes to the command bar
});

// ---------- start ----------
async function boot() {
  const { panels } = await api('panels');
  const mods = await Promise.all(
    panels.map((n) =>
      import(`./panels/${n}.js`)
        .then((m) => m.default)
        .catch((e) => {
          console.error(`Panel ${n} did not load:`, e);
          return null;
        }),
    ),
  );
  const ORDER = ['Markets', 'Stocks', 'News', 'Rates and macro', 'Crypto', 'Desk', 'Tidewire'];
  defs = mods.filter(Boolean).sort((a, b) => (ORDER.indexOf(a.group) + 1 || 99) - (ORDER.indexOf(b.group) + 1 || 99));
  index = indexCommands(defs);
  if (solo) {
    document.body.classList.add('solo');
    tree = leaf(solo);
    sync();
    return;
  }
  setTheme(document.documentElement.dataset.theme);
  $('theme').addEventListener('click', () => shellRun('THEME', []));
  SPACES.forEach(([name], i) =>
    $('tabs').append(h('button', { type: 'button', title: `${ALT} ${i + 1}`, onclick: () => openSpace(i) }, name)),
  );
  fill(
    $('hints'),
    [
      ['/', 'command'],
      ['Shift Enter', 'new panel'],
      [`${ALT} arrows`, 'move'],
      ['HELP', 'all commands'],
    ].map(([k, v]) => h('span', {}, h('kbd', {}, k), ` ${v}`)),
  );
  const clocks = [['Local'], ['New York', 'America/New_York'], ['London', 'Europe/London']].map(([n, timeZone]) => {
    const f = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }),
      v = document.createTextNode('');
    $('clocks').append(h('div', {}, h('span', {}, n), v));
    return () => {
      v.data = f.format(new Date());
    };
  });
  const tick = () => clocks.forEach((c) => c());
  tick();
  setInterval(tick, 5000);
  mountTide($('tide'));
  openSpace(SPACES[store.get('space', 0)] ? store.get('space', 0) : 0);
  for (const d of defs)
    if (d.background)
      try {
        d.background({ store, toast, run, api, quotes: watchQuotes });
      } catch (e) {
        console.error(e);
      }
}
boot().catch((e) => {
  fill(
    host,
    h(
      'div',
      { class: 'vacant' },
      h('p', {}, e.message),
      h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, 'Try again'),
    ),
  );
});
