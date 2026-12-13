import { describe, expect, it } from "bun:test"

import {
  getDisplayedHeader,
  getInsertedColumnIndex,
  getTransformerRemovalImpact,
  removeAllTransformers,
  removeTransformer,
  spliceRemovedColumns,
  TransformerViewState,
} from "@/transformerUtils"
import type { Transformer } from "@/utils"

const header = ["A", "B", "C", "D"]

const inPlace = (columnIndex: number): Transformer => ({
  columnIndex,
  transformerFunctionCode: "return value.toUpperCase()",
})
const asNew = (columnIndex: number, newColumnName?: string): Transformer => ({
  columnIndex,
  transformerFunctionCode: "return value + '!'",
  asNewColumn: true,
  newColumnName,
})

/**
 * Mirrors `onTransformerAdded` in home-page.tsx: an asNewColumn transformer
 * at c shifts every index > c by +1.
 */
function addTransformer(
  state: TransformerViewState,
  e: Transformer,
): TransformerViewState {
  const shift = (i: number) => (e.asNewColumn && i > e.columnIndex ? i + 1 : i)
  return {
    transformers: [
      ...state.transformers.map((t) => ({
        ...t,
        columnIndex: shift(t.columnIndex),
      })),
      e,
    ],
    filters: state.filters.map((f) => ({
      ...f,
      columnIndex: shift(f.columnIndex),
    })),
    hiddenColumns: state.hiddenColumns.map(shift),
    openAccordions: state.openAccordions.map(shift),
    sortSetting: state.sortSetting && {
      ...state.sortSetting,
      columnIndex: shift(state.sortSetting.columnIndex),
    },
    columnRenames: Object.fromEntries(
      Object.entries(state.columnRenames).map(([k, v]) => [
        shift(Number(k)),
        v,
      ]),
    ),
  }
}

const baseState: TransformerViewState = {
  transformers: [],
  // Filter on D (index 3), sort by C (2), hidden D (3), open accordions on
  // A (0) and D (3), D renamed — all right of / left of the insert point
  filters: [{ columnIndex: 3, filterValues: [{ value: "x", included: true }] }],
  hiddenColumns: [3],
  openAccordions: [0, 3],
  sortSetting: { columnIndex: 2, sortOrder: "asc" },
  columnRenames: { 1: "B renamed", 3: "D renamed" },
}

describe("removeTransformer: inserting transformer", () => {
  it("reverts all index shifts of an asNewColumn insert", () => {
    // Insert after B (index 1): C, D shift from 2, 3 to 3, 4
    const withInsert = addTransformer(baseState, asNew(1, "B2"))
    expect(withInsert.sortSetting?.columnIndex).toBe(3)
    expect(withInsert.hiddenColumns).toEqual([4])
    expect(Object.keys(withInsert.columnRenames)).toEqual(["1", "4"])

    const result = removeTransformer(withInsert, 0)

    expect(result.transformers).toEqual([])
    expect(result.removedColumns).toEqual([2])
    expect(result.removedTransformerCount).toBe(1)
    // Everything is back at its pre-insert index
    expect(result.filters).toEqual(baseState.filters)
    expect(result.hiddenColumns).toEqual(baseState.hiddenColumns)
    expect(result.openAccordions).toEqual(baseState.openAccordions)
    expect(result.sortSetting).toEqual(baseState.sortSetting)
    expect(result.columnRenames).toEqual(baseState.columnRenames)
  })

  it("keeps later transformers pointed at their column", () => {
    let state = addTransformer(baseState, asNew(1, "B2"))
    state = addTransformer(state, inPlace(4)) // D after the shift
    const result = removeTransformer(state, 0)
    expect(result.transformers).toEqual([inPlace(3)])
  })

  it("drops state that lived on the removed column", () => {
    let state = addTransformer(baseState, asNew(1, "B2"))
    state = {
      ...state,
      hiddenColumns: [...state.hiddenColumns, 2],
      openAccordions: [...state.openAccordions, 2],
      sortSetting: { columnIndex: 2, sortOrder: "desc" },
      columnRenames: { ...state.columnRenames, 2: "new col renamed" },
      filters: [
        ...state.filters,
        { columnIndex: 2, filterValues: [{ value: "y", included: false }] },
      ],
    }
    const result = removeTransformer(state, 0)
    expect(result.hiddenColumns).toEqual([3])
    expect(result.openAccordions).toEqual([0, 3])
    expect(result.sortSetting).toBeNull()
    expect(result.columnRenames).toEqual(baseState.columnRenames)
    expect(result.filters).toEqual(baseState.filters)
  })

  it("removes dependent transformers on the inserted column, transitively", () => {
    let state = addTransformer(baseState, asNew(1, "B2")) // col 2
    state = addTransformer(state, inPlace(2)) // edits B2
    state = addTransformer(state, asNew(2, "B3")) // derived from B2 → col 3
    state = addTransformer(state, inPlace(5)) // D, unrelated
    const result = removeTransformer(state, 0)
    expect(result.transformers).toEqual([inPlace(3)])
    expect(result.removedTransformerCount).toBe(3)
    expect(result.removedColumns).toEqual([3, 2])
    expect(result.hiddenColumns).toEqual(baseState.hiddenColumns)
    expect(result.sortSetting).toEqual(baseState.sortSetting)
  })

  it("removes the right column with several inserts on the same source", () => {
    // Both insert after A; the later one lands at 1, pushing the first to 2
    let state = addTransformer(baseState, asNew(0, "first"))
    state = addTransformer(state, asNew(0, "second"))
    expect(getDisplayedHeader(header, state.transformers)).toEqual([
      "A",
      "second",
      "first",
      "B",
      "C",
      "D",
    ])
    expect(getInsertedColumnIndex(state.transformers, 0)).toBe(2)
    const result = removeTransformer(state, 0)
    expect(result.removedColumns).toEqual([2])
    expect(getDisplayedHeader(header, result.transformers)).toEqual([
      "A",
      "second",
      "B",
      "C",
      "D",
    ])
  })

  it("does not shift anything for in-place transformers", () => {
    const state = addTransformer(baseState, inPlace(2))
    const result = removeTransformer(state, 0)
    expect(result.removedColumns).toEqual([])
    expect(result).toMatchObject(baseState)
  })
})

describe("removeAllTransformers", () => {
  it("restores the original layout and header", () => {
    let state = addTransformer(baseState, asNew(2, "C2"))
    state = addTransformer(state, asNew(0, "A2"))
    state = addTransformer(state, inPlace(1))
    const headerBefore = getDisplayedHeader(
      header,
      state.transformers,
      state.columnRenames,
    )
    expect(headerBefore).toEqual([
      "A",
      "A2",
      "B renamed",
      "C",
      "C2",
      "D renamed",
    ])

    const result = removeAllTransformers(state)
    expect(result.transformers).toEqual([])
    expect(result.filters).toEqual(baseState.filters)
    expect(result.hiddenColumns).toEqual(baseState.hiddenColumns)
    expect(result.openAccordions).toEqual(baseState.openAccordions)
    expect(result.sortSetting).toEqual(baseState.sortSetting)
    expect(result.columnRenames).toEqual(baseState.columnRenames)
    // Splicing the removed columns into the old header yields the new one
    expect(spliceRemovedColumns(headerBefore, result.removedColumns)).toEqual(
      getDisplayedHeader(header, [], result.columnRenames),
    )
  })
})

describe("getDisplayedHeader", () => {
  it("places inserts correctly when a lower column was added later", () => {
    let state = addTransformer(baseState, asNew(2)) // after C
    state = addTransformer(state, asNew(0)) // after A, shifts the first
    expect(getDisplayedHeader(header, state.transformers)).toEqual([
      "A",
      "A_NEW",
      "B",
      "C",
      "C_NEW",
      "D",
    ])
  })
})

describe("getTransformerRemovalImpact", () => {
  const code = (t: Transformer, transformerFunctionCode: string) => ({
    ...t,
    transformerFunctionCode,
  })

  it("B on A's new column: removed with A, nothing left dangling", () => {
    let state = addTransformer(baseState, asNew(1, "B2")) // col 2
    state = addTransformer(state, inPlace(2)) // B edits B2
    const unrenamed = getDisplayedHeader(header, state.transformers)
    const impact = getTransformerRemovalImpact(state.transformers, unrenamed, 0)
    expect(impact.cascade).toEqual([1])
    expect(impact.nameReferences).toEqual([])
    // Same set removeTransformer actually removes
    expect(removeTransformer(state, 0).removedTransformerCount).toBe(2)
  })

  it("flags transformers / filter function reading A's column by name", () => {
    let state = addTransformer(baseState, asNew(1, "B2"))
    // On D, reads B2 through allRows — survives removal of A, would read undefined
    state = addTransformer(
      state,
      code(inPlace(4), "allRows[rowIndex]['B2'] + value"),
    )
    state = addTransformer(state, code(inPlace(0), "allRows[rowIndex].B2x"))
    const unrenamed = getDisplayedHeader(header, state.transformers)
    const impact = getTransformerRemovalImpact(
      state.transformers,
      unrenamed,
      0,
      "row.B2 > 3",
    )
    expect(impact.cascade).toEqual([])
    expect(impact.nameReferences).toEqual([1]) // not `.B2x`
    expect(impact.filterFunctionReference).toBe(true)
  })

  it("ignores names still present in another column", () => {
    let state = addTransformer(baseState, asNew(1, "C")) // duplicates C
    state = addTransformer(state, code(inPlace(4), "row => allRows[0]['C']"))
    const unrenamed = getDisplayedHeader(header, state.transformers)
    const impact = getTransformerRemovalImpact(state.transformers, unrenamed, 0)
    expect(impact.nameReferences).toEqual([])
  })

  it("flags later in-place transformers consuming an in-place result", () => {
    let state = addTransformer(baseState, inPlace(2)) // A: on C
    state = addTransformer(state, inPlace(2)) // B: on C, gets A's output
    state = addTransformer(state, asNew(2, "C2")) // reads C after A, B
    state = addTransformer(state, inPlace(0)) // unrelated
    const unrenamed = getDisplayedHeader(header, state.transformers)
    expect(
      getTransformerRemovalImpact(state.transformers, unrenamed, 0)
        .inputConsumers,
    ).toEqual([1, 2])
    expect(
      getTransformerRemovalImpact(state.transformers, unrenamed, 1)
        .inputConsumers,
    ).toEqual([2])
  })
})
