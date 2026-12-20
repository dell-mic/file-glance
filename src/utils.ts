import * as jschardet from "jschardet"
import {
  set,
  uniq,
  isEqual,
  isNil,
  partition,
  groupBy,
  omit,
  orderBy,
} from "lodash-es"
import { ColumnInfos, ColumnValues } from "./app/components/ValueInspector"
import { postProcessCode } from "./transformerCode"

// Cache a default NumberFormat instance for repeated use instead of using toLocaleString(): https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number/toLocaleString
const defaultNumberFormatter = new Intl.NumberFormat()

export function valueAsStringFormatted(v: any): string {
  const valueAsStringUnformatted = "" + v

  // Convert false,0 to string, but null/undefined to empty string
  if (v === "" || v === null || v === undefined) {
    return ""
  } else if (typeof v === "number") {
    // Do only format large numbers / long floats but display e.g. years as is
    if (valueAsStringUnformatted.length > 4) {
      return defaultNumberFormatter.format(v)
    } else {
      return valueAsStringUnformatted
    }
  } else if (v instanceof Date) {
    return v.toISOString()
  } else {
    return valueAsStringUnformatted
  }
}

export function valueAsString(v: any): string {
  return "" + v
}

export function valueAsStringSimplified(v: any): string {
  if (v === "" || v === null || v === undefined) {
    return ""
  } else {
    return valueAsString(v)
  }
}

export function renderValuePreview(v: any) {
  // JSON.stringify does not support bigint type
  if (typeof v === "bigint") {
    return v.toString() + "n"
  } else {
    return JSON.stringify(v)
  }
}

// Type name used for type badges (table tooltips, row detail dialog)
export function valueTypeName(v: any): string {
  if (v === null) return "null"
  if (v === undefined) return "undefined"
  if (typeof v === "string") return "String"
  return v.constructor?.name ?? "unknown"
}

// Type-based text color, mirrors the grid's cellClass colors in VirtualizedList
// (Number=blue, BigInt=indigo, Boolean green/red by value, Array=purple, Date=cyan)
export function valueColorClass(v: any): string {
  if (typeof v !== "string") {
    if (typeof v === "number") return "text-blue-900"
    if (v === true) return "text-green-800"
    if (v === false) return "text-red-900"
    if (v instanceof Date) return "text-cyan-900"
    if (isNonEmptyArray(v)) return "text-purple-950"
    if (typeof v === "bigint") return "text-indigo-900"
  }
  return ""
}

export function rowToTsv(row: any[]): string {
  return row.join("\t")
}

export function rowToJson(headerRow: string[], row: any[]): string {
  const rowObj = Object.fromEntries(
    headerRow.map((header, i) => [header, row[i]]),
  )
  // JSON.stringify throws on bigint values (e.g. from parquet files)
  return JSON.stringify(
    rowObj,
    (_key, value) => (typeof value === "bigint" ? value.toString() : value),
    2,
  )
}

export function rowToKeyValuePairs(headerRow: string[], row: any[]): string {
  return headerRow
    .map((header, i) => `${header}: ${valueAsStringSimplified(row[i])}`)
    .join("\n")
}

export function isNumericColumn(c: ColumnInfos) {
  return c.columnType === "Number" || c.columnType === "BigInt"
}

// Map a columnType (constructor name of all values in the column, see
// countValues) to the TypeScript type used for autocomplete declarations.
// Unknown / mixed columns fall back to "any".
export function tsTypeForColumnType(columnType: string): string {
  switch (columnType) {
    case "String":
      return "string"
    case "Number":
      return "number"
    case "Boolean":
      return "boolean"
    case "BigInt":
      return "bigint"
    case "Date":
      return "Date"
    case "Array":
      return "any[]"
    default:
      return "any"
  }
}

/**
 * Build an extraLib declaring `row` with per-column types so Monaco's TS
 * language service can complete column names and (for typed columns) their
 * methods, e.g. `.trim()` on string columns. The runtime row is a Proxy over
 * an array, hence the intersection with any[]. Falls back to plain `any`
 * when no column info is available.
 */
export function buildRowTypeLib(
  uri: string,
  headers: string[],
  columnInfos?: ColumnInfos[],
): { content: string; uri: string } {
  const typeByName = new Map<string, string>()
  for (const [i, header] of headers.entries()) {
    if (!header || typeByName.has(header)) continue
    const columnInfo = columnInfos?.find((c) => c.columnIndex === i)
    typeByName.set(header, tsTypeForColumnType(columnInfo?.columnType ?? "any"))
  }

  if (typeByName.size === 0) {
    return { uri, content: `declare var row: any\n` }
  }

  const members = Array.from(typeByName, ([name, type]) => {
    // Quote every key: also covers names that are not valid identifiers
    return `${JSON.stringify(name)}: ${type}`
  }).join("\n  ")

  return {
    uri,
    content: `declare var row: any[] & {\n  ${members}\n}\n`,
  }
}

// Cache header->index lookup per headers array so proxy access stays O(1) instead of O(headers) per cell access
const headerIndexCache = new WeakMap<string[], Map<string, number>>()

function getHeaderIndexMap(headers: string[]): Map<string, number> {
  let map = headerIndexCache.get(headers)
  if (!map) {
    map = new Map()
    // First occurrence wins, matching previous indexOf semantics (duplicate headers can occur)
    for (const [i, h] of headers.entries()) {
      if (!map.has(h)) map.set(h, i)
    }
    headerIndexCache.set(headers, map)
  }
  return map
}

// Proxy wrapper for each row to allow access by header name
export function createRowProxy(row: any[], headers: string[]) {
  const indexByHeader = getHeaderIndexMap(headers)
  return new Proxy(row, {
    get(target, prop) {
      // console.log(target, prop)
      if (typeof prop === "string") {
        const idx = indexByHeader.get(prop)
        if (idx !== undefined) return target[idx]
      }
      return target[prop as any]
    },
  })
}

export function trackEvent(category: string, event: string) {
  if (window?._paq) {
    window._paq.push(["trackEvent", category, event])
  }
}

export function isMacOS(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false
  }
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform)
}

// Helper function to flatten a nested object
export function flattenObject(obj: any, prefix = "") {
  return Object.keys(obj).reduce((acc: any, k) => {
    const pre = prefix.length ? prefix + "." : ""
    if (
      typeof obj[k] === "object" &&
      obj[k] !== null &&
      !Array.isArray(obj[k])
    ) {
      Object.assign(acc, flattenObject(obj[k], pre + k))
    } else {
      acc[pre + k] = obj[k]
    }
    return acc
  }, {})
}

export function jsonToTable(jsonArray: Array<any>): {
  data: any[][]
  headerRow: string[]
} {
  const flatArray = jsonArray.map((item) => flattenObject(item))

  const header = Array.from(
    new Set(flatArray.flatMap((item) => Object.keys(item))),
  )

  const rows = flatArray.map((item) => header.map((h) => item[h]))

  return { data: rows, headerRow: header }
}

export function tableToJson(data: any[][]) {
  const headerRow = data.shift()!
  const output = []
  for (const [, row] of data.entries()) {
    const rowAsObject = {}
    for (const [columnIndex, value] of row.entries()) {
      set(rowAsObject, headerRow[columnIndex], value)
    }
    output.push(rowAsObject)
  }
  return output
}

export const tryParseJSONObject = (jsonString: string): any => {
  try {
    const o = JSON.parse(jsonString)

    // Handle non-exception-throwing cases:
    // Neither JSON.parse(false) or JSON.parse(1234) throw errors, hence the type-checking,
    // but... JSON.parse(null) returns null, and typeof null === "object",
    // so we must check for that, too. Thankfully, null is falsey, so this suffices:
    if (o && typeof o === "object") {
      return o
    }
  } catch {}

  return false
}

function getRandomInt(min: number, max: number) {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

function getRandomElement(arr: any[]) {
  return arr[Math.floor(Math.random() * arr.length)]
}

function getRandomIntNormal(min: number, max: number) {
  // Box-Muller transform for normal distribution
  let u = 0,
    v = 0
  while (u === 0) u = Math.random() // Converting [0,1) to (0,1)
  while (v === 0) v = Math.random()
  const num = Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v)
  // Normalize to 0..1, then scale to min..max
  const mean = (min + max) / 2
  const stddev = (max - min) / 6 // 99.7% within min..max
  const value = Math.round(num * stddev + mean)
  return Math.max(min, Math.min(max, value))
}

export function generateSampleData(numRows: number): {
  data: any[]
  headerRow: string[]
} {
  const headerRow = [
    "ID",
    "Name",
    "Age",
    "Email",
    "Phone Number",
    "Country",
    "City",
    "Job Title",
    "Salary",
    "Happiness Score",
    "Favorite Emoji",
    "Date Joined",
    // "Last Purchase Amount",
    // "Favorite Color",
    "Has Pet",
    "Pet Type",
    "Number of Siblings",
    "Favorite Cuisine",
    "Tags", // Changed from "Notes" to "Tags"
  ]
  const firstNames = [
    "John",
    "Jane",
    "Emily",
    "Michael",
    "Alice",
    "Robert",
    "David",
    "Laura",
    "James",
    "Mary",
    "Chris",
    "Emma",
    "Matthew",
    "Olivia",
    "Daniel",
    "Sophia",
    "Andrew",
    "Sophia",
    "Logan",
    "Amelia",
    "Lucas",
    "Isabella",
    "James",
    "Evelyn",
    "Benjamin",
    "Ava",
    "Oliver",
    "Charlotte",
    "Alexander",
    "Amelia",
    "Jack",
    "Charlotte",
  ]
  const lastNames = [
    "Doe",
    "Smith",
    "Rogers",
    "Johnson",
    "Williams",
    "Brown",
    "Davis",
    "Wilson",
    "Anderson",
    "Martinez",
    "Lee",
    "Harris",
    "Clark",
    "Lewis",
    "Walker",
    "Young",
    "King",
    "Mitchell",
    "Phillips",
    "Campbell",
    "Mitchell",
    "Carter",
    "Parker",
    "Morris",
    "Roberts",
    "Scott",
    "Edwards",
    "Green",
    "Moore",
    "White",
    "Lee",
    "Harris",
  ]
  const countries = ["USA", "UK", "Canada", "Australia"]
  const countryCities: Record<string, string[]> = {
    USA: [
      "New York",
      "Chicago",
      "Los Angeles",
      "San Francisco",
      "Miami",
      "Boston",
      "Seattle",
      "Denver",
      "Houston",
    ],
    UK: ["London", "Manchester", "Edinburgh", "Liverpool", "Leeds"],
    Canada: ["Toronto", "Vancouver", "Calgary", "Ottawa", "Hamilton", "Quebec"],
    Australia: ["Sydney", "Melbourne", "Adelaide", "Brisbane", "Canberra"],
  }
  const jobTitles = [
    "Software Engineer",
    "Marketing Manager",
    "Data Analyst",
    "Project Manager",
    "Designer",
    "Teacher",
    "Engineer",
    "Accountant",
    "Manager",
    "Doctor",
    "Chef",
    "Writer",
    "Architect",
    "Artist",
    "Scientist",
    "Consultant",
    "Photographer",
    "Lawyer",
  ]
  const emojis = [
    "😊",
    "🎉",
    "❤️",
    "😎",
    "🔥",
    "⚙️",
    "🧬",
    "💻",
    "📊",
    "📋",
    "🔋",
    "🏗️",
    "✍️",
    "📸",
    "🍽️",
    "🔧",
    "📰",
  ]
  // const colors = ["Blue", "Red", "Green", "Yellow", "Purple", "Orange", "Pink"]
  const cuisines = [
    "Italian",
    "Indian",
    "Chinese",
    "Mexican",
    "French",
    "Japanese",
    "Spanish",
  ]
  const tagPool = [
    "remote",
    "spicy",
    "traveler",
    "retired",
    "pet-lover",
    "artist",
    "manager",
    "engineer",
    "foodie",
    "sports",
    "music",
    "family",
    "student",
    "senior",
    "junior",
    "lead",
    "contractor",
    "full-time",
    "part-time",
    "freelancer",
  ]

  const data = []
  for (let i = 1; i <= numRows; i++) {
    const id = "" + i
    const name =
      getRandomElement(firstNames) + " " + getRandomElement(lastNames)
    const age = getRandomIntNormal(20, 50)
    const email = name.split(" ").join("").toLowerCase() + "@example.com"
    const phoneNumber = "555-" + getRandomInt(1000, 9999)
    const country = getRandomElement(countries)
    const city = getRandomElement(countryCities[country])
    const jobTitle = Math.random() < 0.1 ? "" : getRandomElement(jobTitles) // 10% empty values
    const baseSalary = getRandomIntNormal(50000, 150000)
    // Adjust salary by country factor for some variance in charts
    const countrySalaryFactor: Record<string, number> = {
      USA: 1.4,
      UK: 0.8,
      Canada: 1.1,
      Australia: 1.2,
    }
    const salary = Math.round(baseSalary * (countrySalaryFactor[country] || 1))
    let happinessScore = getRandomInt(1, 5)
    if (happinessScore < 4) {
      happinessScore = getRandomInt(2, 5) // Slightly shifted
    }
    const favoriteEmoji = getRandomElement(emojis)
    const dateJoined = `${getRandomInt(2017, new Date().getFullYear() - 1)}-${getRandomInt(1, 12).toString().padStart(2, "0")}-${getRandomInt(1, 28).toString().padStart(2, "0")}`
    // const lastPurchaseAmount = getRandomInt(0, 1000).toFixed(2)
    // const favoriteColor = getRandomElement(colors)
    const hasPet = getRandomElement([true, false])
    const petType = "" // Simluate empty column
    let numberOfSiblings = getRandomInt(0, 4)
    if (numberOfSiblings > 2) {
      numberOfSiblings = getRandomInt(0, 4) // Slightly shifted
    }
    const favoriteCuisine = getRandomElement(cuisines)
    // Generate tags: random array, sometimes empty, sometimes null
    let tags: string[] | null
    const tagRand = Math.random()
    if (tagRand < 0.2) {
      tags = [] // 20% empty array
    } else if (tagRand < 0.3) {
      tags = null // 10% null
    } else {
      // 70%: 1-4 random tags
      const numTags = getRandomInt(1, 4)
      tags = Array.from({ length: numTags }, () => getRandomElement(tagPool))
      // Remove duplicates
      tags = Array.from(new Set(tags))
    }

    data.push({
      id,
      name,
      age,
      email,
      phoneNumber,
      country,
      city,
      jobTitle,
      salary,
      happinessScore,
      favoriteEmoji,
      dateJoined,
      // lastPurchaseAmount,
      // favoriteColor,
      hasPet,
      petType,
      numberOfSiblings,
      favoriteCuisine,
      tags,
    })
  }
  return { data, headerRow }
}

// jschardet 4 (chardet names) returns many strings that are not WHATWG
// TextDecoder labels. Exact equivalents are mapped; encodings without a
// WHATWG decoder (DOS/EBCDIC codepages, utf-7/32, hz, johab, mac-greek/…)
// fall back to utf-8 below. shortcut: no table-based decoders for those, add
// one if users report mojibake for legacy DOS/EBCDIC files.
const DECODER_LABEL_FIX: Record<string, string> = {
  "utf-8-sig": "utf-8",
  // shortcut: chardet names cp437 (and no TextDecoder label exists for it);
  // windows-1252 also fixes misdetection of tiny windows-1252 buffers
  cp437: "windows-1252",
  big5hkscs: "big5",
  cp874: "windows-874",
  cp932: "shift_jis",
  cp949: "euc-kr",
  euc_kr: "euc-kr",
  "euc-jis-2004": "euc-jp",
  euc_jis_2004: "euc-jp",
  "iso2022-jp-2": "iso-2022-jp",
  "iso2022-jp-2004": "iso-2022-jp",
  "iso2022-jp-ext": "iso-2022-jp",
  iso2022_jp_2: "iso-2022-jp",
  iso2022_jp_2004: "iso-2022-jp",
  iso2022_jp_ext: "iso-2022-jp",
  iso2022_kr: "iso-2022-kr",
  shift_jis_2004: "shift_jis",
  "tis-620": "windows-874",
  "utf-16-be": "utf-16be",
  "utf-16-le": "utf-16le",
  "mac-roman": "macintosh",
  "mac-cyrillic": "x-mac-cyrillic",
}
export function toDecoderLabel(name?: string | null): string {
  const label = DECODER_LABEL_FIX[name?.toLowerCase() ?? ""] ?? name ?? "utf-8"
  try {
    new TextDecoder(label)
    return label
  } catch {
    return "utf-8"
  }
}

export async function readFileToString(file: File): Promise<string> {
  return file.arrayBuffer().then((v) => {
    // @ts-ignore: ts does not know about Buffer coming from next.js polyfill
    const fileEncoding = jschardet.detect(Buffer.from(new Uint8Array(v)))
    console.log("file encoding: ", fileEncoding)
    const enc = new TextDecoder(toDecoderLabel(fileEncoding?.encoding))
    return enc.decode(v)
  })
}

export function hasHeader(data: any[][]): boolean {
  if (data.length < 2) return true

  if (hasDuplicates(data[0])) return false

  const numRowsToCompare = Math.min(5, data.length - 1)

  // Check if value patterns from first row also occur in other rows (probably not header values then)
  for (const [headerIndex, headerValue] of data[0].entries()) {
    if (valueAsStringFormatted(headerValue).length) {
      for (const line of data.slice(1, numRowsToCompare)) {
        const rowValue = line[headerIndex]
        const headerPattern = normalizeString(headerValue)
        const valuePattern = normalizeString(valueAsStringFormatted(rowValue))
        // pattern > 3 equals meaningful pattern, ie. not just alpha numeric
        if (uniq(headerPattern).length > 3 && valuePattern === headerPattern) {
          return false
        }
        if (rowValue === headerValue) {
          return false // If the value is exactly the same, it's likely not a header
        }
      }
    }
  }

  function calculateAverageSimilarity(row: number, numRows: number): number {
    let totalDistance = 0

    // For single column/value comparisons do not exceed this limit to not get screwed by longer string length differences
    // This way 0 distances where values follow the exact same pattern get implicitly more weight
    const MaxDistance = 5
    for (let col = 0; col < data[0].length; col++) {
      let columnDistance = 0

      for (let r = row; r < row + numRows; r++) {
        // Compare distance on *patterns* such that e.g. number rows will have 0 distance, but >0 compared to header
        const distance = stringDistance(
          normalizeString(String(data[row][col])),
          normalizeString(String(data[r + 1][col])),
        )
        columnDistance += Math.min(distance, MaxDistance)
        // console.log(
        //   `Comparing '${data[row][col]}' vs '${data[r + 1][col]}': ${distance}`,
        // )
      }

      columnDistance /= numRows

      // console.log('col', col, 'columnDistance', columnDistance)

      totalDistance += columnDistance
    }

    return totalDistance / data[0].length
  }

  // With exactly 2 rows no second-row similarity can be computed (division by 0 -> NaN -> always false);
  // decide directly: treat first row as header if its value patterns differ from the second row
  if (data.length === 2) {
    return data[0].some(
      (v, i) =>
        normalizeString(valueAsStringFormatted(v)) !==
        normalizeString(valueAsStringFormatted(data[1][i])),
    )
  }

  const averageDistanceFirstRow = calculateAverageSimilarity(
    0,
    numRowsToCompare,
  )

  // console.log("averageDistanceFirstRow", averageDistanceFirstRow)
  // console.log()

  const averageDistanceSecondRow = calculateAverageSimilarity(
    1,
    numRowsToCompare - 1,
  )
  // console.log("averageDistanceSecondRow", averageDistanceSecondRow)
  // console.log()

  // Return true if the distance between rows 2-5 is lower than the distance of the first row to the rest
  return averageDistanceSecondRow < averageDistanceFirstRow
}

/**
 * Levenshtein distance based on https://github.com/gustf/js-levenshtein as TypeScript
 * @param a
 * @param b
 * @returns
 */
function stringDistance(a: string, b: string): number {
  function _min(d0: number, d1: number, d2: number, bx: number, ay: number) {
    return d0 < d1 || d2 < d1
      ? d0 > d2
        ? d2 + 1
        : d0 + 1
      : bx === ay
        ? d1
        : d1 + 1
  }
  if (a === b) {
    return 0
  }

  if (a.length > b.length) {
    const tmp = a
    a = b
    b = tmp
  }

  let la = a.length
  let lb = b.length

  while (la > 0 && a.charCodeAt(la - 1) === b.charCodeAt(lb - 1)) {
    la--
    lb--
  }

  let offset = 0

  while (offset < la && a.charCodeAt(offset) === b.charCodeAt(offset)) {
    offset++
  }

  la -= offset
  lb -= offset

  if (la === 0 || lb < 3) {
    return lb
  }

  let x = 0
  let y
  let d0
  let d1
  let d2
  let d3
  let dd
  let dy
  let ay
  let bx0
  let bx1
  let bx2
  let bx3

  const vector = []

  for (y = 0; y < la; y++) {
    vector.push(y + 1)
    vector.push(a.charCodeAt(offset + y))
  }

  const len = vector.length - 1

  for (; x < lb - 3;) {
    bx0 = b.charCodeAt(offset + (d0 = x))
    bx1 = b.charCodeAt(offset + (d1 = x + 1))
    bx2 = b.charCodeAt(offset + (d2 = x + 2))
    bx3 = b.charCodeAt(offset + (d3 = x + 3))
    dd = x += 4
    for (y = 0; y < len; y += 2) {
      dy = vector[y]
      ay = vector[y + 1]
      d0 = _min(dy, d0, d1, bx0, ay)
      d1 = _min(d0, d1, d2, bx1, ay)
      d2 = _min(d1, d2, d3, bx2, ay)
      dd = _min(d2, d3, dd, bx3, ay)
      vector[y] = dd
      d3 = d2
      d2 = d1
      d1 = d0
      d0 = dy
    }
  }

  for (; x < lb;) {
    bx0 = b.charCodeAt(offset + (d0 = x))
    dd = ++x
    for (y = 0; y < len; y += 2) {
      dy = vector[y]
      vector[y] = dd = _min(dy, d0, dd, bx0, vector[y + 1])
      d0 = dy
    }
  }

  return dd!
}

export function normalizeString(input: string): string {
  return input
    .replace(/[A-Z]+/g, "A") // Replace all uppercase letters with 'A'
    .replace(/[a-z]+/g, "a") // Replace all lowercase letters with 'a'
    .replace(/[0-9]+/g, "0") // Replace all digits with '0'
}

export const saveFile = async (blob: Blob, name: string) => {
  const a = document.createElement("a")
  a.download = name
  a.href = URL.createObjectURL(blob)
  a.addEventListener("click", () => {
    setTimeout(() => URL.revokeObjectURL(a.href), 10 * 1000)
  })
  a.click()
}

/**
 * Simple post processing to allow code snippets without explicit return statement.
 * ... (moved to transformerCode.ts)
 */
export { postProcessCode, compileTransformerCode } from "./transformerCode"

function hasDuplicates(arr: any[]): boolean {
  arr = arr.filter(Boolean)
  return new Set(arr).size !== arr.length
}

export function compileFilterCode(
  code: string,
  sampleRow: any[],
): {
  filter: Function | null
  error: string | null
} {
  let filter = null
  let error = null
  try {
    filter = new Function("row", "rowIndex", "cache", postProcessCode(code))
  } catch (err: any) {
    error = err.toString()
  }

  if (!error && filter) {
    try {
      const result = applyFilterFunction(sampleRow, 0, filter, {})
      if (typeof result !== "boolean") {
        error = "Filter function must return a boolean value"
        filter = null
      }
    } catch (err: any) {
      error = err.toString()
      filter = null
    }
  }

  return {
    filter,
    error,
  }
}

export function generateHeaderRow(
  length: number,
  existing?: string[],
): string[] {
  return Array.from(Array(length).keys()).map(
    (i) =>
      existing && existing[i]
        ? existing[i]
        : "col_" + `${i + 1}`.padStart(2, "0"), // Fill empty headers
  )
}

export async function compressString(
  input: string,
  format: CompressionFormat = "gzip",
): Promise<Response> {
  const encoder = new TextEncoder()
  const uint8Input = encoder.encode(input)

  const compressionStream = new CompressionStream(format)
  const writer = compressionStream.writable.getWriter()
  writer.write(uint8Input)
  writer.close()

  return new Response(compressionStream.readable)
}

export async function decompressString(
  compressedData: ArrayBuffer,
  format: CompressionFormat = "gzip",
): Promise<string> {
  const decompressionStream = new DecompressionStream(format)
  const stream = new Response(compressedData).body!.pipeThrough(
    decompressionStream,
  )
  const decompressedArrayBuffer = await new Response(stream).arrayBuffer()

  const decoder = new TextDecoder()
  return decoder.decode(decompressedArrayBuffer)
}

export async function stringToBase64Gzipped(
  input: string,
  format: CompressionFormat = "gzip",
): Promise<string> {
  const arrayBuffer = await (await compressString(input, format)).arrayBuffer()
  return arrayBufferToBase64(arrayBuffer)
}

export async function base64GzippedToString(
  base64Data: string,
  format: CompressionFormat = "gzip",
): Promise<string> {
  const arrayBuffer = base64ToArrayBuffer(base64Data)
  return await decompressString(arrayBuffer, format)
}

// Helper functions
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ""
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binaryString = atob(base64)
  const byteArray = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    byteArray[i] = binaryString.charCodeAt(i)
  }
  return byteArray.buffer
}

export function tryBase64Decode(str: string): string | null {
  // Quick regex check for valid Base64 characters and length multiple of 4
  const notBase64 = /[^A-Z0-9+/=]/i
  if (!str || str.length % 4 !== 0 || notBase64.test(str)) {
    return null
  }

  try {
    const decoded = fromBase64(str)
    return decoded
  } catch {
    return null
  }
}

function fromBase64(base64: string): string {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new TextDecoder().decode(bytes) // UTF-8 decode
}

export function applyFilterFunction(
  row: any[],
  rowIndex: number,
  filterFunction: Function,
  cache: Record<string, any>,
): boolean {
  try {
    return filterFunction(row, rowIndex, cache)
  } catch (error) {
    console.error("Error applying filter function:", error)
    return false // If the filter function throws an error, we assume the row does not match. Can happen if the function passes validation on first row, but errors on others.
  }
}

export function generateSyntheticFile(data: string, name: string): File {
  const blob = new Blob([data], { type: "text/plain" })
  return new File([blob], name, {
    lastModified: new Date().getTime(),
  })
}

export function getMaxStringLength(input: string[]) {
  if (!input || !input.length) {
    return 0
  }

  const maxChecks = 500
  let maxLength = 0
  const arrayLength = input.length

  if (arrayLength <= maxChecks) {
    for (const str of input) {
      if (str?.length) {
        maxLength = Math.max(maxLength, str.length)
      }
    }
    return maxLength
  } else {
    // Loop over at most _maxChecks_ elements distributed across the array
    const step = Math.ceil(arrayLength / maxChecks)

    for (let i = 0; i < arrayLength; i += step) {
      maxLength = Math.max(maxLength, input[i].length)
    }

    return maxLength
  }
}
/**
 * Helper function to pick array property from json (if not root is already array)
 * Heuristic: Take the top level property with the most entries
 * @param json
 * @returns
 */
export function findArrayProp(json: any): any[] | null {
  if (Array.isArray(json)) {
    return json
  }

  let arrayProp = null
  for (const key in json) {
    if (json.hasOwnProperty(key)) {
      const value = json[key]
      const existingCandidateLength = arrayProp ? json[arrayProp]?.length : 0
      if (Array.isArray(value) && value.length > existingCandidateLength) {
        arrayProp = key
      }
    }
  }

  // console.log("array property used: ", arrayProp)

  return arrayProp ? json[arrayProp] : null
}

/**
 * Toggle item in array, if it exists remove it, otherwise add it
 * Uses deep equality for objects.
 */
export function addOrRemove(arr: any[], item: any): any[] {
  const index = arr.findIndex((i) =>
    typeof i === "object" &&
    typeof item === "object" &&
    i !== null &&
    item !== null
      ? isEqual(i, item)
      : i === item,
  )
  if (index !== -1) {
    return arr.filter((_, idx) => idx !== index)
  }
  return [...arr, item]
}

export function formatBytes(bytes: number, dp = 1): string {
  const thresh = 1000

  if (Math.abs(bytes) < thresh) {
    return bytes + " B"
  }

  const units = ["kB", "MB", "GB", "TB"]
  let u = -1
  const r = 10 ** dp

  do {
    bytes /= thresh
    ++u
  } while (
    Math.round(Math.abs(bytes) * r) / r >= thresh &&
    u < units.length - 1
  )

  return bytes.toFixed(dp) + " " + units[u]
}

/**
 * Clean and shorten a string to be a valid Excel worksheet name.
 * - Max 31 characters
 * - Cannot contain: / \ ? * : [ ]
 * - Removes other special characters except space, _, -, ()
 * - Trims whitespace
 */
export function cleanWorksheetName(name: string): string {
  const MaxLength = 31

  let cleaned = name
    .replace(/[\/\?\*:\[\]]/g, "") // Remove Excel-forbidden chars
    .replace(/[^\w\s\-\(\)_]/g, "") // Remove all except word, space, -, _, ()
    .replace(/\s+/g, " ") // Collapse multiple spaces
    .trim()
  // Truncate to 31 chars
  if (cleaned.length > MaxLength) {
    cleaned = cleaned.slice(0, MaxLength)
  }
  // If empty, use default
  if (!cleaned) {
    cleaned = "Sheet1"
  }
  return cleaned
}

/**
 * Clean and shorten a string to be a valid filename for Windows, macOS, and Linux.
 * - Removes forbidden characters: \\ / : * ? " < > | (Windows), and : (macOS)
 * - Removes other special characters except space, _, -, . ()
 * - Trims whitespace
 * - Max length: 255 bytes (safe for all major OSes)
 */
export function cleanForFileName(name: string): string {
  // Remove forbidden characters for Windows and macOS
  let cleaned = name
    .replace(/[\\/:*?"<>|]/g, "") // Windows forbidden
    .replace(/:/g, "") // macOS forbidden (already included above, but explicit)
    .replace(/[^\w\s\-\.\(\)_]/g, "") // Remove all except word, space, -, _, ., ()
    .replace(/\s+/g, " ") // Collapse multiple spaces
    .trim()
  // Truncate to 255 bytes (not chars)
  const encoder = new TextEncoder()
  while (encoder.encode(cleaned).length > 255) {
    cleaned = cleaned.slice(0, -1)
  }
  if (!cleaned) {
    const now = new Date()
    const yyyy = now.getFullYear()
    const mm = String(now.getMonth() + 1).padStart(2, "0")
    const dd = String(now.getDate()).padStart(2, "0")
    cleaned = `fileglance_export_${yyyy}${mm}${dd}`
  }
  return cleaned
}

const LinkRegex = /^(https?:\/\/)/i

export function isLink(input: string): boolean {
  return typeof input === "string" && LinkRegex.test(input)
}

export function getScrollbarWidth(): number {
  // Creating invisible container
  const outer = document.createElement("div")
  outer.style.visibility = "hidden"
  outer.style.overflow = "scroll" // forcing scrollbar to appear
  document.body.appendChild(outer)

  // Creating inner element and placing it in the container
  const inner = document.createElement("div")
  outer.appendChild(inner)

  // Calculating difference between container's full width and the child width
  const scrollbarWidth = outer.offsetWidth - inner.offsetWidth

  // Removing temporary elements from the DOM
  outer.parentNode!.removeChild(outer)

  return scrollbarWidth
}

export function isNonEmptyArray(v: any): boolean {
  return Array.isArray(v) && v.length > 0
}
export function isEmptyArray(v: any): boolean {
  return Array.isArray(v) && v.length === 0
}

type ValueInfos = {
  /** Position in ValueCountTotals.entries */
  index: number
  valueCountTotal: number
  value: any
  originalValue: any
  preTransformValue: any
}

/**
 * Distinct-value map with object property key semantics: values are told
 * apart by their string form (so 1 and "1" are the same value). Strings are
 * kept in a (null-prototype) object, which V8 handles fastest for freshly
 * deserialized strings; other primitives (numbers, ...) are additionally
 * indexed by value, so they're only converted to a string when first seen,
 * not on every lookup.
 */
class CountMap {
  // Null prototype: cell values like "__proto__"/"constructor" must not
  // resolve via the prototype chain
  private byString: Record<string, ValueInfos> = Object.create(null)
  private byPrimitive = new Map<any, ValueInfos>()

  get(key: any): ValueInfos | undefined {
    if (typeof key === "string") return this.byString[key]
    if (isNonStringPrimitive(key)) {
      let infos = this.byPrimitive.get(key)
      if (infos === undefined) {
        infos = this.byString[String(key)]
        if (infos !== undefined) this.byPrimitive.set(key, infos)
      }
      return infos
    }
    return this.byString[String(key)]
  }

  set(key: any, infos: ValueInfos) {
    this.byString[String(key)] = infos
    if (isNonStringPrimitive(key)) this.byPrimitive.set(key, infos)
  }

  /** Keys in object property order (array-index-like keys ascending, then insertion order) */
  keys(): string[] {
    return Object.keys(this.byString)
  }
}

function isNonStringPrimitive(v: any): boolean {
  const type = typeof v
  return type === "number" || type === "boolean" || type === "bigint"
}

/**
 * Per-column value counts over ALL rows (before filters), plus the value types
 * seen in them. Only depends on the rows (after transformers), so callers can
 * compute it once per data/transformer state and pass it to `countValues` for
 * every filter/search/sort change instead of recounting all rows each time.
 * Never mutated after creation.
 */
export interface ValueCountTotals {
  numColumns: number
  counts: CountMap[]
  types: Set<string>[]
  /** Per column: distinct values in first-seen key order (as Object.entries
   * would list `counts`), with their index used for filtered counting */
  entries: { valueName: string; infos: ValueInfos }[][]
  /** Filter-independent ColumnInfos parts, built on first use (getColumnValuesBases) */
  bases?: ColumnValuesBase[]
}

function addType(types: Set<string>, value: any) {
  if (!isNil(value) && !(value === "")) {
    types.add(value.constructor.name)
  }
}

export function countValueTotals(
  numColumns: number,
  input: any[][],
  originalRows?: any[][],
): ValueCountTotals {
  // Maps instead of objects: cell values like "__proto__"/"constructor" must
  // not resolve via the prototype chain
  const counts: CountMap[] = []
  const types: Set<string>[] = []
  for (let c = 0; c < numColumns; c++) {
    counts.push(new CountMap())
    types.push(new Set())
  }

  const addValue = (
    column: CountMap,
    countValue: any,
    cellValue: any,
    originalRow: any[] | undefined,
    columnIndex: number,
  ) => {
    // Count null / undefined as empty string, will show up all as "empty" category then (assumed to be better UX for the simple facet filtering)
    const key = countValue ?? ""
    // Symbols can't be listed as values (as with object keys before)
    if (typeof key === "symbol") return
    const valueInfos = column.get(key)
    if (valueInfos) {
      valueInfos.valueCountTotal++
    } else {
      column.set(key, {
        index: -1, // Assigned once all values are known
        valueCountTotal: 1,
        value: countValue, // Preserve original value (w/o converting to string)
        originalValue: cellValue, // Need to keep the unflattened value for transformer case
        // For cells a transformer touched, `originalRow[c]` holds the
        // pre-transform cell value (captured at first touch); for untouched
        // cells it's absent, so fall back to the cell value (which is then
        // already pristine). Presence check via `in` so a pristine
        // null/undefined isn't mistaken for "not captured".
        preTransformValue:
          originalRow && columnIndex in originalRow
            ? originalRow[columnIndex]
            : cellValue,
      })
    }
  }

  // Plain index loops: this runs over every cell, so no per-cell allocations/iterators
  for (let r = 0; r < input.length; r++) {
    const row = input[r]
    const originalRow = originalRows?.[r]
    // Do not crash on oversized rows which do not have a header
    const length = row.length < numColumns ? row.length : numColumns
    for (let c = 0; c < length; c++) {
      const value = row[c]
      // Flatten arrays to allow filtering for individual members instead of string representation of array (on first level only)
      if (isNonEmptyArray(value)) {
        for (let i = 0; i < value.length; i++) {
          addValue(counts[c], value[i], value, originalRow, c)
        }
      } else {
        addValue(counts[c], value, value, originalRow, c)
      }
      addType(types[c], value)
    }
  }

  const entries = counts.map((columnCounts) => {
    const columnEntries: { valueName: string; infos: ValueInfos }[] = []
    for (const valueName of columnCounts.keys()) {
      const infos = columnCounts.get(valueName)!
      infos.index = columnEntries.length
      columnEntries.push({ valueName, infos })
    }
    return columnEntries
  })

  return { numColumns, counts, types, entries }
}

/**
 * The parts of a column's ColumnInfos that only depend on all rows (not on
 * filters): its distinct values with `valueCountFiltered` = total. Shared by
 * all unfiltered results and cached with the totals.
 */
export interface ColumnValuesBase {
  values: ColumnValues[]
  valuesMaxLength: number
}

export function getColumnValuesBases(
  totals: ValueCountTotals,
): ColumnValuesBase[] {
  totals.bases ??= totals.entries.map((columnEntries) => {
    const values: ColumnValues[] = []
    for (const { valueName, infos } of columnEntries) {
      values.push({
        valueName,
        valueCountTotal: infos.valueCountTotal,
        valueCountFiltered: infos.valueCountTotal,
        value: infos.value,
        originalValue: infos.originalValue,
        preTransformValue: infos.preTransformValue,
      })
    }
    return {
      values,
      valuesMaxLength: getMaxStringLength(values.map((v) => v.valueName)),
    }
  })
  return totals.bases
}

/** Value counts of the filtered rows, indexed like ColumnValuesBase.values */
export interface FilteredValueCounts {
  /** Per column; null: same as the totals (nothing filtered out) */
  counts: Uint32Array[] | null
  /** Per column: type name if all (filtered) values share it, else "any" */
  columnTypes: string[]
  /** Values that are not in the totals (only if the filtered rows aren't a subset of all rows) */
  extras: { columnIndex: number; value: ColumnValues }[]
}

function columnTypeOf(types: Set<string>): string {
  // When the filtered pass empties a column's type set (e.g. a filter
  // excluded every row of that column), fall back to "any".
  return (types.size === 1 ? types.values().next().value : "any") ?? "any"
}

export function countFilteredValues(
  totals: ValueCountTotals,
  allRowsCount: number,
  inputFiltered: any[][],
): FilteredValueCounts {
  const { numColumns, counts, entries } = totals
  // Filtered rows are a subset of all rows: with the same length they are the
  // same rows (e.g. only sorted), so the totals already are the filtered
  // counts — no second pass needed.
  if (inputFiltered.length === allRowsCount) {
    return {
      counts: null,
      columnTypes: totals.types.map(columnTypeOf),
      extras: [],
    }
  }

  const filteredCounts: Uint32Array[] = []
  const types: Set<string>[] = []
  for (let c = 0; c < numColumns; c++) {
    filteredCounts.push(new Uint32Array(entries[c].length))
    types.push(new Set())
  }
  // Values only present in the filtered rows (not expected as filtered rows
  // are a subset of all rows, but don't lose them if a caller passes others)
  let extraValues: Record<string, ColumnValues>[] | null = null
  const addValue = (c: number, countValue: any, cellValue: any) => {
    const key = countValue ?? ""
    if (typeof key === "symbol") return
    const infos = counts[c].get(key)
    if (infos) {
      filteredCounts[c][infos.index]++
      return
    }
    extraValues ??= filteredCounts.map(() => Object.create(null))
    const extra = extraValues[c][key]
    if (extra) {
      extra.valueCountFiltered++
    } else {
      extraValues[c][key] = {
        valueName: String(key),
        valueCountTotal: 0,
        valueCountFiltered: 1,
        value: countValue,
        originalValue: cellValue,
        preTransformValue: cellValue,
      }
    }
  }
  for (let r = 0; r < inputFiltered.length; r++) {
    const row = inputFiltered[r]
    const length = row.length < numColumns ? row.length : numColumns
    for (let c = 0; c < length; c++) {
      const value = row[c]
      if (isNonEmptyArray(value)) {
        for (let i = 0; i < value.length; i++) addValue(c, value[i], value)
      } else {
        addValue(c, value, value)
      }
      addType(types[c], value)
    }
  }

  const extras: FilteredValueCounts["extras"] = []
  if (extraValues) {
    for (let c = 0; c < numColumns; c++) {
      for (const valueName in (extraValues as Record<string, ColumnValues>[])[
        c
      ]) {
        extras.push({ columnIndex: c, value: extraValues![c][valueName] })
      }
    }
  }
  return {
    counts: filteredCounts,
    columnTypes: types.map(columnTypeOf),
    extras,
  }
}

/**
 * Combines the filter-independent column values with filtered counts into
 * ColumnInfos. Unfiltered columns reuse the base value arrays as they are.
 */
export function assembleColumnInfos(
  headers: string[],
  bases: ColumnValuesBase[],
  filtered: FilteredValueCounts,
): ColumnInfos[] {
  const columnInfos: ColumnInfos[] = []
  for (let columnIndex = 0; columnIndex < bases.length; columnIndex++) {
    const base = bases[columnIndex]
    const counts = filtered.counts?.[columnIndex]
    let columnValues = base.values
    if (counts) {
      columnValues = []
      for (let i = 0; i < base.values.length; i++) {
        const v = base.values[i]
        columnValues.push({
          valueName: v.valueName,
          valueCountTotal: v.valueCountTotal,
          valueCountFiltered: counts[i],
          value: v.value,
          originalValue: v.originalValue,
          preTransformValue: v.preTransformValue,
        })
      }
    }
    let valuesMaxLength = base.valuesMaxLength
    let hasExtras = false
    for (const extra of filtered.extras) {
      if (extra.columnIndex !== columnIndex) continue
      if (!hasExtras) columnValues = columnValues.slice()
      hasExtras = true
      columnValues.push(extra.value)
    }
    if (hasExtras) {
      valuesMaxLength = getMaxStringLength(columnValues.map((v) => v.valueName))
    }
    columnInfos.push({
      columnIndex,
      columnName: headers[columnIndex],
      columnValues,
      valuesMaxLength,
      isEmptyColumn: valuesMaxLength === 0,
      columnType: filtered.columnTypes[columnIndex],
    })
  }
  return columnInfos
}

export function countValues(
  headers: string[],
  input: any[][],
  inputFiltered: any[][],
  originalRows?: any[][],
  /** Totals precomputed by `countValueTotals` over `input` (skips recounting all rows) */
  totals?: ValueCountTotals,
): ColumnInfos[] {
  console.time("countValues")
  if (!totals || totals.numColumns !== headers.length) {
    totals = countValueTotals(headers.length, input, originalRows)
  }
  const columnInfos = assembleColumnInfos(
    headers,
    getColumnValuesBases(totals),
    countFilteredValues(totals, input.length, inputFiltered),
  )
  console.timeEnd("countValues")
  return columnInfos
}

export function findEmptyColumns(data: any[][]): number[] {
  if (data.length === 0) return []

  const numCols = data[0].length // Do not check all rows for performance reasons
  const emptyCols: number[] = []

  for (let col = 0; col < numCols; col++) {
    let isEmpty = true
    for (let row = 0; row < data.length; row++) {
      const value = data[row][col]
      if (value !== "" && value !== null && value !== undefined) {
        isEmpty = false
        break
      }
    }
    if (isEmpty) emptyCols.push(col)
  }

  return emptyCols
}

export interface SearchOptions {
  caseSensitive: boolean
  regex: boolean
}

export const defaultSearchOptions: SearchOptions = {
  caseSensitive: false,
  regex: false,
}

/**
 * Compiles a search term + options into a reusable cell matcher.
 * The matcher is built once per filtering pass (never per cell), so regex
 * compilation and lowercasing of the needle happen a single time.
 * An invalid regex pattern is reported via `error`; callers should then
 * skip search filtering entirely.
 */
export function createSearchMatcher(
  term: string,
  options: SearchOptions,
): { matches: (cell: any) => boolean; error?: string } {
  if (options.regex) {
    let re: RegExp
    try {
      re = new RegExp(term, options.caseSensitive ? "" : "i")
    } catch (err: any) {
      return {
        matches: () => false,
        error: err?.message || "Invalid regular expression",
      }
    }
    return {
      matches: (cell) =>
        re.test(valueAsString(cell)) ||
        (hasDistinctFormatting(cell) && re.test(valueAsStringFormatted(cell))),
    }
  }

  const needle = options.caseSensitive ? term : term.toLowerCase()
  const contains = options.caseSensitive
    ? (s: string) => s.includes(needle)
    : (s: string) => s.toLowerCase().includes(needle)
  // Formatting numbers (Intl) is the most expensive part of searching; it can
  // only produce a match if the needle consists of characters a formatted
  // number can contain at all (digits, separators, sign, ...)
  const needleCanMatchFormattedNumber = isFormattedNumberText(needle)
  return {
    matches: (cell) => {
      if (contains(valueAsString(cell))) return true
      if (typeof cell === "number") {
        return (
          needleCanMatchFormattedNumber &&
          contains(valueAsStringFormatted(cell))
        )
      }
      return cell instanceof Date && contains(valueAsStringFormatted(cell))
    },
  }
}

/** Whether valueAsStringFormatted(v) can differ from valueAsString(v):
 * formatted numbers/dates, and "" for null/undefined (matters for regexes like ^$) */
function hasDistinctFormatting(v: any): boolean {
  return typeof v === "number" || v instanceof Date || v == null
}

let formattedNumberChars: Set<string> | null = null

/** Whether every character of `text` can occur in a number formatted by
 * valueAsStringFormatted (in both letter cases, as the needle may be lowercased) */
function isFormattedNumberText(text: string): boolean {
  if (!formattedNumberChars) {
    const sample =
      defaultNumberFormatter.format(-1234567890.123) +
      defaultNumberFormatter.format(NaN) +
      defaultNumberFormatter.format(Infinity) +
      "0123456789-.,e+NaInfity"
    formattedNumberChars = new Set(sample + sample.toLowerCase())
  }
  for (const char of text) {
    if (!formattedNumberChars.has(char)) return false
  }
  return true
}

/**
 * Parses a search string into an optional column scope and the actual term.
 * "columnName:value" searches only that column; anything else searches all columns.
 */
export function parseSearch(
  search: string,
  displayedHeader: string[],
): { columnIndex: number | null; term: string } {
  const searchSplits = search.split(":")
  const searchColumnIndex = displayedHeader.findIndex(
    (header) => header === searchSplits[0],
  )
  const isColumnSearch = searchSplits.length > 1 && searchColumnIndex > -1
  return isColumnSearch
    ? { columnIndex: searchColumnIndex, term: searchSplits.slice(1).join(":") }
    : { columnIndex: null, term: search }
}

/**
 * Applies a user-provided filter function (`row, rowIndex, cache` => boolean)
 * to rows. Rows erroring in user code count as non-matching. Returns `rows`
 * unchanged if the code cannot be compiled.
 */
export function applyUserFilterFunction(
  rows: any[][],
  sampleRow: any[] | undefined,
  code: string,
) {
  const compilationResult = compileFilterCode(code, sampleRow!)
  const cache = {}
  if (compilationResult.filter && !compilationResult.error) {
    return rows.filter((row, i) =>
      applyFilterFunction(row, i, compilationResult.filter!, cache),
    )
  }
  return rows
}

export function applyFilters(
  displayedData: any[][],
  displayedHeader: string[],
  filters: ColumnFilter[],
  search: string,
  searchOptions: SearchOptions,
  sortSetting: SortSetting | null,
  appliedFilterFunctionCode: string | null,
) {
  console.time("filterAndSorting")

  const filtersFlat = filters.flatMap((f) =>
    f.filterValues.map((fv) => ({ ...fv, columnIndex: f.columnIndex })),
  )
  const [includeFilters, excludeFilters] = partition(
    filtersFlat,
    (fv) => fv.included,
  )
    .map((ff) => groupBy(ff, "columnIndex"))
    .map((fg) =>
      Object.entries(fg).map((oe) => ({
        columnIndex: Number(oe[0]),
        filterValues: oe[1].map((fv) => omit(fv, "columnIndex")),
      })),
    )

  let filteredData = filters.length
    ? displayedData.filter((row) => {
        const isExcluded = excludeFilters.some((filter) =>
          filter.filterValues.some((filterValue) => {
            if (Array.isArray(row[filter.columnIndex])) {
              if (filterValue.value) {
                return row[filter.columnIndex].some(
                  (cellValue: any) =>
                    filterValue.value === valueAsStringSimplified(cellValue),
                )
              } else {
                // "Empty" filter case => Exclude also empty arrays
                return row[filter.columnIndex].length === 0
              }
            } else {
              return (
                filterValue.value ===
                valueAsStringSimplified(row[filter.columnIndex])
              )
            }
          }),
        )

        // Explicit exclusion should have priority when in doubt
        if (isExcluded) {
          return false
        }

        if (includeFilters.length) {
          // For inclusion filter: Apply OR logic within the same column, but AND conjunction across columns
          const isIncluded = includeFilters.every((filter) =>
            filter.filterValues.some((filterValue) => {
              if (Array.isArray(row[filter.columnIndex])) {
                if (filterValue.value) {
                  return row[filter.columnIndex].some(
                    (cellValue: any) =>
                      filterValue.value === valueAsStringSimplified(cellValue),
                  )
                } else {
                  // "Empty" filter case => Include also empty arrays
                  return row[filter.columnIndex].length === 0
                }
              } else {
                return (
                  filterValue.value ===
                  valueAsStringSimplified(row[filter.columnIndex])
                )
              }
            }),
          )

          return isIncluded
        } else {
          // No inclusion filter used => Do not filter any out & display all
          return true
        }
      })
    : displayedData

  if (search.length) {
    const { columnIndex: searchColumnIndex, term: searchValue } = parseSearch(
      search,
      displayedHeader,
    )
    const matcher = createSearchMatcher(searchValue, searchOptions)
    if (!matcher.error) {
      filteredData =
        searchColumnIndex !== null
          ? filteredData.filter((row) =>
              matcher.matches(row[searchColumnIndex]),
            )
          : filteredData.filter((row) =>
              row.some((value) => matcher.matches(value)),
            )
    }
  }

  // Apply sorting before filter function as might impact results
  if (sortSetting) {
    filteredData = orderBy(
      filteredData,
      (e) => e[sortSetting?.columnIndex],
      sortSetting.sortOrder,
    )
  }

  // Apply filter function if set
  if (appliedFilterFunctionCode) {
    filteredData = applyUserFilterFunction(
      filteredData,
      displayedData[0],
      appliedFilterFunctionCode,
    )
  }

  console.timeEnd("filterAndSorting")

  return filteredData
}

export function showAsEmpty(v: any): boolean {
  return v === "" || v === null || v === undefined
}

export interface FilterValue {
  value: string
  included: boolean
}
export interface ColumnFilter {
  columnIndex: number
  filterValues: FilterValue[]
}

// Simple / legacy variant w/o include/exclude differentiation
export interface ColumnFilterSimple {
  columnIndex: number
  includedValues: string[]
}

export interface SortSetting {
  columnIndex: number
  sortOrder: "asc" | "desc"
}

export interface Transformer {
  columnIndex: number
  transformerFunctionCode: string
  asNewColumn?: boolean
  newColumnName?: string
}

/**
 * Position at which `next` was inserted into `prev` to produce `nextNames`
 * (nextNames.length === prev.length + 1), or -1 if `nextNames` is not `prev`
 * with a single column inserted. Elementwise comparison: the sequences must
 * match before and after that position.
 *
 * With duplicate column names the position can be ambiguous; any alignment
 * found is acceptable because every original column then maps onto an
 * equally-named one. Returns prev.length when the insert was at the very end.
 */
export function findColumnInsertPosition(
  prev: string[],
  nextNames: string[],
): number {
  let at = 0
  while (at < prev.length && prev[at] === nextNames[at]) at++
  for (let i = at; i < prev.length; i++) {
    if (prev[i] !== nextNames[i + 1]) return -1
  }
  return at
}

/**
 * Position that was removed from `prev` to produce `nextNames`
 * (nextNames.length === prev.length - 1), or -1 if `nextNames` is not `prev`
 * with a single column removed. Mirrors findColumnInsertPosition.
 */
export function findColumnRemovePosition(
  prev: string[],
  nextNames: string[],
): number {
  let at = 0
  while (at < nextNames.length && prev[at] === nextNames[at]) at++
  for (let i = at; i < nextNames.length; i++) {
    if (nextNames[i] !== prev[i + 1]) return -1
  }
  return at
}
