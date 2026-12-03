import type { On } from 'claude-code'

import type { CallStatus } from '../types'
import { STATUS_COLOR, STATUS_MARK, summarize } from './labels'
import type { ScrollSync } from './sync'

// The chat side: each tool row is redrawn as one quiet line, its result block
// is hidden (the pane holds it), and every row reports whether it's on screen
// so the pane can scroll along. ctrl+o (isExpanded) shows everything as usual.

export function registerTranscript(on: On, sync: ScrollSync): void {
  // The tool row: one quiet line, and a report of whether it shows.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    sync.note([e.props.tool_use_id], Boolean(e.props.onScreen))
    if (e.props.isExpanded) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const status: CallStatus = e.props.isRunning
      ? 'running'
      : e.props.isInterrupted
        ? 'denied'
        : e.props.isErrored
          ? 'error'
          : 'ok'
    const label = summarize(e.props.tool, (e.props.input ?? {}) as Record<string, unknown>)

    return (
      <Box flexDirection="row">
        <Text color={STATUS_COLOR[status]}>{STATUS_MARK[status]} </Text>
        <Text dimColor wrap="truncate">
          {e.props.tool}
          {label ? `  ${label}` : ''}
        </Text>
      </Box>
    )
  })

  // The result block under a tool row (where diffs and long output live) is
  // its own piece of the transcript, apart from the row. Hide it while rows
  // are slimmed: the Toolshed pane holds it. Errors stay in the chat, since
  // they often change what happens next.
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    sync.note([e.props.tool_use_id], Boolean(e.props.onScreen))
    if (e.props.isExpanded || e.props.isErrored) return next(e)
    const { Box } = $.ui.resolve(e)

    return <Box />
  })

  // Groups already draw one count line; keep it, but report their calls too.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    sync.note(
      e.props.calls.map(c => c.tool_use_id),
      Boolean(e.props.onScreen),
    )

    return next(e)
  })
}
