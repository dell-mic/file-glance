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
import {
  applyTransformers,
  getDisplayedHeader,
  getTransformerExecutionOrder,
} from "@/transformerUtils"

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

    // Allow access via headerName in subsequent code (esp. user functions)
    const _allRows = allRows.map((row) => createRowProxy(row, unrenamedHeader))

    // Pre-transform cell values, captured by applyTransformers the first time
    // a transformer touches a (row, column) cell (in final displayed index
    // space), so the 6th arg `originalValue` reflects the pristine value.
    // Reused by countValues to populate `preTransformValue` per distinct
    // value, which the transform preview uses as `originalValue`.
    const originals: any[][] = []

    // Execution order honours name references to inserted columns computed by
    // transformers that would otherwise run later (see transformerUtils.ts)
    const executionOrder = getTransformerExecutionOrder(
      _transformers,
      unrenamedHeader,
    )
    if (executionOrder.cyclic.length) {
      console.warn(
        "Circular column references between transformers:",
        executionOrder.cyclic,
      )
    }
    console.time("applyTransformers")
    const displayedData = applyTransformers(
      _allRows,
      _transformers,
      unrenamedHeader,
      originals,
      executionOrder,
    )
    console.timeEnd("applyTransformers")

    // Rows the filter function will actually be applied to (after column
    // filters/search/sort, before the filter function). The FilterDialog
    // previews its draft filter against this set, so its "matching rows"
    // total reflects rows before filtering, not the already-filtered output.
    const rowsBeforeFilterFunction = applyFilters(
      displayedData,
      unrenamedHeader,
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
