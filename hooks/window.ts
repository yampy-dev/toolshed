import type { ShedCall } from '../types'

// Which calls the Toolshed pane draws.
//
// The engine draws only the first 100,000 characters of a tree's texts (in the
// order written) and cuts the rest, and the pane lists calls oldest first, so
// in a long session the cut would land on the newest calls: the ones that
// matter. Its own advice is "to show more, draw the part in view". So the pane
// draws a window of calls that fits a text budget:
//
// - following the newest (the chat is at its end): from the newest call back,
//   as many as fit, so it's the oldest that fall out;
// - anchored where the chat is (the person scrolled up): from just before the
//   first call on screen there, forward, as many as fit.
//
// Kept free of drawing and of `$`, so it's tested on its own.

/** Characters of text the window may hold: under the engine's 100,000, with
 *  room for the toolbar, the hint lines and the rest of the frame. */
export const TEXT_BUDGET = 80_000

/** Calls drawn before the first on-screen one, so it isn't flush at the top. */
export const CONTEXT_BEFORE = 3

/** Per-call text the estimate leaves out (marks, timing, spacing, buttons). */
const OVERHEAD = 40

/** About how many characters of text a call adds to the pane when drawn. */
export function callCost(call: ShedCall, isOpen: boolean): number {
  const isFoldable = Boolean(call.diff || call.full)
  let n = OVERHEAD + call.tool.length + call.label.length
  if (isFoldable && isOpen) {
    n += (call.full?.length ?? 0) + (call.diff?.text.length ?? 0)
  } else {
    for (const line of call.preview) n += line.length + 3
  }

  return n
}

/** The calls to draw: indexes `start` (inclusive) to `end` (exclusive). */
export type CallWindow = { start: number; end: number }

/**
 * The window over calls with these costs (oldest first). `anchor` is the
 * index of the first call on screen in the chat, or undefined to follow the
 * newest. At least one call is always drawn, even one over the budget alone.
 */
export function pickWindow(costs: readonly number[], anchor: number | undefined, budget = TEXT_BUDGET): CallWindow {
  const n = costs.length
  if (n === 0) return { start: 0, end: 0 }

  if (anchor === undefined || anchor < 0 || anchor >= n) {
    let start = n - 1
    let used = costs[start]!
    while (start > 0 && used + costs[start - 1]! <= budget) used += costs[--start]!

    return { start, end: n }
  }

  // Anchored: a little context before the first on-screen call, then forward.
  let start = Math.max(0, anchor - CONTEXT_BEFORE)
  let end = start
  let used = 0
  while (end < n && (end === start || used + costs[end]! <= budget)) used += costs[end++]!
  // The context mustn't push the anchor out: if it did, start at the anchor.
  if (end <= anchor) {
    start = anchor
    end = anchor
    used = 0
    while (end < n && (end === start || used + costs[end]! <= budget)) used += costs[end++]!
  }
  // Room left at the end of the list: fill it with older calls instead.
  while (end === n && start > 0 && used + costs[start - 1]! <= budget) used += costs[--start]!

  return { start, end }
}
