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

declare module 'claude-code' {
  interface PluginState {
    toolshed: {
      calls: Shaped<ShedCall[]>
      /** Tool-call ids whose transcript rows are on screen right now. */
      visible: string[]
      /** Tool-call ids whose details (the diff) are unfolded in the pane. */
      expanded: string[]
    }
  }
}
