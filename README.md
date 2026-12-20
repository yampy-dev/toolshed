<img src=".claude-plugin/icon.png" alt="" width="96" align="right">

# Toolshed

A Claude Code mod that moves tool calls out of the chat and into a side pane that scrolls along with it. The conversation stays readable, and every command, file edit and search is still one glance away, in full.

![Toolshed beside the chat: one-line tool rows on the left, each call in full in the pane on the right](docs/toolshed.png)

## What it does

- **A quieter chat.** Each tool call in the transcript shrinks to one line: a status mark, the tool, and what it ran on. Diffs and long output move to the pane. Errors stay in the chat, since they usually change what happens next. `ctrl+o` still shows everything.
- **Every call in full, beside the chat.** The Toolshed pane lists each call with its status, timing and a short preview. Click one to unfold its diff or full output. `[expand all]` and `[collapse all]` work on the whole list.
- **Scrolls with you.** As you scroll the chat, the pane follows, and the calls on screen in the chat are marked `▌` in the pane.
- **Jump and ask.** `↗` jumps the chat to that call. On an unfolded call, `[💬 ask about this]` puts a reference to it in your prompt box at the cursor, so you can ask Claude about it without copying anything. Nothing is sent until you send it.
- **A Files tab.** Every file the session changed, most recently touched first. Each one unfolds to a combined diff (the file as the session found it vs. the file now) and a list of its edits, each with `↗` back to that moment in the chat.
- **A Thinking tab.** Claude's thinking as `ctrl+o` shows it, without switching back and forth: just the thinking, laid out like the Toolshed tab. Each turn opens with a thin divider (the message and its time); each thought is an entry with a short preview that unfolds to the full text and `[💬 ask about this]`. `↗` jumps the chat to the tool call nearest the thought. `[expand all]` and `[collapse all]` work on the whole list, and nothing opens or closes on its own.

Tool calls are quoted as they ran, shortened with a visible `…` when they're long, never reworded.

A big edit unfolded in the pane, while the chat keeps to one line for it:

![A 92-line edit unfolded as a diff in the Toolshed pane](docs/diff.png)

The Files tab, with one file unfolded to its diff and its list of edits:

![The Files tab: one file changed, its combined diff and the edits that made it](docs/files-tab.png)

## Install

Toolshed is a mod: a Claude Code plugin with a hooks module. Mods are an early-access Claude Code feature, and their API may change without notice.

Install it (Claude Code 2.1.275 or later):

```
/plugin install toolshed --marketplace yampy-dev/toolshed
```

Or load it from a folder, to work on it:

1. Clone the repository:
   ```sh
   git clone https://github.com/yampy-dev/toolshed.git
   ```
2. Load it, for one session:
   ```sh
   claude --plugin-dir /path/to/toolshed
   ```
   or for every session, by setting `CLAUDE_CODE_PLUGIN_DIRS` to the folder, in your environment or in the `env` block of your user `settings.json`. Separate several folders with `;` on Windows, `:` on macOS and Linux. It takes effect at the next session start.

In an interactive session, a mod loaded from a folder reloads by itself when its files change.

### Get the side pane

The pane sits **beside** the chat only in Claude Code's fullscreen layout. In the default layout it's drawn above the prompt instead. This is a Claude Code setting, not a terminal one, so it's the same in any terminal (iTerm2, Windows Terminal, and so on). Turn it on in your user `settings.json` (`~/.claude/settings.json`), alongside whatever else is there:

```json
{
  "tui": "fullscreen"
}
```

Then start a new session. The pane also needs room: a window at least 110 columns wide to dock beside the chat (`tput cols` shows yours). A wider window or a smaller font fixes a pane that stays above the prompt.

## Usage

The Toolshed pane and its Thinking and Files tabs open on their own when a session starts in a wide terminal (about 144 columns, or 110 once you've had them open). In the fullscreen layout they dock beside the chat; otherwise they're drawn above the prompt (see [Get the side pane](#get-the-side-pane)). `/toolshed` opens them at any width. Switch tabs with a click, or Tab onto one and press Enter.

## How it's built

| File | Job |
|---|---|
| `hooks/register.tsx` | The wiring: opens the panes, starts the scroll sync, gives each part its hooks |
| `hooks/calls.ts` | Records every tool call. Turns a tool's raw result into a preview, folded output or a diff |
| `hooks/transcript.tsx` | Slims the chat's tool rows. Each row reports whether it's on screen |
| `hooks/sync.ts` | Turns those reports into the pane's scroll position |
| `hooks/pane.tsx` | Draws the Toolshed pane |
| `hooks/files.tsx` | Draws the Files tab |
| `hooks/thinking.tsx` | Draws the Thinking tab |
| `hooks/trail.ts` | Reads each turn's thinking from the conversation history |
| `hooks/linediff.ts` | A small Myers line diff for the Files tab's combined diffs |
| `hooks/labels.ts`, `hooks/common.ts` | Shared labels and helpers |

What the panes draw from is kept in the session's state, so the list survives a reload of the mod. Each session has its own. Tests run with `claude plugin test .`.

## Known limits

- **Large changes skip the combined diff.** Past about 2,000 changed lines, the Files tab says so instead of drawing it, to keep it fast. Each edit's own diff still shows in the Toolshed pane.
- **Calls kept:** the most recent 300; turns in the Thinking tab, the most recent 200.
- **Thinking is what Claude Code keeps.** That's often a summary of the reasoning, and often nothing at all: the full reasoning isn't shown to the client. A turn whose thinking came back empty says "no thinking shown": it usually did think, but the text isn't visible. For more, ask Claude: that's what `[💬 ask about this]` is for.
- **Thinking arrives per turn.** The tab reads the history once a turn ends, rather than tapping the live stream (which would put the mod in the path of every reply as it's written).
- **Editing Toolshed itself:** while you edit the mod's own files, those edits show in the chat with their full diffs, because the mod is paused until it reloads. Anyone just using it never sees this.
- Built and tested in the terminal.

## License

[MIT](LICENSE)
