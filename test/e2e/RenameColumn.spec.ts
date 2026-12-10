import { test, expect } from "@playwright/test"
import path from "path"
import { fillCodeEditor } from "./utils"

test.beforeEach(async ({ page }) => {
  await page.goto("http://localhost:3000/")
  const fileChooserPromise = page.waitForEvent("filechooser")
  await page.getByTestId("fileInput").click()
  const fileChooser = await fileChooserPromise
  await fileChooser.setFiles(
    path.join(import.meta.dirname, "../files", "sample.csv"),
  )
  await expect(page.getByTestId("header_1_Name")).toBeVisible({
    timeout: 20_000,
  })
})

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

test(`Rename a plain column via the header menu`, async ({ page }) => {
  await openRenameDialog(page, "header_1_Name")

  // The dialog pre-fills the current name of the TARGET column
  const input = page.getByTestId("input-renameColumn")
  await expect(input).toHaveValue("Name")
  await input.fill("Full Name")
  await page.getByRole("button", { name: "Rename" }).click()

  await expect(page.getByTestId("header_1_Full Name")).toBeVisible()
  // Sibling columns are untouched
  await expect(page.getByTestId("header_2_Age")).toHaveText(/Age/)
})

test(`Renaming a transformer-added column targets that column`, async ({
  page,
}) => {
  test.setTimeout(90_000)
  // Insert a new column after Name (displayed index 2, "Name Trans") — same
  // flow as the sorting spec.
  await page.getByTestId("header_1_Name").hover()
  await page.getByTestId("headerBtn_1_Name").click()
  await page.getByTestId("menuEntry-Transform").click()
  await page.getByTestId("transform-new").click()
  await fillCodeEditor(page, "transformCodeInput", "return 'NEW ' + value")
  await page.getByTestId("btnTransformApply").click()
  const addedHeader = page.getByTestId("header_2_Name Trans")
  await expect(addedHeader).toBeVisible({ timeout: 15_000 })
  test.setTimeout(60_000)

  // Open the rename dialog on the ADDED column. The pre-fill must be the
  // added column's name — with the old implementation it read headerRow[2]
  // ("Age"), because transformer-added columns only exist in displayedHeader.
  await openRenameDialog(page, "header_2_Name Trans")
  const input = page.getByTestId("input-renameColumn")
  await expect(input).toHaveValue("Name Trans")
  await input.fill("Name Copy")
  await page.getByRole("button", { name: "Rename" }).click()

  await expect(page.getByTestId("header_2_Name Copy")).toBeVisible()
  // No index bleed into the surrounding columns
  await expect(page.getByTestId("header_1_Name")).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByTestId("header_3_Age")).toHaveText(/Age/)

  // The rename must survive a background recalculation: trigger the worker
  // path again (sort Age) and check the header afterwards.
  await page.getByTestId("header_3_Age").click()
  await expect(page.getByTestId("header_2_Name Copy")).toBeVisible()
  await expect(page.getByTestId("header_1_Name")).toBeVisible({
    timeout: 20_000,
  })
})

test(`Renaming the column BEFORE a transformer-added column keeps the added column intact`, async ({
  page,
}) => {
  test.setTimeout(90_000)
  // Add a column after Name first, so Name sits before an insertion point.
  await page.getByTestId("header_1_Name").hover()
  await page.getByTestId("headerBtn_1_Name").click()
  await page.getByTestId("menuEntry-Transform").click()
  await page.getByTestId("transform-new").click()
  await fillCodeEditor(page, "transformCodeInput", "return 'NEW ' + value")
  await page.getByTestId("btnTransformApply").click()
  await expect(page.getByTestId("header_2_Name Trans")).toBeVisible({
    timeout: 15_000,
  })

  // Renaming Name (index 1) must not touch the added column's header entry
  // (regression: index-keyed renames must apply to displayedHeader, and a
  // rename of an original column must not overwrite the spliced-in name).
  await openRenameDialog(page, "header_1_Name")
  await page.getByTestId("input-renameColumn").fill("Full Name")
  await page.getByRole("button", { name: "Rename" }).click()

  await expect(page.getByTestId("header_1_Full Name")).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByTestId("header_2_Name Trans")).toBeVisible()
  await expect(page.getByTestId("header_3_Age")).toBeVisible({
    timeout: 15_000,
  })
})

test(`Renaming a column FIRST, then adding a transformer column after an earlier column, keeps names aligned`, async ({
  page,
}) => {
  // Regression for the index-shift case: rename Age (index 2) first, then
  // insert a transformer column after Name (index 1). The rename is keyed by
  // display index and must shift along with the inserted column.
  await openRenameDialog(page, "header_2_Age")
  await page.getByTestId("input-renameColumn").fill("Years")
  await page.getByRole("button", { name: "Rename", exact: true }).click()
  await expect(page.getByTestId("header_2_Years")).toBeVisible()

  await page.getByTestId("header_1_Name").hover()
  await page.getByTestId("headerBtn_1_Name").click()
  await page.getByTestId("menuEntry-Transform").click()
  await page.getByTestId("transform-new").click()
  await fillCodeEditor(page, "transformCodeInput", "return 'NEW ' + value")
  await page.getByTestId("btnTransformApply").click()

  // After the insertion at index 1: Name Trans=2, Years (shifted)=3
  await expect(page.getByTestId("header_2_Name Trans")).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByTestId("header_3_Years")).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByTestId("header_2_Name Trans")).toContainText(
    "Name Trans",
  )
})

test(`Duplicate column names are rejected`, async ({ page }) => {
  await openRenameDialog(page, "header_1_Name")
  await page.getByTestId("input-renameColumn").fill("Age")
  await expect(page.getByTestId("renameDuplicateError")).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Rename", exact: true }),
  ).toBeDisabled()
  // Nothing changed
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("header_1_Name")).toBeVisible()
})

test(`Renaming to the same name is a no-op`, async ({ page }) => {
  await openRenameDialog(page, "header_1_Name")
  await page.getByTestId("input-renameColumn").fill("  Name  ")
  await page.getByRole("button", { name: "Rename", exact: true }).click()
  await expect(page.getByTestId("header_1_Name")).toBeVisible()
})
