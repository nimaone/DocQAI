import { Fragment, useMemo, type ReactNode } from "react"
import { cn } from "@/lib/utils"

/**
 * A dependency-free Markdown renderer for chat answers.
 *
 * It intentionally implements only the subset that matters for LLM output
 * (headings, lists, tables, code fences, quotes, emphasis, links) and builds
 * React nodes instead of HTML strings, so model output can never inject markup.
 */

type Block =
  | { type: "p"; lines: string[] }
  | { type: "h"; level: number; text: string }
  | { type: "code"; lang: string; code: string }
  | { type: "list"; ordered: boolean; start: number; items: string[] }
  | { type: "quote"; lines: string[] }
  | { type: "hr" }
  | { type: "table"; header: string[]; rows: string[][] }

const FENCE = /^\s*```(\S*)\s*$/
const HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/
const HEADING = /^(#{1,6})\s+(.*)$/
const QUOTE = /^\s*>\s?(.*)$/
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/

// Citations the RAG prompt asks the model to write: [منبع ۱], [منبع1],
// [Source 3] — and a bare [2]. Persian and Arabic-Indic digits both occur.
// It must stay ahead of the generic link alternative, which needs a "(".
const CITATION_SOURCE =
  '\\[(?:منبع|Source)?\\s*[0-9\\u06F0-\\u06F9\\u0660-\\u0669]+\\]'
const INLINE_SOURCE =
  '(`[^`\\n]+`|\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__|\\*[^*\\n]+\\*|_[^_\\n]+_|~~[^~\\n]+~~|' + CITATION_SOURCE + '|\\[[^\\]\\n]+\\]\\([^)\\s]+\\))'

/** Persian/Arabic-Indic digits of a citation marker become the source index. */
function citationNumber(token: string): number {
  const digits = token
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
  const n = parseInt(digits.replace(/[^\d]/g, ""), 10)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function isTableStart(lines: string[], i: number) {
  const head = lines[i]
  const sep = lines[i + 1]
  if (!head || !sep) return false
  if (!head.includes("|")) return false
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(sep)
}

function splitRow(line: string) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim())
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n")
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) {
      i++
      continue
    }

    const fence = FENCE.exec(line)
    if (fence) {
      const lang = fence[1] || ""
      const buffer: string[] = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        buffer.push(lines[i])
        i++
      }
      i++ // consume the closing fence (or move past the end while streaming)
      blocks.push({ type: "code", lang, code: buffer.join("\n") })
      continue
    }

    if (HR.test(line)) {
      blocks.push({ type: "hr" })
      i++
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ type: "h", level: heading[1].length, text: heading[2] })
      i++
      continue
    }

    if (isTableStart(lines, i)) {
      const header = splitRow(lines[i])
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitRow(lines[i]))
        i++
      }
      blocks.push({ type: "table", header, rows })
      continue
    }

    if (QUOTE.test(line)) {
      const buffer: string[] = []
      while (i < lines.length && QUOTE.test(lines[i])) {
        buffer.push(QUOTE.exec(lines[i])![1])
        i++
      }
      blocks.push({ type: "quote", lines: buffer })
      continue
    }

    const list = LIST_ITEM.exec(line)
    if (list) {
      const ordered = /\d/.test(list[2])
      const indent = list[1].length
      const start = ordered ? parseInt(list[2], 10) || 1 : 1
      const items: string[] = []
      while (i < lines.length) {
        const item = LIST_ITEM.exec(lines[i])
        if (!item) break
        if (/\d/.test(item[2]) !== ordered || item[1].length !== indent) break
        items.push(item[3])
        i++
      }
      blocks.push({ type: "list", ordered, start, items })
      continue
    }

    const paragraph: string[] = []
    while (i < lines.length) {
      const current = lines[i]
      if (!current.trim()) break
      if (
        FENCE.test(current) ||
        HR.test(current) ||
        HEADING.test(current) ||
        QUOTE.test(current) ||
        LIST_ITEM.test(current) ||
        isTableStart(lines, i)
      ) {
        break
      }
      paragraph.push(current)
      i++
    }
    blocks.push({ type: "p", lines: paragraph })
  }

  return blocks
}

function renderInline(
  text: string,
  keyPrefix = "i",
  onCitation?: (n: number) => void,
): ReactNode[] {
  const re = new RegExp(INLINE_SOURCE, "g")
  const nodes: ReactNode[] = []
  let last = 0
  let match: RegExpExecArray | null
  let index = 0

  while ((match = re.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    const token = match[0]
    const key = `${keyPrefix}${index++}`

    if (token.startsWith("`")) {
      nodes.push(
        <code
          key={key}
          dir="auto"
          className="rounded bg-background/80 px-1.5 py-0.5 font-mono text-[0.85em] text-foreground ring-1 ring-border"
        >
          {token.slice(1, -1)}
        </code>,
      )
    } else if (/^\[(?:منبع|Source)?\s*[0-9\u06F0-\u06F9\u0660-\u0669]+\]$/.test(token)) {
      // A citation marker: clickable when the chat knows where to jump,
      // plain text otherwise (e.g. the viewer or a copy of the text).
      const n = citationNumber(token)
      if (onCitation && n > 0) {
        nodes.push(
          <button
            key={key}
            type="button"
            onClick={() => onCitation(n)}
            title={token}
            className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/10 px-1 align-middle text-[11px] font-medium text-primary ring-1 ring-primary/30 transition-colors hover:bg-primary/20"
          >
            {n}
          </button>,
        )
      } else {
        nodes.push(token)
      }
    } else if (token.startsWith("**") || token.startsWith("__")) {
      nodes.push(
        <strong key={key} className="font-semibold">
          {renderInline(token.slice(2, -2), `${key}-`, onCitation)}
        </strong>,
      )
    } else if (token.startsWith("~~")) {
      nodes.push(
        <s key={key} className="opacity-70">
          {renderInline(token.slice(2, -2), `${key}-`, onCitation)}
        </s>,
      )
    } else if (token.startsWith("*") || token.startsWith("_")) {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), `${key}-`, onCitation)}</em>)
    } else {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token)
      if (link && /^https?:\/\//i.test(link[2])) {
        nodes.push(
          <a
            key={key}
            href={link[2]}
            target="_blank"
            rel="noreferrer noopener"
            className="break-all text-primary underline underline-offset-4 hover:opacity-80"
          >
            {link[1]}
          </a>,
        )
      } else {
        nodes.push(token)
      }
    }

    last = match.index + token.length
  }

  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

interface MarkdownTextProps {
  text: string
  className?: string
  /** Citation markers ([منبع ۳] / [Source 3]) call this with the 1-based
   *  source number; without it they render as plain text. */
  onCitation?: (n: number) => void
}

export function MarkdownText({ text, className, onCitation }: MarkdownTextProps) {
  const blocks = useMemo(() => parseBlocks(text), [text])

  return (
    <div dir="auto" className={cn("space-y-2.5 text-sm leading-7", className)}>
      {blocks.map((block, index) => {
        switch (block.type) {
          case "p":
            return (
              <p key={index} className="whitespace-pre-wrap">
                {renderInline(block.lines.join("\n"), "i", onCitation)}
              </p>
            )

          case "h":
            return (
              <p
                key={index}
                className={cn(
                  "font-semibold text-foreground",
                  block.level <= 2 ? "text-base" : "text-sm",
                )}
              >
                {renderInline(block.text, `h${index}-`, onCitation)}
              </p>
            )

          case "code":
            return (
              <div key={index} className="overflow-hidden rounded-md border border-border">
                {block.lang && (
                  <div className="border-b border-border bg-muted/60 px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    {block.lang}
                  </div>
                )}
                <pre dir="auto" className="overflow-x-auto bg-background/70 p-3 text-xs leading-6">
                  <code>{block.code}</code>
                </pre>
              </div>
            )

          case "list":
            return block.ordered ? (
              <ol key={index} start={block.start} className="list-decimal space-y-1 ps-5">
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>{renderInline(item, `o${itemIndex}-`, onCitation)}</li>
                ))}
              </ol>
            ) : (
              <ul key={index} className="list-disc space-y-1 ps-5">
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>{renderInline(item, `u${itemIndex}-`, onCitation)}</li>
                ))}
              </ul>
            )

          case "quote":
            return (
              <blockquote
                key={index}
                className="border-s-2 border-border ps-3 text-muted-foreground"
              >
                {renderInline(block.lines.join("\n"), `q${index}-`, onCitation)}
              </blockquote>
            )

          case "hr":
            return <hr key={index} className="border-border" />

          case "table":
            return (
              <div key={index} className="overflow-x-auto rounded-md border border-border">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="bg-muted/60">
                      {block.header.map((cell, cellIndex) => (
                        <th
                          key={cellIndex}
                          className="border-b border-border px-3 py-1.5 text-start font-medium text-foreground"
                        >
                          {renderInline(cell, `h${cellIndex}-`, onCitation)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rowIndex) => (
                      <tr key={rowIndex}>
                        {row.map((cell, cellIndex) => (
                          <td
                            key={cellIndex}
                            className="border-b border-border px-3 py-1.5 align-top last:border-0"
                          >
                            {renderInline(cell, `r${rowIndex}c${cellIndex}-`, onCitation)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )

          default:
            return <Fragment key={index} />
        }
      })}
    </div>
  )
}
