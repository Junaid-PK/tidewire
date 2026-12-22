// Command grammar. Pure functions, no DOM, so they are easy to test.
/** Index panel definitions by command word. defs: [{ id, title, commands: [{ name, args?, help, example }], usesSymbol }] */
export function indexCommands(defs) {
  const m = new Map();
  for (const d of defs) for (const c of d.commands) m.set(c.name.toUpperCase(), { def: d, cmd: c });
  return m;
}
export const SYM = /^[A-Z0-9.@=\-/^]{1,24}$/;
/** Words people try first. None of them is a listed ticker we know of. */
const ALSO = {
  PORTFOLIO: 'PORT',
  WATCHLIST: 'WATCH',
  ALERT: 'ALERTS',
  CALENDAR: 'CAL',
  SCREENER: 'SCREEN',
  HEATMAP: 'HEAT',
  CURRENCIES: 'FX',
  FINANCIALS: 'FIN',
  SNAPSHOT: 'QUOTE',
  CORRELATION: 'CORR',
  CALCULATOR: 'PRICER',
  CHARTS: 'CHART',
  QUOTES: 'QUOTE',
  COMMANDS: 'HELP',
  CRYPTO: 'COINS',
  YIELDS: 'CURVE',
};
/** parse("chart aapl 1y", index) or ("aapl chart 1y") -> { kind: 'panel', def, name, args } | { kind: 'symbol', symbol } | { kind: 'shell', name, args } | { kind: 'unknown', text } | null */
export function parse(input, index, shell = new Set()) {
  const words = String(input ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return null;
  const up = words.map((w) => w.toUpperCase());
  for (const i of [0, 1]) if (up[i] && !index.has(up[i]) && index.has(ALSO[up[i]])) up[i] = ALSO[up[i]];
  if (shell.has(up[0])) return { kind: 'shell', name: up[0], args: words.slice(1) };
  const panel = (name, args) => {
    const { def } = index.get(name);
    return def.usesSymbol && args.length && !SYM.test(args[0].toUpperCase())
      ? { kind: 'unknown', text: String(input).trim(), symbol: args[0] }
      : { kind: 'panel', def, name, args };
  };
  if (index.has(up[0])) return panel(up[0], words.slice(1));
  if (words.length > 1 && index.has(up[1]) && index.get(up[1]).def.usesSymbol)
    return panel(up[1], [words[0], ...words.slice(2)]);
  if (words.length === 1 && SYM.test(up[0])) return { kind: 'symbol', symbol: up[0] };
  return { kind: 'unknown', text: String(input).trim() };
}
