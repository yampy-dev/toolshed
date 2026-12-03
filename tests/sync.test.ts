import { describe, expect, test } from 'claude-code/testing'

import { ScrollSync } from '../hooks/sync'

// ScrollSync never touches the engine, so it's tested directly: no session.

describe('ScrollSync', () => {
  test('reports changes once, then nothing until something changes again', () => {
    const sync = new ScrollSync()
    expect(sync.takeChanges()).toBeUndefined()

    sync.note(['a', 'b'], true)
    expect(sync.takeChanges()).toEqual(['a', 'b'])
    expect(sync.takeChanges()).toBeUndefined()

    sync.note(['a'], true) // already on screen: no change
    expect(sync.takeChanges()).toBeUndefined()

    sync.note(['a'], false)
    expect(sync.takeChanges()).toEqual(['b'])
  })

  test('ignores rows without an id', () => {
    const sync = new ScrollSync()
    sync.note([undefined], true)
    expect(sync.takeChanges()).toBeUndefined()
  })

  test('newest call on screen: scroll to the end, once', () => {
    const sync = new ScrollSync()
    sync.note(['c3'], true)
    expect(sync.scrollTarget(['c1', 'c2', 'c3'])).toEqual({ kind: 'end' })
    expect(sync.scrollTarget(['c1', 'c2', 'c3'])).toBeUndefined()
  })

  test('otherwise: the first on-screen call goes to the top, once', () => {
    const sync = new ScrollSync()
    sync.note(['c2', 'c1'], true)
    expect(sync.scrollTarget(['c1', 'c2', 'c3'])).toEqual({ kind: 'call', id: 'c1' })
    expect(sync.scrollTarget(['c1', 'c2', 'c3'])).toBeUndefined()

    sync.note(['c1'], false)
    expect(sync.scrollTarget(['c1', 'c2', 'c3'])).toEqual({ kind: 'call', id: 'c2' })
  })

  test('nothing on screen: stay put', () => {
    expect(new ScrollSync().scrollTarget(['c1'])).toBeUndefined()
  })
})
