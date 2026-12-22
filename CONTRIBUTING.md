# Contributing

Thanks for helping. Bug reports, data fixes, new panels and better wording are all welcome.

## Set up

You need Node 22 or later. There is nothing to install.

```bash
git clone https://github.com/Junaid-PK/tidewire.git
cd tidewire
npm run dev
```

Open http://localhost:4173. Run `npm test` and `npm run format` before you open a pull request.

## Good places to start

- **A wrong number.** Say which panel and symbol, what Tidewire shows, what it should be, and where you checked. These matter most.
- **A company `FIN` does not know.** Add its SEC number to `server/lib/ciks.js`.
- **A symbol that should have a short name.** Add it to `server/lib/symbols.js`.
- **Firefox, Safari, Windows, Linux and screen readers.** Tidewire has mostly been used in Chrome on a Mac. Tell us what breaks.
- **A new panel.** [docs/PANELS.md](docs/PANELS.md) walks through it. Open an issue first if it needs a new data source.

## Pull requests

- Keep each one to a single change, and say how you checked it.
- Add a test for a bug you fix. Tests never touch the network.
- Include a screenshot in both themes if the change can be seen.
- New sources must be free to use without signing in, or optional with the user's own key.
