# Toolshed

A Claude Code mod that moves tool calls out of the chat and into a side pane that scrolls along with it. The conversation stays readable, and every command, file edit and search is still one glance away, in full.

<!-- Screenshot or GIF: the chat on the left with one-line tool rows, the Toolshed pane on the right following along. -->

## What it does

- **A quieter chat.** Each tool call in the transcript shrinks to one line: a status mark, the tool, and what it ran on. Diffs and long output move to the pane. Errors stay in the chat, since they usually change what happens next. `ctrl+o` still shows everything.
- **Every call in full, beside the chat.** The Toolshed pane lists each call with its status, timing and a short preview. Click one to unfold its diff or full output. `[expand all]` and `[collapse all]` work on the whole list.
- **Scrolls with you.** As you scroll the chat, the pane follows, and the calls on screen in the chat are marked `▌` in the pane.
- **Jump and ask.** `↗` jumps the chat to that call. `[💬 ask about this]` puts a reference to the call in your prompt box at the cursor, so you can ask Claude about it without copying anything. Nothing is sent until you send it.
- **A Files tab.** Every file the session changed, most recently touched first. Each one unfolds to a combined diff (the file as the session found it vs. the file now) and a list of its edits, each with `↗` back to that moment in the chat.

Tool calls are quoted as they ran, shortened with a visible `…` when they're long, never reworded.

## Install

Toolshed is a mod: a Claude Code plugin with a hooks module. You need a Claude Code version that supports mods.

1. Clone the repository:
   ```sh
   git clone https://github.com/yampy-dev/toolshed.git
   ```
2. Load it, for one session:
   ```sh
   claude --plugin-dir /path/to/toolshed
   ```
   or for every session, by setting `CLAUDE_CODE_PLUGIN_DIRS` to the folder (it takes a list).

Loaded from a folder this way, the mod reloads by itself when its files change.

## Usage

The Toolshed pane and its Files tab open when a session starts. If you close them, `/toolshed` opens both again. In the terminal they're tabs in the side dock: click a tab, or switch with `ctrl+x tab`.

## How it's built

| File | Job |
|---|---|
| `hooks/register.tsx` | The wiring: opens the panes, starts the scroll sync, gives each part its hooks |
| `hooks/calls.ts` | Records every tool call. Turns a tool's raw result into a preview, folded output or a diff |
| `hooks/transcript.tsx` | Slims the chat's tool rows. Each row reports whether it's on screen |
| `hooks/sync.ts` | Turns those reports into the pane's scroll position |
| `hooks/pane.tsx` | Draws the Toolshed pane |
| `hooks/files.tsx` | Draws the Files tab |
| `hooks/linediff.ts` | A small Myers line diff for the Files tab's combined diffs |
| `hooks/labels.ts`, `hooks/common.ts` | Shared labels and helpers |

State the panes draw from is kept in the session, so a reload keeps your history. Tests run with `claude plugin test .`.

## Known limits

- **Large changes skip the combined diff.** Past about 2,000 changed lines, the Files tab says so instead of drawing it, to keep it fast. Each edit's own diff still shows in the Toolshed pane.
- **Calls kept:** the most recent 300.
- **Editing Toolshed itself:** while you edit the mod's own files, those edits show in the chat with their full diffs, because the mod is paused until it reloads. Anyone just using it never sees this.
- Built and tested in the terminal.

## License

[MIT](LICENSE)
