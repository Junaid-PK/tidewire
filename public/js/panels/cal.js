import { h, s, fill } from '../core/dom.js';
import * as fmt from '../core/fmt.js';

const LEVELS = { high: ['High', 3], medium: ['Medium', 2], low: ['Low', 1], holiday: ['Holiday', 0] };
const REFRESH = 10 * 60e3;
const pad = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const zoneDay = (now, timeZone) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** "2 d 4 h", "3 h 52 min", "12 min 05 s", "40 s" */
export function countdown(ms) {
  const t = Math.max(0, Math.ceil(ms / 1000)),
    d = Math.floor(t / 86400),
    hr = Math.floor(t / 3600) % 24,
    m = Math.floor(t / 60) % 60;
  return d ? `${d} d ${hr} h` : hr ? `${hr} h ${pad(m)} min` : m ? `${m} min ${pad(t % 60)} s` : `${t} s`;
}
/** A whole-day item is over when its own date is over in its own country */
export const hasPassed = (it, now) =>
  it.time ? Date.parse(it.time) <= now : zoneDay(now, it.zone ?? undefined) > it.day;
/** The next moment with a real scheduled time, and everything due then */
export function nextUp(items, now) {
  const due = items.filter((it) => it.time && !it.unfixed && Date.parse(it.time) > now);
  if (!due.length) return null;
  const at = Math.min(...due.map((it) => Date.parse(it.time)));
  return { at, items: due.filter((it) => Date.parse(it.time) === at) };
}
const rank = (it) => LEVELS[it.importance]?.[1] ?? 0;
/** Days in the reader's time zone, whole-day items first, the more important first within a minute */
export function byDay(items) {
  const days = new Map();
  for (const it of items) {
    const k = it.day ?? localDay(new Date(it.time));
    if (!days.has(k)) days.set(k, []);
    days.get(k).push(it);
  }
  return [...days]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, list]) => ({
      day,
      items: list.sort(
        (a, b) => (a.time ? Date.parse(a.time) : 0) - (b.time ? Date.parse(b.time) : 0) || rank(b) - rank(a),
      ),
    }));
}
const value = (v) => (v == null ? fmt.DASH : v.replace(/^-/, '\u2212'));
const shape = (n) =>
  s(
    'svg',
    { class: 'lvl', viewBox: '0 0 14 11', 'aria-hidden': 'true' },
    n
      ? [0, 1, 2].map((i) =>
          s('rect', { class: i < n ? 'on' : '', x: i * 5 + 0.5, y: 7.5 - i * 3.5, width: 3, height: 3 + i * 3.5 }),
        )
      : s('circle', { cx: 7, cy: 5.5, r: 3.5 }),
  );

export default {
  id: 'cal',
  title: 'Economic calendar',
  group: 'News',
  commands: [
    {
      name: 'CAL',
      args: '[currency]',
      help: 'This week’s economic releases, with a countdown to the next one',
      example: 'CAL USD',
    },
  ],
  mount(ctx) {
    const typed = (ctx.args[0] ?? '').toUpperCase().slice(0, 12),
      old = ctx.state.get('filters') ?? {};
    // A currency after the command wins, unless the list was changed since that same command was run.
    const f = {
      typed,
      currency: old.typed === typed ? (old.currency ?? typed) : typed,
      hide: Array.isArray(old.hide) ? old.hide : [],
    };
    let data = null,
      next = null,
      loadedAt = 0,
      today = '',
      rows = [];
    const save = () => ctx.state.set('filters', f),
      refilter = () => {
        save();
        render();
        toNow();
      };
    const pick = h('select', {
      class: 'field',
      'aria-label': 'Currency',
      onchange: () => {
        f.currency = pick.value;
        refilter();
      },
    });
    const level = Object.entries(LEVELS).map(([k, [name, n]]) =>
      h(
        'button',
        {
          type: 'button',
          data: { k },
          onclick: () => {
            f.hide = f.hide.includes(k) ? f.hide.filter((x) => x !== k) : [...f.hide, k];
            refilter();
          },
        },
        shape(n),
        k === 'medium' ? [h('span', { class: 'full' }, name), h('span', { class: 'abbr' }, 'Med')] : name,
      ),
    );
    const what = h('span', { class: 'what' }),
      left = h('b', { class: 'num' }),
      when = h('span', { class: 'when' }),
      strip = h(
        'button',
        { type: 'button', class: 'next', title: 'Scroll to now', onclick: () => toNow() },
        h('span', { class: 'line' }, when, left),
        what,
      );
    const body = h('div', { class: 'week', tabindex: '0', role: 'region', 'aria-label': 'Releases this week' });
    const ui = [
      h('div', { class: 'tools' }, pick, h('span', { class: 'seg', role: 'group', 'aria-label': 'Importance' }, level)),
      strip,
      body,
    ];
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone?.replace(/_/g, ' ');

    function row(it) {
      const [name, n] = LEVELS[it.importance] ?? ['Not rated', 0],
        figures = it.time && it.importance !== 'holiday' && (it.forecast != null || it.previous != null);
      const time = it.time
        ? h(
            'time',
            {
              datetime: it.time,
              title: it.unfixed ? 'The source gives no fixed time for this. This is its placeholder.' : null,
            },
            it.unfixed ? `~${fmt.time(it.time)}` : fmt.time(it.time),
          )
        : 'All day';
      return h(
        'tr',
        {},
        h('td', { class: `t ${it.time ? 'num' : ''}` }, time),
        h('td', { class: 'cur num', title: it.country }, it.currency === 'ALL' ? 'All' : (it.currency ?? fmt.DASH)),
        h('td', { class: `imp ${it.importance ?? ''}` }, h('span', {}, it.importance ? shape(n) : null, name)),
        h(
          'td',
          { class: 'ev' },
          h('span', { class: 'name' }, it.title),
          figures
            ? h(
                'span',
                { class: 'sub' },
                'Forecast ',
                h('span', { class: 'num' }, value(it.forecast)),
                ', previous ',
                h('span', { class: 'num' }, value(it.previous)),
              )
            : null,
        ),
        h('td', { class: 'r fig' }, it.time ? value(it.forecast) : ''),
        h('td', { class: 'r fig' }, it.time ? value(it.previous) : ''),
      );
    }
    function render() {
      if (!data) return;
      if (body.parentNode !== ctx.el) fill(ctx.el, ui);
      const codes = [...new Set(data.items.map((x) => x.currency).filter((c) => c && c !== 'ALL'))].sort();
      if (f.currency && !codes.includes(f.currency)) codes.push(f.currency);
      fill(
        pick,
        h('option', { value: '' }, 'All currencies'),
        codes.map((c) => h('option', { value: c }, c)),
      );
      pick.value = f.currency;
      for (const b of level) b.setAttribute('aria-pressed', String(!f.hide.includes(b.dataset.k)));
      const items = data.items.filter(
        (x) =>
          (!f.currency || x.currency === f.currency || x.currency === 'ALL') && !f.hide.includes(x.importance ?? 'low'),
      );
      rows = [];
      today = localDay(new Date());
      if (!items.length) {
        const all = !f.currency || data.items.some((x) => x.currency === f.currency);
        fill(
          body,
          h(
            'div',
            { class: 'notice' },
            h(
              'p',
              {},
              !data.items.length
                ? 'The source lists nothing for this week.'
                : all
                  ? 'Nothing this week matches these filters.'
                  : `Nothing listed for ${f.currency} this week.`,
            ),
            data.items.length
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn',
                    onclick: () => {
                      f.currency = '';
                      f.hide = [];
                      refilter();
                    },
                  },
                  'Show all',
                )
              : null,
          ),
        );
        return tick();
      }
      fill(
        body,
        h(
          'table',
          { class: 'tbl', 'aria-label': 'Economic releases by day' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              ['Time', 'Currency', 'Importance', 'Event'].map((t) => h('th', { scope: 'col', class: 'l' }, t)),
              ['Forecast', 'Previous'].map((t) => h('th', { scope: 'col', class: 'r' }, t)),
            ),
          ),
          byDay(items).map(({ day, items: list }) => {
            const d = new Date(`${day}T12:00`),
              name = new Intl.DateTimeFormat('en-GB', { weekday: 'long' }).format(d);
            return h(
              'tbody',
              { class: day === today ? 'today' : '' },
              h(
                'tr',
                {},
                h(
                  'th',
                  { class: 'day l', colspan: 6, scope: 'rowgroup' },
                  `${name}, ${fmt.date(d, { short: true })}${day === today ? ', today' : ''}`,
                ),
              ),
              list.map((it) => {
                const tr = row(it);
                rows.push({ it, tr });
                return tr;
              }),
            );
          }),
        ),
        h(
          'p',
          { class: 'end' },
          `${data.hasActual ? '' : 'Forecasts and previous values only. This source does not publish the actual figures. '}Times are for ${zone ?? 'your time zone'}.`,
        ),
      );
      tick();
    }
    function tick() {
      if (!data) return;
      const now = Date.now();
      if (rows.length && localDay(new Date()) !== today) return render();
      next = nextUp(
        rows.map((r) => r.it),
        now,
      );
      for (const { it, tr } of rows) {
        const c = hasPassed(it, now) ? 'past' : next?.items.includes(it) ? 'up' : '';
        if (tr.className !== c) {
          tr.className = c;
          if (c === 'up') tr.setAttribute('aria-current', 'time');
          else tr.removeAttribute('aria-current');
        }
      }
      const put = (el, t) => {
        if (el.textContent !== t) el.textContent = t;
      };
      strip.hidden = !rows.length;
      if (!next) {
        put(when, 'No more timed releases on this list');
        put(left, '');
        put(what, '');
        return;
      }
      const [a] = [...next.items].sort((x, y) => rank(y) - rank(x)),
        more = next.items.length - 1,
        d = new Date(next.at);
      put(
        when,
        `Next ${localDay(d) === today ? 'at' : `${new Intl.DateTimeFormat('en-GB', { weekday: 'short' }).format(d)} at`} ${fmt.time(d)}, in `,
      );
      put(left, countdown(next.at - now));
      put(what, `${a.currency ?? ''} ${a.title}${more ? ` and ${more} more` : ''}`.trim());
    }
    /** Put the next release near the top. One row of the past stays above it when there is room, and no row is cut in half. */
    function toNow() {
      if (!rows.length) return;
      const i = rows.findIndex((x) => x.tr.classList.contains('up')),
        k = i >= 0 ? i : rows.findIndex((x) => !x.tr.classList.contains('past'));
      if (k < 0) {
        body.scrollTop = body.scrollHeight;
        return;
      }
      const tr = rows[k].tr,
        before = tr.previousElementSibling,
        day = tr.parentElement.firstElementChild,
        head = body.querySelector('thead').offsetHeight;
      const from = before !== day && body.clientHeight > 150 ? before : tr;
      body.scrollTop = (from.previousElementSibling === day ? day.offsetTop : from.offsetTop - day.offsetHeight) - head;
    }
    async function load() {
      const first = !data,
        res = await ctx.api('calendar');
      if (ctx.signal.aborted) return;
      const keep = body.scrollTop;
      data = res;
      loadedAt = Date.now();
      render();
      if (first) toNow();
      else body.scrollTop = keep;
      ctx.status({
        source: res.source,
        asOf: res.asOf,
        stale: res.stale,
        note: res.hasActual ? '' : 'No actual figures in this feed',
      });
    }
    ctx.loading('Loading the calendar');
    const poll = ctx.every(REFRESH, load);
    ctx.every(1000, tick); // the server asks the source at most every 45 minutes
    ctx.on(document, 'visibilitychange', () => {
      if (!document.hidden && data && Date.now() - loadedAt > REFRESH) poll.now();
    });
  },
};
