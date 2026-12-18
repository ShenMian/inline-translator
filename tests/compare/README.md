# Layout comparison harness

Reproduces the baseline in `docs/improvement-plan.md` (Edge + Playwright, `zh-CN`, Google Translate).

## Prerequisites

- `npm install` (`playwright-core` is a devDependency) and `npm run build` (ILT is loaded from `.output/chrome-mv3`).
- Microsoft Edge at the default Windows path, or set `EDGE_PATH`.
- Immersive Translate unpacked at `.research/immersive/unpacked`, or set `IMT_EXT` (only needed for `imt` runs).

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `EDGE_PATH` | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` | Browser executable |
| `COMPARE_OUT` | `<tmp>/it-compare` | Profiles, result JSON and screenshots |
| `VIEWPORT` | `1280x900` | Viewport (`375x812`, `768x900` for narrow layouts) |
| `SITES` | all sites | Comma-separated subset, e.g. `wikipedia,stackoverflow` |
| `REPEATS` | `1` | Repeat each site and take the median (`3` for official numbers) |
| `LIMIT` | all | First N filtered sites |

## Scripts

```sh
node tests/compare/fixture-compare.mjs            # tests/fixtures/index.html: base vs ILT vs IMT
node tests/compare/layout-probe.mjs compare/torture.html
node tests/compare/probe-layout-fair.mjs          # 4 fair-probe sites
node tests/compare/runner.mjs ilt                 # full 24-site run
node tests/compare/runner.mjs imt
node tests/compare/analyze.mjs                    # totals: docOverflowX clamped at 0
```

`probe-layout-fair.mjs` measures the effective rect (descendant union when the outer wrapper is
zero-sized), strict block-in-inline and sibling overlaps (> 4px both axes and > 30% of the smaller
fragment rect; inline boxes are compared per line fragment so wrapped inline siblings are not
false positives). Keep its numbers separate from the `ovlp` column produced by `runner.mjs`.

`torture.html` complements the main fixture with fixed-height cards/hero, sticky bars, chip rows,
fixed buttons, vertical text, absolute overlays, and shadow DOM.

## Rule dependency measurement (W3)

Build a no-built-in-rules variant and compare the same sites/fixtures:

```sh
$env:ILT_BUILTIN_RULES = '0'; npm run build     # PowerShell; use ILT_BUILTIN_RULES=0 in POSIX shells
node tests/compare/fixture-compare.mjs
node tests/compare/runner.mjs ilt
npm run build                                   # restore the normal build
```

To attribute a single rule, disable it by index (order of `BUILTIN_RULES` in `src/rules/builtin.ts`):

```sh
$env:ILT_RULES_OFF = '1,7'; npm run build
node tests/compare/runner.mjs ilt
npm run build
```

`fixture-compare.mjs` is site-rule independent (localhost matches no built-in rule); real-site
runs quantify each rule's contribution before deleting or keeping it.
