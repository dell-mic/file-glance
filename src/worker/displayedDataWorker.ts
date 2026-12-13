import {
  ColumnFilter,
  compileTransformerCode,
  SortSetting,
  createRowProxy,
  Transformer,
  countValues,
  applyFilters,
  applyUserFilterFunction,
  SearchOptions,
} from "@/utils"
import { cloneDeep } from "lodash-es"

addEventListener(
  "message",
  async (event: MessageEvent<DisplayedDataWorkerInput>) => {
    //   console.log("event in worker", event)
    const {
      allRows,
      transformers,
      headerRow,
      filters,
      search,
      searchOptions,
      sortSetting,
      appliedFilterFunctionCode,
      requestId,
      skipColumnInfos,
      renames,
    } = event.data

    // console.log("DisplayedDataWorker received:", event.data)

    const _transformers: CompiledTransformer[] = transformers
      .map((t) => {
        const compilationResult = compileTransformerCode(
          t.transformerFunctionCode,
        )

        // Should be checked during input validation already, but can't be sure due to external import
        if (compilationResult.error) {
          console.error(compilationResult.error)
          return null
        }

        if (typeof compilationResult.transformer === "function") {
          return {
            ...t,
            transformer: compilationResult.transformer,
          } as CompiledTransformer
        }
        return null
      })
      .filter((t): t is CompiledTransformer => t !== null)

    const displayedHeader = getDisplayedHeader(
      headerRow,
      _transformers,
      renames,
    )
    // User code (transformers, filters, free queries) addresses columns by the
    // ORIGINAL header names — documented in the prompts. Renames must therefore
    // exist only in the header used for display/exports, never in the proxies.
    const unrenamedHeader = getDisplayedHeader(headerRow, _transformers)

    // Allow access via headerName in subsequent code (esp. user functions).
    // Renamed display names resolve as a fallback alias.
    const _allRows = allRows.map((row) =>
      createRowProxy(row, unrenamedHeader, displayedHeader),
    )

    // Pre-transform cell values, captured lazily by applyTransformer the
    // first time a transformer touches a (row, column) cell, so the 6th arg
    // `originalValue` reflects the pristine value (before any transformer
    // ran). Capture happens in *displayed* index space: eagerly copying
    // pristine rows by `t.columnIndex` would misalign once an `asNewColumn`
    // transformer splices a column in, since later transformers' indices are
    // in shifted (displayed) space. Reused by countValues to populate
    // `preTransformValue` per distinct value, which the transform preview
    // uses as `originalValue` when validating user code.
    const originals: any[][] = []

    const displayedData = applyTransformer(
      _allRows,
      _transformers,
      unrenamedHeader,
      originals,
    )

    // Rows the filter function will actually be applied to (after column
    // filters/search/sort, before the filter function). The FilterDialog
    // previews its draft filter against this set, so its "matching rows"
    // total reflects rows before filtering, not the already-filtered output.
    // Column-scoped search ("name:value") is a UI feature: it addresses
    // columns by their displayed (possibly renamed) names
    const rowsBeforeFilterFunction = applyFilters(
      displayedData,
      displayedHeader,
      filters,
      search,
      searchOptions,
      sortSetting,
      null,
    )

    let displayedDataFiltered = rowsBeforeFilterFunction
    if (appliedFilterFunctionCode) {
      displayedDataFiltered = applyUserFilterFunction(
        rowsBeforeFilterFunction,
        displayedData[0],
        appliedFilterFunctionCode,
      )
    }

    const displayedDataFilteredUnwrapped = displayedDataFiltered.map(
      (_) => Array.from(_), // Unwrap proxied data again, otherwise can't be cloned/transferred from worker thread
    )
    // Only sent when a filter function is applied — otherwise the filtered
    // rows already are the pre-filter set (same array, skip the extra copy)
    const rowsBeforeFilterFunctionUnwrapped = appliedFilterFunctionCode
      ? rowsBeforeFilterFunction.map((_) => Array.from(_))
      : undefined

    const columnInfos = skipColumnInfos
      ? []
      : countValues(
          displayedHeader,
          displayedData,
          displayedDataFiltered,
          originals,
        )

    postMessage({
      requestId, // Echoed back so the main thread can ignore stale responses
      displayedHeader,
      // Headers WITHOUT renames, for building row proxies in the main thread:
      // user code addresses columns by their original names.
      proxyHeader: unrenamedHeader,
      // displayedData,
      displayedDataFiltered: displayedDataFilteredUnwrapped,
      rowsBeforeFilterFunction: rowsBeforeFilterFunctionUnwrapped,
      columnInfos,
    })
  },
)

function applyTransformer(
  allRows: any[][],
  transformers: CompiledTransformer[],
  displayedHeader: string[],
  originals: any[][],
) {
  console.time("applyTransformer")

  const transformedData = allRows

  // if (!transformers.length) {
  //   console.timeEnd("applyTransformer")
  //   return transformedData
  // }

  if (transformers.length) {
    for (const [rowIndex, row] of transformedData.entries()) {
      for (const columnIndex of row.keys()) {
        for (const transformer of transformers) {
          if (transformer.columnIndex === columnIndex) {
            // First touch of this cell: record its value before any
            // transformer modifies it. Column iteration is ascending and
            // `asNewColumn` splices happen at columnIndex + 1, so cells are
            // always captured in final displayed index space, staying
            // aligned with displayedData for countValues.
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
                displayedHeader[columnIndex],
                transformedData,
                originalRow[columnIndex],
              )
            } catch (err: any) {
              console.error("Error while applying transformer:", err.toString())
              newValue = err.toString()
            }
            if (transformer.asNewColumn) {
              row.splice(columnIndex + 1, 0, newValue)
            } else {
              row[columnIndex] = newValue
            }
          }
        }
      }
    }
  }

  console.timeEnd("applyTransformer")
  return transformedData
}

function getDisplayedHeader(
  headerRow: string[],
  transformers: CompiledTransformer[],
  renames: Record<number, string> = {},
) {
  const transformedHeaderRow = cloneDeep(headerRow)
  // Mirror applyTransformer exactly: walk the columns in ascending (displayed)
  // index order, letting the array grow while iterating, and splice each
  // as-new-column transformer's column in at columnIndex + 1. Splicing in
  // transformer-list order instead would misalign header and data as soon as
  // a column is inserted left of an earlier inserted one.
  if (transformers.length) {
    for (const columnIndex of transformedHeaderRow.keys()) {
      for (const transformer of transformers) {
        if (
          transformer.asNewColumn &&
          transformer.columnIndex === columnIndex
        ) {
          transformedHeaderRow.splice(
            columnIndex + 1,
            0,
            transformer.newColumnName ||
              transformedHeaderRow[columnIndex] + "_NEW",
          )
        }
      }
    }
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

export interface DisplayedDataWorkerInput {
  allRows: any[][]
  transformers: Transformer[]
  headerRow: string[]
  filters: ColumnFilter[]
  search: string
  searchOptions: SearchOptions
  sortSetting: SortSetting | null
  appliedFilterFunctionCode: string | null
  requestId: number
  /** Skips the expensive countValues pass for requests that only need rows (e.g. export) */
  skipColumnInfos?: boolean
  /** Column renames keyed by DISPLAYED column index (see getDisplayedHeader) */
  renames?: Record<number, string>
}

interface CompiledTransformer extends Transformer {
  transformer: Function
}
