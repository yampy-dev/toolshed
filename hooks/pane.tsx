import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { ShedCall } from '../types'
import { readCalls } from './calls'
import { jumpTo } from './common'
import { askText, STATUS_COLOR, STATUS_MARK } from './labels'
import { readVisible } from './sync'
import { callCost, pickWindow } from './window'

// The Toolshed pane: every call in full, beside the chat. Each one folds open
// to its diff or longer output, jumps (↗) to its place in the chat, and can
// be asked about (💬). Calls on screen in the chat are marked with ▌.
//
// It draws a window of the calls, not all of them: the engine cuts a pane's
// text past 100,000 characters, which in a long session would cut off the
// newest calls (window.ts has the rule).

export const PANE = 'toolshed'

/** Tool-call ids whose details are unfolded in the pane. */
const expanded = atom({ plugin: 'toolshed', key: 'expanded' } as const, [] as string[])

/**
 * The call the window was last anchored on, or undefined while it follows
 * the newest. Kept so the window stays put while the chat shows a stretch
 * with no tool calls on screen. Module memory, not $.state: written while
 * drawing (which may not write state), and fine to lose on a reload.
 */
let lastAnchorId: string | undefined

/**
 * A call opened from another tab (the Thinking tab's 🔧), which the window
 * holds on until the chat scrolls: the call may be older than the window
 * would otherwise draw. `focusSeen` is the chat's on-screen set at the time.
 */
let focusId: string | undefined
let focusSeen = ''

/** Pause after showing the pane before scrolling it, so the call is drawn first. */
const REVEAL_SCROLL_MS = 150

/**
 * Show one call in the Toolshed tab: unfolded, inside the drawn window, and
 * scrolled to. For the Thinking tab's tool lines.
 */
export async function revealCall($: EngineInterface, id: string): Promise<void> {
  const call = (await readCalls($)).find(c => c.id === id)
  if (!call) {
    $.ui.toast("Toolshed: that call isn't in the Toolshed anymore (it keeps the newest 300). ↗ still finds it in the chat.")
    return
  }
  if (call.diff || call.full) await update($, expanded, ids => (ids.includes(id) ? ids : [...ids, id]))
  focusId = id
  focusSeen = [...(await readVisible($))].sort().join(' ')
  await showPane($)
  $.clock.after(REVEAL_SCROLL_MS, () => {
    // A failed scroll leaves the pane where it is: the call is still unfolded.
    void $.ui.scroll({ in: PANE, to: { key: `call-${id}` }, block: 'start' }).catch(() => undefined)
  })
}

/**
 * Bring the Toolshed tab to the front. Opening a pane that's already open
 * only retitles it, so: ask for focus, which raises the pane when the prompt
 * can give the keys; failing that, close it and open it again, which shows
 * it (it may move to the end of the tab row). A press is the person's own
 * input, so the reopen is placed at any width.
 */
async function showPane($: EngineInterface): Promise<void> {
  const args = { id: PANE, title: 'Toolshed', columns: 64 }
  await $.ui.open({ ...args, focus: true })
  const isShown = (await $.ui.panes()).some(p => p.id === PANE && p.isShown)
  if (isShown) return
  await $.ui.close({ id: PANE }).catch(() => undefined)
  await $.ui.open(args)
}

/** Where the window should sit: undefined to follow the newest call. */
function anchorFor(list: readonly ShedCall[], shown: ReadonlySet<string>): string | undefined {
  if (focusId !== undefined) {
    if ([...shown].sort().join(' ') === focusSeen && list.some(c => c.id === focusId)) return focusId
    focusId = undefined
  }
  const newest = list[list.length - 1]
  if (newest && shown.has(newest.id)) return undefined
  const first = list.find(c => shown.has(c.id))

  return first ? first.id : lastAnchorId
}

export function registerPane(on: On): void {
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Code } = $.ui.resolve(e)
    const agentId = e.props.view.agentId
    const list = (await readCalls($)).filter(c => c.agentId === agentId)
    const shown = await readVisible($)
    const open = new Set(await read($, expanded))

    const toggle = (id: string) => () =>
      update($, expanded, ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]))
    // A press is the person's own input, so the transcript may move for it.
    const jump = (id: string) => jumpTo($, id)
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

    // Only the calls that fit the text budget: around the chat's position, or
    // the newest when the chat is at its end.
    const anchorId = anchorFor(list, shown)
    lastAnchorId = anchorId
    const anchorAt = anchorId === undefined ? -1 : list.findIndex(c => c.id === anchorId)
    const win = pickWindow(
      list.map(c => callCost(c, open.has(c.id))),
      anchorAt >= 0 ? anchorAt : undefined,
    )
    const older = win.start
    const newer = list.length - win.end
    const plural = (n: number) => `${n} ${n === 1 ? 'call' : 'calls'}`

    return (
      <Box flexDirection="column">
        {older > 0 && (
          <Box marginBottom={1}>
            <Text dimColor>{`… ${plural(older)} older, not drawn here. Scroll the chat up to bring them in.`}</Text>
          </Box>
        )}
        {list.slice(win.start, win.end).map(call => {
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
                call.preview.map((line, i) => (
                  <Text key={`preview-${call.id}-${i}`} dimColor wrap="truncate">
                    {'   '}
                    {line}
                  </Text>
                ))}
              {call.diff && isOpen && (
                <Box flexDirection="column" marginLeft={3}>
                  <Code source={call.diff.text} format="diff" path={call.diff.path} />
                  {call.diff.isCut && <Text dimColor>… diff cut to fit (too long to show in full)</Text>}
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
        {newer > 0 && (
          <Box marginBottom={1}>
            <Text dimColor>{`… ${plural(newer)} newer. Scroll the chat down to bring them back.`}</Text>
          </Box>
        )}
        {toolbar}
      </Box>
    )
  })
}
