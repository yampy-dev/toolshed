import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { CallStatus, ShedCall } from '../types'
import { FILES_PANE, recordTouch, registerFiles } from './files'

// Toolshed: the conversation stays in the transcript, the tools go in the shed.
//
// - `tool.call` records every call (input summary, status, a short preview).
// - Transcript tool rows are redrawn as one quiet line (ctrl+o still shows all).
// - A pane beside the chat lists the calls in full.
// - Scroll sync: each transcript row reports whether it is on screen. Render
//   hooks may not write state, so they note it in a module map and a short
//   clock tick publishes it and scrolls the pane to match.

const PANE = 'toolshed'
const MAX_CALLS = 300
const PREVIEW_LINES = 4
const SYNC_MS = 250

const calls = atom({ plugin: 'toolshed', key: 'calls' } as const, [] as ShedCall[], {
  shape: 'calls-1',
})
const visible = atom({ plugin: 'toolshed', key: 'visible' } as const, [] as string[])
const expanded = atom({ plugin: 'toolshed', key: 'expanded' } as const, [] as string[])

const MAX_DIFF_LINES = 400
const MAX_FULL_LINES = 300
const MAX_FULL_CHARS = 20_000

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
  // Cut at a hunk boundary so what's drawn still parses as a diff.
  let isCut = false
  if (out.length > MAX_DIFF_LINES) {
    isCut = true
    let end = MAX_DIFF_LINES
    while (end > 1 && !out[end]?.startsWith('@@')) end--
    out.length = end > 1 ? end : MAX_DIFF_LINES
  }

  return { path, text: out.join('\n'), adds, dels, isCut }
}

// Written by render hooks, read by the clock tick. A reload starting it empty
// is fine: the rows report again on the next scroll.
const onScreen = new Map<string, number>() // id -> order it was reported in
let isDirty = false
let lastTop: string | undefined
// `lastTop` when the pane was sent to its end; no tool-call id looks like it.
const END = ':end'

function noteOnScreen(ids: readonly (string | undefined)[], isShown: boolean) {
  for (const id of ids) {
    if (!id) continue
    if (isShown && !onScreen.has(id)) {
      onScreen.set(id, 0)
      isDirty = true
    } else if (!isShown && onScreen.delete(id)) {
      isDirty = true
    }
  }
}

/** What the 💬 ask button puts in the prompt box: readable first, id last. */
export function askText(call: ShedCall): string {
  const at = new Date(call.startedAt)
  const hh = at.getHours()
  const time = `${hh % 12 || 12}:${String(at.getMinutes()).padStart(2, '0')}${hh < 12 ? 'am' : 'pm'}`
  const what = call.label ? `${call.tool} ${oneLine(call.label, 80)}` : call.tool
  const facts = [
    call.diff ? `+${call.diff.adds} −${call.diff.dels}` : undefined,
    time,
    `call ${call.id}`,
  ].filter(Boolean)

  return `About the ${what} (${facts.join(', ')}): `
}

function oneLine(s: unknown, max = 200): string {
  const text = typeof s === 'string' ? s : s === undefined ? '' : JSON.stringify(s)
  const flat = text.replace(/\s+/g, ' ').trim()

  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function shortPath(p: unknown): string {
  if (typeof p !== 'string') return ''
  const parts = p.split(/[\\/]/).filter(Boolean)

  return parts.length <= 3 ? p : `…/${parts.slice(-3).join('/')}`
}

/** A one-line summary of a call's input, per tool. */
function summarize(tool: string, input: Record<string, unknown>): string {
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return oneLine(input.command)
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'NotebookEdit':
      return shortPath(input.file_path ?? input.notebook_path)
    case 'Grep':
      return oneLine(`${input.pattern ?? ''}${input.path ? `  in ${shortPath(input.path)}` : ''}`)
    case 'Glob':
      return oneLine(input.pattern)
    case 'WebSearch':
      return oneLine(input.query)
    case 'WebFetch':
      return oneLine(input.url)
    case 'Agent':
    case 'Task':
      return oneLine(input.description)
    case 'Skill':
      return oneLine(input.skill)
    default: {
      const firstString = Object.values(input).find(v => typeof v === 'string')

      return oneLine(firstString ?? '')
    }
  }
}

const STATUS_MARK: Record<CallStatus, string> = {
  running: '◌',
  ok: '●',
  error: '✗',
  denied: '⊘',
}
const STATUS_COLOR: Record<CallStatus, string> = {
  running: 'yellow',
  ok: 'green',
  error: 'red',
  denied: 'gray',
}

function asInput(e: object): Record<string, unknown> {
  const { tool: _t, tool_use_id: _id, agentId: _a, requestMeta: _m, ...rest } =
    e as Record<string, unknown>

  return rest
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'toolshed',
      description: 'Open the Toolshed pane (tool calls beside the chat)',
    })
    void $.ui.open({ id: PANE, title: 'Toolshed', columns: 64 })
    void $.ui.open({ id: FILES_PANE, title: 'Files', columns: 64 })

    $.clock.every(SYNC_MS, async () => {
      if (!isDirty) return
      isDirty = false
      const ids = [...onScreen.keys()]
      await update($, visible, () => ids)

      const list = (await read($, calls)).filter(c => c.agentId === undefined)
      const newest = list[list.length - 1]?.id

      // Chat showing the newest call: go to the pane's very end, so a tall
      // expanded last call can be read to its bottom (and new calls follow).
      if (newest && onScreen.has(newest)) {
        if (lastTop !== END) {
          lastTop = END
          void $.ui.scroll({ in: PANE, to: 'end' })
        }
        return
      }

      // Otherwise bring the first on-screen call to the top of the pane.
      const top = list.find(c => onScreen.has(c.id))?.id
      if (top && top !== lastTop) {
        lastTop = top
        void $.ui.scroll({ in: PANE, to: { key: `call-${top}` }, block: 'start' })
      }
    })

    return next(e)
  })

  on('command.run', { command: 'toolshed' }, async $ => {
    await $.ui.open({ id: FILES_PANE, title: 'Files', columns: 64 })
    await $.ui.open({ id: PANE, title: 'Toolshed', columns: 64 })

    return { text: 'Toolshed open (and its Files tab).' }
  })

  registerFiles(on)

  // Record every call, before and after it runs.
  on('tool.call', async ($, e, next) => {
    const started = Date.now()
    const call: ShedCall = {
      id: e.tool_use_id,
      tool: e.tool,
      label: summarize(e.tool, asInput(e)),
      status: 'running',
      preview: [],
      startedAt: started,
      ...(e.agentId ? { agentId: e.agentId } : {}),
    }
    await update($, calls, list => [...list, call].slice(-MAX_CALLS))

    const ran = await next(e)

    const status: CallStatus =
      ran.deny !== undefined ? 'denied' : ran.isError ? 'error' : 'ok'
    const text = ran.deny ?? ran.text ?? ''
    const preview = text
      .split(/\r?\n/)
      .filter(line => line.trim() !== '')
      .slice(0, PREVIEW_LINES)
      .map(line => (line.length > 300 ? `${line.slice(0, 299)}…` : line))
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

  // The transcript's tool row: one quiet line, and a report of whether it shows.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    noteOnScreen([e.props.tool_use_id], Boolean(e.props.onScreen))
    if (e.props.isExpanded) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const status: CallStatus = e.props.isRunning
      ? 'running'
      : e.props.isInterrupted
        ? 'denied'
        : e.props.isErrored
          ? 'error'
          : 'ok'
    const label = summarize(e.props.tool, (e.props.input ?? {}) as Record<string, unknown>)

    return (
      <Box flexDirection="row">
        <Text color={STATUS_COLOR[status]}>{STATUS_MARK[status]} </Text>
        <Text dimColor wrap="truncate">
          {e.props.tool}
          {label ? `  ${label}` : ''}
        </Text>
      </Box>
    )
  })

  // The result block under a tool row (where diffs and long output live) is
  // its own piece of the transcript, apart from the row. Hide it while rows
  // are slimmed: the Toolshed pane holds it. Errors stay in the chat, since
  // they often change what happens next; ctrl+o (isExpanded) shows all.
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    noteOnScreen([e.props.tool_use_id], Boolean(e.props.onScreen))
    if (e.props.isExpanded || e.props.isErrored) return next(e)
    const { Box } = $.ui.resolve(e)

    return <Box />
  })

  // Groups already draw one count line; keep it, but report their calls too.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    noteOnScreen(
      e.props.calls.map(c => c.tool_use_id),
      Boolean(e.props.onScreen),
    )

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Code } = $.ui.resolve(e)
    const agentId = e.props.view.agentId
    const list = (await read($, calls)).filter(c => c.agentId === agentId)
    const shown = new Set(await read($, visible))
    const open = new Set(await read($, expanded))
    const toggle = (id: string) => () =>
      update($, expanded, ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]))
    // A press is the person's own input, so the transcript may move for it.
    const jump = (id: string) => async () => {
      const moved = await $.ui.scroll({ to: { requestId: id }, block: 'center' })
      if ('deny' in moved && moved.deny) $.ui.toast(`Toolshed: can't jump there (${moved.deny})`)
    }
    // Insert at the cursor, so a half-typed draft survives. Nothing is sent.
    const ask = (call: ShedCall) => async () => {
      const filled = await $.prompt.fill({ text: askText(call), mode: 'insert' })
      if (!filled.isFilled) {
        $.ui.toast(
          filled.refusal === 'dialog'
            ? 'Toolshed: close the open dialog first, then press ask again.'
            : "Toolshed: couldn't reach the prompt box.",
        )
      }
    }
    const foldable = list.filter(c => c.diff || c.full).map(c => c.id)
    const expandAll = () => update($, expanded, () => foldable)
    const collapseAll = () => update($, expanded, () => [])

    if (list.length === 0) {
      return <Text dimColor>No tool calls yet. They'll land here.</Text>
    }

    // At the bottom, where the pane follows the newest call.
    const toolbar = (
        <Box flexDirection="row">
          <Text dimColor>{`${list.length} call${list.length === 1 ? '' : 's'}  `}</Text>
          {foldable.length > 0 && (
            <Button key="expand-all" plain dimColor onPress={expandAll}>
              <Text>[expand all]</Text>
            </Button>
          )}
          {open.size > 0 && (
            <Button key="collapse-all" plain dimColor onPress={collapseAll}>
              <Text> [collapse all]</Text>
            </Button>
          )}
        </Box>
    )

    return (
      <Box flexDirection="column">
        {list.map(call => {
          const isShown = shown.has(call.id)
          const isOpen = open.has(call.id)
          const isFoldable = Boolean(call.diff || call.full)
          // One Text of nested Texts: a Button may hold text only.
          const header = (
            <Text>
              <Text color={isShown ? 'cyan' : undefined}>{isShown ? '▌' : ' '}</Text>
              <Text color={STATUS_COLOR[call.status]}>{STATUS_MARK[call.status]} </Text>
              <Text bold={isShown}>{call.tool}</Text>
              {call.ms !== undefined && (
                <Text dimColor> {call.ms < 1000 ? `${call.ms}ms` : `${(call.ms / 1000).toFixed(1)}s`}</Text>
              )}
              {isFoldable && <Text dimColor>{`  ${isOpen ? '▾' : '▸'}`}</Text>}
              {call.diff && <Text color="green">{` +${call.diff.adds}`}</Text>}
              {call.diff && <Text color="red">{` −${call.diff.dels}`}</Text>}
              {call.full && !isOpen && <Text dimColor> more</Text>}
            </Text>
          )

          return (
            <Box key={`call-${call.id}`} flexDirection="column" marginBottom={1}>
              <Box flexDirection="row">
                {isFoldable ? (
                  <Button key={`toggle-${call.id}`} plain onPress={toggle(call.id)}>
                    {header}
                  </Button>
                ) : (
                  header
                )}
                <Button key={`jump-${call.id}`} plain dimColor onPress={jump(call.id)}>
                  <Text>  ↗</Text>
                </Button>
              </Box>
              {call.label !== '' && (
                <Text wrap="truncate">
                  {'   '}
                  {call.label}
                </Text>
              )}
              {call.full && isOpen && (
                <Box marginLeft={3}>
                  <Code source={call.full} wrap="truncate-end" />
                </Box>
              )}
              {!(isFoldable && isOpen) &&
                call.preview.map(line => (
                  <Text dimColor wrap="truncate">
                    {'   '}
                    {line}
                  </Text>
                ))}
              {call.diff && isOpen && (
                <Box flexDirection="column" marginLeft={3}>
                  <Code source={call.diff.text} format="diff" path={call.diff.path} />
                  {call.diff.isCut && <Text dimColor>… diff cut at {MAX_DIFF_LINES} lines</Text>}
                </Box>
              )}
              {isFoldable && isOpen && (
                <Box marginLeft={3}>
                  <Button key={`ask-${call.id}`} plain onPress={ask(call)}>
                    <Text color="cyan">[💬 ask about this]</Text>
                  </Button>
                </Box>
              )}
            </Box>
          )
        })}
        {toolbar}
      </Box>
    )
  })
}
