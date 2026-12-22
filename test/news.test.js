import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  calendarItems,
  clean,
  linkKey,
  merge,
  newsStream,
  parseDate,
  parseFeed,
  safeUrl,
  sameHeadline,
} from '../server/routes/news.js';
import { companyNames, nameFilter, wordFilter } from '../public/js/panels/news.js';
import { byDay, countdown, hasPassed, nextUp } from '../public/js/panels/cal.js';

const fixture = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const iso = (v) => {
  const d = parseDate(v);
  return d && new Date(d.ms).toISOString();
};
const NOW = Date.parse('2026-12-22T12:00:00Z'),
  F = (id, x) => ({ id, source: id, section: 's', ...x });
const story = (title, link, time, x) => ({
  title,
  link: `https://example.com/${link}`,
  time: time && Date.parse(time),
  dateOnly: false,
  ...x,
});

test('RSS: CDATA, entities, namespaces, comments, missing fields and a cut-off end', () => {
  const items = parseFeed(fixture('news-rss.xml'));
  assert.deepEqual(
    items.map((i) => i.title),
    [
      'Harbour Tea & Co lifts outlook ‘again’',
      'Shell & Sons — café sales rise 3% &boom;',
      'Only a permalink',
      'No date at all',
      'Date from a broken clock',
      'Unclosed at the end',
    ],
  );
  assert.equal(items[0].link, 'https://example.com/a?mod=rss&id=1');
  assert.deepEqual(
    items.map((i) => i.time && new Date(i.time).toISOString()),
    [
      '2026-12-22T10:12:00.000Z',
      '2026-12-21T23:00:00.000Z',
      '2026-12-20T08:30:00.000Z',
      null,
      '2038-01-01T00:00:00.000Z',
      '2026-12-20T07:00:00.000Z',
    ],
  );
  assert.ok(!JSON.stringify(items).includes('SECRET'));
  assert.deepEqual(Object.keys(items[0]).sort(), ['dateOnly', 'link', 'time', 'title']);
});
test('Atom with a namespace prefix', () =>
  assert.deepEqual(parseFeed(fixture('news-atom.xml')), [
    {
      title: 'Lantern Bank holds its dividend',
      link: 'https://example.org/story?x=1&y=2',
      time: Date.parse('2026-12-21T23:15:30Z'),
      dateOnly: false,
    },
  ]));
test('pages that are not feeds, oversized and over-nested input are refused', () => {
  assert.throws(() => parseFeed('<!doctype html><html><body><p>Sorry</p></body></html>'), /not a feed/);
  assert.throws(() => parseFeed(''), /not a feed/);
  assert.throws(() => parseFeed(`<rss>${' '.repeat(2e6)}</rss>`), /too large/);
  assert.throws(() => parseFeed(`<rss>${'<b>'.repeat(1000)}`), /nested/);
  assert.deepEqual(parseFeed('<rss><channel></channel></rss>'), []);
});
test('hostile input finishes quickly', () => {
  const t = performance.now(),
    run = (x) => {
      try {
        parseFeed(x);
      } catch {
        /* refusing is fine */
      }
    };
  for (const unit of ['<![CDATA[', '<!--', '<a ', '<', '&#', '<item a="', '</x>', '<!DOCTYPE [', '<title>', '<item>'])
    run(`<rss><item><title>${unit.repeat(Math.floor(1.8e6 / unit.length))}`);
  assert.ok(performance.now() - t < 5000);
});
test('clean strips tags, control characters and direction overrides, and keeps a plain <', () => {
  assert.equal(clean('  A\u202e <i>b</i>\n\t&#0;c &#146;d &#xD800; 1 < 2 '), 'A b c ’d 1 < 2');
  assert.equal(clean('x'.repeat(500)).length, 400);
});
test('dates in the shapes feeds use', () => {
  for (const [i, o] of [
    ['Tue, 22 Dec 2026 10:12 GMT', '2026-12-22T10:12:00.000Z'],
    ['Mon, 21 Dec 2026 12:00:00 +0100', '2026-12-21T11:00:00.000Z'],
    ['21 Dec 26 7:05:09 EST', '2026-12-21T12:05:09.000Z'],
    ['Mon, 21 December 2026 12:00:00 PDT', '2026-12-21T19:00:00.000Z'],
    ['2026-12-21T12:00:00-05:30', '2026-12-21T17:30:00.000Z'],
    ['2026-12-21 12:00', '2026-12-21T12:00:00.000Z'],
    ['2026-12-21', '2026-12-21T00:00:00.000Z'],
    ['31 Feb 2026 10:00 GMT', null],
    ['Tue, 22 Dec 2026 25:00 GMT', null],
    ['22 Dec 2026 10:00 XYZ', null],
    ['yesterday', null],
    ['', null],
    [null, null],
  ])
    assert.equal(iso(i), o, String(i));
  assert.equal(parseDate('2026-12-21').dateOnly, true);
});
test('only plain http(s) links pass', () => {
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,x',
    '/relative',
    'ftp://example.com/x',
    'https://user:pw@example.com/',
    `https://example.com/${'a'.repeat(2000)}`,
    '',
    null,
  ])
    assert.equal(safeUrl(bad), null, String(bad).slice(0, 40));
  assert.equal(safeUrl(' http://example.com/x '), 'http://example.com/x');
});
test('same page, different tracking', () => {
  assert.equal(
    linkKey('https://www.example.com//a/b/?utm_source=x&at_medium=RSS&id=2#c'),
    linkKey('http://example.com/a/b?id=2'),
  );
  assert.notEqual(linkKey('https://example.com/go?g=1'), linkKey('https://example.com/go?g=2'));
});
test('near-identical headlines merge, different stories do not', () => {
  const same = (a, b) => {
    const out = merge(
      [{ feed: F('x'), items: [story(a, 1, '2026-12-22T10:00Z'), story(b, 2, '2026-12-22T11:00Z')] }],
      NOW,
    );
    return out.length === 1;
  };
  assert.ok(same('Lantern Bank’s shares slide after a weak update', 'Lantern Banks shares slide after a weak update'));
  assert.ok(
    same('Harbour Tea to buy rival Kettle Works in cash', 'Harbour Tea to buy rival Kettle Works in cash deal'),
  );
  assert.ok(!same('Lantern Bank cuts its rate by 25 basis points', 'Lantern Bank cuts its rate by 50 basis points'));
  assert.ok(
    !same('Lantern Bank will raise its dividend this year', 'Lantern Bank will not raise its dividend this year'),
  );
  assert.ok(
    !same(
      'Tea stocks rise after the harbour strike ends in the north',
      'Tea stocks fall after the harbour strike ends in the north',
    ),
  );
  assert.ok(!same('Oil up', 'Oil up again'));
  assert.ok(!sameHeadline(new Set(), new Set()));
});
test('merge keeps the earliest time and every feed, and undated or future items sink', () => {
  const a = F('a'),
    b = F('b', { midnightIsDate: true });
  const out = merge(
    [
      {
        feed: a,
        items: [
          story('Future story about kettles', 'f', '2026-12-25T00:00Z'),
          story('Undated story about teapots', 'u', null),
          story('Shared', 's?utm_source=a', '2026-12-22T09:00Z'),
        ],
      },
      {
        feed: b,
        items: [
          story('Shared, edited', 's', '2026-12-22T08:00Z'),
          story('Newest', 'n', '2026-12-22T11:59Z'),
          story('Speech with a date only', 'd', '2026-12-21T00:00Z'),
        ],
      },
    ],
    NOW,
  );
  assert.deepEqual(
    out.map((o) => o.title),
    ['Newest', 'Shared', 'Speech with a date only', 'Future story about kettles', 'Undated story about teapots'],
  );
  assert.deepEqual(
    out.map((o) => o.time),
    ['2026-12-22T11:59:00.000Z', '2026-12-22T08:00:00.000Z', '2026-12-21', null, null],
  );
  assert.deepEqual(out[1].feeds, ['a', 'b']);
  assert.deepEqual(Object.keys(out[0]).sort(), ['feeds', 'id', 'source', 'time', 'title', 'url']);
});
test('a recurring title weeks apart is not a duplicate', () =>
  assert.equal(
    merge(
      [
        {
          feed: F('a'),
          items: [
            story('Lantern Bank issues its policy statement', 1, '2026-12-16T19:00Z'),
            story('Lantern Bank issues its policy statement', 2, '2026-10-28T18:00Z'),
          ],
        },
      ],
      NOW,
    ).length,
    2,
  ));
test('one failing and one hanging feed do not hold up the rest', async () => {
  const feeds = [F('good'), F('bad'), F('hang'), F('old')],
    last = new Map(),
    good = { value: [story('A', 1, '2026-12-22T10:00Z')], at: NOW, stale: false };
  const load = async (f) =>
    f.id === 'good'
      ? good
      : f.id === 'old'
        ? { value: [story('B', 2, '2026-12-22T09:00Z')], at: NOW - 6e5, stale: true, error: 'down' }
        : f.id === 'bad'
          ? Promise.reject(new Error('down'))
          : new Promise(() => {});
  const r = await newsStream({ feeds, load, wait: 20, now: NOW, last });
  assert.deepEqual(
    r.items.map((i) => i.title),
    ['A', 'B'],
  );
  assert.deepEqual(
    r.feeds.map((f) => f.state),
    ['ok', 'failed', 'slow', 'failed'],
  );
  assert.equal(r.stale, false);
  assert.equal(r.asOf, new Date(NOW).toISOString());
  const late = async (f) =>
    f.id === 'bad'
      ? Promise.reject(new Error('down'))
      : new Promise((r) => {
          setTimeout(r, 60, good);
        });
  assert.deepEqual(
    (await newsStream({ feeds: [F('bad'), F('good')], load: late, wait: 5, now: NOW, last: new Map() })).items.map(
      (i) => i.title,
    ),
    ['A'],
  ); // nothing to show yet, so it waits
  await assert.rejects(
    newsStream({ feeds: [F('bad')], load, wait: 20, now: NOW, last: new Map() }),
    /None of the news feeds/,
  );
});

test('words match the start of a word, all of them, whatever the accents or quotes', () => {
  assert.ok(wordFilter('oil pri')('Prices of Oil slip'));
  assert.ok(!wordFilter('oil')('Turmoil in tea'));
  assert.ok(wordFilter("cafe harbour's")('Harbour’s café'));
  assert.ok(wordFilter('')('Anything'));
  assert.ok(wordFilter('s&p (')('S&P (index)'));
  assert.ok(!wordFilter('fed rates')('Fed speaks'));
});
test('company names from quotes', () => {
  for (const [n, s, o] of [
    ['Apple Inc', 'AAPL', ['Apple']],
    ['Alphabet Class A', 'GOOGL', ['Alphabet', 'Google']],
    ['Advanced Micro Devices, Inc.', 'AMD', ['Advanced Micro Devices', 'AMD']],
    ['JPMorgan Chase & Co', 'JPM', ['JPMorgan Chase', 'JPMorgan']],
    ['The Coca-Cola Company', 'KO', ['Coca-Cola']],
    ['Amazon.com Inc', 'AMZN', ['Amazon']],
    ['', 'X', []],
    [null, 'X', []],
  ])
    assert.deepEqual(companyNames(n, s), o, String(n));
  const target = nameFilter(['Target']);
  assert.ok(target('Target’s holiday sales'));
  assert.ok(!target('Analysts lift price target'));
  assert.ok(!target('Targeted ads'));
  assert.ok(nameFilter(['NVIDIA'])('Nvidia ships'));
  assert.ok(!nameFilter(['Apple'])('Pineapple'));
});

const ROWS = [
  {
    title: 'Tea Output m/m',
    country: 'USD',
    date: '2026-12-22T08:30:00-05:00',
    impact: 'High',
    forecast: '0.2%',
    previous: '-0.3%',
  },
  {
    title: 'Placeholder time',
    country: 'CNY',
    date: '2026-12-22T08:02:00-05:00',
    impact: 'Low',
    forecast: '',
    previous: '',
  },
  {
    title: 'Auction',
    country: 'USD',
    date: '2026-12-22T13:01:00-05:00',
    impact: 'Low',
    forecast: '',
    previous: '4.1|2.5',
  },
  {
    title: 'Bank Holiday',
    country: 'NZD',
    date: '2026-12-24T15:00:00-05:00',
    impact: 'Holiday',
    forecast: '',
    previous: '',
  },
  { title: 'Bad date', country: 'USD', date: 'soon', impact: 'High' },
  { title: null, date: '2026-12-22' },
  null,
  { title: 'Summit', country: 'All', date: '2026-12-23', impact: 'Low' },
  { title: 'Tea Output m/m', country: 'USD', date: '2026-12-22T08:30:00-05:00', impact: 'High' },
];
test('calendar rows: holidays take the date of their own country, placeholders are marked, bad rows go', () => {
  const { items, hasActual } = calendarItems(ROWS);
  assert.equal(hasActual, false);
  assert.deepEqual(
    items.map((i) => [i.title, i.time, i.day, i.unfixed]),
    [
      ['Tea Output m/m', '2026-12-22T13:30:00.000Z', null, false],
      ['Placeholder time', '2026-12-22T13:02:00.000Z', null, true],
      ['Auction', '2026-12-22T18:01:00.000Z', null, false],
      ['Bank Holiday', null, '2026-12-25', false],
      ['Summit', null, '2026-12-23', false],
    ],
  );
  assert.equal(items[1].forecast, null);
  assert.equal(items[4].currency, 'ALL');
  assert.equal(calendarItems([{ ...ROWS[0], actual: '0.4%' }]).hasActual, true);
  assert.throws(() => calendarItems({}), /unexpected/);
});
test('next release, what has passed, and countdown wording', () => {
  const { items } = calendarItems(ROWS),
    at = Date.parse('2026-12-22T13:00:00Z');
  assert.deepEqual(
    nextUp(items, at).items.map((i) => i.title),
    ['Tea Output m/m'],
  );
  assert.equal(nextUp(items, Date.parse('2026-12-23T00:00Z')), null);
  assert.equal(hasPassed(items[0], at), false);
  assert.equal(hasPassed(items[0], at + 18e5), true);
  assert.equal(hasPassed(items[3], Date.parse('2026-12-25T10:59Z')), false);
  assert.equal(hasPassed(items[3], Date.parse('2026-12-25T11:01Z')), true); // midnight in Auckland
  assert.deepEqual([90061e3, 13920e3, 725e3, 40e3, -5].map(countdown), [
    '1 d 1 h',
    '3 h 52 min',
    '12 min 05 s',
    '40 s',
    '0 s',
  ]);
  assert.equal(byDay(items).length >= 3, true);
});
