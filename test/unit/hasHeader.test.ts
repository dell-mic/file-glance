import { expect, describe, it } from "bun:test"

import { hasHeader } from "@/utils"

describe("hasHeader", () => {
  it("should return true when the first row is a header", () => {
    const data = [
      ["Name", "Age", "City"],
      ["Alice", "30", "New York"],
      ["Bob", "25", "Los Angeles"],
      ["Charlie", "35", "Chicago"],
      ["David", "28", "Houston"],
      ["Eve", "22", "Phoenix"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(true)
  })
  it("should return true when the first row is a header (hex colors)", () => {
    const data = [
      ["Name", "HEX", "RGB"],
      ["White", "#FFFFFF", "rgb(100,100,100)"],
      ["Silver", "#C0C0C0", "rgb(75,75,75)"],
      ["Gray", "#808080", "rgb(50,50,50)"],
      ["Black", "#000000", "rgb(0,0,0)"],
      ["Red", "#FF0000", "rgb(100,0,0)"],
      ["Maroon", "#800000", "rgb(50,0,0)"],
      ["Yellow", "#FFFF00", "rgb(100,100,0)"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(true)
  })

  it("return false when there are repeating values in first row (as almost always are values then)", () => {
    const data = [
      ["value1", "value1", "some-other-stuff"],
      ["value1", "value1", "value2"],
      ["value1", "value1", "value2"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(false)
  })

  it("return false when there are repeating values in first row, but only for non-empty strings", () => {
    const data = [
      ["value1", "value1", "", "", ""],
      ["value1", "value1", "value2"],
      ["value1", "value1", "value2"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(false)
  })

  it("return false when a 'header;  value is also part of data", () => {
    const data = [
      ["value1", "value2", "some-other-stuff"],
      ["value1", "value1", "value2"],
      ["value1", "value1", "value2"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(false)
  })

  it("should return false when the first row is part of the data", () => {
    const data = [
      ["Alice", "30", "New York"],
      ["Bob", "25", "Los Angeles"],
      ["Charlie", "35", "Chicago"],
      ["David", "28", "Houston"],
      ["Eve", "22", "Phoenix"],
      ["Frank", "40", "Miami"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(false)
  })

  it("should return false when the first row is part of the data (also when single values of first row have bigger string distance)", () => {
    const data = [
      [
        2,
        "Robert Harris",
        31,
        "robertharris@example.com",
        "555-3573",
        "UK",
        "Calgary",
        "Manager",
        50811,
        3,
        "❤️",
        "2023-08-22",
        713.0,
        "Green",
        true,
        3,
        "Japanese",
        "Close to retirement",
      ],
      [
        3,
        "Michael Scott",
        41,
        "michaelscott@example.com",
        "555-5854",
        "Australia",
        "Canberra",
        "Accountant",
        120680,
        5,
        "📰",
        "2023-03-18",
        320.0,
        "Green",
        true,
        0,
        "Italian",
        "",
      ],
      [
        4,
        "Laura Lee",
        42,
        "lauralee@example.com",
        "555-9761",
        "Canada",
        "Edinburgh",
        "Manager",
        57797,
        3,
        "🎉",
        "2019-08-10",
        820.0,
        "Yellow",
        true,
        0,
        "French",
        "",
      ],
      [
        5,
        "Sophia Martinez",
        43,
        "sophiamartinez@example.com",
        "555-5040",
        "UK",
        "San Francisco",
        "Accountant",
        70608,
        3,
        "🎉",
        "2022-09-20",
        689.0,
        "Pink",
        false,
        4,
        "Italian",
        "",
      ],
    ]

    const result = hasHeader(data)
    expect(result).toBe(false)
  })

  it("should return false when the data rows are too similar to the first row", () => {
    const data = [
      ["1", "1", "1"],
      ["1", "1", "1"],
      ["1", "1", "1"],
      ["1", "1", "1"],
      ["1", "1", "1"],
      ["1", "1", "1"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(false)
  })

  it("should return true when the first row column names with different patterns", () => {
    const data = [
      ["First name", "Last name"],
      ["John", "Doe"],
      ["Jane", "Smith"],
      ["Emily", "Jones"],
      ["Michael", "Brown"],
      ["Chris", "Wilson"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(true)
  })

  it("should return true for a 2-row file with header (previously NaN bug always returned false)", () => {
    const data = [
      ["name", "age"],
      ["alice", "42"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(true)
  })

  it("should return false for a 2-row file without header", () => {
    const data = [
      ["alice", "42"],
      ["bob", "37"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(false)
  })

  it("should return false for a 2-row file of same-pattern data rows", () => {
    const data = [
      ["1", "2"],
      ["3", "4"],
    ]

    const result = hasHeader(data)
    expect(result).toBe(false)
  })

  it("should return false when pattern from first row exist exactly in data", () => {
    const data =
      `amelia.clark@example.com,2025-01-14 14:04:48 +0100,origin/feature/87626-monitoring-log-all-succesful-authentication-events,#87626: Add exception to monitoringMessage and persist only in finally block
logan.moore@example.com,2025-01-14 14:03:02 +0100,origin/feature/short
alexander.wilson@example.com,2025-01-14 13:33:38 +0100,origin/internal/92368
alexander.wilson@example.com,2025-01-14 13:08:19 +0100,,spotless
alexander.wilson@example.com,2025-01-14 13:02:00 +0100,,test files`
        .split("\n")
        .map((_) => _.split(","))

    const result = hasHeader(data)
    expect(result).toBe(false)
  })
})

describe("hasHeader with typed (e.g. XLSX) cells", () => {
  it("does not throw on numeric/date/boolean cells in the first row", () => {
    expect(() =>
      hasHeader([
        ["Name", 2021, 2022, new Date(0), true],
        ["a", 1, 2, new Date(1), false],
        ["b", 3, 4, new Date(2), true],
        ["c", 5, 6, new Date(3), false],
      ]),
    ).not.toThrow()
  })
})
