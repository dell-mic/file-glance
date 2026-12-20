import { test, Page } from "@playwright/test"
import fs from "node:fs"

/**
 * Interaction timing benchmark (Chromium only, opt-in, no pass/fail limits as
 * timings depend on the machine):
 *
 *   bun run test:e2e:timings
 *
 * Loads a generated CSV and times common interactions (load, facet click,
 * clear filters, search, sort). For each it reports:
 * - done: from the action until its result is on screen (checked per frame)
 * - frozen: main-thread long-task time in that window (when the UI can't
 *   react). Only tasks over 50 ms are long tasks, so 0 = no task over 50 ms.
 * Prints the median of `TIMING_RUNS` runs (default 5) and attaches all runs as
 * JSON. `TIMING_URL` points it at another server (e.g. a production build of
 * another revision, for comparisons), `TIMING_ROWS` sets the row count.
 * Only meaningful for production builds: skipped on a `next dev` server.
 */

const BaseUrl = process.env.TIMING_URL ?? "http://localhost:3000/"
const Runs = Number(process.env.TIMING_RUNS ?? 5)
const RowCount = Number(process.env.TIMING_ROWS ?? 200_000)

test.skip(
  !process.env.TIMING_TEST,
  "Opt-in benchmark: bun run test:e2e:timings",
)
test.skip(
  ({ browserName }) => browserName !== "chromium",
  "Long task timing is Chromium-only",
)
test.setTimeout(15 * 60_000)
// The full Chromium build, as for MemoryFootprint.spec.ts (and the numbers in
// PERFORMANCE_REVIEW.md)
test.use({ channel: "chromium" })

function generateCsv(rows: number): string {
  const cities = ["Berlin", "Paris", "Rome", "Madrid", "Vienna", "Oslo"]
  const lines = [
    "id,name,city,amount,score,date,active,category,code,comment,email,quantity",
  ]
  for (let i = 0; i < rows; i++) {
    lines.push(
      [
        i,
        `Name ${i % 5000}`,
        cities[i % cities.length],
        // Offset so that row 0 isn't the smallest amount (sort detection)
        ((i * 7919 + 12345) % 100000) / 100,
        (i * 31) % 1000,
        `2024-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
        i % 3 === 0 ? "true" : "false",
        `cat${i % 40}`,
        `C-${(i * 104729) % 1_000_000}`,
        `Some comment text for row ${i}`,
        `user${i % 20000}@example.com`,
        (i * 13) % 500,
      ].join(","),
    )
  }
  return lines.join("\n")
}

interface Timing {
  done: number
  frozen: number
}

/** Runs in the page before its scripts: long task log and timing helpers */
function timingInitScript() {
  const w = window as any
  const longTasks: { start: number; duration: number }[] = []
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      longTasks.push({ start: entry.startTime, duration: entry.duration })
    }
  }).observe({ type: "longtask", buffered: true })

  // Long task time within [t0, t1]; a task can start before t0, as the action
  // itself runs in the task that took t0
  const frozen = (t0: number, t1: number) => {
    let total = 0
    for (const task of longTasks) {
      const start = Math.max(task.start, t0)
      const end = Math.min(task.start + task.duration, t1)
      if (end > start) total += end - start
    }
    return total
  }

  /** Resolves once `condition` holds on a frame (NaN after 30 s) */
  w.__waitFor = (t0: number, condition: () => boolean) =>
    new Promise<Timing>((resolve) => {
      const timeout = setTimeout(
        () => resolve({ done: NaN, frozen: NaN }),
        30_000,
      )
      const check = () => {
        if (!condition()) {
          requestAnimationFrame(check)
          return
        }
        clearTimeout(timeout)
        const t1 = performance.now()
        // Give the observer time to report a long task that just ended
        setTimeout(
          () => resolve({ done: t1 - t0, frozen: frozen(t0, t1) }),
          200,
        )
      }
      requestAnimationFrame(check)
    })

  /** A real click's event sequence (some handlers listen to pointerdown) */
  w.__press = (selector: string) => {
    const element = document.querySelector(selector)
    if (!element) throw new Error(`Not found: ${selector}`)
    const options = {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 0,
      isPrimary: true,
      pointerType: "mouse",
    }
    element.dispatchEvent(new PointerEvent("pointerdown", options))
    element.dispatchEvent(new MouseEvent("mousedown", options))
    element.dispatchEvent(new PointerEvent("pointerup", options))
    element.dispatchEvent(new MouseEvent("mouseup", options))
    element.dispatchEvent(new MouseEvent("click", options))
  }

  /** Sets the search box text like typing it in one go */
  w.__setSearch = (value: string) => {
    const input = document.querySelector('[data-testid="searchInput"]')!
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  }

  /** Text of the first displayed cell of a column */
  w.__firstCell = (column: string) =>
    document.querySelector(`[data-column="${column}"]`)?.textContent

  w.__hasFilter = () =>
    !!document.querySelector('[data-testid="filterExplanationTrigger"]')

  // File load: timed from the file input's change event
  document.addEventListener(
    "change",
    (e) => {
      if ((e.target as HTMLInputElement).type === "file") {
        w.__loadTiming = w.__waitFor(performance.now(), () =>
          w.__firstCell("id"),
        )
      }
    },
    true,
  )
}

/** Runs `action` in the page and times it until `condition` holds (both
 * page-side code, as strings, so the timing doesn't include Playwright round trips) */
async function timed(
  page: Page,
  action: string,
  condition: string,
): Promise<Timing> {
  return page.evaluate(
    ([action, condition]) => {
      const w = window as any
      const t0 = performance.now()
      new Function(action)()
      return w.__waitFor(t0, new Function(`return ${condition}`))
    },
    [action, condition],
  )
}

test("Interaction timings", async ({ browser }, testInfo) => {
  const csvPath = testInfo.outputPath("timing.csv")
  fs.writeFileSync(csvPath, generateCsv(RowCount))
  const origin = new URL(BaseUrl).origin

  const timings: Record<string, Timing[]> = {}
  const add = (step: string, timing: Timing) =>
    (timings[step] ??= []).push(timing)

  for (let run = 0; run < Runs; run++) {
    const context = await browser.newContext({
      serviceWorkers: "block",
      viewport: { width: 1600, height: 1000 },
    })
    const page = await context.newPage()
    // No third-party requests (analytics must not count benchmark visits)
    await page.route(
      (url) => url.origin !== origin,
      (route) => route.abort(),
    )
    await page.addInitScript(timingInitScript)
    await page.goto(BaseUrl)
    test.skip(
      (await page.content()).includes("hmr-client"),
      "Served by `next dev`: timings are only meaningful for production builds",
    )

    const fileChooser = page.waitForEvent("filechooser")
    await page.getByTestId("fileInput").click()
    await (await fileChooser).setFiles(csvPath)
    await page.waitForFunction(() => !!(window as any).__loadTiming)
    add("Load CSV", await page.evaluate(() => (window as any).__loadTiming))
    await page.waitForTimeout(1500)

    // Open the value list first (not timed)
    await page.getByTestId("valueInspector_7_category").click()
    await page.waitForTimeout(500)
    add(
      "Facet value click",
      await timed(
        page,
        `__press('[data-testid="valueInspector_7_category"] a')`,
        "__hasFilter()",
      ),
    )
    await page.waitForTimeout(1000)

    add(
      "Clear filters",
      await timed(
        page,
        `__press('[title="Clear all filters"]')`,
        "!__hasFilter()",
      ),
    )
    await page.waitForTimeout(1000)

    add(
      "Type search (incl. debounce)",
      await timed(
        page,
        `__setSearch("Oslo")`,
        `__firstCell("city") === "Oslo"`,
      ),
    )
    await page.waitForTimeout(1000)
    add(
      "Clear search (incl. debounce)",
      await timed(page, `__setSearch("")`, `__firstCell("city") === "Berlin"`),
    )
    await page.waitForTimeout(1000)

    const amountBefore = await page.evaluate(() =>
      (window as any).__firstCell("amount"),
    )
    add(
      "Sort by header",
      await timed(
        page,
        `__press('[data-testid="header_3_amount"] > span')`,
        `__firstCell("amount") !== ${JSON.stringify(amountBefore)}`,
      ),
    )
    await context.close()
  }

  const median = (values: number[]) => {
    const sorted = values.slice().sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)]
  }
  const summary = Object.entries(timings).map(([step, runs]) => ({
    step,
    doneMs: Math.round(median(runs.map((t) => t.done))),
    frozenMs: Math.round(median(runs.map((t) => t.frozen))),
    doneMsPerRun: runs.map((t) => Math.round(t.done)).join(" "),
  }))
  console.table(summary)
  await testInfo.attach("interaction-timings.json", {
    body: JSON.stringify(
      { url: BaseUrl, rows: RowCount, runs: Runs, timings },
      null,
      2,
    ),
    contentType: "application/json",
  })
})
