import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UNIVERSE, mergeUniverse, loadUniverse } from '../server/routes/monitor.js';
import { resolve } from '../server/lib/symbols.js';
import { settle, extNow, rangePos, latest, moveItem, cleanLists } from '../public/js/panels/watch.js';
import { GROUPS, isShut, when } from '../public/js/panels/world.js';
import { squarify, layout, tone, nearest, rgb, mix, contrast, inkOn } from '../public/js/panels/heat.js';
import { metrics, bound, tidy, screen, PRESETS, FILTERS } from '../public/js/panels/screen.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} is not close to ${b}`);

test('universe: about 120 unique, valid symbols in the 11 sectors', () => {
  assert.equal(new Set(UNIVERSE.map((x) => x.symbol)).size, UNIVERSE.length);
  assert.ok(UNIVERSE.length >= 110 && UNIVERSE.length <= 130);
  assert.equal(new Set(UNIVERSE.map((x) => x.sector)).size, 11);
  for (const c of UNIVERSE) {
    assert.equal(resolve(c.symbol)?.symbol, c.symbol);
    assert.ok(c.name && !/^\s|\s$/.test(c.name), c.symbol);
  }
});
test('universe merge reports missing companies instead of inventing them', () => {
  const list = ['A', 'B', 'C', 'D'].map((symbol) => ({ symbol, name: symbol, sector: 'S' }));
  const out = mergeUniverse(list, [
    { last: 1, asOf: '2026-12-21', pe: undefined },
    { error: 'No quote' },
    { last: 2, asOf: '2026-12-22T10:00:00.000-0500', stale: true },
    undefined,
  ]);
  assert.deepEqual(
    out.items.map((x) => x.symbol),
    ['A', 'C'],
  );
  assert.deepEqual(out.missing, ['B', 'D']);
  assert.equal(out.items[0].pe, null);
  assert.equal(out.items[0].name, 'A');
  assert.equal(out.asOf, '2026-12-22T10:00:00.000-0500');
  assert.equal(out.stale, true);
});
test('universe fails loudly when every quote fails, with the reason from the source', async () => {
  await assert.rejects(
    loadUniverse(async (s) => s.map((symbol) => ({ symbol, error: 'quote.cnbc.com is rate limiting requests' }))),
    (e) => e.status === 502 && /rate limiting/.test(e.message),
  );
});

test('a change the feed reset to zero comes back from daily closes', () => {
  const q = { type: 'index', last: 34956.56, change: 0, changePct: 0, asOf: '2026-12-21' },
    fixed = settle(q, [34530.09, 34779.31, 34956.56]);
  near(fixed.change, 177.25, 1e-6);
  near(fixed.changePct, 0.50964, 1e-4);
  assert.match(fixed.note, /daily closes/);
  assert.equal(settle(q, [34779.31, 34900]), q, 'closes that do not end at the last price are not used');
  assert.equal(settle(q, [34956.56, 34956.56]), q, 'really unchanged');
  assert.equal(settle({ ...q, asOf: '2026-12-22T10:00:00.000-0500' }, null).change, 0, 'a live quote is left alone');
  const blank = settle(q, null);
  assert.equal(blank.change, null);
  assert.equal(blank.changePct, null);
  assert.equal(blank.last, q.last);
  assert.equal(settle(undefined, []), undefined);
});
test('extended-hours moves count only when newer than the regular quote', () => {
  const ext = { session: 'pre', last: 10, changePct: 1, asOf: '2026-12-22T05:15:00.000-0500' };
  assert.equal(extNow({ asOf: '2026-12-21', ext }), ext);
  assert.equal(extNow({ asOf: '2026-12-22T10:15:00.000-0500', ext }), null, 'this morning, seen during the day');
  assert.equal(
    extNow({ asOf: '2026-12-21', ext: { ...ext, asOf: '2026-12-21' } }),
    null,
    'left over from an earlier day',
  );
  assert.equal(extNow({ asOf: '2026-12-21', ext: null }), null);
  assert.equal(extNow(undefined), null);
});
test('watchlist helpers', () => {
  near(rangePos({ last: 75, yearLow: 50, yearHigh: 100 }), 0.5);
  assert.equal(rangePos({ last: 120, yearLow: 50, yearHigh: 100 }), 1);
  assert.equal(rangePos({ last: 1, yearLow: null, yearHigh: null }), null);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  assert.equal(latest([null, '2026-12-21', '2026-12-22T01:00:00Z', undefined]), '2026-12-22T01:00:00Z');
  assert.equal(latest([]), null);
  assert.deepEqual(
    cleanLists([{ name: ' Tech ', symbols: ['A', 'A', 3] }, { name: 'Tech', symbols: [] }, { symbols: ['B'] }, null]),
    [{ name: 'Tech', symbols: ['A'] }],
  );
  for (const bad of [null, 'x', [], {}]) {
    const l = cleanLists(bad);
    assert.equal(l.length, 1);
    assert.ok(l[0].symbols.length >= 8);
  }
});

test('world board uses symbols the server knows, each once', () => {
  const all = GROUPS.flatMap((g) => g.rows.map((r) => r.symbol));
  assert.equal(new Set(all).size, all.length);
  assert.equal(GROUPS.length, 8);
  for (const s of all) {
    const r = resolve(s);
    assert.equal(r.symbol, s);
    assert.ok(r.type, `${s} is not a friendly symbol`);
  }
});
test('world board marks closed markets', () => {
  const now = Date.parse('2026-12-22T10:15:00Z'),
    q = (asOf, type = 'index') => ({ asOf, type });
  assert.equal(isShut(q('2026-12-21'), now), true);
  assert.equal(isShut(q('2026-12-22T10:00:00.000+0000'), now), false, 'a 15-minute delay is still trading');
  assert.equal(isShut(q('2026-12-22T15:45:02.000+0900'), now), true);
  assert.equal(isShut(undefined, now), false);
  assert.equal(when(q('2026-12-21'), now), 'close 21 Dec');
  assert.match(when(q('2026-12-22T15:45:02.000+0900'), now), /^close \d\d:\d\d$/);
  assert.match(when(q('2026-12-22T06:00:00Z', 'bond'), now), /^\d\d:\d\d$/);
  assert.equal(when(null, now), '–');
});

const boxes = (r) => r.reduce((n, t) => n + t.w * t.h, 0);
test('treemap fills the box, keeps proportions and never overlaps', () => {
  const values = [500, 340, 330, 190, 90, 80, 80, 50, 30, 10, 3, 1],
    total = values.reduce((a, b) => a + b),
    r = squarify(
      values.map((value) => ({ value })),
      10,
      20,
      600,
      350,
    );
  assert.equal(r.length, values.length);
  near(boxes(r), 600 * 350, 1e-3);
  for (const t of r) {
    near(t.w * t.h, (t.item.value / total) * 600 * 350, 1e-3);
    assert.ok(t.x >= 10 - 1e-6 && t.y >= 20 - 1e-6 && t.x + t.w <= 610 + 1e-6 && t.y + t.h <= 370 + 1e-6);
  }
  for (let i = 0; i < r.length; i++)
    for (let j = i + 1; j < r.length; j++) {
      const a = r[i],
        b = r[j];
      assert.ok(
        Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) < 1e-6 ||
          Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) < 1e-6,
        `${i} overlaps ${j}`,
      );
    }
});
test('treemap matches the worked example from the paper: 6 6 4 3 2 2 1 in 6 by 4', () => {
  const r = squarify(
    [6, 6, 4, 3, 2, 2, 1].map((value) => ({ value })),
    0,
    0,
    6,
    4,
  );
  assert.deepEqual(
    r.slice(0, 2).map((t) => [t.w, t.h]),
    [
      [3, 2],
      [3, 2],
    ],
  );
  near(r[2].w, 12 / 7);
  near(r[2].h, 7 / 3);
  near(r[3].w, 9 / 7);
});
test('treemap handles empty, zero, missing and tiny input', () => {
  assert.deepEqual(squarify([], 0, 0, 10, 10), []);
  assert.deepEqual(squarify([{ value: 1 }], 0, 0, 0, 10), []);
  assert.equal(squarify([{ value: 5 }, { value: 0 }, { value: null }, { value: NaN }], 0, 0, 10, 10).length, 1);
  const { sectors, tiles } = layout(
    [
      { sector: 'A', value: 5 },
      { sector: 'B', value: 3 },
      { sector: 'A', value: 2 },
      { sector: 'C', value: null },
    ],
    300,
    200,
  );
  assert.deepEqual(
    sectors.map((s) => s.name),
    ['A', 'B'],
  );
  assert.equal(tiles.length, 3);
  near(boxes(tiles), 300 * 200 - sectors.reduce((n, s) => n + s.w * s.head, 0), 1e-3);
  assert.ok(layout([{ sector: 'A', value: 1 }], 40, 30).sectors[0].head === 0, 'no room for a heading');
});
test('colour scale stops at 3% and tile text stays readable in both themes', () => {
  assert.equal(tone(9), 1);
  assert.equal(tone(-4), -1);
  near(tone(1.5), 0.5);
  assert.equal(tone(0), 0);
  const css = readFileSync(new URL('../public/css/base.css', import.meta.url), 'utf8');
  for (const theme of ['night', 'day']) {
    const block = css.split(new RegExp(`\\[data-theme=['"]${theme}['"]\\]`))[1].split('}')[0],
      v = (n) => rgb(new RegExp(`--${n}: (#\\w{6})`).exec(block)[1]);
    for (const end of ['up-fill', 'down-fill'])
      for (let t = 0; t <= 1; t += 0.05) {
        const bg = mix(v('mid'), v(end), t),
          c = contrast(inkOn(bg, ['text', 'hull', 'raise'].map(v)), bg);
        assert.ok(c >= 4.5, `${theme} ${end} ${t.toFixed(2)}: ${c.toFixed(2)}`);
      }
  }
});
test('arrow keys find the neighbouring tile', () => {
  const T = [
    [0, 0],
    [10, 0],
    [0, 10],
    [10, 10],
  ].map(([x, y]) => ({ x, y, w: 10, h: 10 }));
  assert.equal(nearest(T, 0, 'ArrowRight'), 1);
  assert.equal(nearest(T, 0, 'ArrowDown'), 2);
  assert.equal(nearest(T, 3, 'ArrowUp'), 1);
  assert.equal(nearest(T, 0, 'ArrowLeft'), -1);
});

const rows = [
    {
      symbol: 'A',
      sector: 'Tech',
      marketCap: 2e12,
      pe: 30,
      fwdPe: 25,
      dividendYield: null,
      beta: 1.2,
      netMargin: 40,
      changePct: 1,
      last: 99,
      yearHigh: 100,
    },
    {
      symbol: 'B',
      sector: 'Energy',
      marketCap: 1e11,
      pe: -24.8,
      fwdPe: 12,
      dividendYield: 3,
      beta: 0.4,
      netMargin: -5,
      changePct: -2,
      last: 50,
      yearHigh: 100,
    },
    {
      symbol: 'C',
      sector: 'Energy',
      marketCap: null,
      pe: 12,
      fwdPe: null,
      dividendYield: 5.1,
      beta: null,
      netMargin: 10,
      changePct: null,
      last: 101,
      yearHigh: 100,
    },
  ].map(metrics),
  hit = (f) =>
    screen(rows, f)
      .map((r) => r.symbol)
      .join('');
test('screener figures: losses have no P/E, and a new high is 0% below', () => {
  assert.equal(rows[0].cap, 2000);
  near(rows[0].below, 1);
  assert.equal(rows[1].pe, null);
  assert.equal(rows[2].below, 0);
  assert.equal(rows[2].cap, null);
  assert.equal(metrics({}).below, null);
});
test('screener limits include their ends, combine, and leave out companies without the figure', () => {
  assert.equal(hit({}), 'ABC');
  assert.equal(hit({ sector: 'Energy' }), 'BC');
  assert.equal(hit({ yield: [3, null] }), 'BC');
  assert.equal(hit({ pe: [null, 15] }), 'C');
  assert.equal(hit({ cap: [100, null] }), 'AB');
  assert.equal(hit({ below: [null, 5] }), 'AC');
  assert.equal(hit({ move: [null, -2] }), 'B');
  assert.equal(hit({ sector: 'Energy', beta: [0, 1] }), 'B');
  assert.equal(hit({ pe: [20, 10] }), '');
  assert.equal(hit({ margin: [0, 0] }), '');
});
test('screener reads typed limits and cleans what it stored', () => {
  for (const [i, o] of [
    ['1,200', 1200],
    ['3%', 3],
    ['$50', 50],
    ['-2', -2],
    ['\u22122.5', -2.5],
    ['.5', 0.5],
    ['', null],
    ['  ', null],
  ])
    assert.equal(bound(i), o, i);
  for (const bad of ['abc', '1e9', '-', '1.2.3']) assert.ok(Number.isNaN(bound(bad)), bad);
  assert.deepEqual(tidy({ sector: '', pe: [null, null], beta: [NaN, 1], junk: [1, 2], cap: 'x' }), { beta: [null, 1] });
  assert.deepEqual(tidy(null), {});
  const keys = FILTERS.map((f) => f.key);
  for (const p of PRESETS) {
    assert.ok(keys.includes(p.sort.key));
    assert.deepEqual(tidy(p.filters), p.filters, p.name);
  }
});
