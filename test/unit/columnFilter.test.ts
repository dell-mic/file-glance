import { expect, describe, it } from "bun:test"

import {
  COLUMN_FILTER_THRESHOLD,
  columnMatchesFilter,
  filterColumns,
  formatColumnFilterCounts,
  getColumnFilterCounts,
  hideAllColumns,
  showAllColumns,
} from "../../src/columnFilter"

const names = [
  "id",
  "First Name",
  "Last Name",
  "email",
  "EMAIL_verified",
  "city",
  "zip",
  "country",
]
const columns = names.map((columnName, columnIndex) => ({
  columnName,
  columnIndex,
}))

describe("columnMatchesFilter", () => {
  it("matches case-insensitively on substrings", () => {
    expect(columnMatchesFilter("First Name", "name")).toBe(true)
    expect(columnMatchesFilter("First Name", "FIRST")).toBe(true)
    expect(columnMatchesFilter("EMAIL_verified", "Email")).toBe(true)
    expect(columnMatchesFilter("city", "zip")).toBe(false)
  })

  it("treats empty / whitespace-only filter as match-all and trims", () => {
    expect(columnMatchesFilter("anything", "")).toBe(true)
    expect(columnMatchesFilter("anything", "   ")).toBe(true)
    expect(columnMatchesFilter("city", "  CIT ")).toBe(true)
  })

  it("treats regex special characters literally (substring, not regex)", () => {
    expect(columnMatchesFilter("price.net", ".")).toBe(true)
    expect(columnMatchesFilter("pricenet", ".")).toBe(false)
    expect(columnMatchesFilter("a[1]", "[1]")).toBe(true)
    expect(columnMatchesFilter("abc", "a*")).toBe(false)
    expect(columnMatchesFilter("a*b", "A*")).toBe(true)
    expect(columnMatchesFilter("x", "(")).toBe(false)
    expect(columnMatchesFilter("first-name", "t-n")).toBe(true)
  })

  it("matches Unicode case-insensitively and across NFC/NFD forms", () => {
    expect(columnMatchesFilter("Größe", "GRÖSSE".slice(0, 3))).toBe(true)
    expect(columnMatchesFilter("ÄRGER", "ärg")).toBe(true)
    const nfd = "Cafe\u0301" // "Café" decomposed (e.g. macOS-generated)
    expect(columnMatchesFilter(nfd, "café")).toBe(true)
    expect(columnMatchesFilter("Café", "cafe\u0301")).toBe(true)
  })

  it("keeps inner whitespace of the filter", () => {
    expect(columnMatchesFilter("First Name", " t n ")).toBe(true)
    expect(columnMatchesFilter("FirstName", " t n ")).toBe(false)
  })

  it("handles non-string column names", () => {
    expect(columnMatchesFilter(123 as any, "12")).toBe(true)
    expect(columnMatchesFilter(undefined as any, "x")).toBe(false)
  })
})

describe("filterColumns", () => {
  it("returns only matching columns (renamed displayed names)", () => {
    expect(filterColumns(columns, "email").map((c) => c.columnIndex)).toEqual([
      3, 4,
    ])
  })

  it("returns all columns without filter", () => {
    expect(filterColumns(columns, "")).toBe(columns)
  })
})

describe("getColumnFilterCounts / formatColumnFilterCounts", () => {
  it("counts total and visible without filter", () => {
    const counts = getColumnFilterCounts(columns, [1, 5], "")
    expect(counts).toEqual({ total: 8, visible: 6, matching: null })
    expect(formatColumnFilterCounts(counts)).toBe("8 Spalten / 6 sichtbar")
  })

  it("counts only visible matching columns as Treffer", () => {
    // "name" matches 1 (hidden) and 2 (visible)
    const counts = getColumnFilterCounts(columns, [1, 5], "NAME")
    expect(counts).toEqual({ total: 8, visible: 6, matching: 1 })
    expect(formatColumnFilterCounts(counts)).toBe(
      "8 Spalten / 6 sichtbar / 1 Treffer",
    )
  })

  it("ignores hidden indexes of unknown columns in the visible count", () => {
    expect(getColumnFilterCounts(columns, [99], "").visible).toBe(8)
  })

  it("counts duplicate hidden indexes (e.g. from imported links) once", () => {
    expect(getColumnFilterCounts(columns, [1, 1, 5], "")).toEqual({
      total: 8,
      visible: 6,
      matching: null,
    })
  })

  it("counts by displayed (renamed) name, not original name", () => {
    const renamed = columns.map((c) =>
      c.columnIndex === 0 ? { ...c, columnName: "customer_email" } : c,
    )
    expect(getColumnFilterCounts(renamed, [], "email").matching).toBe(3)
    // the original name "id" no longer matches
    expect(getColumnFilterCounts(renamed, [], "id").matching).toBe(0)
  })
})

describe("hideAllColumns", () => {
  it("hides all visible columns but keeps the last one visible without filter", () => {
    const next = hideAllColumns(columns, [], "")
    expect(next).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(getColumnFilterCounts(columns, next, "").visible).toBe(1)
  })

  it("with filter only hides matching visible columns", () => {
    const hidden = [5]
    const next = hideAllColumns(columns, hidden, "email")
    expect(next.slice().sort()).toEqual([3, 4, 5])
    // non-matching columns keep their state
    for (const i of [0, 1, 2, 6, 7]) expect(next.includes(i)).toBe(false)
    expect(next.includes(5)).toBe(true)
  })

  it("keeps the last matching column visible when the filter matches all visible columns", () => {
    // only 3 and 4 visible, both match "email"
    const hidden = [0, 1, 2, 5, 6, 7]
    const next = hideAllColumns(columns, hidden, "email")
    expect(getColumnFilterCounts(columns, next, "").visible).toBe(1)
    expect(next.includes(3)).toBe(true)
    expect(next.includes(4)).toBe(false)
  })

  it("hides every matching column when non-matching ones stay visible", () => {
    const next = hideAllColumns(columns, [], "name")
    expect(next).toEqual([1, 2])
  })

  it("does not duplicate already hidden indexes", () => {
    const next = hideAllColumns(columns, [3], "email")
    expect(next).toEqual([3, 4])
  })

  it("is a no-op (same reference) when only one column is visible", () => {
    const hidden = [0, 1, 2, 3, 4, 5, 6]
    expect(hideAllColumns(columns, hidden, "")).toBe(hidden)
    expect(hideAllColumns(columns, hidden, "country")).toBe(hidden)
  })

  it("is a no-op when nothing visible matches", () => {
    const hidden = [3, 4]
    expect(hideAllColumns(columns, hidden, "email")).toBe(hidden)
  })
})

describe("showAllColumns", () => {
  it("shows all hidden columns without filter, keeping unknown indexes", () => {
    expect(showAllColumns(columns, [1, 3, 99], "")).toEqual([99])
  })

  it("with filter only shows matching hidden columns", () => {
    expect(showAllColumns(columns, [1, 3, 4, 6], "EMAIL")).toEqual([1, 6])
  })

  it("is a no-op (same reference) when nothing to show", () => {
    const hidden = [1, 6]
    expect(showAllColumns(columns, hidden, "email")).toBe(hidden)
    const none: number[] = []
    expect(showAllColumns(columns, none, "")).toBe(none)
  })

  it("round-trips hide all / show all", () => {
    const hidden = hideAllColumns(columns, [], "")
    expect(showAllColumns(columns, hidden, "")).toEqual([])
  })
})

describe("COLUMN_FILTER_THRESHOLD", () => {
  it("is 15 (bar shown for > 15 columns)", () => {
    expect(COLUMN_FILTER_THRESHOLD).toBe(15)
  })
})
