import { s, fill } from './dom.js';
import { time } from './fmt.js';
// Regular trading hours in each exchange's own time zone. Public holidays are not included.
export const MARKETS = [
  ['Sydney', 'Australia/Sydney', [['10:00', '16:00']]],
  [
    'Tokyo',
    'Asia/Tokyo',
    [
      ['09:00', '11:30'],
      ['12:30', '15:30'],
    ],
  ],
  [
    'Shanghai',
    'Asia/Shanghai',
    [
      ['09:30', '11:30'],
      ['13:00', '15:00'],
    ],
  ],
  [
    'Hong Kong',
    'Asia/Hong_Kong',
    [
      ['09:30', '12:00'],
      ['13:00', '16:00'],
    ],
  ],
  ['Mumbai', 'Asia/Kolkata', [['09:15', '15:30']]],
  ['Frankfurt', 'Europe/Berlin', [['09:00', '17:30']]],
  ['London', 'Europe/London', [['08:00', '16:30']]],
  ['New York', 'America/New_York', [['09:30', '16:00']]],
].map(([name, tz, hours]) => ({ name, tz, hours }));
const parts = (tz, t) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    })
      .formatToParts(t)
      .map((p) => [p.type, +p.value]),
  );
export function zoned(tz, y, m, d, hh, mm) {
  const want = Date.UTC(y, m - 1, d, hh, mm);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const p = parts(tz, t);
    t += want - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return t;
}
/** Every session overlapping [from, to]: [{ name, start, end }] */
export function sessions(from, to) {
  const out = [];
  for (const m of MARKETS)
    for (let day = from - 864e5; day <= to + 864e5; day += 864e5) {
      const p = parts(m.tz, day),
        wd = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
      if (wd === 0 || wd === 6) continue;
      for (const [a, b] of m.hours) {
        const [ah, am] = a.split(':'),
          [bh, bm] = b.split(':'),
          start = zoned(m.tz, p.year, p.month, p.day, +ah, +am),
          end = zoned(m.tz, p.year, p.month, p.day, +bh, +bm);
        if (end > from && start < to && !out.some((x) => x.name === m.name && x.start === start))
          out.push({ name: m.name, start, end });
      }
    }
  return out.sort((a, b) => a.start - b.start);
}
const span = (ms) => {
  const m = Math.round(ms / 60e3);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
};
export function summary(now) {
  const ss = sessions(now - 864e5, now + 5 * 864e5),
    open = ss.filter((x) => x.start <= now && x.end > now),
    next = ss.find((x) => x.start > now && !open.some((o) => o.name === x.name));
  return { open: open.map((x) => x.name), next: next ? `${next.name} opens in ${span(next.start - now)}` : '' };
}
/** The strip under the command bar: height of the water = how many stock exchanges are open at that hour. */
export function mountTide(host) {
  let hover = null;
  function draw() {
    const W = host.clientWidth,
      H = host.clientHeight;
    if (W < 100 || !H) return;
    const now = Date.now(),
      from = now - 8 * 36e5,
      to = now + 16 * 36e5,
      ss = sessions(from - 36e5 * 2, to + 36e5 * 2),
      X = (t) => ((t - from) / (to - from)) * W,
      base = H - 13,
      top = 14,
      step = 6 * 60e3,
      n = Math.ceil((to - from) / step),
      raw = [];
    for (let i = -12; i <= n + 12; i++) {
      const t = from + i * step;
      raw.push(ss.reduce((k, x) => k + (t >= x.start && t < x.end), 0));
    }
    const lvl = [];
    for (let i = 0; i <= n; i++) {
      let a = 0,
        w = 0;
      for (let k = -10; k <= 10; k++) {
        const g = Math.exp(-(k * k) / 32);
        a += raw[i + 12 + k] * g;
        w += g;
      }
      lvl.push(a / w);
    }
    const max = Math.max(3, ...lvl),
      Y = (v) => base - (v / max) * (base - top),
      d = lvl.map((v, i) => `${i ? 'L' : 'M'}${X(from + i * step).toFixed(1)} ${Y(v).toFixed(1)}`).join('');
    const hours = [];
    const hd = new Date(from);
    hd.setMinutes(0, 0, 0);
    for (let t = +hd; t < to; t += 36e5) if (t > from && new Date(t).getHours() % 3 === 0) hours.push(t);
    const { open, next } = summary(now),
      at = hover ?? now,
      names = [...new Set(ss.filter((x) => x.start <= at && x.end > at).map((x) => x.name))];
    const text =
      hover == null
        ? `${open.length ? `Open now: ${open.join(', ')}` : 'All eight exchanges are closed'}${next ? `. ${next}` : ''}`
        : `${time(at)}: ${names.length ? names.join(', ') : 'none open'}`;
    const left = X(at) + 8 + text.length * 5.6 > W;
    fill(
      host,
      s(
        'svg',
        { role: 'img', 'aria-label': text },
        s('title', {}, 'Regular hours at eight stock exchanges, shown in your local time. Holidays are not included.'),
        s('path', { d: `${d}L${W} ${base}L0 ${base}Z`, class: 'wave' }),
        s('path', { d, class: 'crest' }),
        s('line', { x1: 0, x2: W, y1: base, y2: base, class: 'tick' }),
        hours.map((t) => s('text', { x: X(t), y: H - 1, class: 'hr', 'text-anchor': 'middle' }, time(t))),
        s('line', { x1: X(at), x2: X(at), y1: 2, y2: base, class: 'now' }),
        s(
          'text',
          { x: left ? X(at) - 7 : X(at) + 7, y: 10, class: 'open halo', 'text-anchor': left ? 'end' : 'start' },
          text,
        ),
      ),
    );
  }
  host.addEventListener('pointermove', (e) => {
    const r = host.getBoundingClientRect();
    hover = Date.now() - 8 * 36e5 + ((e.clientX - r.left) / r.width) * 24 * 36e5;
    draw();
  });
  host.addEventListener('pointerleave', () => {
    hover = null;
    draw();
  });
  new ResizeObserver(draw).observe(host);
  // redrawn as the minute turns, and soon after the computer wakes
  let minute = null;
  const tick = () => {
    const m = Math.floor(Date.now() / 6e4);
    if (m !== minute) draw();
    minute = m;
  };
  setInterval(tick, 5e3);
  tick();
}
