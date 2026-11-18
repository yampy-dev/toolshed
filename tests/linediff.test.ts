import { describe, expect, test } from 'claude-code/testing'

import { diffLines, toLines, unified, type Op } from '../hooks/linediff'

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
    const a = Array.from({ length: 4000 }, (_, i) => `a${i}`)
    const b = Array.from({ length: 4000 }, (_, i) => `b${i}`)
    expect(diffLines(a, b)).toBeUndefined()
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
