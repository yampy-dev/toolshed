export type CallStatus = 'running' | 'ok' | 'error' | 'denied'

export type ShedCall = {
  id: string
  tool: string
  /** One-line summary of the input: the command, the path, the pattern. */
  label: string
  status: CallStatus
  /** The first few lines of what the model read back. */
  preview: string[]
  /** The fuller output, when there is more than the preview shows (capped). */
  full?: string
  /** Set when the call ran inside a subagent. */
  agentId?: string
  startedAt: number
  ms?: number
  /** For Edit/Write: the change as unified-diff hunks, and its line counts. */
  diff?: { path: string; text: string; adds: number; dels: number; isCut: boolean }
}

/** One Edit/Write of a file, for the Files tab. */
export type FileTouch = { id: string; tool: string; at: number; adds: number; dels: number }

/** A file this session changed (Files tab), kept apart from the capped call list. */
export type FileRecord = {
  path: string
  lastAt: number
  /** Newest last, capped. */
  touches: FileTouch[]
  /** The file before this session first touched it ('' for a file it
   *  created); absent when unknown or too large to keep. */
  original?: string
  isNew?: boolean
}

/** One step of a turn in the Thinking tab: a thought (text '' when none was
 *  shown) or a tool call. */
export type Step = { kind: 'thought'; text: string } | { kind: 'tool'; id: string; tool: string; label: string }

/** One turn in the Thinking tab: the message that started it, and its steps in order. */
export type Turn = {
  /** Stable across reads: the turn's first step's identity. */
  key: string
  /** The message that started it, one line ('' for a continuation). */
  prompt: string
  /** When it started, or 0 when unknown (read back from older history). */
  at: number
  steps: Step[]
}

declare module 'claude-code' {
  interface PluginState {
    toolshed: {
      calls: Shaped<ShedCall[]>
      /** Keyed by the file's path as the tool reported it. */
      files: Shaped<Record<string, FileRecord>>
      /** Paths unfolded in the Files tab. */
      filesOpen: string[]
      /** When the Files tab was last started fresh (0: never, so "this session"). */
      filesFrom: number
      /** Paths hidden from the Files tab (× on a row), until touched again. */
      filesHidden: string[]
      /** Until when [start fresh] waits for its confirming second press; 0: not armed. */
      filesArmedUntil: number
      /** Tool-call ids whose transcript rows are on screen right now. */
      visible: string[]
      /** Tool-call ids whose details (the diff) are unfolded in the pane. */
      expanded: string[]
      /** The Thinking tab's trail: each turn's thoughts and tool calls, in order. */
      thinking: Shaped<Turn[]>
      /** Unfolded in the Thinking tab: thoughts (`<turn key>#<step index>`) and call groups (`calls:<first call id>`). */
      thinkingOpen: string[]
      /** Turn keys the person flipped from their starting state (open with thinking, else folded). */
      thinkingFlipped: string[]
    }
  }
}
