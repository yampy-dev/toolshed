import type { Register } from 'claude-code'

import { registerCalls } from './calls'
import { FILES_PANE, registerFiles } from './files'
import { PANE, registerPane } from './pane'
import { publishScroll, ScrollSync } from './sync'
import { backfillThinking, registerThinking, scrollThinkingTo, THINKING_PANE } from './thinking'
import { registerTranscript } from './transcript'

// Toolshed: the conversation stays in the transcript, the tools go in the shed.
//
// This file is the wiring: it opens the panes, starts the scroll sync, and
// hands each part its hooks. The parts:
//
//   calls.ts        records every tool call (the one writer of `calls`)
//   transcript.tsx  slims the chat's tool rows; rows report if they're on screen
//   sync.ts         turns those reports into the pane's scroll position
//   pane.tsx        draws the Toolshed pane
//   files.tsx       draws the Files tab (files this session changed)
//   thinking.tsx    draws the Thinking tab (thinking and tool calls, in order;
//                   trail.ts reads it from the history)
//
// Keep this the only module in hooks/hooks.json, with the rest imported, so
// the whole mod reloads together. Static imports only: the loader refuses
// `import()`. The loader also refuses (observed, not in the docs) `$` passed
// to a method, and `read`/`update` on an atom made in another file.

const SYNC_MS = 250

export const register: Register = on => {
  // Made per load: a reload starts it empty, and the rows report again.
  const sync = new ScrollSync()

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'toolshed',
      description: 'Open the Toolshed pane (tool calls beside the chat)',
    })
    // One after another, Toolshed last: the tab opened last is the one shown.
    // Not awaited, so the session's start doesn't wait on them.
    void (async () => {
      await $.ui.open({ id: FILES_PANE, title: 'Files', columns: 64 })
      await $.ui.open({ id: THINKING_PANE, title: 'Thinking', columns: 64 })
      await $.ui.open({ id: PANE, title: 'Toolshed', columns: 64 })
    })().catch(() => undefined)
    // A failed tick is dropped: the next scroll reports the rows again.
    $.clock.every(SYNC_MS, () =>
      publishScroll($, sync, PANE, id => void scrollThinkingTo($, id)).catch(() => undefined),
    )

    // Not awaited: reading history back shouldn't hold up the session's start.
    void backfillThinking($)
    return next(e)
  })

  on('command.run', { command: 'toolshed' }, async $ => {
    // Toolshed last, so it's the tab shown (as at the session's start).
    await $.ui.open({ id: FILES_PANE, title: 'Files', columns: 64 })
    await $.ui.open({ id: THINKING_PANE, title: 'Thinking', columns: 64 })
    await $.ui.open({ id: PANE, title: 'Toolshed', columns: 64 })

    return { text: 'Toolshed open (with its Thinking and Files tabs).' }
  })

  registerCalls(on)
  registerTranscript(on, sync)
  registerPane(on)
  registerFiles(on)
  registerThinking(on)
}
