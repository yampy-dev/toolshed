import { expect, test } from 'claude-code/testing'

const THINKING = {
  plugin: 'toolshed',
  component: 'Pane',
  requestId: 'toolshed-thinking',
  props: {
    title: 'Thinking',
    isFocused: false,
    bodyColumns: 64,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const HISTORY = [
  { role: 'user', content: [{ type: 'text', text: 'Check the March invoices' }] },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'Totals first. Then the vendors, one by one.', signature: 's1' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git status' } },
    ],
  },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'clean' }] },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: '', signature: 's2' },
      { type: 'text', text: 'All clear.' },
    ],
  },
]

function engine(
  on: any,
  extra: { fills?: string[]; scrolls?: unknown[]; opens?: unknown[]; history?: unknown[] } = {},
) {
  on('command.register', () => ({ value: { command: 'toolshed' } }))
  on('ui.open', (_: unknown, e: unknown) => {
    extra.opens?.push(e)
    return { value: { isPlaced: true } }
  })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: {} }))
  on('clock.after', () => ({ value: {} }))
  on('session.messages', () => ({ value: extra.history ?? HISTORY }))
  on('tool.call', () => ({ result: {}, text: 'On branch main\nnothing to commit' }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', (_: unknown, e: { answer: string }) => ({ text: e.answer }))
  on('prompt.fill', (_: unknown, e: { text: string }) => {
    extra.fills?.push(e.text)
    return { isFilled: true }
  })
  on('ui.scroll', (_: unknown, e: unknown) => {
    extra.scrolls?.push(e)
    return {}
  })
}

async function oneTurn($: any): Promise<void> {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'Check the March invoices', turnId: 'u1' })
  await $.tool.call({ tool: 'Bash', command: 'git status', tool_use_id: 't1' })
  await $.turn.complete({ answer: 'All clear.', durationMs: 10, isAborted: false, turnId: 'u1', reason: 'answer' })
}

const LONG =
  'Two vendors share a bank account, which is the red flag. Acme Supply and A.S. Holdings both pay into the same ' +
  'account, and neither is on the approved list, so I will pull every March payment to it next.'

test('thinking: a turn shows its divider and each thought as an entry; no tool calls', async ($, on) => {
  engine(on)
  await oneTurn($)

  const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Check the March invoices/ }))?.text).toMatch(
    /^── "Check the March invoices"  \d+:\d\d[ap]m$/,
  )
  expect((await ui.find({ type: 'Text', text: /^ ◆ Thought/ }))?.text).toBe(' ◆ Thought')
  expect((await ui.find({ type: 'Text', text: /one by one/ }))?.text).toBe('Totals first. Then the vendors, one by one.')
  // No calls drawn, and an empty thought isn't drawn either.
  expect(await ui.find({ type: 'Text', text: /Bash|git status|🔧/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /no thinking shown/ })).toBeUndefined()
  // ↗ goes to the call nearest the thought.
  expect((await ui.findAll({ type: 'Button' })).some(b => b.key?.startsWith('tjump-'))).toBe(true)
  await ui.unmount()
})

test('thinking: a turn whose thinking came back empty says so under its divider', async ($, on) => {
  engine(on, {
    history: [
      { role: 'user', content: [{ type: 'text', text: 'run the tests' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'q' }, { type: 'tool_use', id: 'r1', name: 'Bash', input: { command: 'bun test' } }] },
    ],
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /run the tests/ }))?.text).toBe('── "run the tests"')
  expect((await ui.find({ type: 'Text', text: /no thinking shown/ }))?.text).toBe('   (no thinking shown this turn)')
  expect((await ui.find({ type: 'Text', text: /^0 thoughts/ }))?.text).toBe('0 thoughts  ')
  await ui.unmount()
})

test('thinking: a long thought previews, unfolds to its full text, and can be asked about', async ($, on) => {
  const fills: string[] = []
  engine(on, {
    fills,
    history: [
      { role: 'user', content: [{ type: 'text', text: 'Is this vendor real?' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: LONG, signature: 'L' }] },
    ],
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /red flag/ }))?.text).toMatch(/…$/)
  expect((await ui.findAll({ type: 'Button' })).some(b => b.key?.startsWith('task-'))).toBe(false)
  // No calls in the turn: no ↗.
  expect((await ui.findAll({ type: 'Button' })).some(b => b.key?.startsWith('tjump-'))).toBe(false)

  const toggle = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('ttoggle-'))
  await ui.press({ key: toggle!.key! })
  expect((await ui.find({ type: 'Text', text: /red flag/ }))?.text).toBe(LONG)
  const ask = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('task-'))
  await ui.press({ key: ask!.key! })
  expect(fills[0]).toMatch(/^About your thinking \("Two vendors share a bank account.*…"\): $/)
  await ui.unmount()
})

test('thinking: expand all and collapse all', async ($, on) => {
  engine(on, {
    history: [
      { role: 'user', content: [{ type: 'text', text: 'Go' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: LONG, signature: 'L1' }, { type: 'thinking', thinking: `${LONG} Again.`, signature: 'L2' }] },
    ],
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: / 1\/2$/ }))?.text).toBe(' 1/2')
  await ui.press({ key: 'texpand-all' })
  expect((await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('task-')).length).toBe(2)
  await ui.press({ key: 'tcollapse-all' })
  expect((await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('task-')).length).toBe(0)
  await ui.unmount()
})

test('thinking: before any turn, the tab says where thinking will come from', async ($, on) => {
  engine(on, { history: [] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /No thinking yet/ }))?.text).toContain('ctrl+o')
  await ui.unmount()
})
