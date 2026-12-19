import type { Step, Turn } from '../types'
import { summarize } from './labels'

// The thinking trail: each turn's thinking, in order with its tool calls,
// read from the conversation as Claude Code keeps it.
//
// What's there is what ctrl+o shows: often a summary of the reasoning, and
// often nothing (a thinking block kept sealed, its text empty). The trail
// shows that honestly: an empty block becomes a "no thinking shown" step, and
// a turn with no thinking block at all shows only its tool calls.
//
// Kept free of drawing and of `$`, so it's tested on its own. (Step and Turn
// are in types/index.d.ts, with the rest of the stored shapes.)

/** A message as `$.session.messages({ as: 'api' })` gives it. */
export type ApiLike = { role: string; content: readonly { type: string; [field: string]: unknown }[] }

/** A thought's text is cut past this (a turn's trail, not a full transcript). */
export const MAX_THOUGHT_CHARS = 8_000
const MAX_PROMPT_CHARS = 200

/** The person's text in a user message, without the reminders the engine adds. */
export function promptText(message: ApiLike): string {
  const text = message.content
    .filter(b => b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text as string)
    .join('\n')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  return text.length > MAX_PROMPT_CHARS ? `${text.slice(0, MAX_PROMPT_CHARS - 1)}…` : text
}

/** True for a user message that starts a turn: something the person typed, not tool results. */
function startsTurn(message: ApiLike): boolean {
  if (message.role !== 'user') return false
  if (message.content.some(b => b.type === 'tool_result')) return false

  return promptText(message) !== ''
}

function stepOf(block: ApiLike['content'][number]): Step | undefined {
  if (block.type === 'thinking') {
    const raw = typeof block.thinking === 'string' ? block.thinking.trim() : ''
    const text = raw.length > MAX_THOUGHT_CHARS ? `${raw.slice(0, MAX_THOUGHT_CHARS - 1)}…` : raw
    return { kind: 'thought', text }
  }
  if (block.type === 'redacted_thinking') return { kind: 'thought', text: '' }
  if (block.type === 'tool_use' && typeof block.id === 'string') {
    const tool = typeof block.name === 'string' ? block.name : 'tool'
    const input = typeof block.input === 'object' && block.input !== null ? (block.input as Record<string, unknown>) : {}
    return { kind: 'tool', id: block.id, tool, label: summarize(tool, input) }
  }

  return undefined
}

/** A key that stays the same each time the same turn is read. */
function keyOf(first: ApiLike['content'][number]): string {
  if (first.type === 'tool_use' && typeof first.id === 'string') return `tool:${first.id}`
  const sig = typeof first.signature === 'string' ? first.signature : typeof first.data === 'string' ? first.data : ''
  if (sig) return `sig:${sig.slice(-32)}`

  return `text:${String(first.thinking ?? '').slice(0, 64)}`
}

/** The turns in these messages, oldest first. Turns with no steps are left out. */
export function parseTurns(messages: readonly ApiLike[]): Omit<Turn, 'at'>[] {
  const turns: Omit<Turn, 'at'>[] = []
  let prompt = ''
  let current: Omit<Turn, 'at'> | undefined

  for (const message of messages) {
    if (startsTurn(message)) {
      prompt = promptText(message)
      current = undefined
      continue
    }
    if (message.role !== 'assistant') continue
    for (const block of message.content) {
      const step = stepOf(block)
      if (!step) continue
      if (!current) {
        current = { key: keyOf(block), prompt, steps: [] }
        turns.push(current)
      }
      current.steps.push(step)
    }
  }

  return turns
}

/**
 * Fold freshly read turns into the stored ones. A known turn keeps its time
 * and takes the new steps unless they're fewer (the engine can drop older
 * thinking from what it sends back; the trail keeps what it saw). New turns
 * go on the end: the newest gets `startedAt`, older ones (history read back
 * for the first time) an unknown time (0). A `startedAt` of 0 means unknown too.
 */
export function mergeTurns(
  stored: readonly Turn[],
  parsed: readonly Omit<Turn, 'at'>[],
  startedAt: number,
  max: number,
): Turn[] {
  const byKey = new Map(stored.map(t => [t.key, t]))
  const out = stored.map(t => ({ ...t }))
  const at = new Map(out.map((t, i) => [t.key, i]))

  parsed.forEach((turn, i) => {
    const isNewest = i === parsed.length - 1
    const known = byKey.get(turn.key)
    if (known) {
      const steps = turn.steps.length >= known.steps.length ? turn.steps : known.steps
      // A turn first read back without a time (a reload mid-turn) gets one as it completes.
      const when = known.at === 0 && isNewest ? startedAt : known.at
      out[at.get(turn.key)!] = { ...known, steps, at: when }
      return
    }
    out.push({ ...turn, at: isNewest ? startedAt : 0 })
  })

  return out.slice(-max)
}

/** A thought's first sentence, for its collapsed line; `isWhole` when that's all of it. */
export function firstSentence(text: string, max = 90): { line: string; isWhole: boolean } {
  const flat = text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
  const end = flat.search(/[.!?](\s|$)/)
  let line = end >= 0 ? flat.slice(0, end + 1) : flat
  if (line.length > max) line = `${line.slice(0, max - 1)}…`

  return { line, isWhole: line === flat }
}

/** The steps to draw, with their indexes: a run of thoughts with nothing shown becomes one marker. */
export function squeeze(steps: readonly Step[]): { step: Step; index: number }[] {
  const out: { step: Step; index: number }[] = []
  steps.forEach((step, index) => {
    const prev = out[out.length - 1]?.step
    if (step.kind === 'thought' && step.text === '' && prev?.kind === 'thought' && prev.text === '') return
    out.push({ step, index })
  })

  return out
}
