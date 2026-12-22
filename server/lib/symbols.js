// Friendly symbols the user types -> what the feeds call them.
// [symbol, feed, name, type]
export const ALIASES = [
  ['SPX', '.SPX', 'S&P 500', 'index'],
  ['NDX', '.NDX', 'Nasdaq 100', 'index'],
  ['COMP', '.IXIC', 'Nasdaq Composite', 'index'],
  ['DJI', '.DJI', 'Dow Jones Industrial Average', 'index'],
  ['RUT', '.RUT', 'Russell 2000', 'index'],
  ['VIX', '.VIX', 'Cboe Volatility Index', 'index'],
  ['FTSE', '.FTSE', 'FTSE 100', 'index'],
  ['DAX', '.GDAXI', 'DAX', 'index'],
  ['CAC', '.FCHI', 'CAC 40', 'index'],
  ['STOXX', '.STOXX', 'STOXX Europe 600', 'index'],
  ['NIKKEI', '.N225', 'Nikkei 225', 'index'],
  ['HSI', '.HSI', 'Hang Seng', 'index'],
  ['SSEC', '.SSEC', 'Shanghai Composite', 'index'],
  ['KOSPI', '.KS11', 'KOSPI', 'index'],
  ['ASX', '.AXJO', 'S&P/ASX 200', 'index'],
  ['NIFTY', '.NSEI', 'Nifty 50', 'index'],
  ['BOVESPA', '.BVSP', 'Bovespa', 'index'],
  ['TSX', '.GSPTSE', 'S&P/TSX Composite', 'index'],
  ['DXY', '.DXY', 'US Dollar Index', 'index'],
  ['ES', '@SP.1', 'S&P 500 futures', 'future'],
  ['NQ', '@ND.1', 'Nasdaq 100 futures', 'future'],
  ['YM', '@DJ.1', 'Dow futures', 'future'],
  ['WTI', '@CL.1', 'WTI crude', 'future'],
  ['BRENT', '@LCO.1', 'Brent crude', 'future'],
  ['NATGAS', '@NG.1', 'Natural gas', 'future'],
  ['GOLD', '@GC.1', 'Gold', 'future'],
  ['SILVER', '@SI.1', 'Silver', 'future'],
  ['COPPER', '@HG.1', 'Copper', 'future'],
  ['PLATINUM', '@PL.1', 'Platinum', 'future'],
  ['CORN', '@C.1', 'Corn', 'future'],
  ['WHEAT', '@W.1', 'Wheat', 'future'],
  ['SOYBEANS', '@S.1', 'Soybeans', 'future'],
  ['US1M', 'US1M', 'US 1-month Treasury', 'bond'],
  ['US3M', 'US3M', 'US 3-month Treasury', 'bond'],
  ['US6M', 'US6M', 'US 6-month Treasury', 'bond'],
  ['US1Y', 'US1Y', 'US 1-year Treasury', 'bond'],
  ['US2Y', 'US2Y', 'US 2-year Treasury', 'bond'],
  ['US5Y', 'US5Y', 'US 5-year Treasury', 'bond'],
  ['US10Y', 'US10Y', 'US 10-year Treasury', 'bond'],
  ['US30Y', 'US30Y', 'US 30-year Treasury', 'bond'],
  ['DE10Y', 'DE10Y-DE', 'German 10-year Bund', 'bond'],
  ['UK10Y', 'UK10Y-GB', 'UK 10-year gilt', 'bond'],
  ['JP10Y', 'JP10Y-JP', 'Japan 10-year JGB', 'bond'],
  ['EURUSD', 'EUR=', 'Euro / US dollar', 'fx'],
  ['GBPUSD', 'GBP=', 'British pound / US dollar', 'fx'],
  ['AUDUSD', 'AUD=', 'Australian dollar / US dollar', 'fx'],
  ['NZDUSD', 'NZD=', 'New Zealand dollar / US dollar', 'fx'],
  ['USDJPY', 'JPY=', 'US dollar / Japanese yen', 'fx'],
  ['USDCHF', 'CHF=', 'US dollar / Swiss franc', 'fx'],
  ['USDCAD', 'CAD=', 'US dollar / Canadian dollar', 'fx'],
  ['USDCNY', 'CNY=', 'US dollar / Chinese yuan', 'fx'],
  ['USDINR', 'INR=', 'US dollar / Indian rupee', 'fx'],
  ['USDMXN', 'MXN=', 'US dollar / Mexican peso', 'fx'],
  ['USDSEK', 'SEK=', 'US dollar / Swedish krona', 'fx'],
  ['USDPKR', 'PKR=', 'US dollar / Pakistani rupee', 'fx'],
].map(([symbol, feed, name, type]) => ({ symbol, feed, name, type }));

const COIN_NAMES = {
  BTC: 'Bitcoin',
  ETH: 'Ether',
  SOL: 'Solana',
  XRP: 'XRP',
  DOGE: 'Dogecoin',
  ADA: 'Cardano',
  AVAX: 'Avalanche',
  LINK: 'Chainlink',
  LTC: 'Litecoin',
  DOT: 'Polkadot',
  BCH: 'Bitcoin Cash',
  UNI: 'Uniswap',
  AAVE: 'Aave',
  XLM: 'Stellar',
  NEAR: 'NEAR',
  ATOM: 'Cosmos',
  HBAR: 'Hedera',
  SUI: 'Sui',
  SHIB: 'Shiba Inu',
  ETC: 'Ethereum Classic',
};
export const COINS = Object.entries(COIN_NAMES).map(([c, name]) => ({
  symbol: `${c}-USD`,
  feed: `${c}-USD`,
  name,
  type: 'crypto',
}));

const bySymbol = new Map([...ALIASES, ...COINS].map((a) => [a.symbol, a]));
const byFeed = new Map(ALIASES.map((a) => [a.feed, a]));
const BARE = new Map(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE'].map((c) => [c, `${c}-USD`]));

/** resolve("btc") -> { symbol: "BTC-USD", feed, name, type: "crypto", source: "coinbase" }; null when it cannot be a symbol */
export function resolve(input) {
  let s = String(input ?? '')
    .trim()
    .toUpperCase();
  if (!s || s.length > 24 || !/^[A-Z0-9.@=\-/^]+$/.test(s)) return null;
  s = s.replace('/', '');
  if (BARE.has(s)) s = BARE.get(s);
  const a = bySymbol.get(s) ?? byFeed.get(s);
  if (a) return { ...a, source: a.type === 'crypto' ? 'coinbase' : 'cnbc' };
  if (/^[A-Z0-9]{2,12}-USD$/.test(s))
    return { symbol: s, feed: s, name: s.slice(0, -4), type: 'crypto', source: 'coinbase' };
  return { symbol: s, feed: s, name: null, type: null, source: 'cnbc' };
}
