import { describe, expect, test } from 'claude-code/testing'

import { clock, cutAtHunk, shortPath } from '../hooks/common'

test('shortPath keeps the last three parts, either slash', () => {
  expect(shortPath('a/b/c')).toBe('a/b/c')
  expect(shortPath('/repo/src/hooks/files.tsx')).toBe('…/src/hooks/files.tsx')
  expect(shortPath('C:\\code\\toolshed\\hooks\\files.tsx')).toBe('…/toolshed/hooks/files.tsx')
  expect(shortPath(undefined)).toBe('')
})

test('clock reads like a person says it', () => {
  expect(clock(new Date(2026, 10, 18, 0, 5).getTime())).toBe('12:05am')
  expect(clock(new Date(2026, 10, 18, 12, 41).getTime())).toBe('12:41pm')
  expect(clock(new Date(2026, 10, 18, 15, 2).getTime())).toBe('3:02pm')
})

describe('cutAtHunk', () => {
  const diff = ['@@ -1,2 +1,2 @@', '-a', '+b', '@@ -9,2 +9,2 @@', '-c', '+d']

  test('short enough: untouched', () => {
    expect(cutAtHunk(diff, 10)).toEqual({ lines: diff, isCut: false })
  })

  test('cuts before the hunk that would overflow', () => {
    expect(cutAtHunk(diff, 5)).toEqual({ lines: diff.slice(0, 3), isCut: true })
  })

  test('one hunk longer than the cap: a hard cut, its header recounted to match', () => {
    const one = ['@@ -4,5 +4,4 @@', ' a', '-b', '+B', ' c', '-d', ' e']
    expect(cutAtHunk(one, 4)).toEqual({ lines: ['@@ -4,2 +4,2 @@', ' a', '-b', '+B'], isCut: true })
  })

  test('a hard cut that keeps no lines of one side starts that side a line earlier', () => {
    const one = ['@@ -3,3 +3,2 @@', '-x', '-y', '+X', '+Y', '-z']
    expect(cutAtHunk(one, 3)).toEqual({ lines: ['@@ -3,2 +2,0 @@', '-x', '-y'], isCut: true })
  })
})
