# notes-keeping

A Claude Code mod: a session notes file that survives compaction, a notes panel, and a selection band.

## Install

Install the standalone CLI from the repository's published `main`. It requires Git, Bun, Python 3, and `lockf` on macOS or `flock` on Linux. The Codex popup also requires tmux 3.3 or newer.

```sh
git clone --branch main https://github.com/KakkoiDev/notes-keeping.git
./notes-keeping/bin/install-cli
notes-keeping version
```

The installer puts `notes-keeping` in `~/.local/bin` and the active package at `~/.local/share/notes-keeping/current`. Add `~/.local/bin` to `PATH` if needed. The installed CLI can run after the clone is removed. Use `notes-keeping update` to install a newer published revision from `main`. It reports when you already have the latest revision and leaves notes, settings, and the previous package intact if staging fails.

`notes-keeping --help` lists the commands. Every command takes `--help`, as in `notes-keeping todo add --help`, except
`notes-keeping codex`, where `--help` shows Codex's own help. Results go to stdout, and errors and progress to stderr.
`-q` or `--quiet` on a command that changes something prints only errors, and the ID of what it added. No command prints
colors. Exit code 0 means done, 1 that it was refused or failed, 2 that the command is typed wrong. `DEBUG=1` adds the
trace to an unexpected error.

### Claude Code

Add `~/.local/share/notes-keeping/current` as an absolute path in `CLAUDE_CODE_PLUGIN_DIRS` in your Claude Code settings. The native panel and selection band remain available.

### pi

```sh
pi install ~/.local/share/notes-keeping/current/hooks/pi.ts
```

Start pi again, or type `/reload`. `notes-keeping update` updates it too. `pi remove` with the same path takes it out. Tested with pi 0.87.1.

In pi, todos, previous notes, notes and kept texts work as described under [Commands](#commands):

- A new conversation, `/new` and a fork show the three newest previous notes above the prompt until your first message.
- After the agent loaded one, a summary of what came with it stands there until your next message.
- Your next message takes the waiting notes along, and pi says how many. A message that starts with `/` while the agent works does not; they wait for the one after.
- After a resume or a compaction the agent gets its todos and kept texts back.
- The agent is reminded once, before it finishes, of a todo it left `working` or a title it did not update.
- The agent cannot run a command `--as human` or write in the notes folder. This stops mistakes, not intent.

There is no panel in pi. For a note on selected text, use the [tmux key](#selected-text-in-tmux-for-any-agent). Outside tmux, run `notes-keeping note add` in another terminal in the same project. It goes to the project's newest conversation that has a list; `--session ID` names another, and `/session` in pi shows the ID.

### Codex CLI

From inside tmux, run:

```sh
~/.local/share/notes-keeping/current/bin/install-codex
notes-keeping codex
```

For the same behavior when typing `codex` in an interactive shell, add `alias codex='notes-keeping codex'` to your shell configuration. Launchers can call `notes-keeping codex` directly. Codex CLI runs its native `SessionStart` hook on the first turn. Trust the notes-keeping hooks through `/hooks`, then start the first turn to bind a new session to its exact note.

Inside tmux, the launcher uses Codex's `--no-daemon` flag when available so hooks inherit the source pane identity.

An older session can be registered once with `bin/notes-keeping-codex register-current <codex-session-id>` in its tmux pane. It resolves the note from the session ID.

The installer updates one marked block in `~/.tmux.conf` and loads that block into the running server. It preserves the existing `copy-command` and checks that the copy keys are compatible before extending them.

In Codex, todos, previous notes, notes and kept texts work as described under [Commands](#commands):

- A new conversation and `/new` show the three newest previous notes. Codex runs that hook with your first message, so
  they appear below it, not before. `codex exec` shows none.
- After the agent loaded one, Codex shows a summary of what came with it.
- Your next message takes the waiting notes along, and Codex says how many.
- After a resume or a compaction the agent gets its todos and kept texts back.
- The agent is reminded once, before it finishes. Codex shows the reminder as "Blocked by hook".
- The agent cannot run a command `--as human` or write in the notes folder. This stops mistakes, not intent.

Codex's sandbox lets the agent write only in the workspace, so it may not change a todo until you allow the command. To
allow the todo list from the start, use `notes-keeping codex --add-dir ~/.notes-keeping/.lists`.

After `notes-keeping update`, run `install-codex` again: Codex keeps its own copy of the plugin. Then trust the changed
hooks in `/hooks`. Tested with Codex 0.180.0.

### Copying in Codex

Codex takes the mouse itself, so mark text with the keyboard in tmux copy mode for the
[popup on selected text](#selected-text-in-tmux-for-any-agent). Or, on macOS, take it from the clipboard:

1. Press the tmux prefix, then Shift+P. This arms one look at the clipboard for this pane, for 30 seconds.
2. Copy: Cmd+C on a selection of the terminal, or `/copy` or Ctrl+O in Codex, then Enter in its copy picker.
3. Press the prefix, then Shift+N. The popup shows the copied text.

All apps share the clipboard, so check the text before you save it. Text marked in tmux comes first, then text copied in
tmux, then the clipboard. Only a change counter and the pane are stored before you choose.

### The notes file of a Codex conversation

It has the same format as the Claude Code plugin's.
While that file has open todos, the hook shows them to Codex with each message, with the command to change one.
These commands show and change the file:

```sh
bin/notes-keeping-codex --file /path/to/note.md show
bin/notes-keeping-codex --file /path/to/note.md add 'Ship the adapter'
bin/notes-keeping-codex --file /path/to/note.md status ITEM_ID in-progress
bin/notes-keeping-codex --file /path/to/note.md status ITEM_ID paused --reason 'waiting for review'
bin/notes-keeping-codex --file /path/to/note.md objective 'Deliver Codex support'
bin/notes-keeping-codex --file /path/to/note.md update 'Adapter tests pass'
bin/notes-keeping-codex --file /path/to/note.md important 'Keep this exact fact'
```

Each write commits in the notes directory's local git repository, just like the Claude Code plugin.
Status, add, objective, update, and important commands also append a `codex` action row to `# Logs`.
The existing panel and firstmate bridge continue to read the same file format.
When a session root has `config/notes-keeping-bridge`, add and status commands also send their shared-format change lines through its existing `notify` entry point.

Use the same commands from the installed CLI with `notes-keeping --file /path/to/note.md`. Those writes are attributed to the person using the CLI. Quote the text, or write its words without quotes: they become one text. Put `--` before a text that is itself `--help`.

License: MIT.

Session notes in `~/.notes-keeping/<date>-<time>-<project>-<session>.md`, committed in that folder's own git repository (never pushed). Sections: `# Objectives` (with `## Updates`), `# Todo`, `# Important`, `# Chat`.

## Commands

`/notes-keeping <subcommand>`. Session-note writes start a notes file when the session has none.

| Command | Does |
| --- | --- |
| `init [--new] [objectives]` | start this session's notes; text sets the objectives |
| `objectives <text>`, `update <text>` | set the objectives; once set, add an `[UPDATE]` under `## Updates` |
| `important [text]` | keep text, or the selected text (see [Notes and kept texts](#notes-and-kept-texts-for-any-agent)) |
| `reply <text>` | write a note on the selected text |
| `paste [--from <source>] [text]` | write a note on pasted text (a Slack message, an email); no text takes the clipboard. `--from` takes one word |
| `note <text>` | add a note to the last pasted text; each note is one more line |
| `todo [sync]` | list the todos of the conversation, then the numbered items of the notes file; `sync` adds new objectives and updates and follows firstmate now |
| `todo <number> <status>` | set an item of the notes file: `todo`, `in-progress`, `done`, `declined` or `paused <reason>` |
| `tasks list`, `tasks create <JSON>`, `tasks edit <id> <JSON>` | read and edit the shared local worklist |
| `history [n\|file\|path]` | list earlier notes or continue one by number, filename, or external path. Copies its objectives, updates, and open todo items with their statuses under a `Continuation of:` line. Objectives with only done or declined items stay behind |
| `show` (or `replies`), `hide` | open or close the panel |
| `debug` | the selection poll: its tick count, when it last ran, the live selection, and its last ten outcomes, each one saying why a selection opened the pane or did not |

To continue a note from outside the notes folder, run `/notes-keeping history ~/scratch/trimmed.md` or give an
absolute path. The command saves a copy under a generated history filename, leaves the source intact, and
continues the copy in the current session. `/notes-keeping history` reports skipped files with unrecognized
names. Selecting one by its exact filename shows the required format
`YYYY-MM-DD-HH-MM-<project>-<8 alphanumeric characters>[-<number>].md`.

### Todos for any agent

`notes-keeping todo` keeps a todo list per conversation. Any agent or script can call it:

```sh
notes-keeping todo add --title 'Write the import guide' --detail 'two pages'
notes-keeping todo set ID working
notes-keeping todo set ID stuck --reason 'waiting for your answer: CSV or JSON?'
notes-keeping todo set ID done          # or dropped
notes-keeping todo list                 # --all adds the done and dropped ones
```

- A todo starts as `new`. `stuck` needs a reason. Nothing is deleted.
- The conversation is `--session ID`, else `NOTES_KEEPING_SESSION`, else the session id that pi, Codex or Claude Code gives its agent's
  commands. Its list is created by its first todo. In a plain terminal the command uses the newest list of the same project.
- Every worktree of a git repository is the same project. Outside git, the project is the folder.
- `--as human` or `--as agent:NAME` says who acts. The default is `agent:claude`, `agent:codex` or `agent:pi`
  for a command that agent runs, else `human`. All three deny their agent a shell command with `--as human`. This stops
  mistakes, not intent.
- `--request ID` makes a repeat harmless: the same id answers what it answered the first time.
- `--json` prints JSON.

The lists and their action log are in `.lists/lists.sqlite` under the notes directory. They are separate from the
session notes shown in the panel and from the shared worklist (`notes-keeping tasks`): nothing is copied between them.

### Previous notes for any agent

```sh
notes-keeping notes list                # the three newest earlier conversations of this project; --all for every one
notes-keeping notes load 1              # continue one here, by its number in that list or its ID; without either, the newest
notes-keeping notes unload              # undo that
notes-keeping notes title 'export half done, waiting on test data'
```

- Loading brings back the title, the open todos with their reasons, and the kept texts. Closed todos are a count.
  Chat, updates and the log stay behind.
- A loaded todo is the same item, not a copy: a change shows in both conversations. New todos stay in the
  conversation that added them, and unloading puts everything back as it was.
- A conversation that loaded another is offered in its place. One with no open todo, kept text or waiting note is left
  out.
- A question that blocks work goes on a todo, as the reason of `stuck`, and comes back with it. A question tied to no
  todo does not come back.
- The printed text stays under 10,000 characters: the oldest todos become a count.

In Claude Code, a new conversation (also after `/clear`) shows the three newest above the prompt until your first
message, and tells the agent what "load 1" means. Each has its time if it is from today, else its date, then its title
and what is in it: `2 open, 1 kept, 1 note`. A title of one or two words has its first open todo behind it. After a load,
`Loaded:` with the todos, kept texts and notes that came stands there until your next message: five lines at most, and
the last one counts the rest. A resumed conversation and a `claude -p` run show nothing.
`NOTES_KEEPING_OFFER=off` hides it: set it for agents a program starts.

A conversation that has a todo list is told, with each message of yours, which of its todos someone else changed since
the last one. After a resume or a compaction it gets the whole list and the kept texts again. Hooks for other agents can print
the same with `notes-keeping context --changes` and `notes-keeping context --full`.

When an agent is about to finish, it is reminded if it changed a todo without writing a new title, or left a todo it set
to `working`. Each change is reminded of once. `notes-keeping turn-end` prints the same for other agents' hooks.

Session notes files written by the panel are listed too, matched by the project's folder name, because that is all
their file name holds. Loading one reads it once into the store; the file is not changed, and later edits to it are not
read. A `[!]` item has no reason in the file, so it loads as `stuck (blocked in the old notes)`.

### Notes and kept texts for any agent

```sh
notes-keeping note add --quote 'The limit is 100 a minute.' --text 'Is that per user?'
notes-keeping keep --text 'Deploys run from main only.'
notes-keeping notes show                # the waiting notes, the kept texts and their ids
notes-keeping note edit ID --text 'Per user or per team?'
notes-keeping note remove ID            # or: keep remove ID; restore puts it back
notes-keeping note send                 # print the waiting notes and mark them sent
```

- A note is your remark on a part of the agent's reply. It waits, then goes out once with your next message.
  `context --changes` prints the waiting notes, marks them sent, and says `2 notes sent.` on standard error. Those over 10,000 characters wait for the message
  after.
- A kept text comes back after a resume, a compaction and a load.
- Loading earlier notes takes their waiting notes along.
- A note or kept text is at most 4,000 characters, a quote 20,000. An agent adds one only when you ask.
- Only you change or remove one: these commands refuse an agent. A sent note cannot be edited or removed.

### Selected text in tmux, for any agent

```sh
notes-keeping tmux install              # once; not needed after install-codex
```

1. Mark text in tmux copy mode, or copy it there with the mouse or a copy key in the last 30 seconds.
2. Press the tmux prefix, then Shift+N. A popup shows the text.
3. `n` writes a note on it, `i` keeps the text, Esc cancels.

The note is drawn as it will be saved, with a cursor that the arrows, Home and End move. Enter saves it, Ctrl+J starts a
new line, and Ctrl+S saves too. A pasted text of several lines stays one note. Esc asks before it drops a text.

Without marked or copied text, the same key lists the waiting notes and the kept texts, with the number of open todos:
Up and Down (or `k` and `j`) move, `n` writes a note on the text in the clipboard, `s` sends the waiting notes, `e` edits
a note, `x` removes, `u` undoes the last removal, Esc or `q` closes. The text a note is on shows under the selected note.

Claude Code takes the mouse itself, so tmux does not see a highlight there: copy the text, press the prefix, then Shift+N, then `n`.

- `n` reads the clipboard with `pbpaste`, so it works on macOS only.
- `s` pastes the waiting notes into the pane's prompt and presses Enter. A text you had begun there goes out with them.
- Where no conversation is named on the pane, `s` pastes without Enter and says so.
- When a shell runs in the pane, or the agent takes no text because it shows a dialog, the notes keep waiting.

`?` or `h` in either popup lists its keys and says how notes reach the agent.

- A note names the conversation it is for by its title. pi and Claude Code name theirs on the tmux pane when they start, Codex
  with your first message. In a pane where none is named, it is the newest conversation of the pane's project that has a
  list, and the popup says so.
- The popup takes 70% of the width and half the height, at least 16 rows. In a terminal of less than 100 columns it
  takes 90% of the width.
- The name stays on the pane after the agent ends, until another pi, Codex or Claude Code starts there.
- `notes-keeping tmux uninstall` takes the key out. Restart tmux to get the earlier bindings back.
- Versions up to 24 December 2026 ran a background service for a larger popup. After the update, `notes-keeping stop`
  ends one that still runs.
- A note goes out with your next message in pi, Codex and Claude Code. For another agent, `notes-keeping note send`
  prints it.

In Claude Code, `n` and `i` on selected text write here too, and the panel lists both. Text that older versions
put under `# Important` stays in the session notes file and is shown there too.

## The panel

Toggle with ctrl+q (see below), `/notes-keeping show` / `hide`, or the `Notes` button under the prompt. Esc closes it. On a panel that is open while the prompt holds the keyboard (you clicked or typed there), ctrl+q and the `Notes` button hand the panel the keyboard instead of closing it; with a draft in the prompt Claude Code gives a panel no keyboard, so then they close it, and ctrl+x tab moves the keyboard to the panel.

Top to bottom:

1. `Not picked up by firstmate`, when there is something (see [Picked up by firstmate](#picked-up-by-firstmate)).
2. The waiting notes, with the text each one is on in quote marks. Tab to one, edit it, Enter saves it; `[remove]` takes it out.
3. The kept texts, each with `[remove]`.
4. What the notes file holds under `# Important`.
5. The keys that do something now.

| Key | Does |
| --- | --- |
| `s` | Move to prompt: put every waiting note into the prompt box and record them in `# Chat`; the keyboard moves to the prompt with them, so Enter sends them (ctrl+x tab returns to the panel) |
| `u` | after a `[remove]`: puts back the note or kept text removed last |
| `b` | from a note opened by its mark in the transcript: back to the list; from the help: back to where you were |
| `h` | Help: how to send the notes, and every key of the panel |

Every key is also clickable, and a click leaves the keyboard in the panel. Notes added from a terminal appear there within 5 seconds.

The panel shows no todos: the status line counts the open ones, and `/notes-keeping todo` or the agent lists them.

`s` moves the keyboard to the prompt because Claude Code takes the keyboard from a panel whenever the prompt's text changes, and gives no panel the keyboard while the prompt holds a draft. ctrl+x tab moves it back to the panel (pressed again when a bar above the prompt takes it first).

The status line says what your next message takes along, then the open todos of the conversation: `2 notes go out with your next message · 3 open, 1 stuck`. The stuck ones are among the open ones. When the message goes out, a line says `2 notes sent.`

## Selection pane

Select text in the transcript and hold still. The Selection pane opens (text selected inside the notes panel or the Selection pane itself does not open it; a note left open behind the Notes tab gives way to a new selection):

| Key | Does |
| --- | --- |
| `n` | Note: the box shows the whole selected text, wrapped (the pane grows to 12 rows, then scrolls); type the note, Enter saves it |
| `i` | Keep: the selected text comes back after a resume, a compaction and a load |
| Esc | leave it |

Any other key hands the keyboard back to the prompt and closes the pane. The pane is opened by a timer, not by a key press, so the terminal seats it only from 144 columns (110 once you have opened it yourself and not closed it by hand). Below that the same actions are a bar above the prompt on keys `1` Note, `2` Keep, `3` Dismiss, and a toast says so once per session with the width it needs.

Leaving the pane never blocks the next selection: Esc, the close mark, `i`, a saved note, the Ctrl+q chord, switching tabs, and a click in the transcript (which also closes an open note) each leave the next selection free to open the menu. Selecting the same text again after Esc opens the menu once the poll (every 600 ms) has read any other text in between, as it does during a drag; a re-selection quicker than that (a double click on the same word) does nothing while the terminal still holds the old selection, because the plugin cannot tell it from a retained one. An empty note keeps the box open.

Waiting notes go out ahead of your next message, typed here or sent from your phone, unless you moved them into the prompt first with `s`. They are saved: a conversation that ends before your next message still has them when it is resumed or loaded. After `/clear` they stay with the old conversation. When a note cannot be saved (over 4,000 characters, or the store is locked), a toast says so and it waits until the session ends. Notes on pasted text are not saved.

## Pasted text

Text from outside the session, such as a Slack message, goes to Claude with your notes on it:

1. `/notes-keeping paste --from Slack <the message>` (or copy it and run `/notes-keeping paste`).
2. `/notes-keeping note <text>` once per note, or edit the notes in the panel, where the entry is the line `Pasted from Slack: "..."` with its notes in the field under it.
3. Press Enter on your next message (or `s` in the panel): Claude gets the text and its notes as one block ahead of what you typed, and `# Chat` records the same block:

```
[PASTED from Slack]
Can we ship Friday?
[USER] QA owner is out this week
ask for the QA list

what should I answer?
```

### Marks on text with a note

A note on text selected inside one block of Claude's reply is anchored there. While it waits, that text in the transcript is magenta, with `[note waiting]` behind it. Once your message took it along, the text is drawn as before, with a dim `[note sent]`. A plain click on its line opens the panel at the note: the quoted text, your words, and whether it still waits (`b` goes back). A line holding several notes opens the first; each other one has an `also: <quoted text>` button under the line. The mark comes back after scrolling, a resize and `--continue`. A selection that runs over a mark leaves the mark out.

In `# Chat` the anchor follows the quoted text: `[AI_AGENT] brown fox <!-- note:s12 row:<message id> at:0 -->`. `note` is the note's id, `row` is the transcript row the text was selected in and `at` which occurrence of the text in that row; leave the comment in place when you edit the file. The prompt Claude receives carries the pair without it.

A note on text that already holds a pair (a note on a note) keeps the quoted tags apart from the pair's own: a line of quoted or pasted text that opens with `[AI_AGENT] ` or `[USER] ` gets a backslash, `\[USER] show me`, as a heading line does. The note reads back with the text as selected.

Limits:

- Only Claude's reply text is marked; your own prompts, tool rows and a selection over several rows (which has no row) keep a note without a mark.
- The terminal reports no position inside a row, so when the same text appears twice in one block the first note marks the first occurrence, a second note on the same text the next one. Text an earlier note already marks stays that note's.
- Text in a fenced code block is not marked, though a selection may run through one. A mark that would cut a code span, bold or a link grows to hold it whole.
- The mark takes over the drawing of that block: the plugin draws it with the engine's markdown renderer and the reply bullet (`⏺`). A line holding a mark is drawn as one button with its inline bold, italic, strikethrough and code styling; a link on it shows its label only and is not clickable. Clicks need the fullscreen terminal.
- Rows from before a compaction are not drawn after `--continue`, so their notes stay in the file without a mark.

## Todo list

### Shared local worklist

Claude Code, the installed CLI and the browser dashboard share one worklist under `NOTES_KEEPING_DIR`
(`~/.notes-keeping` by default). Use the same directory in each surface.

```sh
notes-keeping tasks list
notes-keeping tasks create 'Review the draft' --destination private --date 2027-03-01
notes-keeping tasks edit ID --title 'Review the final draft' --status in-progress --destination team
notes-keeping tasks edit ID --date none
notes-keeping dashboard
```

In a terminal the CLI prints one line per task, starting with its stable ID. Into a pipe it prints JSON. `--json` and
`--plain` choose one of the two anywhere. Open the dashboard URL printed by the command (port 4370 by default).
Choose **New task** or select a task row to edit the title, destination, status and date. Reload to pick up edits
from another surface. Without Notion sync, `team` is only a local destination label.

In Claude Code, use `/notes-keeping tasks list`,
`/notes-keeping tasks create {"title":"Review the draft"}`, or
`/notes-keeping tasks edit ID {"status":"done","date":null}`. The first prompt of a new session includes
the current open shared tasks with their IDs. `/notes-keeping todo` still works
with the session note.

On first use, the worklist imports Todo rows from recognized notes files, retaining existing IDs. If several
notes carry the same ID, the newest note supplies its initial fields. A row without an ID receives the same ID
the Todo writer would assign. Imports and shared edits leave the source Markdown intact. New and changed Todo
rows from session notes enter the worklist. Removing an item from a session note leaves its shared task available.
Each task change adds a journal entry in the same transaction as the task update. Both are stored in
`.worklist/tasks.sqlite` under the configured notes directory.

When starting the dashboard or CLI outside the checkout that configures the Firstmate bridge, set
`NOTES_KEEPING_BRIDGE` to the same bridge executable used by the session. The worklist reads Firstmate status
by task ID so a shared title edit keeps the link and a recorded done outcome can close the task.

### Notion sync for team tasks

Team tasks can be published to one Notion data source through the official Notion CLI, `ntn`. Sign in with
`ntn login` (or set `NOTION_API_TOKEN`), then write `.worklist/notion.json` under the notes directory. It holds real
identifiers, so it stays on your machine:

```json
{
  "dataSource": "<data source ID>",
  "identity": { "user": "<your Notion user ID>", "workspace": "<workspace ID, optional>" },
  "properties": { "title": "Name", "status": "Status", "date": "Due", "assignee": "Assignee", "localId": "Local ID" },
  "statuses": { "todo": "Not started", "in-progress": "In progress", "done": "Done" }
}
```

`properties` names the data source's title, status, date, people and text properties. `statuses` maps each local
status you use to a Notion status option; a task in an unmapped status needs attention instead of being sent.

```sh
notes-keeping tasks sync              # one pass: check identity, import, then send queued changes
notes-keeping tasks sync --watch 60   # keep syncing every 60 seconds
notes-keeping tasks resolve ID --keep local|remote
```

- Local edits apply at once. A shared edit to a team task (title, status, date) is queued in the same transaction,
  so the queue survives a crash or restart. Private tasks, pause reasons and session notes are never sent.
- Each pass first reads `v1/users/me` and stops before any other request when the user or workspace differs from
  `identity`. `--watch` exits on a mismatch.
- A new page carries the task ID in the `localId` property. A retry looks the ID up before creating, so a create
  interrupted after Notion stored it links that page instead of making a second one. Every write is read back.
- Notion changes to linked pages, and pages assigned to `identity.user`, are imported: status, due date and
  assignee. Each is merged against the last state both sides confirmed. A field changed on both sides marks the task
  **Needs attention** and changes neither side until `tasks resolve` keeps one of them.
- The CLI JSON, the Claude Code rows and the dashboard's Notion column show each team task as Pending, Synced (with
  the page link) or Needs attention.

### Previous working day recap

```sh
notes-keeping tasks recap                     # tasks completed on the previous working day
notes-keeping tasks recap --today 2027-03-01
```

The recap reads the journal: tasks moved to done on the previous working date, in local time, and not reopened
since. `.worklist/calendar.json` sets the work calendar, for example
`{ "workdays": [1, 2, 3, 4, 5], "holidays": ["2027-01-01"] }` (0 is Sunday). Without it, Monday to Friday are
working days.

### Session notes

The session list lives in the notes file under `# Todo`, between `## Updates` and `# Important`. A file without the section
gets it on the first todo write; the heading layout of older and hand-edited files is read as before.

```
# Todo

- [ ] todo
- [~] in-progress
- [x] done
- [-] declined
- [!] blocked
- [/] paused <!-- paused:the review lane comes first -->
```

One item per line. Edit the file by hand at any time; the plugin reads it back on every run. Lines in the section that
are not items are kept as written.

An item can carry a short label before its whole text: `- [ ] **Todo labels in the panel**: for the todo items, would it
be possible to ...`. `/notes-keeping todo` and Claude's context name the item by its label; the text after it
is kept whole. See [Labels](#labels).

Every write the plugin makes to the list gives each item without one a short id at the end of its line,
`- [ ] Ship the bridge <!-- id:1kmv58p -->`, and puts the same id at the end of the objective or update line the item
came from. The id never changes: an item and its objective or update stay linked, and an item keeps its link to a
firstmate task, its hand-set mark and its bridge status, when you edit the wording of either line. Leave the id where it
is when you edit. A file from before ids works as before, matched by text (lowercased, whitespace folded), and gets its
ids on the next write; your wording is never changed. `/notes-keeping todo` and Claude's todo list leave the ids
out.

A paused item carries why it is paused on its line, before its id: `- [/] Ship the bridge <!-- paused:waiting on CI -->
<!-- id:1kmv58p -->`. `/notes-keeping todo` and Claude's context show it as `Ship the bridge (paused: waiting on CI)`;
an item marked `[/]` by hand with no reason reads `(paused: no reason recorded)`. Any other status drops the reason.

### Who sets what

- At session launch and after every `/notes-keeping objectives|update`: one item per numbered objective (`1.` and on,
  with the lines wrapped under it, its bullets and links left out) and one per `[UPDATE]` block (its first sentence, past
  a `Project: x` label line, quotes removed), kept whole on one line. A wrapped line joins the one above
  it when that line does not end a sentence and the next starts in lower case or a digit. Any other paragraph or bullet
  of the objectives makes no item: number the line, or send it with `/notes-keeping update`. An item you delete stays
  deleted.
- Nothing Claude says in a reply changes an item. A status changes when you set it, or when a linked firstmate task the
  bridge reports moves it; the bridge never moves a done or declined item. A move is dropped if the item changed while
  the run was under way.
- Every change is logged in the notes file's `# Logs` section with who made it (see [Action log](#action-log)). Undo one
  with `/notes-keeping todo <number> <status>`.
- `/notes-keeping todo <number> <status>` sets an item, by the number the list shows: `todo`, `in-progress`, `done`,
  `declined`, or `paused <reason>`, with the reason written on the item and in the log row. Or edit the marker by hand.
  Those statuses are yours: only a firstmate bridge report or another change of yours moves them.
- Firstmate, when the session root holds an executable `config/notes-keeping-bridge` (a firstmate home that opted in;
  the bridge is this plugin's `bin/notes-keeping-bridge`, and `FM_ROOT` / `FM_HOME` name the firstmate checkout and home
  when it is run from here rather than through a link in `config/`):
  - On every todo run, and on every five-second refresh of an interactive session, the plugin runs
    `bridge status <notes file>`. The refresh applies only these linked-item moves, with no label call and no
    new item, so a marker follows its task within one refresh instead of waiting for a turn to end; a failing refresh
    is told once. `status` prints
    `{"<item text>": {"status": "blocked" | "paused" | "in-progress" | "done" | null, "task": "<id>"}}` for every item linked to a firstmate
    task; an item linked by id (`bridge link <task> id:<id>`) is printed as `"id:<id>"` with an `"id"` field and
    matched by id, an item linked by text (older links) by its text. A linked item follows that status forward; a null status leaves it where it
    is. `done` comes only from a landing: firstmate saw the task's PR merge (`state/<task>.pr-poll-merge-notified`), or
    its cleanup recorded a done outcome. A task with no meta reports `in-progress` from an in-progress outcome
    (`{"task", "outcome": "in-progress", "at"}`, newer than the link), which firstmate records when it releases a
    captain hold on a task with no live worker; a task whose last
    state line is `done` (a PR opened, a branch ready to land) is still `in-progress`. The move is logged as `firstmate` with the task id. `bridge link <task> <item> --by <name>` records who made
    the link (firstmate, a crewmate); `status` then prints a `"by"` field and the log row names it. A status you set on
    a linked item stays until the bridge reports a different one.
  - A task whose `state/<task>.meta` holds `todo=id:<id>` links that item from spawn, with no `bridge link` call:
    `status` prints it with the task's status (in-progress from its meta, blocked or paused from a block or pause) and no
    `"by"` field. A link or an unlink recorded for the item wins over the meta. A `todo=` that is not `id:<id>` links
    nothing.
  - `bridge block <task> --reason <text> [--by <name>]` marks a task that could not be started. Its linked items report
    `blocked` with a `"reason"` field, move to `[!]` from todo or in-progress, and the log row reads
    `<task>[, by <name>]: <reason>`. The block holds until `state/<task>.status` gets a state line written after it, or an outcome is recorded after it; the
    item then follows the status the bridge reports (in-progress, done) out of blocked.
  - A live captain call (a captain hold in the backlog) also reports `blocked` for every
    item linked to the call or to its origin task, with the reason `captain call: <question>`, so the item moves to
    `[!]`. Once no call on the task is open, the item follows what the bridge reports otherwise. An item you hold as
    `[/]` is not reported blocked by a call.
  - `bridge pause <task> --reason <text> [--by <name>]` marks a task set aside on purpose, appended to
    `state/notes-todo-pauses.jsonl`. Its linked items report `paused` with a `"reason"` field, move to `[/]` from todo,
    in-progress or blocked with the reason written on the item, and the log row reads `<task>[, by <name>]: <reason>`.
    Pausing it again with a fresh reason replaces the reason on the item; a reason you wrote yourself stays until the
    bridge reports a different one. The pause holds as a block does, until a state line or an outcome after it; of a
    task's latest block and latest pause, the later one is reported.
  - After every todo write and every five seconds, the plugin runs `bridge notify <notes file>` with the
    changes since its last write on stdin: `+ [ ] <item>` for a new item, `<item>: <from> -> <to> (<who>)` for every
    status change, each followed by ` [id:<id>]` when the item has an id. A new item made from an `[UPDATE]` block
    that holds more than the item's text (a pasted list, an ask after a `|||||` separator) is followed by that whole
    block, each line indented four spaces, so firstmate reads every word of it. `<who>` is `captain` for a status you set by command,
    `firstmate <task>` for a bridge move, and `unknown` for a change found in the file that the plugin
    did not make (a hand edit, another program). The bridge files them as one inbox note whose first line, the part
    firstmate's notification shows, is the first change (`<item>` or `<item>: <from> -> <to> (<who>)`), with
    `(+N more)` when there are several; the indented block lines are not counted.
  - Every five seconds an interactive session with a notes file runs `bridge pending <notes file>`, which hands out
    the updates firstmate queued for that file with `bridge update <notes file> <text> --by <name> --task <task-id>`.
    The plugin adds each one as an `[UPDATE]` under `## Updates`, logged as `firstmate` with `<task-id>, by <name>`,
    with the id of the item the todo run makes from it already on its line, and answers that id through
    `bridge answer <request>`; `update` prints it. An update whose text an item already has answers that item's id and
    makes no second one; an update the todo run would make no item from (a `Name: value` label alone, a text it has
    seen before) is answered with why and not written. `bridge active` prints the notes file the latest session asked
    for, within the last 15 seconds, so firstmate needs no notes file of its own.
  - `bridge open <notes file>`, read-only, prints `[{"id", "status", "text"}]` for every item under `# Todo` that is not
    done or declined, in file order, a paused one with its `"reason"`, so firstmate can `link` the captain's existing
    item instead of queuing a duplicate.
  - `bridge waiting <task> <text>` sets what a task's row in `bridge fleet` waits on, held until the task writes
    its next state line; `bridge crew <task>` prints `fm-crew-state.sh` for one task. The panel calls neither.
  - `notify` prints `request_id=<request>`, the request id of the inbox note it filed.
    `bridge picked <request>...`, read-only, prints `{"<request>": "<UTC time>" | null}`: the time firstmate
    acknowledged that note (`fm-inbox.sh drain --ack` moves it to `state/inbox/handled/`; the time is the note's ctime
    there, found through the request's reservation in `state/inbox/.requests/`), null while it is not acknowledged.
  - Without the file nothing of this runs.
- Claude never edits the notes file; its Edit and Write on the notes folder are denied, matched on the path as written
  and on its real path (a link or `..` into the folder), and so is a Bash command naming the notes folder that
  redirects to a file, edits in place, or runs a writing or scripting command (best effort).

### In Claude's context

Every prompt carries every item that is not done or declined, in file order with no cap, and one line counting the done
and declined items it leaves out, which points to the notes file's `# Todo` section (each item with its marker, `[~]` for in-progress, and an instruction to start every
open item now, in parallel, not waiting on one answer before starting another independent one; that keeping the
statuses current is Claude's job, never the captain's, through the one path Claude has: link the item to its firstmate
task and record the task's outcome when it finishes (`fm-todo-guard.sh record-outcome`, or `record-close`), which the
bridge reports as done; when an item is `[!]` blocked, an instruction to open the reply by telling the captain which
items are blocked, why, and what Claude is doing to unblock each, the marker being Claude's to clear), each item as `label: text` with the text cut to 120 characters, or the cut text alone when it has no
label, a paused item followed by `(paused: <reason>)`. An item made from an `[UPDATE]` block that holds more than the
item's text is shown as that block instead, whole and uncut, its first line on the item's line and the rest indented
under it. A prompt that already
carries the whole notes file, after a compaction or a resume, does not repeat it.

When an item is `[/]` paused, every prompt also carries a paused block: each paused item with its reason, and an
instruction to re-evaluate every one now and open the reply with the verdict for each, resume it or keep it paused
with a fresh reason (`notes-keeping-bridge pause <task-id> --reason <text>` for firstmate). The prompt that carries
the whole notes file, after a compaction or a resume, carries this block too, after the file. A compaction is seen through
`session.compact` (the main conversation's, not a skipped or precomputed one, nor a subagent's), or by a changed first
message where the engine puts its summary there.

`/notes-keeping history <n|file|path>` puts the attached file in context with its own output, whole and read only: its
Important, Chat and done or declined items included, which the copy leaves behind. Every later prompt that carries the
whole notes file carries it again while the notes still open with `Continuation of:` that file, a notes file of the
folder (a line edited to name any other path puts nothing in). Only the directly attached file goes in, not the file it
continued in turn. No size cap: it is a notes file of the same kind as the current one, which goes in whole too (the
largest here were about 43 KB).

### Action log

Every action on the objectives and the todo list is one row at the end of the notes file, under `# Logs`, oldest first:

```
# Logs

- 2026-10-28T08:49:00Z | firstmate | status | id:1uxnkut Investigate the Sentry alert | in-progress -> done | sentry-alert
- 2026-10-28T09:07:22Z | captain | status | id:1uxnkut Investigate the Sentry alert | done -> todo
- 2026-10-28T09:08:00Z | captain | update | - | - | Add a logs tab
```

Columns: UTC time, actor id, action (`status`, `added`, `objective`, `update`, `attach`, `recorded`, `picked-up`), item id and label (`-` for
none), `from -> to` (`none -> <status>` for an added item, `-` for none), and a note (the firstmate
task, the copied file). An attach logs one `attach` row (the source notes file), one `added` row per copied todo item naming its id, and one `objective` row per copied objective no item stands for; items left behind as done or declined are not logged. Files from when the panel answered captain calls hold a `recorded` or `answer` row per answer. The actors are listed once in `hooks/actors.ts`:

| id | kind | who |
| --- | --- | --- |
| `captain` | human | a command typed at the prompt or sent from the phone |
| `firstmate` | AI agent | a bridge move or an update queued through the bridge (Claude Opus 5.5 via the bridge), with the task id and `--by` name |
| `codex` | AI agent | a todo, objective, or update change made through the Codex adapter |
| `laya` | AI classifier | only in rows from earlier versions, which ran a local classifier on replies and objective lines |
| `plugin` | plugin | an item made from an objective or update as written |
| `unknown` | unknown | a change found in the file that the plugin did not make, or a command from another origin |

A change the plugin did not make is never logged as the captain. The section is excluded from Claude's context;
every prompt carries one line saying where it is, so Claude reads it when asked about the
history of actions or who changed a status. Only content in the objectives and updates makes todo items: lines in
`# Important`, `# Chat` or `# Logs` never do, and a write to them is not a todo change. The first rows a notes file
gets bring along its rows from the old `~/.notes-keeping/todo-changes.log`, which is no longer written and is left as
it was.

Automatic rotation runs under the mutation lock before saving a note above 192 KiB. It moves older eligible
log rows and oldest chat blocks to the same sibling archive, keeping recent chat, pending log acknowledgments,
objectives, updates, important notes and all todos in the live note. The archive is written before the live note
is atomically replaced, so an interrupted save cannot lose archived content. A write that cannot fit below
256 KiB without removing retained content is refused with an explicit error rather than silently dropping it.

To shrink a live note, preview a trim with
`notes-keeping-bridge trim "$note" --keep-logs 200 --by operator --dry-run`.
The JSON reports the row count, time range, archive path, and live size before and after in bytes.
Remove `--dry-run` to apply. Pass `--revision <hash>` from the preview to apply only to that revision.
The engine archives older log rows to the sibling `<notes-file>.archive.md` and records local Git history
before and after trimming. Todo items, other note sections, and pending log acknowledgments stay in the live note.

### Picked up by firstmate

A todo note that adds an item (an update or objective that makes one, an item written in the list by hand) reaches
firstmate on its own, without you sending it, and never enters the queue. Each is recorded in `# Logs` once the bridge filed its inbox note, and a second row lands once firstmate acknowledged that note
(`fm-inbox.sh drain --ack`), read with `bridge picked` on every five-second refresh:

```
- 2026-11-09T00:12:14Z | captain | recorded | - | - | nk-fec66289fe53ff06 Check the Slack scope
- 2026-11-09T00:15:12Z | firstmate | picked-up | - | - | nk-fec66289fe53ff06 picked up by firstmate 00:15
```

The time in `picked up by firstmate HH:MM` is when firstmate acknowledged the note (UTC); the row's own time is when the
plugin saw it. Status changes alone (yours or a firstmate move) are still sent to firstmate but not recorded.

An item recorded 5 minutes ago or more with no `picked-up` row is not picked up: firstmate may have crashed. The panel
opens on a `Not picked up by firstmate (N)` group, one line per item: what it holds, then `recorded <age> ago`. An item
leaves it once its `picked-up` row lands.

### `/notes-keeping todo [sync]`

Prints the todos of the conversation, then the items of the notes file with their numbers. `sync` first adds the items of new
objectives and updates, asks for missing labels and follows the linked firstmate tasks, as the end of a turn does.

## Labels

Each item without a label is sent once to `haiku` through
the session's own client (`$.model.complete`, a 2 to 6 word label in the item's language); the reply is written into the
file as `**label**: ` before the text. An item is asked once, whatever the answer: a reply that is not one short line
(more than 6 words or 48 characters) leaves it unlabeled, and a failed call leaves it unlabeled with one toast per
session. An unlabeled item is shown by its text cut to 120 characters. A label you write or edit by hand is kept. Items
added before labels existed are asked on the next run; their text, cut at 120 characters back then, still matches its
whole source line, so they are not added again.

## ctrl+q

The Notes button's chord works only when `~/.claude/keybindings.json` binds it:

```json
{
  "$schema": "https://www.schemastore.org/claude-code-keybindings.json",
  "$docs": "https://code.claude.com/docs/en/keybindings",
  "bindings": [
    { "context": "Global", "bindings": { "ctrl+q": "app:cycleDiffBase" } }
  ]
}
```

## Tests

`claude plugin test .` and `claude plugin validate .` from this folder; `bun test bin/notes-keeping-help.test.mts` for the help, errors and exit codes of every command; `bun test bin/notes-keeping-pi.test.mts` for the pi extension (runs the `pi` on `PATH` with a fake model); `bin/notes-keeping-bridge.test.sh` for the bridge (needs a firstmate checkout at `FM_ROOT`, default `~/Code/firstmate`).
