/**
 * Column filter for the Value Inspector (shown for wide tables).
 *
 * The filter is a pure view layer: it only decides which columns the inspector
 * lists. Hidden-column state is only changed through the explicit "Hide all" /
 * "Show all" actions, which act on the currently matching columns only.
 */

/** The filter bar is shown when the table has more columns than this */
export const COLUMN_FILTER_THRESHOLD = 15

export interface FilterableColumn {
  columnIndex: number
  /** Displayed column name (incl. renames / transformer-added columns) */
  columnName: string
}

export interface ColumnFilterCounts {
  total: number
  visible: number
  /** Visible columns matching the filter; null when no filter is active */
  matching: number | null
}

/** Case-folds and Unicode-normalizes (NFC) for comparison, so composed and
 * decomposed forms (e.g. "é" typed vs. NFD "é" from macOS-generated files)
 * match each other. */
function foldForMatch(value: string): string {
  return value.normalize("NFC").toLowerCase()
}

export function normalizeColumnFilter(filter: string): string {
  return foldForMatch(String(filter ?? "").trim())
}

export function isColumnFilterActive(filter: string): boolean {
  return normalizeColumnFilter(filter) !== ""
}

/** Case-insensitive substring match on the displayed column name */
export function columnMatchesFilter(
  columnName: string,
  filter: string,
): boolean {
  const needle = normalizeColumnFilter(filter)
  if (!needle) return true
  return foldForMatch(String(columnName ?? "")).includes(needle)
}

/** Columns the inspector lists for the given filter (hidden ones included, shown dimmed) */
export function filterColumns<T extends FilterableColumn>(
  columns: T[],
  filter: string,
): T[] {
  if (!isColumnFilterActive(filter)) return columns
  return columns.filter((c) => columnMatchesFilter(c.columnName, filter))
}

export function getColumnFilterCounts(
  columns: FilterableColumn[],
  hiddenColumns: number[],
  filter: string,
): ColumnFilterCounts {
  const hidden = new Set(hiddenColumns)
  const active = isColumnFilterActive(filter)
  let visible = 0
  let matching = 0
  for (const c of columns) {
    if (hidden.has(c.columnIndex)) continue
    visible++
    if (active && columnMatchesFilter(c.columnName, filter)) matching++
  }
  return { total: columns.length, visible, matching: active ? matching : null }
}

/**
 * Hides all visible columns matching the filter (all visible columns when no
 * filter is active). At least one column always stays visible: if the action
 * would hide every visible column, the last target column is kept.
 * Returns the input array unchanged (same reference) if nothing would change.
 */
export function hideAllColumns(
  columns: FilterableColumn[],
  hiddenColumns: number[],
  filter: string,
): number[] {
  const hidden = new Set(hiddenColumns)
  const visibleColumns = columns.filter((c) => !hidden.has(c.columnIndex))
  const targets = filterColumns(visibleColumns, filter)
  const toHide =
    targets.length >= visibleColumns.length ? targets.slice(0, -1) : targets
  if (toHide.length === 0) return hiddenColumns
  return hiddenColumns.concat(toHide.map((c) => c.columnIndex))
}

/**
 * Shows all hidden columns matching the filter (all hidden columns when no
 * filter is active). Hidden state of non-matching columns is preserved.
 * Returns the input array unchanged (same reference) if nothing would change.
 */
export function showAllColumns(
  columns: FilterableColumn[],
  hiddenColumns: number[],
  filter: string,
): number[] {
  const toShow = new Set(
    filterColumns(columns, filter).map((c) => c.columnIndex),
  )
  const next = hiddenColumns.filter((i) => !toShow.has(i))
  return next.length === hiddenColumns.length ? hiddenColumns : next
}

/** "<total> Spalten / <visible> sichtbar[ / <matching> Treffer]" */
export function formatColumnFilterCounts(counts: ColumnFilterCounts): string {
  const parts = [
    `${counts.total.toLocaleString()} Spalten`,
    `${counts.visible.toLocaleString()} sichtbar`,
  ]
  if (counts.matching !== null) {
    parts.push(`${counts.matching.toLocaleString()} Treffer`)
  }
  return parts.join(" / ")
}
