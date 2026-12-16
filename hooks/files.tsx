import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, RenderElement } from 'claude-code'

import type { FileRecord, ShedCall } from '../types'
import { clock, fitDiff, jumpTo, shortPath } from './common'
import { diffLines, toLines, unified } from './linediff'

// The Files tab: the files this session changed, most recently touched first
// (so long-lived sessions don't bury what matters). Each unfolds to a combined
// diff (the file before this session first touched it vs. now on disk) and its
// touches, each with ↗ to jump to that moment in the chat.
//
// calls.ts imports recordTouch from here, so this file must not import
// calls.ts: that would be an import cycle.

export const FILES_PANE = 'toolshed-files'
const MAX_TOUCHES = 50
/** Past this, the original isn't kept and no combined diff is drawn. */
const MAX_ORIGINAL_CHARS = 300_000
/** A combined diff, as drawn: same idea as a call's diff, with more room. */
const COMBINED_LIMITS = { maxLines: 600, maxChars: 30_000, maxLineChars: 1_000 }
/** `$.fs.read` refuses files larger than this. */
const MAX_READ_BYTES = 4 * 1024 * 1024

const files = atom({ plugin: 'toolshed', key: 'files' } as const, {} as Record<string, FileRecord>, {
  shape: 'files-1',
})
const filesOpen = atom({ plugin: 'toolshed', key: 'filesOpen' } as const, [] as string[])
/** When the list was last started fresh; 0 means never ("this session"). */
const filesFrom = atom({ plugin: 'toolshed', key: 'filesFrom' } as const, 0)
/** Paths hidden with ×. A new edit to one brings it back (it's newest then). */
const filesHidden = atom({ plugin: 'toolshed', key: 'filesHidden' } as const, [] as string[])

/** [start fresh] can't be undone, so it takes a second press within this long. */
const CONFIRM_MS = 5_000
/**
 * Until when a first press of [start fresh] waits for the second; 0 when not
 * armed. In $.state, not module memory, so that its timer's write (back to 0)
 * redraws the tab: a state write always redraws what reads it.
 */
const filesArmedUntil = atom({ plugin: 'toolshed', key: 'filesArmedUntil' } as const, 0)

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

  // A hidden file that's edited again comes back: it's the newest now.
  await update($, filesHidden, hs => (hs.includes(path) ? hs.filter(p => p !== path) : hs))

  // The file's text before this call: what the session started from, if this
  // is its first touch (or the first since [start fresh], which is how a fresh
  // start re-baselines for free). A created file started empty.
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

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

/** The combined diff from a file's starting text to its text now. */
function buildCombined(original: string, now: string): Combined {
  const ops = diffLines(toLines(original), toLines(now))
  if (!ops) return { kind: 'note', text: 'Too many changes to draw a combined diff here.' }
  const u = unified(ops)
  if (u.text === '') return { kind: 'note', text: "No net change: it's back to how this session found it." }
  const { lines, isCut } = fitDiff(u.text.split('\n'), COMBINED_LIMITS)

  return { kind: 'diff', text: lines.join('\n'), adds: u.adds, dels: u.dels, isCut }
}

/**
 * Combined diffs by path, rebuilt only when a file's text changes. The tab
 * redraws on its own state changes, tab switches and resizes, and a diff of a
 * big rewrite takes a noticeable moment, so redraws reuse the last one.
 *
 * Lives in the module, not in `$.state`: it's derived and cheap to lose (a
 * reload starts it empty and the next draw refills it). Each entry holds two
 * copies of a file, so folded files are dropped past MAX_CACHED. Unfolded
 * ones always stay: the draw in progress needs them all.
 */
const MAX_CACHED = 8
const combinedCache = new Map<string, { original: string; now: string; result: Combined }>()

function cachedCombined(path: string, original: string, now: string): Combined {
  const hit = combinedCache.get(path)
  const result =
    hit && hit.original === original && hit.now === now ? hit.result : buildCombined(original, now)

  // A Map keeps insertion order: re-inserting marks this path most recent,
  // so iteration goes from least to most recently used.
  combinedCache.delete(path)
  combinedCache.set(path, { original, now, result })

  return result
}

/** Drop folded files' diffs, least recently used first, down to MAX_CACHED. */
function evictFolded(open: ReadonlySet<string>): void {
  for (const path of combinedCache.keys()) {
    if (combinedCache.size <= MAX_CACHED) return
    if (!open.has(path)) combinedCache.delete(path)
  }
}

/** The file before this session first touched it, vs. the file on disk now. */
async function combined($: EngineInterface, f: FileRecord): Promise<Combined> {
  if (f.original === undefined) {
    return { kind: 'note', text: "The file's starting version wasn't kept (too large or not reported), so there's no combined diff." }
  }
  let now: string
  try {
    now = (await $.fs.read(f.path)) as string
  } catch {
    // A read can fail with the file still there (over 4 MiB, permissions, a
    // lock on Windows), so check before calling it gone. Name the size limit
    // only when the size is the likely reason.
    const size = await $.fs.stat(f.path).then(
      s => s.size,
      () => undefined,
    )
    if (size === undefined) return { kind: 'note', text: 'The file is gone from disk now.' }
    const why = size > MAX_READ_BYTES ? ' (reads over 4 MiB are refused)' : ''
    return { kind: 'note', text: `The file is there but couldn't be read${why}, so there's no combined diff.` }
  }

  return cachedCombined(f.path, f.original, now)
}

export function registerFiles(on: On): void {
  on('ui.render', { component: 'Pane', requestId: FILES_PANE }, async ($, e) => {
    const { Box, Text, Button, Code } = $.ui.resolve(e)
    const [all, open, from, hidden, armedUntil] = await Promise.all([
      read($, files),
      read($, filesOpen),
      read($, filesFrom),
      read($, filesHidden),
      read($, filesArmedUntil),
    ])
    const isHidden = new Set(hidden)
    const list = Object.values(all)
      .filter(f => !isHidden.has(f.path))
      .sort((a, b) => b.lastAt - a.lastAt)
    const isOpen = new Set(open)
    evictFolded(isOpen)
    const now = Date.now()

    const toggle = (path: string) => () =>
      update($, filesOpen, ps => (ps.includes(path) ? ps.filter(p => p !== path) : [...ps, path]))
    const jump = (id: string) => jumpTo($, id)
    const hide = (path: string) => async () => {
      await update($, filesHidden, hs => (hs.includes(path) ? hs : [...hs, path]))
      await update($, filesOpen, ps => ps.filter(p => p !== path))
    }
    const showAll = () => update($, filesHidden, () => [])
    // Clears the list. Each file's next Edit/Write reports its text just
    // before that edit, which becomes its new starting version, so combined
    // diffs then show only what changed since the press.
    const startFresh = async () => {
      const t = await $.clock.now()
      const until = await read($, filesArmedUntil)
      if (until === 0 || t > until) {
        const next = t + CONFIRM_MS
        await update($, filesArmedUntil, () => next)
        // Disarm when the window closes (unless a second press, or a newer
        // arming, came first), so the label never promises a clear that a
        // press would no longer do.
        $.clock.after(CONFIRM_MS, () => update($, filesArmedUntil, u => (u === next ? 0 : u)))
        return
      }
      await update($, filesArmedUntil, () => 0)
      await update($, files, () => ({}))
      await update($, filesOpen, () => [])
      await update($, filesHidden, () => [])
      await update($, filesFrom, () => t)
    }
    // The timer resets it to 0; the clock check also covers a reload, which
    // drops timers. Asked only while armed, so an idle tab never needs it.
    const isArmed = armedUntil > 0 && (await $.clock.now()) <= armedUntil

    const since = from > 0 ? `since ${when(from, now)}` : 'this session'
    const controls = (
      <Box flexDirection="row">
        <Button key="files-start-fresh" plain dimColor={!isArmed} onPress={startFresh}>
          <Text color={isArmed ? 'yellow' : undefined}>
            {isArmed ? '[press again to clear the list]' : '[start fresh]'}
          </Text>
        </Button>
        {hidden.length > 0 && <Text dimColor>{`  ${hidden.length} hidden `}</Text>}
        {hidden.length > 0 && (
          <Button key="files-show-all" plain dimColor onPress={showAll}>
            <Text>[show all]</Text>
          </Button>
        )}
      </Box>
    )

    // Nothing recorded at all (hidden files still count as recorded: they
    // get the header and its totals below, with a note in place of rows).
    if (Object.keys(all).length === 0) {
      return (
        <Box flexDirection="column">
          <Text dimColor>
            {from > 0
              ? `No files changed since you started fresh at ${when(from, now)}. Edits and writes land here.`
              : 'No files changed yet this session. Edits and writes land here.'}
          </Text>
          {from > 0 && controls}
        </Box>
      )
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
              {`net +${c.adds} −${c.dels}${c.isCut ? ' · cut to fit (too long to show in full)' : ''}`}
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
          <Box flexDirection="row">
            <Button key={`ftoggle-${f.path}`} plain onPress={toggle(f.path)}>
              {header}
            </Button>
            <Button key={`fhide-${f.path}`} plain dimColor onPress={hide(f.path)}>
              <Text>  ×</Text>
            </Button>
          </Box>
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
    // Counts everything since the last [start fresh], hidden files included:
    // hiding tidies the view, it doesn't change the record (the maintainer's call).
    const everything = Object.values(all)
    const totalAdds = everything.reduce((n, f) => n + f.touches.reduce((m, t) => m + t.adds, 0), 0)
    const totalDels = everything.reduce((n, f) => n + f.touches.reduce((m, t) => m + t.dels, 0), 0)
    const created = everything.filter(f => f.isNew).length

    return (
      <Box flexDirection="column">
        <Text>
          <Text bold>{`${everything.length} file${everything.length === 1 ? '' : 's'} changed`}</Text>
          <Text dimColor>{' · '}</Text>
          <Text color="green">{`+${totalAdds}`}</Text>
          <Text color="red">{` −${totalDels}`}</Text>
          {created > 0 && <Text dimColor>{` · ${created} created`}</Text>}
        </Text>
        <Text dimColor>{`${since} · newest first`}</Text>
        {controls}
        <Text> </Text>
        {list.length === 0 ? <Text dimColor>Every changed file is hidden.</Text> : rows}
      </Box>
    )
  })
}
