import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "../../components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select"
import { ChartContainer } from "@/components/ui/chart"
import React, { useMemo, useState, useRef } from "react"
import {
  aggregatePivot,
  buildGroupedBarData,
  sortPivotResult,
  type Aggregation,
  type SortField,
  type SortOrder,
} from "@/stats"
import {
  BarChart as BarIcon,
  LineChart as LineIcon,
  PieChart as PieIcon,
} from "lucide-react"
import {
  ArrowUpNarrowWide,
  ArrowDownNarrowWide,
  Download,
  AlertTriangle,
} from "lucide-react"
import domtoimage from "dom-to-image"
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
} from "recharts"
import { EMPTY_LABEL, getChartColors } from "./DataChart/chartUtils"
import useDarkMode from "@/hooks/useDarkMode"

import { ColumnInfos } from "./ValueInspector"
import {
  saveFile,
  cleanForFileName,
  isNumericColumn as fnIsNumericColumn,
  findColumnInsertPosition,
  findColumnRemovePosition,
} from "../../utils"
import { MenuPopover } from "../../components/ui/Popover"
import { Button } from "../../components/ui/button"

interface PivotChartProps {
  columnInfos: ColumnInfos[]
  data: any[][]
}

const AGGREGATIONS = ["Sum", "Average", "Max", "Min", "Count"] as const
const CHART_TYPES = ["Bar", "Line", "Pie"] as const
const SORT_FIELDS = ["None", "X-Value", "Y-Value"] as const

const ChartElementId = "pivotChartArea"

const MaxGroupsDisplayed = 50

export const PivotChart: React.FC<PivotChartProps> = ({
  columnInfos,
  data,
}) => {
  const dark = useDarkMode()
  const colors = useMemo(() => getChartColors(dark), [dark])
  const exportButtonRef = useRef<HTMLButtonElement>(null)
  const [popoverAnchorElement, setPopoverAnchorElement] =
    useState<HTMLElement | null>(null)
  const numericColumns = useMemo(
    () => columnInfos.filter((c) => fnIsNumericColumn(c)),
    [columnInfos],
  )
  // const noNumericColumns = numericColumns.length === 0

  // Helper to pick a good initial xField value
  function pickInitialXIndex(cols: ColumnInfos[]): number {
    const preferredNames = [
      "country",
      "region",
      "city",
      "state",
      "province",
      "department",
      "category",
      "type",
      "group",
      "sector",
      "year",
      "month",
      "quarter",
      "product",
      "item",
      "sku",
      "customer",
      "user",
      "client",
      "status",
      "stage",
      "sex",
    ]
    for (const name of preferredNames) {
      const found = cols.find((c) => c.columnName.toLowerCase() === name)
      if (found) return found.columnIndex
    }
    const stringCol = cols.find((c) => c.columnType === "String")
    if (stringCol) return stringCol.columnIndex
    return cols[0]?.columnIndex ?? -1
  }

  // Selection is tracked by column INDEX, not name. Renames are display-level
  // only (row proxies keep the original names), so a name-based selection
  // breaks as soon as a column is renamed: the grouped-bar path would look up
  // the renamed name on proxies keyed by original names (empty chart), and the
  // name→index lookups for Line/Pie would crash on a missing entry. Indices
  // survive renames untouched.
  const [xIndex, setXIndex] = useState(() => pickInitialXIndex(columnInfos))
  const [yIndex, setYIndex] = useState(
    () => numericColumns[0]?.columnIndex ?? columnInfos[0]?.columnIndex ?? -1,
  )
  const [aggregation, setAggregation] = useState<Aggregation>("Count")
  const [chartType, setChartType] =
    useState<(typeof CHART_TYPES)[number]>("Bar")
  const [sortField, setSortField] = useState<SortField>("Y-Value")
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc")

  // Resolve the current display names from the selected indices.
  const xField =
    columnInfos.find((ci) => ci.columnIndex === xIndex)?.columnName ?? ""
  const yColumnInfo = columnInfos.find((ci) => ci.columnIndex === yIndex)
  const yField = yColumnInfo?.columnName ?? ""

  // Keep the selection pointing at its column across structural header
  // changes. A transform-as-new-column splices a column in at columnIndex+1
  // (displayedDataWorker getDisplayedHeader), shifting every later column's
  // index by one — the same shift applied to filters/hiddenColumns/sorts in
  // home-page onTransformerAdded. Compare the header-name sequence with the
  // previous render's to find the insert/remove position and move the
  // selection along: renames keep the sequence length and are already handled
  // by tracking indices (they must NOT move the selection), while an
  // insert/remove must. Indices that still don't exist afterwards (new file
  // loaded) re-pick defaults instead of silently charting the wrong column.
  const prevColumnNamesRef = useRef<string[]>([])

  React.useEffect(() => {
    const names = columnInfos.map((ci) => ci.columnName)
    const prev = prevColumnNamesRef.current
    prevColumnNamesRef.current = names

    let x = xIndex
    let y = yIndex
    if (prev.length > 0 && names.length === prev.length + 1) {
      const at = findColumnInsertPosition(prev, names)
      if (at >= 0) {
        if (x >= at) x += 1
        if (y >= at) y += 1
      }
    } else if (prev.length > 0 && names.length === prev.length - 1) {
      const at = findColumnRemovePosition(prev, names)
      if (at >= 0) {
        if (x === at) x = -1
        else if (x > at) x -= 1
        if (y === at) y = -1
        else if (y > at) y -= 1
      }
    }

    if (x < 0 || !columnInfos.some((ci) => ci.columnIndex === x)) {
      x = pickInitialXIndex(columnInfos)
    }
    if (y < 0 || !columnInfos.some((ci) => ci.columnIndex === y)) {
      y = numericColumns[0]?.columnIndex ?? columnInfos[0]?.columnIndex ?? -1
    }
    if (x !== xIndex) setXIndex(x)
    if (y !== yIndex) setYIndex(y)
  }, [columnInfos, numericColumns, xIndex, yIndex])

  const isNumericColumn = !!yColumnInfo && fnIsNumericColumn(yColumnInfo)

  // Prepare chart data
  const { chartData, _groupedYValues } = useMemo(() => {
    if (!xField || !yField) return { chartData: [], _groupedYValues: [] }

    // Grouped bar logic: if Bar chart and yField is not numeric, count per combination.
    // Access rows by column INDEX — the proxies are keyed by ORIGINAL header
    // names, so name-based access breaks for renamed columns.
    if (chartType === "Bar" && !isNumericColumn) {
      const { chartData, groupedYValues } = buildGroupedBarData(
        data,
        (row) => row[xIndex],
        (row) => row[yIndex],
        xField,
      )
      // Y series is frequency-ordered (largest first) so the renderer's slice to
      // MaxGroupsDisplayed keeps the most frequent series. For sort-by-Y-Value,
      // sort by the first (most frequent) series key.
      const firstYKey =
        groupedYValues.length > 0 ? String(groupedYValues[0]) : undefined
      const result = sortPivotResult(
        chartData,
        sortField,
        sortOrder,
        xField,
        yField,
        firstYKey,
      )
      return { chartData: result, _groupedYValues: groupedYValues }
    } else {
      const { chartData: aggData } = aggregatePivot(
        data,
        xIndex,
        yIndex,
        xField,
        yField,
        aggregation,
      )
      const result = sortPivotResult(
        aggData,
        sortField,
        sortOrder,
        xField,
        yField,
      )
      return { chartData: result }
    }
  }, [
    xIndex,
    yIndex,
    xField,
    yField,
    chartType,
    isNumericColumn,
    sortField,
    data,
    sortOrder,
    aggregation,
    columnInfos,
  ])

  const pieData = useMemo(() => {
    if (!xField || !yField) return []
    return chartData.map((d) => ({ name: d[xField], value: d[yField] }))
  }, [chartData, xField, yField])

  const chartConfig = useMemo(() => {
    return Object.fromEntries(
      pieData.map((d, i) => [
        d.name,
        {
          label: d.name,
          color: colors.series[i % colors.series.length],
        },
      ]),
    )
  }, [pieData, colors])

  const chartTitle = `${aggregation} of ${yField} by ${xField}`

  const handleExport = async (type: "png" | "svg") => {
    const chartNode = document.getElementById(ChartElementId)
    if (!chartNode) return
    try {
      if (type === "png") {
        const dataUrl = await domtoimage.toPng(chartNode)
        if (typeof dataUrl === "string") {
          const blob = await (await fetch(dataUrl)).blob()
          const fileName = cleanForFileName(chartTitle) + ".png"
          await saveFile(blob, fileName)
        }
      } else if (type === "svg") {
        // XMLSerializer for SVG export reduced much smaller (6kb vs 1.5 MB) results than domtoimage, however, e.g. does not embedd font, thus results are not the same as what is rendered in browser
        const chartSVG = chartNode.querySelector("svg")
        if (chartSVG) {
          const svgURL = new XMLSerializer().serializeToString(chartSVG)
          const svgBlob = new Blob([svgURL], {
            type: "image/svg+xml;charset=utf-8",
          })
          const fileName = cleanForFileName(chartTitle) + ".svg"
          await saveFile(svgBlob, fileName)
        }
      }
    } catch (err) {
      alert("Failed to export chart: " + err)
    }
  }

  const exportPopoverEntries = [
    [
      {
        text: "Export as PNG",
        icon: <Download className="size-5" />,
        onSelect: () => handleExport("png"),
      },
      {
        text: "Export as SVG",
        icon: <Download className="size-5" />,
        onSelect: () => handleExport("svg"),
      },
    ],
  ]

  const yAxisIsNonNumeric = yColumnInfo && !fnIsNumericColumn(yColumnInfo)

  return (
    <Card className="flex flex-row gap-0 py-0 overflow-hidden">
      {/* Left controls column */}
      <CardContent className="min-w-80 max-w-80 p-4 bg-gray-100 border-r border-gray-300 flex flex-col gap-4">
        <CardHeader className="flex justify-center items-center">
          <CardTitle>Chart Settings</CardTitle>
        </CardHeader>
        <div className="flex flex-col gap-4">
          <div>
            <Label className="font-medium text-xs mb-1">X-Axis Field</Label>
            <Select
              value={xField}
              onValueChange={(newName) => {
                const ci = columnInfos.find((c) => c.columnName === newName)
                if (ci) setXIndex(ci.columnIndex)
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder="X-Axis Field" />
              </SelectTrigger>
              <SelectContent>
                {columnInfos
                  .filter((ci) => ci.columnValues.length > 1)
                  .map((col) => (
                    <SelectItem key={col.columnName} value={col.columnName}>
                      {col.columnName}{" "}
                      <span className="text-gray-500 text-xs">
                        ({col.columnType})
                      </span>
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="font-medium text-xs mb-1">Y-Axis Field</Label>
            <Select
              value={yField}
              onValueChange={(newVal) => {
                const ci = columnInfos.find((c) => c.columnName === newVal)
                if (!ci) return
                if (!fnIsNumericColumn(ci)) {
                  setAggregation("Count")
                }
                setYIndex(ci.columnIndex)
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Y-Axis Field" />
              </SelectTrigger>
              <SelectContent>
                {columnInfos.map((col) => (
                  <SelectItem key={col.columnName} value={col.columnName}>
                    {col.columnName}{" "}
                    <span className="text-gray-500 text-xs">
                      ({col.columnType})
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {yColumnInfo?.columnType === "BigInt" && (
              <div className="flex items-start gap-2 mt-2 p-2 bg-yellow-50 border border-yellow-200 rounded text-xs text-yellow-800">
                <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                <span>
                  BigInt is not fully supported and will be downcast to Number
                </span>
              </div>
            )}
          </div>
          <div>
            <Label className="font-medium text-xs mb-1">
              Aggregation Method
            </Label>
            <Select
              value={aggregation}
              onValueChange={(val) => setAggregation(val as Aggregation)}
              disabled={yAxisIsNonNumeric}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Aggregation" />
              </SelectTrigger>
              <SelectContent>
                {AGGREGATIONS.map((agg) => (
                  <SelectItem key={agg} value={agg}>
                    {agg}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="font-medium text-xs mb-1">Chart Type</Label>
            <Select
              value={chartType}
              onValueChange={(val) =>
                setChartType(val as (typeof CHART_TYPES)[number])
              }
              disabled={yAxisIsNonNumeric}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Chart Type" />
              </SelectTrigger>
              <SelectContent>
                {CHART_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    <span className="flex items-center gap-2">
                      {type === "Bar" && <BarIcon size={20} />}
                      {type === "Line" && <LineIcon size={20} />}
                      {type === "Pie" && <PieIcon size={20} />}
                      <span>{type}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="w-full">
            <Label className="font-medium text-xs mb-1">Sort Settings</Label>
            <div className="flex flex-row gap-2">
              <Select
                value={sortField}
                onValueChange={(val) => setSortField(val as SortField)}
              >
                <SelectTrigger className="w-1/2">
                  <SelectValue placeholder="Sort Field" />
                </SelectTrigger>
                <SelectContent>
                  {SORT_FIELDS.map((field) => {
                    let label = field
                    if (field === "X-Value") label += ` (${xField})`
                    if (field === "Y-Value") label += ` (${yField})`
                    return (
                      <SelectItem key={field} value={field}>
                        {label}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
              <Select
                value={sortOrder}
                onValueChange={(val) => setSortOrder(val as SortOrder)}
                disabled={sortField === "None"}
              >
                <SelectTrigger className="w-1/2">
                  <SelectValue placeholder="Sort Order" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="asc">
                    <span className="flex items-center gap-2">
                      <ArrowUpNarrowWide size={20} />
                      <span>Ascending</span>
                    </span>
                  </SelectItem>
                  <SelectItem value="desc">
                    <span className="flex items-center gap-2">
                      <ArrowDownNarrowWide size={20} />
                      <span>Descending</span>
                    </span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </CardContent>
      {/* Right chart area */}
      <CardContent className="flex-1 flex flex-col items-center justify-center px-2 relative">
        <div className="absolute top-2 right-2 z-10">
          <Button
            ref={exportButtonRef}
            variant="ghost"
            size="sm"
            title="Download chart"
            disabled={!xField || !yField}
            onPointerDown={() =>
              setPopoverAnchorElement(exportButtonRef.current)
            }
          >
            <Download className="size-5 mr-2" />
            Download chart
          </Button>
          <MenuPopover
            id="exportChartPopover"
            menuItems={exportPopoverEntries}
            open={Boolean(popoverAnchorElement)}
            anchorEl={popoverAnchorElement}
            onClose={() => setPopoverAnchorElement(null)}
            onSelect={() => setPopoverAnchorElement(null)}
            anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
          />
        </div>

        <div className="w-full text-center my-4">
          <span className="text-xl">{chartTitle}</span>
        </div>
        {columnInfos.length < 2 ? (
          <div className="w-full h-full flex flex-col items-center justify-center text-center text-gray-500">
            <div className="text-lg font-semibold mb-2">
              Not enough columns found
            </div>
            <div className="max-w-md">
              At least two columns is required to render a chart.
            </div>
          </div>
        ) : (
          <div id={ChartElementId} className="w-full">
            <ChartContainer config={chartConfig} className="w-full">
              {chartType === "Bar" ? (
                // Grouped bar chart if yField is not numeric
                !isNumericColumn ? (
                  (() => {
                    return (
                      <BarChart
                        data={chartData}
                        margin={{ top: 16, right: 16, left: 16, bottom: 16 }}
                      >
                        <XAxis dataKey={xField} />
                        <YAxis />
                        <Tooltip
                          cursor={false}
                          formatter={(value: any, name: any) => [value, name]}
                        />
                        {/* One <Bar> per yField value */}
                        {_groupedYValues!
                          .slice(0, MaxGroupsDisplayed)
                          .map((yVal: any, i: number) => {
                            // const hasData = chartData.find(cd => cd.some(d => d[xField] === ))
                            return (
                              <Bar
                                key={String(yVal)}
                                dataKey={String(yVal)}
                                name={String(yVal)}
                                // hide={}
                                fill={colors.series[i % colors.series.length]}
                              />
                            )
                          })}
                      </BarChart>
                    )
                  })()
                ) : (
                  <BarChart
                    data={chartData}
                    margin={{ top: 16, right: 16, left: 16, bottom: 16 }}
                  >
                    <XAxis dataKey={xField} />
                    <YAxis />
                    <Tooltip
                      cursor={false}
                      formatter={(value: any) => [
                        value.toLocaleString(undefined, {
                          maximumFractionDigits: 2,
                        }),
                        `${aggregation} of ${yField}`,
                      ]}
                    />
                    {/* <Legend formatter={() => `${aggregation} of ${yField}`} /> */}
                    <Bar dataKey={yField}>
                      {chartData.map((entry, i) => (
                        <Cell
                          key={`cell-${i}`}
                          fill={colors.series[i % colors.series.length]}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                )
              ) : chartType === "Line" ? (
                <LineChart
                  data={chartData}
                  margin={{ top: 16, right: 24, left: 16, bottom: 16 }}
                >
                  <XAxis dataKey={xField} />
                  <YAxis />
                  <Tooltip
                    cursor={false}
                    formatter={(value: any) => [
                      value.toLocaleString(undefined, {
                        maximumFractionDigits: 2,
                      }),
                      `${aggregation} of ${yField}`,
                    ]}
                  />
                  {/* <Legend formatter={() => `${aggregation} of ${yField}`} /> */}
                  <Line
                    type="monotone"
                    dataKey={yField}
                    stroke={colors.series[0]}
                    strokeWidth={3}
                    dot
                  />
                </LineChart>
              ) : chartType === "Pie" ? (
                <PieChart>
                  <Pie
                    data={pieData}
                    dataKey="value"
                    nameKey="name"
                    outerRadius={"75%"}
                    labelLine={(props: any) => {
                      // TODO: Duplicate code froM CategoryColumnChart
                      const { index, points } = props
                      if (points && points.length === 2) {
                        const color =
                          colors.series[index % colors.series.length]
                        const [start, end] = points
                        const dx = end.x - start.x
                        const dy = end.y - start.y
                        const shorten = 8
                        const length = Math.sqrt(dx * dx + dy * dy)
                        const ratio = (length - shorten) / length
                        const shortEnd = {
                          x: start.x + dx * ratio,
                          y: start.y + dy * ratio,
                        }
                        return (
                          <path
                            d={`M${start.x},${start.y}L${shortEnd.x},${shortEnd.y}`}
                            stroke={color}
                            fill="none"
                          />
                        )
                      }
                      return <g style={{ display: "none" }} />
                    }}
                    label={(props: any) => {
                      // TODO: Duplicate code froM CategoryColumnChart
                      const { name, index, cx, cy, midAngle, outerRadius } =
                        props
                      const RADIAN = Math.PI / 180
                      const radius = outerRadius + 18
                      const x = cx + radius * Math.cos(-midAngle * RADIAN)
                      const y = cy + radius * Math.sin(-midAngle * RADIAN)
                      const color = colors.labels[index % colors.labels.length]
                      return (
                        <text
                          x={x}
                          y={y}
                          textAnchor={x > cx ? "start" : "end"}
                          dominantBaseline="central"
                          style={{ fill: color }}
                        >
                          {name || EMPTY_LABEL}
                        </text>
                      )
                    }}
                  >
                    {pieData.map((entry, i) => (
                      <Cell
                        key={`cell-${i}`}
                        fill={colors.series[i % colors.series.length]}
                      />
                    ))}
                  </Pie>
                  <Tooltip cursor={false} />
                </PieChart>
              ) : (
                <div />
              )}
            </ChartContainer>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
