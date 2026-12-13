import { describe, expect, it } from "bun:test"

import { jsonReplacer } from "@/utils"

describe("jsonReplacer", () => {
  it("serializes BigInt (safe as number, large as string)", () => {
    expect(JSON.stringify([1n, 2n ** 64n, "s"], jsonReplacer)).toBe(
      '[1,"18446744073709551616","s"]',
    )
  })
})
