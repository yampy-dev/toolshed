import { describe, expect, test } from 'claude-code/testing'

import { diffLines, MAX_EDITS, MAX_MIDDLE_LINES, toLines, unified, type Op } from '../hooks/linediff'

/** Apply an edit script: the old side and the new side it describes. */
function sides(ops: Op[]): { a: string[]; b: string[] } {
  return {
    a: ops.filter(op => op.kind !== '+').map(op => op.line),
    b: ops.filter(op => op.kind !== '-').map(op => op.line),
  }
}

describe('diffLines', () => {
  const cases: [string, string[], string[]][] = [
    ['identical', ['a', 'b'], ['a', 'b']],
    ['empty → lines', [], ['x', 'y']],
    ['lines → empty', ['x', 'y'], []],
    ['change in the middle', ['a', 'b', 'c', 'd'], ['a', 'B', 'c', 'd']],
    ['insert and delete', ['a', 'b', 'c', 'd', 'e'], ['a', 'c', 'd', 'X', 'e', 'f']],
    ['classic ABCABBA', 'ABCABBA'.split(''), 'CBABAC'.split('')],
  ]
  for (const [name, a, b] of cases) {
    test(`${name}: the script rebuilds both sides`, () => {
      const ops = diffLines(a, b)!
      expect(sides(ops)).toEqual({ a, b })
    })
  }

  test('finds a shortest script (ABCABBA → CBABAC takes 5 changes)', () => {
    const ops = diffLines('ABCABBA'.split(''), 'CBABAC'.split(''))!
    expect(ops.filter(op => op.kind !== ' ')).toHaveLength(5)
  })

  test('gives up on a huge change rather than using huge memory', () => {
    const half = MAX_EDITS / 2
    const a = Array.from({ length: half + 1 }, (_, i) => `a${i}`)
    const b = Array.from({ length: half }, (_, i) => `b${i}`)
    expect(diffLines(a, b)).toBeUndefined()
  })

  test('a big file with two far-apart edits still diffs (small change, wide span)', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `line ${i}`)
    const b = [...a]
    b[10] = 'edited 10'
    b[2990] = 'edited 2990'
    const ops = diffLines(a, b)!
    expect(sides(ops)).toEqual({ a, b })
    expect(ops.filter(op => op.kind !== ' ')).toHaveLength(4)
  })

  test('the time guard: a span past MAX_MIDDLE_LINES is skipped', () => {
    const a = Array.from({ length: MAX_MIDDLE_LINES + 1 }, (_, i) => `line ${i}`)
    const b = [...a]
    b[0] = 'first'
    b[MAX_MIDDLE_LINES] = 'last'
    expect(diffLines(a, b)).toBeUndefined()
  })

  test('a full rewrite right at the cap still diffs, every line changed', () => {
    const half = MAX_EDITS / 2
    const a = Array.from({ length: half }, (_, i) => `a${i}`)
    const b = Array.from({ length: half }, (_, i) => `b${i}`)
    const ops = diffLines(a, b)!
    expect(sides(ops)).toEqual({ a, b })
    expect(ops.filter(op => op.kind === ' ')).toHaveLength(0)
  })

  test('the shared head and tail stay out of the search but in the script', () => {
    const shared = Array.from({ length: 5000 }, (_, i) => `s${i}`)
    const a = [...shared, 'old', ...shared]
    const b = [...shared, 'new', ...shared]
    const ops = diffLines(a, b)!
    expect(sides(ops)).toEqual({ a, b })
    expect(ops.filter(op => op.kind !== ' ')).toHaveLength(2)
  })
})

describe('unified', () => {
  test('one hunk with 3 lines of context and correct ranges', () => {
    const a = ['1', '2', '3', '4', '5', '6', '7', '8', '9']
    const b = ['1', '2', '3', '4', 'FIVE', '6', '7', '8', '9']
    const u = unified(diffLines(a, b)!)
    expect(u.adds).toBe(1)
    expect(u.dels).toBe(1)
    expect(u.text).toBe(['@@ -2,7 +2,7 @@', ' 2', ' 3', ' 4', '-5', '+FIVE', ' 6', ' 7', ' 8'].join('\n'))
  })

  test('far-apart changes make separate hunks', () => {
    const a = Array.from({ length: 30 }, (_, i) => `l${i}`)
    const b = [...a]
    b[2] = 'X'
    b[25] = 'Y'
    const text = unified(diffLines(a, b)!).text
    expect(text.match(/^@@/gm)).toHaveLength(2)
  })

  test('a new file is all additions from line 1', () => {
    const u = unified(diffLines([], ['a', 'b'])!)
    expect(u.text).toBe('@@ -0,0 +1,2 @@\n+a\n+b')
  })

  test('no change, no hunks', () => {
    expect(unified(diffLines(['a'], ['a'])!).text).toBe('')
  })
})

test('toLines drops only the trailing newline', () => {
  expect(toLines('a\nb\n')).toEqual(['a', 'b'])
  expect(toLines('a\r\nb')).toEqual(['a', 'b'])
  expect(toLines('')).toEqual([])
  expect(toLines('\n')).toEqual([''])
})
