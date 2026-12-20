import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { clock, jumpTo } from './common'
import { oneLine } from './labels'
import { readVisible } from './sync'
import type { Turn } from '../types'
import type { ApiLike } from './trail'
import { mergeTurns, parseTurns, previewOf, thoughtsOf } from './trail'
import { pickWindow } from './window'

// The Thinking tab: Claude's thinking as ctrl+o shows it, without the ctrl+o
// back-and-forth. Just the thinking: it looks like the Toolshed tab, with
// thoughts where the calls would be (the calls are one tab over).
//
// - Each turn starts with a thin divider: the message and its time. A turn
//   whose thinking all came back empty says "no thinking shown" under it.
// - Each thought is an entry like a call's: a header, a short preview, and a
//   click to unfold the full text and 💬 ask. ↗ jumps the chat to the tool
//   call nearest the thought (a thought has no chat row of its own).
// - Nothing opens or closes on its own; [expand all] / [collapse all] at the
//   bottom, like the Toolshed tab.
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

/** Unfolded thoughts, as `<turn key>#<step index>`. */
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

/**
 * Scroll the Thinking tab to where the chat is: the thought nearest a call
 * the chat shows, else that call's turn divider. For the scroll sync.
 */
export async function scrollThinkingTo($: EngineInterface, callId: string): Promise<void> {
  const turn = (await read($, turns)).find(t => t.steps.some(s => s.kind === 'tool' && s.id === callId))
  if (!turn) return
  const near = thoughtsOf(turn.steps).find(t => t.nearCall === callId)
  const key = near ? `tthought-${turn.key}#${near.index}` : `tturn-${turn.key}`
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
    const shown = await readVisible($)

    if (list.length === 0) {
      return <Text dimColor>No thinking yet. It lands here after each turn, as ctrl+o would show it.</Text>
    }

    const toggle = (key: string) => () =>
      update($, thinkingOpen, keys => (keys.includes(key) ? keys.filter(k => k !== key) : [...keys, key]))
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

    // Every thought that has more than its preview: what expand all opens.
    const foldable = list.flatMap(turn =>
      thoughtsOf(turn.steps)
        .filter(t => !previewOf(t.text).isWhole)
        .map(t => `${turn.key}#${t.index}`),
    )
    const expandAll = () => update($, thinkingOpen, () => foldable)
    const collapseAll = () => update($, thinkingOpen, () => [])

    // The window: turns that fit the text budget, around the chat's position
    // (the first turn with a tool call on screen) or the newest.
    const costs = list.map(turn =>
      thoughtsOf(turn.steps).reduce((n, t) => {
        const isOpen = open.has(`${turn.key}#${t.index}`)
        return n + LINE_OVERHEAD * 2 + (isOpen ? t.text.length : Math.min(t.text.length, 160))
      }, LINE_OVERHEAD + turn.prompt.length),
    )
    const newest = list[list.length - 1]!
    const isAtEnd = newest.steps.some(s => s.kind === 'tool' && shown.has(s.id))
    const anchor = isAtEnd ? -1 : list.findIndex(t => t.steps.some(s => s.kind === 'tool' && shown.has(s.id)))
    const win = pickWindow(costs, anchor >= 0 ? anchor : undefined)
    const plural = (n: number) => `${n} ${n === 1 ? 'turn' : 'turns'}`
    const thoughtCount = list.reduce((n, turn) => n + thoughtsOf(turn.steps).length, 0)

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
          const thoughts = thoughtsOf(turn.steps)
          const said = turn.prompt ? `"${oneLine(turn.prompt, 60)}"` : '(continued)'

          return (
            <Box key={`tturn-${turn.key}`} flexDirection="column" marginBottom={1}>
              <Text wrap="truncate" color="cyan">
                {`── ${said}${turn.at ? `  ${clock(turn.at)}` : ''}`}
              </Text>
              {thoughts.length === 0 && <Text dimColor>{'   (no thinking shown this turn)'}</Text>}
              {thoughts.map(t => {
                const key = `${turn.key}#${t.index}`
                const isOpen = open.has(key)
                const preview = previewOf(t.text)
                const header = (
                  <Text>
                    <Text color="magenta">{' ◆ '}</Text>
                    <Text bold>Thought</Text>
                    {t.of > 1 && <Text dimColor>{` ${t.n}/${t.of}`}</Text>}
                    {!preview.isWhole && <Text dimColor>{`  ${isOpen ? '▾' : '▸'}`}</Text>}
                  </Text>
                )

                return (
                  <Box key={`tthought-${key}`} flexDirection="column" marginTop={1}>
                    <Box flexDirection="row">
                      {preview.isWhole ? (
                        header
                      ) : (
                        <Button key={`ttoggle-${key}`} plain onPress={toggle(key)}>
                          {header}
                        </Button>
                      )}
                      {t.nearCall && (
                        <Button key={`tjump-${key}`} plain dimColor onPress={jumpTo($, t.nearCall)}>
                          <Text>  ↗</Text>
                        </Button>
                      )}
                    </Box>
                    <Box marginLeft={3} flexDirection="column">
                      <Text>{isOpen ? t.text : preview.text}</Text>
                      {(isOpen || preview.isWhole) && (
                        <Button key={`task-${key}`} plain onPress={ask(turn, t.text)}>
                          <Text color="cyan">[💬 ask about this]</Text>
                        </Button>
                      )}
                    </Box>
                  </Box>
                )
              })}
            </Box>
          )
        })}
        {win.end < list.length && (
          <Box marginBottom={1}>
            <Text dimColor>{`… ${plural(list.length - win.end)} newer. Scroll the chat down to bring them back.`}</Text>
          </Box>
        )}
        <Box flexDirection="row">
          <Text dimColor>{`${thoughtCount} thought${thoughtCount === 1 ? '' : 's'}  `}</Text>
          {foldable.length > 0 && (
            <Button key="texpand-all" plain dimColor onPress={expandAll}>
              <Text>[expand all]</Text>
            </Button>
          )}
          {open.size > 0 && (
            <Button key="tcollapse-all" plain dimColor onPress={collapseAll}>
              <Text> [collapse all]</Text>
            </Button>
          )}
        </Box>
      </Box>
    )
  })
}
