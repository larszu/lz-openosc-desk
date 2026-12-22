# Contributing

Issues and pull requests are welcome. Reports from ZT706S owners help most: development
happens on a ZT703S.

## Reporting

Use the issue forms. The device model, OpenOSC version and panel version matter most: the
panel talks SCPI to the firmware, and behaviour changes between firmware releases. Device
bugs that happen without the panel connected belong to
[OpenOSC](https://github.com/bve/OpenOSC/issues).

## Code

Needs Node 22.18+.

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # typecheck + production build
npm run check      # self-checks against a simulated device, no hardware needed
npx fallow         # dead code, duplication, layer boundaries, complexity
```

CI runs all of them on every pull request. Before you open one:

- `npx fallow` must exit 0: a function over cyclomatic/cognitive 15 or a new `src/` file without a
  layer zone fails CI. Its other warnings (unit size, file length) don't, but a PR must not add new
  ones: `npx fallow audit --base origin/main` should report no introduced findings. Split the
  function instead of adding a `fallow-ignore` comment, or ask in the PR if a finding looks wrong.
- User-visible text goes through `t('English text')` (see *Adding a language* below). A text in a table is
  marked `N_('Text')` and shown with `t(item.label)`. `npm run check` warns about texts a language lacks, and about
  entries no source text marks; it never blocks a PR on them.
- Keep it to one topic, and open an issue first for anything large.
- Say what you tested on a real device and with which firmware, or that you had none.
- Leave `VERSION` alone; it is bumped at release.
- Leave the icons alone: `build/icon.*` and `public/icon*`, `public/favicon.ico`,
  `public/apple-touch-icon.png` come from [larszu/lz-icons](https://github.com/larszu/lz-icons)
  (product key `lz-openosc-desk`) and are copied in, never redrawn here.

## Adding a language

The English text in the code is the key: `t('Connect')` shows it unchanged unless the chosen
language has an entry. A language is one file, `src/i18n/lang/<id>.json` (English text → translation,
same format as the Wireless Module pages), plus one line in `LANGUAGES` in `src/i18n/index.ts`
and the "offline" note next to it. Keep the `{placeholders}` as they are. `npm run check:i18n`
fails on a wrong placeholder and only warns about missing or stale entries, so a new feature
never waits for translations: `node --import ./scripts/ts-resolve.mjs scripts/check-i18n.mts --missing de`
lists what a language still lacks. A text in a table is marked `N_('Text')` and translated where it is shown: `t(item.label)`.

By contributing you agree that your work is released under the [MIT License](LICENSE).
