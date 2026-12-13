import { test, expect, Page } from "@playwright/test"
import path from "path"

// Fixture: test/files/stats_sample.json (see PivotAndStats.spec.ts for the
// data layout): Category/Region/Sales/Flag × 6 rows.
//
// Regression coverage for renamed columns in the Pivot Chart. Renames are
// display-level only — row proxies keep the ORIGINAL header names — so the
// pivot must resolve fields via column index, never by name:
//   • Grouped bar (Bar + non-numeric y) used to access rows by the renamed
//     name on original-name proxies → every row skipped → empty chart.
//   • The name→index lookups used non-null assertions that crashed once a
//     stored name no longer existed.

const FILE = path.join(import.meta.dirname, "../files", "stats_sample.json")

test.beforeEach(async ({ page }) => {
  await page.goto("http://localhost:3000/")
  await page.setViewportSize({ width: 1600, height: 1200 })
  const fileChooserPromise = page.waitForEvent("filechooser")
  await page.getByTestId("fileInput").click()
  const fileChooser = await fileChooserPromise
  await fileChooser.setFiles(FILE)
  await expect(page.getByTestId("header_1_Region")).toBeVisible({
    timeout: 20_000,
  })
})

/** Opens the Radix Select whose control group is labeled `label`, picks `option`. */
async function pickSelectOption(page: Page, label: string, option: string) {
  // Structure: <div><label>{label}</label><button trigger/></div>
  const group = page.locator("label", { hasText: label }).locator("xpath=..")
  await group.locator("button").first().click()
  await page.getByRole("option", { name: option, exact: true }).click()
}

/** X-axis tick value labels in DOM order (= data order, which follows the sort). */
async function xTickTexts(page: Page): Promise<string[]> {
  const texts = await page
    .locator(".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value")
    .allTextContents()
  return texts.map((t) => t.trim()).filter((t) => t.length > 0)
}

const openRenameDialog = async (
  page: import("@playwright/test").Page,
  columnButton: string,
) => {
  // Worker recalculations can replace the header row mid-interaction, which
  // drops the CSS hover state of the menu button — hover and click in one go,
  // and retry once if the menu did not open.
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.getByTestId(columnButton).hover()
    await page
      .getByTestId(columnButton.replace("header_", "headerBtn_"))
      .click()
    const entry = page.getByTestId("menuEntry-Rename column")
    try {
      await entry.waitFor({ state: "visible", timeout: 3000 })
      break
    } catch {
      /* retry */
    }
  }
  await page.getByTestId("menuEntry-Rename column").click()
  await expect(page.getByTestId("input-renameColumn")).toBeVisible({
    timeout: 5000,
  })
}

async function renameColumn(
  page: Page,
  currentName: string,
  index: number,
  newName: string,
) {
  await openRenameDialog(page, `header_${index}_${currentName}`)
  await page.getByTestId("input-renameColumn").fill(newName)
  await page.getByRole("button", { name: "Rename" }).click()
  await expect(page.getByTestId(`header_${index}_${newName}`)).toBeVisible()
}

test(`Grouped bar renders after renaming the x and y columns`, async ({
  page,
}) => {
  // Rename both the future x (Region) and y (Category) columns before the
  // pivot sees them — with the old name-based row access the grouped-bar
  // path looked up the renamed names on original-name proxies and silently
  // produced an empty chart.
  await renameColumn(page, "Region", 1, "Zone")
  await renameColumn(page, "Category", 0, "Kind")

  await page.getByTestId("btnVisualView").click()
  await page.getByRole("tab", { name: "Pivot Chart" }).click()

  // yField → Kind (non-numeric) forces Count + grouped bar
  await pickSelectOption(page, "X-Axis Field", "Zone (String)")
  await pickSelectOption(page, "Y-Axis Field", "Kind (String)")
  await expect(
    page.getByText("Count of Kind by Zone", { exact: true }),
  ).toBeVisible()
  // 3 y series (A,B,C) × 2 x groups (North,South) = 6 bar rectangles
  await expect(page.locator(".recharts-bar-rectangle")).toHaveCount(6)
  expect(await xTickTexts(page)).toEqual(["North", "South"])
})

test(`Renamed numeric y and x columns aggregate correctly`, async ({
  page,
}) => {
  await renameColumn(page, "Sales", 2, "Revenue")
  await renameColumn(page, "Region", 1, "Zone")

  await page.getByTestId("btnVisualView").click()
  await page.getByRole("tab", { name: "Pivot Chart" }).click()

  // Defaults pick the first numeric column for y (now "Revenue") and the
  // preferred "region" name match no longer applies, so x is re-picked.
  await pickSelectOption(page, "X-Axis Field", "Zone (String)")
  await expect(
    page.getByText("Count of Revenue by Zone", { exact: true }),
  ).toBeVisible()
  await expect(page.locator(".recharts-bar-rectangle")).toHaveCount(2)

  await pickSelectOption(page, "Aggregation Method", "Sum")
  await expect(
    page.getByText("Sum of Revenue by Zone", { exact: true }),
  ).toBeVisible()
  // South(120) > North(90) → desc → South, North
  expect(await xTickTexts(page)).toEqual(["South", "North"])
})

/**
 * Drops a synthetic .fg.json transformer file onto the app while the Pivot
 * Chart tab is open — the drop handler is global, so this is the one path
 * that changes the column structure while PivotChart stays mounted. The
 * pivot must keep its selection on the same columns across the resulting
 * index shift (mirrors the filter/hiddenColumns shift in home-page's
 * onTransformerAdded).
 */
async function dropTransformerFile(page: Page, transformerExport: object) {
  await page.evaluate((payload) => {
    const file = new File([JSON.stringify(payload)], "Shift.fg.json", {
      type: "application/json",
    })
    const fakeDataTransfer = { items: [], files: [file] }
    const ev = new DragEvent("drop", { bubbles: true, cancelable: true })
    Object.defineProperty(ev, "dataTransfer", { value: fakeDataTransfer })
    const target = document.querySelector('[data-testid="DataContentWrapper"]')
    if (!target) throw new Error("DataContentWrapper not found")
    target.dispatchEvent(ev)
  }, transformerExport)
}

test(`Pivot selection follows its columns when a dropped transformer inserts and removes a column`, async ({
  page,
}) => {
  // Defaults are already Region (index 1) / Sales (index 2); select them
  // explicitly so the test is independent of default-picking.
  await page.getByTestId("btnVisualView").click()
  await page.getByRole("tab", { name: "Pivot Chart" }).click()
  await pickSelectOption(page, "X-Axis Field", "Region (String)")
  await pickSelectOption(page, "Y-Axis Field", "Sales (Number)")
  await expect(
    page.getByText("Count of Sales by Region", { exact: true }),
  ).toBeVisible()

  // Insert: transform Category (column 0) as new column → "Category_NEW"
  // splices in at index 1, shifting Region to 2 and Sales to 3. Without the
  // shift the selection would silently land on Category_NEW (non-numeric →
  // title changes to "Count of Category_NEW by Region").
  await dropTransformerFile(page, {
    v: 1,
    transformers: [
      {
        columnIndex: 0,
        transformerFunctionCode: "return value + '_x'",
        asNewColumn: true,
        newColumnName: "Category_NEW",
      },
    ],
    filters: [],
  })
  await expect(page.getByTestId("valueInspector_1_Category_NEW")).toBeVisible()
  await expect(
    page.getByText("Count of Sales by Region", { exact: true }),
  ).toBeVisible()
  // Count of Sales per region: 3 North rows, 3 South rows → 2 bars
  await expect(page.locator(".recharts-bar-rectangle")).toHaveCount(2)

  // Remove: an empty transformer set un-splices the column, shifting Region
  // and Sales back left. Without the shift the selection would silently land
  // on Flag/Sales ("Count of Flag by Sales").
  await dropTransformerFile(page, { v: 1, transformers: [], filters: [] })
  await expect(page.getByTestId("valueInspector_1_Region")).toBeVisible()
  await expect(
    page.getByText("Count of Sales by Region", { exact: true }),
  ).toBeVisible()
  await expect(page.locator(".recharts-bar-rectangle")).toHaveCount(2)
})
