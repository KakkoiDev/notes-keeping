#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$ROOT/bin:$PATH"
TMP_ROOT="${TMPDIR:-/tmp}"
H="$(mktemp -d "$TMP_ROOT/nk-tui.XXXXXX")"
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH="$ROOT/tests"
export NOTES_KEEPING_DIR="$H/notes"
export NOTES_KEEPING_CODEX_STATE="$H/state"
export GIT_AUTHOR_NAME='notes-keeping test'
export GIT_AUTHOR_EMAIL='test@example.invalid'
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME"
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
mkdir -p "$H/project"

SERVER="nk-tui-$$"
tmux -L "$SERVER" -f /dev/null new-session -d -s notes -c "$H/project" 'sleep 120'
tmux -L "$SERVER" split-window -d -t notes:0 -c "$H/project" 'sleep 120'
SOCKET="$(tmux -L "$SERVER" display-message -p '#{socket_path}')"
SESSION="$(tmux -L "$SERVER" display-message -p '#{session_id}')"
PANES=()
while IFS= read -r pane; do PANES+=("$pane"); done < <(tmux -L "$SERVER" list-panes -F '#{pane_id}')
trap 'tmux -L "$SERVER" kill-server >/dev/null 2>&1 || true' EXIT

hook() {
  local codex_id="$1" pane="$2"
  printf '{"session_id":"%s","cwd":"%s","hook_event_name":"SessionStart","source":"startup"}\n' "$codex_id" "$H/project" |
    TMUX="$SOCKET,1,0" TMUX_PANE="$pane" "$ROOT/bin/notes-keeping-codex" hook >/dev/null
}

binding() {
  python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["path"])' "$NOTES_KEEPING_CODEX_STATE/sessions/$1.json"
}

hook codex001 "${PANES[0]}"
hook codex002 "${PANES[1]}"
NOTE_ONE="$(binding codex001)"
NOTE_TWO="$(binding codex002)"

TUI="$ROOT/bin/notes-keeping-tui" SOCKET="$SOCKET" PANE="${PANES[0]}" python3 - <<'PY'
import os
from load_script import load_script
module = load_script('notes_keeping_tui_panel_branch', os.environ['TUI'])
opened = []
module.open_list = lambda server, pane: opened.append((server, pane))
module.capture(os.environ['SOCKET'], os.environ['PANE'])
assert len(opened) == 1
assert opened[0][0:2] == (os.environ['SOCKET'], os.environ['PANE'])
server, pane = opened[0][:2]
revision = [10]
metadata_reads = []
content_reads = []
picked = []
messages = []
module.clipboard_revision = lambda: metadata_reads.append(revision[0]) or revision[0]
module.read_clipboard = lambda: content_reads.append(True) or b'fresh clipboard fixture'
module.open_pick = lambda *args: picked.append(args)
module.pane_message = lambda *args: messages.append(args[-1])

module.capture(server, pane)
assert not metadata_reads and not content_reads and opened[-1][:2] == (server, pane)
module.arm_clipboard(server, pane)
arm_path = module.key_path('clipboard-arms', server, pane)
assert arm_path.exists() and not content_reads
module.capture(server, pane)
assert not arm_path.exists() and not content_reads and opened[-1][:2] == (server, pane)

module.arm_clipboard(server, pane)
revision[0] += 1
module.capture(server, pane)
assert len(content_reads) == 1 and not arm_path.exists()
assert picked == [(server, pane, b'fresh clipboard fixture')]
read_count = len(metadata_reads)
module.capture(server, pane)
assert len(content_reads) == 1 and len(metadata_reads) == read_count and opened[-1][:2] == (server, pane)

for stale in ({'generation': 'wrong-generation'}, {'armedAt': 0}):
    module.arm_clipboard(server, pane)
    module.atomic_json(arm_path, {**module.checked_record(arm_path), **stale})
    revision[0] += 1
    read_count = len(metadata_reads)
    module.capture(server, pane)
    assert not arm_path.exists() and len(content_reads) == 1 and len(metadata_reads) == read_count

def changed_during_read():
    revision[0] += 1
    return b'clipboard changed concurrently'

module.arm_clipboard(server, pane)
revision[0] += 1
module.read_clipboard = changed_during_read
module.capture(server, pane)
assert len(picked) == 1 and 'clipboard changed while reading' in messages[-1]

PY

# At every popup size, each entry is either shown whole or counted as above or below, and no heading stands alone.
TUI="$ROOT/bin/notes-keeping-tui" python3 - <<'PY'
import contextlib
import io
import os
import re
from load_script import load_script
module = load_script('notes_keeping_tui_list', os.environ['TUI'])

def drawn(notes, kept, cursor, rows):
    module.shutil.get_terminal_size = lambda: os.terminal_size((75, rows))
    held = {'notes': [{'id': n, 'quote': f'quote{n}', 'text': f'text{n}'} for n in range(notes)], 'kept': [{'id': n, 'text': f'kept{n}'} for n in range(kept)], 'open': 0}
    entries = [('note', note) for note in held['notes']] + [('keep', text) for text in held['kept']]
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        module.draw_list('session', held, entries, cursor, 'message')
    return re.sub(r'\x1b\[[0-9;]*[A-Za-z]', '', out.getvalue()).split('\r\n')

# Too low for a whole note, it still shows a part of the selected one.
assert '-> text1' in '\n'.join(drawn(3, 1, 1, 7))

for rows in range(8, 30):
    for notes in range(5):
        for kept in range(4):
            for cursor in range(max(1, notes + kept)):
                lines = drawn(notes, kept, cursor, rows)
                case = (rows, notes, kept, cursor, lines)
                text = '\n'.join(lines)
                assert len(lines) <= rows and 'message' in lines and lines[-1].startswith('x Remove'), case
                shown_notes = [n for n in range(notes) if f'"quote{n}"' in text and f'-> text{n}' in text]
                shown_kept = [n for n in range(kept) if f'kept{n}' in text]
                assert not cursor < notes or cursor in shown_notes, case
                assert not notes <= cursor < notes + kept or cursor - notes in shown_kept, case
                counted = {'note': 0, 'kept text': 0}
                for line in lines:
                    if line.startswith('... '):
                        for count, kind in re.findall(r'(\d+) (note|kept text)', line):
                            counted[kind] += int(count)
                assert (len(shown_notes) + counted['note'], len(shown_kept) + counted['kept text']) == (notes, kept), case
                assert len(re.findall(r'quote\d', text)) == len(shown_notes) == len(re.findall(r'text\d', text)), case
                for title in ('NOTES WAITING', 'KEPT'):
                    assert title not in lines or lines[lines.index(title) + 1].startswith('  '), case
PY

[ "$NOTE_ONE" != "$NOTE_TWO" ]

REQUEST='{"version":1,"kind":"update","text":"replay once","actor":"captain","transport":"tmux/codex","eventId":"44444444444444444444444444444444","at":1700000000000}'
printf '%s\n' "$REQUEST" | "$ROOT/bin/notes-keeping-engine" --file "$NOTE_ONE" >/dev/null
printf '%s\n' "$REQUEST" | "$ROOT/bin/notes-keeping-engine" --file "$NOTE_ONE" >/dev/null
[ "$(grep -c '^replay once$' "$NOTE_ONE")" -eq 1 ]

# A service that an older version left running can still be stopped; another process is left alone.
service() { python3 -c 'import subprocess, sys; print(subprocess.Popen(["bash", "-c", "exec -a \"$0\" sleep 60", sys.argv[1]], start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).pid)' "$1"; }
RUNTIME="$NOTES_KEEPING_CODEX_STATE/runtime"
mkdir -p -m 700 "$RUNTIME"
OLD="$(service 'python3 /old/bin/notes-keeping-tui serve')"
printf '{"version":1,"pid":%s}\n' "$OLD" > "$RUNTIME/service.pid"
chmod 600 "$RUNTIME/service.pid"
"$ROOT/bin/notes-keeping" stop | grep -Fx 'notes-keeping service stopped'
if kill -0 "$OLD" 2>/dev/null; then exit 1; fi
[ ! -e "$RUNTIME/service.pid" ]
"$ROOT/bin/notes-keeping" stop | grep -Fx 'no notes-keeping service is running'
OTHER="$(service 'another program')"
printf '{"version":1,"pid":%s}\n' "$OTHER" > "$RUNTIME/service.pid"
chmod 600 "$RUNTIME/service.pid"
"$ROOT/bin/notes-keeping" stop | grep -Fx 'no notes-keeping service is running'
kill -0 "$OTHER"
kill "$OTHER"

printf 'ok   two panes map to distinct notes\n'
printf 'ok   event replay writes once\n'
printf 'ok   a list longer than the popup says what is above and below\n'
printf 'ok   no-selection opens the list of notes and kept texts\n'
printf 'ok   clipboard preview requires a fresh one-shot arm and rejects a race\n'
printf 'ok   a service left by an older version can be stopped, no other process is\n'
