import { describe, expect, it } from "bun:test"

import { tableToJson } from "@/utils"

describe("tableToJson", () => {
  it("keeps names with dots/brackets/numbers as plain keys", () => {
    const [obj] = tableToJson([
      ["Name", "2021", "Price [EUR]", "Version 2.0", "No.", "Avg. price"],
      ["a", "1", "9", "x", "7", "3"],
    ])
    expect(obj).toEqual({
      Name: "a",
      "2021": "1",
      "Price [EUR]": "9",
      "Version 2.0": "x",
      "No.": "7",
      "Avg. price": "3",
    })
  })

  it("re-nests clean dotted paths (inverse of flattened JSON)", () => {
    expect(
      tableToJson([
        ["address.city", "address.zip"],
        ["Berlin", "10115"],
      ]),
    ).toEqual([{ address: { city: "Berlin", zip: "10115" } }])
  })

  it("falls back to the flat key on a path conflict instead of losing data", () => {
    expect(
      tableToJson([
        ["a", "a.b"],
        [1, 2],
      ]),
    ).toEqual([{ a: 1, "a.b": 2 }])
  })

  it("treats __proto__ as a plain own key", () => {
    const [obj] = tableToJson([["__proto__"], [1]])
    expect(Object.keys(obj)).toEqual(["__proto__"])
    expect(Object.getPrototypeOf(obj)).toBe(Object.prototype)
  })
})
