import { describe, expect, it } from "bun:test"

import {
  applyTransformers,
  getDisplayedHeader,
  getTransformerExecutionOrder,
} from "@/transformerUtils"
import { compileTransformerCode, createRowProxy, Transformer } from "@/utils"

const header = ["A", "B", "C"]
const data = () => [
  ["a0", "b0", "c0"],
  ["a1", "b1", "c1"],
]

const t = (
  columnIndex: number,
  transformerFunctionCode: string,
  newColumnName?: string,
): Transformer => ({
  columnIndex,
  transformerFunctionCode,
  asNewColumn: newColumnName !== undefined,
  newColumnName,
})

function compile(transformers: Transformer[]) {
  return transformers.map((tr) => ({
    ...tr,
    transformer: compileTransformerCode(tr.transformerFunctionCode)
      .transformer!,
  }))
}

/** Same pipeline as displayedDataWorker */
function run(transformers: Transformer[], rows = data(), headerRow = header) {
  const unrenamed = getDisplayedHeader(headerRow, transformers)
  const proxied = rows.map((r) => createRowProxy(r, unrenamed))
  const originals: any[][] = []
  const result = applyTransformers(
    proxied,
    compile(transformers),
    unrenamed,
    originals,
  )
  return {
    header: unrenamed,
    rows: result.map((r) => Array.from(r)),
    originals,
    ...getTransformerExecutionOrder(transformers, unrenamed),
  }
}

/** The previous row-wise column walk, as reference for unchanged behaviour */
function legacyApply(transformers: Transformer[], rows = data()) {
  const unrenamed = getDisplayedHeader(header, transformers)
  const all = rows.map((r) => createRowProxy(r, unrenamed))
  const compiled = compile(transformers)
  for (const [rowIndex, row] of all.entries()) {
    for (const columnIndex of row.keys()) {
      for (const tr of compiled) {
        if (tr.columnIndex !== columnIndex) continue
        const v = tr.transformer(
          row[columnIndex],
          columnIndex,
          rowIndex,
          unrenamed[columnIndex],
          all,
          row[columnIndex],
        )
        if (tr.asNewColumn) row.splice(columnIndex + 1, 0, v)
        else row[columnIndex] = v
      }
    }
  }
  return all.map((r) => Array.from(r))
}

describe("transformers without forward references: unchanged behaviour", () => {
  const cases: Record<string, Transformer[]> = {
    "in place": [t(0, "value + 1"), t(2, "value + 2")],
    "same column, array order": [t(1, "value + 'x'"), t(1, "value + 'y'")],
    "inserts + transformer on inserted column": [
      t(0, "value + '!'", "A2"),
      t(1, "value + '?'"),
      t(2, "value + '#'", "B2"),
    ],
    "insert at lower column added later": [
      t(3, "value + '1'"), // on C, shifted by the insert after A
      t(0, "value + '2'", "N"),
    ],
    "reads original columns by name (left transformed, right pristine)": [
      t(0, "value + '+'"),
      t(1, "allRows[rowIndex].A + allRows[rowIndex].C"),
      t(2, "value + '*'"),
    ],
  }
  for (const [name, transformers] of Object.entries(cases)) {
    it(name, () => {
      expect(run(transformers).rows).toEqual(legacyApply(transformers))
    })
  }

  it("keeps the default order (column ascending, then array order)", () => {
    const transformers = [t(2, "1"), t(0, "2"), t(2, "3"), t(1, "4", "X")]
    expect(run(transformers).order).toEqual([1, 3, 0, 2])
  })
})

describe("forward references to inserted columns", () => {
  // #0 on A reads X, which #1 (further right, later in the list) inserts
  // after B: final header A, B, X, C
  const forward = (code: string) => [t(0, code), t(1, "value + '!'", "X")]

  it("reads the inserted column instead of the existing column at its index", () => {
    const code = "value + '|' + allRows[rowIndex]['X']"
    // Before the fix, index 2 still held C in the unspliced row
    expect(legacyApply(forward(code))[0][0]).toBe("a0|c0")
    const result = run(forward(code))
    expect(result.header).toEqual(["A", "B", "X", "C"])
    expect(result.order).toEqual([1, 0])
    expect(result.rows).toEqual([
      ["a0|b0!", "b0", "b0!", "c0"],
      ["a1|b1!", "b1", "b1!", "c1"],
    ])
  })

  it("detects dot access", () => {
    const result = run(forward("value + '|' + allRows[rowIndex].X"))
    expect(result.rows[1][0]).toBe("a1|b1!")
  })

  it("reads the inserted column instead of undefined (insert at the end)", () => {
    const transformers = [t(0, "value + '|' + allRows[rowIndex]['X']")]
    transformers.push(t(2, "value + '!'", "X")) // after C: A, B, C, X
    expect(legacyApply(transformers)[0][0]).toBe("a0|undefined")
    expect(run(transformers).rows[0]).toEqual(["a0|c0!", "b0", "c0", "c0!"])
  })

  it("name collides with an existing column: proxy's first occurrence wins", () => {
    // New column "C" after A shadows the original C: A, C(new), B, C
    const transformers = [
      t(2, "value + '|' + allRows[rowIndex]['C']"), // on B (index 2 after it)
      t(0, "value + '!'", "C"),
    ]
    // Already ordered by column, so this case worked before, too
    expect(run(transformers).rows[0]).toEqual(["a0", "a0!", "b0|a0!", "c0"])

    // Reader left of the insert: new "C" after B → A, B, C(new), C
    const forwardCollision = [
      t(0, "value + '|' + allRows[rowIndex]['C']"),
      t(1, "value + '!'", "C"),
    ]
    expect(legacyApply(forwardCollision)[0][0]).toBe("a0|c0") // the old C
    expect(run(forwardCollision).rows[0]).toEqual(["a0|b0!", "b0", "b0!", "c0"])
  })

  it("a new column shadowed by an existing name is no dependency", () => {
    // New column named "A" after B: the proxy resolves "A" to the original A
    const transformers = [
      t(0, "value + '+'"),
      t(3, "allRows[rowIndex]['A'] + value"), // on C (index 3 after the insert)
      t(1, "value + '!'", "A"),
    ]
    const result = run(transformers)
    expect(result.order).toEqual([0, 2, 1])
    expect(result.rows[0]).toEqual(["a0+", "b0", "b0!", "a0+c0"])
  })

  it("pulls the producer's prerequisites and transformers on the column forward", () => {
    const transformers = [
      t(0, "value + '|' + allRows[rowIndex].X"), // on A
      t(1, "value.toUpperCase()"), // on B, before the insert
      t(1, "value + '!'", "X"), // X from (uppercased) B
      t(2, "value + '?'"), // on X
    ]
    const result = run(transformers)
    expect(result.order).toEqual([1, 2, 3, 0])
    expect(result.rows[0]).toEqual(["a0|B0!?", "B0", "B0!?", "c0"])
    // originalValue of the inserted cell is the produced value
    expect(result.originals[0][2]).toBe("B0!")
  })

  it("aligns other rows via allRows (original column right of an insert)", () => {
    const transformers = [
      t(
        0,
        "value + '|' + (allRows[rowIndex + 1] ? allRows[rowIndex + 1].C : '-')",
      ),
      t(1, "value + '!'", "X"),
    ]
    // Before: the next row wasn't spliced yet, so its "C" index was empty
    expect(legacyApply(transformers)[0][0]).toBe("a0|undefined")
    expect(run(transformers).rows.map((r) => r[0])).toEqual(["a0|c1", "a1|-"])
  })

  it("circular references: no hang, undefined instead of a wrong column", () => {
    // X (after A) reads Y, Y (after B) reads X: A, X, B, Y, C
    const transformers = [
      t(0, "value + '|' + allRows[rowIndex].Y", "X"),
      t(2, "value + '|' + allRows[rowIndex].X", "Y"), // B is index 2
    ]
    const result = run(transformers)
    expect(result.cyclic).toEqual([0, 1])
    expect(result.order).toEqual([1, 0])
    // Y runs first (pulled forward by X) and sees X not computed yet
    expect(result.rows[0]).toEqual([
      "a0",
      "a0|b0|undefined",
      "b0",
      "b0|undefined",
      "c0",
    ])
  })

  it("self-reference to the own new column is no cycle", () => {
    const result = run([t(0, "allRows[rowIndex].X ?? value", "X")])
    expect(result.cyclic).toEqual([])
    expect(result.rows[0]).toEqual(["a0", "a0", "b0", "c0"])
  })
})
