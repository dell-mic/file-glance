"use client"
import React from "react"
import { Button } from "@/components/ui/button"
import { postProcessCode, renderValuePreview, saveFile } from "@/utils"
import { Download } from "lucide-react"
import { ClipboardDocumentCheckIcon } from "@heroicons/react/24/outline"
import { PlayIcon } from "@heroicons/react/20/solid"
import { SparklesIcon } from "@heroicons/react/20/solid"
import { aiManager } from "@/ai/aiManager"
import Split from "react-split"
import "./FreeQuery.css"
import { toast } from "@/hooks/use-toast"
import CodeEditor from "@/components/ui/CodeEditor"
import AiCodeRow from "@/app/components/AiCodeRow"
import {
  buildFreeQueryMessages,
  type FreeQueryAiContext,
} from "@/ai/freeQueryPrompt"
import { formatColumnForPrompt } from "@/ai/transformerPrompt"
import { formatSampleRow } from "@/ai/filterPrompt"
import MonacoEditor from "@/components/ui/MonacoEditor"
import { defineThemes, getEditorTheme } from "@/components/ui/monacoThemes"
import useDarkMode from "@/hooks/useDarkMode"
import type { ColumnInfos } from "@/app/components/ValueInspector"
import { clipboardAvailable, clipboardUnavailableHint } from "@/constants"

interface FreeQueryProps {
  data: any[][]
  headerRow: string[]
  columnInfos?: ColumnInfos[]
}

// Variables available in the query function body, for autocomplete
const freeQueryParamsLib = {
  uri: "ts:fileglance/freequery-params.d.ts",
  content: `declare var data: any[][]
declare var headers: string[]
`,
}

export function FreeQuery({ data, headerRow, columnInfos }: FreeQueryProps) {
  const dark = useDarkMode()
  const [query, setQuery] = React.useState<string>("")
  const [output, setOutput] = React.useState<string>("")
  const [outputType, setOutputType] = React.useState<string>("")
  // Context for on-device AI query generation, capped in size
  const aiContext = React.useMemo<FreeQueryAiContext>(() => {
    const maxColumns = 40
    if (headerRow.length > maxColumns) {
      console.warn(
        `[AI] Free query context capped: file has ${headerRow.length} columns, using first ${maxColumns}`,
      )
    }
    return {
      columns: headerRow
        .slice(0, maxColumns)
        .map((name, i) =>
          formatColumnForPrompt(name, columnInfos?.[i]?.columnType),
        ),
      sampleRow: formatSampleRow(data[0] ?? [], headerRow),
    }
  }, [headerRow, columnInfos, data])
  // The code that produced the last run error, for "Fix with AI"
  const [runError, setRunError] = React.useState<{
    code: string
    error: string
  } | null>(null)
  const [aiGenerating, setAiGenerating] = React.useState(false)
  // "Fix with AI" lives right next to the error output, not in the AI
  // prompt row — see AiCodeRow.fixTriggerRef
  const freeQueryAiFixTrigger = React.useRef<(() => void) | null>(null)

  // Start loading the (large) Monaco chunk in the background so the first
  // query result doesn't have to wait for the download.
  React.useEffect(() => {
    import("@/components/ui/MonacoEditorLocal")
  }, [])

  const handleRun = () => runQuery(query)

  // Runs the given code; returns the error message on failure so AiCodeRow
  // can auto-fix it. Shared with the AI row so generated code runs and shows
  // its output (or error) immediately after generation.
  const runQuery = (raw: string): string | null => {
    try {
      const code = postProcessCode(raw)
      // Create a function from the query string
      const queryFn = new Function("data", "headers", code)
      const result = queryFn(data, headerRow)
      if (result === undefined) {
        throw new Error(
          "Query returned undefined — did you forget a return statement?",
        )
      }
      const resultType = typeof result

      setOutput(
        resultType === "string"
          ? result
          : JSON.stringify(
              result,
              (_k, v) => (typeof v === "bigint" ? v.toString() : v),
              2,
            ),
      )
      setOutputType(resultType)
      setRunError(null)
    } catch (error: any) {
      const message = error.message || String(error)
      setOutput(`Error: ${message}`)
      setOutputType("error")
      setRunError({ code: raw, error: message })
      return message
    }
    return null
  }

  const noActualOutput = !output || outputType === "error"
  return (
    <div className="w-full h-full px-1 rounded-xl border border-gray-200 shadow-sm">
      {/* Top action bar */}
      <div className="flex flex-row items-center justify-end">
        <Button
          variant="ghost"
          size="icon"
          title={
            clipboardAvailable ? "Copy to clipboard" : clipboardUnavailableHint
          }
          disabled={noActualOutput || !clipboardAvailable}
          onClick={() => {
            if (!output) return
            navigator.clipboard.writeText(output)
            toast({
              title: "Output copied to clipboard",
              variant: "success",
            })
          }}
        >
          <ClipboardDocumentCheckIcon className="w-5 h-5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          title="Download output"
          disabled={noActualOutput}
          onClick={() => {
            if (!output) return
            let blob, filename
            if (outputType === "object") {
              blob = new Blob([output], { type: "application/json" })
              filename = "output.json"
            } else {
              blob = new Blob([output], { type: "text/plain" })
              filename = "output.txt"
            }
            saveFile(blob, filename)
            toast({
              title: "File downloaded",
              variant: "success",
            })
          }}
        >
          <Download className="w-5 h-5" />
        </Button>
        <Button
          variant="ghost"
          onClick={handleRun}
          disabled={!query || aiGenerating}
          size="sm"
          title="Run Query (Ctrl/Cmd + Enter)"
        >
          <PlayIcon className="w-5 h-5 mr-1" />
          Run Query
        </Button>
      </div>
      {/* Split panels */}
      <Split
        className="flex gap-1 h-full"
        sizes={[33, 77]}
        gutterSize={2}
        minSize={240}
      >
        <div className="flex flex-col min-w-0 px-1">
          <span className="text-sm font-medium">Query Code</span>
          <div className="flex-1 flex flex-col min-h-0 relative overflow-hidden">
            <pre
              data-testid={`queryCodeHints`}
              className="w-full font-mono text-sm p-[5px] whitespace-pre-wrap"
            >
              {"(data: any[][], headers: string[]) =>"}
            </pre>
            <AiCodeRow
              idPrefix="freeQueryAi"
              placeholder="Describe the query for AI…"
              buildMessages={(instruction, previous) =>
                buildFreeQueryMessages(aiContext, instruction, previous)
              }
              onCodeChange={setQuery}
              onGeneratingChange={setAiGenerating}
              runCode={runQuery}
              fix={outputType === "error" && runError ? runError : null}
              fixTriggerRef={freeQueryAiFixTrigger}
            />
            <CodeEditor
              data-testid={`queryCodeInput`}
              fillContainer
              className="flex-1 min-h-0 w-full font-mono text-sm border border-gray-200 rounded-md"
              contentPadding={16}
              value={query}
              onValueChange={setQuery}
              placeholder={`// Example:\nreturn data.filter(row => row["${headerRow[0]}"] === ${renderValuePreview(data[0]?.[0])})`}
              onRunShortcut={handleRun}
              localStorageHistoryKey="freeQueryCodeHistory"
              path="inmemory://model/freeQuery.js"
              extraLib={freeQueryParamsLib}
            />
          </div>
        </div>
        <div className="flex flex-col min-w-0 h-full px-1">
          <span className="text-sm font-medium">Output</span>
          {output ? (
            outputType === "error" ? (
              <div className="flex-1 flex flex-col items-center justify-center">
                <span className="text-red-500 pb-2 text-center font-mono">
                  {output}
                </span>
                {aiManager.isSupported() && runError && (
                  <Button
                    data-testid="freeQueryAiFix"
                    variant="ghost"
                    size="sm"
                    onPointerDown={() => freeQueryAiFixTrigger.current?.()}
                  >
                    <SparklesIcon className="w-4 h-4 mr-1" />
                    Fix with AI
                  </Button>
                )}
              </div>
            ) : (
              <MonacoEditor
                width="100%"
                className="flex-1 font-mono text-sm"
                wrapperProps={{ "data-testid": "queryOutput" }}
                // An explicit theme is required: without one this editor would
                // reset monaco's global theme (light) on first Run Query
                theme={getEditorTheme(false, dark)}
                beforeMount={defineThemes}
                language={outputType === "object" ? "json" : "text"}
                value={output}
                options={{
                  readOnly: true,
                  minimap: { enabled: false },
                  lineNumbers: "off",
                  fontFamily: "monospace",
                  renderLineHighlight: "none",
                  overviewRulerLanes: 0,
                  hideCursorInOverviewRuler: true,
                  glyphMargin: false,
                  renderValidationDecorations: "off",
                  contextmenu: false,
                  padding: { top: 8, bottom: 8 },
                }}
              />
            )
          ) : (
            <div className="flex-1 flex items-center justify-center">
              <span className="text-gray-400 pb-8 text-center select-none">
                Enter a query code and hit <b>Run Query</b> to see output here.
              </span>
            </div>
          )}
        </div>
      </Split>
    </div>
  )
}
