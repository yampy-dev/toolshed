import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { readCalls } from './calls'
import { clock, jumpTo } from './common'
import { oneLine, STATUS_COLOR, STATUS_MARK } from './labels'
import { revealCall } from './pane'
import { readVisible } from './sync'
import type { Step, Turn } from '../types'
import type { ApiLike } from './trail'
import { firstSentence, mergeTurns, parseTurns, squeeze } from './trail'
import { pickWindow } from './window'

// The Thinking tab: Claude's thinking as ctrl+o shows it, without the ctrl+o
// back-and-forth. Each turn lists its thoughts in order with a line for each
// tool call, so the trail reads "thought this, so ran that". A thought folds
// open to its full text and 💬 ask; a tool line opens that call in the
// Toolshed tab (🔧) or jumps to it in the chat (↗).
//
// Nothing opens or closes on its own: thoughts start folded, labeled with
// their first sentence, and stay how the person left them.
//
// It's read after each turn from the conversation history (never from the
// live stream, so it can't get in the way of a reply as it's written), and
// kept here: the engine may drop older thinking from what it sends back.

export const THINKING_PANE = 'toolshed-thinking'

/** How many turns are kept, and how many messages each read looks back. */
const MAX_TURNS = 200
const READ_LAST = 400

/** Per-step text the window's estimate adds (marks, spacing, buttons). */
const STEP_OVERHEAD = 40

const turns = atom({ plugin: 'toolshed', key: 'thinking' } as const, [] as Turn[], { shape: 'thinking-1' })

/** Thought keys (`<turn key>#<step index>`) unfolded in the tab. */
const thinkingOpen = atom({ plugin: 'toolshed', key: 'thinkingOpen' } as const, [] as string[])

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
    const shown = await readVisible($)
    const status = new Map((await readCalls($)).map(c => [c.id, c.status]))

    if (list.length === 0) {
      return <Text dimColor>No thinking yet. It lands here after each turn, as ctrl+o would show it.</Text>
    }

    const toggle = (key: string) => () =>
      update($, thinkingOpen, keys => (keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key]))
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
    const costs = list.map(turn =>
      turn.steps.reduce((n, step, i) => {
        if (step.kind === 'tool') return n + STEP_OVERHEAD + step.tool.length + step.label.length
        const isOpen = open.has(`${turn.key}#${i}`)
        return n + STEP_OVERHEAD + (isOpen ? step.text.length : Math.min(step.text.length, 90))
      }, STEP_OVERHEAD + turn.prompt.length),
    )
    const newest = list[list.length - 1]!
    const isAtEnd = newest.steps.some(s => s.kind === 'tool' && shown.has(s.id))
    const anchor = isAtEnd ? -1 : list.findIndex(t => t.steps.some(s => s.kind === 'tool' && shown.has(s.id)))
    const win = pickWindow(costs, anchor >= 0 ? anchor : undefined)
    const plural = (n: number) => `${n} ${n === 1 ? 'turn' : 'turns'}`

    const drawStep = (turn: Turn, step: Step, i: number) => {
      if (step.kind === 'tool') {
        const mark = status.get(step.id)
        return (
          <Box key={`tstep-${turn.key}-${i}`} flexDirection="row">
            <Button key={`treveal-${step.id}`} plain onPress={reveal(step.id)}>
              <Text wrap="truncate">
                <Text>{'  🔧 '}</Text>
                {mark && <Text color={STATUS_COLOR[mark]}>{`${STATUS_MARK[mark]} `}</Text>}
                <Text>{step.tool}</Text>
                <Text dimColor>{step.label ? `  ${step.label}` : ''}</Text>
              </Text>
            </Button>
            <Button key={`tjump-${step.id}`} plain dimColor onPress={jumpTo($, step.id)}>
              <Text>  ↗</Text>
            </Button>
          </Box>
        )
      }
      if (step.text === '') {
        return (
          <Text key={`tstep-${turn.key}-${i}`} dimColor>
            {'  · (no thinking shown)'}
          </Text>
        )
      }
      const key = `${turn.key}#${i}`
      const isOpen = open.has(key)
      const { line, isWhole } = firstSentence(step.text)
      return (
        <Box key={`tstep-${turn.key}-${i}`} flexDirection="column">
          <Button key={`ttoggle-${key}`} plain onPress={toggle(key)}>
            <Text wrap="truncate">
              <Text dimColor>{isOpen ? '▾ ' : '▸ '}</Text>
              <Text>{line}</Text>
            </Text>
          </Button>
          {isOpen && (
            <Box flexDirection="column" marginLeft={2}>
              {/* A one-sentence thought is all on its folded line: unfolding adds only ask. */}
              {!isWhole && <Text>{step.text}</Text>}
              <Button key={`task-${key}`} plain onPress={ask(turn, step.text)}>
                <Text color="cyan">[💬 ask about this]</Text>
              </Button>
            </Box>
          )}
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
        {list.slice(win.start, win.end).map(turn => (
          <Box key={`turn-${turn.key}`} flexDirection="column" marginBottom={1}>
            <Text wrap="truncate" color="cyan">
              {`── ${turn.at ? `${clock(turn.at)} · ` : ''}${turn.prompt ? `"${oneLine(turn.prompt, 60)}"` : '(continued)'}`}
            </Text>
            {squeeze(turn.steps).map(({ step, index }) => drawStep(turn, step, index))}
          </Box>
        ))}
        {win.end < list.length && (
          <Text dimColor>{`… ${plural(list.length - win.end)} newer. Scroll the chat down to bring them back.`}</Text>
        )}
      </Box>
    )
  })
}
