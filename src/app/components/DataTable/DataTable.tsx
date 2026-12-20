import { orderBy, uniq } from "lodash-es"
import React, { useCallback, useEffect, useState, useMemo, useRef } from "react"
import { AutoSizer } from "react-virtualized-auto-sizer"
import { List, useListRef } from "react-window"

import {
  ClipboardDocumentCheckIcon,
  ClipboardDocumentListIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  PencilSquareIcon,
} from "@heroicons/react/20/solid"

import { CogIcon as CogIconMicro } from "@heroicons/react/16/solid"
import { BookmarkSlashIcon } from "@heroicons/react/24/outline"

import "./DataTable.css"

import { ColumnInfos } from "../ValueInspector"
import { MenuPopover } from "../../../components/ui/Popover"
import { Modal } from "../../../components/ui/Modal"
import { Button } from "../../../components/ui/button"
import { Input } from "../../../components/ui/input"
import useWindowDimensions from "../../../hooks/useWindowDimensions"
import {
  CellTooltip,
  columnWidthVar,
  Row,
  RowProps,
  StickyRow,
} from "./VirtualizedList"
import { useToast } from "@/hooks/use-toast"
import { clipboardAvailable, clipboardUnavailableHint } from "@/constants"
import {
  getScrollbarWidth,
  isLink,
  SortSetting,
  valueAsStringFormatted,
  rowToJson,
} from "@/utils"
import TransformDialog from "../TransformDialog"
import {
  formatColumnForPrompt,
  formatSampleValues,
} from "@/ai/transformerPrompt"
import RowDetailDialog from "./RowDetailDialog"
import useKeyPress from "@/hooks/useKeyPress"
import {
  clampColumnWidthPx,
  computeColumnWidths,
  computeContentFitWidthPx,
} from "./columnWidths"

export interface SortEvent {
  columnIndex: number
  sortOrder: "asc" | "desc" | "unsorted"
}

export interface TransformerAddedEvent {
  columnIndex: number
  transformerFunctionCode: string
  asNewColumn: boolean
  newColumnName?: string
}

interface TransformerSampleResult {
  value: any
  result: string | null
  error: string | null
}
interface TransformerValidation {
  code: string | null
  compilationError: string | null
  sampleResults: TransformerSampleResult[]
}

export const DataTable = (props: {
  headerRow: string[]
  rows: Array<Array<any>>
  columnInfos: ColumnInfos[]
  hiddenColumns: number[]
  sortSetting: SortSetting | null
  onSortingChange: (e: SortEvent) => void
  onTransformerAdded: (e: TransformerAddedEvent) => void
  /** Renaming edits the header row in place (the header is kept separately
   * from the data rows, so no row/transform machinery is involved) */
  onColumnRename: (e: { columnIndex: number; newName: string }) => void
  style?: React.CSSProperties
}) => {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions()

  const { toast } = useToast()
  const transformerValidationWorkerRef = useRef<Worker>(null)
  const isMetaPressed = useKeyPress("Meta")

  const [selectedRow, setSelectedRow] = useState<number | null>(null)
  const [navigationDirection, setNavigationDirection] = useState<
    "up" | "down" | null
  >(null)
  const [rowDetailOpen, setRowDetailOpen] = useState<boolean>(false)

  const [transformerValidation, setTransformerValidation] =
    React.useState<TransformerValidation | null>(null)

  const scrollbarWidth = useMemo(() => getScrollbarWidth(), [])

  const listRef = useListRef(null)

  // Memoized: re-copying the full dataset on every render (selection, resize drags, ...) is too expensive for large files
  const rows = useMemo(
    () => [props.headerRow, ...props.rows],
    [props.headerRow, props.rows],
  )
  const hiddenColumns = props.hiddenColumns

  const RowHeight = 20 // px
  const OverScanScroll = 5
  const OverscanCount = 10

  useEffect(() => {
    // Start loading the (large) Monaco chunk in the background so opening the
    // transform dialog doesn't have to wait for the download.
    import("@/components/ui/MonacoEditorLocal")
  }, [])

  useEffect(() => {
    const transformerValidationWorker = new Worker(
      new URL(
        "../../../worker/transformerValidationWorker.ts",
        import.meta.url,
      ),
    )

    transformerValidationWorker.onmessage = (
      event: MessageEvent<TransformerValidation>,
    ) => {
      // console.log("response from worker", event.data)
      setTransformerValidation(event.data)
    }
    transformerValidationWorkerRef.current = transformerValidationWorker
    return () => {
      transformerValidationWorkerRef.current = null
      transformerValidationWorker.terminate()
    }
  }, [])

  // Reset selection when rows change (e.g. when sorted or filtered).
  // Adjusted during render (not in an effect): an effect would run only after
  // a render that still uses the old selectedRow — if it points beyond the
  // new, shorter rows array, RowDetailDialog crashes on
  // rows[selectedRow] === undefined.
  const [prevRows, setPrevRows] = useState(props.rows)
  if (prevRows !== props.rows) {
    setPrevRows(props.rows)
    setSelectedRow(null)
    setNavigationDirection(null)
    setRowDetailOpen(false)
  }

  // Adjust scroll position when selected column near out of displayed range
  useEffect(() => {
    if (
      listRef.current &&
      selectedRow !== null &&
      navigationDirection !== null
    ) {
      const scrollToRow =
        navigationDirection === "up"
          ? Math.max(selectedRow - OverScanScroll, 0)
          : Math.min(selectedRow + OverScanScroll, rows.length - 1)
      listRef.current.scrollToRow({ index: scrollToRow })
      // console.log("listRef.current.scrollToRow", scrollToRow, selectedRow, listRef, navigationDirection, rows.length)
    }
  }, [selectedRow, navigationDirection, rows.length, listRef])

  // Custom column widths set by the user via drag-resizing the header cells
  const [customColumnWidths, setCustomColumnWidths] = useState<
    Record<number, number>
  >({})

  // Reset custom widths when the column structure changes (e.g. a transformer
  // inserted a column); sorting/filtering keep the same header names
  const headerKey = JSON.stringify(props.headerRow)
  const [prevHeaderKey, setPrevHeaderKey] = useState(headerKey)
  if (prevHeaderKey !== headerKey) {
    setPrevHeaderKey(headerKey)
    setCustomColumnWidths({})
  }

  const handleColumnResize = ({
    columnIndex,
    width,
  }: {
    columnIndex: number
    width: number
  }) => {
    setCustomColumnWidths((prev) => ({
      ...prev,
      [columnIndex]: clampColumnWidthPx(width),
    }))
  }

  const textMeasureContextRef = useRef<CanvasRenderingContext2D | null>(null)

  const handleColumnResizeDoubleClick = ({
    columnIndex,
    headerFont,
  }: {
    columnIndex: number
    headerFont: string
  }) => {
    if (customColumnWidths[columnIndex] != null) {
      // Column has a custom width: reset back to automatic width
      setCustomColumnWidths((prev) => {
        const next = { ...prev }
        delete next[columnIndex]
        return next
      })
      return
    }

    // Column is at its default width: fit the width to its contents
    if (!textMeasureContextRef.current) {
      textMeasureContextRef.current = document
        .createElement("canvas")
        .getContext("2d")
    }
    const ctx = textMeasureContextRef.current
    if (!ctx) return
    ctx.font = headerFont

    // Consider only the longest values to bound measureText calls
    const MaxCandidates = 30
    const candidates = props.rows
      .map((row) => valueAsStringFormatted(row[columnIndex]))
      .sort((a, b) => b.length - a.length)
      .slice(0, MaxCandidates)

    const HeaderMenuButtonAllowancePx = 20
    const maxTextWidthPx = Math.max(
      ctx.measureText(props.headerRow[columnIndex]).width +
        HeaderMenuButtonAllowancePx,
      ...candidates.map((text) => ctx.measureText(text).width),
    )

    setCustomColumnWidths((prev) => ({
      ...prev,
      [columnIndex]: computeContentFitWidthPx(maxTextWidthPx),
    }))
  }

  const leftColumnWidthPx = 380 + 24 // TODO: Hardcoded width for value inspector + padding/scrollbar etc; would better be dynamic
  const headerHeight = 38 + 3 * 8 // TODO: Hardcoded height for header; would better be dynamic

  const {
    widths: columnWidthsPx,
    tableWidthPx,
    isOverFlowingHorizontally,
  } = computeColumnWidths({
    columns: props.columnInfos,
    hiddenColumns,
    customWidths: customColumnWidths,
    availableWidthPx: windowWidth - leftColumnWidthPx,
  })

  const estimatedTableHeight = windowHeight - headerHeight
  const estimatedRowsDisplayed =
    Math.floor((estimatedTableHeight - scrollbarWidth) / RowHeight) - 1 // Do not count fixed header
  // console.log("estimatedTableHeight", estimatedTableHeight)
  // console.log("estimatedRowsDisplayed", estimatedRowsDisplayed)

  const tableWidth = `${tableWidthPx}px`

  // Column widths as CSS variables on the container: resizing a column then
  // doesn't re-render the (memoized) rows
  const columnWidthStyle: Record<string, string> = {}
  for (let i = 0; i < columnWidthsPx.length; i++) {
    columnWidthStyle[columnWidthVar(i)] = `${columnWidthsPx[i]}px`
  }

  const hiddenColumnsSet = useMemo(
    () => new Set(hiddenColumns),
    [hiddenColumns],
  )

  // Stable, as rows are memoized: reads ⌘ from the event instead of state
  const onCellClick = useCallback(
    (rowIndex: number, value: any, e: React.MouseEvent) => {
      if (e.metaKey) {
        // ⌘-click on a link: let the browser open it
        if (isLink(value)) return
        navigator.clipboard.writeText("" + value)
        toast({
          title: "Value copied to clipboard",
        })
      } else {
        // Link cells are anchors while ⌘ is pressed: if it was released
        // before clicking, select the row instead of opening the link
        e.preventDefault()
        setSelectedRow((current) => (rowIndex !== current ? rowIndex : null))
        setNavigationDirection(null)
      }
    },
    [toast],
  )

  const rowProps: RowProps = useMemo(
    () => ({
      stickyIndices: StickyIndices,
      hiddenColumns: hiddenColumnsSet,
      rows,
      headerRow: props.headerRow,
      isMetaPressed,
      onCellClick,
    }),
    [hiddenColumnsSet, rows, props.headerRow, isMetaPressed, onCellClick],
  )

  // Shared cell tooltip (one per table instead of one per cell)
  const [tooltipTarget, setTooltipTarget] = useState<{
    element: HTMLElement
    value: any
    header: string
  } | null>(null)
  const tooltipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Cell the pending (delayed) tooltip is for
  const tooltipPendingElementRef = useRef<HTMLElement | null>(null)
  const TooltipDelayMs = 750
  const hideTooltip = useCallback(() => {
    tooltipPendingElementRef.current = null
    if (tooltipTimerRef.current) {
      clearTimeout(tooltipTimerRef.current)
      tooltipTimerRef.current = null
    }
    setTooltipTarget(null)
  }, [])
  useEffect(() => hideTooltip, [hideTooltip])
  // The hovered cell's row may be gone (filtered, sorted) or recycled
  const [prevTooltipRows, setPrevTooltipRows] = useState(rows)
  if (prevTooltipRows !== rows) {
    setPrevTooltipRows(rows)
    setTooltipTarget(null)
  }
  // A pending tooltip captured its value from the old rows: drop it too
  useEffect(() => {
    tooltipPendingElementRef.current = null
    if (tooltipTimerRef.current) {
      clearTimeout(tooltipTimerRef.current)
      tooltipTimerRef.current = null
    }
  }, [rows])
  // Pointer MOVE (like Radix tooltips), not over: content appearing under a
  // resting pointer (e.g. right after loading a file) must not open it
  const handleCellPointerMove = (e: React.PointerEvent) => {
    const element = (e.target as HTMLElement).closest?.(
      "[data-col]",
    ) as HTMLElement | null
    const rowElement = element?.parentElement
    const rowIndex = Number(rowElement?.dataset.row)
    const columnIndex = Number(element?.dataset.col)
    if (!element || !Number.isInteger(rowIndex) || !rows[rowIndex]) {
      hideTooltip()
      return
    }
    if (
      tooltipTarget?.element === element ||
      tooltipPendingElementRef.current === element
    )
      return
    const target = {
      element,
      value: rows[rowIndex][columnIndex],
      header: props.headerRow[columnIndex],
    }
    if (tooltipTimerRef.current) clearTimeout(tooltipTimerRef.current)
    tooltipTimerRef.current = null
    tooltipPendingElementRef.current = null
    if (tooltipTarget) {
      // Already showing: move on right away
      setTooltipTarget(target)
    } else {
      tooltipPendingElementRef.current = element
      tooltipTimerRef.current = setTimeout(() => {
        tooltipTimerRef.current = null
        tooltipPendingElementRef.current = null
        setTooltipTarget(target)
      }, TooltipDelayMs)
    }
  }

  const [popoverAnchorElement, setPopoverAnchorElement] =
    React.useState<HTMLElement | null>(null)
  const [popoverColumnIndex, setPopoverColumnIndex] = React.useState<
    number | null
  >(null)
  const [transformModalOpen, setTransformModalOpen] =
    React.useState<boolean>(false)
  const [transformerFunctionCode, setTransformerFunctionCode] =
    React.useState<string>("")

  const [renameModalOpen, setRenameModalOpen] = React.useState<boolean>(false)
  const [renameValue, setRenameValue] = React.useState<string>("")

  const [targetType, setTargetType] = React.useState<"current" | "new">(
    "current",
  )

  const [newColName, setNewColName] = React.useState<string>("")

  const handleTransformModalClose = () => {
    setTransformModalOpen(false)
    setTransformerFunctionCode("")
    setTransformerValidation(null)
    setTargetType("current")
  }

  const handlePopoverClose = () => {
    // console.log("handlePopoverClose")
    setPopoverAnchorElement(null)
  }

  // console.log("Datatable - anchorEl", anchorEl)

  const sampleValues = useMemo(() => {
    if (popoverColumnIndex == null) return []
    const columnInfo = props.columnInfos.find(
      (cvc) => cvc.columnIndex === popoverColumnIndex,
    )
    if (!columnInfo) return []
    const valueCounts = columnInfo.columnValues
    // Sample by count to include at least both: the most common as well as the least common (latter might be outliers / needing special treatment)
    return sampleValuesFromArray(
      orderBy(valueCounts, "valueCountFiltered", "desc").map((cv) => ({
        value: cv.originalValue,
        preTransformValue: cv.preTransformValue,
      })),
    )
  }, [popoverColumnIndex, props.columnInfos])

  // Debounce validation and suppress it while AI code is streaming in;
  // re-runs automatically once generation finishes or the modal opens.
  const [transformAiGenerating, setTransformAiGenerating] =
    React.useState<boolean>(false)
  useEffect(() => {
    if (
      !transformModalOpen ||
      transformAiGenerating ||
      popoverColumnIndex == null
    )
      return
    const handler = setTimeout(() => {
      transformerValidationWorkerRef.current?.postMessage({
        transformerCode: transformerFunctionCode,
        columnIndex: popoverColumnIndex,
        header: props.headerRow[popoverColumnIndex],
        data: sampleValues,
      })
    }, 500)
    return () => clearTimeout(handler)
  }, [
    transformModalOpen,
    transformAiGenerating,
    transformerFunctionCode,
    popoverColumnIndex,
    props.headerRow,
    sampleValues,
  ])

  // Context for on-device AI transformer generation, capped in size
  const aiContext = useMemo(() => {
    const maxColumns = 40
    if (props.headerRow.length > maxColumns) {
      console.warn(
        `[AI] Transform context capped: file has ${props.headerRow.length} columns, using first ${maxColumns}`,
      )
    }
    return {
      columns: props.headerRow
        .slice(0, maxColumns)
        .map((name, index) =>
          formatColumnForPrompt(
            name,
            props.columnInfos.find((c) => c.columnIndex === index)?.columnType,
          ),
        ),
      sampleValues: formatSampleValues(sampleValues.map((s) => s.value)),
    }
  }, [props.headerRow, props.columnInfos, sampleValues])

  const popoverColumnsIsSorted =
    props.sortSetting && props.sortSetting.columnIndex === popoverColumnIndex
  const sortOrder = props.sortSetting?.sortOrder

  const popoverEntries = [
    [
      {
        text:
          popoverColumnsIsSorted && sortOrder === "asc"
            ? "Undo sort"
            : "Sort ascending",
        icon:
          popoverColumnsIsSorted && sortOrder === "asc" ? (
            <BookmarkSlashIcon />
          ) : (
            <ArrowUpIcon />
          ),

        onSelect: () => {
          props.onSortingChange({
            columnIndex: popoverColumnIndex!,
            sortOrder:
              popoverColumnsIsSorted && sortOrder === "asc"
                ? "unsorted"
                : "asc",
          })
        },
      },
      {
        text:
          popoverColumnsIsSorted && sortOrder === "desc"
            ? "Undo sort"
            : "Sort descending",
        icon:
          popoverColumnsIsSorted && sortOrder === "desc" ? (
            <BookmarkSlashIcon />
          ) : (
            <ArrowDownIcon />
          ),
        onSelect: () => {
          props.onSortingChange({
            columnIndex: popoverColumnIndex!,
            sortOrder:
              popoverColumnsIsSorted && sortOrder === "desc"
                ? "unsorted"
                : "desc",
          })
        },
      },
    ],
    [
      {
        text: "Copy column name",
        icon: <ClipboardDocumentCheckIcon />,
        disabled: !clipboardAvailable,
        title: clipboardAvailable ? undefined : clipboardUnavailableHint,
        onSelect: () => {
          navigator.clipboard.writeText(props.headerRow[popoverColumnIndex!])
        },
      },
      {
        text: "Copy values",
        disabled: !clipboardAvailable,
        title: clipboardAvailable ? undefined : clipboardUnavailableHint,
        icon: <ClipboardDocumentListIcon />,
        onSelect: async () => {
          await navigator.clipboard.writeText(
            props.rows.map((row) => row[popoverColumnIndex!]).join("\n"),
          )
          toast({
            title: "Values copied to clipboard",
          })
        },
      },
      {
        text: "Copy values (unique)",
        disabled: !clipboardAvailable,
        title: clipboardAvailable ? undefined : clipboardUnavailableHint,
        icon: <ClipboardDocumentListIcon />,
        onSelect: async () => {
          const colValues = props.rows.map((row) => row[popoverColumnIndex!])
          const flatValues = colValues.flatMap((v) =>
            Array.isArray(v) ? v : [v],
          )
          await navigator.clipboard.writeText(uniq(flatValues).join("\n"))
          toast({
            title: "Values copied to clipboard",
          })
        },
      },
      {
        text: "Copy values (unique, JS array)",
        disabled: !clipboardAvailable,
        title: clipboardAvailable ? undefined : clipboardUnavailableHint,
        icon: <ClipboardDocumentListIcon />,
        onSelect: async () => {
          const colValues = props.rows.map((row) => row[popoverColumnIndex!])
          const flatValues = colValues.flatMap((v) =>
            Array.isArray(v) ? v : [v],
          )
          const stringifiedArray = `[${uniq(
            flatValues.map((value: any) =>
              typeof value === "bigint"
                ? value.toString() + "n"
                : JSON.stringify(value),
            ),
          ).join(",")}]`
          await navigator.clipboard.writeText(stringifiedArray)
          toast({
            title: "Values copied to clipboard",
          })
        },
      },
    ],
    [
      {
        text: "Rename column",
        icon: <PencilSquareIcon />,
        onSelect: () => {
          setRenameValue(props.headerRow[popoverColumnIndex!])
          setRenameModalOpen(true)
        },
      },
      {
        text: "Transform",
        icon: <CogIconMicro />,
        onSelect: () => {
          setTransformModalOpen(true)
          setNewColName(props.headerRow[popoverColumnIndex!] + " Trans")
        },
      },
    ],
  ]

  const renameTrimmed = renameValue.trim()
  const renameIsDuplicate =
    renameTrimmed !== "" &&
    props.headerRow.some(
      (name, i) => i !== popoverColumnIndex && name === renameTrimmed,
    )
  const renameChanged =
    renameTrimmed !== props.headerRow[popoverColumnIndex ?? -1]

  const commitRename = () => {
    if (!renameTrimmed || popoverColumnIndex == null) return
    // Renaming to the current name is a no-op; a duplicate name would make
    // name-based lookups (row proxies, "Name: value" search) ambiguous and
    // name-keyed exports lose one column's values.
    if (renameIsDuplicate || !renameChanged) {
      setRenameModalOpen(false)
      return
    }
    props.onColumnRename({
      columnIndex: popoverColumnIndex,
      newName: renameTrimmed,
    })
    setRenameModalOpen(false)
  }

  const handleKeyDown: React.KeyboardEventHandler = async (e) => {
    // The transform dialog is a portal: its key events bubble through the
    // React tree into this handler. Enter in one of its inputs (e.g. the AI
    // prompt or new-column name) must not trigger row navigation/detail here.
    if (!e.currentTarget.contains(e.target as Node)) return

    // While the row detail dialog is open, arrow navigation is owned by the
    // dialog's own window-level listener (both would move otherwise)
    if (rowDetailOpen) return

    if (!selectedRow) return

    // Actual rows start with 1 because header is technically a row here
    if (e.key === "ArrowUp" && selectedRow > 1) {
      e.preventDefault()
      setNavigationDirection("up")
      setSelectedRow(selectedRow - 1)
    } else if (e.key === "ArrowDown" && selectedRow < rows.length - 1) {
      e.preventDefault()
      setNavigationDirection("down")
      setSelectedRow(selectedRow + 1)
    } else if (e.key === "PageUp") {
      e.preventDefault()
      const jump = Math.max(1, selectedRow - estimatedRowsDisplayed)
      setNavigationDirection("up")
      setSelectedRow(jump)
    } else if (e.key === "PageDown") {
      e.preventDefault()
      const jump = Math.min(
        rows.length - 1,
        selectedRow + estimatedRowsDisplayed,
      )
      setNavigationDirection("down")
      setSelectedRow(jump)
    } else if (e.key === "Escape") {
      e.preventDefault()
      setNavigationDirection(null)
      setSelectedRow(null)
    } else if (e.key === "Enter") {
      e.preventDefault()
      if (e.metaKey || e.ctrlKey) {
        // Accidental (but welcome) shortcut: copy row as JSON directly
        await navigator.clipboard.writeText(
          rowToJson(props.headerRow, props.rows[selectedRow - 1]),
        )
        toast({
          title: "Row values copied to clipboard",
          description: "as JSON",
        })
      } else {
        setRowDetailOpen(true)
      }
    }
  }

  return (
    <div
      className={`data-table h-full overflow-x-auto overflow-y-hidden border border-gray-300 rounded-md shadow-xs ${
        isMetaPressed ? "meta-pressed" : ""
      }`}
      style={{
        ...props.style,
        ...columnWidthStyle,
        paddingBottom: isOverFlowingHorizontally ? scrollbarWidth : undefined, // Make space for horizontal scrollbar, such that it does not overlap content
      }}
      data-testid="DataTable"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onPointerMove={handleCellPointerMove}
      onPointerLeave={hideTooltip}
      onPointerDown={hideTooltip}
      onScrollCapture={hideTooltip}
    >
      {/* Selection outline via CSS, so selecting doesn't re-render the rows */}
      {selectedRow !== null && (
        <style>{`.data-table [data-row="${selectedRow}"] { outline: 1px dotted var(--color-blue-900); outline-offset: -1px; }`}</style>
      )}
      <CellTooltip target={tooltipTarget} />
      {!!popoverAnchorElement && (
        <MenuPopover
          id={"columnPopover"}
          menuItems={popoverEntries}
          open={Boolean(popoverAnchorElement)}
          anchorEl={popoverAnchorElement}
          onClose={handlePopoverClose}
          onSelect={() => setPopoverAnchorElement(null)}
          anchorOrigin={{
            vertical: "bottom",
            horizontal: "left",
          }}
        ></MenuPopover>
      )}
      {renameModalOpen && (
        <Modal
          id="renameColumnDialog"
          open={renameModalOpen}
          onClose={() => setRenameModalOpen(false)}
        >
          <div className="p-4">
            <h2 className="m-auto text-2xl text-gray-700 mb-4">
              Rename column
            </h2>
            <Input
              autoFocus
              data-testid="input-renameColumn"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing)
                  commitRename()
              }}
            />
            {renameIsDuplicate && (
              <p
                className="mt-1 text-xs text-red-600"
                data-testid="renameDuplicateError"
              >
                A column with this name already exists.
              </p>
            )}
            <div className="flex justify-end gap-2 mt-4">
              <Button
                variant="outline"
                onClick={() => setRenameModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                onClick={commitRename}
                disabled={!renameTrimmed || renameIsDuplicate}
              >
                Rename
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {selectedRow !== null && (
        <RowDetailDialog
          open={rowDetailOpen}
          headerRow={props.headerRow}
          row={rows[selectedRow]}
          hiddenColumns={hiddenColumns}
          rowIndex={selectedRow - 1}
          totalRows={rows.length - 1}
          onClose={() => setRowDetailOpen(false)}
          onNavigate={(delta: -1 | 1) => {
            setNavigationDirection(delta === -1 ? "up" : "down")
            setSelectedRow((current) => {
              if (current === null) return current
              return Math.min(Math.max(current + delta, 1), rows.length - 1)
            })
          }}
        />
      )}
      {transformModalOpen && (
        <TransformDialog
          open={transformModalOpen}
          aiContext={aiContext}
          headerName={props.headerRow[popoverColumnIndex!]}
          columnType={
            props.columnInfos.find((c) => c.columnIndex === popoverColumnIndex)
              ?.columnType
          }
          targetType={targetType}
          newColName={newColName}
          transformerFunctionCode={transformerFunctionCode}
          transformerValidation={transformerValidation}
          onClose={handleTransformModalClose}
          onTargetTypeChange={setTargetType}
          onNewColNameChange={setNewColName}
          onTransformerCodeChange={setTransformerFunctionCode}
          onAiGeneratingChange={setTransformAiGenerating}
          aiGenerating={transformAiGenerating}
          onApply={() => {
            // code check guards against a stale validation result (Apply is
            // already disabled for this case in TransformDialog; this is the
            // second line of defense)
            if (
              transformerValidation?.code === transformerFunctionCode &&
              !transformerValidation.compilationError
            ) {
              const asNewColumn = targetType === "new"
              props.onTransformerAdded({
                columnIndex: popoverColumnIndex!,
                transformerFunctionCode: transformerFunctionCode,
                // transformer,
                asNewColumn: asNewColumn,
                newColumnName: asNewColumn ? newColName : undefined,
              })
              handleTransformModalClose()
            } else {
              // TODO: Error handling
            }
          }}
        />
      )}
      {/* TODO: Last line hidden in case of horizontal scrolling */}
      <AutoSizer
        renderProp={({ height }) => (
          <List
            listRef={listRef}
            rowCount={rows.length}
            rowHeight={RowHeight}
            rowComponent={Row}
            overscanCount={OverscanCount}
            rowProps={rowProps}
            style={{ width: tableWidth, height: height ?? 0 }}
          >
            <StickyRow
              headerRow={props.headerRow}
              hiddenColumns={hiddenColumns}
              columnsWidths={columnWidthsPx}
              sortSetting={props.sortSetting}
              onColumnResize={handleColumnResize}
              onColumnResizeDoubleClick={handleColumnResizeDoubleClick}
              onHeaderPressed={({ columnIndex }) => {
                let newSortOrder: SortEvent["sortOrder"] = "asc"
                if (props.sortSetting?.columnIndex === columnIndex) {
                  if (props.sortSetting?.sortOrder === "desc") {
                    newSortOrder = "unsorted"
                  } else if (props.sortSetting?.sortOrder === "asc") {
                    newSortOrder = "desc"
                  }
                }

                props.onSortingChange({
                  columnIndex: columnIndex,
                  sortOrder: newSortOrder,
                })
                setPopoverAnchorElement(null)
              }}
              onHeaderMenuPressed={({ columnIndex, headerElement }) => {
                setPopoverAnchorElement(headerElement)
                setPopoverColumnIndex(columnIndex)
              }}
            />
          </List>
        )}
      />
    </div>
  )
}

/** Index 0 of the rows is the header (rendered by StickyRow) */
const StickyIndices = [0]

function sampleValuesFromArray(data: any[]) {
  if (data.length <= 5) return data

  const beginning = data.slice(0, 2)
  const middle = [data[Math.floor((data.length - 1) / 2)]]
  const ending = data.slice(-2)

  return [...beginning, ...middle, ...ending]
}
