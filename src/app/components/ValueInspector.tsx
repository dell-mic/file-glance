import { orderBy } from "lodash-es"
import Accordion from "../../components/ui/Accordion"
import React from "react"
import MiddleEllipsis from "../../components/ui/MiddleEllipsis"
import { ColumnFilter, FilterValue, isMacOS } from "@/utils"
import TipsCarousel from "./TipsCarousel/TipsCarousel"
import { MenuPopover } from "../../components/ui/Popover"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  COLUMN_FILTER_THRESHOLD,
  filterColumns,
  formatColumnFilterCounts,
  getColumnFilterCounts,
  hideAllColumns,
  isColumnFilterActive,
  showAllColumns,
} from "@/columnFilter"
import { Kbd } from "@/components/ui/kbd"
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip"
import { AdjustmentsHorizontalIcon } from "@heroicons/react/24/outline"
import { Search, X } from "lucide-react"
import { cn } from "@/lib/utils"

type SortField = "name" | "count"
type SortDirection = "asc" | "desc"
interface ColumnSortConfig {
  field: SortField
  direction: SortDirection
}

const CheckmarkIcon = (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
    <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z" />
  </svg>
)

function pct(num: number, denom: number): string {
  if (denom <= 0) return "—"
  return `${((num / denom) * 100).toLocaleString(undefined, {
    maximumFractionDigits: 1,
  })}%`
}

export const ValuesInspector = (props: {
  filters: ColumnFilter[]
  onFilterToggle: (
    columnIndex: number,
    filterValue: FilterValue,
    isAdding: boolean,
  ) => void
  columnValueCounts: ColumnInfos[]
  openAccordions: number[]
  onToggleAccordion: (index: number) => void
  hiddenColumns: number[]
  onToggleColumnVisibility: (index: number) => void
  onSetHiddenColumns: (hiddenColumns: number[]) => void
  /** Column filter to start with (the inspector is remounted on header
   * changes, e.g. renames; the filter is name-based and must survive that) */
  initialColumnFilter?: string
  /** Called with the raw filter input on every change */
  onColumnFilterChange?: (filter: string) => void
  totalRowCount: number
  filteredRowCount: number
}) => {
  const isMacOSValue = isMacOS()
  const modKey = isMacOSValue ? "⌘" : "Ctrl"
  const altKey = isMacOSValue ? "⌥" : "Alt"

  const [valuesDisplayed, setValuesDisplayed] = React.useState<number[]>([])
  const [sortConfig, setSortConfig] = React.useState<
    Record<number, ColumnSortConfig> & { default: ColumnSortConfig }
  >({ default: { field: "count", direction: "desc" } })
  const [sortPopoverAnchorEl, setSortPopoverAnchorEl] =
    React.useState<HTMLElement | null>(null)
  const [sortPopoverColumnIndex, setSortPopoverColumnIndex] = React.useState<
    number | null
  >(null)

  // Limit max value inspectors max length to avoid issues when parsing corrupted data leads to large amount of columns
  const MaxColumnsToDisplay = 500

  // Memoized: scanning all distinct values of all columns on every render is too expensive for high-cardinality data
  const isEffectivelyFiltered = React.useMemo(
    () =>
      props.columnValueCounts.some((ci) =>
        ci.columnValues.some(
          (cv) => cv.valueCountTotal !== cv.valueCountFiltered,
        ),
      ),
    [props.columnValueCounts],
  )

  const showColumnFilter =
    props.columnValueCounts.length > COLUMN_FILTER_THRESHOLD
  // Debounced filter applied to the (expensive) accordion list. The raw input
  // lives in ColumnFilterBar so keystrokes only re-render the bar.
  const [columnFilter, setColumnFilter] = React.useState(
    props.initialColumnFilter ?? "",
  )
  const effectiveColumnFilter = showColumnFilter ? columnFilter : ""

  const displayedColumns = React.useMemo(
    () => filterColumns(props.columnValueCounts, effectiveColumnFilter),
    [props.columnValueCounts, effectiveColumnFilter],
  )

  return (
    <div
      className="w-96 flex shrink-0 flex-col gap-2 mb-2 pr-1 overflow-y-auto"
      style={{ scrollbarWidth: "thin" }}
    >
      {showColumnFilter && (
        <ColumnFilterBar
          columns={props.columnValueCounts}
          hiddenColumns={props.hiddenColumns}
          initialFilter={columnFilter}
          onFilterInputChange={props.onColumnFilterChange}
          onFilterChange={setColumnFilter}
          onSetHiddenColumns={props.onSetHiddenColumns}
        />
      )}
      {showColumnFilter &&
        isColumnFilterActive(effectiveColumnFilter) &&
        displayedColumns.length === 0 && (
          <div className="px-2 py-3 text-center text-xs text-gray-500">
            No columns match the filter.
          </div>
        )}
      {displayedColumns.slice(0, MaxColumnsToDisplay).map((column) => (
        <ColumnAccordion
          key={`${column.columnIndex}_${column.columnName}`}
          column={column}
          currentSort={sortConfig[column.columnIndex] || sortConfig.default}
          open={props.openAccordions.includes(column.columnIndex)}
          columnVisible={!props.hiddenColumns.includes(column.columnIndex)}
          onToggleColumnVisibility={() =>
            props.onToggleColumnVisibility(column.columnIndex)
          }
          onToggleAccordion={() => props.onToggleAccordion(column.columnIndex)}
          filters={props.filters}
          onFilterToggle={props.onFilterToggle}
          isEffectivelyFiltered={isEffectivelyFiltered}
          valuesDisplayed={valuesDisplayed[column.columnIndex]}
          onShowAllValues={() =>
            setValuesDisplayed((prev) => {
              const next = [...prev]
              next[column.columnIndex] = Infinity
              return next
            })
          }
          sortPopoverOpen={
            sortPopoverAnchorEl !== null &&
            sortPopoverColumnIndex === column.columnIndex
          }
          sortPopoverAnchorEl={
            sortPopoverColumnIndex === column.columnIndex
              ? sortPopoverAnchorEl
              : null
          }
          onSortPopoverOpen={(el) => {
            setSortPopoverColumnIndex(column.columnIndex)
            setSortPopoverAnchorEl(el)
          }}
          onSortPopoverClose={() => {
            setSortPopoverAnchorEl(null)
            setSortPopoverColumnIndex(null)
          }}
          onSortChange={(field, direction) =>
            setSortConfig((prev) => ({
              ...prev,
              [column.columnIndex]: { field, direction },
            }))
          }
          modKey={modKey}
          altKey={altKey}
          totalRowCount={props.totalRowCount}
          filteredRowCount={props.filteredRowCount}
        />
      ))}

      <TipsCarousel></TipsCarousel>
    </div>
  )
}

const ColumnFilterBar = (props: {
  columns: ColumnInfos[]
  hiddenColumns: number[]
  initialFilter: string
  /** Raw (undebounced) input value, on every change */
  onFilterInputChange?: (value: string) => void
  /** Debounced filter for the list */
  onFilterChange: (value: string) => void
  onSetHiddenColumns: (hiddenColumns: number[]) => void
}) => {
  const { columns, hiddenColumns, onFilterChange } = props
  const [filterInput, setFilterInput] = React.useState(props.initialFilter)
  const inputRef = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    const timeout = setTimeout(() => onFilterChange(filterInput), 150)
    return () => clearTimeout(timeout)
  }, [filterInput, onFilterChange])
  const changeFilterInput = (value: string) => {
    setFilterInput(value)
    props.onFilterInputChange?.(value)
  }

  // Counts and actions use the raw input, not the debounced list filter:
  // clicking "Hide all" right after typing must act on what is typed (not
  // e.g. on the still empty filter, which would hide all columns).
  const filter = filterInput
  const counts = getColumnFilterCounts(columns, hiddenColumns, filter)
  const hideAllResult = hideAllColumns(columns, hiddenColumns, filter)
  const showAllResult = showAllColumns(columns, hiddenColumns, filter)
  const filterActive = isColumnFilterActive(filter)
  const scope = filterActive ? "matching " : ""
  const applyHiddenColumns = (next: number[]) => {
    onFilterChange(filterInput) // flush, so the list shows what was acted on
    props.onSetHiddenColumns(next)
  }

  const countParts = formatColumnFilterCounts(counts).split(" / ")
  const actionButtonClass =
    "h-7 shrink-0 px-2 text-xs font-normal text-gray-700 shadow-xs disabled:opacity-40"

  return (
    // Sticky wrapper with an opaque bottom padding, so accordions scrolling
    // underneath don't show through the gap below the toolbar (-mb-2 cancels
    // the padding against the list's gap-2). [position:sticky] instead of the
    // `sticky` utility: DataTable.css defines a global `.sticky` class (flex,
    // centered) that would shrink and center the toolbar.
    <div className="[position:sticky] top-0 z-10 -mb-2 bg-white pb-2">
      <div
        className="flex flex-col gap-2 rounded-md border border-gray-200 bg-gray-50 p-2"
        data-testid="ValueInspectorColumnFilter"
      >
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2.5 size-4 text-gray-400"
            aria-hidden
          />
          <Input
            ref={inputRef}
            type="search"
            className={cn(
              "h-8 bg-white pl-8 text-sm shadow-none placeholder:text-gray-400 [&::-webkit-search-cancel-button]:hidden",
              "focus-visible:border-gray-400 focus-visible:ring-2 focus-visible:ring-gray-200",
              filterInput && "pr-8",
            )}
            placeholder="Spalten filtern..."
            aria-label="Filter columns"
            value={filterInput}
            onChange={(e) => changeFilterInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && filterInput) {
                e.stopPropagation()
                changeFilterInput("")
              }
            }}
          />
          {filterInput && (
            <button
              type="button"
              className="absolute right-1.5 flex size-5 items-center justify-center rounded-sm text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700 focus-visible:ring-2 focus-visible:ring-gray-300 focus-visible:outline-hidden"
              title="Clear filter (Esc)"
              aria-label="Clear column filter"
              onClick={() => {
                changeFilterInput("")
                inputRef.current?.focus()
              }}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span
            className="min-w-0 truncate pl-0.5 text-xs text-gray-500 tabular-nums"
            title={formatColumnFilterCounts(counts)}
            data-testid="ValueInspectorColumnCounts"
          >
            {countParts.map((part, i) => (
              <React.Fragment key={i}>
                {i > 0 && <span className="text-gray-300">{" / "}</span>}
                {i === 2 ? (
                  <span className="font-medium text-gray-800">{part}</span>
                ) : (
                  part
                )}
              </React.Fragment>
            ))}
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              variant="outline"
              size="sm"
              className={actionButtonClass}
              disabled={hideAllResult === hiddenColumns}
              title={
                counts.visible <= 1
                  ? "At least one column must stay visible"
                  : `Hide all ${scope}visible columns (at least one column stays visible)`
              }
              onClick={() => applyHiddenColumns(hideAllResult)}
            >
              Hide all
            </Button>
            <Button
              variant="outline"
              size="sm"
              className={actionButtonClass}
              disabled={showAllResult === hiddenColumns}
              title={`Show all ${scope}hidden columns`}
              onClick={() => applyHiddenColumns(showAllResult)}
            >
              Show all
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

const ColumnAccordion = (props: {
  column: ColumnInfos
  currentSort: ColumnSortConfig
  open: boolean
  columnVisible: boolean
  onToggleColumnVisibility: () => void
  onToggleAccordion: () => void
  filters: ColumnFilter[]
  onFilterToggle: (
    columnIndex: number,
    filterValue: FilterValue,
    isAdding: boolean,
  ) => void
  isEffectivelyFiltered: boolean
  valuesDisplayed: number | undefined
  onShowAllValues: () => void
  sortPopoverOpen: boolean
  sortPopoverAnchorEl: HTMLElement | null
  onSortPopoverOpen: (el: HTMLElement) => void
  onSortPopoverClose: () => void
  onSortChange: (field: SortField, direction: SortDirection) => void
  modKey: string
  altKey: string
  totalRowCount: number
  filteredRowCount: number
}) => {
  const { column, currentSort, open } = props

  const ValuesDisplayedInitially = 50
  const displayedLimit = props.valuesDisplayed || ValuesDisplayedInitially

  // Sorting the full distinct-value list is expensive for high-cardinality columns:
  // memoize it and skip it entirely while the accordion is closed (only the count is shown then)
  const columnValues = React.useMemo(
    () =>
      open
        ? orderBy(
            column.columnValues,
            currentSort.field === "count"
              ? ["valueCountTotal", (cv) => cv.valueName.toLowerCase()]
              : [(cv) => cv.valueName.toLowerCase()],
            currentSort.field === "count"
              ? [currentSort.direction, "asc"]
              : [currentSort.direction],
          )
        : column.columnValues,
    [open, column.columnValues, currentSort],
  )

  return (
    <Accordion
      header={column.columnName}
      subHeader={`${column.columnValues.length.toLocaleString()}`}
      open={open}
      columnVisible={props.columnVisible}
      onToggleColumnVisibility={props.onToggleColumnVisibility}
      onToggleAccordionOpen={props.onToggleAccordion}
      id={`valueInspector_${column.columnIndex}_${column.columnName}`}
    >
      {/* Skip constructing the (up to 50 rows of) children while closed; Accordion only mounts them when open anyway */}
      {open ? (
        <div className="py-1 relative">
          <Button
            variant="ghost"
            size="icon"
            className="absolute right-0 z-10 text-gray-700"
            style={{
              right: "-6px",
              top: "-4px",
            }}
            title="Sort options"
            onPointerDown={(e) => {
              e.stopPropagation()
              props.onSortPopoverOpen(e.currentTarget as HTMLElement)
            }}
          >
            <AdjustmentsHorizontalIcon className="w-4 h-4" />
          </Button>
          <MenuPopover
            open={props.sortPopoverOpen}
            onClose={props.onSortPopoverClose}
            anchorEl={props.sortPopoverAnchorEl}
            anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
            menuItems={[
              [
                {
                  text: "Count - High to Low",
                  icon:
                    currentSort.field === "count" &&
                    currentSort.direction === "desc" ? (
                      CheckmarkIcon
                    ) : (
                      <span />
                    ),
                  onSelect: () => props.onSortChange("count", "desc"),
                },
                {
                  text: "Count - Low to High",
                  icon:
                    currentSort.field === "count" &&
                    currentSort.direction === "asc" ? (
                      CheckmarkIcon
                    ) : (
                      <span />
                    ),
                  onSelect: () => props.onSortChange("count", "asc"),
                },
                {
                  text: "Name - A to Z",
                  icon:
                    currentSort.field === "name" &&
                    currentSort.direction === "asc" ? (
                      CheckmarkIcon
                    ) : (
                      <span />
                    ),
                  onSelect: () => props.onSortChange("name", "asc"),
                },
                {
                  text: "Name - Z to A",
                  icon:
                    currentSort.field === "name" &&
                    currentSort.direction === "desc" ? (
                      CheckmarkIcon
                    ) : (
                      <span />
                    ),
                  onSelect: () => props.onSortChange("name", "desc"),
                },
              ],
            ]}
            onSelect={props.onSortPopoverClose}
          />
          <div className="overflow-x-hidden">
            {columnValues.slice(0, displayedLimit).map((columnValue) => {
              const existingColFilter = props.filters.find(
                (_) => _.columnIndex === column.columnIndex,
              )

              const existingFilterForValue =
                existingColFilter &&
                existingColFilter.filterValues.find(
                  (fValue) => fValue.value === columnValue.valueName,
                )
              const isFilteredValue = !!existingFilterForValue

              const isExcludeFilter =
                isFilteredValue && !existingFilterForValue.included

              const displayedValueCounts: string = props.isEffectivelyFiltered
                ? `${columnValue.valueCountFiltered.toLocaleString()} / ${columnValue.valueCountTotal.toLocaleString()}`
                : `${columnValue.valueCountTotal.toLocaleString()}`

              return (
                <div
                  key={`${column.columnIndex}_${columnValue.valueName}`}
                  className="text-sm flex whitespace-nowrap"
                  style={{
                    opacity: columnValue.valueCountFiltered ? 1 : 0.7,
                  }}
                >
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <a
                        href="#"
                        className={`text-blue-500 shrink grow-0 overflow-hidden ${
                          columnValue.valueName ? "" : "font-mono"
                        } ${isFilteredValue ? "font-medium" : ""}`}
                        onClick={(e) => e.preventDefault()}
                        onPointerDown={(e) => {
                          e.preventDefault()
                          // Do not react to secondary buttons (>0)
                          if (e.button) {
                            return
                          }
                          props.onFilterToggle(
                            column.columnIndex,
                            {
                              value: columnValue.valueName,
                              included: !e.altKey,
                            },
                            e.metaKey,
                          )
                        }}
                      >
                        <MiddleEllipsis>
                          {isExcludeFilter && (
                            <span
                              className="mr-0.5 text-red-700"
                              style={{ fontWeight: "bold" }}
                            >
                              ¬
                            </span>
                          )}
                          <span>{columnValue.valueName || "empty"}</span>
                        </MiddleEllipsis>
                      </a>
                    </TooltipTrigger>
                    <TooltipContent side="right" align="center" sideOffset={4}>
                      <div className="font-medium break-all flex justify-between gap-4">
                        {columnValue.valueName || "(empty)"}
                        <span className="font-normal text-gray-500 shrink-0">
                          {columnValue.value === null ||
                          columnValue.value === undefined
                            ? "null/undefined"
                            : (columnValue.value.constructor?.name ??
                              "unknown")}
                        </span>
                      </div>
                      <div className="border-t border-gray-200 my-2" />
                      <div className="text-xs text-gray-500 space-y-1">
                        <div>
                          <Kbd>Click</Kbd> — filter by this value
                        </div>
                        <div>
                          <Kbd>{props.altKey}-click</Kbd> — exclude this value
                        </div>
                        <div>
                          <Kbd>{props.modKey}-click</Kbd> — add to / remove from
                          current selection
                        </div>
                      </div>
                      <div className="border-t border-gray-200 mt-2 pt-2 text-xs text-gray-500 space-y-1">
                        {props.isEffectivelyFiltered ? (
                          <>
                            <div>
                              <b>
                                {columnValue.valueCountFiltered.toLocaleString()}
                              </b>{" "}
                              <span className="text-gray-400 font-normal">
                                (
                                {pct(
                                  columnValue.valueCountFiltered,
                                  props.filteredRowCount,
                                )}
                                )
                              </span>{" "}
                              / {columnValue.valueCountTotal.toLocaleString()}{" "}
                              <span className="text-gray-400 font-normal">
                                (
                                {pct(
                                  columnValue.valueCountTotal,
                                  props.totalRowCount,
                                )}
                                )
                              </span>{" "}
                              — rows with this value after active filters /
                              total rows with this value
                            </div>
                            {columnValue.valueCountFiltered === 0 && (
                              <div className="italic">
                                Greyed values have no rows matching the active
                                filters.
                              </div>
                            )}
                          </>
                        ) : (
                          <div>
                            <b>
                              {columnValue.valueCountTotal.toLocaleString()}
                            </b>{" "}
                            <span className="text-gray-400 font-normal">
                              (
                              {pct(
                                columnValue.valueCountTotal,
                                props.totalRowCount,
                              )}
                              )
                            </span>{" "}
                            — rows containing this value (no filters active)
                          </div>
                        )}
                      </div>
                    </TooltipContent>
                  </Tooltip>
                  <span className="text-gray-500 ml-2 shrink-0">
                    {displayedValueCounts}
                  </span>
                </div>
              )
            })}

            {column.columnType === "Array" && (
              <div className="text-xs text-gray-500 italic mt-1">
                Note: Values have been flattened for filtering and will use an{" "}
                <span className="font-mono">includes</span> check when selected.
              </div>
            )}

            {columnValues.length > displayedLimit ? (
              <button
                className="w-full hover:bg-gray-100 text-gray-600 text-sm py-2 px-4 rounded-sm"
                onPointerDown={props.onShowAllValues}
              >
                show all {columnValues.length} values
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </Accordion>
  )
}

export interface ColumnInfos {
  columnName: string
  columnIndex: number
  columnValues: ColumnValues[]
  valuesMaxLength: number
  isEmptyColumn: boolean
  columnType: string // Return value of: constructor.name (if same for all columns values)
}

export interface ColumnValues {
  value: any
  originalValue: any
  preTransformValue: any
  valueName: string
  valueCountTotal: number
  valueCountFiltered: number
}
