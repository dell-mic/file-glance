import { describe, expect, it } from "bun:test"

import { createRowProxy } from "@/utils"

describe("createRowProxy aliases", () => {
  const headers = ["a", "b"]
  const renamed = ["a", "renamed"]
  it("resolves original names first, renamed names as fallback", () => {
    const row = createRowProxy([1, 2], headers, renamed) as any
    expect(row.a).toBe(1)
    expect(row.b).toBe(2)
    expect(row.renamed).toBe(2)
  })

  it("never lets an alias shadow an original name", () => {
    const row = createRowProxy([1, 2], ["a", "b"], ["b", "x"]) as any
    expect(row.b).toBe(2)
    expect(row.x).toBe(2)
  })
})
