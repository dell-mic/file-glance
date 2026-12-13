import { describe, expect, it } from "bun:test"

import { generateHeaderRow } from "@/utils"

describe("generateHeaderRow", () => {
  it("stringifies typed header cells and keeps 0/false", () => {
    expect(generateHeaderRow(5, [2021, 0, false, "", "x"] as any)).toEqual([
      "2021",
      "0",
      "false",
      "col_04",
      "x",
    ])
  })
})
