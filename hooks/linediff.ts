// A small line diff: Myers' algorithm (what git uses by default), producing
// unified-diff hunks in the format the pane's `Code format="diff"` draws.
// Used by the Files tab for a file's combined diff: as it was before this
// session first touched it, vs. now.

export type Op = { kind: ' ' | '-' | '+'; line: string }

/** Past this many differing lines (after trimming the shared head and tail),
 *  the diff is skipped: its memory grows with the square of the change
 *  (about 16MB at this cap, when every line differs). */
export const MAX_MIDDLE_LINES = 2_000

/** The edit script turning `a` into `b`, or undefined when too big to diff. */
export function diffLines(a: readonly string[], b: readonly string[]): Op[] | undefined {
  // Shared head and tail are the common case; keep them out of the search.
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) tail++

  const midA = a.slice(head, a.length - tail)
  const midB = b.slice(head, b.length - tail)
  if (midA.length + midB.length > MAX_MIDDLE_LINES) return undefined

  const ops: Op[] = []
  for (let i = 0; i < head; i++) ops.push({ kind: ' ', line: a[i]! })
  ops.push(...myers(midA, midB))
  for (let i = a.length - tail; i < a.length; i++) ops.push({ kind: ' ', line: a[i]! })

  return ops
}

function myers(a: readonly string[], b: readonly string[]): Op[] {
  const n = a.length
  const m = b.length
  const max = n + m
  if (max === 0) return []
  const off = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []

  for (let d = 0; d <= max; d++) {
    // Keep only diagonals -d..d: all that round d reached, and all the
    // backtrack reads from it. Index k of the trace is at k + d.
    trace.push(v.slice(off - d, off + d + 1))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[k - 1 + off]! < v[k + 1 + off]!) ? v[k + 1 + off]! : v[k - 1 + off]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[k + off] = x
      if (x >= n && y >= m) return backtrack(trace, a, b)
    }
  }

  return [] // unreachable: d = n + m always reaches the end
}

/** Walk the trace back from the end. `trace[d]` holds diagonals -d..d at k + d. */
function backtrack(trace: Int32Array[], a: readonly string[], b: readonly string[]): Op[] {
  const ops: Op[] = []
  let x = a.length
  let y = b.length
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d]!
    const k = x - y
    const prevK = k === -d || (k !== d && v[k - 1 + d]! < v[k + 1 + d]!) ? k + 1 : k - 1
    const prevX = d === 0 ? 0 : v[prevK + d]!
    const prevY = d === 0 ? 0 : prevX - prevK
    while (x > prevX && y > prevY) {
      ops.push({ kind: ' ', line: a[x - 1]! })
      x--
      y--
    }
    if (d > 0) {
      if (x === prevX) {
        ops.push({ kind: '+', line: b[y - 1]! })
        y--
      } else {
        ops.push({ kind: '-', line: a[x - 1]! })
        x--
      }
    }
  }

  return ops.reverse()
}

export type Unified = { text: string; adds: number; dels: number }

/** Unified-diff hunks (`@@ -a,b +c,d @@`) with `context` lines around changes. */
export function unified(ops: readonly Op[], context = 3): Unified {
  let adds = 0
  let dels = 0
  // Old and new line numbers (1-based) at each op.
  const oldNo: number[] = []
  const newNo: number[] = []
  let o = 1
  let n = 1
  for (const op of ops) {
    oldNo.push(o)
    newNo.push(n)
    if (op.kind !== '+') o++
    if (op.kind !== '-') n++
    if (op.kind === '+') adds++
    if (op.kind === '-') dels++
  }

  const changed = ops.map((op, i) => (op.kind === ' ' ? -1 : i)).filter(i => i >= 0)
  if (changed.length === 0) return { text: '', adds, dels }

  // Group changes whose context windows touch into one hunk.
  const hunks: [number, number][] = []
  let start = Math.max(0, changed[0]! - context)
  let end = Math.min(ops.length - 1, changed[0]! + context)
  for (const i of changed.slice(1)) {
    if (i - context <= end + 1) end = Math.min(ops.length - 1, i + context)
    else {
      hunks.push([start, end])
      start = Math.max(0, i - context)
      end = Math.min(ops.length - 1, i + context)
    }
  }
  hunks.push([start, end])

  const out: string[] = []
  for (const [s, e] of hunks) {
    const slice = ops.slice(s, e + 1)
    const oldLen = slice.filter(op => op.kind !== '+').length
    const newLen = slice.filter(op => op.kind !== '-').length
    // An empty side starts at the line before, as unified diffs write it.
    const oldStart = oldLen === 0 ? oldNo[s]! - 1 : oldNo[s]!
    const newStart = newLen === 0 ? newNo[s]! - 1 : newNo[s]!
    out.push(`@@ -${oldStart},${oldLen} +${newStart},${newLen} @@`)
    for (const op of slice) out.push(`${op.kind}${op.line}`)
  }

  return { text: out.join('\n'), adds, dels }
}

/** Split file text into lines the way diffs count them (no trailing empty). */
export function toLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split(/\r?\n/)
  if (lines[lines.length - 1] === '') lines.pop()

  return lines
}
