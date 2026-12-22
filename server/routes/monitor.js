import { ApiError, cached } from '../lib/upstream.js';
import { getQuotes } from './market.js';

// A fixed list of large US-listed companies, one share class each. Sectors are Tidewire's own classification
// into the 11 standard groups. Every symbol was checked against the quote feed on 22 Dec 2026.
const LIST = {
  Technology:
    'AAPL Apple|MSFT Microsoft|NVDA Nvidia|AVGO Broadcom|MU Micron|AMD AMD|CSCO Cisco|PLTR Palantir|PANW Palo Alto Networks|ORCL Oracle|INTC Intel|ANET Arista Networks|TXN Texas Instruments|IBM IBM|CRWD CrowdStrike|AMAT Applied Materials|LRCX Lam Research|DELL Dell|APH Amphenol|KLAC KLA|ADI Analog Devices|QCOM Qualcomm|FTNT Fortinet|CRM Salesforce|NOW ServiceNow|ADBE Adobe|INTU Intuit',
  Communication:
    'GOOGL Alphabet|META Meta Platforms|NFLX Netflix|DIS Walt Disney|VZ Verizon|TMUS T-Mobile US|T AT&T|CMCSA Comcast',
  'Consumer discretionary':
    'AMZN Amazon|TSLA Tesla|HD Home Depot|MCD McDonald’s|TJX TJX Companies|LOW Lowe’s|SBUX Starbucks|BKNG Booking Holdings|GM General Motors|NKE Nike',
  'Consumer staples':
    'WMT Walmart|COST Costco|PG Procter & Gamble|KO Coca-Cola|PM Philip Morris International|PEP PepsiCo|MO Altria|MDLZ Mondelez|CL Colgate-Palmolive',
  'Health care':
    'LLY Eli Lilly|JNJ Johnson & Johnson|ABBV AbbVie|MRK Merck|UNH UnitedHealth|TMO Thermo Fisher|AMGN Amgen|GILD Gilead|ABT Abbott|DHR Danaher|ISRG Intuitive Surgical|PFE Pfizer|VRTX Vertex|MCK McKesson|BMY Bristol Myers Squibb|CVS CVS Health',
  Financials:
    'BRK.B Berkshire Hathaway|JPM JPMorgan Chase|V Visa|MA Mastercard|BAC Bank of America|MS Morgan Stanley|GS Goldman Sachs|WFC Wells Fargo|AXP American Express|C Citigroup|BLK BlackRock|SCHW Charles Schwab|BX Blackstone|CB Chubb|SPGI S&P Global',
  Industrials:
    'SPCX SpaceX|GE GE Aerospace|RTX RTX|CAT Caterpillar|GEV GE Vernova|DE Deere|UNP Union Pacific|LMT Lockheed Martin|ETN Eaton|BA Boeing|UBER Uber|UPS UPS|HON Honeywell',
  Energy: 'XOM ExxonMobil|CVX Chevron|COP ConocoPhillips|VLO Valero|MPC Marathon Petroleum|WMB Williams|SLB SLB',
  Utilities:
    'NEE NextEra Energy|SO Southern Company|CEG Constellation Energy|DUK Duke Energy|AEP American Electric Power',
  'Real estate': 'WELL Welltower|PLD Prologis|EQIX Equinix|AMT American Tower|SPG Simon Property',
  Materials: 'LIN Linde|NEM Newmont|ECL Ecolab|SHW Sherwin-Williams|FCX Freeport-McMoRan',
};
export const UNIVERSE = Object.entries(LIST).flatMap(([sector, s]) =>
  s.split('|').map((x) => {
    const i = x.indexOf(' ');
    return { symbol: x.slice(0, i), name: x.slice(i + 1), sector };
  }),
);

const FIELDS = [
  'type',
  'last',
  'change',
  'changePct',
  'marketCap',
  'pe',
  'fwdPe',
  'dividendYield',
  'beta',
  'netMargin',
  'yearHigh',
  'yearHighDate',
  'ext',
  'asOf',
  'stale',
];

/** List entries + quotes in the same order -> { items, missing, asOf, stale }. A company without a quote is reported, never filled in. */
export function mergeUniverse(list, quotes) {
  const items = [],
    missing = [];
  list.forEach((c, i) => {
    const q = quotes[i];
    if (!q || q.error || q.last == null) missing.push(c.symbol);
    else items.push({ ...c, ...Object.fromEntries(FIELDS.map((k) => [k, q[k] ?? null])) });
  });
  const asOf = items.reduce(
    (best, x) => (x.asOf && (!best || Date.parse(x.asOf) > Date.parse(best)) ? x.asOf : best),
    null,
  );
  return { items, missing, asOf, stale: items.some((x) => x.stale) };
}

/** Throws when nothing came back, so the cache can serve the last good copy marked as old. */
export async function loadUniverse(fetchQuotes = getQuotes) {
  const quotes = await fetchQuotes(UNIVERSE.map((c) => c.symbol)),
    out = mergeUniverse(UNIVERSE, quotes);
  if (!out.items.length)
    throw new ApiError(
      502,
      quotes.find((q) => q?.error)?.error ?? 'No quotes came back for the company list',
      'upstream',
    );
  return out;
}

export default [
  {
    path: '/api/universe',
    handler: async () => {
      const c = await cached('universe', 8000, () => loadUniverse());
      return { ...c.value, total: UNIVERSE.length, source: 'CNBC', stale: c.stale || c.value.stale };
    },
  },
];
