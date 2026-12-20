import React from "react"

import type { RowComponentProps } from "react-window"

import {
  ArrowUpIcon as ArrowUpIconMicro,
  ArrowDownIcon as ArrowDownIconMicro,
} from "@heroicons/react/16/solid"

import {
  isLink,
  isNonEmptyArray,
  valueAsStringFormatted,
  valueTypeName,
  SortSetting,
} from "@/utils"
import { createPortal } from "react-dom"
import { cva } from "class-variance-authority"

// See: https://github.com/bvaughn/react-window

export interface RowProps {
  stickyIndices: number[]
  hiddenColumns: Set<number>
  rows: any[]
  headerRow: string[]
  /** Link cells are rendered as links only while ⌘ is pressed */
  isMetaPressed: boolean
  /** Click on a value cell; must be stable (rows are memoized) */
  onCellClick: (rowIndex: number, value: any, e: React.MouseEvent) => void
}

export interface StickyRowProps {
  headerRow: string[]
  hiddenColumns: number[]
  columnsWidths: number[]
  sortSetting: SortSetting | null
  onHeaderPressed: ({ columnIndex }: { columnIndex: number }) => void
  onHeaderMenuPressed: ({
    columnIndex,
    headerElement,
  }: {
    columnIndex: number
    headerElement: HTMLElement
  }) => void
  onColumnResize: ({
    columnIndex,
    width,
  }: {
    columnIndex: number
    width: number
  }) => void
  onColumnResizeDoubleClick: ({
    columnIndex,
    headerFont,
  }: {
    columnIndex: number
    headerFont: string
  }) => void
}

const cellClass = cva(
  "p-0.5 text-xs overflow-hidden whitespace-nowrap text-ellipsis",
  {
    variants: {
      isNumber: {
        true: "text-blue-900",
        false: "",
      },
      isBigInt: {
        true: "text-indigo-900",
        false: "",
      },
      booleanTrue: {
        true: "text-green-800",
        false: "",
      },
      booleanFalse: {
        true: "text-red-900",
        false: "",
      },
      isArray: {
        true: "text-purple-950",
        false: "",
      },
      isDate: {
        true: "text-cyan-900",
        false: "",
      },
      isEmpty: {
        true: "text-gray-500 font-mono",
        false: "",
      },
    },
  },
)

const rowClasses = cva("flex flex-row", {
  variants: {
    isOdd: {
      true: "bg-gray-100",
      false: "",
    },
  },
})

// Row cells are memoized by react-window (shallow prop comparison), so
// everything that changes often is kept out of the row props: the selection
// outline and the ⌘-hover styling are applied via CSS on the table container,
// column widths via CSS variables (`columnWidthVar`), and tooltips by a single
// shared tooltip (CellTooltip) instead of one per cell. Only pressing or
// releasing ⌘ re-renders the rows, to turn link cells into links and back.
export const Row = ({
  index,
  style,
  stickyIndices,
  rows,
  headerRow,
  hiddenColumns,
  isMetaPressed,
  onCellClick,
}: RowComponentProps<RowProps>) => {
  if (stickyIndices.includes(index)) {
    return null
  }

  const row = rows[index]

  return (
    <div
      className={rowClasses({
        isOdd: index % 2 === 0,
      })}
      style={style}
      data-row={index}
    >
      {headerRow.map((header: any, vi: number) => {
        if (hiddenColumns.has(vi)) {
          return null
        }
        const v = row[vi]
        const cell = getCellDisplay(v)
        const asLink = isMetaPressed && isLink(v)
        const className = cellClass({
          isNumber: cell.isNumber,
          isBigInt: cell.isBigInt,
          isArray: cell.isArray,
          isDate: cell.isDate,
          booleanTrue: cell.booleanTrue,
          booleanFalse: cell.booleanFalse,
          isEmpty: cell.isEmpty,
        })
        const cellStyle = { width: `var(${columnWidthVar(vi)})` }
        const onClick = (e: React.MouseEvent) => onCellClick(index, v, e)

        // While ⌘ is pressed, use actual links for link values such that e.g.
        // "copy link" context menu features work out of the box; ⌘-click
        // opens the link (see onCellClick)
        return asLink ? (
          <a
            key={vi}
            data-column={header}
            data-col={vi}
            className={`${className} cell cell-link`}
            style={cellStyle}
            href={cell.text}
            target="_blank"
            onClick={onClick}
          >
            {cell.text}
          </a>
        ) : (
          <span
            key={vi}
            data-column={header}
            data-col={vi}
            className={`${className} cell`}
            style={cellStyle}
            onClick={onClick}
          >
            {cell.text}
          </span>
        )
      })}
    </div>
  )
}

/** CSS variable holding the width of the given column (set on the table container) */
export function columnWidthVar(columnIndex: number) {
  return `--column-width-${columnIndex}`
}

export function getCellDisplay(v: any) {
  const formatted = valueAsStringFormatted(v)

  let isNumber = false
  let isBigInt = false
  let isDate = false
  let isArray = false
  let booleanTrue = false
  let booleanFalse = false

  if (typeof v !== "string") {
    if (typeof v === "number") {
      isNumber = true
    } else if (v === true) {
      booleanTrue = true
    } else if (v === false) {
      booleanFalse = true
    } else if (v instanceof Date) {
      isDate = true
    } else if (isNonEmptyArray(v)) {
      isArray = true
    } else if (typeof v === "bigint") {
      isBigInt = true
    }
  }

  const isEmpty = !(formatted || isArray)
  return {
    text: isEmpty ? "empty" : formatted,
    isEmpty,
    isNumber,
    isBigInt,
    isDate,
    isArray,
    booleanTrue,
    booleanFalse,
  }
}

/**
 * One tooltip for all table cells (a Radix tooltip per cell made every row
 * render expensive). Shown for the hovered cell after a delay; moving on to
 * another cell while it's open updates it right away.
 */
export const CellTooltip = ({
  target,
}: {
  target: { element: HTMLElement; value: any; header: string } | null
}) => {
  const tooltipRef = React.useRef<HTMLDivElement>(null)
  const [position, setPosition] = React.useState<{
    left: number
    top: number
  } | null>(null)

  React.useLayoutEffect(() => {
    if (!target || !tooltipRef.current) {
      setPosition(null)
      return
    }
    const SideOffset = 4
    const ViewportPadding = 8
    const cellRect = target.element.getBoundingClientRect()
    const tooltipRect = tooltipRef.current.getBoundingClientRect()
    // Below the cell, aligned to its start; flipped above / shifted left when
    // it would leave the viewport
    let top = cellRect.bottom + SideOffset
    if (top + tooltipRect.height > window.innerHeight - ViewportPadding) {
      top = Math.max(
        ViewportPadding,
        cellRect.top - SideOffset - tooltipRect.height,
      )
    }
    const left = Math.max(
      ViewportPadding,
      Math.min(
        cellRect.left,
        window.innerWidth - ViewportPadding - tooltipRect.width,
      ),
    )
    setPosition({ left, top })
  }, [target])

  if (!target) return null

  const cell = getCellDisplay(target.value)
  return createPortal(
    <div
      ref={tooltipRef}
      role="tooltip"
      className="fixed z-50 max-w-md rounded-md border border-gray-200 bg-white p-3 text-gray-950 shadow-md pointer-events-none animate-in fade-in-0 zoom-in-95"
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        visibility: position ? "visible" : "hidden",
      }}
    >
      <div className="font-medium break-all flex justify-between gap-4 items-end">
        <span
          className={`whitespace-pre-wrap ${
            cell.isEmpty ? "font-mono text-gray-500" : ""
          }`}
        >
          {cell.isEmpty ? "empty" : cell.text}
        </span>
        <span className="font-normal font-mono text-[0.65rem] text-gray-500 shrink-0 translate-y-[2px]">
          {valueTypeName(target.value)}
        </span>
      </div>
      <div className="border-t border-gray-200 my-2" />
      <div className="text-xs text-gray-500">
        Column: <b>{target.header}</b>
      </div>
    </div>,
    document.body,
  )
}

export const StickyRow = ({
  headerRow,
  hiddenColumns,
  columnsWidths,
  sortSetting,
  onHeaderPressed,
  onHeaderMenuPressed,
  onColumnResize,
  onColumnResizeDoubleClick,
}: StickyRowProps) => {
  const cellRef = React.useRef<Array<HTMLElement | null>>([])
  const resizeDragRef = React.useRef<{
    pointerId: number
    columnIndex: number
    startX: number
    startWidth: number
  } | null>(null)

  React.useEffect(() => {
    cellRef.current = cellRef.current.slice(0, headerRow.length)
  }, [headerRow])

  const SortIndicator = ({
    sortOrder,
  }: {
    sortOrder: "asc" | "desc" | null
  }) => {
    if (sortOrder === "asc") {
      return <ArrowUpIconMicro className="size-3 ml-0.5 text-gray-700" />
    } else if (sortOrder === "desc") {
      return <ArrowDownIconMicro className="size-3 ml-0.5 text-gray-700" />
    } else {
      return null
    }
  }

  return (
    <div
      className="sticky flex flex-row"
      style={{ top: 0, left: 0, width: "100%", height: 20 }}
    >
      {headerRow.map((v: string, vi: number) => {
        return hiddenColumns.includes(vi) ? null : (
          <div
            key={vi}
            data-testid={`header_${vi}_${v}`}
            ref={(el) => {
              cellRef.current[vi] = el
            }}
            className="group relative flex flex-row justify-between p-0.5 bg-gray-200"
            style={{
              width: columnsWidths[vi],
            }}
            title={v}
          >
            <span
              className="flex flex-row grow cursor-pointer select-none items-center text-xs font-medium overflow-hidden whitespace-nowrap text-ellipsis"
              onPointerDown={() => {
                onHeaderPressed({
                  columnIndex: vi,
                })
              }}
            >
              {v}
              <SortIndicator
                sortOrder={
                  sortSetting?.columnIndex === vi ? sortSetting.sortOrder : null
                }
              />
            </span>

            <button
              data-testid={`headerBtn_${vi}_${v}`}
              className="px-1 text-gray-800 hidden group-hover:block hover:text-black"
              onPointerDown={(e: React.PointerEvent<HTMLButtonElement>) => {
                if (!e.button) {
                  e.stopPropagation()
                  onHeaderMenuPressed({
                    columnIndex: vi,
                    headerElement: cellRef.current[vi]!,
                  })
                }
              }}
            >
              <svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"></path>
              </svg>
            </button>

            <div
              data-testid={`headerResize_${vi}_${v}`}
              className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize touch-none select-none opacity-0 group-hover:opacity-100 hover:bg-blue-400"
              title="Drag to resize column; double-click to fit content / reset"
              onPointerDown={(e: React.PointerEvent<HTMLDivElement>) => {
                if (e.button !== 0) return
                e.stopPropagation()
                e.preventDefault()
                e.currentTarget.setPointerCapture(e.pointerId)
                resizeDragRef.current = {
                  pointerId: e.pointerId,
                  columnIndex: vi,
                  startX: e.clientX,
                  startWidth: columnsWidths[vi],
                }
              }}
              onPointerMove={(e: React.PointerEvent<HTMLDivElement>) => {
                const drag = resizeDragRef.current
                if (!drag || drag.pointerId !== e.pointerId) return
                e.stopPropagation()
                onColumnResize({
                  columnIndex: drag.columnIndex,
                  width: drag.startWidth + e.clientX - drag.startX,
                })
              }}
              onPointerUp={(e: React.PointerEvent<HTMLDivElement>) => {
                if (resizeDragRef.current?.pointerId === e.pointerId) {
                  e.stopPropagation()
                  resizeDragRef.current = null
                }
              }}
              onPointerCancel={() => {
                resizeDragRef.current = null
              }}
              onDoubleClick={(e: React.MouseEvent<HTMLDivElement>) => {
                e.stopPropagation()
                onColumnResizeDoubleClick({
                  columnIndex: vi,
                  headerFont: window.getComputedStyle(cellRef.current[vi]!)
                    .font,
                })
              }}
            />
          </div>
        )
      })}
    </div>
  )
}
