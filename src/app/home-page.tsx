"use client"

import React, { useCallback, useEffect, useRef } from "react"

import { maxBy, omit, debounce } from "lodash-es"

import * as XLSX from "xlsx"
import { stringify as stringifyCSV } from "csv-stringify/browser/esm/sync"
import { parquetRead, parquetMetadataAsync, parquetSchema } from "hyparquet"
import { compressors } from "hyparquet-compressors"

import { ColumnInfos, ValuesInspector } from "./components/ValueInspector"
import { FileChooser } from "./components/FileChooser"
import FilterDialog from "./components/FilterDialog"
import ExportDialog from "./components/ExportDialog"
import FilterExplanation from "./components/FilterExplanation"
import { ThemeToggle } from "./components/ThemeToggle"
import { TooltipProvider } from "@/components/ui/tooltip"
import { describeFilters } from "@/filterDescription"
import { openCSVStream, parseCSV } from "@/csvUtils"
import {
  base64GzippedToString,
  generateHeaderRow,
  generateSampleData,
  stringToBase64Gzipped,
  hasHeader,
  jsonToTable,
  readFileToString,
  saveFile,
  tableToJson,
  tryParseJSONObject,
  compressString,
  decompressString,
  generateSyntheticFile,
  findArrayProp,
  formatBytes,
  cleanWorksheetName,
  cleanForFileName,
  trackEvent,
  tryBase64Decode,
  addOrRemove,
  ColumnFilter,
  ColumnFilterSimple,
  FilterValue,
  SortSetting,
  Transformer,
  SearchOptions,
  defaultSearchOptions,
  createSearchMatcher,
  parseSearch,
  findEmptyColumns,
  applyFilters,
  countValues,
  createRowProxy,
  isMacOS,
  jsonReplacer,
} from "@/utils"
import { cn } from "@/lib/utils"
import { extractZipFile } from "@/utils/zipExtractor"

import {
  clipboardAvailable,
  clipboardUnavailableHint,
  description,
  title,
} from "@/constants"
import { ArchiveBoxArrowDownIcon as ArchiveBoxArrowDownIconSolid } from "@heroicons/react/24/solid"
import { MenuPopover } from "../components/ui/Popover"
import { useToast } from "@/hooks/use-toast"
import {
  isMarkdownTable,
  parseMarkdownTable,
  stringifyMarkdownTable,
} from "@/markdownUtils"
import { ClipboardDocumentCheckIcon } from "@heroicons/react/20/solid"
import { ShareIcon } from "@heroicons/react/20/solid"
import { ArrowTopRightOnSquareIcon } from "@heroicons/react/20/solid"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { FunnelIcon } from "@heroicons/react/24/outline"
import { FunnelIcon as FunnelIconSolid } from "@heroicons/react/24/solid"
import { CellObject } from "xlsx"
import { BarChart2, Table as TableIcon, Code2 } from "lucide-react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Toggle } from "@/components/ui/toggle"
import { DataTable } from "./components/DataTable/DataTable"
import { FreeQuery } from "./components/FreeQuery/FreeQuery"
import Link from "next/link"
import MiddleEllipsis from "@/components/ui/MiddleEllipsis"
import VisualView from "./components/VisualView"
import { Button } from "@/components/ui/button"

interface FileMetaData {
  name: string
  lastModified: number
  size: number
}

export default function Home() {
  const { toast } = useToast()

  const [dragging, setDragging] = React.useState(false)
  const [currentFile, setCurrentFile] = React.useState<FileMetaData | null>(
    null,
  )

  // Keep the tab title in sync with the loaded file. Next.js mounts its
  // metadata <title> component in a late commit after hydration (observed
  // ~250ms after load), claiming the SSR <title> element and rewriting
  // document.title back to the static route title. Any imperative title set
  // before that moment gets clobbered (this is why the URL parsing path lost
  // its title, even with delayed re-sets). So assert the title here and keep
  // enforcing it whenever something rewrites the element behind our back.
  // When no file is loaded, restore the route's own SSR title (landing pages
  // have their own SEO titles) rather than assuming the default site title.
  const routeTitleRef = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (routeTitleRef.current === null) {
      // Runs in the hydration commit's effect phase, before the late metadata
      // <title> mount rewrites it, so this still holds the SSR route title.
      routeTitleRef.current = document.title || title
    }
    const desiredTitle = currentFile ? currentFile.name : routeTitleRef.current
    document.title = desiredTitle

    const head = document.head
    if (!head) return
    const observer = new MutationObserver(() => {
      if (document.title !== desiredTitle) {
        document.title = desiredTitle
      }
    })
    observer.observe(head, {
      childList: true,
      characterData: true,
      subtree: true,
    })
    return () => observer.disconnect()
  }, [currentFile])

  const [openAccordions, setOpenAccordions] = React.useState<number[]>([])
  const [hiddenColumns, setHiddenColumns] = React.useState<number[]>([])
  // const [columnValueCounts, setColumnValueCounts] = React.useState<
  //   ColumnInfos[]
  // >([])
  const [popoverAnchorElement, setPopoverAnchorElement] =
    React.useState<HTMLElement | null>(null)
  const exportButtonRef = React.useRef(null)
  const searchInputRef = React.useRef<HTMLInputElement>(null)

  const [isMac, setIsMac] = React.useState(false)

  const [dataFormatAlwaysIncludesHeader, setDataFormatAlwaysIncludesHeader] =
    React.useState<boolean>(false)
  const [dataIncludesHeaderRow, setDataIncludesHeaderRow] =
    React.useState<boolean>(false)
  const [headerRow, setHeaderRow] = React.useState<Array<string>>([])
  /** Column renames keyed by DISPLAYED column index. displayedHeader can be
   * longer than headerRow (transformer-added columns splice in), so a rename
   * must never be applied to headerRow by display index — the worker applies
   * these after building displayedHeader. Reset on new file load. */
  const [columnRenames, setColumnRenames] = React.useState<
    Record<number, string>
  >({})
  const [allRows, setAllRows] = React.useState<any[][]>([])
  const [filters, setFilters] = React.useState<Array<ColumnFilter>>([])
  const [transformers, setTransformers] = React.useState<Array<Transformer>>([])
  const [searchInputValue, setSearchInputValue] = React.useState<string>("")
  const [search, setSearch] = React.useState<string>("")
  const [searchOptions, setSearchOptions] =
    React.useState<SearchOptions>(defaultSearchOptions)
  const [parsingState, setParsingState] = React.useState<
    "initial" | "parsing" | "finished"
  >("initial")
  // Mirror parsingState into a ref so the once-bound drop listener (useEffect
  // at the drop-registration effect) always reads the current value instead of
  // the stale "initial" captured on first render.
  const parsingStateRef = React.useRef(parsingState)
  useEffect(() => {
    parsingStateRef.current = parsingState
  })
  const [sortSetting, setSortSetting] = React.useState<SortSetting | null>(null)

  // Calculated values
  const [displayedHeader, setDisplayedHeader] = React.useState<Array<string>>(
    [],
  )
  // Header WITHOUT renames: the names user code (filter function, free
  // query) addresses columns by. Renamed names resolve as aliases.
  const [proxyHeader, setProxyHeader] = React.useState<Array<string>>([])
  // const [displayedData, setDisplayedData] = React.useState<any[][]>([])
  const [displayedDataFiltered, setDisplayedDataFiltered] = React.useState<
    any[][]
  >([])
  // Rows after transformers/column filters/search/sort but before the applied
  // filter function — the set the FilterDialog previews its draft filter on.
  // Null when no filter function is applied (filtered rows already are that).
  const [displayedDataPreFilterFunc, setDisplayedDataPreFilterFunc] =
    React.useState<any[][] | null>(null)
  const [columnInfos, setColumnInfos] = React.useState<ColumnInfos[]>([])

  const [filterDialogOpen, setFilterDialogOpen] = React.useState(false)
  const [exportDialogOpen, setExportDialogOpen] = React.useState(false)
  const [filterFunctionCode, setFilterFunctionCode] = React.useState<string>("")
  const [appliedFilterFunctionCode, setAppliedFilterFunctionCode] =
    React.useState<string | null>("")

  const [viewMode, setViewMode] = React.useState<
    "datatable" | "visual" | "freeQuery"
  >("datatable")

  const handlePopoverClose = () => {
    setPopoverAnchorElement(null)
  }

  const drop = React.useRef(null)

  const ExportDelimiter_v1 = ";"

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
  }

  const displayedDataWorkerRef = useRef<Worker>(null)
  // Monotonic request id so stale worker responses (from superseded state) can be ignored
  const workerRequestIdRef = useRef(0)
  // Separate negative id space for on-demand export requests (all rows after
  // transformers, before filters); 0 = no pending request
  const exportRequestIdRef = useRef(0)
  const [transformedAllRows, setTransformedAllRows] = React.useState<any[][]>(
    [],
  )

  const workerCalcStartRef = useRef(0)
  const [calculationInProgress, setCalculationInProgress] =
    React.useState(false)

  // Setup background worker
  useEffect(() => {
    const displayedDataWorker = new Worker(
      new URL("../worker/displayedDataWorker.ts", import.meta.url),
    )

    displayedDataWorker.onmessage = (
      event: MessageEvent<{
        requestId: number
        displayedHeader: string[]
        /** Header without renames — proxies must keep original names for user code */
        proxyHeader?: string[]
        displayedDataFiltered: any[][]
        rowsBeforeFilterFunction?: any[][]
        columnInfos: ColumnInfos[]
      }>,
    ) => {
      // Response to an on-demand export request: transformed rows without
      // filters/search/sort, used by the export dialog's "all rows" scope
      if (event.data.requestId === exportRequestIdRef.current) {
        exportRequestIdRef.current = 0
        setTransformedAllRows(event.data.displayedDataFiltered)
        return
      }
      // Ignore responses for superseded requests (e.g. a newer file was loaded in the meantime)
      if (event.data.requestId !== workerRequestIdRef.current) return
      // console.log("response from displayedDataWorker", event.data)
      console.log(
        `displayedDataWorker: ${(performance.now() - workerCalcStartRef.current).toFixed(1)}ms`,
      )
      const workerProxyHeader =
        event.data.proxyHeader ?? event.data.displayedHeader
      setDisplayedHeader(event.data.displayedHeader)
      setProxyHeader(workerProxyHeader)
      // setDisplayedData(event.data.displayedData)
      setDisplayedDataFiltered(
        event.data.displayedDataFiltered.map((row) =>
          createRowProxy(row, workerProxyHeader, event.data.displayedHeader),
        ),
      )
      // Same proxy header as the filtered rows: the filter dialog previews the
      // draft filter on these, so they must resolve names exactly like the
      // worker does when the filter is applied
      setDisplayedDataPreFilterFunc(
        event.data.rowsBeforeFilterFunction
          ? event.data.rowsBeforeFilterFunction.map((row) =>
              createRowProxy(
                row,
                workerProxyHeader,
                event.data.displayedHeader,
              ),
            )
          : null,
      )
      setColumnInfos(event.data.columnInfos)
      setCalculationInProgress(false)
    }
    displayedDataWorkerRef.current = displayedDataWorker
    return () => {
      displayedDataWorkerRef.current = null
      displayedDataWorker.terminate()
    }
  }, [])

  // While the export dialog is open, keep a snapshot of all rows after
  // transformers but before filters/search/sort (the dialog's "all rows"
  // scope). Without transformers the raw rows already are that. Cleared on
  // close so the extra copy doesn't outlive the dialog.
  React.useEffect(() => {
    if (!exportDialogOpen) {
      exportRequestIdRef.current = 0 // invalidate an in-flight request
      setTransformedAllRows([])
      return
    }
    if (!transformers.length) {
      setTransformedAllRows(allRows)
      return
    }
    const requestId = (exportRequestIdRef.current -= 1)
    // Deferred like the normal path to avoid UI lag from serializing large data
    setTimeout(() => {
      displayedDataWorkerRef.current?.postMessage({
        requestId,
        allRows,
        transformers,
        headerRow,
        filters: [],
        search: "",
        searchOptions,
        sortSetting: null,
        appliedFilterFunctionCode: null,
        skipColumnInfos: true,
        renames: columnRenames,
      })
    }, 1)
  }, [
    exportDialogOpen,
    transformers,
    allRows,
    headerRow,
    searchOptions,
    columnRenames,
  ])

  // Handle Cmd/Ctrl + K to focus search field
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault()
        searchInputRef.current?.focus()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [])

  // Detect OS for hotkey display
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- must run client-side only to avoid hydration mismatch
    setIsMac(isMacOS())
  }, [])

  // Debounced search handler (for large files)
  const debouncedSetSearch = React.useMemo(
    () =>
      debounce((value: string) => {
        setSearch(value)
      }, 250),
    [],
  )

  // Cleanup debounced function on unmount
  useEffect(() => {
    return () => {
      debouncedSetSearch.cancel?.()
    }
  }, [debouncedSetSearch])

  // Determine if we should debounce based on file size
  const shouldDebounce = allRows.length > 10000

  // Handle search input change with conditional debouncing
  const handleSearchChange = useCallback(
    (value: string) => {
      const trimmed = value.trim()
      console.log(`search: '${trimmed}', debounced: ${shouldDebounce}`)
      setSearchInputValue(value)
      if (shouldDebounce) {
        debouncedSetSearch(trimmed)
      } else {
        setSearch(trimmed)
      }
    },
    [shouldDebounce, debouncedSetSearch],
  )

  // Invalid regex feedback for the search input (search itself is then ignored
  // by applyFilters; this mirrors its behavior via the same shared helper)
  const searchError = React.useMemo(() => {
    if (!search) return null
    const { term } = parseSearch(search, displayedHeader)
    return createSearchMatcher(term, searchOptions).error ?? null
  }, [search, searchOptions, displayedHeader])

  const importProject = useCallback(
    (p: ProjectExport | string): void => {
      try {
        const project: ProjectExport = typeof p === "string" ? JSON.parse(p) : p
        // console.log(project)

        // parseText(project.data, project.name, false)
        let data, _headerRow: string[]

        const maybeJson = tryParseJSONObject(project.data)

        if (
          (project.v ?? 1) >= 3 &&
          Array.isArray(maybeJson) &&
          Array.isArray(maybeJson[0])
        ) {
          // v3: data is [headerRow, ...rows] as arrays — column order and
          // names are preserved exactly (index-based state stays aligned).
          // Older versions (and external v2 producers) use an array of objects.
          data = maybeJson.slice(1)
          _headerRow = (maybeJson[0] ?? []).map((h: any) => String(h ?? ""))
        } else if (!maybeJson) {
          // For legacy reasons assume CSV if not valid JSON
          data = parseCSV(project.data, {
            delimiter: ExportDelimiter_v1,
            bom: true,
            skip_empty_lines: true,
            relax_column_count: true,
          }).records
          _headerRow = data.shift()!
        } else {
          const parsed = jsonToTable(maybeJson)
          data = parsed.data
          _headerRow = parsed.headerRow
        }

        setDataIncludesHeaderRow(true)
        setDataFormatAlwaysIncludesHeader(true)
        setTransformers(project.transformers || [])
        if (project.filterFunction) {
          setFilterFunctionCode(project.filterFunction)
          setAppliedFilterFunctionCode(project.filterFunction)
        }

        setFilters(validateFiltersImport(project.filters))
        const projectSearch = project.search || ""
        setSearchInputValue(projectSearch)
        setSearch(projectSearch)
        setSearchOptions(project.searchOptions || defaultSearchOptions)
        setHiddenColumns(project.hiddenColumns || [])
        setSortSetting(project.sortSetting || null)
        // eslint-disable-next-line react-hooks/immutability
        setData(
          generateSyntheticFile(project.data, project.name || "URL data"),
          _headerRow,
          data,
          false,
        )
        // After setData (which resets renames for a new file)
        if (project.columnRenames) {
          setColumnRenames(project.columnRenames)
        }
        toast({
          title: project.name + " loaded",
          description: data.length + " lines",
          variant: "success",
        })
      } catch (error) {
        // Most probably incomplete/corrupted URL data
        console.error(error)
        toast({
          title: "Import failed",
          variant: "error",
        })
        setParsingState("initial")
      }
    },
    [toast],
  )

  const parseFiles = useCallback(
    async (files: File[] | File, hideEmptyColumns: boolean) => {
      if (!Array.isArray(files)) {
        files = [files]
      }

      if (!files.filter(Boolean).length) {
        throw "At least 1 file expected, but received: " + files
      }

      // Extract ZIP files first
      const extractedFiles: File[] = []
      const nonZipFiles: File[] = []

      for (const file of files) {
        if (file.name.toLowerCase().endsWith(".zip")) {
          try {
            const zipContents = await extractZipFile(file)
            extractedFiles.push(...zipContents)
          } catch (error) {
            console.error(`Failed to extract ZIP file ${file.name}:`, error)
            throw `Failed to extract ZIP file: ${error}`
          }
        } else {
          nonZipFiles.push(file)
        }
      }

      // Merge extracted files with non-ZIP files
      if (extractedFiles.length > 0) {
        files = [...nonZipFiles, ...extractedFiles]
        console.log(
          `Extracted ${extractedFiles.length} files from ZIP archive(s)`,
        )
      }

      console.time("parseFile")
      //Reset all properties to initial state
      setHiddenColumns([])
      setOpenAccordions([])
      setTransformers([])
      setSearchInputValue("")
      setSearch("")
      setSearchOptions(defaultSearchOptions)
      setFilters([])
      setFilterFunctionCode("")

      setDataIncludesHeaderRow(false)
      setDataFormatAlwaysIncludesHeader(false)
      setAppliedFilterFunctionCode(null)
      setSortSetting(null)
      setPopoverAnchorElement(null)

      setParsingState("parsing")
      let data: any[][] = []
      let _headerRow: string[] = []
      let isHeaderSet = false
      // Header detection runs once, on the first file with data only — re-running
      // it on accumulated rows of headerless files could eat a data row
      let headerDetectionDone = false
      let errorMessage = ""
      let longestRowLength = 0

      // Append in place: repeated concat would re-copy all accumulated rows per file (O(n^2) for many files)
      const appendRows = (rows: any[][]) => {
        for (const row of rows) data.push(row)
      }

      // Import full project (no postprocessing needed / return early)
      if (files[0].name.toLowerCase().endsWith(".fg")) {
        const data = await files[0].arrayBuffer()
        const project = await decompressString(data)
        importProject(project)
        return
      }

      for (const file of files) {
        if (errorMessage) {
          break
        }

        const lowerFileName = file.name.toLowerCase()

        // Helper function to check if file is a spreadsheet format supported by XLSX library
        const isXlsxSupportedFormat = (fileName: string): boolean => {
          return (
            fileName.endsWith(".xlsx") ||
            fileName.endsWith(".xls") ||
            fileName.endsWith(".xlsm") ||
            fileName.endsWith(".xlsb") ||
            fileName.endsWith(".ods") // OpenDocument Spreadsheet
          )
        }

        // Parse data/content from file (including some postprocessing)
        if (isXlsxSupportedFormat(lowerFileName)) {
          const fileAsArrayBuffer = await file.arrayBuffer()
          const workbook = XLSX.read(fileAsArrayBuffer, { cellDates: true })
          const firstSheet = workbook.Sheets[workbook.SheetNames[0]]
          // Get the range of the sheet
          const ref = firstSheet["!ref"]
          if (!ref) {
            data = []
          } else {
            const range = XLSX.utils.decode_range(ref)
            const rows: any[][] = []
            for (let rowIdx = range.s.r; rowIdx <= range.e.r; rowIdx++) {
              const row: any[] = []
              for (let colIdx = range.s.c; colIdx <= range.e.c; colIdx++) {
                const cellRef = XLSX.utils.encode_cell({ r: rowIdx, c: colIdx })
                const cell: CellObject = firstSheet[cellRef]
                if (!cell) {
                  row.push("")
                } else if (cell.t === "d" && cell.v instanceof Date) {
                  row.push(cell.v)
                } else if (cell.t === "n") {
                  row.push(cell.v)
                } else if (cell.t === "b") {
                  row.push(!!cell.v)
                } else if (cell.t === "e") {
                  row.push(null)
                } else {
                  row.push(cell.v)
                }
              }
              rows.push(row)
            }

            // If we have multiple files w/ header, drop header row except first
            if (isHeaderSet) {
              rows.shift()
            }

            appendRows(rows)
          }
        } else if (lowerFileName.endsWith(".json")) {
          const contentAsText: string = await readFileToString(file)

          const parsedContent: any = JSON.parse(contentAsText)

          const arrayData = findArrayProp(parsedContent)

          if (arrayData) {
            const jsonAsTable = jsonToTable(arrayData)
            appendRows(jsonAsTable.data)
            _headerRow = jsonAsTable.headerRow
            isHeaderSet = true
            setDataFormatAlwaysIncludesHeader(true)
            setDataIncludesHeaderRow(true)
          } else {
            data = []
            _headerRow = []
            errorMessage = "No array in JSON found"
          }
        } else if (lowerFileName.endsWith(".md")) {
          const contentAsText: string = await readFileToString(file)

          const markdownParsingResult = parseMarkdownTable(contentAsText)
          appendRows(markdownParsingResult.rows)
          _headerRow = markdownParsingResult.headerRow
          isHeaderSet = true
          setDataFormatAlwaysIncludesHeader(true)
          setDataIncludesHeaderRow(true)
          // console.log(
          //   "Parsed as markdown with headers:",
          //   markdownParsingResult.headerRow,
          // )
        } else if (lowerFileName.endsWith(".parquet")) {
          const fileAsArrayBuffer = await file.arrayBuffer()
          const metadata = await parquetMetadataAsync(fileAsArrayBuffer)
          // Get total number of rows (convert bigint to number)
          // const numRows = Number(metadata.num_rows)
          // Get nested table schema
          const schema = parquetSchema(metadata)
          // Get top-level column header names
          const columnNames = schema.children.map((e) => e.element.name)
          // console.log("columnNames", columnNames)

          await parquetRead({
            metadata,
            compressors,
            file: fileAsArrayBuffer,
            onComplete: (_data) => {
              // console.log("parquetRead - onComplete")
              appendRows(_data)
            },
          })

          _headerRow = columnNames
          isHeaderSet = true
          setDataFormatAlwaysIncludesHeader(true)
          setDataIncludesHeaderRow(true)

          // // Altearntive: Proceed like regular JSON parsing the
          // // TODO: Might be not most efficient way? Might be improved by using low level parquetRead()?

          // const _data = await parquetReadObjects({
          //   file: await file.arrayBuffer(),
          // })
          // console.log("Parquet data:", _data)

          // const jsonAsTable = jsonToTable(_data)
          // data = data.concat(jsonAsTable.data)
          // _headerRow = jsonAsTable.headerRow
          // isHeaderSet = true
          // setDataFormatAlwaysIncludesHeader(true)
          // setDataIncludesHeaderRow(true)
        } else {
          // Assume somehow-separated text or line-separated JSON; stream the
          // file so it never has to be materialized as a whole string first
          try {
            const stream = await openCSVStream(file, {
              delimiter: "auto",
              bom: true,
              skip_empty_lines: true,
              relax_column_count: true,
              relax_quotes: true,
            })
            console.log(
              "detected format: ",
              stream.meta.format,
              "delimiter: ",
              stream.meta.delimiter,
            )
            if (stream.meta.format === "lsjson") {
              const rows: any[][] = []
              for await (const row of stream.rows) {
                rows.push(row)
              }
              if (rows.length > 0) {
                appendRows(rows)
                _headerRow = stream.meta.headerRow!
                isHeaderSet = true
                setDataFormatAlwaysIncludesHeader(true)
                setDataIncludesHeaderRow(true)
              } else {
                errorMessage = "Parsing failed"
              }
            } else if (stream.meta.delimiter) {
              const content: any[][] = []
              for await (const row of stream.rows) {
                content.push(row)
              }

              // If we have multiple files w/ header, drop header row except first
              if (isHeaderSet) {
                content.shift()
              }

              appendRows(content)
            } else {
              errorMessage = "No delimiter detected"
            }
          } catch (err) {
            console.error(err)
            errorMessage = "Parsing failed"
          }

          // console.log(data)
        }

        if (!errorMessage && data.length) {
          const currentMaxLineLength = maxBy(data, (d) => d.length)!.length
          if (currentMaxLineLength > longestRowLength) {
            longestRowLength = currentMaxLineLength
          }
          if (!isHeaderSet && headerDetectionDone) {
            // Headerless: later files may have longer rows
            _headerRow = generateHeaderRow(longestRowLength)
          } else if (!isHeaderSet) {
            headerDetectionDone = true
            console.time("hasHeader")
            const headerDetected = hasHeader(data)
            console.timeEnd("hasHeader")
            console.log("headerDetected", headerDetected)
            setDataIncludesHeaderRow(headerDetected)
            // header row detection and synthetic generation if not present
            if (headerDetected) {
              isHeaderSet = true
              _headerRow = data.shift()!
              _headerRow = generateHeaderRow(longestRowLength, _headerRow)
            } else {
              _headerRow = generateHeaderRow(longestRowLength)
            }
          }
        }
      } // files loop

      if (!errorMessage && data.length) {
        // A later file may have had longer rows than the header row
        if (_headerRow.length < longestRowLength) {
          _headerRow = generateHeaderRow(longestRowLength, _headerRow)
        }
        // Fill shorter rows with null values if needed
        for (const row of data) {
          if (row.length < longestRowLength) {
            row.push(...Array(longestRowLength - row.length).fill(null))
          }
        }

        toast({
          title: files.map((_) => _.name).join(", ") + " parsed",
          description: data.length + " lines found",
          variant: "success",
        })

        const filesMetaData: FileMetaData = {
          name: files[0].name, // TODO: Better naming for multiple files?
          lastModified: Math.max(...files.map((f) => f.lastModified)),
          size: files.reduce((sum, f) => sum + f.size, 0),
        }

        setData(filesMetaData, _headerRow, data, hideEmptyColumns)
      } else {
        console.error(errorMessage)
        toast({
          title: "File not supported!",
          description: errorMessage,
          variant: "error",
        })
        setData(null, [], [], true)
      }
      console.timeEnd("parseFile")
    },
    [importProject, toast],
  )

  // Surface async parse failures (e.g. ZIP extraction, malformed JSON) as toast instead of
  // dying as unhandled promise rejections / getting stuck in "parsing" state
  const handleParseError = useCallback(
    (e: unknown) => {
      console.error(e)
      toast({
        title: "File not supported!",
        description: String(e),
        variant: "error",
      })
      setParsingState("initial")
    },
    [toast],
  )

  // PWA File Handling API: consume files passed via OS-level "open with" launch
  useEffect(() => {
    if (!("launchQueue" in window)) return
    window.launchQueue?.setConsumer(async (launchParams) => {
      const handles = launchParams.files ?? []
      const files = await Promise.all(handles.map((h) => h.getFile()))
      if (files.length) parseFiles(files, true).catch(handleParseError)
    })
  }, [parseFiles, handleParseError])

  const parseText = useCallback(
    (text: string, syntheticFileName: string, hideEmptyColumns: boolean) => {
      setParsingState("parsing")
      // detect if text looks like proper json
      const isJson = tryParseJSONObject(text) !== false
      if (isJson) {
        syntheticFileName += ".json"
      } else if (isMarkdownTable(text)) {
        syntheticFileName += ".md"
      } else {
        // If no ending parsing logic will attempt CSV parings
      }

      // TODO: A bit hacky and inefficient, but easy way to re-use existing parseFile method
      const syntheticFile = generateSyntheticFile(text, syntheticFileName)
      parseFiles(syntheticFile, hideEmptyColumns).catch(handleParseError)
    },
    [parseFiles, handleParseError],
  )

  const onGenerateSampleData = (rowsAmount = 1337) => {
    const simulatedFileBytes = Array.from(
      { length: rowsAmount * 50 },
      () => "1",
    ).join()
    const sampleData = generateSampleData(rowsAmount)
    setData(
      generateSyntheticFile(simulatedFileBytes, "Generated-Sample.csv"),
      sampleData.headerRow,
      jsonToTable(sampleData.data).data,
      true,
    )
    setDataIncludesHeaderRow(true)
    setDataFormatAlwaysIncludesHeader(true)
  }

  const onClickFeedbackCta = () => {
    // const path = window.location.pathname.replace(/^\/|\/$/g, "")
    const host = window.location.hostname.replace(/^www\./, "")
    const mailtoLink = `mailto:feedback@${host}?subject=Feedback ${host}`
    window.open(mailtoLink, "_blank")
    trackEvent("Button", "FeedbackCta")
  }

  const setData = (
    file: FileMetaData | null,
    headerRow: string[],
    data: string[][],
    hideEmptyColumns: boolean,
  ) => {
    if (!file || !headerRow?.length) {
      setCurrentFile(null)
      setHeaderRow([])
      setAllRows([])
      setColumnRenames({})

      setParsingState("initial")
      return
    }

    setCurrentFile(file)
    setHeaderRow(headerRow)
    setAllRows(data)
    setColumnRenames({})
    setProxyHeader(headerRow)

    // Set displayed data from raw data to display something immediately (will be updated after background calculation finishes)
    setDisplayedHeader(headerRow)
    setDisplayedDataFiltered(data)

    setParsingState("finished")

    // Hide empty columns initially
    // Only scan when the result is actually used (O(rows*cols) otherwise wasted)
    if (hideEmptyColumns) {
      setHiddenColumns(findEmptyColumns(data))
    }
  }

  const readDirectoryRecursively = async (
    dirEntry: FileSystemDirectoryEntry,
  ): Promise<File[]> => {
    const files: File[] = []
    const reader = dirEntry.createReader()

    return new Promise((resolve) => {
      const readEntries = () => {
        reader.readEntries(async (entries) => {
          if (entries.length === 0) {
            resolve(files)
            return
          }

          for (const entry of entries) {
            // Skip files/folders starting with a dot
            if (entry.name.startsWith(".")) {
              continue
            }

            if (entry.isDirectory) {
              const subDirEntry = entry as FileSystemDirectoryEntry
              const subFiles = await readDirectoryRecursively(subDirEntry)
              files.push(...subFiles)
            } else if (entry.isFile) {
              const fileEntry = entry as FileSystemFileEntry
              const file = await new Promise<File>((resolveFile) => {
                fileEntry.file((f) => resolveFile(f))
              })
              files.push(file)
            }
          }

          // Continue reading if there are more entries
          readEntries()
        })
      }

      readEntries()
    })
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()

    setDragging(false)

    let files: File[] = []

    // Collect all entries synchronously (dataTransfer is only available in sync context)
    const entries: (FileSystemEntry | null)[] = []
    if (e.dataTransfer?.items && e.dataTransfer.items.length > 0) {
      for (let i = 0; i < e.dataTransfer.items.length; i++) {
        const item = e.dataTransfer.items[i]
        if (item.kind === "file") {
          entries.push(item.webkitGetAsEntry())
        }
      }
    }

    // Fallback if items API didn't work
    if (entries.length === 0 && e.dataTransfer?.files) {
      files = [...e.dataTransfer.files]
    } else {
      // Now process entries asynchronously
      for (const entry of entries) {
        if (!entry) continue
        if (entry.isDirectory) {
          const dirEntry = entry as FileSystemDirectoryEntry
          const dirFiles = await readDirectoryRecursively(dirEntry)
          files.push(...dirFiles)
        } else if (entry.isFile) {
          const fileEntry = entry as FileSystemFileEntry
          const file = await new Promise<File>((resolve) => {
            fileEntry.file((f) => resolve(f))
          })
          files.push(file)
        }
      }
    }

    console.log("dropped files:", files)
    if (files.length) {
      const firstFile = files[0]
      const isTransformer = firstFile.name.endsWith(".fg.json")
      if (isTransformer) {
        if (parsingStateRef.current !== "finished") {
          toast({
            title: "Transformer ignored — load a data file first to apply it.",
          })
          return
        }
        const contentAsText: string = await readFileToString(firstFile)

        // eslint-disable-next-line react-hooks/immutability
        importTransformer(contentAsText)
        trackEvent("Transformer", "Drop")
      } else {
        if (parsingStateRef.current !== "initial") {
          toast({
            title:
              "Drop ignored — clear the current file first, or drop a .fg.json transformer.",
          })
          return
        }
        parseFiles(files, true).catch(handleParseError)
        trackEvent("File", "Drop")
      }
    }
  }

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(e.target.files || [])
    console.log("selected files:", files)

    e.preventDefault()
    e.stopPropagation()

    if (files.length) {
      const firstFile = files[0]
      // The picker is only mounted in `"initial"` state, and a transformer is
      // only meaningful with data already loaded, so reject it here with a toast
      // instead of letting it fall through to parseFiles where .fg.json would
      // be mis-parsed as ordinary JSON ("No array in JSON found").
      if (firstFile.name.endsWith(".fg.json")) {
        toast({
          title: "Transformer ignored — load a data file first to apply it.",
        })
        return
      }
      parseFiles(files, true).catch(handleParseError)
    }

    trackEvent("File", "Select")
  }

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    // console.log("handleDragEnter", e);
    setDragging(true)
  }

  // const handleDragLeave = (e: DragEvent) => {
  //   e.preventDefault()
  //   e.stopPropagation()
  //   // console.log("handleDragLeave", e);
  //   // setDragging(false)
  // }

  const handleWindowMouseOut = (e: MouseEvent) => {
    // As we bascially allow dropping in the whole window only set to false when leaving the window
    setDragging(false)
  }

  // Start loading the (large) Monaco chunk in the background so opening the
  // filter dialog doesn't have to wait for the download.
  React.useEffect(() => {
    import("@/components/ui/MonacoEditorLocal")
  }, [])

  React.useEffect(() => {
    const dropRef = drop.current

    // @ts-ignore
    dropRef.addEventListener("dragover", handleDragOver)
    // @ts-ignore
    dropRef.addEventListener("drop", handleDrop)
    // @ts-ignore
    dropRef.addEventListener("dragenter", handleDragEnter)
    // @ts-ignore
    // drop.current.addEventListener("dragleave", handleDragLeave)

    return () => {
      // @ts-ignore
      dropRef.removeEventListener("dragover", handleDragOver)
      // @ts-ignore
      dropRef.removeEventListener("drop", handleDrop)
      // @ts-ignore
      dropRef.removeEventListener("dragenter", handleDragEnter)
      // @ts-ignore
      // drop.current.removeEventListener("dragleave", handleDragLeave)
    }
  }, [])

  React.useEffect(() => {
    window.addEventListener("mouseout", handleWindowMouseOut)

    return () => {
      window.removeEventListener("mouseout", handleWindowMouseOut)
    }
  }, [])

  // Check URL for data/project hash
  React.useEffect(() => {
    if (typeof window !== "undefined") {
      const hash = window.location.hash
      const StartHashContent = 3
      // Truncated / corrupted links must not leave the app stuck in "parsing"
      const onUrlDataError = (error: unknown) => {
        console.error(error)
        toast({
          title: "Loading data from link failed",
          description: "The link seems to be incomplete or corrupted.",
          variant: "error",
        })
        setParsingState("initial")
      }
      // console.log(hash)
      if (hash) {
        if (hash.startsWith("#d=")) {
          trackEvent("UrlParse", "Data")

          // eslint-disable-next-line react-hooks/set-state-in-effect -- mount-time sync from location.hash (external system, public API per README)
          setParsingState("parsing")
          const data = hash.substring(StartHashContent)
          let decoded: string | null
          // If string looks like base64 -> decoded that
          decoded = tryBase64Decode(data)
          // Otherwise assume URI encoded (as it is in hash part of URL that should be enough, decodeURIComponent it not required)
          if (!decoded) {
            try {
              decoded = decodeURI(data)
            } catch (error) {
              onUrlDataError(error)
              decoded = null
            }
          }
          if (decoded !== null) {
            parseText(decoded, "URL Data", true)
          }
        } else if (hash.startsWith("#c=")) {
          trackEvent("UrlParse", "CompressedData")

          setParsingState("parsing")
          base64GzippedToString(hash.substring(StartHashContent)).then(
            (decompressed) => {
              parseText(decompressed, "URL Data", true)
            },
            onUrlDataError,
          )
        } else if (hash.startsWith("#p=")) {
          trackEvent("UrlParse", "Project")
          setParsingState("parsing")

          base64GzippedToString(hash.substring(StartHashContent)).then((p) => {
            importProject(p)
          }, onUrlDataError)
        }
        history.replaceState(undefined, "", "#")
      }
    }
  }, [importProject, parseText, toast])

  // console.log("dragging", dragging)

  const onFilterToggle = (
    columnIndex: number,
    filterValue: FilterValue,
    isAdding: boolean,
  ) => {
    let newColFilter: ColumnFilter
    const existingColFilter = filters.find((_) => _.columnIndex === columnIndex)
    // Easy case: No filter for this column so far => Simply add with clicked value
    if (!existingColFilter) {
      newColFilter = { columnIndex: columnIndex, filterValues: [filterValue] }
    } else {
      if (isAdding) {
        // With meta key pressed allow selecting of several values
        newColFilter = {
          columnIndex: columnIndex,
          filterValues: existingColFilter.filterValues.find(
            (ef) => ef.value === filterValue.value,
          )
            ? existingColFilter.filterValues.filter(
                (iv) => iv.value !== filterValue.value,
              )
            : [...existingColFilter.filterValues, filterValue],
        }
      } else {
        // Deselect already selected / replace
        newColFilter = {
          columnIndex: columnIndex,
          filterValues: existingColFilter.filterValues.find(
            (ef) => ef.value === filterValue.value,
          )
            ? existingColFilter.filterValues.filter(
                (iv) => iv.value !== filterValue.value,
              )
            : [filterValue],
        }
      }
    }
    const updatedFilters = [
      ...filters.filter((_) => _.columnIndex !== columnIndex),
      newColFilter,
    ].filter((f) => f.filterValues.length)
    setFilters(updatedFilters)
  }

  // // Update headerRow based on transformers
  // const displayedHeader = useMemo(() => {
  //   const transformedHeaderRow = cloneDeep(headerRow)
  //   for (const transformer of transformers) {
  //     if (transformer.asNewColumn) {
  //       transformedHeaderRow.splice(
  //         transformer.columnIndex + 1,
  //         0,
  //         transformer.newColumnName ||
  //           headerRow[transformer.columnIndex] + "_NEW",
  //       )
  //     }
  //   }
  //   return transformedHeaderRow
  // }, [headerRow, transformers])

  useEffect(() => {
    // Bump request id on every recalculation (also invalidates in-flight worker responses)
    const requestId = ++workerRequestIdRef.current
    if (!allRows?.length) {
      // No calculation will complete for this run (in-flight worker responses were
      // invalidated by the requestId bump above), so don't leave the flag stuck.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting stale in-progress flag when in-flight work is invalidated
      setCalculationInProgress(false)
      return
    }

    // Run all user-space JS code in worker
    if (transformers.length || !!appliedFilterFunctionCode) {
      workerCalcStartRef.current = performance.now()
      setCalculationInProgress(true)
      // Avoid UI lag due to copy/serializing of large data
      setTimeout(() => {
        displayedDataWorkerRef.current?.postMessage({
          requestId,
          allRows,
          transformers,
          headerRow,
          filters,
          search,
          searchOptions,
          sortSetting,
          appliedFilterFunctionCode,
          renames: columnRenames,
        })
      }, 1)
    } else {
      // For simple cases do filtering in main thread (todo: also limit for non-large files?)
      // No user-space code in this branch, so filtering/counting runs on plain arrays (proxies would add per-cell overhead)
      // No renames: keep the original reference (downstream memoization keys
      // off header identity); otherwise apply the rename map by display index.
      const displayedHeaderWithRenames =
        Object.keys(columnRenames).length === 0
          ? headerRow
          : Object.entries(columnRenames).reduce(
              (acc, [indexStr, newName]) => {
                const index = Number(indexStr)
                if (index >= 0 && index < acc.length) acc[index] = newName
                return acc
              },
              [...headerRow],
            )
      const displayedDataFiltered = applyFilters(
        allRows,
        // Column-scoped search addresses the displayed (renamed) names
        displayedHeaderWithRenames,
        filters,
        search,
        searchOptions,
        sortSetting,
        appliedFilterFunctionCode,
      )

      const columnInfos = countValues(
        displayedHeaderWithRenames,
        allRows,
        displayedDataFiltered,
      )
      setDisplayedHeader(displayedHeaderWithRenames)
      setProxyHeader(headerRow)
      // Wrap rows only once afterwards to still allow access by header name in user code (e.g. FreeQuery)
      // NOTE: proxies resolve the ORIGINAL header names first — user code
      // addresses columns by original name; renamed names work as aliases.
      setDisplayedDataFiltered(
        displayedDataFiltered.map((row) =>
          createRowProxy(row, headerRow, displayedHeaderWithRenames),
        ),
      )
      // No filter function in this branch, so the filtered rows already are
      // the pre-filter-function set
      setDisplayedDataPreFilterFunc(null)
      setColumnInfos(columnInfos)
      // Sync the flag with the worker branch's onmessage. Without this, a stale
      // worker response (ignored by the requestId guard) could leave the flag
      // stuck at `true` and the UI dimmed indefinitely.
      setCalculationInProgress(false)
    }
  }, [
    allRows,
    transformers,
    headerRow,
    filters,
    search,
    searchOptions,
    sortSetting,
    appliedFilterFunctionCode,
    columnRenames,
  ])

  // const displayedData = useMemo(() => {
  //   console.time("applyTransfomer")

  //   // Allow access via headerName in subsequent code (esp. user functions)
  //   const transformedData = allRows.map((row) =>
  //     createRowProxy(cloneDeep(row), displayedHeader),
  //   )

  //   if (!transformers.length) {
  //     console.timeEnd("applyTransfomer")
  //     return transformedData
  //   }

  //   for (const [rowIndex, row] of transformedData.entries()) {
  //     for (const columnIndex of row.keys()) {
  //       for (const transformer of transformers) {
  //         if (transformer.columnIndex === columnIndex) {
  //           let newValue
  //           try {
  //             newValue = transformer.transformer(
  //               row[columnIndex],
  //               columnIndex,
  //               rowIndex,
  //               displayedHeader[columnIndex],
  //               transformedData,
  //               allRows[rowIndex][columnIndex],
  //             )
  //           } catch (err: any) {
  //             console.error("Error while applying transformer:", err.toString())
  //             newValue = err.toString()
  //           }
  //           if (transformer.asNewColumn) {
  //             row.splice(columnIndex + 1, 0, newValue)
  //           } else {
  //             row[columnIndex] = newValue
  //           }
  //         }
  //       }
  //     }
  //   }

  //   console.timeEnd("applyTransfomer")
  //   return transformedData
  // }, [allRows, transformers, displayedHeader])

  // const displayedDataFiltered = useMemo(() => {
  //   console.time("filterAndSorting")

  //   const filtersFlat = filters.flatMap((f) =>
  //     f.filterValues.map((fv) => ({ ...fv, columnIndex: f.columnIndex })),
  //   )
  //   const [includeFilters, excludeFilters] = partition(
  //     filtersFlat,
  //     (fv) => fv.included,
  //   )
  //     .map((ff) => groupBy(ff, "columnIndex"))
  //     .map((fg) =>
  //       Object.entries(fg).map((oe) => ({
  //         columnIndex: Number(oe[0]),
  //         filterValues: oe[1].map((fv) => omit(fv, "columnIndex")),
  //       })),
  //     )

  //   let filteredData = filters.length
  //     ? displayedData.filter((row) => {
  //         const isExcluded = excludeFilters.some((filter) =>
  //           filter.filterValues.some((filterValue) => {
  //             if (Array.isArray(row[filter.columnIndex])) {
  //               if (filterValue.value) {
  //                 return row[filter.columnIndex].some(
  //                   (cellValue: any) =>
  //                     filterValue.value === valueAsStringSimplified(cellValue),
  //                 )
  //               } else {
  //                 // "Empty" filter case => Exclude also empty arrays
  //                 return row[filter.columnIndex].length === 0
  //               }
  //             } else {
  //               return (
  //                 filterValue.value ===
  //                 valueAsStringSimplified(row[filter.columnIndex])
  //               )
  //             }
  //           }),
  //         )

  //         // Explicit exclusion should have priority when in doubt
  //         if (isExcluded) {
  //           return false
  //         }

  //         if (includeFilters.length) {
  //           // For inclusion filter: Apply OR logic within the same column, but AND conjunction across columns
  //           const isIncluded = includeFilters.every((filter) =>
  //             filter.filterValues.some((filterValue) => {
  //               if (Array.isArray(row[filter.columnIndex])) {
  //                 if (filterValue.value) {
  //                   return row[filter.columnIndex].some(
  //                     (cellValue: any) =>
  //                       filterValue.value ===
  //                       valueAsStringSimplified(cellValue),
  //                   )
  //                 } else {
  //                   // "Empty" filter case => Include also empty arrays
  //                   return row[filter.columnIndex].length === 0
  //                 }
  //               } else {
  //                 return (
  //                   filterValue.value ===
  //                   valueAsStringSimplified(row[filter.columnIndex])
  //                 )
  //               }
  //             }),
  //           )

  //           return isIncluded
  //         } else {
  //           // No inclusion filter used => Do not filter any out & display all
  //           return true
  //         }
  //       })
  //     : displayedData

  //   const searchSplits = search.split(":")
  //   const searchColumnIndex = displayedHeader.findIndex(
  //     (header) => header === searchSplits[0],
  //   )
  //   const isColumnSearch = searchSplits.length > 1 && searchColumnIndex > -1
  //   const searchValue = isColumnSearch
  //     ? searchSplits.slice(1).join(":")
  //     : search

  //   filteredData = search.length
  //     ? filteredData.filter((row) =>
  //         isColumnSearch
  //           ? searchMatch(row[searchColumnIndex], searchValue)
  //           : row.some((value) => searchMatch(value, searchValue)),
  //       )
  //     : filteredData

  //   // Apply sorting before filter function as might impact results
  //   if (sortSetting) {
  //     filteredData = orderBy(
  //       filteredData,
  //       (e) => e[sortSetting?.columnIndex],
  //       sortSetting.sortOrder,
  //     )
  //   }

  //   // Apply filter function if set
  //   if (appliedFilterFunctionCode) {
  //     const compilationResult = compileFilterCode(
  //       appliedFilterFunctionCode,
  //       displayedData[0],
  //     )
  //     const cache = {}
  //     if (compilationResult.filter && !compilationResult.error) {
  //       filteredData = filteredData.filter((row, i) =>
  //         applyFilterFunction(row, i, compilationResult.filter!, cache),
  //       )
  //     }
  //   }

  //   console.timeEnd("filterAndSorting")

  //   return filteredData
  // }, [
  //   displayedData,
  //   filters,
  //   search,
  //   appliedFilterFunctionCode,
  //   displayedHeader,
  //   sortSetting,
  // ])

  // const columnInfos = useMemo(() => {
  //   return countValues(displayedHeader, displayedData, displayedDataFiltered)
  // }, [displayedHeader, displayedData, displayedDataFiltered])

  const fileInfos: string[] = []
  const isFiltered =
    filters.length > 0 || search.length > 0 || !!appliedFilterFunctionCode

  if (currentFile) {
    fileInfos.push(formatBytes(currentFile.size))
  }
  if (allRows.length) {
    fileInfos.push(`${allRows.length.toLocaleString()} rows`)
  }

  const getExportFileBase = (): string => {
    const currentFileName = currentFile!.name.substring(
      0,
      currentFile!.name.lastIndexOf(".") > 0
        ? currentFile!.name.lastIndexOf(".")
        : currentFile!.name.length,
    )
    return cleanForFileName(currentFileName)
  }

  const getExportFileName = (newEnding: string): string =>
    getExportFileBase() + "." + newEnding

  const exportProject = (): ProjectExport => {
    const project: ProjectExport = {
      v: 3,
      name: currentFile!.name!,
      // v3: plain arrays instead of objects — objects would reorder
      // integer-like column names and re-nest dotted/bracketed ones, which
      // misaligns all index-based state (filters, sort, hidden columns, ...)
      data: JSON.stringify([headerRow, ...allRows], jsonReplacer),
      columnRenames,
      transformers: transformers.map((t) => omit(t, "transformer")),
      hiddenColumns: hiddenColumns,
      filters: filters,
      filterFunction: appliedFilterFunctionCode,
      search: search,
      searchOptions: searchOptions,
      sortSetting: sortSetting,
    }
    return project
  }

  interface ExportOptions {
    stringifyArrays?: boolean
    maxValueLength?: number
  }

  const getExportData = (options?: Partial<ExportOptions>): any[][] => {
    const stringifyArrays = options?.stringifyArrays ?? false
    const maxValueLength = options?.maxValueLength
    // Need to filter columns as they are still part of displayed data for index consistency
    return [displayedHeader, ...displayedDataFiltered].map((row) =>
      row
        .filter((v, i) => !hiddenColumns.includes(i))
        .map((v) => (stringifyArrays && Array.isArray(v) ? String(v) : v))
        .map((v) =>
          maxValueLength && typeof v === "string"
            ? (v as string).substring(0, maxValueLength)
            : v,
        ),
    )
  }

  const exportTransformer = (): TransformerExport => {
    const transformerExport = {
      v: 1,
      transformers: transformers.map((t) => omit(t, "transformer")),
      hiddenColumns: hiddenColumns,
      filters: filters,
      filterFunction: appliedFilterFunctionCode,
      search: search,
      searchOptions: searchOptions,
      sortSetting: sortSetting,
    }
    return transformerExport
  }

  function importTransformer(p: TransformerExport | string): void {
    try {
      const transformerImport: TransformerExport =
        typeof p === "string" ? JSON.parse(p) : p
      // console.log(transformerExport)

      setTransformers(transformerImport.transformers || [])
      // The import replaces the whole filter state, the filter function included
      setFilterFunctionCode(transformerImport.filterFunction || "")
      setAppliedFilterFunctionCode(transformerImport.filterFunction || null)
      setFilters(validateFiltersImport(transformerImport.filters))
      // Keep the visible search input in sync with the applied search
      setSearchInputValue(transformerImport.search || "")
      setSearch(transformerImport.search || "")
      setSearchOptions(transformerImport.searchOptions || defaultSearchOptions)
      setHiddenColumns(transformerImport.hiddenColumns || [])
      setSortSetting(transformerImport.sortSetting || null)
      // Renames are keyed by display index of the file they were made on —
      // an imported transformer set may target a different file entirely.
      setColumnRenames({})

      toast({
        title: "Transformer applied",
        // description: data.length + " lines",
        variant: "success",
      })
    } catch (error) {
      // Most probably incomplete/corrupted URL data
      console.error(error)
      toast({
        title: "Transformer import failed",
        variant: "error",
      })
    }
  }

  const exportPopoverEntries = [
    [
      {
        text: "Export…",
        icon: <ArchiveBoxArrowDownIconSolid />,
        onSelect: () => {
          setExportDialogOpen(true)
        },
      },
      {
        text: "Export as CSV",
        icon: <ArchiveBoxArrowDownIconSolid />,
        onSelect: () => {
          const fileName = getExportFileName("csv")
          saveFile(
            new Blob([
              stringifyCSV(getExportData(), {
                cast: {
                  boolean: (v) => String(v),
                  date: (v) => v.toISOString(),
                },
              }),
            ]),
            fileName,
          )
          toast({
            title: "CSV exported",
            variant: "success",
          })
          trackEvent("Export", "CSV")
        },
      },
      {
        text: "Export as XLSX",
        icon: <ArchiveBoxArrowDownIconSolid />,
        disabled:
          // https://support.microsoft.com/en-us/office/excel-specifications-and-limits-1672b34d-7043-467e-8e27-269d656771c3
          displayedDataFiltered.length >= 1048576 ||
          displayedHeader.length >= 16384,
        onSelect: () => {
          trackEvent("Export", "XLSX")

          const fileName = getExportFileName("xlsx")
          const workbook = XLSX.utils.book_new()
          try {
            const worksheet = XLSX.utils.aoa_to_sheet(
              getExportData({
                stringifyArrays: true,
                // Excel max limit per cell: https://support.microsoft.com/en-us/office/excel-specifications-and-limits-1672b34d-7043-467e-8e27-269d656771c3
                maxValueLength: 32767,
              }),
            )
            // Match the export dialog: filterable/sortable header row
            if (worksheet["!ref"]) {
              worksheet["!autofilter"] = { ref: worksheet["!ref"] }
            }
            XLSX.utils.book_append_sheet(
              workbook,
              worksheet,
              cleanWorksheetName(fileName),
            )
            XLSX.writeFile(workbook, fileName, {
              bookType: "xlsx",
              compression: true,
            })
          } catch (error: any) {
            toast({
              title: error.message || String(error),
              variant: "error",
            })
            return
          }
          toast({
            title: "XLSX exported",
            variant: "success",
          })
        },
      },
      {
        text: "Export as JSON",
        icon: <ArchiveBoxArrowDownIconSolid />,
        onSelect: () => {
          const fileName = getExportFileName("json")
          saveFile(
            new Blob([
              JSON.stringify(tableToJson(getExportData()), jsonReplacer, "\t"),
            ]),
            fileName,
          )
          toast({
            title: "JSON exported",
            variant: "success",
          })
          trackEvent("Export", "JSON")
        },
      },
    ],
    [
      {
        text: "Copy as TSV",
        disabled: !clipboardAvailable,
        title: clipboardAvailable ? undefined : clipboardUnavailableHint,
        icon: <ClipboardDocumentCheckIcon />,
        onSelect: async () => {
          navigator.clipboard.writeText(
            stringifyCSV(getExportData(), {
              delimiter: "\t",
              cast: {
                boolean: (v) => String(v),
                date: (v) => v.toISOString(),
              },
            }),
          )
          toast({
            title: "TSV copied to clipboard",
            variant: "success",
          })
          trackEvent("Export", "TSV")
        },
      },
      {
        text: "Copy as Markdown",
        disabled: !clipboardAvailable,
        title: clipboardAvailable ? undefined : clipboardUnavailableHint,
        icon: <ClipboardDocumentCheckIcon />,
        onSelect: async () => {
          await navigator.clipboard.writeText(
            stringifyMarkdownTable(getExportData()),
          )
          toast({
            title: "Markdown copied to clipboard",
            variant: "success",
          })
          trackEvent("Export", "Markdown")
        },
      },
    ],
    [
      {
        text: "Save Project (Data + Transformer)",
        icon: <ArchiveBoxArrowDownIconSolid />,
        onSelect: async () => {
          const fileName = getExportFileName("fg")
          const dataBlob = await compressString(
            JSON.stringify(exportProject()),
          ).then((_) => _.blob())
          await saveFile(dataBlob, fileName)
          toast({
            title: "Project exported",
            variant: "success",
          })
          trackEvent("Export", "Project")
        },
      },
      {
        text: "Save Transformer File",
        icon: <ArchiveBoxArrowDownIconSolid />,
        onSelect: async () => {
          const fileName = "Transformer - " + getExportFileName("fg.json")
          saveFile(
            new Blob([JSON.stringify(exportTransformer(), null, "\t")]),
            fileName,
          )
          toast({
            title: "Transformer file exported",
            variant: "success",
          })
          trackEvent("Export", "Transformer")
        },
      },
      {
        text: "Share Link",
        disabled: !clipboardAvailable,
        title: clipboardAvailable ? undefined : clipboardUnavailableHint,
        icon: <ShareIcon />,
        onSelect: async () => {
          const project = exportProject()

          const urlWithoutHash = window.location.href.split("#")[0]

          console.time("Compressing")
          const base64Data = await stringToBase64Gzipped(
            JSON.stringify(project),
          )
          // console.log(base64Data)
          console.timeEnd("Compressing")

          const newHash = `#p=${base64Data}`
          const targetUrl = urlWithoutHash + newHash
          await navigator.clipboard.writeText(targetUrl)
          toast({
            title: "Link copied to clipboard",
          })
        },
      },
    ],
  ]

  const clearFilterButton = isFiltered ? (
    <button
      title="Clear all filters"
      onPointerDown={() => {
        setFilters([])
        setSearchInputValue("")
        setSearch("")
        setSearchOptions(defaultSearchOptions)
        setFilterFunctionCode("")
        setAppliedFilterFunctionCode(null)
      }}
      className="bg-transparent align-bottom text-sm text-gray-500 rounded-full p-1 hover:bg-gray-200 transition-colors duration-300"
    >
      <svg
        className="w-4 h-4"
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          d="M6 18L18 6M6 6l12 12"
        ></path>
      </svg>
    </button>
  ) : null

  return (
    <TooltipProvider delayDuration={500} skipDelayDuration={150}>
      <div
        ref={drop}
        className="h-screen p-2 relative"
        // onDragEnter={handleDragEnter}
        // onDragOver={handleDragOver}
        // onDrop={handleDrop}
        onPaste={(e) => {
          // Do not want to replace current data in case of accidental paste
          if (!currentFile) {
            const contentAsText = e.clipboardData.getData("text")
            // console.log(contentAsText)
            parseText(contentAsText, "CLIPBOARD", true)
            trackEvent("File", "Paste")
          }
        }}
      >
        {(() => {
          switch (parsingState) {
            case "initial":
              return (
                <div>
                  <ThemeToggle className="absolute top-2.5 right-2.5" />
                  <h1 className="text-6xl text-gray-700 m-4">FileGlance</h1>
                  <div className="text-2xl text-gray-500 m-4">
                    {description}
                  </div>
                  <Link
                    href="/about"
                    className="text-xl text-gray-500 font-medium py-2 px-4 rounded-sm transition-colors duration-200 no-underline hover:text-blue-900 hover:underline"
                  >
                    📖 Learn more ...
                  </Link>
                  <div className="flex flex-col items-center">
                    <FileChooser
                      handleFileSelected={handleFileSelected}
                      isDragging={dragging}
                    ></FileChooser>

                    <span className="text-3xl text-gray-500 hidden sm:block">
                      Just want to play around?
                    </span>

                    <button
                      onClick={(e) => {
                        setParsingState("parsing")
                        setTimeout(() => {
                          onGenerateSampleData(e.metaKey ? 133_700 : 1337)
                        }, 50)
                        trackEvent("Button", "GenerateSampleData")
                      }}
                      className="text-2xl hover:bg-gray-100 text-gray-600 font-medium py-2 px-4 rounded-sm transition-colors duration-200 cursor-pointer hidden sm:inline-block"
                    >
                      📂 Load sample data
                    </button>

                    <span className="text-xl text-gray-500 mt-8">
                      Found a bug? Feedback? Ideas?
                    </span>

                    <button
                      onClick={onClickFeedbackCta}
                      className="text-lg hover:bg-gray-100 text-gray-600 font-medium py-2 px-4 rounded-sm transition-colors duration-200 cursor-pointer"
                    >
                      ✉️ Let me know!
                    </button>
                  </div>
                </div>
              )
            case "parsing":
              return (
                <div className="flex h-screen">
                  <div className="m-auto text-2xl text-gray-500">
                    <span>parsing</span>
                    <span> {currentFile?.name || ""} </span>
                    <span>...</span>
                  </div>
                </div>
              )
            case "finished":
              return (
                <React.Fragment>
                  <div className="mb-2 flex flex-row items-center justify-between">
                    <div className="flex min-w-0 flex-row items-baseline">
                      <div className="max-w-prose min-w-0">
                        <MiddleEllipsis>
                          <span className="text-2xl" title={currentFile?.name}>
                            {currentFile?.name || ""}{" "}
                          </span>
                        </MiddleEllipsis>
                      </div>
                      <span className="text-gray-500 text-sm ml-1.5 shrink-0 whitespace-nowrap">
                        {fileInfos.join(", ")}
                        {fileInfos.length > 0 && ", "}
                        {isFiltered ? (
                          <FilterExplanation
                            filteredCount={displayedDataFiltered.length}
                            totalCount={allRows.length}
                            clauses={describeFilters(
                              displayedHeader.length
                                ? displayedHeader
                                : headerRow,
                              filters,
                              search,
                              appliedFilterFunctionCode,
                              searchOptions,
                            )}
                          />
                        ) : (
                          "all shown"
                        )}
                      </span>
                      <span className="shrink-0">{clearFilterButton}</span>

                      <span className="flex shrink-0 flex-row items-center ml-3">
                        <Label
                          htmlFor="hasHeader"
                          className="mr-1 whitespace-nowrap text-gray-500 text-sm"
                        >
                          Has Header
                        </Label>
                        <Switch
                          id="hasHeader"
                          data-testid={"switch-hasHeader"}
                          disabled={
                            dataFormatAlwaysIncludesHeader || isFiltered
                          }
                          checked={dataIncludesHeaderRow}
                          onCheckedChange={(checked) => {
                            // Column renames are keyed by display index and
                            // tied to the previous header row's identity —
                            // regenerating headers invalidates them.
                            setColumnRenames({})
                            const longestRowLength = maxBy(
                              allRows,
                              (d) => d.length,
                            )!.length
                            if (checked) {
                              // No header row -> With header row
                              // slice(1) instead of shift(): keep state immutable — a same-reference
                              // setAllRows would silently bail out of the re-render
                              const _headerRow = generateHeaderRow(
                                longestRowLength,
                                allRows[0],
                              )
                              setHeaderRow(_headerRow)
                              setAllRows(allRows.slice(1))
                            } else {
                              // With header row -> no header row
                              const _headerRow =
                                generateHeaderRow(longestRowLength)
                              setHeaderRow(_headerRow)
                              setAllRows([headerRow, ...allRows])
                            }
                            setDataIncludesHeaderRow(checked)
                          }}
                        ></Switch>
                      </span>
                    </div>
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      value={viewMode}
                      onValueChange={(val) => {
                        if (val)
                          setViewMode(
                            val as "visual" | "datatable" | "freeQuery",
                          )
                      }}
                    >
                      <ToggleGroupItem
                        value="datatable"
                        title="Data Table View"
                        data-testid={"btnTableView"}
                      >
                        <div className="flex items-center justify-center px-2">
                          <TableIcon className="inline-block w-4 h-4" />
                          <span className="hidden 2xl:inline ml-2">Table</span>
                        </div>
                      </ToggleGroupItem>
                      <ToggleGroupItem
                        value="visual"
                        title="Visual View"
                        data-testid={"btnVisualView"}
                      >
                        <div className="flex items-center justify-center px-2">
                          <BarChart2 className="inline-block mx-1 w-4 h-4" />
                          <span className="hidden 2xl:inline ml-2">Visual</span>
                        </div>
                      </ToggleGroupItem>
                      <ToggleGroupItem
                        value="freeQuery"
                        title="Code Query View"
                        data-testid={"btnFreeQueryView"}
                      >
                        <div className="flex items-center justify-center px-2">
                          <Code2 className="inline-block mx-1 w-4 h-4" />
                          <span className="hidden 2xl:inline ml-2">Code</span>
                        </div>
                      </ToggleGroupItem>
                    </ToggleGroup>
                    <div className="flex gap-1">
                      <div className="relative flex items-center">
                        <input
                          ref={searchInputRef}
                          type="search"
                          data-testid="searchInput"
                          className={cn(
                            "min-w-52 bg-gray-50 border border-gray-300 text-gray-700 text-sm rounded-lg p-2 pr-[72px] [&::-webkit-search-cancel-button]:hidden",
                            searchError &&
                              "border-red-500 focus:border-red-500 focus:outline-red-500",
                          )}
                          title={searchError ?? undefined}
                          value={searchInputValue}
                          onChange={(e) => {
                            handleSearchChange(e.target.value)
                          }}
                          onPaste={(e) => {
                            e.stopPropagation()
                          }}
                          placeholder={`Search (${isMac ? "⌘K" : "Ctrl K"})`}
                        ></input>
                        <div className="absolute right-1.5 flex gap-0.5">
                          <Toggle
                            size="sm"
                            pressed={searchOptions.caseSensitive}
                            onPressedChange={(v) => {
                              setSearchOptions((o) => ({
                                ...o,
                                caseSensitive: v,
                              }))
                              // Give immediate feedback even when the query is
                              // empty: jump into the input so typing applies
                              // the new mode right away
                              searchInputRef.current?.focus()
                            }}
                            title="Match Case"
                            aria-label="Match case"
                            data-testid="searchOptCase"
                            className="h-7 px-1.5 min-w-7 text-xs font-mono data-[state=on]:bg-blue-100 data-[state=on]:text-blue-800"
                          >
                            Aa
                          </Toggle>
                          <Toggle
                            size="sm"
                            pressed={searchOptions.regex}
                            onPressedChange={(v) => {
                              setSearchOptions((o) => ({ ...o, regex: v }))
                              searchInputRef.current?.focus()
                            }}
                            title="Use Regular Expression"
                            aria-label="Use regular expression"
                            data-testid="searchOptRegex"
                            className="h-7 px-1.5 min-w-7 text-xs font-mono data-[state=on]:bg-blue-100 data-[state=on]:text-blue-800"
                          >
                            .*
                          </Toggle>
                        </div>
                      </div>

                      <Button
                        data-testid={"btnFilter"}
                        title="Filter rows"
                        variant="ghost"
                        className="py-1 px-2"
                        style={{
                          height: "unset",
                        }}
                        onPointerDown={() => {
                          setFilterDialogOpen(true)
                        }}
                      >
                        {appliedFilterFunctionCode ? (
                          <FunnelIconSolid className="size-5" />
                        ) : (
                          <FunnelIcon className="size-5" />
                        )}
                        <span className="ml-1 hidden 2xl:inline">Filter</span>
                      </Button>
                      {filterDialogOpen && (
                        <FilterDialog
                          open={filterDialogOpen}
                          filterFunctionCode={filterFunctionCode}
                          columnValueCounts={columnInfos}
                          // User code addresses columns by ORIGINAL names
                          // (autocomplete, templates, preview); renamed
                          // display names resolve as aliases
                          headerRow={
                            proxyHeader.length ? proxyHeader : displayedHeader
                          }
                          aliasHeaderRow={displayedHeader}
                          displayedData={displayedDataFiltered}
                          preFilterRows={
                            displayedDataPreFilterFunc ?? displayedDataFiltered
                          }
                          onClose={() => {
                            setFilterDialogOpen(false)
                            // Make sure to always show current applied filter when re-opening first (last draft state can still be recovered from history if needed)
                            if (appliedFilterFunctionCode) {
                              setFilterFunctionCode(appliedFilterFunctionCode)
                            }
                          }}
                          onFilterCodeChange={(code: string) =>
                            setFilterFunctionCode(code)
                          }
                          onApply={(code) => {
                            setFilterDialogOpen(false)
                            setAppliedFilterFunctionCode(code)
                          }}
                          onRemove={
                            appliedFilterFunctionCode
                              ? () => {
                                  setFilterDialogOpen(false)
                                  setAppliedFilterFunctionCode(null)
                                  setFilterFunctionCode("")
                                }
                              : undefined
                          }
                        />
                      )}
                      <ExportDialog
                        open={exportDialogOpen}
                        onClose={() => setExportDialogOpen(false)}
                        fileNameBase={getExportFileBase()}
                        header={displayedHeader}
                        filteredRows={displayedDataFiltered}
                        allRows={transformedAllRows}
                        hiddenColumns={hiddenColumns}
                        isFiltered={isFiltered}
                      />
                      <Button
                        data-testid={"btnExport"}
                        title="Export data"
                        variant="ghost"
                        className="py-1 px-2"
                        style={{
                          height: "unset",
                        }}
                        ref={exportButtonRef}
                        onPointerDown={() => {
                          setPopoverAnchorElement(exportButtonRef.current)
                        }}
                      >
                        <ArrowTopRightOnSquareIcon className="size-5" />
                        <span className="ml-1 hidden 2xl:inline">Export</span>
                      </Button>
                      <MenuPopover
                        id={"exportPopover"}
                        menuItems={exportPopoverEntries}
                        open={Boolean(popoverAnchorElement)}
                        anchorEl={popoverAnchorElement}
                        onClose={handlePopoverClose}
                        onSelect={() => setPopoverAnchorElement(null)}
                        anchorOrigin={{
                          vertical: "bottom",
                          horizontal: "left",
                        }}
                      ></MenuPopover>
                      <ThemeToggle />
                    </div>
                  </div>
                  <div
                    className="flex flex-row h-[calc(100vh-60px)] overflow-clip"
                    style={{
                      opacity: calculationInProgress ? 0.7 : undefined,
                      transition: "opacity 0.3s ease",
                    }}
                    data-testid="DataContentWrapper"
                  >
                    <ValuesInspector
                      // Remount on column-structure change (new file loaded or
                      // an as-new-column transformer inserted) so internal
                      // index-keyed state (per-column value sort order, "show
                      // all values" expansion) can't survive misaligned onto the
                      // shifted columns. Mirrors the headerKey reset in DataTable.
                      key={JSON.stringify(displayedHeader)}
                      columnValueCounts={columnInfos}
                      filters={filters}
                      onFilterToggle={onFilterToggle}
                      openAccordions={openAccordions}
                      onToggleAccordion={(columnIndex: number) => {
                        setOpenAccordions(
                          addOrRemove(openAccordions, columnIndex),
                        )
                      }}
                      hiddenColumns={hiddenColumns}
                      onToggleColumnVisibility={(columnIndex: number) => {
                        setHiddenColumns(
                          addOrRemove(hiddenColumns, columnIndex),
                        )
                      }}
                      totalRowCount={allRows.length}
                      filteredRowCount={displayedDataFiltered.length}
                    ></ValuesInspector>

                    {viewMode === "visual" ? (
                      <VisualView
                        columnInfos={columnInfos}
                        hiddenColumns={hiddenColumns}
                        data={displayedDataFiltered}
                      />
                    ) : viewMode === "freeQuery" ? (
                      <FreeQuery
                        data={displayedDataFiltered}
                        // `headers` in user code: the ORIGINAL names the
                        // row proxies resolve (renames are display-level)
                        headerRow={
                          proxyHeader.length ? proxyHeader : displayedHeader
                        }
                        columnInfos={columnInfos}
                      />
                    ) : (
                      <DataTable
                        key={currentFile?.name}
                        headerRow={displayedHeader}
                        rows={displayedDataFiltered}
                        columnInfos={columnInfos}
                        hiddenColumns={hiddenColumns}
                        sortSetting={sortSetting}
                        onColumnRename={(e) => {
                          // Keyed by DISPLAY index: displayedHeader can be
                          // longer than headerRow (transformer-added columns),
                          // so headerRow must never be indexed by the display
                          // position. The worker applies the renames when it
                          // rebuilds displayedHeader; the direct update here is
                          // only for immediate visual feedback.
                          setColumnRenames((r) => ({
                            ...r,
                            [e.columnIndex]: e.newName,
                          }))
                          setDisplayedHeader((h) =>
                            h.map((n, i) =>
                              i === e.columnIndex ? e.newName : n,
                            ),
                          )
                        }}
                        onSortingChange={(e) => {
                          if (e.sortOrder !== "unsorted") {
                            setSortSetting(e as SortSetting)
                          } else {
                            setSortSetting(null)
                          }
                        }}
                        onTransformerAdded={(e) => {
                          // An asNewColumn transform inserts a column after e.columnIndex,
                          // shifting all later columns right by one. Keep existing transformers
                          // pointed at their column (same shift as filters/hiddenColumns below).
                          setTransformers([
                            ...transformers.map((t) =>
                              e.asNewColumn && t.columnIndex > e.columnIndex
                                ? { ...t, columnIndex: t.columnIndex + 1 }
                                : t,
                            ),
                            e,
                          ])
                          // Shift filters on columns after the inserted one; filters on the original
                          // column intentionally survive (asNewColumn leaves that column untouched)
                          setFilters(
                            filters.map((f) => {
                              if (
                                e.asNewColumn &&
                                f.columnIndex > e.columnIndex
                              ) {
                                return {
                                  ...f,
                                  columnIndex: f.columnIndex + 1,
                                }
                              } else {
                                return f
                              }
                            }),
                          )
                          if (e.asNewColumn) {
                            setHiddenColumns(
                              hiddenColumns.map((i) =>
                                i > e.columnIndex ? i + 1 : i,
                              ),
                            )
                            // Column renames are keyed by display index too:
                            // same shift rule as hiddenColumns above.
                            setColumnRenames(
                              Object.fromEntries(
                                Object.entries(columnRenames).map(
                                  ([indexStr, newName]) => {
                                    const index = Number(indexStr)
                                    return [
                                      index > e.columnIndex ? index + 1 : index,
                                      newName,
                                    ]
                                  },
                                ),
                              ),
                            )
                            setOpenAccordions(
                              openAccordions.map((i) =>
                                i > e.columnIndex ? i + 1 : i,
                              ),
                            )
                            // Keep the sort pointed at the same column (same
                            // shift rule as filters above; a sort on the
                            // target column or earlier ones correctly stays).
                            if (
                              sortSetting &&
                              sortSetting.columnIndex > e.columnIndex
                            ) {
                              setSortSetting({
                                ...sortSetting,
                                columnIndex: sortSetting.columnIndex + 1,
                              })
                            }
                          }
                        }}
                      ></DataTable>
                    )}
                  </div>
                </React.Fragment>
              )
          }
        })()}
      </div>
    </TooltipProvider>
  )
}

// Support legacy format for downwards compatibility and simpler variant when create projects from other apps
function instanceOfColumnFilterSimple(
  object: any,
): object is ColumnFilterSimple {
  return "includedValues" in object
}

function validateFiltersImport(
  filterToImport?: null | ColumnFilter[] | ColumnFilterSimple[],
): ColumnFilter[] {
  return (filterToImport || []).map((f) => {
    if (instanceOfColumnFilterSimple(f)) {
      return {
        columnIndex: f.columnIndex,
        filterValues: f.includedValues.map((ic) => ({
          included: true,
          value: ic,
        })),
      } as ColumnFilter
    } else {
      return f
    }
  })
}

interface ProjectExport {
  v?: number
  data: string
  filters?: ColumnFilter[] | ColumnFilterSimple[]
  hiddenColumns?: number[]
  name?: string
  search?: string
  searchOptions?: SearchOptions
  filterFunction?: string | null
  transformers?: Omit<Transformer, "transformer">[]
  sortSetting?: SortSetting | null
  /** v3+: column renames keyed by displayed column index */
  columnRenames?: Record<number, string>
}

interface TransformerExport extends Omit<
  ProjectExport,
  "data" | "name" | "columnRenames"
> {}
