import React from "react"
import { cn } from "@/lib/utils"

/**
 * The search box keeps its own text state, so typing only re-renders this
 * input — not the whole page (for large files the search itself is debounced
 * by `onSearchChange`). The page can still set the text (clearing filters,
 * importing a project) by passing a new `syncValue` object.
 */
export const SearchInput = React.memo(function SearchInput({
  ref,
  syncValue,
  onSearchChange,
  error,
  placeholder,
}: {
  ref: React.Ref<HTMLInputElement>
  /** Replaces the text whenever a new object is passed */
  syncValue: { value: string }
  onSearchChange: (value: string) => void
  error: string | null
  placeholder: string
}) {
  const [value, setValue] = React.useState(syncValue.value)
  const [prevSyncValue, setPrevSyncValue] = React.useState(syncValue)
  if (prevSyncValue !== syncValue) {
    setPrevSyncValue(syncValue)
    setValue(syncValue.value)
  }

  return (
    <input
      ref={ref}
      type="search"
      data-testid="searchInput"
      className={cn(
        "min-w-52 bg-gray-50 border border-gray-300 text-gray-700 text-sm rounded-lg p-2 pr-[72px] [&::-webkit-search-cancel-button]:hidden",
        error && "border-red-500 focus:border-red-500 focus:outline-red-500",
      )}
      title={error ?? undefined}
      value={value}
      onChange={(e) => {
        setValue(e.target.value)
        onSearchChange(e.target.value)
      }}
      onPaste={(e) => {
        e.stopPropagation()
      }}
      placeholder={placeholder}
    ></input>
  )
})
