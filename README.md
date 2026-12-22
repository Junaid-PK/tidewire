# Tidewire

[![Checks](https://github.com/Junaid-PK/tidewire/actions/workflows/ci.yml/badge.svg)](https://github.com/Junaid-PK/tidewire/actions/workflows/ci.yml)
[![MIT licence](https://img.shields.io/badge/licence-MIT-1673a8)](LICENSE)

**A free, open-source alternative to the Bloomberg Terminal that runs on your own computer.** Stocks, indexes, rates, currencies, commodities, crypto, news and company filings, all driven from the keyboard. No account, no API keys and nothing to install beyond Node.

![Typing commands in Tidewire: a stock symbol, a comparison and a yield curve](docs/images/demo.gif)

## Try it

With [Node](https://nodejs.org) 22 or later and Git:

```bash
npx github:Junaid-PK/tidewire
```

Then open http://localhost:4173.

Or get the code and run that:

```bash
git clone https://github.com/Junaid-PK/tidewire.git
cd tidewire
npm start
```

To use another port, set `PORT`, for example `PORT=5000 npm start`.

## What it does

|                                                                                   |                                                                        |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| ![Markets workspace](docs/images/markets.png)                                     | ![Stocks workspace in the day theme](docs/images/stocks.png)           |
| **Markets.** World board, heat map, screener, correlations                        | **Stocks.** Charts with studies, key figures, financials, SEC filings  |
| ![Crypto workspace](docs/images/crypto.png)                                       | ![Rates and macro workspace in the day theme](docs/images/rates.png)   |
| **Crypto.** Live order book, 50 largest coins, bitcoin and ether options          | **Rates and economy.** Yield curve, currency grid, US data, calendar   |

There is also a portfolio with risk figures, price alerts, an option calculator, a night and a day theme, and a layout for phone-sized screens.

- **Every number says where it came from and when.** Each panel names its source and the time of its newest price. A missing figure is a dash, never a guess.
- **Small enough to read.** Plain JavaScript with no dependencies and no build step. Each panel is one file.
- **Private.** There is no sign-in and no tracking. Holdings, alerts and layouts stay in your browser.
- **Readable with colour blindness.** Up is blue and down is orange, always with a sign or an arrow.

## Using it

Start typing anywhere and the text goes to the command bar.

| Type                   | What happens                                   |
| ---------------------- | ---------------------------------------------- |
| `NVDA`                 | Every linked panel moves to that symbol        |
| `CHART SPX 1Y`         | The focused panel becomes a chart              |
| `COMPARE AAPL MSFT 1Y` | Performance lines from a shared start date     |
| `HELP`                 | Every command and key                          |

| Key                                      | What it does                              |
| ---------------------------------------- | ----------------------------------------- |
| **Shift Enter**                          | Opens the command in a new panel          |
| **Alt** (Option on a Mac) and an arrow   | Moves between panels; add Shift to swap   |
| **Alt 1** to **Alt 5**                   | Switches workspace                        |
| **Alt F**                                | Fills the workspace with one panel        |
| **Alt W**                                | Closes a panel                            |

| Group             | Commands                                                   |
| ----------------- | ---------------------------------------------------------- |
| Markets           | `WORLD` `WATCH` `HEAT` `SCREEN` `CHART` `COMPARE` `CORR`   |
| Companies         | `QUOTE` `FIN` `FILINGS` `NEWS`                             |
| Rates and economy | `CURVE` `FX` `MACRO` `CAL`                                 |
| Crypto            | `COINS` `BOOK` `OPTIONS`                                   |
| Your own          | `PORT` `ALERTS` `PRICER`                                   |
| Layout            | `SPLIT` `MAX` `CLOSE` `THEME` `RESET`                      |

Symbols are plain: `SPX`, `GOLD`, `US10Y`, `EURUSD`, `BTC-USD`, and a country ending for shares listed elsewhere, such as `VOD-GB` or `SAP-DE`.

## Can it replace a Bloomberg Terminal?

For following markets, reading company accounts and keeping an eye on your own holdings, it may be all you need. For professional trading, no.

|                                   | Tidewire                                | Bloomberg Terminal           |
| --------------------------------- | --------------------------------------- | ---------------------------- |
| Price                             | Free                                    | Paid subscription            |
| Source code                       | Open, yours to change                   | Closed                       |
| Prices                            | Free public feeds, can be delayed       | Licensed exchange data       |
| Stocks, indexes, currencies       | Yes                                     | Yes                          |
| Company accounts                  | Large US companies, from SEC filings    | Worldwide                    |
| Stock options chains              | Not yet                                 | Yes                          |
| Individual corporate bonds        | No                                      | Yes                          |
| Chat with other traders           | No                                      | Yes                          |
| Placing trades                    | No                                      | Yes                          |
| Support                           | Community                               | Staffed help desk            |

## Where the numbers come from

| Data                                         | Source                                                    |
| -------------------------------------------- | --------------------------------------------------------- |
| Stocks, indexes, futures, yields, currencies | CNBC's public quote and chart feeds                       |
| Crypto                                       | Coinbase, CoinGecko, Deribit                              |
| Company accounts and filings                 | SEC                                                       |
| US yields and economic series                | US Treasury, FRED                                         |
| Currency reference rates                     | European Central Bank, through Frankfurter                |
| Calendar                                     | Forex Factory's weekly feed                               |
| News                                         | CNBC, MarketWatch, BBC, Federal Reserve and ECB feeds     |

The data belongs to its providers, and their terms apply to how you use it. The MIT licence covers Tidewire's code only.

## Limits

- CNBC's feed is not an official, documented service. Prices can be delayed, and it could change or stop without notice. Do not trade on these numbers without checking them.
- Options chains cover bitcoin and ether only. `PRICER` values any option from numbers you enter.
- `FIN` and `FILINGS` know a built-in list of large US companies. For any other, type its SEC number (CIK).
- `SCREEN` and `HEAT` cover 120 large US-listed companies.
- The calendar has forecasts and previous figures, but not the actual results.
- Alerts work only while Tidewire is open in a browser tab.
- It has mostly been used in Chrome on a Mac. The tests also run on Windows and Linux, but nobody has checked the page itself there, or in Firefox and Safari.
- Your data never leaves your computer, but the symbols you look up go to the sources above.

## Help build it

Next on the list:

- Options chains for stocks
- Actual results in the calendar
- Company accounts for every SEC filer, then for other countries
- Optional data providers for people with their own key
- Checks in Firefox, Safari and screen readers

[CONTRIBUTING.md](CONTRIBUTING.md) has good places to start, and [docs/PANELS.md](docs/PANELS.md) shows how to add a panel. If a number looks wrong, please [open an issue](https://github.com/Junaid-PK/tidewire/issues/new/choose).

## Licence

[MIT](LICENSE). Tidewire is an independent project with its own design and code. It is not affiliated with or endorsed by Bloomberg L.P. or any of the data providers above. Bloomberg Terminal is a trademark of Bloomberg Finance L.P. Nothing here is investment advice.
