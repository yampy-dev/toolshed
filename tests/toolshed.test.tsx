import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'toolshed',
  component: 'Pane',
  requestId: 'toolshed',
  props: {
    title: 'Toolshed',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const ROW = {
  plugin: 'toolshed',
  component: 'ToolUse',
  requestId: 't1',
  props: {
    tool_use_id: 't1',
    tool: 'Bash',
    input: { command: 'git status' },
    isRunning: false,
    isErrored: false,
    isInterrupted: false,
    isExpanded: false,
  },
} as const

test('a call lands in the pane with its summary and output', async ($, on) => {
  on('command.register', () => ({ value: { command: 'toolshed' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {}, text: 'On branch main\nnothing to commit' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git status' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^Bash$/ }))?.text).toBe('Bash')
    expect((await ui.find({ type: 'Text', text: /git status/ }))?.text).toContain('git status')
    expect((await ui.find({ type: 'Text', text: /On branch main/ }))?.text).toContain('On branch')
    await ui.unmount()
  }
})

test('the transcript row shrinks to one line', async $ => {
  const ui = await $.ui.mount({ ...ROW, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /git status/ }))?.text).toBe('Bash  git status')
  await ui.unmount()
})

test('an edit folds its diff behind a click', async ($, on) => {
  on('command.register', () => ({ value: { command: 'toolshed' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({
    text: 'The file /a.txt has been updated successfully.',
    result: {
      filePath: '/a.txt',
      structuredPatch: [
        { oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [' one', '-two', '+two!', '+three'] },
      ],
    },
  }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/a.txt', old_string: 'two', new_string: 'two!\nthree' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /\+2 −1/ }))?.text).toContain('+2 −1')
  expect(await ui.find({ type: 'Code' })).toBeUndefined()

  await ui.press({ key: (await ui.find({ type: 'Button' }))!.key! })
  const code = await ui.find({ type: 'Code' })
  expect(code?.text).toContain('+two!')
  await ui.unmount()
})

const LONG = Array.from({ length: 12 }, (_, i) => `out line ${i + 1}`).join('\n')

async function seedLongBash($: any, on: any) {
  on('command.register', () => ({ value: { command: 'toolshed' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  const ids: string[] = []
  on('tool.call', (_: unknown, e: { tool_use_id: string }) => {
    ids.push(e.tool_use_id)
    return { result: {}, text: LONG }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'seq 12' })

  return ids
}

test('long output folds; expand all and collapse all work', async ($, on) => {
  await seedLongBash($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /out line 12/ })).toBeUndefined()
  await ui.press({ key: 'expand-all' })
  expect((await ui.find({ type: 'Code' }))?.text).toContain('out line 12')
  await ui.press({ key: 'collapse-all' })
  expect(await ui.find({ type: 'Code' })).toBeUndefined()
  await ui.unmount()
})

test('ask puts a readable reference at the cursor, and only when expanded', async ($, on) => {
  const fills: { text: string; mode?: string }[] = []
  on('prompt.fill', (_, e) => {
    fills.push(e)
    return { isFilled: true }
  })
  const id = (await seedLongBash($, on))[0]!
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Button', key: `ask-${id}` })).toBeUndefined()
  await ui.press({ key: `toggle-${id}` })
  await ui.press({ key: `ask-${id}` })

  expect(fills).toHaveLength(1)
  expect(fills[0]!.mode).toBe('insert')
  expect(fills[0]!.text).toContain('About the Bash seq 12')
  expect(fills[0]!.text).toContain(`call ${id}`)
  await ui.unmount()
})

// The kit can't stand in for scrolling the transcript itself, so this only
// checks the jump button is drawn for the call; the scroll is checked live.
test('each call gets a jump button', async ($, on) => {
  const id = (await seedLongBash($, on))[0]!
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: `jump-${id}` })).toBeDefined()
  await ui.unmount()
})

test('the empty pane says so', async $ => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toContain('No tool calls yet')
  await ui.unmount()
})

const RESULT = {
  plugin: 'toolshed',
  component: 'ToolResult',
  requestId: 'r1',
  props: {
    tool_use_id: 'r1',
    tool: 'Edit',
    output: { filePath: '/a.txt' },
    isErrored: false,
    isExpanded: false,
  },
} as const

test('a result block (diffs, output) is hidden from the chat, errors are not', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine result</Text>
  })

  const hidden = await $.ui.mount({ ...RESULT, surface: 'terminal' })
  expect(await hidden.find({ type: 'Text', text: /engine result/ })).toBeUndefined()
  await hidden.unmount()

  const errored = await $.ui.mount({ ...RESULT, props: { ...RESULT.props, isErrored: true }, surface: 'terminal' })
  expect(await errored.find({ type: 'Text', text: /engine result/ })).toBeDefined()
  await errored.unmount()

  const expanded = await $.ui.mount({ ...RESULT, props: { ...RESULT.props, isExpanded: true }, surface: 'terminal' })
  expect(await expanded.find({ type: 'Text', text: /engine result/ })).toBeDefined()
  await expanded.unmount()
})

test('the session opens the Toolshed tab last, so it is the one shown', async ($, on) => {
  const opened: string[] = []
  on('command.register', () => ({ value: { command: 'toolshed' } }))
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('session.messages', () => ({ value: [] }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // The opens run after the start resolves, one after another: let them land.
  for (let i = 0; i < 100 && opened.length < 3; i++) await Promise.resolve()
  expect(opened).toEqual(['toolshed-files', 'toolshed-thinking', 'toolshed'])
})
