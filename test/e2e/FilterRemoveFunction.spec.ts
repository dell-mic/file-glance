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
})

// "Remove function" clears only the applied filter function — search and
// column filters must stay intact (unlike the header clear-all ✕, which
// wipes everything).
test(`Filter dialog Remove function button clears only the function`, async ({
  page,
}) => {
  // Search first: "canada" matches 13 rows (default case-insensitive)
  await page.getByTestId("searchInput").fill("canada")
  const trigger = page.getByTestId("filterExplanationTrigger")
  await expect(trigger).toHaveText("13 filtered")

  // Apply a filter function on top of the search
  await page.getByTestId("btnFilter").click()
  await fillCodeEditor(
    page,
    "filterCodeInput",
    'return parseInt(row["Age"]) >= 45',
  )
  await page.waitForTimeout(600)
  await expect(page.getByTestId("btnFilterApply")).toBeEnabled()
  await page.getByTestId("btnFilterApply").click()
  await expect(page.locator("#filterDialog")).not.toBeVisible()

  // 13 canada rows, 2 of them with Age >= 45
  await expect(trigger).toHaveText("2 filtered")
  await trigger.hover()
  const card = page.getByTestId("filterExplanationCard")
  await expect(card).toContainText("function")
  await page.mouse.move(0, 0)

  // Reopen the dialog: Remove button is shown while a function is applied
  await page.getByTestId("btnFilter").click()
  const remove = page.getByTestId("btnFilterRemove")
  await expect(remove).toBeVisible()
  await remove.click()
  await expect(page.locator("#filterDialog")).not.toBeVisible()

  // Search-only state is restored: count back to 13, no function clause
  await expect(trigger).toHaveText("13 filtered")
  await trigger.hover()
  await expect(card).toContainText("search")
  await expect(card).not.toContainText("function")
  await page.mouse.move(0, 0)

  // Reopened dialog has no Remove button and an empty editor
  await page.getByTestId("btnFilter").click()
  await expect(page.getByTestId("btnFilterRemove")).toHaveCount(0)
  await expect(
    page.getByTestId("filterCodeInput").locator(".view-lines"),
  ).toHaveText("")
})
