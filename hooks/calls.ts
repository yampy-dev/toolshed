import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { CallStatus, ShedCall } from '../types'
import { fitDiff } from './common'
import { recordTouch } from './files'
import { summarize } from './labels'

// The call record: every tool call, before and after it runs.
//
// This module owns `calls`: it's the one writer, and others read through
// `readCalls`. (The loader also refuses, observed, `read` or `update` on an
// atom made in another file.) It's also the translation layer: a tool's raw result
// (whatever shape that tool returns) becomes a ShedCall here, with a preview,
// folded output or a diff, so nothing downstream reads a tool's own shapes.

/** A tool call's diff, as stored and drawn: by lines, total characters (like
 *  `MAX_FULL_CHARS` for output) and per-line length (a minified file can be
 *  one megabyte-long line). */
const DIFF_LIMITS = { maxLines: 400, maxChars: 20_000, maxLineChars: 1_000 }
const MAX_CALLS = 300
const PREVIEW_LINES = 4
const MAX_PREVIEW_CHARS = 300
const MAX_FULL_LINES = 300
const MAX_FULL_CHARS = 20_000

const calls = atom({ plugin: 'toolshed', key: 'calls' } as const, [] as ShedCall[], {
  shape: 'calls-1',
})

/** Every recorded call, oldest first (the newest MAX_CALLS). */
export function readCalls($: EngineInterface): Promise<ShedCall[]> {
  return read($, calls)
}

export function registerCalls(on: On): void {
  on('tool.call', async ($, e, next) => {
    const started = Date.now()
    const call: ShedCall = {
      id: e.tool_use_id,
      tool: e.tool,
      label: summarize(e.tool, inputOf(e)),
      status: 'running',
      preview: [],
      startedAt: started,
      ...(e.agentId ? { agentId: e.agentId } : {}),
    }
    await update($, calls, list => [...list, call].slice(-MAX_CALLS))

    const ran = await next(e)

    const status: CallStatus = ran.deny !== undefined ? 'denied' : ran.isError ? 'error' : 'ok'
    const text = ran.deny ?? ran.text ?? ''
    const preview = previewOf(text)
    const diff = ran.deny === undefined && !ran.isError ? diffOf(e.tool, ran.result) : undefined
    const full = diff ? undefined : fullOf(text, preview)
    await update($, calls, list =>
      list.map(one =>
        one.id === call.id
          ? {
              ...one,
              status,
              preview,
              ms: Date.now() - started,
              ...(diff ? { diff } : {}),
              ...(full ? { full } : {}),
            }
          : one,
      ),
    )
    if (diff) await recordTouch($, call, ran.result, diff)

    return ran
  })
}

/** The call's own input: the event minus the fields the engine adds. */
function inputOf(e: object): Record<string, unknown> {
  const { tool: _t, tool_use_id: _id, agentId: _a, requestMeta: _m, ...rest } = e as Record<string, unknown>

  return rest
}

/** The first few non-empty lines of what the model read back. */
function previewOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter(line => line.trim() !== '')
    .slice(0, PREVIEW_LINES)
    .map(line => (line.length > MAX_PREVIEW_CHARS ? `${line.slice(0, MAX_PREVIEW_CHARS - 1)}…` : line))
}

/** The output to unfold, or undefined when the preview already shows it all. */
function fullOf(text: string, preview: string[]): string | undefined {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/)
  const nonEmpty = lines.filter(l => l.trim() !== '').length
  const isPreviewCut = preview.some(l => l.endsWith('…'))
  if (nonEmpty <= preview.length && !isPreviewCut) return undefined

  let out = lines.slice(0, MAX_FULL_LINES).join('\n')
  if (out.length > MAX_FULL_CHARS) out = out.slice(0, MAX_FULL_CHARS)
  const isCut = lines.length > MAX_FULL_LINES || out.length < lines.join('\n').length

  return isCut ? `${out}\n… (cut; the model saw ${lines.length} lines)` : out
}

type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }

function isHunk(h: unknown): h is Hunk {
  return typeof h === 'object' && h !== null && Array.isArray((h as Hunk).lines)
}

/** Edit/Write results carry `structuredPatch`; turn it into unified-diff text. */
function diffOf(tool: string, result: unknown): ShedCall['diff'] {
  if (tool !== 'Edit' && tool !== 'Write') return undefined
  if (typeof result !== 'object' || result === null) return undefined
  const r = result as Record<string, unknown>
  const path = typeof r.filePath === 'string' ? r.filePath : ''
  let hunks = Array.isArray(r.structuredPatch) ? r.structuredPatch.filter(isHunk) : []

  // A brand-new file has no patch: show it all as additions.
  if (hunks.length === 0 && r.type === 'create' && typeof r.content === 'string') {
    const lines = r.content.replace(/\n$/, '').split(/\r?\n/)
    hunks = [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: lines.map(l => `+${l}`) }]
  }
  if (hunks.length === 0) return undefined

  const out: string[] = []
  let adds = 0
  let dels = 0
  for (const h of hunks) {
    out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`)
    for (const line of h.lines) {
      if (line.startsWith('+')) adds++
      else if (line.startsWith('-')) dels++
      out.push(line)
    }
  }
  const { lines, isCut } = fitDiff(out, DIFF_LIMITS)

  return { path, text: lines.join('\n'), adds, dels, isCut }
}
