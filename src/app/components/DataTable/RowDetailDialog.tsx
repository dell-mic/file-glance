import React, { useEffect } from "react"

import {
  ArrowUpIcon,
  ArrowDownIcon,
  ClipboardDocumentCheckIcon,
} from "@heroicons/react/20/solid"

import MiddleEllipsis from "@/components/ui/MiddleEllipsis"
import { Modal } from "@/components/ui/Modal"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { useToast } from "@/hooks/use-toast"
import { clipboardAvailable, clipboardUnavailableHint } from "@/constants"
import {
  rowToJson,
  rowToKeyValuePairs,
  rowToTsv,
  valueAsStringFormatted,
  valueColorClass,
  valueTypeName,
} from "@/utils"

interface RowDetailDialogProps {
  open: boolean
  headerRow: string[]
  row: any[]
  /** column indexes hidden in the table view */
  hiddenColumns: number[]
  /** 0-based index within the data rows (header excluded) */
  rowIndex: number
  totalRows: number
  onClose: () => void
  onNavigate: (delta: -1 | 1) => void
}

const RowDetailDialog: React.FC<RowDetailDialogProps> = ({
  open,
  headerRow,
  row,
  hiddenColumns,
  rowIndex,
  totalRows,
  onClose,
  onNavigate,
}) => {
  const { toast } = useToast()
  const [showHidden, setShowHidden] = React.useState(false)

  // Columns shown in the list and included in the copy actions. Hidden columns
  // are excluded unless the user opts in via the toggle (default: off).
  const visibleColumnIndexes = headerRow
    .map((_header, columnIndex) => columnIndex)
    .filter((columnIndex) => showHidden || !hiddenColumns.includes(columnIndex))

  // ArrowUp/Down navigation while the dialog is open (Modal only handles Escape)
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === "ArrowUp" && rowIndex > 0) {
        e.preventDefault()
        onNavigate(-1)
      } else if (e.key === "ArrowDown" && rowIndex < totalRows - 1) {
        e.preventDefault()
        onNavigate(1)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [open, rowIndex, totalRows, onNavigate])

  const copyValue = async (value: any) => {
    await navigator.clipboard.writeText("" + value)
    toast({ title: "Value copied to clipboard" })
  }

  const copyRow = async (format: "tsv" | "json" | "kv") => {
    const headers = visibleColumnIndexes.map((i) => headerRow[i])
    const values = visibleColumnIndexes.map((i) => row[i])
    const text =
      format === "tsv"
        ? rowToTsv(values)
        : format === "json"
          ? rowToJson(headers, values)
          : rowToKeyValuePairs(headers, values)
    await navigator.clipboard.writeText(text)
    toast({
      title: "Row values copied to clipboard",
      description:
        format === "tsv"
          ? "as tab separated"
          : format === "json"
            ? "as JSON"
            : "as key value pairs",
    })
  }

  return (
    <Modal id="rowDetailDialog" open={open} onClose={onClose}>
      <div data-testid="rowDetailDialog" className="p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-2xl text-gray-700">
            Row {rowIndex + 1}
            <span className="text-base text-gray-400 font-normal">
              {" "}
              of {totalRows.toLocaleString()}
            </span>
          </h2>
          <div className="flex items-center gap-1">
            <Button
              data-testid="btnRowDetailPrev"
              variant="ghost"
              size="icon"
              disabled={rowIndex <= 0}
              title="Previous row (↑)"
              onPointerDown={() => onNavigate(-1)}
            >
              <ArrowUpIcon className="size-4" />
            </Button>
            <Button
              data-testid="btnRowDetailNext"
              variant="ghost"
              size="icon"
              disabled={rowIndex >= totalRows - 1}
              title="Next row (↓)"
              onPointerDown={() => onNavigate(1)}
            >
              <ArrowDownIcon className="size-4" />
            </Button>
          </div>
        </div>

        {/* Form-like layout: label on the left, value on the same line */}
        <div className="max-h-[60vh] overflow-y-auto -mx-2 px-2">
          {visibleColumnIndexes.map((columnIndex) => {
            const header = headerRow[columnIndex]
            const value = row[columnIndex]
            const formatted = valueAsStringFormatted(value)
            const isEmpty = !formatted
            return (
              <div
                key={columnIndex}
                data-testid={`rowDetailField_${columnIndex}_${header}`}
                className="group grid grid-cols-[12.5rem_1fr] gap-4 border-b border-gray-100 py-1.5 last:border-b-0 even:bg-gray-50/60"
              >
                <div className="flex items-center gap-1.5 text-sm">
                  <span
                    className="font-medium text-gray-600 overflow-hidden"
                    title={header}
                  >
                    <MiddleEllipsis>
                      <span>{header}</span>
                    </MiddleEllipsis>
                  </span>
                  <span className="font-mono text-[0.65rem] text-gray-400 shrink-0">
                    {valueTypeName(value)}
                  </span>
                </div>
                <div
                  data-testid={`rowDetailCopy_${columnIndex}_${header}`}
                  className="flex items-start gap-1 cursor-pointer"
                  title={
                    clipboardAvailable
                      ? "Click to copy value"
                      : clipboardUnavailableHint
                  }
                  onPointerDown={() => {
                    if (clipboardAvailable) copyValue(value)
                  }}
                >
                  <div
                    className={`text-base whitespace-pre-wrap break-all ${
                      isEmpty
                        ? "font-mono text-sm text-gray-400"
                        : valueColorClass(value)
                    }`}
                  >
                    {isEmpty ? "empty" : formatted}
                  </div>
                  <ClipboardDocumentCheckIcon className="invisible group-hover:visible text-gray-400 shrink-0 size-3.5 translate-y-[5px]" />
                </div>
              </div>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 mt-4">
          <Button
            data-testid="btnRowCopyTsv"
            variant="outline"
            size="sm"
            disabled={!clipboardAvailable}
            title={clipboardAvailable ? undefined : clipboardUnavailableHint}
            onPointerDown={() => copyRow("tsv")}
          >
            Copy as TSV (for spreadsheets)
          </Button>
          <Button
            data-testid="btnRowCopyJson"
            variant="outline"
            size="sm"
            disabled={!clipboardAvailable}
            title={clipboardAvailable ? undefined : clipboardUnavailableHint}
            onPointerDown={() => copyRow("json")}
          >
            Copy as JSON
          </Button>
          <Button
            data-testid="btnRowCopyKv"
            variant="outline"
            size="sm"
            disabled={!clipboardAvailable}
            title={clipboardAvailable ? undefined : clipboardUnavailableHint}
            onPointerDown={() => copyRow("kv")}
          >
            Copy as Key: Value
          </Button>
          {hiddenColumns.length > 0 && (
            <label
              data-testid="toggleRowDetailShowHidden"
              className="inline-flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer select-none ml-1"
              title="Show hidden columns in this dialog and include them in the copy actions"
            >
              <input
                type="checkbox"
                className="size-3.5 accent-gray-600 cursor-pointer"
                checked={showHidden}
                onChange={(e) => setShowHidden(e.target.checked)}
              />
              Show hidden columns ({hiddenColumns.length})
            </label>
          )}
          <span className="ml-auto text-xs text-gray-400 inline-flex items-center gap-1">
            <Kbd>
              <ArrowUpIcon className="size-3 inline-block" />
            </Kbd>
            <Kbd>
              <ArrowDownIcon className="size-3 inline-block" />
            </Kbd>
            navigate · <Kbd>Esc</Kbd> close
          </span>
        </div>
      </div>
    </Modal>
  )
}

export default RowDetailDialog
