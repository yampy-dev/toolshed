import type { CallStatus, ShedCall } from '../types'
import { clock, shortPath } from './common'

// How a call reads at a glance: its status mark, its one-line label, and the
// reference the 💬 ask button inserts. Shared by the pane and the transcript.
//
// Design rule: shorten, never rewrite. Labels quote the call as it was, cut
// with a visible `…` when too long. A reworded call reads like a different
// call, and breaks exact-text search of the transcript later.

export const STATUS_MARK: Record<CallStatus, string> = {
  running: '◌',
  ok: '●',
  error: '✗',
  denied: '⊘',
}

export const STATUS_COLOR: Record<CallStatus, string> = {
  running: 'yellow',
  ok: 'green',
  error: 'red',
  denied: 'gray',
}

/** Any value as one line of at most `max` characters. */
export function oneLine(s: unknown, max = 200): string {
  const text = typeof s === 'string' ? s : s === undefined ? '' : JSON.stringify(s)
  const flat = text.replace(/\s+/g, ' ').trim()

  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** A one-line summary of a call's input, per tool. */
export function summarize(tool: string, input: Record<string, unknown>): string {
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

/** What the 💬 ask button puts in the prompt box: readable first, id last. */
export function askText(call: ShedCall): string {
  const what = call.label ? `${call.tool} ${oneLine(call.label, 80)}` : call.tool
  const facts = [
    call.diff ? `+${call.diff.adds} −${call.diff.dels}` : undefined,
    clock(call.startedAt),
    `call ${call.id}`,
  ].filter(Boolean)

  return `About the ${what} (${facts.join(', ')}): `
}
