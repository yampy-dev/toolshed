import { expect, test } from 'claude-code/testing'

import type { Turn } from '../types'
import type { ApiLike } from '../hooks/trail'
import { mergeTurns, parseTurns, previewOf, promptText, thoughtsOf } from '../hooks/trail'

const user = (text: string): ApiLike => ({ role: 'user', content: [{ type: 'text', text }] })
const results = (...ids: string[]): ApiLike => ({
  role: 'user',
  content: [
    ...ids.map(id => ({ type: 'tool_result', tool_use_id: id, content: 'ok' })),
    { type: 'text', text: '<system-reminder>a reminder</system-reminder>' },
  ],
})
const thought = (thinking: string, signature = `sig-${thinking}`) => ({ type: 'thinking', thinking, signature })
const tool = (id: string, name = 'Bash', input: object = { command: 'ls' }) => ({ type: 'tool_use', id, name, input })
const assistant = (...content: ApiLike['content'][number][]): ApiLike => ({ role: 'assistant', content })

test('trail: thoughts and tool calls come out in order, per turn', () => {
  const turns = parseTurns([
    user('Check the March invoices'),
    assistant(thought('Totals first. Then vendors.'), tool('t1', 'Read', { file_path: '/a/march.csv' })),
    results('t1'),
    assistant(thought(''), tool('t2', 'Grep', { pattern: 'acct 4471' })),
    results('t2'),
    assistant({ type: 'text', text: 'Two vendors share an account.' }),
    user('Thanks'),
    assistant({ type: 'text', text: 'Any time.' }),
  ])

  expect(turns.length).toBe(1)
  expect(turns[0]!.prompt).toBe('Check the March invoices')
  expect(turns[0]!.steps).toEqual([
    { kind: 'thought', text: 'Totals first. Then vendors.' },
    { kind: 'tool', id: 't1', tool: 'Read', label: '/a/march.csv' },
    { kind: 'thought', text: '' },
    { kind: 'tool', id: 't2', tool: 'Grep', label: 'acct 4471' },
  ])
})

test('trail: reminders are not the prompt, and tool results do not start a turn', () => {
  expect(promptText(user('<system-reminder>Current time: 5pm</system-reminder>\nHello there'))).toBe('Hello there')
  // A message that is only a reminder doesn't split the turn.
  const turns = parseTurns([
    user('Go'),
    assistant(thought('One.'), tool('t1')),
    user('<system-reminder>The user has not heard from you</system-reminder>'),
    assistant(thought('Two.'), tool('t2')),
  ])
  expect(turns.length).toBe(1)
  expect(turns[0]!.steps.length).toBe(4)
})

test('trail: a turn keeps the same key each read; redacted thinking shows as none', () => {
  const read = () => parseTurns([user('Go'), assistant({ type: 'redacted_thinking', data: 'xyz' }, tool('t1'))])
  expect(read()[0]!.key).toBe(read()[0]!.key)
  expect(read()[0]!.steps[0]).toEqual({ kind: 'thought', text: '' })
})

test('trail: merging keeps times and never loses steps it saw', () => {
  const a: Turn = { key: 'a', prompt: 'one', at: 100, steps: [{ kind: 'thought', text: 'kept' }] }
  // Read again with the thinking dropped: keep what was seen.
  const merged = mergeTurns([a], [{ key: 'a', prompt: 'one', steps: [] }, { key: 'b', prompt: 'two', steps: [] }], 500, 10)
  expect(merged[0]).toEqual(a)
  expect(merged[1]!.at).toBe(500)

  // History read back for the first time: only the newest gets the start time.
  const fresh = mergeTurns([], [{ key: 'x', prompt: '', steps: [] }, { key: 'y', prompt: '', steps: [] }], 900, 10)
  expect(fresh.map(t => t.at)).toEqual([0, 900])
  expect(mergeTurns(fresh, [{ key: 'z', prompt: '', steps: [] }], 1, 2).map(t => t.key)).toEqual(['y', 'z'])
})

test('trail: thoughts with text, numbered, each with the call nearest it', () => {
  const thoughts = thoughtsOf([
    { kind: 'thought', text: '' },
    { kind: 'thought', text: 'First.' },
    { kind: 'tool', id: 't1', tool: 'Bash', label: 'ls' },
    { kind: 'thought', text: 'Second.' },
    { kind: 'tool', id: 't2', tool: 'Read', label: 'a' },
    { kind: 'thought', text: 'Last, after every call.' },
  ])
  expect(thoughts).toEqual([
    { text: 'First.', index: 1, n: 1, of: 3, nearCall: 't1' },
    { text: 'Second.', index: 3, n: 2, of: 3, nearCall: 't2' },
    { text: 'Last, after every call.', index: 5, n: 3, of: 3, nearCall: 't2' },
  ])
  // A turn with no calls: nothing to jump to.
  expect(thoughtsOf([{ kind: 'thought', text: 'Alone.' }])[0]!.nearCall).toBeUndefined()
})

test('trail: a preview is about two lines, cut at a word', () => {
  expect(previewOf('**Short.** Fine.')).toEqual({ text: 'Short. Fine.', isWhole: true })
  const long = previewOf('word '.repeat(60))
  expect(long.isWhole).toBe(false)
  expect(long.text.endsWith('word…')).toBe(true)
  expect(long.text.length).toBeLessThanOrEqual(160)
})

test("trail: a shell call's own description is its label", () => {
  const [turn] = parseTurns([
    user('Go'),
    assistant(tool('t1', 'Bash', { command: 'bun test --bail', description: 'Run the tests' }), tool('t2', 'Bash')),
  ])
  expect(turn!.steps.map(s => (s.kind === 'tool' ? s.label : ''))).toEqual(['Run the tests', 'ls'])
})
