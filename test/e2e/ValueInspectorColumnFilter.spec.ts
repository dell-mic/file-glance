import { test, expect, Page } from "@playwright/test"

// 20 columns c00..c19 (> COLUMN_FILTER_THRESHOLD, so the filter bar is shown)
const COLUMN_COUNT = 20
const header = Array.from(
  { length: COLUMN_COUNT },
  (_, i) => `c${String(i).padStart(2, "0")}`,
)
const csv =
  [
    header.join(","),
    ...[1, 2, 3].map((r) => header.map(() => r).join(",")),
  ].join("\n") + "\n"

const loadWideFile = async (page: Page) => {
  await page.goto("http://localhost:3000/")
  const fileChooserPromise = page.waitForEvent("filechooser")
  await page.getByTestId("fileInput").click()
  const fileChooser = await fileChooserPromise
  await fileChooser.setFiles({
    name: "wide.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  })
  await expect(page.getByTestId("header_1_c01")).toBeVisible({
    timeout: 20_000,
  })
}

const counts = (page: Page) => page.getByTestId("ValueInspectorColumnCounts")
const filterInput = (page: Page) => page.getByLabel("Filter columns")

test.beforeEach(async ({ page }) => {
  await loadWideFile(page)
})

test(`Hide all right after typing acts on the typed filter (no debounce race)`, async ({
  page,
}) => {
  // Type and click immediately, without waiting for the list debounce. Before
  // the fix the click used the still empty debounced filter and hid ALL
  // columns but one.
  await filterInput(page).fill("c1")
  await page.getByRole("button", { name: "Hide all" }).click()
  // c10..c19 = 10 matching columns. Non-matching ones stay visible, so all
  // matching ones get hidden (not 19 columns as with the empty filter)
  await expect(counts(page)).toHaveText("20 Spalten / 10 sichtbar / 0 Treffer")
  await expect(page.getByTestId("header_0_c00")).toBeVisible()
  await expect(page.getByTestId("header_19_c19")).toHaveCount(0)

  // Now every visible column matches "c0": the LAST matching one stays
  await filterInput(page).fill("c0")
  await page.getByRole("button", { name: "Hide all" }).click()
  await expect(counts(page)).toHaveText("20 Spalten / 1 sichtbar / 1 Treffer")
  await expect(page.getByTestId("header_9_c09")).toBeVisible()
  await expect(page.getByTestId("header_0_c00")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Hide all" })).toBeDisabled()
})

test(`Hide all without filter keeps exactly one column; Show all restores`, async ({
  page,
}) => {
  await page.getByRole("button", { name: "Hide all" }).click()
  await expect(counts(page)).toHaveText("20 Spalten / 1 sichtbar")
  await expect(page.getByRole("button", { name: "Hide all" })).toBeDisabled()
  await page.getByRole("button", { name: "Show all" }).click()
  await expect(counts(page)).toHaveText("20 Spalten / 20 sichtbar")
  await expect(page.getByRole("button", { name: "Show all" })).toBeDisabled()
})

test(`Column filter survives a column rename (inspector remount)`, async ({
  page,
}) => {
  await filterInput(page).fill("c0")
  await expect(counts(page)).toHaveText("20 Spalten / 20 sichtbar / 10 Treffer")

  await page.getByTestId("header_5_c05").hover()
  await page.getByTestId("headerBtn_5_c05").click()
  await page.getByTestId("menuEntry-Rename column").click()
  await page.getByTestId("input-renameColumn").fill("renamed")
  await page.getByRole("button", { name: "Rename" }).click()
  await expect(page.getByTestId("header_5_renamed")).toBeVisible()

  await expect(filterInput(page)).toHaveValue("c0")
  // Counted by the new displayed name: "renamed" no longer matches "c0"
  await expect(counts(page)).toHaveText("20 Spalten / 20 sichtbar / 9 Treffer")
})
