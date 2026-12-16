import type { EngineInterface } from 'claude-code'

// Small helpers both tabs use.

/** The last three parts of a path, so it fits a narrow pane. */
export function shortPath(p: unknown): string {
  if (typeof p !== 'string') return ''
  const parts = p.split(/[\\/]/).filter(Boolean)

  return parts.length <= 3 ? p : `…/${parts.slice(-3).join('/')}`
}

/** A time of day the way a person says it: "3:02pm". */
export function clock(at: number): string {
  const d = new Date(at)
  const h = d.getHours()

  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`
}

/**
 * Cut diff lines to at most `max`, at a hunk boundary so what's drawn still
 * parses as a diff. When the first hunk alone is longer than `max`, it's cut
 * mid-hunk and its header recounted, so it still parses (and draws colored).
 */
export function cutAtHunk(lines: string[], max: number): { lines: string[]; isCut: boolean } {
  if (lines.length <= max) return { lines, isCut: false }
  let end = max
  while (end > 1 && !lines[end]?.startsWith('@@')) end--
  if (end > 1) return { lines: lines.slice(0, end), isCut: true }

  const kept = lines.slice(0, max)
  const header = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@(.*)$/.exec(kept[0] ?? '')
  if (!header) return { lines: kept, isCut: true }
  const body = kept.slice(1)
  const oldCount = body.filter(l => !l.startsWith('+')).length
  const newCount = body.filter(l => !l.startsWith('-')).length
  // A side the cut empties starts at the line before, as unified diffs write it.
  const start = (from: string, was: string, count: number) =>
    count === 0 && Number(was) > 0 ? Math.max(0, Number(from) - 1) : Number(from)
  kept[0] =
    `@@ -${start(header[1]!, header[2]!, oldCount)},${oldCount} ` +
    `+${start(header[3]!, header[4]!, newCount)},${newCount} @@${header[5]}`

  return { lines: kept, isCut: true }
}

/** A button handler that scrolls the chat to a tool call, or says why it can't. */
export function jumpTo($: EngineInterface, id: string): () => Promise<void> {
  return async () => {
    const moved = await $.ui.scroll({ to: { requestId: id }, block: 'center' })
    if ('deny' in moved && moved.deny) $.ui.toast(`Toolshed: can't jump there (${moved.deny})`)
  }
}
