import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, RenderElement } from 'claude-code'

import type { FileRecord, ShedCall } from '../types'
import { diffLines, toLines, unified } from './linediff'

// The Files tab: the files this session changed, most recently touched first
// (so long-lived sessions don't bury what matters). Each unfolds to a combined
// diff (the file before this session first touched it vs. now on disk) and its
// touches, each with ↗ to jump to that moment in the chat.

export const FILES_PANE = 'toolshed-files'
const MAX_TOUCHES = 50
/** Past this, the original isn't kept and no combined diff is drawn. */
const MAX_ORIGINAL_CHARS = 300_000
const MAX_COMBINED_LINES = 600

const files = atom({ plugin: 'toolshed', key: 'files' } as const, {} as Record<string, FileRecord>, {
  shape: 'files-1',
})
const filesOpen = atom({ plugin: 'toolshed', key: 'filesOpen' } as const, [] as string[])

/** Record an Edit/Write that went through, from its call and the tool's result. */
export async function recordTouch(
  $: EngineInterface,
  call: Pick<ShedCall, 'id' | 'tool'>,
  result: unknown,
  diff: NonNullable<ShedCall['diff']>,
): Promise<void> {
  const r = (typeof result === 'object' && result !== null ? result : {}) as Record<string, unknown>
  const path = diff.path
  if (!path) return
  const at = Date.now()
  const touch = { id: call.id, tool: call.tool, at, adds: diff.adds, dels: diff.dels }

  // The file's text before this call: what the session started from, if this
  // is its first touch. A created file started empty.
  const isCreate = r.type === 'create'
  const before = isCreate ? '' : typeof r.originalFile === 'string' ? r.originalFile : undefined
  const keep = before !== undefined && before.length <= MAX_ORIGINAL_CHARS ? before : undefined

  await update($, files, all => {
    const had = all[path]
    const next: FileRecord = had
      ? { ...had, lastAt: at, touches: [...had.touches, touch].slice(-MAX_TOUCHES) }
      : {
          path,
          lastAt: at,
          touches: [touch],
          ...(keep !== undefined ? { original: keep } : {}),
          ...(isCreate ? { isNew: true } : {}),
        }

    return { ...all, [path]: next }
  })
}

function shortPath(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean)

  return parts.length <= 3 ? p : `…/${parts.slice(-3).join('/')}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function clock(at: number): string {
  const d = new Date(at)
  const h = d.getHours()

  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`
}

/**
 * When a file was last touched, as a fixed timestamp: "12:41pm" today,
 * "Nov 16, 3:02pm" before. Not "2m ago", which goes stale between redraws.
 */
export function when(at: number, now = Date.now()): string {
  const d = new Date(at)
  const today = new Date(now)
  const isToday =
    d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()

  return isToday ? clock(at) : `${MONTHS[d.getMonth()]} ${d.getDate()}, ${clock(at)}`
}

type Combined =
  | { kind: 'diff'; text: string; adds: number; dels: number; isCut: boolean }
  | { kind: 'note'; text: string }

/** The file before this session first touched it, vs. the file on disk now. */
async function combined($: EngineInterface, f: FileRecord): Promise<Combined> {
  if (f.original === undefined) {
    return { kind: 'note', text: "The file's starting version wasn't kept (too large or not reported), so there's no combined diff." }
  }
  let now: string
  try {
    now = (await $.fs.read(f.path)) as string
  } catch {
    return { kind: 'note', text: 'The file is gone from disk now.' }
  }
  const ops = diffLines(toLines(f.original), toLines(now))
  if (!ops) return { kind: 'note', text: 'Too many changes to draw a combined diff here.' }
  const u = unified(ops)
  if (u.text === '') return { kind: 'note', text: "No net change: it's back to how this session found it." }

  const lines = u.text.split('\n')
  if (lines.length <= MAX_COMBINED_LINES) return { kind: 'diff', ...u, isCut: false }
  // Cut at a hunk boundary so what's drawn still parses as a diff.
  let end = MAX_COMBINED_LINES
  while (end > 1 && !lines[end]!.startsWith('@@')) end--

  return { kind: 'diff', text: lines.slice(0, end > 1 ? end : MAX_COMBINED_LINES).join('\n'), adds: u.adds, dels: u.dels, isCut: true }
}

export function registerFiles(on: On): void {
  on('ui.render', { component: 'Pane', requestId: FILES_PANE }, async ($, e) => {
    const { Box, Text, Button, Code } = $.ui.resolve(e)
    const [all, open] = await Promise.all([read($, files), read($, filesOpen)])
    const list = Object.values(all).sort((a, b) => b.lastAt - a.lastAt)
    const isOpen = new Set(open)
    const now = Date.now()

    const toggle = (path: string) => () =>
      update($, filesOpen, ps => (ps.includes(path) ? ps.filter(p => p !== path) : [...ps, path]))
    const jump = (id: string) => async () => {
      const moved = await $.ui.scroll({ to: { requestId: id }, block: 'center' })
      if ('deny' in moved && moved.deny) $.ui.toast(`Toolshed: can't jump there (${moved.deny})`)
    }

    if (list.length === 0) {
      return <Text dimColor>No files changed yet this session. Edits and writes land here.</Text>
    }

    const rows: RenderElement[] = []
    for (const f of list) {
      const adds = f.touches.reduce((n, t) => n + t.adds, 0)
      const dels = f.touches.reduce((n, t) => n + t.dels, 0)
      const opened = isOpen.has(f.path)
      const edits = f.touches.length
      const header = (
        <Text>
          <Text color={f.isNew ? 'green' : 'cyan'}>{f.isNew ? '+ ' : '● '}</Text>
          <Text bold>{shortPath(f.path)}</Text>
          <Text dimColor>{`  ${when(f.lastAt, now)} · ${edits} edit${edits === 1 ? '' : 's'} · `}</Text>
          <Text color="green">{`+${adds}`}</Text>
          <Text color="red">{` −${dels}`}</Text>
          <Text dimColor>{`  ${opened ? '▾' : '▸'}`}</Text>
        </Text>
      )

      const body: RenderElement[] = []
      if (opened) {
        const c = await combined($, f)
        body.push(<Text dimColor>{f.path}</Text>)
        body.push(<Text bold>{'Since this session first touched it:'}</Text>)
        if (c.kind === 'note') body.push(<Text dimColor>{c.text}</Text>)
        else {
          body.push(<Code key={`combined-${f.path}`} source={c.text} format="diff" path={f.path} />)
          body.push(
            <Text dimColor>
              {`net +${c.adds} −${c.dels}${c.isCut ? ` · cut at ${MAX_COMBINED_LINES} lines` : ''}`}
            </Text>,
          )
        }
        body.push(<Text bold>{'Touches, newest first:'}</Text>)
        for (const t of [...f.touches].reverse()) {
          body.push(
            <Box key={`touch-${t.id}`} flexDirection="row">
              <Text dimColor>{`  ${clock(t.at)}  `}</Text>
              <Text>{t.tool}</Text>
              <Text color="green">{` +${t.adds}`}</Text>
              <Text color="red">{` −${t.dels}`}</Text>
              <Button key={`fjump-${t.id}`} plain dimColor onPress={jump(t.id)}>
                <Text>  ↗</Text>
              </Button>
            </Box>,
          )
        }
      }

      rows.push(
        <Box key={`file-${f.path}`} flexDirection="column" marginBottom={1}>
          <Button key={`ftoggle-${f.path}`} plain onPress={toggle(f.path)}>
            {header}
          </Button>
          {opened && (
            <Box flexDirection="column" marginLeft={2}>
              {body}
            </Box>
          )}
        </Box>,
      )
    }

    // The brag: lines written this session (every + and − across all edits,
    // so rewriting the same lines counts again). Cheap by design; each file's
    // combined diff has the net when the honest number is wanted.
    const totalAdds = list.reduce((n, f) => n + f.touches.reduce((m, t) => m + t.adds, 0), 0)
    const totalDels = list.reduce((n, f) => n + f.touches.reduce((m, t) => m + t.dels, 0), 0)
    const created = list.filter(f => f.isNew).length

    return (
      <Box flexDirection="column">
        <Text>
          <Text bold>{`${list.length} file${list.length === 1 ? '' : 's'} changed`}</Text>
          <Text dimColor>{' · '}</Text>
          <Text color="green">{`+${totalAdds}`}</Text>
          <Text color="red">{` −${totalDels}`}</Text>
          {created > 0 && <Text dimColor>{` · ${created} created`}</Text>}
        </Text>
        <Text dimColor>{'this session · newest first'}</Text>
        <Text> </Text>
        {rows}
      </Box>
    )
  })
}
