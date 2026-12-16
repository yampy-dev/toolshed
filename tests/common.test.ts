import { describe, expect, test } from 'claude-code/testing'

import { clock, cutAtHunk, fitDiff, shortPath } from '../hooks/common'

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

describe('fitDiff', () => {
  const limits = { maxLines: 400, maxChars: 1_000, maxLineChars: 100 }

  test('small diffs pass through untouched', () => {
    const lines = ['@@ -1,2 +1,2 @@', ' a', '-b', '+B']
    expect(fitDiff(lines, limits)).toEqual({ lines, isCut: false })
  })

  test('a megabyte-long line (a minified file) is clipped, keeping its prefix', () => {
    const lines = ['@@ -1,1 +1,1 @@', `-${'x'.repeat(1_000_000)}`, `+${'y'.repeat(1_000_000)}`]
    const fit = fitDiff(lines, limits)
    expect(fit.isCut).toBe(true)
    expect(fit.lines[1]!.startsWith('-x')).toBe(true)
    expect(fit.lines[2]!.startsWith('+y')).toBe(true)
    expect(fit.lines.every(l => l.length <= limits.maxLineChars)).toBe(true)
    expect(fit.lines[1]!.endsWith('…')).toBe(true)
    // The header is left alone, so it still parses.
    expect(fit.lines[0]).toBe('@@ -1,1 +1,1 @@')
  })

  test('the total is cut by characters, at a hunk boundary', () => {
    // Two hunks of a header + 5 lines of 97 chars: ~1,010 chars, over the 1,000 budget.
    const hunk = (start: number) => [
      `@@ -${start},5 +${start},5 @@`,
      ...Array.from({ length: 5 }, (_, i) => ` ${'c'.repeat(95)}${i}`),
    ]
    const lines = [...hunk(1), ...hunk(50)]
    const fit = fitDiff(lines, limits)
    expect(fit.isCut).toBe(true)
    expect(fit.lines).toEqual(hunk(1))
    expect(fit.lines.join('\n').length).toBeLessThanOrEqual(limits.maxChars)
  })

  test('one hunk over the budget is cut mid-hunk, header recounted', () => {
    const body = Array.from({ length: 20 }, (_, i) => `+${'n'.repeat(90)}${i}`)
    const fit = fitDiff(['@@ -0,0 +1,20 @@', ...body], limits)
    expect(fit.isCut).toBe(true)
    const kept = fit.lines.length - 1
    expect(fit.lines[0]).toBe(`@@ -0,0 +1,${kept} @@`)
    expect(fit.lines.join('\n').length).toBeLessThanOrEqual(limits.maxChars)
  })

  test('the line cap still applies when lines are short', () => {
    const lines = ['@@ -1,10 +1,10 @@', ...Array.from({ length: 10 }, (_, i) => ` ${i}`)]
    const fit = fitDiff(lines, { maxLines: 5, maxChars: 100_000, maxLineChars: 100 })
    expect(fit.lines).toHaveLength(5)
    expect(fit.isCut).toBe(true)
  })
})
