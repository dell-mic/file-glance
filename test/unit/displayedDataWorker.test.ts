import { beforeAll, describe, expect, it } from "bun:test"

// The worker registers a message listener on import; capture it and its output
let handler: (event: { data: any }) => Promise<void>
let output: any

beforeAll(async () => {
  const g = globalThis as any
  const prevAdd = g.addEventListener
  const prevPost = g.postMessage
  g.addEventListener = (_type: string, h: any) => {
    handler = h
  }
  g.postMessage = (message: any) => {
    output = message
  }
  await import("@/worker/displayedDataWorker")
  g.addEventListener = prevAdd
  g.postMessage = (message: any) => {
    output = message
  }
  void prevPost
})

async function run(data: Record<string, any>) {
  await handler({
    data: {
      filters: [],
      search: "",
      searchOptions: { caseSensitive: false, regex: false },
      sortSetting: null,
      appliedFilterFunctionCode: null,
      requestId: 1,
      skipColumnInfos: true,
      ...data,
    },
  })
  return output
}

describe("displayedDataWorker as-new-column transformers", () => {
  it("keeps header and data aligned when inserting left of an earlier inserted column", async () => {
    // A was added first (new column after col 2), then B after col 1 —
    // home-page shifted A to 3 when B was added
    const out = await run({
      headerRow: ["h0", "h1", "h2", "h3"],
      allRows: [["v0", "v1", "v2", "v3"]],
      transformers: [
        {
          columnIndex: 3,
          transformerFunctionCode: "'A(' + value + ')'",
          asNewColumn: true,
          newColumnName: "A",
        },
        {
          columnIndex: 1,
          transformerFunctionCode: "'B(' + value + ')'",
          asNewColumn: true,
          newColumnName: "B",
        },
      ],
    })
    expect(out.displayedHeader).toEqual(["h0", "h1", "B", "h2", "A", "h3"])
    expect(out.displayedDataFiltered[0]).toEqual([
      "v0",
      "v1",
      "B(v1)",
      "v2",
      "A(v2)",
      "v3",
    ])
  })

  it("derives default new-column names from the displayed source column", async () => {
    const out = await run({
      headerRow: ["h0", "h1", "h2", "h3"],
      allRows: [["v0", "v1", "v2", "v3"]],
      transformers: [
        { columnIndex: 1, transformerFunctionCode: "value", asNewColumn: true },
        { columnIndex: 3, transformerFunctionCode: "value", asNewColumn: true },
      ],
    })
    expect(out.displayedHeader).toEqual([
      "h0",
      "h1",
      "h1_NEW",
      "h2",
      "h2_NEW",
      "h3",
    ])
  })
})

describe("displayedDataWorker renames", () => {
  const base = {
    headerRow: ["age", "name"],
    allRows: [
      [40, "x"],
      [20, "y"],
    ],
    transformers: [],
    renames: { 0: "years" },
  }

  it("filter functions work with original and renamed names", async () => {
    let out = await run({ ...base, appliedFilterFunctionCode: "row.age > 30" })
    expect(out.displayedDataFiltered).toEqual([[40, "x"]])
    out = await run({ ...base, appliedFilterFunctionCode: "row.years > 30" })
    expect(out.displayedDataFiltered).toEqual([[40, "x"]])
  })

  it("column-scoped search uses the displayed (renamed) name", async () => {
    const out = await run({ ...base, search: "years:20" })
    expect(out.displayedDataFiltered).toEqual([[20, "y"]])
  })
})
