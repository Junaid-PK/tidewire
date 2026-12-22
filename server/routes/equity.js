// Company financials and filings from the SEC's public data API (data.sec.gov).
import { ApiError, cached, getJSON } from '../lib/upstream.js';
import { CIKS, PRIOR, cikFor } from '../lib/ciks.js';
import { getQuotes } from './market.js';

const DAY = 86400e3,
  ms = (d) => Date.parse(d),
  iso = (t) => new Date(t).toISOString().slice(0, 10);
const near = (a, b, tol) => Math.abs(ms(a) - ms(b)) <= tol * DAY;
const span = (r) => (r.start ? Math.round((ms(r.end) - ms(r.start)) / DAY) + 1 : 0);
const nextDay = (d) => iso(ms(d) + DAY);

// Companies change tags over the years and some tag the same total twice. First in the list wins for a given period.
const TAGS = {
  revenue: [
    'RevenuesNetOfInterestExpense',
    'Revenues',
    'RevenueFromContractWithCustomerExcludingAssessedTax',
    'RevenueFromContractWithCustomerIncludingAssessedTax',
    'SalesRevenueNet',
    'SalesRevenueGoodsNet',
    'RegulatedAndUnregulatedOperatingRevenue',
  ],
  interestNet: ['InterestIncomeExpenseNet'],
  otherIncome: ['NoninterestIncome'],
  gross: ['GrossProfit'],
  cost: ['CostOfRevenue', 'CostOfGoodsAndServicesSold', 'CostOfGoodsSold'],
  operating: ['OperatingIncomeLoss'],
  net: ['NetIncomeLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic', 'ProfitLoss'],
  eps: [
    'EarningsPerShareDiluted',
    'EarningsPerShareBasicAndDiluted',
    'IncomeLossFromContinuingOperationsPerDilutedShare',
  ],
  ocf: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
  capex: [
    'PaymentsToAcquirePropertyPlantAndEquipment',
    'PaymentsToAcquireProductiveAssets',
    'PaymentsToAcquireOtherPropertyPlantAndEquipment',
    'PaymentsForCapitalImprovements',
    'PaymentsToAcquireOtherProductiveAssets',
  ],
  cash: [
    'CashAndCashEquivalentsAtCarryingValue',
    'CashAndDueFromBanks',
    'Cash',
    'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
  ],
  bankDeposits: ['InterestBearingDepositsInBanks'],
  assets: ['Assets'],
  equity: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
  debtLong: [
    'LongTermDebtNoncurrent',
    'LongTermDebtAndCapitalLeaseObligations',
    'UnsecuredLongTermDebt',
    'LongTermNotesPayable',
    'SeniorLongTermNotes',
    'ConvertibleLongTermNotesPayable',
    'ConvertibleDebtNoncurrent',
  ],
  debtLongNow: [
    'LongTermDebtCurrent',
    'LongTermDebtAndCapitalLeaseObligationsCurrent',
    'ConvertibleNotesPayableCurrent',
    'ConvertibleDebtCurrent',
  ],
  debtNow: ['DebtCurrent'],
  debtShort: ['ShortTermBorrowings', 'CommercialPaper', 'OtherShortTermBorrowings'],
  debtAll: ['LongTermDebt', 'LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities'],
  debtTotal: ['DebtLongtermAndShorttermCombinedAmount'],
};
const CORE = [...TAGS.net, ...TAGS.revenue, ...TAGS.ocf, ...TAGS.eps];
const KEEP = new Set(Object.values(TAGS).flat());
// Insurers and oil producers tag only part of their costs as "goods sold", so revenue minus that is not a gross profit.
const PART_COST = ['PolicyholderBenefitsAndClaimsIncurredNet', 'ExplorationExpense'];
const ANNUAL = /^(10-K|20-F|40-F)/;
// Proxy statements repeat net income rounded to the nearest hundred million, so only reports with full statements count.
const REPORTS = /^(10-K|10-Q|20-F|40-F|8-K|6-K)/;

/** Cut a companyfacts response down to what the table needs: { name, currency, gaap, ifrs, facts: { tag: [row] } }. Rows are oldest filing first. */
export function trimFacts(raw) {
  const g = raw?.facts?.['us-gaap'] ?? {},
    units = Object.entries(g.Assets?.units ?? g.NetIncomeLoss?.units ?? {});
  // Foreign filers add a US dollar convenience column to the latest year, so the currency with the longest record is the real one.
  const currency = units.sort((a, b) => b[1].length - a[1].length)[0]?.[0] ?? 'USD',
    facts = {};
  for (const [tag, x] of Object.entries(g)) {
    if (!KEEP.has(tag)) continue;
    const rows = x.units[TAGS.eps.includes(tag) ? `${currency}/shares` : currency];
    if (!rows?.length) continue;
    facts[tag] = rows
      .filter((r) => REPORTS.test(r.form))
      .map(({ start, end, val, accn, fy, fp, form, filed }) => ({
        start,
        end,
        val,
        accn,
        fy,
        fp,
        form,
        filed,
        cik: raw.cik,
      }))
      .sort((a, b) => (a.filed < b.filed ? -1 : a.filed > b.filed ? 1 : 0));
  }
  if (PART_COST.some((t) => g[t])) delete facts.CostOfGoodsAndServicesSold;
  return {
    cik: raw.cik,
    name: raw.entityName,
    currency,
    gaap: Object.keys(facts).length > 0,
    ifrs: !!raw?.facts?.['ifrs-full'],
    facts,
  };
}
export function mergeFacts(now, before) {
  const facts = {};
  for (const t of new Set([...Object.keys(now.facts), ...Object.keys(before.facts)]))
    facts[t] = [...(before.facts[t] ?? []), ...(now.facts[t] ?? [])].sort((a, b) =>
      a.filed < b.filed ? -1 : a.filed > b.filed ? 1 : 0,
    );
  return { ...now, facts };
}

/** Work out fiscal years and quarters from the filings themselves, because fiscal years end in any month and can have 52 or 53 weeks. */
export function fiscalPeriods(facts) {
  const rows = CORE.flatMap((t) => facts[t] ?? []),
    filings = new Map();
  for (const r of rows) {
    const f = filings.get(r.accn);
    if (!f) filings.set(r.accn, { accn: r.accn, form: r.form, filed: r.filed, fy: r.fy, cik: r.cik, end: r.end });
    else if (r.end > f.end) f.end = r.end;
  }
  const list = [...filings.values()].sort((a, b) => (a.filed < b.filed ? -1 : 1));
  const own = (end, annual) => {
    const m = list.filter((f) => near(f.end, end, 4) && (annual ? ANNUAL.test(f.form) : /^10-Q/.test(f.form)));
    return m.find((f) => !f.form.endsWith('/A')) ?? m[0] ?? null;
  };

  // Fiscal years: the year each annual report is about, then earlier years it compares with, each one year before the next.
  const spans = rows
      .filter((r) => ANNUAL.test(r.form) && span(r) >= 350 && span(r) <= 380)
      .sort((a, b) => (a.end < b.end ? 1 : a.end > b.end ? -1 : 0)),
    years = [];
  for (const r of spans) {
    if (years.some((y) => near(y.end, r.end, 10))) continue;
    const next = years.at(-1),
      filing = own(r.end, true);
    if (filing || (next && Math.abs((ms(next.end) - ms(r.end)) / DAY - 365) <= 10))
      years.push({ start: r.start, end: r.end, filing });
  }
  years.reverse();
  // The company's own name for the year: "fiscal 2026" may end in January 2026 or January 2027. A single filing can be mislabelled, so take the usual gap.
  const calendar = (end) => new Date(ms(end) - 15 * DAY).getUTCFullYear(),
    votes = new Map();
  for (const y of years.slice(-6))
    if (y.filing?.fy) {
      const k = y.filing.fy - calendar(y.end);
      votes.set(k, (votes.get(k) ?? 0) + 1);
    }
  const gap = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  for (const y of years) {
    y.fy = calendar(y.end) + gap;
    y.label = `FY${y.fy}`;
  }

  const last = years.at(-1),
    quarters = [];
  const ends = [
    ...new Set([
      ...list.filter((f) => /^10-Q/.test(f.form)).map((f) => f.end),
      ...rows.filter((r) => /^10-Q/.test(r.form) && span(r) >= 75 && span(r) <= 125).map((r) => r.end),
    ]),
  ].sort();
  const frames = last
    ? [...years, { start: nextDay(last.end), end: iso(ms(last.end) + 372 * DAY), fy: last.fy + 1, open: true }]
    : [];
  for (const y of frames) {
    const got = [];
    const put = (end, n, annual) => {
      if (!got.some((q) => q.n === n))
        got.push({ yearStart: y.start, end, n, fy: y.fy, label: `Q${n} FY${y.fy}`, filing: own(end, annual) });
    };
    for (const e of ends)
      if (e > y.start && ms(e) < ms(y.end) - 20 * DAY)
        put(e, Math.min(3, Math.max(1, Math.round((ms(e) - ms(y.start)) / DAY / 91.3))), false);
    if (!y.open) put(y.end, 4, true);
    for (const q of got) {
      q.prev = got.find((x) => x.n === q.n - 1)?.end ?? null;
      quarters.push(q);
    }
  }
  const newest = list.filter((f) => ANNUAL.test(f.form) || /^10-Q/.test(f.form)).at(-1);
  return { years, quarters, newest: newest ? { form: newest.form, filed: newest.filed } : null };
}

const has = (c) => c?.v != null;
const cell = (r, extra) => ({ v: r.val, tag: r.tag, form: r.form, filed: r.filed, ...extra });
const withTag = (rows, tag) => rows.map((r) => ({ ...r, tag }));
/** Latest filing wins. If the first filing said something else, keep that as `was`. */
const latest = (rows) => {
  const z = rows.at(-1);
  return z ? cell(z, rows[0].val !== z.val ? { was: rows[0].val } : null) : null;
};
/** Can the short span be taken from the long one? After a spin-off a company recasts its past, and a year on the new basis minus nine
 *  months on the old one is a wrong quarter. How far a report moved a figure shows which basis it is on: compare with what was first
 *  reported for that span or, when this is the first report, how far it moved the year-earlier figure that it repeats. */
export function sameBooks(rows, long, short) {
  const at = (r, back) =>
    rows.filter(
      (x) =>
        x.start &&
        Math.abs((ms(r.end) - ms(x.end)) / DAY - back) <= (back ? 10 : 4) &&
        Math.abs(span(x) - span(r)) <= 10,
    );
  const first = (r) => (at(r, 0)[0]?.accn ?? r.accn) === r.accn;
  const recast = (r) => {
    const before = at(r, 365),
      [now, was] = first(r) ? [before.findLast((x) => x.accn === r.accn), before[0]] : [r, at(r, 0)[0]];
    const by = now && was.val && was.accn !== now.accn ? now.val / was.val - 1 : 0;
    return Math.abs(by) > 0.005 ? by : 0;
  };
  const a = recast(long),
    b = recast(short);
  // A first report whose comparison moved, while the full year's did not, only caught up with a change the last annual report already had.
  return a ? b !== 0 && Math.abs(a - b) <= 0.1 : b === 0 || first(short);
}
const HOW = {
  2: 'First six months minus first quarter',
  3: 'First nine months minus first six months',
  4: 'Full year minus first nine months',
};
const MIXED =
  'Left out: the two reports needed to work this quarter out are not on the same basis (figures recast, stock split, or a line defined differently)';
/** Rows filed for exactly this year or quarter */
const exact = (facts, tag, p) =>
  (facts[tag] ?? []).filter(
    (r) =>
      r.start && near(r.end, p.end, 4) && (p.n ? span(r) >= 75 && span(r) <= 125 : span(r) >= 350 && span(r) <= 380),
  );

/** An amount earned or spent over a period: as filed for that exact period, else the difference of two year-to-date amounts. */
export function flow(facts, tags, p, { ok = () => true } = {}) {
  const toDate = (t, end) =>
    withTag(
      (facts[t] ?? []).filter((r) => r.start && near(r.start, p.yearStart, 7) && near(r.end, end, 4)),
      t,
    );
  const minus = (long, short) => {
    // Match each short span, newest first, with the first long one filed after it, so both come from the same set of books.
    const pairs = short
      .map((b) => [long.find((a) => a.filed >= b.filed), b])
      .filter(([a]) => a)
      .reverse();
    if (!pairs.length) return null;
    const m = pairs.find(([a, b]) => ok(a, b) && (a.tag !== b.tag || sameBooks(facts[a.tag], a, b)));
    return m ? cell(m[0], { v: +(m[0].val - m[1].val).toFixed(4), how: HOW[p.n] }) : { v: null, how: MIXED };
  };
  const less = p.n > 1 && p.prev;
  for (const t of tags) {
    const c = latest(withTag(exact(facts, t, p), t)) ?? (less ? minus(toDate(t, p.end), toDate(t, p.prev)) : null);
    if (c) return c;
  }
  const first = (end) => tags.map((t) => toDate(t, end)).find((x) => x.length) ?? []; // the tag changed during the year
  return less && tags.length > 1 ? minus(first(p.end), first(p.prev)) : null;
}
/** Change in percent on a year earlier. Uses a filing that shows both periods when there is one, so a recast does not look like growth. */
export function growth(facts, p, q, now, then) {
  if (!has(now) || !has(then)) return null;
  let a = now.v,
    b = then.v;
  if (!now.how) {
    const old = exact(facts, now.tag, q),
      x = exact(facts, now.tag, p).findLast((r) => old.some((o) => o.accn === r.accn));
    if (x) {
      a = x.val;
      b = old.findLast((o) => o.accn === x.accn).val;
    }
  }
  return b > 0 ? { v: (a / b - 1) * 100 } : null;
}
/** A balance on a date */
export function balance(facts, tags, p) {
  for (const t of tags) {
    const c = latest(
      withTag(
        (facts[t] ?? []).filter((r) => !r.start && near(r.end, p.end, 4)),
        t,
      ),
    );
    if (c) return c;
  }
  return null;
}
/** One line over many periods. Similar tags can differ in scope, so the first tag that covers most periods leads and the others only fill its gaps. */
export function line(read, facts, tags, ps, opts) {
  const lead = tags.find((t) => ps.filter((p) => has(read(facts, [t], p, opts))).length >= ps.length * 0.6);
  const order = lead ? [lead, ...tags.filter((t) => t !== lead)] : tags;
  return ps.map((p) => read(facts, order, p, opts));
}
const sum = (parts, how) => {
  const a = parts.filter(has);
  return a.length
    ? {
        v: a.reduce((s, c) => s + c.v, 0),
        tag: a.map((c) => c.tag).join(' + '),
        form: a[0].form,
        filed: a
          .map((c) => c.filed)
          .sort()
          .at(-1),
        how,
      }
    : null;
};
function totalDebt(facts, ps) {
  const b = Object.fromEntries(
    ['debtLong', 'debtLongNow', 'debtNow', 'debtShort', 'debtAll', 'debtTotal'].map((k) => [
      k,
      line(balance, facts, TAGS[k], ps),
    ]),
  );
  return ps.map((_, i) => {
    if (b.debtLong[i])
      return sum(
        [b.debtLong[i], ...(b.debtNow[i] ? [b.debtNow[i]] : [b.debtLongNow[i], b.debtShort[i]])],
        'Long-term debt plus amounts due within a year',
      );
    return b.debtAll[i]
      ? sum([b.debtAll[i], b.debtShort[i]], 'Long-term debt plus short-term borrowings')
      : b.debtTotal[i];
  });
}

const ROWS = [
  ['revenue', 'Revenue', 'income', 'money'],
  ['gross', 'Gross profit', 'income', 'money'],
  ['operating', 'Operating income', 'income', 'money'],
  [
    'net',
    'Net income',
    'income',
    'money',
    'The shareholders’ part, where the company separates it from minority owners',
  ],
  ['eps', 'Diluted EPS, as reported', 'income', 'share'],
  ['ocf', 'Cash from operations', 'cash', 'money'],
  ['capex', 'Capital spending', 'cash', 'money'],
  ['fcf', 'Free cash flow', 'cash', 'money', 'Cash from operations minus capital spending'],
  ['cash', 'Cash and equivalents', 'balance', 'money'],
  ['assets', 'Total assets', 'balance', 'money'],
  [
    'debt',
    'Total debt',
    'balance',
    'money',
    'Long-term debt plus short-term borrowings, added up from the lines the company files',
  ],
  ['equity', 'Shareholders’ equity', 'balance', 'money'],
  ['grossPct', 'Gross margin', 'ratio', 'pct', 'Gross profit divided by revenue from the same filing'],
  ['operatingPct', 'Operating margin', 'ratio', 'pct', 'Operating income divided by revenue from the same filing'],
  ['netPct', 'Net margin', 'ratio', 'pct', 'Net income divided by revenue from the same filing'],
  [
    'revenueUp',
    'Revenue growth',
    'ratio',
    'growth',
    'Against the same period a year earlier, both taken from one filing where possible',
  ],
  [
    'netUp',
    'Net income growth',
    'ratio',
    'growth',
    'Against the same period a year earlier, both taken from one filing where possible. Left out when the earlier figure is a loss.',
  ],
];

/** Trimmed facts -> { periods, rows, missing, breaks } for the FIN table, oldest period first */
export function buildFinancials({ facts }, freq = 'annual') {
  const { years, quarters, newest } = fiscalPeriods(facts),
    want = freq === 'quarterly' ? 12 : 8,
    lag = freq === 'quarterly' ? 4 : 1;
  const ps = (freq === 'quarterly' ? quarters : years).slice(-(want + lag));
  // Per-share amounts can only be subtracted when both use the same share count basis, which a stock split changes.
  const shares = (r) => {
    const n = (facts.NetIncomeLoss ?? [])
      .filter((x) => x.accn === r.accn && x.start === r.start && x.end === r.end)
      .at(-1);
    return n && r.val ? n.val / r.val : null;
  };
  const ok = (a, b) => {
    const x = shares(a),
      y = shares(b);
    return !x || !y || (x / y < 1.35 && y / x < 1.35);
  };
  const grows = (a, b) => a.val >= b.val,
    rules = { eps: { ok }, revenue: { ok: grows }, cost: { ok: grows }, capex: { ok: grows } }; // sales and spending to date cannot shrink
  const L = Object.fromEntries(
    ['revenue', 'interestNet', 'otherIncome', 'gross', 'cost', 'operating', 'net', 'eps', 'ocf', 'capex'].map((k) => [
      k,
      line(flow, facts, TAGS[k], ps, rules[k]),
    ]),
  );
  for (const k of ['cash', 'bankDeposits', 'assets', 'equity']) L[k] = line(balance, facts, TAGS[k], ps);
  L.debt = totalDebt(facts, ps);
  const cols = ps.map((p, i) => {
    const c = Object.fromEntries(Object.keys(L).map((k) => [k, L[k][i]]));
    if (!c.revenue && c.interestNet && c.otherIncome)
      c.revenue = sum([c.interestNet, c.otherIncome], 'Net interest income plus other income');
    const newer =
      has(c.gross) &&
      has(c.revenue) &&
      has(c.cost) &&
      c.gross.filed < c.revenue.filed &&
      c.cost.filed === c.revenue.filed; // only sales and costs were recast
    if ((!c.gross || newer) && has(c.revenue) && has(c.cost))
      c.gross = {
        ...c.cost,
        v: c.revenue.v - c.cost.v,
        was: undefined,
        tag: `${c.revenue.tag} - ${c.cost.tag}`,
        how: 'Revenue minus cost of revenue',
      };
    if (c.cash?.tag === 'CashAndDueFromBanks')
      c.cash = has(c.bankDeposits)
        ? sum(
            [c.cash, c.bankDeposits],
            'Cash and due from banks plus interest-bearing deposits at other banks, central banks included',
          )
        : { ...c.cash, how: 'Cash and due from banks only. Deposits held at central banks are not in this figure' };
    c.fcf = has(c.ocf) && has(c.capex) ? { v: c.ocf.v - c.capex.v } : null;
    if (has(c.eps) && c.eps.how) c.eps.how += '. Approximate, because the share count changes during the year';
    // Margins divide by the revenue printed in the same filing, so a recast of one line does not distort them.
    const share = (a) => {
      const same =
          has(a) && !a.how && c.revenue
            ? exact(facts, c.revenue.tag ?? '', p).findLast((r) => r.filed === a.filed)?.val
            : null,
        by = same ?? c.revenue?.v;
      return has(a) && by > 0 ? { v: (a.v / by) * 100 } : null;
    };
    c.grossPct = share(c.gross);
    c.operatingPct = share(c.operating);
    c.netPct = share(c.net);
    return c;
  });
  ps.forEach((p, i) => {
    const j = ps.findIndex((x) => Math.abs((ms(p.end) - ms(x.end)) / DAY - 365) <= 14);
    for (const k of ['revenue', 'net'])
      cols[i][`${k}Up`] = j < 0 ? null : growth(facts, p, ps[j], cols[i][k], cols[j][k]);
  });
  const from = Math.max(0, ps.length - want),
    shown = ps.slice(from),
    rows = [],
    missing = [];
  for (const [key, label, group, unit, how] of ROWS) {
    const cells = cols.slice(from).map((c) => c[key] ?? null);
    if (cells.slice(-Math.ceil(cells.length / 2)).some(has)) rows.push({ key, label, group, unit, how, cells });
    else if (group !== 'ratio') missing.push(label.replace(', as reported', ''));
  }
  // A stock split shows twice: a later filing restates EPS by some factor, and the share count behind EPS jumps by the same factor between two columns.
  const breaks = [],
    factors = cols
      .map((c) => c.eps)
      .filter((e) => e?.was && e.v)
      .map((e) => e.was / e.v)
      .filter((r) => r > 1.9 || (r > 0 && r < 0.53))
      .flatMap((r) => [r, 1 / r]);
  const count = (c) => (has(c.net) && Math.abs(c.eps?.v) >= 0.1 ? c.net.v / c.eps.v : null);
  for (let i = from, last = null; i < cols.length; i++) {
    const n = count(cols[i]);
    if (!(n > 0)) continue;
    const r = last ? n / last.n : 1;
    const off = (x) => Math.abs(Math.log(r / x)),
      by = factors.filter((x) => off(x) < 0.3).sort((a, b) => off(a) - off(b))[0];
    if (by) breaks.push({ from: ps[last.i].label, to: ps[i].label, ratio: by });
    last = { n, i };
  }
  const periods = shown.map((p) => {
    // A year before the company's first report here appears only as a comparison, so link the report that shows it.
    const f = p.filing ?? CORE.flatMap((t) => exact(facts, t, p)).sort((a, b) => (a.filed < b.filed ? -1 : 1))[0];
    return {
      label: p.label,
      end: p.end,
      form: f?.form ?? null,
      filed: f?.filed ?? null,
      url: f ? filingUrl(f.cik, f.accn) : null,
      ...(p.filing ? {} : { comparison: true }),
    };
  });
  return { periods, rows, missing, breaks, newest };
}
const filingUrl = (cik, accn, doc) =>
  `https://www.sec.gov/Archives/edgar/data/${cik}/${accn.replaceAll('-', '')}/${doc || `${accn}-index.htm`}`;

// ---------- which company ----------
const KIND = {
  etf: 'a fund',
  index: 'an index',
  bond: 'a bond yield',
  future: 'a futures contract',
  fx: 'a currency pair',
  crypto: 'a crypto asset',
};
async function company(query) {
  const symbol = String(query.symbol ?? '')
      .trim()
      .toUpperCase(),
    typed = String(query.cik ?? '').trim();
  if (typed) {
    if (!/^\d{1,10}$/.test(typed) || !+typed) throw new ApiError(400, 'A CIK is a number of up to 10 digits.', 'cik');
    return { symbol, cik: +typed, typed: true };
  }
  if (!/^[A-Z0-9.@=\-/^]{1,24}$/.test(symbol)) throw new ApiError(400, 'Not a valid symbol', 'symbol');
  const cik = cikFor(symbol);
  if (cik) return { symbol, cik };
  const kind = KIND[(await getQuotes([symbol]).catch(() => []))[0]?.type];
  if (kind) throw new ApiError(404, `${symbol} is ${kind}, so it has no company filings.`, 'notcompany');
  throw new ApiError(
    404,
    `Company filings are available for a list of ${Math.floor(Object.keys(CIKS).length / 10) * 10} large US companies, and ${symbol} is not on it. If you know its SEC company number (CIK), enter it here.`,
    'nocik',
  );
}
const pad = (cik) => String(cik).padStart(10, '0'),
  WEEK = 7 * 86400e3;

async function loadFacts(cik) {
  const get = async (c) =>
    trimFacts(
      await getJSON(`https://data.sec.gov/api/xbrl/companyfacts/CIK${pad(c)}.json`, { timeout: 45000, maxBytes: 60e6 }),
    );
  const now = await get(cik);
  return PRIOR[cik] ? mergeFacts(now, await get(PRIOR[cik])) : now;
}
async function fin({ query }) {
  const freq = query.freq || 'annual';
  if (!['annual', 'quarterly'].includes(freq)) throw new ApiError(400, 'Choose annual or quarterly', 'freq');
  const co = await company(query);
  let c;
  try {
    c = await cached(`sec:facts:${co.cik}`, 12 * 3600e3, () => loadFacts(co.cik), { staleMs: WEEK });
  } catch (e) {
    if (e.status === 404)
      throw new ApiError(
        404,
        `The SEC has no financial statement data under CIK ${co.cik}. Funds, trusts and people file other forms.`,
        'nofacts',
      );
    throw e;
  }
  const t = c.value,
    out = buildFinancials(t, freq);
  if (!out.periods.length)
    throw new ApiError(
      404,
      t.ifrs
        ? `${t.name} reports under IFRS, the international accounting rules. This table covers companies that report under US rules.`
        : freq === 'quarterly' && t.gaap
          ? `${t.name} has no quarterly statements in the SEC data. Try annual.`
          : `The SEC has no company financial statements for ${t.name || `CIK ${co.cik}`}. Funds and trusts file other forms.`,
      t.ifrs ? 'ifrs' : 'nodata',
    );
  return {
    symbol: co.symbol,
    cik: co.cik,
    name: t.name,
    currency: t.currency,
    freq,
    ...out,
    source: 'SEC company facts',
    asOf: new Date(c.at).toISOString(),
    stale: c.stale,
  };
}

// ---------- filings ----------
export const FORMS = {
  '10-K': 'Annual report',
  '10-K405': 'Annual report',
  '10-KT': 'Annual report for a changed fiscal year',
  '20-F': 'Annual report of a foreign company',
  '40-F': 'Annual report of a Canadian company',
  ARS: 'Annual report to shareholders',
  '11-K': 'Annual report of an employee share plan',
  '10-Q': 'Quarterly report',
  '10-QT': 'Quarterly report for a changed fiscal year',
  '8-K': 'Current report',
  '8-K12B': 'Current report by a successor company',
  '6-K': 'Report of a foreign company',
  'NT 10-K': 'Late notice for an annual report',
  'NT 10-Q': 'Late notice for a quarterly report',
  3: 'Insider’s first ownership report',
  4: 'Insider trade or grant',
  5: 'Insider’s yearly ownership report',
  144: 'Notice of a planned insider sale',
  'DEF 14A': 'Proxy statement for a shareholder meeting',
  'PRE 14A': 'Draft proxy statement',
  DEFA14A: 'Extra proxy material',
  PX14A6G: 'Shareholder’s appeal to other shareholders',
  PX14A6N: 'Shareholder’s appeal to other shareholders',
  'SC 13G': 'Holder of over 5%, passive',
  'SCHEDULE 13G': 'Holder of over 5%, passive',
  'SC 13D': 'Holder of over 5%, active',
  'SCHEDULE 13D': 'Holder of over 5%, active',
  '13F-HR': 'Institution’s stock holdings',
  SD: 'Conflict minerals report',
  'S-1': 'Registration of a share offering',
  'S-3': 'Registration of future offerings',
  'S-3ASR': 'Registration of future offerings',
  'S-4': 'Registration for a merger or exchange',
  'S-8': 'Registration of employee shares',
  'S-8 POS': 'Change to an employee share registration',
  POSASR: 'Change to a registration',
  EFFECT: 'Registration takes effect',
  '424B2': 'Prospectus for a securities offering',
  '424B3': 'Prospectus for a securities offering',
  '424B4': 'Prospectus for a securities offering',
  '424B5': 'Prospectus for a securities offering',
  '424B7': 'Prospectus for a securities offering',
  '424B8': 'Prospectus for a securities offering',
  FWP: 'Offering terms or marketing',
  '8-A12B': 'Registration of a listed security',
  '25-NSE': 'A security leaves the exchange',
  25: 'A security leaves the exchange',
  CERT: 'Exchange approves a listing',
  CERTNYS: 'Exchange approves a listing',
  CORRESP: 'Letter to SEC staff',
  UPLOAD: 'Letter from SEC staff',
  'NO ACT': 'SEC staff no-action letter',
  IRANNOTICE: 'Notice about dealings with Iran',
  '15-12B': 'End of registration',
  '15-12G': 'End of registration',
};
const ITEMS = {
  1.01: 'new agreement',
  1.02: 'agreement ended',
  1.03: 'bankruptcy',
  1.05: 'cybersecurity incident',
  2.01: 'deal completed',
  2.02: 'results',
  2.03: 'new debt',
  2.04: 'debt called early',
  2.05: 'restructuring',
  2.06: 'impairment',
  3.01: 'listing change',
  3.02: 'private share sale',
  3.03: 'change to holders’ rights',
  4.01: 'new auditor',
  4.02: 'past accounts not reliable',
  5.01: 'change of control',
  5.02: 'directors or officers',
  5.03: 'bylaws or fiscal year',
  5.07: 'shareholder vote',
  7.01: 'investor information',
  8.01: 'other news',
};
export function describe(form, items = '') {
  const amended = form.endsWith('/A'),
    base = amended ? form.slice(0, -2) : form,
    what = FORMS[base] ?? 'Other filing';
  const about = /^8-K/.test(base)
    ? items
        .split(',')
        .map((i) => ITEMS[+i])
        .filter(Boolean)
    : [];
  return `${what}${about.length ? `: ${about.join(', ')}` : ''}${amended ? ' (amended)' : ''}`;
}
export const TYPES = {
  annual: /^(10-K|20-F|40-F)/,
  quarterly: /^10-Q/,
  current: /^(8-K|6-K)/,
  insider: /^(3|4|5|144)(\/A)?$/,
  all: /./,
};
const LIMIT = 300;
/** submissions responses (newest registrant first) -> { name, tickers, since, types: { annual: { total, items } } } */
export function trimFilings(raws) {
  const all = raws
    .flatMap((raw) => {
      const r = raw.filings.recent;
      return r.form.map((form, i) => ({
        form,
        what: describe(form, r.items[i]),
        filed: r.filingDate[i],
        at: r.acceptanceDateTime[i],
        period: r.reportDate[i] || null,
        url: filingUrl(+raw.cik, r.accessionNumber[i], r.primaryDocument[i]),
        id: `${raw.cik}:${r.accessionNumber[i]}`,
      }));
    })
    .sort((a, b) => (a.at < b.at ? 1 : -1));
  const seen = new Set(),
    list = all.filter((f) => {
      const k = f.id.split(':')[1];
      return !seen.has(k) && seen.add(k);
    });
  const types = {};
  for (const [k, re] of Object.entries(TYPES)) {
    const m = list.filter((f) => re.test(f.form));
    types[k] = { total: m.length, items: m.slice(0, LIMIT) };
  }
  return { name: raws[0].name, tickers: raws[0].tickers ?? [], since: list.at(-1)?.filed ?? null, types };
}
async function filings({ query }) {
  const type = query.type || 'all';
  if (!Object.hasOwn(TYPES, type))
    throw new ApiError(400, `Type must be one of ${Object.keys(TYPES).join(', ')}`, 'type');
  const co = await company(query),
    get = (c) => getJSON(`https://data.sec.gov/submissions/CIK${pad(c)}.json`, { timeout: 30000, maxBytes: 40e6 });
  let c;
  try {
    c = await cached(
      `sec:subs:${co.cik}`,
      10 * 60e3,
      async () => trimFilings(await Promise.all([co.cik, PRIOR[co.cik]].filter(Boolean).map(get))),
      { staleMs: WEEK },
    );
  } catch (e) {
    if (e.status === 404) throw new ApiError(404, `The SEC has no filer with CIK ${co.cik}.`, 'nofiler');
    throw e;
  }
  const { types, ...v } = c.value;
  return {
    symbol: co.symbol,
    cik: co.cik,
    ...v,
    type,
    counts: Object.fromEntries(Object.entries(types).map(([k, t]) => [k, t.total])),
    items: types[type].items,
    more: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${pad(co.cik)}&type=&dateb=&owner=include&count=40`,
    source: 'SEC EDGAR',
    asOf: new Date(c.at).toISOString(),
    stale: c.stale,
  };
}

export default [
  { path: '/api/fin', handler: fin },
  { path: '/api/filings', handler: filings },
];
