# Performance review: interaction performance

Scope: what happens after the user does something (loads a file, clicks a facet
value, types a search, sorts, adds a transformer or filter function, opens a
dialog or the visual view). Startup and first paint are out of scope.

## Benchmark

The app's own `countValues` / `applyFilters`, run in Bun on 300k rows × 12
columns of synthetic data. Bun uses JavaScriptCore, not V8, so treat the times
as rough proportions rather than Chrome numbers.

| Operation (300k × 12)                                       | Time                                |
| ----------------------------------------------------------- | ----------------------------------- |
| `countValues`, nothing filtered                             | **927 ms** (1110 ms on row proxies) |
| Same counting, one pass, no per-cell allocation (prototype) | 200–270 ms                          |
| Search for a term that matches nothing                      | 518 ms (712 ms on proxies)          |
| …of which `Intl.NumberFormat.format` on number cells        | 342 ms                              |
| `structuredClone` of all rows (one direction)               | 184 ms                              |
| Sort, single facet filter                                   | 15–25 ms                            |

In short: recounting values, search and copying the whole dataset on every
change cost the most. Sorting and facet filtering are cheap.

## Tier 1: the biggest wins

### 1. Every filter click, search or sort redoes all the work from scratch

`src/app/home-page.tsx` (recalculation effect), `src/worker/displayedDataWorker.ts`

- **Without transformers:** `applyFilters` and `countValues` run synchronously
  on the main thread. Each facet click freezes the UI (about 1 s at 300k × 12),
  and typing in search waits 250 ms, then freezes as well.
- **With transformers:** on every change `allRows` is structured-cloned to the
  worker. The worker rebuilds all row proxies and **re-runs every transformer
  over every row**, even when only a filter changed. The results are cloned back
  and wrapped in proxies again. The `setTimeout(…, 1)` only postpones the clone;
  it still runs on the main thread.
- The export dialog effect re-runs every transformer over every row just to get
  the unfiltered transformed rows.
- **Fix:** keep the data in the worker and send `allRows` once per file. Cache
  the transformed rows keyed on the transformers. A filter, search or sort
  change then only re-filters the cached rows, and the worker answers with row
  indices (a transferable `Int32Array`), not copies of the rows. Run the
  no-transformer case in the worker too, so the main thread never freezes. The
  export dialog reuses the cached transformed rows.
- **Status: implemented, then reverted.** Keeping the data in the worker
  roughly doubled memory after loading a file (192 → 360 MB at 200k rows, 402 →
  898 MB at 600k), because the worker held its own copy of all rows plus the
  value counts, and the main thread kept the transformed rows for good. It also
  made showing any file depend on the worker, without an error path. #2–#4
  alone already remove most of the main-thread time (see Status below).
- Still open for the transformer case: each change still clones all rows to the
  worker and re-runs every transformer. A cheaper fix is to cache the
  transformed rows in the worker only while transformers are active, so the
  extra copy only exists when it saves work.

### 2. `countValues` does too much

`src/utils.ts` `countValues`

- It always makes two full passes, even when nothing is filtered and the
  filtered rows are the same as all rows.
- The totals only change when the data or transformers change, never on a
  filter click, yet they are recounted every time.
- It allocates an array (`[value]`) for every cell and uses `entries()`
  iterators per row.
- **Fix:** do one pass when nothing is filtered out. Cache the totals per data
  and transformer state, so a filter change only counts the filtered rows. Use
  plain index loops with no per-cell allocation. Roughly 4× faster.
- **Status: implemented.** `countValueTotals` / `countFilteredValues` /
  `assembleColumnInfos`. The totals are cached on the main thread only (no
  transformers or filter function), in `home-page.tsx`; the worker still counts
  everything per request. The cache costs about 55 MB at 200k rows and cuts
  counting per filter or search change from about 344 ms to 38 ms (measured in
  Bun). Without it, memory after loading drops to 177 MB.

### 3. Search formats every number with Intl on every cell

`src/utils.ts` `createSearchMatcher`

- Every cell is matched twice: as the raw string and as
  `valueAsStringFormatted`, which calls `Intl.NumberFormat.format` for numbers.
  That formatting is about two thirds of search time. Strings get lowercased
  twice.
- **Fix:** only check the formatted form when it can differ from the raw one
  (numbers and dates), and for numbers only when the term contains nothing but
  characters a formatted number can contain (digits, separators, sign).
- **Status: implemented.**

### 4. The table re-renders every visible cell on almost any interaction

`src/app/components/DataTable/DataTable.tsx`, `DataTable/VirtualizedList.tsx`, `src/app/home-page.tsx`

- react-window skips re-rendering a row only when its props are unchanged
  (shallow compare), but `rowProps` gets a new `stickyIndices: [0]`, new
  callbacks and a new `columnWidthsPx` array on every render, so every row
  always re-renders.
- Every cell is wrapped in a full Radix `Tooltip` / `TooltipTrigger` /
  `TooltipContent`. With `overscanCount={50}` and 50 columns that is about 5,000
  tooltip trees per render.
- What triggers it:
  - **Each keystroke in the search box.** `searchInputValue` lives in `Home`,
    nothing below it is memoized, and the debounce only delays the filtering,
    not the re-render.
  - Selecting a row.
  - **Each pointer move while dragging a column edge.**
  - **Pressing or releasing ⌘**, because `isMetaPressed` is in `rowProps`.
- `onRowSelected` runs `cloneDeep(rows[index])` on every click, and nothing
  reads it.
- **Fix:** stable row props. Show the selection outline and the ⌘ hover styling
  through CSS instead of props. Use one shared tooltip for the table instead of
  one per cell. Apply column widths through CSS variables. Lower the overscan.
  Move the search input into its own component.
- **Status: implemented**, except that pressing or releasing ⌘ still re-renders
  the visible rows once: link cells become real links only while ⌘ is held (as
  before), instead of always being links.

## Tier 2: noticeable in specific situations

### 5. Filter dialog validation runs user code on the main thread

`src/app/components/FilterDialog.tsx`

500 ms after each pause in typing, the draft filter runs over every row before
the filter, synchronously and double-proxied. Typing stutters on large files,
and a `while(true)` hangs the tab for good. Move it to a worker that is
terminated and recreated when the code changes. The same infinite-loop risk
applies to applied filter functions and transformers in the displayed-data
worker; a watchdog that terminates and restarts it after a timeout would cover
that.

### 6. A transformer that throws logs one error per row

`src/transformerUtils.ts` `applyTransformers`

`console.error` runs for every failing row, so a bad transformer on 1M rows
means 1M log calls; with DevTools open that alone takes seconds. Log only the
first one, or a count. `row.splice` on proxy rows also goes through the proxy
trap for every element it shifts.

### 7. Row proxies everywhere

Every result row on the main thread is a `Proxy`. Every table cell read, chart
aggregation and export goes through the proxy trap, and it stops V8 from
optimizing that code. Only user code (filter function, free query,
transformers) needs name-based access, so wrap rows only when handing them to
user code.

Correctness bug: the proxy checks header names before array indices, so if a
column is called `"1"`, `row[1]` returns that column instead of index 1.

### 8. Pivot chart with a non-numeric Y column can blow up

`src/stats.ts` `buildGroupedBarData` builds a full grid of every X group ×
every Y value before the chart cuts it to 50 series. Two high-cardinality
columns (5k × 5k) means 25M entries, which hangs the tab or runs out of memory.
Limit `yValues` to the top 50 first.

### 9. Column-statistics charts recompute on every re-render

`computeNumericStats` isn't memoized. It expands every value by its count into
an array the size of the filtered rows, then sorts it, for every numeric column
on every render. Memoize it, and compute the median from the distinct values
sorted with their counts. Mounting chart cards only when they scroll into view
would help wide files.

### 10. "Show all values" in the value inspector

Each value row gets its own Radix Tooltip and its own `MiddleEllipsis`, which
measures layout three or four times on mount and adds one window `resize`
listener per value. 10k values means the browser recalculates layout after
every write. Virtualize the list or cap it, and use CSS for the ellipsis.
`ColumnAccordion` isn't memoized, so all 500 accordions re-render on every
`Home` render.

## Tier 3: smaller fixes

- `DataTable`: `[headerRow, ...props.rows]` copies all rows per result.
- `hiddenColumns.includes(vi)` runs for every cell in `getExportData`, and the
  facet filter's `filterValues.some(...)` scans the list per row. Use `Set`s.
  (The table already uses a `Set`, since #4.)
- Sorting re-runs on every filter change. Cache the sort order per column and
  direction, then filter in that order.
- Fit-column-width on double-click formats and sorts every row to find the 30
  longest. A single pass keeping the top 30 is enough.
- `JSON.stringify(displayedHeader)` keys run on every render.

## Correctness bugs found along the way

- `home-page.tsx`: the pre-filter-function rows were wrapped with
  `displayedHeader` instead of `proxyHeader`, so after a rename the filter
  dialog preview can't find columns by their original name.
- The proxy index/name collision from #7.

## Status: #2–#4 implemented, #1 reverted

### Timings

Measured on 2026-12-20 in headless Chromium, production builds served
statically, 200k rows × 12 columns (24 MB CSV), no transformers. Median of 5
runs; runs varied by about ±10%. "Done" runs from the click or file selection
until the result is on screen. "Frozen" is the main-thread long-task time in
that window, i.e. when the UI can't react. Only tasks over 50 ms count as long
tasks, so a 0 means no single task took longer than 50 ms.

| Interaction                          | Before (commit dd95cb4) | After (#2–#4)   |
| ------------------------------------ | ----------------------- | --------------- |
| Load CSV                             | 1.47 s / 1.41 s         | 1.09 s / 1.04 s |
| Facet value click                    | 0.56 s / 0.56 s         | 0.05 s / 0      |
| Clear filters                        | 0.73 s / 0.73 s         | 0.02 s / 0      |
| Type search (incl. 250 ms debounce)  | 0.93 s / 0.68 s         | 0.41 s / 0.16 s |
| Clear search (incl. 250 ms debounce) | 1.10 s / 0.85 s         | 0.29 s / 0      |
| Sort by header                       | 1.29 s / 1.24 s         | 0.26 s / 0.24 s |

Values are done / frozen. The remaining freeze on load is mostly the CSV
parsing itself (main thread). Search and sort still run on the main thread, so
they still freeze it briefly. The earlier version of this table showed no
freezing at all; that was measured with #1, which ran everything in the worker
and has been reverted.

Measured with `test/e2e/InteractionTimings.spec.ts` (`bun run
test:e2e:timings`, opt-in). Point it at another production build with
`TIMING_URL=…` to compare revisions.

### Memory

JS memory of the page and its workers after forced garbage collection, 200k rows
× 10 columns (18.5 MB CSV). This is retained memory, not the short peaks during
a calculation.

| Step                | Before | #1–#4 (reverted) | Now (#2–#4) | Now without the totals cache |
| ------------------- | ------ | ---------------- | ----------- | ---------------------------- |
| File loaded         | 192 MB | 360 MB           | 231 MB      | 177 MB                       |
| Search applied      | 226 MB | 394 MB           | 263 MB      | 212 MB                       |
| Transformer applied | 475 MB | 608 MB           | 428 MB      | 428 MB                       |
| Export dialog open  | 485 MB | 608 MB           | 454 MB      | 455 MB                       |

`test/e2e/MemoryFootprint.spec.ts` measures these steps in every e2e run
(Chromium, production builds only; it skips itself on a `next dev` server). It
fails when a step grows more than 15% (at least 10 MB) over
`test/e2e/MemoryFootprint.baseline.json`. After an intended change, update the
baseline with `MEMORY_BASELINE_UPDATE=1 bun run test:e2e:memory`.

Not implemented yet: the transformer part of #1, #5–#10 and tier 3.
