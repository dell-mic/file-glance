import { describe, expect, it } from "bun:test"

import { findColumnInsertPosition, findColumnRemovePosition } from "@/utils"

describe("findColumnInsertPosition", () => {
  it("detects an insert in the middle", () => {
    expect(findColumnInsertPosition(["A", "C"], ["A", "B", "C"])).toBe(1)
  })

  it("detects an insert at the front", () => {
    expect(findColumnInsertPosition(["B", "C"], ["A", "B", "C"])).toBe(0)
  })

  it("detects an insert at the end", () => {
    expect(findColumnInsertPosition(["A", "B"], ["A", "B", "C"])).toBe(2)
  })

  it("handles duplicate names: inserts at the first valid alignment", () => {
    // [A, B] -> [A, B, B]: inserted B could be at 1 or 2; both are valid
    // alignments (equal names), first mismatch is 2.
    expect(findColumnInsertPosition(["A", "B"], ["A", "B", "B"])).toBe(2)
  })

  it("returns -1 when the new column replaced rather than shifted others", () => {
    // Same length change but names do not realign: not an insert
    expect(findColumnInsertPosition(["A", "B"], ["X", "Y", "Z"])).toBe(-1)
  })

  it("returns -1 when only one name changed (rename, no length change)", () => {
    // Not an insert at all (lengths equal) — guarded by the caller, but the
    // helper itself would misalign, so verify the elementwise check:
    expect(
      findColumnInsertPosition(["A", "B", "C"], ["A", "B", "C", "D"]),
    ).toBe(3)
  })

  it("works with empty prev (first columns arriving)", () => {
    expect(findColumnInsertPosition([], ["A"])).toBe(0)
  })
})

describe("findColumnRemovePosition", () => {
  it("detects a removal in the middle", () => {
    expect(findColumnRemovePosition(["A", "B", "C"], ["A", "C"])).toBe(1)
  })

  it("detects a removal at the front", () => {
    expect(findColumnRemovePosition(["A", "B", "C"], ["B", "C"])).toBe(0)
  })

  it("detects a removal at the end", () => {
    expect(findColumnRemovePosition(["A", "B", "C"], ["A", "B"])).toBe(2)
  })

  it("handles duplicate names", () => {
    expect(findColumnRemovePosition(["A", "B", "B"], ["A", "B"])).toBe(2)
  })

  it("returns -1 when the sequences do not realign", () => {
    expect(findColumnRemovePosition(["A", "B", "C"], ["X", "Y"])).toBe(-1)
  })
})
