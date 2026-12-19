import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { readCalls } from './calls'
import { clock, jumpTo } from './common'
import { oneLine, STATUS_COLOR, STATUS_MARK } from './labels'
import { revealCall } from './pane'
import { readVisible } from './sync'
import type { Turn } from '../types'
import type { ApiLike, TrailItem } from './trail'
import { callsLine, countsLine, firstSentence, mergeTurns, parseTurns, trailItems, turnCounts } from './trail'
import { pickWindow } from './window'

// The Thinking tab: Claude's thinking as ctrl+o shows it, without the ctrl+o
// back-and-forth. The thoughts are the point; tool calls are the thread
// between them, so the trail reads "thought this, so ran that" (the Toolshed
// tab is the full log of calls).
//
// - Each turn has a header: its time, how many thoughts and calls it had
//   ("no thinking shown" when none), and the start of the message. A turn with
//   thinking starts open; one without starts folded to its header.
// - A thought is a bright line, its first sentence; it unfolds to the full
//   text and 💬 ask.
// - The calls between two thoughts are one dim line ("3 calls: Bash, Grep
//   ×2") that unfolds to a line per call: 🔧 opens it in the Toolshed tab,
//   ↗ jumps to it in the chat.
//
// Nothing opens or closes on its own: a turn's starting state comes from
// what's in it, set as it arrives, and after that it's the person's.
//
// It's read after each turn from the conversation history (never from the
// live stream, so it can't get in the way of a reply as it's written), and
// kept here: the engine may drop older thinking from what it sends back.

export const THINKING_PANE = 'toolshed-thinking'

/** How many turns are kept, and how many messages each read looks back. */
const MAX_TURNS = 200
const READ_LAST = 400

/** Per-line text the window's estimate adds (marks, spacing, buttons). */
const LINE_OVERHEAD = 40

const turns = atom({ plugin: 'toolshed', key: 'thinking' } as const, [] as Turn[], { shape: 'thinking-1' })

/** Unfolded thoughts (`<turn key>#<step index>`) and call groups (`calls:<first call id>`). */
const thinkingOpen = atom({ plugin: 'toolshed', key: 'thinkingOpen' } as const, [] as string[])

/** Turns the person flipped from their starting state (open with thinking, else folded). */
const thinkingFlipped = atom({ plugin: 'toolshed', key: 'thinkingFlipped' } as const, [] as string[])

/** When the main loop's current turn started. Module memory: fine to lose on a reload. */
let turnStartedAt = 0

/** Read the newest history and fold it into the trail. */
async function syncTrail($: EngineInterface, startedAt: number): Promise<void> {
  const messages = await $.session.messages({ as: 'api', last: READ_LAST })
  if ('deny' in messages) return
  const parsed = parseTurns(messages as unknown as ApiLike[])
  if (parsed.length === 0) return
  await update($, turns, stored => mergeTurns(stored, parsed, startedAt, MAX_TURNS))
}

/**
 * Read back history from before this load (a resume, or a session already
 * running when the mod arrived), with unknown times. Called from the wiring's
 * session.start (a mod may hook an event once without a matcher).
 */
export function backfillThinking($: EngineInterface): Promise<void> {
  return syncTrail($, 0).catch(() => undefined)
}

/** Whether a turn is open: its starting state, unless the person flipped it. */
function isTurnOpen(turn: Turn, flipped: ReadonlySet<string>): boolean {
  return (turnCounts(turn.steps).thoughts > 0) !== flipped.has(turn.key)
}

/** The key a call group is opened under: its first call's id. */
function groupKey(item: Extract<TrailItem, { kind: 'calls' }>): string {
  return `calls:${item.calls[0]!.id}`
}

/**
 * Scroll the Thinking tab to a call the chat shows: its own line when drawn,
 * else its folded group, else its turn's header. For the scroll sync.
 */
export async function scrollThinkingTo($: EngineInterface, callId: string): Promise<void> {
  const list = await read($, turns)
  const turn = list.find(t => t.steps.some(s => s.kind === 'tool' && s.id === callId))
  if (!turn) return
  const flipped = new Set(await read($, thinkingFlipped))
  const open = new Set(await read($, thinkingOpen))
  let key = `thead-${turn.key}`
  if (isTurnOpen(turn, flipped)) {
    const group = trailItems(turn.steps).find(
      (i): i is Extract<TrailItem, { kind: 'calls' }> => i.kind === 'calls' && i.calls.some(c => c.id === callId),
    )
    if (group) key = open.has(groupKey(group)) ? `treveal-${callId}` : `tgroup-${groupKey(group)}`
  }
  await $.ui.scroll({ in: THINKING_PANE, to: { key }, block: 'center' }).catch(() => undefined)
}

export function registerThinking(on: On): void {
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) turnStartedAt = Date.now()
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const out = await next(e)
    // The main loop's turns only: a subagent's thinking isn't in the chat either.
    if (e.agentId === undefined) {
      await syncTrail($, turnStartedAt || Date.now()).catch(() => undefined)
      // The new turn is at the end: show it. Once per turn, not per tool call.
      void $.ui.scroll({ in: THINKING_PANE, to: 'end' }).catch(() => undefined)
    }
    return out
  })

  on('ui.render', { component: 'Pane', requestId: THINKING_PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    if (e.props.view.agentId !== undefined) {
      return <Text dimColor>The Thinking tab follows the main conversation.</Text>
    }
    const list = await read($, turns)
    const open = new Set(await read($, thinkingOpen))
    const flipped = new Set(await read($, thinkingFlipped))
    const shown = await readVisible($)
    const status = new Map((await readCalls($)).map(c => [c.id, c.status]))

    if (list.length === 0) {
      return <Text dimColor>No thinking yet. It lands here after each turn, as ctrl+o would show it.</Text>
    }

    const toggle = (key: string) => () =>
      update($, thinkingOpen, keys => (keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key]))
    const flip = (key: string) => () =>
      update($, thinkingFlipped, keys => (keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key]))
    const reveal = (id: string) => () => revealCall($, id)
    const ask = (turn: Turn, text: string) => async () => {
      const when = turn.at ? ` at ${clock(turn.at)}` : ''
      const filled = await $.prompt.fill({
        text: `About your thinking${when} ("${oneLine(text, 80)}"): `,
        mode: 'insert',
      })
      if (!filled.isFilled) {
        $.ui.toast(
          filled.refusal === 'dialog'
            ? 'Toolshed: close the open dialog first, then press ask again.'
            : "Toolshed: couldn't reach the prompt box.",
        )
      }
    }

    // The window: turns that fit the text budget, around the chat's position
    // (the first turn with a tool call on screen) or the newest.
    const costs = list.map(turn => {
      let n = LINE_OVERHEAD + turn.prompt.length
      if (!isTurnOpen(turn, flipped)) return n
      for (const item of trailItems(turn.steps)) {
        if (item.kind === 'thought') {
          const isOpen = open.has(`${turn.key}#${item.index}`)
          n += LINE_OVERHEAD + (isOpen ? item.text.length : Math.min(item.text.length, 90))
        } else {
          n += LINE_OVERHEAD * 2
          if (open.has(groupKey(item))) for (const c of item.calls) n += LINE_OVERHEAD + c.tool.length + c.label.length
        }
      }
      return n
    })
    const newest = list[list.length - 1]!
    const isAtEnd = newest.steps.some(s => s.kind === 'tool' && shown.has(s.id))
    const anchor = isAtEnd ? -1 : list.findIndex(t => t.steps.some(s => s.kind === 'tool' && shown.has(s.id)))
    const win = pickWindow(costs, anchor >= 0 ? anchor : undefined)
    const plural = (n: number) => `${n} ${n === 1 ? 'turn' : 'turns'}`

    const drawThought = (turn: Turn, item: Extract<TrailItem, { kind: 'thought' }>) => {
      const key = `${turn.key}#${item.index}`
      const isOpen = open.has(key)
      const { line, isWhole } = firstSentence(item.text)

      return (
        <Box key={`tthought-${key}`} flexDirection="column">
          <Button key={`ttoggle-${key}`} plain onPress={toggle(key)}>
            <Text wrap="truncate">
              <Text dimColor>{isOpen ? '▾ ' : '▸ '}</Text>
              <Text bold>{line}</Text>
            </Text>
          </Button>
          {isOpen && (
            <Box flexDirection="column" marginLeft={2}>
              {/* A one-sentence thought is all on its folded line: unfolding adds only ask. */}
              {!isWhole && <Text>{item.text}</Text>}
              <Button key={`task-${key}`} plain onPress={ask(turn, item.text)}>
                <Text color="cyan">[💬 ask about this]</Text>
              </Button>
            </Box>
          )}
        </Box>
      )
    }

    const drawCalls = (item: Extract<TrailItem, { kind: 'calls' }>) => {
      const key = groupKey(item)
      const isOpen = open.has(key)

      return (
        <Box key={`tcalls-${key}`} flexDirection="column" marginLeft={2}>
          <Button key={`tgroup-${key}`} plain dimColor onPress={toggle(key)}>
            <Text wrap="truncate">{`🔧 ${callsLine(item.calls)} ${isOpen ? '▾' : '▸'}`}</Text>
          </Button>
          {isOpen &&
            item.calls.map(call => {
              const mark = status.get(call.id)
              return (
                <Box key={`tcall-${call.id}`} flexDirection="row" marginLeft={3}>
                  <Button key={`treveal-${call.id}`} plain onPress={reveal(call.id)}>
                    <Text wrap="truncate">
                      {mark && <Text color={STATUS_COLOR[mark]}>{`${STATUS_MARK[mark]} `}</Text>}
                      <Text dimColor>{call.tool}</Text>
                      <Text dimColor>{call.label ? `  ${call.label}` : ''}</Text>
                    </Text>
                  </Button>
                  <Button key={`tjump-${call.id}`} plain dimColor onPress={jumpTo($, call.id)}>
                    <Text>  ↗</Text>
                  </Button>
                </Box>
              )
            })}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text dimColor>Thinking as Claude Code keeps it: often a summary, sometimes none.</Text>
        </Box>
        {win.start > 0 && (
          <Box marginBottom={1}>
            <Text dimColor>{`… ${plural(win.start)} older, not drawn here. Scroll the chat up to bring them in.`}</Text>
          </Box>
        )}
        {list.slice(win.start, win.end).map(turn => {
          const isOpen = isTurnOpen(turn, flipped)
          const facts = [turn.at ? clock(turn.at) : undefined, countsLine(turn.steps)].filter(Boolean).join(' · ')
          const said = turn.prompt ? `"${oneLine(turn.prompt, 60)}"` : '(continued)'

          return (
            <Box key={`turn-${turn.key}`} flexDirection="column" marginBottom={1}>
              <Button key={`thead-${turn.key}`} plain onPress={flip(turn.key)}>
                <Text wrap="truncate" color="cyan">
                  {`${isOpen ? '▾' : '▸'} ${facts} · ${said}`}
                </Text>
              </Button>
              {isOpen &&
                trailItems(turn.steps).map(item => (item.kind === 'thought' ? drawThought(turn, item) : drawCalls(item)))}
            </Box>
          )
        })}
        {win.end < list.length && (
          <Text dimColor>{`… ${plural(list.length - win.end)} newer. Scroll the chat down to bring them back.`}</Text>
        )}
      </Box>
    )
  })
}
