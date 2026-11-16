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

test('the empty pane says so', async $ => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toContain('No tool calls yet')
  await ui.unmount()
})
