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

test('thinking: a turn with thinking starts open: bright thoughts, calls folded to one line', async ($, on) => {
  engine(on)
  await oneTurn($)

  const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
  const head = (await ui.find({ type: 'Text', text: /Check the March invoices/ }))?.text
  expect(head).toMatch(/^▾ \d+:\d\d[ap]m · 1 thought, 1 call · "Check the March invoices"$/)
  expect((await ui.find({ type: 'Text', text: /^Totals first\.$/ }))?.text).toBe('Totals first.')
  // Folded: the rest of the thought isn't drawn yet, nor the calls one by one.
  expect(await ui.find({ type: 'Text', text: /one by one/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /1 call: Bash/ }))?.text).toBe('🔧 1 call: Bash ▸')
  expect(await ui.find({ type: 'Button', key: 'treveal-t1' })).toBeUndefined()
  // Empty thinking isn't drawn.
  expect(await ui.find({ type: 'Text', text: /no thinking shown/ })).toBeUndefined()

  await ui.press({ key: 'tgroup-calls:t1' })
  expect(await ui.find({ type: 'Button', key: 'treveal-t1' })).toBeDefined()
  await ui.unmount()
})

test('thinking: a turn with no thinking starts folded, and opens on a press', async ($, on) => {
  engine(on, {
    history: [
      { role: 'user', content: [{ type: 'text', text: 'run the tests' }] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'q' }, { type: 'tool_use', id: 'r1', name: 'Bash', input: { command: 'bun test', description: 'Run the tests' } }] },
    ],
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /run the tests/ }))?.text).toBe('▸ no thinking shown, 1 call · "run the tests"')
  expect(await ui.find({ type: 'Text', text: /1 call: Bash/ })).toBeUndefined()
  const head = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('thead-'))
  await ui.press({ key: head!.key! })
  expect((await ui.find({ type: 'Text', text: /1 call: Bash/ }))?.text).toBe('🔧 1 call: Bash ▸')
  await ui.unmount()
})

test('thinking: a thought unfolds to its full text and can be asked about', async ($, on) => {
  const fills: string[] = []
  engine(on, { fills })
  await oneTurn($)

  const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
  const toggle = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('ttoggle-'))
  await ui.press({ key: toggle!.key! })
  expect((await ui.find({ type: 'Text', text: /one by one/ }))?.text).toContain('Then the vendors')

  const ask = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('task-'))
  await ui.press({ key: ask!.key! })
  expect(fills[0]).toMatch(/^About your thinking at \d+:\d\d[ap]m \("Totals first\. Then the vendors, one by one\."\): $/)
  await ui.unmount()
})

for (const isRaised of [true, false]) {
  test(`thinking: 🔧 brings the Toolshed tab forward (${isRaised ? 'raised by focus' : 'by reopening'})`, async ($, on) => {
    const opens: unknown[] = []
    const closes: unknown[] = []
    engine(on, { opens })
    on('ui.panes', () => ({ value: [{ id: 'toolshed', title: 'Toolshed', isShown: isRaised, isFocused: false, isPlaced: true }] }))
    on('ui.close', (_: unknown, e: unknown) => {
      closes.push(e)
      return { value: undefined }
    })
    await oneTurn($)
    opens.length = 0

    const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
    await ui.press({ key: 'tgroup-calls:t1' })
    await ui.press({ key: 'treveal-t1' })
    expect(opens[0]).toEqual(expect.objectContaining({ id: 'toolshed', focus: true }))
    expect(closes.length).toBe(isRaised ? 0 : 1)
    expect(opens.length).toBe(isRaised ? 1 : 2)
    await ui.unmount()
  })
}

test('thinking: before any turn, the tab says where thinking will come from', async ($, on) => {
  engine(on, { history: [] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /No thinking yet/ }))?.text).toContain('ctrl+o')
  await ui.unmount()
})

test('thinking: a one-sentence thought can still be asked about', async ($, on) => {
  const fills: string[] = []
  engine(on, {
    fills,
    history: [
      { role: 'user', content: [{ type: 'text', text: 'Is this vendor real?' }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'The vendor is a shell company.', signature: 's9' },
          { type: 'tool_use', id: 't9', name: 'Bash', input: { command: 'whois example.com' } },
        ],
      },
    ],
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...THINKING, surface: 'terminal' })
  const toggle = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('ttoggle-'))
  await ui.press({ key: toggle!.key! })
  const ask = (await ui.findAll({ type: 'Button' })).find(b => b.key?.startsWith('task-'))
  await ui.press({ key: ask!.key! })
  expect(fills[0]).toBe('About your thinking ("The vendor is a shell company."): ')
  // Its text isn't drawn twice.
  expect((await ui.findAll({ type: 'Text', text: /^The vendor is a shell company\.$/ })).length).toBe(1)
  await ui.unmount()
})
