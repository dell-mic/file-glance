import { test, expect, Page } from "@playwright/test"
import fs from "node:fs"
import path from "node:path"
import { fillCodeEditor } from "./utils"

/**
 * Memory footprint regression test (Chromium only).
 *
 * Loads a generated, larger CSV and measures the memory of the page (main
 * thread) and its dedicated workers after each step, with
 * `performance.measureUserAgentSpecificMemory()` after forced GCs. Fails if a
 * step's total grows by more than `AllowedGrowth` over the committed baseline
 * (`MemoryFootprint.baseline.json`).
 *
 * - `bun run test:e2e:memory` runs only this test.
 * - After an intended increase (or a decrease, to tighten the check), update
 *   the baseline: `MEMORY_BASELINE_UPDATE=1 bun run test:e2e:memory`.
 * - `MEMORY_TEST_URL` points the test at another server (e.g. a production
 *   build of another revision, for comparisons). `MEMORY_TEST_ROWS` changes
 *   the row count; the baseline is then neither checked nor written.
 * - Measured against production builds only: a `next dev` server (e.g. one
 *   reused on :3000) uses far more memory, so the test is skipped there.
 *
 * The API needs a cross-origin isolated page, so COOP/COEP headers are added
 * to every response via request routing (the static server doesn't send them).
 */

const DefaultRows = 200_000
const BaseUrl = process.env.MEMORY_TEST_URL ?? "http://localhost:3000/"
const RowCount = Number(process.env.MEMORY_TEST_ROWS ?? DefaultRows)
const BaselinePath = path.join(
  import.meta.dirname,
  "MemoryFootprint.baseline.json",
)
/** Growth per step over the baseline that fails the test (measurements repeat
 * within ~0.5 MB; this leaves room for browser/library updates) */
const AllowedGrowth = { factor: 0.15, minMB: 10 }

interface Baseline {
  rows: number
  /** Total MB per step */
  totalMB: Record<string, number>
}

test.skip(
  ({ browserName }) => browserName !== "chromium",
  "measureUserAgentSpecificMemory is Chromium-only",
)

test.use({
  // The full Chromium build ("new headless"): the default headless shell
  // doesn't offer measureUserAgentSpecificMemory
  channel: "chromium",
  // Responses served by the PWA service worker would bypass the routing that
  // adds the isolation headers
  serviceWorkers: "block",
  launchOptions: {
    args: [
      // Measure right away instead of waiting for the next regular GC (~20 s)
      "--enable-blink-features=ForceEagerMeasureMemory",
      // `gc()` in page and workers, so measurements don't count garbage
      "--js-flags=--expose-gc",
    ],
  },
})

test.setTimeout(10 * 60_000)

function generateCsv(rows: number): string {
  const cities = ["Berlin", "Paris", "Rome", "Madrid", "Vienna", "Oslo"]
  const lines = ["id,name,city,amount,score,date,active,category,code,comment"]
  for (let i = 0; i < rows; i++) {
    lines.push(
      [
        i,
        `Name ${i % 5000}`,
        cities[i % cities.length],
        ((i * 7919) % 100000) / 100,
        (i * 31) % 1000,
        `2024-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
        i % 3 === 0 ? "true" : "false",
        `cat${i % 40}`,
        `C-${(i * 104729) % 1_000_000}`,
        `Some comment text for row ${i}`,
      ].join(","),
    )
  }
  return lines.join("\n")
}

interface MemorySample {
  step: string
  /** Page: main thread JS heap, DOM and memory shared between threads */
  mainMB: number
  /** The displayed-data worker, which does filtering/counting/transformers */
  dataWorkerMB: number
  /** Other workers (Monaco language services, transformer validation, ...) */
  otherWorkersMB: number
  totalMB: number
}

const MB = 1024 * 1024
const round = (bytes: number) => Math.round((bytes / MB) * 10) / 10

async function collectGarbage(page: Page) {
  const runGc = () => {
    const gc = (globalThis as any).gc
    if (typeof gc !== "function") throw new Error("gc() is not exposed")
    gc()
  }
  for (let i = 0; i < 3; i++) {
    await page.evaluate(runGc)
    for (const worker of page.workers()) {
      await worker.evaluate(runGc)
    }
  }
}

const dataWorkerUrlCache = new Map<string, boolean>()

/**
 * Whether a worker script URL is the displayed-data worker. Built workers are
 * started via a Turbopack loader URL that only lists hashed chunks, so this
 * looks for a marker of the worker's code in those chunks: the
 * console.time("applyTransformers") label only the data worker uses.
 */
async function isDataWorkerUrl(page: Page, url: string): Promise<boolean> {
  const cached = dataWorkerUrlCache.get(url)
  if (cached !== undefined) return cached
  const { origin, searchParams, pathname } = new URL(url)
  let chunkPaths: string[] = [pathname]
  const params = searchParams.get("params")
  if (params) {
    const parsed = JSON.parse(params)
    if (Array.isArray(parsed[0])) chunkPaths = parsed[0]
  }
  let isDataWorker = false
  for (const chunkPath of chunkPaths) {
    const response = await page.request.get(origin + chunkPath)
    if ((await response.text()).includes('time("applyTransformers")')) {
      isDataWorker = true
      break
    }
  }
  dataWorkerUrlCache.set(url, isDataWorker)
  return isDataWorker
}

async function measure(page: Page, step: string): Promise<MemorySample> {
  await collectGarbage(page)
  const result: {
    bytes: number
    breakdown: {
      bytes: number
      attribution: { scope: string; url: string }[]
    }[]
  } = await page.evaluate(() =>
    (performance as any).measureUserAgentSpecificMemory(),
  )
  let dataWorker = 0
  let otherWorkers = 0
  for (const entry of result.breakdown) {
    const workerAttributions = entry.attribution.filter((a) =>
      a.scope.includes("Worker"),
    )
    if (!workerAttributions.length) continue
    let isDataWorker = false
    for (const attribution of workerAttributions) {
      if (await isDataWorkerUrl(page, attribution.url)) isDataWorker = true
    }
    if (isDataWorker) {
      dataWorker += entry.bytes
    } else {
      otherWorkers += entry.bytes
    }
  }
  return {
    step,
    mainMB: round(result.bytes - dataWorker - otherWorkers),
    dataWorkerMB: round(dataWorker),
    otherWorkersMB: round(otherWorkers),
    totalMB: round(result.bytes),
  }
}

/** Waits until the displayed data is up to date (works for builds with and without aria-busy) */
async function waitForIdle(page: Page) {
  const wrapper = page.getByTestId("DataContentWrapper")
  await expect(wrapper).toBeVisible({ timeout: 120_000 })
  await expect
    .poll(
      () =>
        wrapper.evaluate(
          (el: HTMLElement) =>
            el.getAttribute("aria-busy") !== "true" &&
            el.style.opacity !== "0.7",
        ),
      { timeout: 120_000 },
    )
    .toBe(true)
  // Let deferred work (timeouts, effects) settle
  await page.waitForTimeout(1000)
}

test("Memory footprint of a larger file", async ({ page }, testInfo) => {
  const origin = new URL(BaseUrl).origin
  await page.route("**/*", async (route) => {
    // Third-party requests (analytics) would be blocked by COEP anyway, and
    // must not count as real visits
    if (new URL(route.request().url()).origin !== origin) {
      return route.abort()
    }
    const response = await route.fetch()
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-embedder-policy": "require-corp",
        "cross-origin-resource-policy": "same-origin",
      },
    })
  })

  const csvPath = testInfo.outputPath("memory-test.csv")
  fs.writeFileSync(csvPath, generateCsv(RowCount))
  const fileSizeMB = round(fs.statSync(csvPath).size)

  await page.goto(BaseUrl)
  test.skip(
    (await page.content()).includes("hmr-client"),
    "Served by `next dev`: memory is only comparable for production builds",
  )
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)

  const samples: MemorySample[] = []
  samples.push(await measure(page, "empty page"))

  const fileChooserPromise = page.waitForEvent("filechooser")
  await page.getByTestId("fileInput").click()
  const fileChooser = await fileChooserPromise
  await fileChooser.setFiles(csvPath)
  await waitForIdle(page)
  samples.push(await measure(page, "file loaded"))

  await page.getByTestId("searchInput").fill("Berlin")
  await waitForIdle(page)
  samples.push(await measure(page, "search applied"))

  await page.getByTestId("searchInput").fill("")
  await waitForIdle(page)

  await page.getByTestId("header_2_city").click()
  await page.getByTestId("headerBtn_2_city").click()
  await page.getByTestId("menuEntry-Transform").click()
  await fillCodeEditor(page, "transformCodeInput", "return value + '!'")
  await page.getByTestId("btnTransformApply").click()
  await waitForIdle(page)
  await expect(page.locator('[data-column="city"]').first()).toHaveText(/!$/)
  samples.push(await measure(page, "transformer applied"))

  // The dialog's "all rows" scope needs all rows after transformers
  await page.getByTestId("btnExport").click()
  await page.getByTestId("menuEntry-Export…").click()
  await expect(
    page.locator('[data-testid^="exportFormat-"]').first(),
  ).toBeVisible()
  // Rows for the "all rows" scope may arrive from the worker asynchronously
  // (no busy indicator for that)
  await page.waitForTimeout(3000)
  samples.push(await measure(page, "export dialog open"))

  const summary = { url: BaseUrl, rows: RowCount, fileSizeMB, samples }
  console.log(JSON.stringify(summary, null, 2))
  console.table(samples)
  await page.unrouteAll({ behavior: "ignoreErrors" })
  await testInfo.attach("memory-footprint.json", {
    body: JSON.stringify(summary, null, 2),
    contentType: "application/json",
  })

  if (RowCount !== DefaultRows) {
    testInfo.annotations.push({
      type: "info",
      description: "Custom row count: baseline not checked",
    })
    return
  }
  const measured: Baseline = {
    rows: RowCount,
    totalMB: Object.fromEntries(samples.map((s) => [s.step, s.totalMB])),
  }
  if (process.env.MEMORY_BASELINE_UPDATE || !fs.existsSync(BaselinePath)) {
    fs.writeFileSync(BaselinePath, JSON.stringify(measured, null, 2) + "\n")
    testInfo.annotations.push({
      type: "info",
      description: `Memory baseline written to ${BaselinePath}`,
    })
    return
  }

  const baseline: Baseline = JSON.parse(fs.readFileSync(BaselinePath, "utf8"))
  const regressions: string[] = []
  for (const sample of samples) {
    const baselineMB = baseline.totalMB[sample.step]
    if (baselineMB === undefined) continue
    const limitMB = Math.max(
      baselineMB * (1 + AllowedGrowth.factor),
      baselineMB + AllowedGrowth.minMB,
    )
    const change = `${sample.step}: ${sample.totalMB} MB (baseline ${baselineMB} MB, limit ${Math.round(limitMB)} MB)`
    console.log(change)
    if (sample.totalMB > limitMB) regressions.push(change)
  }
  expect(
    regressions,
    "Memory footprint grew significantly over MemoryFootprint.baseline.json. " +
      "If intended, update it: MEMORY_BASELINE_UPDATE=1 bun run test:e2e:memory",
  ).toEqual([])
})
