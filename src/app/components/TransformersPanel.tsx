import React from "react"
import { BoltIcon } from "@heroicons/react/24/outline"
import {
  ExclamationTriangleIcon,
  TrashIcon,
  XMarkIcon,
} from "@heroicons/react/20/solid"
import { Button } from "@/components/ui/button"
import { Popover } from "@/components/ui/Popover"
import { cn } from "@/lib/utils"
import type { Transformer } from "@/utils"
import {
  getDisplayedHeader,
  getInsertedColumnIndex,
  getTransformerExecutionOrder,
  getTransformerRemovalImpact,
  summarizeTransformerCode,
} from "@/transformerUtils"

interface TransformersPanelProps {
  transformers: Transformer[]
  /** Current displayed header (incl. inserted columns and renames) */
  displayedHeader: string[]
  /** Original header row (user code addresses columns by unrenamed names) */
  headerRow: string[]
  appliedFilterFunctionCode?: string | null
  onRemove: (transformerIndex: number) => void
  onRemoveAll: () => void
}

/**
 * Toolbar button + popover listing all active transformers, each removable
 * individually, plus "Remove all". Renders nothing without transformers.
 */
const TransformersPanel: React.FC<TransformersPanelProps> = ({
  transformers,
  displayedHeader,
  headerRow,
  appliedFilterFunctionCode,
  onRemove,
  onRemoveAll,
}) => {
  // Open while anchored (same pattern as the export menu popover)
  const [anchorEl, setAnchorEl] = React.useState<HTMLElement | null>(null)
  const handleClose = React.useCallback(() => setAnchorEl(null), [])

  if (!transformers.length) return null

  const unrenamedHeader = getDisplayedHeader(headerRow, transformers)
  const nums = (indices: number[]) =>
    indices.map((i) => "#" + (i + 1)).join(", ")
  /** Human-readable dependency warnings for removing transformer i */
  const removalWarnings = (i: number) => {
    const impact = getTransformerRemovalImpact(
      transformers,
      unrenamedHeader,
      i,
      appliedFilterFunctionCode,
    )
    const warnings: string[] = []
    if (impact.cascade.length)
      warnings.push(`Also removes ${nums(impact.cascade)} (on its column)`)
    if (impact.inputConsumers.length)
      warnings.push(`${nums(impact.inputConsumers)} use its output as input`)
    if (impact.nameReferences.length)
      warnings.push(`${nums(impact.nameReferences)} reference its column`)
    if (impact.filterFunctionReference)
      warnings.push("Filter function references its column")
    return warnings
  }
  // Circular name references between inserted columns can't be ordered; the
  // edge closing the cycle reads `undefined` (see transformerUtils.ts)
  const cyclic = new Set(
    getTransformerExecutionOrder(transformers, unrenamedHeader).cyclic,
  )

  const columnLabel = (index: number) =>
    displayedHeader[index] ?? `Column ${index + 1}`

  return (
    <>
      <Button
        data-testid="btnTransformers"
        title="Active transformers"
        variant="ghost"
        className="py-1 px-2"
        style={{ height: "unset" }}
        onPointerDown={(e) => {
          // Keep the popover's outside-pointerdown handler from immediately
          // re-closing it when the anchor itself is clicked while open
          e.stopPropagation()
          const target = e.currentTarget
          setAnchorEl((a) => (a ? null : target))
        }}
      >
        <BoltIcon className="size-5" />
        <span className="ml-1 hidden 2xl:inline">Transforms</span>
        <span
          className="ml-1 rounded-full bg-blue-100 text-blue-800 text-xs px-1.5 min-w-5 text-center"
          data-testid="transformersCount"
        >
          {transformers.length}
        </span>
      </Button>
      <Popover
        id="transformersPopover"
        open={Boolean(anchorEl)}
        onClose={handleClose}
        anchorEl={anchorEl}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
      >
        <div
          className="flex flex-col w-96 max-w-[90vw] text-sm text-gray-700"
          data-testid="transformersPanel"
        >
          <div className="flex items-center justify-between px-2 py-1.5 border-b border-gray-200">
            <span className="font-medium">
              Active transformers ({transformers.length})
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-red-700 hover:text-red-800"
              data-testid="btnRemoveAllTransformers"
              title="Remove all transformers and restore the original columns"
              onClick={() => {
                setAnchorEl(null)
                onRemoveAll()
              }}
            >
              <TrashIcon className="w-4 h-4 mr-1" />
              Remove all
            </Button>
          </div>
          <ol className="max-h-[60vh] overflow-y-auto py-1">
            {transformers.map((t, i) => {
              const insertedColumn = getInsertedColumnIndex(transformers, i)
              const isNew = insertedColumn !== -1
              const warnings = removalWarnings(i)
              if (cyclic.has(i))
                warnings.unshift(
                  "Circular column reference — a column it needs isn't computed yet (undefined)",
                )
              return (
                <li
                  key={i}
                  className="flex items-start gap-2 px-2 py-1.5 hover:bg-gray-50"
                  data-testid={`transformerEntry-${i}`}
                >
                  <span className="text-xs text-gray-400 tabular-nums pt-0.5 w-4 text-right">
                    {i + 1}
                  </span>
                  <div className="flex flex-col min-w-0 flex-1 gap-0.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={cn(
                          "shrink-0 rounded px-1.5 text-xs",
                          isNew
                            ? "bg-green-100 text-green-800"
                            : "bg-blue-100 text-blue-800",
                        )}
                      >
                        {isNew ? "new column" : "in place"}
                      </span>
                      <span
                        className="truncate"
                        title={
                          isNew
                            ? `${columnLabel(t.columnIndex)} → ${columnLabel(insertedColumn)}`
                            : columnLabel(t.columnIndex)
                        }
                      >
                        {columnLabel(t.columnIndex)}
                        {isNew && (
                          <>
                            <span className="text-gray-400"> → </span>
                            {columnLabel(insertedColumn)}
                          </>
                        )}
                      </span>
                    </div>
                    <code
                      className="block truncate font-mono text-xs text-gray-500"
                      title={t.transformerFunctionCode}
                    >
                      {summarizeTransformerCode(t.transformerFunctionCode)}
                    </code>
                    {warnings.length > 0 && (
                      <div
                        className="flex items-start gap-1 text-xs text-amber-700"
                        data-testid={`transformerWarning-${i}`}
                      >
                        <ExclamationTriangleIcon className="size-3.5 shrink-0 mt-px" />
                        <span>{warnings.join(" · ")}</span>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="shrink-0 rounded p-0.5 text-gray-400 hover:bg-gray-200 hover:text-gray-900"
                    data-testid={`btnRemoveTransformer-${i}`}
                    title={[
                      isNew
                        ? "Remove transformer and its column (incl. transformers on that column)"
                        : "Remove transformer",
                      ...warnings,
                    ].join("\n")}
                    aria-label={`Remove transformer ${i + 1}`}
                    onClick={() => {
                      // Close with the last entry (the button unmounts too)
                      if (transformers.length === 1) setAnchorEl(null)
                      onRemove(i)
                    }}
                  >
                    <XMarkIcon className="size-4" />
                  </button>
                </li>
              )
            })}
          </ol>
        </div>
      </Popover>
    </>
  )
}

export default TransformersPanel
