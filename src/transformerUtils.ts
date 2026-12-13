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

/**
 * Forward references between transformers — design decision
 * ===========================================================
 *
 * Transformers used to run row by row, walking the row's columns ascending and
 * applying the transformers of each column in array order; an `asNewColumn`
 * column was spliced into the row only when the walk reached its source
 * column. The row proxy however maps names to the FINAL displayed layout. So a
 * transformer reading an inserted column by name (`row.X`, `allRows[r]["X"]`)
 * before that insert happened got whatever sat at X's final index in the
 * not-yet-spliced row: the neighbouring, existing column (name "collision")
 * or `undefined`. Columns right of a pending insert were misaligned likewise.
 *
 * Options considered:
 * (a) dependency order: compute a referenced inserted column before its reader
 * (b) multi-pass execution until references resolve — re-runs user code with
 *     side effects, may not converge, and results depend on pass count
 * (c) only warn in the validation — leaves the wrong values in place
 *
 * Chosen: (a), as the minimal deviation from the existing order:
 * 1. All inserted columns are allocated (as `undefined`) in every row BEFORE
 *    any transformer runs, so names and indices always address the final
 *    layout (also for other rows via `allRows`).
 * 2. Transformers run in the established default order (column ascending,
 *    array order within a column). Only when a transformer references an
 *    inserted column by name that isn't computed yet, that column's producer
 *    and the transformers on it (plus their own prerequisites: earlier
 *    transformers on the same column, further references) are pulled forward
 *    "on demand", like a spreadsheet computing a referenced cell first. The
 *    reader stays where it was, so nothing else changes position, and without
 *    forward references the order is exactly the previous one.
 * 3. References to ORIGINAL columns keep their positional semantics (columns
 *    left of the transformer are already transformed, right ones are not):
 *    they have a well-defined value either way and changing that would alter
 *    existing results.
 * 4. Circular references (X reads Y, Y reads X) can't be ordered: the edge
 *    closing the cycle is ignored (the reader sees `undefined` for a column not
 *    computed yet, never a wrong column) and the involved transformers are
 *    reported so the UI can warn.
 *
 * References are detected heuristically (quoted name or `.identifier`, as for
 * removal warnings); a false positive only pulls a producer forward. Numeric
 * index access can't be detected, but now at least addresses the right column.
 */
export interface TransformerExecutionOrder {
  /** Transformer indices in execution order (applied per row) */
  order: number[]
  /** Transformers involved in a circular column reference, ascending */
  cyclic: number[]
}

/**
 * Execution order of `transformers` (see the design note above).
 * `unrenamedHeader` is the displayed header WITHOUT renames — the names user
 * code addresses columns by (first occurrence wins, like the row proxy).
 */
export function getTransformerExecutionOrder(
  transformers: Transformer[],
  unrenamedHeader: string[],
): TransformerExecutionOrder {
  const n = transformers.length
  const insertedColumns = transformers.map((_, i) =>
    getInsertedColumnIndex(transformers, i),
  )
  const producerOfColumn = new Map<number, number>()
  for (let i = 0; i < n; i++) {
    if (insertedColumns[i] !== -1) producerOfColumn.set(insertedColumns[i], i)
  }
  const onColumn = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const c = transformers[i].columnIndex
    let list = onColumn.get(c)
    if (!list) onColumn.set(c, (list = []))
    list.push(i)
  }
  const firstIndexOfName = new Map<string, number>()
  for (let c = 0; c < unrenamedHeader.length; c++) {
    if (!firstIndexOfName.has(unrenamedHeader[c]))
      firstIndexOfName.set(unrenamedHeader[c], c)
  }

  // Prerequisites per transformer. Structural ones (producer of its column,
  // earlier transformers on the same column) hold in the default order anyway
  // and matter only when a transformer gets pulled forward.
  const prerequisites: number[][] = []
  for (let i = 0; i < n; i++) {
    const t = transformers[i]
    const deps: number[] = []
    const producer = producerOfColumn.get(t.columnIndex)
    if (producer !== undefined) deps.push(producer)
    for (const j of onColumn.get(t.columnIndex)!) {
      if (j >= i) break
      deps.push(j)
    }
    for (const [column, producer] of producerOfColumn) {
      // Own column / own output: nothing to order
      if (column === t.columnIndex || producer === i) continue
      const name = unrenamedHeader[column]
      // A duplicate name further left shadows this column (row proxy semantics)
      if (firstIndexOfName.get(name) !== column) continue
      if (!mentionsColumn(t.transformerFunctionCode, name)) continue
      deps.push(producer)
      for (const j of onColumn.get(column) ?? []) if (j !== i) deps.push(j)
    }
    prerequisites.push(deps)
  }

  const defaultOrder = transformers
    .map((_, i) => i)
    .sort(
      (a, b) =>
        transformers[a].columnIndex - transformers[b].columnIndex || a - b,
    )

  // Iterative depth-first scheduling (no recursion on user-defined graphs)
  const state = new Uint8Array(n) // 0 = pending, 1 = on stack, 2 = scheduled
  const order: number[] = []
  const cyclic = new Set<number>()
  for (const start of defaultOrder) {
    if (state[start]) continue
    const stack: { i: number; next: number }[] = [{ i: start, next: 0 }]
    state[start] = 1
    while (stack.length) {
      const frame = stack[stack.length - 1]
      const deps = prerequisites[frame.i]
      if (frame.next < deps.length) {
        const dep = deps[frame.next++]
        if (state[dep] === 0) {
          state[dep] = 1
          stack.push({ i: dep, next: 0 })
        } else if (state[dep] === 1) {
          // Cycle: everything on the stack from `dep` upwards is involved
          for (let k = stack.length - 1; k >= 0; k--) {
            cyclic.add(stack[k].i)
            if (stack[k].i === dep) break
          }
        }
        continue
      }
      stack.pop()
      state[frame.i] = 2
      order.push(frame.i)
    }
  }
  return { order, cyclic: Array.from(cyclic).sort((a, b) => a - b) }
}

/**
 * Applies compiled transformers to `rows` (in place; rows are usually row
 * proxies over `unrenamedHeader`) and returns them. See the design note above
 * `getTransformerExecutionOrder`.
 *
 * `originals` receives, per (row, displayed column), the cell value before the
 * first transformer touched it — the `originalValue` argument.
 */
export function applyTransformers<
  T extends Transformer & { transformer: Function },
>(
  rows: any[][],
  transformers: T[],
  unrenamedHeader: string[],
  originals: any[][] = [],
  executionOrder: TransformerExecutionOrder = getTransformerExecutionOrder(
    transformers,
    unrenamedHeader,
  ),
): any[][] {
  if (!transformers.length) return rows
  const insertedColumns = transformers.map((_, i) =>
    getInsertedColumnIndex(transformers, i),
  )
  // Same order getDisplayedHeader splices names in
  const inserts = transformers
    .filter((t) => t.asNewColumn)
    .sort((a, b) => a.columnIndex - b.columnIndex)

  // 1. Allocate inserted columns in every row up front, so that index/name
  // access (also across rows via allRows) always hits the final layout. Rows
  // too short to reach the source column get no insert, as before.
  for (const row of rows) {
    for (const t of inserts) {
      if (t.columnIndex < row.length)
        row.splice(t.columnIndex + 1, 0, undefined)
    }
  }

  // 2. Row by row, transformers in execution order
  for (const [rowIndex, row] of rows.entries()) {
    for (const i of executionOrder.order) {
      const transformer = transformers[i]
      const columnIndex = transformer.columnIndex
      if (columnIndex >= row.length) continue
      // First touch of this cell: record its value before any transformer
      // modifies it (an inserted cell's producer always runs before the
      // transformers on it, so those see the produced value as original)
      const originalRow = (originals[rowIndex] ??= [])
      if (!(columnIndex in originalRow)) {
        originalRow[columnIndex] = row[columnIndex]
      }
      let newValue
      try {
        newValue = transformer.transformer(
          row[columnIndex],
          columnIndex,
          rowIndex,
          unrenamedHeader[columnIndex],
          rows,
          originalRow[columnIndex],
        )
      } catch (err: any) {
        console.error("Error while applying transformer:", err.toString())
        newValue = err.toString()
      }
      row[transformer.asNewColumn ? insertedColumns[i] : columnIndex] = newValue
    }
  }
  return rows
}
