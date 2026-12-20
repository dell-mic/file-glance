# AGENTS.md

Compact guide for AI agents working in this repo. Verify against `package.json` and config before trusting anything below.

## Project shape

- Single-page Next.js 16 / React 19 app for viewing, filtering, and transforming tabular files (CSV, JSON, XLSX, Parquet, ZIP, …). All processing is client-side; there is no server runtime.
- **Bun is the package manager** (`bun.lock`, `packageManager` field). Use `bun install` / `bun run <script>` / `bunx` — never npm/npx.
- `next.config.mjs` sets `output: "export"` with `trailingSlash: true`. The build emits a static site to `out/`. Do not add server-side API routes, server actions, or middleware — they will not run in the exported site.
- Real app entrypoint: `src/app/page.tsx` → `src/app/home-page.tsx`. Heavy work runs in Web Workers under `src/worker/` (`displayedDataWorker.ts`, `transformerValidationWorker.ts`).
- Path alias `@/*` → `./src/*` (see `tsconfig.json`). shadcn/ui primitives live in `src/components/ui` (config in `components.json`).
- CSV / delimited-text / line-separated-JSON parsing lives in `src/csvUtils.ts`: a pure, dependency-free `parseCSV` (sync, csv-parse-compatible for the options used here) and `openCSVStream` (incremental parsing straight from `File`/`Blob`/`ReadableStream`, incl. encoding detection). `csv-parse` is a **devDependency only**, used by differential unit tests (`test/unit/parseCSV.differential.test.ts`) — never import it from `src/`.
- For a Monaco code editor, use `src/components/ui/MonacoEditor.tsx` (locally bundled, no CDN; lazily loaded, SSR-safe). Never import `monaco-editor` or `@monaco-editor/react` directly elsewhere — worker setup lives in `MonacoEditorLocal.tsx` + `src/worker/monaco*Worker.ts`. Language workers are bundled for `json` and `typescript`/`javascript`; other languages fall back to the base editor worker (no language smarts) unless a worker is added in `getWorker`.
- For editable code inputs (transformer/filter/free-query code), use `src/components/ui/CodeEditor.tsx`: a minimal-chrome Monaco wrapper (no line numbers/search/folding) with JS autocomplete and localStorage input history browsed via ArrowUp/ArrowDown (only from the first/last line and while no autocomplete/parameter-hints widget is open, devtools-console style). E2E tests must fill it with the `fillCodeEditor` helper from `test/e2e/utils.ts` (`.fill()` does not work on Monaco).
- `xlsx` is installed from the SheetJS CDN tarball (`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`), not the npm registry. Keep it that way when bumping.
- Tailwind v4 via `@tailwindcss/postcss` (not the v3 CLI chain) plus `tailwindcss-animate`. `tailwind.config.ts` still exists for content globs / theme extras.

## Commands

- `bun run dev` — starts `next dev` on `:3000`, but first runs a `curl --retry` poll against `localhost:3000` in the background. That curl is intentional (used to open the browser once ready); don't "fix" it.
- `bun run check` — canonical pre-commit gate. Runs in this order, do not reorder:
  1. `format` (bun fmt write)
  2. `typeCheck` (`tsc --noEmit`)
  3. `lint` (`oxlint src` — note the scoped path, not the whole repo)
  4. `test:unit` (`bun test test/unit`)
  5. `test:e2e:quick` (Playwright, chromium project only)
- Run a single unit test: `bun test test/unit/<file>.test.ts` (or `bun test test/unit --filter "<name>"`). Unit tests use Bun's test runner, not node:test/jest/vitest.
- Run a single e2e test: `bunx playwright test test/e2e/<name>.spec.ts` (produces snapshots under `<spec>.spec.ts-snapshots/`). Update snapshots with `bun run test:e2e:updateSnapshots` or `--update-snapshots`.
- Full e2e (all browsers): `bun run test:e2e` installs Playwright browsers then runs chromium, firefox, webkit. The Playwright `webServer` runs `bun run buildAndStart` (a production build + `serve out`) — it does NOT use the dev server, so e2e validates the static export, not `next dev`. `reuseExistingServer` is on outside CI, so a leftover server on `:3000` will be reused.
- Snapshot tolerance is loose: `maxDiffPixels: 100` for both `toHaveScreenshot` and `toMatchSnapshot` (see `playwright.config.ts`). Prefer small visual diffs over regenerating snapshots frivolously.

## Style & lint conventions

- Formatting: `bun fmt` (bun's built-in formatter, configured via `.prettierrc`): `semi: false` — **no semicolons**. Match existing code.
- Oxlint (`.oxlintrc.json`): `no-useless-escape`, `no-irregular-whitespace` and `unicorn/no-useless-spread` are **off**. `no-unused-vars` is `warn` with `argsIgnorePattern: "^(e|v|i|_)$"`, so single-letter args like `e`, `v`, `i`, `_` are intentional and should not be "cleaned up".
- Lint scans only `src/`; don't add `out/`, `.next/`, or files outside `src/` to the lint scope.

## Coding conventions

- **Avoid spread / functional / recursive patterns on data of unclear size.** Any code path that touches user-supplied or unbounded data (rows, groups, arrays, nested structures) must assume it could be large. Do not spread arrays into variadic calls (`Math.max(...arr)`, `f(...rows)` — V8's spread argument limit is ~65k–120k, beyond which it throws `RangeError: Maximum call stack size exceeded`), and do not use recursive patterns whose depth tracks input size (same overflow risk). Prefer explicit iterative loops / `reduce` / fixed-arity helpers (e.g. `arr.reduce((a, b) => Math.max(a, b))`, `for...of`). Functional-but-iterative helpers (`map` / `filter` / `reduce`) are fine; recursion whose depth grows with input size is not. Keep this in mind for aggregations, statistics, flatten/unique walks, tree/list traversals, and similar code paths over user data. (This previously bit `PivotChart` aggregation, where `Math.max(...values)` / `Math.min(...values)` over a single large group overflowed the stack.)

## Deploy & release

- No CI. Releases are manual: `./buildAndDeploy.sh` runs `bun run build` then `./deploy.sh`, which uses `lftp` over FTP (host/user/pass read from `.env`) to mirror `out/` to the remote root. `.env` is gitignored and contains `FTPHOST` / `FTPUSER` / `FTPPASS`; don't commit it.
- `next-env.d.ts`, `tsconfig.tsbuildinfo`, `out/`, `.next/`, `playwright-report/`, `test-results/` are gitignored build/test artifacts — don't commit them.

## Gotchas

- `window.d.ts` augments `Window._paq` (Matomo analytics). If you reference `_paq`, keep that ambient declaration in sync.
- `dev:https` uses `next dev --experimental-https` for testing PWA / service-worker / clipboard features that require HTTPS.
- The site is a PWA; deep-linking data via `#d=` (CSV/JSON, optionally Base64) and `#c=` (Base64 gzip) is part of the public API documented in `README.md` — preserve that behavior when touching routing or the hash parser.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
