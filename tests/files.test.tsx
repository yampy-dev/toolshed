import { expect, mock, test } from 'claude-code/testing'

import { when } from '../hooks/files'

const FILES = {
  plugin: 'toolshed',
  component: 'Pane',
  requestId: 'toolshed-files',
  props: {
    title: 'Files',
    isFocused: false,
    bodyColumns: 64,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const ORIGINAL = 'one\ntwo\nthree\nfour\n'
const NOW = 'one\nTWO\nthree\nfour\nfive\n'

const defaultDisk = (e: unknown) => (JSON.stringify(e).includes('a.ts') ? NOW : 'new file\n')

function engine(on: any, results: unknown[], disk: (e: unknown) => string = defaultDisk, isClockMocked = false) {
  on('command.register', () => ({ value: { command: 'toolshed' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  if (!isClockMocked) on('clock.every', () => ({ value: {} }))
  on('tool.call', () => ({ result: results.shift(), text: 'ok' }))
  on('fs.read', (_: unknown, e: unknown) => ({ value: disk(e) }))
}

/** Opens the Files tab on one edited file whose read fails; `size` undefined: the file is gone. */
async function unreadable($: any, on: any, size: number | undefined): Promise<string | undefined> {
  engine(on, [{ filePath: '/repo/big.ts', originalFile: 'one\n', structuredPatch: patch(['-one', '+ONE']) }], () => {
    throw new Error('read refused')
  })
  on('fs.stat', () => {
    if (size === undefined) throw new Error('ENOENT')
    return { value: { kind: 'file', size, mtimeMs: 0, isLink: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/big.ts', old_string: 'one', new_string: 'ONE' })
  const ui = await $.ui.mount({ ...FILES, surface: 'terminal' })
  await ui.press({ key: 'ftoggle-/repo/big.ts' })
  const text = (await ui.find({ type: 'Text', text: /no combined diff|gone from disk/ }))?.text
  await ui.unmount()

  return text
}

test('files: a file still there but over the read limit says why', async ($, on) => {
  expect(await unreadable($, on, 5_000_000)).toBe(
    "The file is there but couldn't be read (reads over 4 MiB are refused), so there's no combined diff.",
  )
})

test('files: a small file that fails to read does not blame its size', async ($, on) => {
  expect(await unreadable($, on, 100)).toBe("The file is there but couldn't be read, so there's no combined diff.")
})

test('files: a file that is really gone says so', async ($, on) => {
  expect(await unreadable($, on, undefined)).toBe('The file is gone from disk now.')
})

const patch = (lines: string[], oldStart = 1, newStart = 1) => [
  { oldStart, oldLines: lines.filter(l => !l.startsWith('+')).length, newStart, newLines: lines.filter(l => !l.startsWith('-')).length, lines },
]

test('files: newest first, combined diff vs. how the session found it, touches with jumps', async ($, on) => {
  const results = [
    // Edit 1 on a.ts: two → TWO. The tool reports the file before this edit.
    { filePath: '/repo/a.ts', originalFile: ORIGINAL, structuredPatch: patch([' one', '-two', '+TWO', ' three']) },
    // Write creating b.ts.
    { type: 'create', filePath: '/repo/b.ts', content: 'new file\n', structuredPatch: [], originalFile: null },
    // Edit 2 on a.ts: adds five. Its originalFile is the edited version; the
    // tab must keep the first one.
    { filePath: '/repo/a.ts', originalFile: 'one\nTWO\nthree\nfour\n', structuredPatch: patch([' four', '+five'], 4, 4) },
  ]
  engine(on, results)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/a.ts', old_string: 'two', new_string: 'TWO' })
  await $.tool.call({ tool: 'Write', file_path: '/repo/b.ts', content: 'new file\n' })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/a.ts', old_string: 'four', new_string: 'four\nfive' })

  const ui = await $.ui.mount({ ...FILES, surface: 'terminal' })
  // The brag: 2 files, +3 −1 written across all edits (a.ts +2 −1, b.ts +1), 1 created.
  expect((await ui.find({ type: 'Text', text: /2 files changed/ }))?.text).toBe('2 files changed · +3 −1 · 1 created')
  // a.ts was touched last, so it's listed first: 2 edits, +2 −1 in all.
  const first = await ui.find({ type: 'Text', text: /edits/ })
  expect(first?.text).toContain('/repo/a.ts')
  expect(first?.text).toContain('2 edits')
  expect(first?.text).toContain('+2 −1')

  await ui.press({ key: 'ftoggle-/repo/a.ts' })
  const combined = await ui.find({ type: 'Code' })
  expect(combined?.text).toContain('-two')
  expect(combined?.text).toContain('+TWO')
  expect(combined?.text).toContain('+five')
  expect(await ui.find({ type: 'Text', text: /net \+2 −1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Touches, newest first/ })).toBeDefined()
  // Both touches listed, each with its own ↗.
  expect((await ui.find({ type: 'Text', text: /\+1 −0/ }))).toBeDefined()
  await ui.unmount()
})

test('files: the combined diff follows the file when it changes on disk', async ($, on) => {
  let disk = 'one\nTWO\n'
  const results = [{ filePath: '/repo/c.ts', originalFile: 'one\ntwo\n', structuredPatch: patch([' one', '-two', '+TWO']) }]
  engine(on, results, () => disk)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/c.ts', old_string: 'two', new_string: 'TWO' })

  const ui = await $.ui.mount({ ...FILES, surface: 'terminal' })
  await ui.press({ key: 'ftoggle-/repo/c.ts' })
  expect((await ui.find({ type: 'Code' }))?.text).toContain('+TWO')

  // Someone edits the file outside the session; the next draw must not reuse the old diff.
  disk = 'one\nZWEI\n'
  await ui.press({ key: 'ftoggle-/repo/c.ts' })
  await ui.press({ key: 'ftoggle-/repo/c.ts' })
  const text = (await ui.find({ type: 'Code' }))?.text
  expect(text).toContain('+ZWEI')
  expect(text).not.toContain('+TWO')
  await ui.unmount()
})

test('files: empty state', async $ => {
  const ui = await $.ui.mount({ ...FILES, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toContain('No files changed yet')
  await ui.unmount()
})

test('files: last-touched is a fixed timestamp, with the date when not today', () => {
  const now = new Date(2026, 10, 18, 15, 0).getTime()
  expect(when(new Date(2026, 10, 18, 12, 41).getTime(), now)).toBe('12:41pm')
  expect(when(new Date(2026, 10, 18, 0, 5).getTime(), now)).toBe('12:05am')
  expect(when(new Date(2026, 10, 16, 15, 2).getTime(), now)).toBe('Nov 16, 3:02pm')
})

test('files: [start fresh] takes two presses, then the next edit sets a new starting version', async ($, on) => {
  const AFTER_FIRST = 'one\nTWO\nthree\nfour\n'
  const results = [
    // Before the fresh start: two → TWO.
    { filePath: '/repo/a.ts', originalFile: ORIGINAL, structuredPatch: patch([' one', '-two', '+TWO', ' three']) },
    // After it: four → four + five. Its originalFile is the file just before
    // this edit, which becomes the new starting version.
    { filePath: '/repo/a.ts', originalFile: AFTER_FIRST, structuredPatch: patch([' four', '+five'], 4, 4) },
  ]
  mock.clock(on, { now: Date.now() })
  engine(on, results, defaultDisk, true)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/a.ts', old_string: 'two', new_string: 'TWO' })
  const ui = await $.ui.mount({ ...FILES, surface: 'terminal' })

  // One press only arms it; nothing is cleared yet.
  await ui.press({ key: 'files-start-fresh' })
  expect(await ui.find({ type: 'Text', text: /press again to clear/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 file changed/ })).toBeDefined()

  // The second press clears.
  await ui.press({ key: 'files-start-fresh' })
  expect((await ui.find({ type: 'Text', text: /started fresh at/ }))?.text).toContain('No files changed since you started fresh')

  // The next edit brings the file back, measured from just before that edit.
  await $.tool.call({ tool: 'Edit', file_path: '/repo/a.ts', old_string: 'four', new_string: 'four\nfive' })
  expect((await ui.find({ type: 'Text', text: /since .* · newest first/ }))?.text).toMatch(/^since /)
  await ui.press({ key: 'ftoggle-/repo/a.ts' })
  const combined = (await ui.find({ type: 'Code' }))?.text ?? ''
  expect(combined).toContain('+five')
  expect(combined).not.toContain('-two') // the pre-fresh change is part of the new starting version
  await ui.unmount()
})

test('files: × hides a file, [show all] brings it back, and a new edit unhides it', async ($, on) => {
  const results = [
    { filePath: '/repo/a.ts', originalFile: ORIGINAL, structuredPatch: patch([' one', '-two', '+TWO', ' three']) },
    { type: 'create', filePath: '/repo/b.ts', content: 'new file\n', structuredPatch: [], originalFile: null },
    { filePath: '/repo/a.ts', originalFile: 'one\nTWO\nthree\nfour\n', structuredPatch: patch([' four', '+five'], 4, 4) },
  ]
  engine(on, results)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/a.ts', old_string: 'two', new_string: 'TWO' })
  await $.tool.call({ tool: 'Write', file_path: '/repo/b.ts', content: 'new file\n' })
  const ui = await $.ui.mount({ ...FILES, surface: 'terminal' })

  await ui.press({ key: 'fhide-/repo/a.ts' })
  expect(await ui.find({ type: 'Button', key: 'ftoggle-/repo/a.ts' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /hidden/ }))?.text).toContain('1 hidden')
  // Hiding tidies the view, not the record: the totals still count a.ts
  // (a.ts +1 −1, b.ts created +1).
  expect((await ui.find({ type: 'Text', text: /files changed/ }))?.text).toBe('2 files changed · +2 −1 · 1 created')

  // Even with every file hidden, the header and its totals stay.
  await ui.press({ key: 'fhide-/repo/b.ts' })
  expect((await ui.find({ type: 'Text', text: /files changed/ }))?.text).toBe('2 files changed · +2 −1 · 1 created')
  expect(await ui.find({ type: 'Text', text: /Every changed file is hidden/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /hidden/ }))?.text).toContain('2 hidden')

  await ui.press({ key: 'files-show-all' })
  expect(await ui.find({ type: 'Button', key: 'ftoggle-/repo/a.ts' })).toBeDefined()

  // Hide it again, then edit it: it's back on its own.
  await ui.press({ key: 'fhide-/repo/a.ts' })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/a.ts', old_string: 'four', new_string: 'four\nfive' })
  expect(await ui.find({ type: 'Button', key: 'ftoggle-/repo/a.ts' })).toBeDefined()
  await ui.unmount()
})

test('files: an armed [start fresh] goes back to normal when its 5 seconds are up', async ($, on) => {
  const clock = mock.clock(on, { now: Date.now() })
  engine(on, [{ filePath: '/repo/a.ts', originalFile: ORIGINAL, structuredPatch: patch([' one', '-two', '+TWO', ' three']) }], defaultDisk, true)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/a.ts', old_string: 'two', new_string: 'TWO' })
  const ui = await $.ui.mount({ ...FILES, surface: 'terminal' })

  await ui.press({ key: 'files-start-fresh' })
  expect(await ui.find({ type: 'Text', text: /press again to clear/ })).toBeDefined()

  // The window closes: the label says so without anyone touching it...
  await clock.advance(5_001)
  expect(await ui.find({ type: 'Text', text: /press again to clear/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /\[start fresh\]/ })).toBeDefined()

  // ...and a press now only arms it again: nothing is cleared.
  await ui.press({ key: 'files-start-fresh' })
  expect(await ui.find({ type: 'Text', text: /1 file changed/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /press again to clear/ })).toBeDefined()
  await ui.unmount()
})
