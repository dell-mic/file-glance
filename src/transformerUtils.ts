import type { ColumnFilter, SortSetting, Transformer } from "@/utils"

/**
 * Transformer column indices live in the FINAL displayed index space: when an
 * `asNewColumn` transformer is added at column c, every existing transformer /
 * filter / hidden column / open accordion / sort / rename with an index > c is
 * shifted by +1 (see `onTransformerAdded` in home-page.tsx). The helpers here
 * implement the exact inverse for removing transformers again.
 *
 * All helpers are iterative (no recursion, no spreading of user-sized arrays).
 */

/**
 * Builds the displayed header from the original header row by splicing in the
 * columns created by `asNewColumn` transformers, then applying renames (keyed
 * by DISPLAYED index).
 *
 * Inserts are applied in ascending `columnIndex` order (stable, so transformers
 * on the same column keep array order). That mirrors the row-wise application
 * in the displayed-data worker, which walks columns ascending and applies the
 * matching transformers in array order — so the header stays aligned with the
 * data even when an insert at a lower column was added after one at a higher
 * column.
 */
export function getDisplayedHeader(
  headerRow: string[],
  transformers: Pick<
    Transformer,
    "columnIndex" | "asNewColumn" | "newColumnName"
  >[],
  renames: Record<number, string> = {},
): string[] {
  const transformedHeaderRow = headerRow.slice()
  const inserts = transformers
    .filter((t) => t.asNewColumn)
    .sort((a, b) => a.columnIndex - b.columnIndex)
  for (const transformer of inserts) {
    // All inserts at lower indices are already applied and inserts on the same
    // column go to columnIndex + 1, so this is the source column's final name.
    const sourceName = transformedHeaderRow[transformer.columnIndex]
    transformedHeaderRow.splice(
      transformer.columnIndex + 1,
      0,
      transformer.newColumnName || sourceName + "_NEW",
    )
  }
  // Column renames are keyed by DISPLAYED index: displayedHeader can be longer
  // than headerRow (transformer-added columns), so an index into displayedHeader
  // must never be applied to headerRow directly.
  for (const [indexStr, newName] of Object.entries(renames)) {
    const index = Number(indexStr)
    if (index >= 0 && index < transformedHeaderRow.length) {
      transformedHeaderRow[index] = newName
    }
  }
  return transformedHeaderRow
}

/**
 * Displayed index of the column created by the `asNewColumn` transformer at
 * `transformerIndex`, or -1 if that transformer modifies in place.
 *
 * Later inserts on the same source column are spliced at columnIndex + 1 too,
 * pushing this transformer's column one further right each.
 */
export function getInsertedColumnIndex(
  transformers: Pick<Transformer, "columnIndex" | "asNewColumn">[],
  transformerIndex: number,
): number {
  const t = transformers[transformerIndex]
  if (!t?.asNewColumn) return -1
  let index = t.columnIndex + 1
  for (let j = transformerIndex + 1; j < transformers.length; j++) {
    const later = transformers[j]
    if (later.asNewColumn && later.columnIndex === t.columnIndex) index++
  }
  return index
}

/** All column-index-keyed view state that must follow column inserts/removals */
export interface TransformerViewState {
  transformers: Transformer[]
  filters: ColumnFilter[]
  hiddenColumns: number[]
  openAccordions: number[]
  sortSetting: SortSetting | null
  columnRenames: Record<number, string>
}

export interface TransformerRemovalResult extends TransformerViewState {
  /**
   * Displayed column indices removed, in removal order. Each index is relative
   * to the header as it was after the previous removal, so splicing them one
   * after another into the old displayedHeader yields the new one.
   */
  removedColumns: number[]
  /** Number of transformers removed (target + dependents) */
  removedTransformerCount: number
}

const shiftDown = (i: number, removed: number) => (i > removed ? i - 1 : i)

/** Removes a single displayed column from all index-keyed view state */
function removeColumnFromState(
  state: TransformerViewState,
  removed: number,
): TransformerViewState {
  const columnRenames: Record<number, string> = {}
  for (const [indexStr, newName] of Object.entries(state.columnRenames)) {
    const index = Number(indexStr)
    if (index !== removed) columnRenames[shiftDown(index, removed)] = newName
  }
  return {
    transformers: state.transformers.map((t) =>
      t.columnIndex > removed ? { ...t, columnIndex: t.columnIndex - 1 } : t,
    ),
    filters: state.filters
      .filter((f) => f.columnIndex !== removed)
      .map((f) =>
        f.columnIndex > removed ? { ...f, columnIndex: f.columnIndex - 1 } : f,
      ),
    hiddenColumns: state.hiddenColumns
      .filter((i) => i !== removed)
      .map((i) => shiftDown(i, removed)),
    openAccordions: state.openAccordions
      .filter((i) => i !== removed)
      .map((i) => shiftDown(i, removed)),
    sortSetting:
      !state.sortSetting || state.sortSetting.columnIndex === removed
        ? null
        : {
            ...state.sortSetting,
            columnIndex: shiftDown(state.sortSetting.columnIndex, removed),
          },
    columnRenames,
  }
}

/**
 * Removes the transformer at `transformerIndex` — the inverse of
 * `onTransformerAdded`. For an `asNewColumn` transformer its column is
 * dropped and everything right of it shifts back by one. Transformers that
 * operate on that column (they'd otherwise silently retarget the neighbour)
 * are removed first as dependents, transitively. Filters/hidden/accordion/
 * sort/rename entries on a removed column are dropped.
 */
export function removeTransformer(
  state: TransformerViewState,
  transformerIndex: number,
): TransformerRemovalResult {
  let current: TransformerViewState = state
  const removedColumns: number[] = []
  let removedTransformerCount = 0
  // Iterative post-order walk: a transformer is only removed once nothing
  // targets its inserted column anymore, so every removal sees indices that
  // are still valid. Identity-based lookup is safe: stack entries always have
  // a columnIndex below the column being removed, so the shift never
  // replaces them with copies (inserted columns lie strictly right of their
  // source column).
  const stack: Transformer[] = []
  if (state.transformers[transformerIndex]) {
    stack.push(state.transformers[transformerIndex])
  }
  while (stack.length) {
    const top = stack[stack.length - 1]
    const index = current.transformers.indexOf(top)
    if (index === -1) {
      stack.pop()
      continue
    }
    const insertedColumn = getInsertedColumnIndex(current.transformers, index)
    if (insertedColumn !== -1) {
      let hasDependents = false
      for (const t of current.transformers) {
        if (t.columnIndex === insertedColumn) {
          stack.push(t)
          hasDependents = true
        }
      }
      if (hasDependents) continue
    }
    stack.pop()
    current = {
      ...current,
      transformers: current.transformers.filter((_, j) => j !== index),
    }
    removedTransformerCount++
    if (insertedColumn !== -1) {
      current = removeColumnFromState(current, insertedColumn)
      removedColumns.push(insertedColumn)
    }
  }
  return { ...current, removedColumns, removedTransformerCount }
}

/** Removes all transformers, restoring the original column layout */
export function removeAllTransformers(
  state: TransformerViewState,
): TransformerRemovalResult {
  let current: TransformerViewState = state
  const removedColumns: number[] = []
  let removedTransformerCount = 0
  // Peel off from the end: reuses exactly the single-removal inverse, and the
  // last transformer normally has no dependents (its column didn't exist
  // before it was added).
  while (current.transformers.length) {
    const result = removeTransformer(current, current.transformers.length - 1)
    for (const c of result.removedColumns) removedColumns.push(c)
    removedTransformerCount += result.removedTransformerCount
    current = result
  }
  return {
    transformers: current.transformers,
    filters: current.filters,
    hiddenColumns: current.hiddenColumns,
    openAccordions: current.openAccordions,
    sortSetting: current.sortSetting,
    columnRenames: current.columnRenames,
    removedColumns,
    removedTransformerCount,
  }
}

/** Removes the given displayed columns (in order) from a copy of `arr` */
export function spliceRemovedColumns<T>(arr: T[], removedColumns: number[]) {
  const result = arr.slice()
  for (const c of removedColumns) result.splice(c, 1)
  return result
}

/** One-line preview of transformer code for compact lists */
export function summarizeTransformerCode(code: string, maxLength = 60) {
  const singleLine = code.replace(/\s+/g, " ").trim()
  return singleLine.length > maxLength
    ? singleLine.slice(0, maxLength - 1) + "…"
    : singleLine
}

export interface TransformerRemovalImpact {
  /** Transformers removed together with it (they operate on its new column) */
  cascade: number[]
  /**
   * Later transformers on the same column whose input is this (in-place)
   * transformer's output — they stay, but receive different values
   */
  inputConsumers: number[]
  /**
   * Remaining transformers whose code mentions a removed column by name —
   * after removal the row proxy yields `undefined` for that name
   */
  nameReferences: number[]
  /** Whether the filter function mentions a removed column by name */
  filterFunctionReference: boolean
}

/** Whether `code` plausibly references column `name` (quoted or `.name`) */
function mentionsColumn(code: string, name: string) {
  if (!name) return false
  for (const q of ['"', "'", "`"]) {
    if (code.includes(q + name + q)) return true
  }
  return (
    /^[A-Za-z_$][\w$]*$/.test(name) &&
    new RegExp("\\.\\s*" + name.replace(/\$/g, "\\$") + "(?![\\w$])").test(code)
  )
}

/**
 * What removing the transformer at `transformerIndex` affects, beyond the
 * structural cascade handled by `removeTransformer`. Transformer code can
 * depend on other transformers in ways removal can't repair (reading a column
 * by name/index via `allRows`, or taking an earlier in-place result as input),
 * so the UI warns about these instead of silently changing results.
 *
 * `unrenamedHeader` is the displayed header WITHOUT renames — the names user
 * code addresses columns by. Name detection is a heuristic; references by
 * numeric index can't be detected.
 */
export function getTransformerRemovalImpact(
  transformers: Transformer[],
  unrenamedHeader: string[],
  transformerIndex: number,
  filterFunctionCode?: string | null,
): TransformerRemovalImpact {
  const impact: TransformerRemovalImpact = {
    cascade: [],
    inputConsumers: [],
    nameReferences: [],
    filterFunctionReference: false,
  }
  const target = transformers[transformerIndex]
  if (!target) return impact

  // Structural cascade (same walk as removeTransformer, all indices in the
  // current, pre-removal index space)
  const removed = new Set<number>([transformerIndex])
  const removedColumns = new Set<number>()
  const queue = [transformerIndex]
  while (queue.length) {
    const j = queue.pop()!
    const insertedColumn = getInsertedColumnIndex(transformers, j)
    if (insertedColumn === -1) continue
    removedColumns.add(insertedColumn)
    for (let k = 0; k < transformers.length; k++) {
      if (!removed.has(k) && transformers[k].columnIndex === insertedColumn) {
        removed.add(k)
        impact.cascade.push(k)
        queue.push(k)
      }
    }
  }
  impact.cascade.sort((a, b) => a - b)

  if (!target.asNewColumn) {
    for (let k = transformerIndex + 1; k < transformers.length; k++) {
      if (!removed.has(k) && transformers[k].columnIndex === target.columnIndex)
        impact.inputConsumers.push(k)
    }
  }

  // Only names that disappear entirely (a duplicate name would still resolve)
  const remainingNames = new Set<string>()
  const removedNames: string[] = []
  for (let c = 0; c < unrenamedHeader.length; c++) {
    if (removedColumns.has(c)) removedNames.push(unrenamedHeader[c])
    else remainingNames.add(unrenamedHeader[c])
  }
  const goneNames = removedNames.filter((n) => !remainingNames.has(n))
  if (goneNames.length) {
    for (let k = 0; k < transformers.length; k++) {
      if (removed.has(k)) continue
      const code = transformers[k].transformerFunctionCode
      if (goneNames.some((n) => mentionsColumn(code, n)))
        impact.nameReferences.push(k)
    }
    if (filterFunctionCode) {
      impact.filterFunctionReference = goneNames.some((n) =>
        mentionsColumn(filterFunctionCode, n),
      )
    }
  }
  return impact
}
