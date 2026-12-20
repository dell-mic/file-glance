import { expect, describe, it } from "bun:test"

import { countValues, countValueTotals } from "@/utils"

describe("countValues", () => {
  it("counts basic value occurrences per column", () => {
    const headers = ["col"]
    const input = [["a"], ["b"], ["a"]]
    const infos = countValues(headers, input, input)
    const counts = infos[0].columnValues
    expect(counts).toHaveLength(2)
    expect(counts.find((cv) => cv.valueName === "a")?.valueCountTotal).toBe(2)
    expect(counts.find((cv) => cv.valueName === "b")?.valueCountTotal).toBe(1)
  })

  it("counts values that collide with Object.prototype property names", () => {
    const headers = ["col"]
    const input = [
      ["__proto__"],
      ["constructor"],
      ["toString"],
      ["normal"],
      ["normal"],
    ]
    const infos = countValues(headers, input, input)
    const counts = infos[0].columnValues
    expect(counts).toHaveLength(4)
    expect(
      counts.find((cv) => cv.valueName === "__proto__")?.valueCountTotal,
    ).toBe(1)
    expect(
      counts.find((cv) => cv.valueName === "constructor")?.valueCountTotal,
    ).toBe(1)
    expect(
      counts.find((cv) => cv.valueName === "toString")?.valueCountTotal,
    ).toBe(1)
    expect(
      counts.find((cv) => cv.valueName === "normal")?.valueCountTotal,
    ).toBe(2)
  })

  it("does not pollute Object.prototype", () => {
    countValues(["col"], [["__proto__"]], [["__proto__"]])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(({} as any).valueCountTotal).toBeUndefined()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(({} as any).valueCountFiltered).toBeUndefined()
  })

  it("takes preTransformValue from originalRows for transformer-touched cells", () => {
    const headers = ["col"]
    const input = [["TRANSFORMED"], ["TRANSFORMED"]]
    // Shape mirrors the worker: sparse arrays, only touched (row, column) set
    const originalRows: any[][] = []
    originalRows[0] = []
    originalRows[0][0] = "pristine"
    originalRows[1] = []
    originalRows[1][0] = "pristine"
    const infos = countValues(headers, input, input, originalRows)
    expect(infos[0].columnValues[0].value).toBe("TRANSFORMED")
    expect(infos[0].columnValues[0].preTransformValue).toBe("pristine")
  })

  it("falls back to the current value for cells without a captured original", () => {
    const headers = ["col"]
    const input = [["a"], ["b"]]
    const originalRows: any[][] = [[], []]
    const infos = countValues(headers, input, input, originalRows)
    const counts = infos[0].columnValues
    expect(counts.find((cv) => cv.valueName === "a")?.preTransformValue).toBe(
      "a",
    )
    expect(counts.find((cv) => cv.valueName === "b")?.preTransformValue).toBe(
      "b",
    )
  })

  it("preserves a pristine null instead of falling back to the transformed value", () => {
    const headers = ["col"]
    const input = [["filled"]]
    const originalRows: any[][] = [[]]
    originalRows[0][0] = null
    const infos = countValues(headers, input, input, originalRows)
    expect(infos[0].columnValues[0].value).toBe("filled")
    expect(infos[0].columnValues[0].preTransformValue).toBeNull()
  })
})

describe("countValues with precomputed totals", () => {
  const header = ["name", "tags", "n"]
  const rows = [
    ["a", ["x", "y"], 1],
    ["b", [], "1"],
    ["a", ["x"], null],
    ["__proto__", ["constructor"], 2.5],
  ]

  it("equals counting from scratch, for every filtered subset", () => {
    const totals = countValueTotals(header.length, rows)
    const subsets = [rows, [], [rows[0]], [rows[3], rows[1]], rows.slice(1)]
    for (const filtered of subsets) {
      expect(countValues(header, rows, filtered, undefined, totals)).toEqual(
        countValues(header, rows, filtered),
      )
    }
  })

  it("is not changed by being reused", () => {
    const totals = countValueTotals(header.length, rows)
    const first = countValues(header, rows, [rows[0]], undefined, totals)
    const snapshot = structuredClone(first)
    countValues(header, rows, rows, undefined, totals)
    countValues(header, rows, [rows[2]], undefined, totals)
    expect(first).toEqual(snapshot)
  })

  it("recounts when the totals are for another column count", () => {
    const totals = countValueTotals(2, rows)
    expect(countValues(header, rows, rows, undefined, totals)).toEqual(
      countValues(header, rows, rows),
    )
  })
})
