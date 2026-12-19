import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { readCalls } from './calls'

// Scroll sync: keeps the Toolshed pane scrolled to match the chat.
//
// Split in two on purpose:
// - `ScrollSync` holds the state and makes the decisions. It never touches
//   `$`, so it can be tested on its own.
// - `publishScroll` acts on those decisions through `$`. (The loader also
//   refuses `$` passed to a method, observed, while a function is fine.)

/** Tool-call ids whose transcript rows are on screen, as last published. */
const visible = atom({ plugin: 'toolshed', key: 'visible' } as const, [] as string[])

/** The ids of calls on screen in the chat, as last published. */
export async function readVisible($: EngineInterface): Promise<Set<string>> {
  return new Set(await read($, visible))
}

/** Where the pane should scroll: its end, or a call's row by id. */
export type ScrollTarget = { kind: 'end' } | { kind: 'call'; id: string }

/**
 * Which transcript rows are on screen, and where the pane last scrolled.
 *
 * Rows report as they draw, but a render hook may not write state, so they
 * call `note`, which only touches this object. A clock tick later takes the
 * changes and publishes them (`publishScroll`).
 *
 * Held in memory on purpose: a reload makes a new one, and the rows report
 * again on the next scroll.
 */
export class ScrollSync {
  private readonly onScreen = new Set<string>()
  private isDirty = false
  /** The call id last scrolled to the top, or 'end'. Avoids re-scrolling. */
  private lastTop: string | undefined

  /** From a render hook: these rows are, or aren't, on screen. */
  note(ids: readonly (string | undefined)[], isShown: boolean): void {
    for (const id of ids) {
      if (!id) continue
      if (isShown && !this.onScreen.has(id)) {
        this.onScreen.add(id)
        this.isDirty = true
      } else if (!isShown && this.onScreen.delete(id)) {
        this.isDirty = true
      }
    }
  }

  /** The on-screen ids if anything changed since the last take, else undefined. */
  takeChanges(): string[] | undefined {
    if (!this.isDirty) return undefined
    this.isDirty = false

    return [...this.onScreen]
  }

  /**
   * Where the pane should scroll now, given the main chat's calls in order,
   * or undefined to stay put (including when it's already there).
   */
  scrollTarget(callIds: readonly string[]): ScrollTarget | undefined {
    // Chat showing the newest call: go to the pane's very end, so a tall
    // expanded last call can be read to its bottom (and new calls follow).
    const newest = callIds[callIds.length - 1]
    if (newest && this.onScreen.has(newest)) {
      if (this.lastTop === 'end') return undefined
      this.lastTop = 'end'

      return { kind: 'end' }
    }

    // Otherwise bring the first on-screen call to the top of the pane.
    const top = callIds.find(id => this.onScreen.has(id))
    if (!top || top === this.lastTop) return undefined
    this.lastTop = top

    return { kind: 'call', id: top }
  }
}

/** From the clock: publish what changed, and scroll the pane to match. */
export async function publishScroll(
  $: EngineInterface,
  sync: ScrollSync,
  pane: string,
  thinkingPane?: string,
): Promise<void> {
  const ids = sync.takeChanges()
  if (!ids) return
  await update($, visible, () => ids)

  const mainCalls = (await readCalls($)).filter(c => c.agentId === undefined)
  const target = sync.scrollTarget(mainCalls.map(c => c.id))
  if (target?.kind === 'end') {
    // Not the Thinking tab: it gains nothing mid-turn (it's read once a turn
    // ends), and a tool call mustn't pull it away from a thought being read.
    // It moves to its end as a turn lands instead (thinking.tsx).
    void $.ui.scroll({ in: pane, to: 'end' })
  } else if (target?.kind === 'call') {
    void $.ui.scroll({ in: pane, to: { key: `call-${target.id}` }, block: 'start' })
    // The Thinking tab draws the same call as a tool line; one that isn't
    // there (a call with no turn read yet) just leaves the tab where it is.
    if (thinkingPane) void $.ui.scroll({ in: thinkingPane, to: { key: `treveal-${target.id}` }, block: 'center' }).catch(() => undefined)
  }
}
