import { describe, expect, test } from 'claude-code/testing'

import type { ShedCall } from '../types'
import { callCost, CONTEXT_BEFORE, pickWindow, TEXT_BUDGET } from '../hooks/window'

const call = (over: Partial<ShedCall> = {}): ShedCall => ({
  id: 'x',
  tool: 'Bash',
  label: 'ls',
  status: 'ok',
  preview: [],
  startedAt: 0,
  ...over,
})

describe('callCost', () => {
  test('a folded call counts its preview; an unfolded one its full output or diff', () => {
    const c = call({ preview: ['aaaa'], full: 'f'.repeat(1000) })
    expect(callCost(c, false)).toBeLessThan(100)
    expect(callCost(c, true)).toBeGreaterThan(1000)
    const d = call({ diff: { path: 'p', text: 'd'.repeat(500), adds: 1, dels: 0, isCut: false } })
    expect(callCost(d, true)).toBeGreaterThan(500)
  })
})

describe('pickWindow', () => {
  test('everything fits: draws everything', () => {
    expect(pickWindow([10, 10, 10], undefined, 100)).toEqual({ start: 0, end: 3 })
    expect(pickWindow([10, 10, 10], 1, 100)).toEqual({ start: 0, end: 3 })
    expect(pickWindow([], undefined, 100)).toEqual({ start: 0, end: 0 })
  })

  test('following the newest: the oldest fall out', () => {
    // 10 calls of 30 each, budget 100: the newest 3.
    expect(pickWindow(Array(10).fill(30), undefined, 100)).toEqual({ start: 7, end: 10 })
  })

  test('anchored: a little context before the first on-screen call, then forward', () => {
    const w = pickWindow(Array(20).fill(10), 10, 50)
    expect(w).toEqual({ start: 10 - CONTEXT_BEFORE, end: 10 - CONTEXT_BEFORE + 5 })
    expect(w.start).toBeLessThanOrEqual(10)
    expect(w.end).toBeGreaterThan(10)
  })

  test('anchored near the end: spare room is filled with older calls', () => {
    // Anchor on the 2nd-to-last of 20; budget fits 5: still 5 drawn, ending at the newest.
    expect(pickWindow(Array(20).fill(10), 18, 50)).toEqual({ start: 15, end: 20 })
  })

  test('the anchor is always drawn, even when the context before it is huge', () => {
    // The 3 context calls alone are over budget: start at the anchor instead.
    const costs = [1, 1, 1000, 1000, 1000, 10, 10]
    const w = pickWindow(costs, 5, 100)
    expect(w.start).toBeLessThanOrEqual(5)
    expect(w.end).toBeGreaterThan(5)
  })

  test('one call over the budget alone is still drawn', () => {
    expect(pickWindow([10, 10, 999], undefined, 100)).toEqual({ start: 2, end: 3 })
    expect(pickWindow([10, 999, 10], 1, 100).end).toBeGreaterThan(1)
  })
})

// ── The pane, end to end ─────────────────────────────────────────────────

const PANE = {
  plugin: 'toolshed',
  component: 'Pane',
  requestId: 'toolshed',
  props: {
    title: 'Toolshed',
    isFocused: false,
    bodyColumns: 64,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

test('a long session draws the newest calls and says how many older ones are left out', async ($, on) => {
  on('command.register', () => ({ value: { command: 'toolshed' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  // Each call's preview is 4 lines of ~300 characters: 300 calls ≈ 370k chars.
  const line = 'o'.repeat(295)
  on('tool.call', () => ({ result: {}, text: [1, 2, 3, 4].map(i => `${i} ${line}`).join('\n') }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (let i = 0; i < 300; i++) await $.tool.call({ tool: 'Bash', command: `echo call-${i}` })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // The newest call is drawn; the oldest isn't.
  expect(await ui.find({ type: 'Text', text: /echo call-299$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /echo call-0$/ })).toBeUndefined()
  const hint = await ui.find({ type: 'Text', text: /older, not drawn here/ })
  expect(hint?.text).toMatch(/^… \d+ calls older/)
  // What's drawn fits the budget, with room under the engine's 100,000.
  const drawn = Number(/^… (\d+)/.exec(hint!.text)![1])
  expect(300 - drawn).toBeLessThan(TEXT_BUDGET / 1000)
  expect(300 - drawn).toBeGreaterThan(10)
  // The toolbar still counts every call.
  expect(await ui.find({ type: 'Text', text: /^300 calls/ })).toBeDefined()
  await ui.unmount()
})
