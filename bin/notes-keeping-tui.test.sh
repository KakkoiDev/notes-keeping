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

# What the popups draw, on a screen of the given size.
cat > "$H/screen.py" <<'PY'
import contextlib
import io
import os
import re
from load_script import load_script
module = load_script('notes_keeping_tui_screen', os.environ['TUI'])

def screen(columns, rows):
    module.shutil.get_terminal_size = lambda: os.terminal_size((columns, rows))

def lines_of(draw, *args):
    """The lines drawn last, with bold as *, dim as ~ and inverse as [ ]."""
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        draw(*args)
    last = out.getvalue().split('\x1b[2J\x1b[H')[-1]
    last = re.sub('\x1b\\[1m(.*?)\x1b\\[0m', r'*\1*', last)
    last = re.sub('\x1b\\[2m(.*?)\x1b\\[0m', r'~\1~', last)
    last = re.sub('\x1b\\[7m(.*?)\x1b\\[0m', r'[\1]', last)
    assert '\x1b' not in last, repr(last)
    return last.split('\r\n')
PY
export H PYTHONPATH="$PYTHONPATH:$H" TUI="$ROOT/bin/notes-keeping-tui"

# The list: the layout, then every height, size and selected entry: what does not fit is counted, a title has an entry under
# it, and the keys stay on the last line.
python3 - <<'PY'
import re
from screen import lines_of, module, screen

def drawn(notes, kept, cursor, rows, message='', undo=False, problem='', session='session', todos=0):
    screen(80, rows)
    entries = [('note', {'id': n, 'quote': f'quote {n}', 'text': f'note {n}'}) for n in range(notes)]
    entries += [('keep', {'id': n, 'text': f'kept {n}'}) for n in range(kept)]
    held = {'notes': entries[:notes], 'kept': entries[notes:], 'open': todos}
    return lines_of(module.draw_list, session, held, entries, cursor, message, undo, problem)

assert drawn(2, 1, 0, 11) == [
    '*Notes waiting (2)*  ~go out with your next message~',
    '[> note 0]',
    '    ~on "quote 0"~',
    '  note 1',
    '',
    '*Kept (1)*',
    '  kept 0',
    '', '', '',
    '*n* Note   *k* Keep   *s* Send   *e* Edit   *x* Remove   *?* Help   *Esc* Close',
], drawn(2, 1, 0, 11)
# The quote is under the selected note only, a kept text is not edited, and undo is there once something was removed.
assert drawn(1, 1, 1, 12, 'Removed.', True) == [
    '*Notes waiting (1)*  ~goes out with your next message~',
    '  note 0',
    '',
    '*Kept (1)*',
    '[> kept 0]',
    '', '', '', '', '', '',
    'Removed.  *u* Undo   *n* Note   *k* Keep   *s* Send   *x* Remove   *?* Help   *Esc* Close',
], drawn(1, 1, 1, 12, 'Removed.', True)
empty = drawn(0, 0, 0, 12, todos=3, session='')
assert empty[:5] == ['*Notes waiting (0)*', '  ~No note waits.~', '', '*Kept (0)*', '  ~Nothing kept.~'], empty
assert re.fullmatch(r'~3 open todos, the newest conversation of .*~', empty[-2]) and empty[-1] == '*n* Note   *k* Keep   *?* Help   *Esc* Close', empty
assert drawn(1, 0, 0, 12, todos=1)[-2] == '~1 open todo~'
assert drawn(1, 0, 0, 12, problem='note 1 is already sent')[-2:] == ['note 1 is already sent', '*n* Note   *k* Keep   *s* Send   *e* Edit   *x* Remove   *?* Help   *Esc* Close']

assert '  ~... 2 notes, 1 kept text below~' in drawn(5, 1, 0, 9), drawn(5, 1, 0, 9)
assert '  ~... 1 note above, 1 kept text below~' in drawn(3, 2, 3, 9), drawn(3, 2, 3, 9)
assert not [line for line in drawn(5, 1, 0, 14) if '...' in line]
for rows in range(6, 40):
    for notes in range(5):
        for kept in range(5):
            for cursor in range(max(1, notes + kept)):
                lines = drawn(notes, kept, cursor, rows)
                case = (rows, notes, kept, cursor, lines)
                assert len(lines) == rows and lines[-1].endswith('*Esc* Close'), case
                assert not (notes + kept) or any(line.startswith('[> ') for line in lines), case
                for at, line in enumerate(lines):
                    assert not line.startswith(('*Notes waiting', '*Kept')) or re.match(r'(\[>|  )', lines[at + 1]) and '...' not in lines[at + 1], case
                sign = ' '.join(line for line in lines if '...' in line)
                for total, shown, word in ((notes, r'\bnote \d', 'note'), (kept, r'\bkept \d', 'kept text')):
                    seen = sum(bool(re.search(shown, line)) for line in lines)
                    assert seen + sum(int(n) for n in re.findall(rf'(\d+) {word}', sign)) == total, case
PY

# The help: ? in a popup lists every key that does something there, and how a note reaches the agent. On a small screen it has pages.
python3 - <<'PY'
import contextlib
import os
from screen import lines_of, module, screen

NAMES = {module.UP: 'Up', '\x1bOA': 'Up', module.DOWN: 'Down', '\x1bOB': 'Down', '\x1b': 'Esc', '\x03': 'Ctrl+C'}
KEYS = [chr(code) for code in range(1, 127)] + [module.UP, module.DOWN, module.LEFT, module.RIGHT, '\x1bOA', '\x1bOB', *module.HOME, *module.END]
SEND = [
    '*Send notes to the agent*',
    '  Your next message in the chat takes every waiting note along.',
]
PICKED = os.path.join(os.environ['H'], 'picked')

class Waits(Exception):
    pass

def after(popup, keys, size=(75, 14)):
    """Presses the keys in a popup. Answers what is on the screen, what was asked of the store, and whether the popup is still open."""
    screen(*size)
    pressed, asked, state = iter(keys), [], ['closed']
    def read_key():
        try:
            return next(pressed)
        except StopIteration:
            raise Waits from None
    def store(*args):
        asked.append(args)
        return True, 'Done.'
    module.read_key, module.store_command = read_key, store
    module.raw_screen = contextlib.nullcontext
    module.read_held = lambda session: {'title': 'work', 'open': 0, 'kept': [{'id': 9, 'text': 'kept'}],
                                        'notes': [{'id': n, 'quote': f'quote {n}', 'text': f'note {n}'} for n in range(4)]}
    module.edit_note = lambda *args: asked.append('edit')
    module.read_clipboard = lambda: b'copied'
    module.send_notes = lambda *args: asked.append('send') or (True, 'Sent.')
    module.pane_message = lambda *args: None
    with open(PICKED, 'w') as handle:
        handle.write('picked text')
    def run():
        try:
            popup()
        except Waits:
            state[0] = 'open'
    return lines_of(run), asked, state[0]

def the_list():
    module.list_popup('server', '%1', 'session')

def pick():
    module.pick_popup('server', '%1', 'session', PICKED)

for popup, first in ((the_list, [module.DOWN, 'x']), (pick, [])):
    # The smallest popup, on a screen of 100 columns, shows the help on one page.
    assert after(popup, [*first, '?'], (68, 14))[0][-1] == '*any key* Back'
    before = after(popup, first)
    assert '*?* Help' in before[0][-1], before[0]
    shown, asked, state = after(popup, [*first, '?'])
    assert shown[:2] == SEND and shown[-1] == '*any key* Back' and len(shown) == 14, shown
    assert (asked, state) == (before[1], 'open')
    listed = {name for line in shown[shown.index('*Keys*') + 1:-1] if line for name in line.split('*')[1].split(', ')}
    # A key with nothing bound to it only takes the message of the last change away.
    idle = after(popup, [*first, '\x01'])
    bound = {NAMES.get(key, key) for key in KEYS if key != '?' and after(popup, [*first, key]) != idle}
    assert len(bound) > 2 and bound | {'?'} == listed, (bound, listed)
    # Any key goes back to the popup, Esc too, and does nothing else.
    for key in ('\x1b', 'x', 'k'):
        assert after(popup, [*first, '?', key]) == idle, key
    # What does not fit comes on the next page.
    pages = [after(popup, [*first, '?'], (75, 8))[0]]
    while pages[-1][-1] == '*any key* More':
        pages.append(after(popup, [*first, *'?' * (len(pages) + 1)], (75, 8))[0])
    assert len(pages) > 1 and all(len(page) == 8 for page in pages) and pages[-1][-1] == '*any key* Back', pages
    assert [line for page in pages for line in page[:-1] if line] == [line for line in shown[:-1] if line], pages

# n takes the clipboard as the quote of a new note. Without a text there it says so, and opens and saves nothing.
def with_clipboard(read):
    def popup():
        module.read_clipboard = read
        module.edit_note = lambda title, quote, note, save: asked.append((title, quote, note)) or save('mine')[1]
        the_list()
    asked = []
    lines, stored, state = after(popup, ['n'])
    assert state == 'open'
    return lines, asked, stored

def missing():
    raise FileNotFoundError('pbpaste')

lines, asked, stored = with_clipboard(lambda: ' copied\ntext \n'.encode())
assert asked == [('work', 'copied\ntext', '')], asked
assert stored == [('session', 'note', 'add', '--quote=copied\ntext', '--text=mine')], stored
assert lines[-1].startswith('Done.'), lines
for read, said in ((lambda: b' \n', 'The clipboard is empty.'), (lambda: b'\xff', 'The clipboard holds no text.'), (missing, 'The clipboard is read with pbpaste, which is not on this computer.')):
    lines, asked, stored = with_clipboard(read)
    assert lines[-2].startswith(said) and asked == stored == [], (said, lines, asked, stored)

# k keeps the clipboard text in the list, and the selected text in the other popup. Only the arrows move, and i keeps nothing.
def keep_clipboard(read):
    def popup():
        module.read_clipboard = read
        the_list()
    return after(popup, ['k'])

lines, stored, state = keep_clipboard(lambda: ' copied\ntext \n'.encode())
assert stored == [('session', 'keep', '--text=copied\ntext')] and state == 'open', (stored, state)
assert lines[-1].startswith('Done.') and any(line.startswith('[> kept') for line in lines), lines
for read, said in ((lambda: b' \n', 'The clipboard is empty.'), (lambda: b'\xff', 'The clipboard holds no text.')):
    lines, stored, state = keep_clipboard(read)
    assert lines[-2].startswith(said) and stored == [] and state == 'open', (said, lines, stored)
assert after(pick, ['k'])[1:] == ([('session', 'keep', '--text=picked text')], 'closed')
for popup in (the_list, pick):
    for key in ('i', 'j'):
        assert after(popup, [key]) == after(popup, ['\x01']), key

# s in the popup of a selected text sends the waiting notes and leaves the text there, to note or keep.
before = after(pick, [])[0]
assert before[-1] == '*n* Note   *k* Keep   *s* Send   *?* Help   *Esc* Cancel', before
lines, stored, state = after(pick, ['s'])
assert stored == ['send'] and state == 'open' and 'Sent.' in lines and any('picked text' in line for line in lines), (lines, stored, state)
assert after(pick, ['s', 'k'])[1:] == (['send', ('session', 'keep', '--text=picked text')], 'closed')

# In a narrow popup the last line leaves keys out, never the help or the way out.
for columns in range(30, 75):
    last = after(the_list, [module.DOWN, 'x'], (columns, 14))[0][-1]
    assert last.endswith('*?* Help   *Esc* Close') and len(last.replace('*', '')) < columns, (columns, last)
PY

# The editor: what is drawn is what is saved, with the keys on the last line and the text between.
python3 - <<'PY'
from screen import lines_of, module, screen

KEYS = '*Enter* Save   *Ctrl+J* New line   *Esc* Cancel'
UP, DOWN, RIGHT, LEFT, HOME, END = ('\x1b[A', '\x1b[B', '\x1b[C', '\x1b[D', '\x1b[H', '\x1b[F')

def edit(keys, text='', refuse=None, size=(40, 10)):
    """Presses the keys, then stops where the editor waits for the next one. Answers the last screen and what was saved."""
    screen(*size)
    pressed = iter(keys)
    saved = []
    class Waits(Exception):
        pass
    def read_key():
        try:
            return next(pressed)
        except StopIteration:
            raise Waits from None
    def save(note):
        saved.append(note)
        return (False, refuse) if refuse else (True, 'ok')
    result = ['waits']
    def draw():
        try:
            result[0] = module.edit_note('export work', 'The limit is\n100 a minute.', text, save)
        except Waits:
            pass
    module.read_key, module.has_input = read_key, lambda: False
    return lines_of(draw), saved, result[0]

lines, saved, result = edit('Is that per user?')
assert lines == ['*Note for:* export work', '~"The limit is 100 a minute."~', '', 'Is that per user?[ ]', '', '', '', '',
                 '~Goes out with your next message.~', KEYS], lines
assert saved == [] and result == 'waits'
for key in ('\r', '\x13'):
    _, saved, result = edit([*' two', '\n', *'lines ', key])
    assert saved == ['two\nlines'] and result == 'ok', (key, saved, result)
    # Nothing written is nothing to save.
    _, saved, result = edit(['\n', ' ', key])
    assert saved == [] and result == 'waits'

def shown(keys, text='', size=(40, 10)):
    return edit(keys, text, size=size)[0][3:-2]

# The cursor moves by characters and by the rows on the screen; what is typed goes in there.
assert shown([*'abc', LEFT, LEFT, 'X'])[0] == 'aX[b]c'
assert shown([*'abc', HOME, 'X', END, 'Y', RIGHT])[0] == 'XabcY[ ]'
assert shown([*'abc', HOME, LEFT, '\x7f'])[0] == '[a]bc'
assert shown([*'abc', LEFT, '\x7f'])[0] == 'a[c]'
assert shown([*'abc', '\n', 'd', UP, 'X'])[:2] == ['aX[b]c', 'd']
assert shown([*'a', '\n', *'bcd', UP, DOWN, 'X'])[:2] == ['a', 'bX[c]d']
assert shown([*'abcdefghijkl', UP, 'X'], size=(10, 10))[:2] == ['abcX[d]efgh', 'ijkl']
assert shown([*'ab', '\n', HOME, LEFT])[:2] == ['ab[ ]', '']
# Japanese characters take two columns, a mark on a letter none.
assert shown([*'日本語の注', UP, 'X'], size=(9, 10))[:2] == ['日X[本]語', 'の注']
assert shown([*'日本', LEFT, '\x7f'])[0] == '[本]'
assert shown([*'e\u0301a', LEFT, LEFT])[0] == '[e\u0301]a'
assert shown(['\t', 'a'])[0] == '    a[ ]'
# A byte that is no character types nothing.
assert shown([*'ab', ''])[0] == 'ab[ ]'
# A long text scrolls between the head and the keys, with the cursor in view.
long = [key for n in range(9) for key in (str(n), '\n')]
assert edit(long)[0] == ['*Note for:* export work', '~"The limit is 100 a minute."~', '', '6', '7', '8', '[ ]', '', '~Goes out with your next message.~', KEYS], edit(long)[0]
assert shown([*long, *[UP] * 8])[0] == '[1]'

# Esc asks only when text would be lost, in place of the keys. Another key keeps writing and types nothing.
_, saved, result = edit(['\x1b'])
assert (saved, result) == ([], None)
lines, _, result = edit([*'abc', '\x1b'])
assert lines[-1] == '*Drop this note?*   *y* Drop   *any other key* Keep writing' and lines[3] == 'abc[ ]' and result == 'waits', lines
lines, _, result = edit([*'abc', '\x1b', 'n'])
assert lines[-1] == KEYS and lines[3] == 'abc[ ]' and result == 'waits', lines
assert edit([*'abc', '\x1b', 'y'])[1:] == ([], None)
# A note that is changed: leaving it as it was loses nothing.
assert edit(['\x1b'], 'as it was')[1:] == ([], None)
lines, _, _ = edit(['!', '\x1b'], 'as it was')
assert lines[-1] == '*Drop this change?*   *y* Drop   *any other key* Keep writing', lines

# A text the store refuses stays, with the reason above the keys.
lines, saved, result = edit([*'abc', '\r'], refuse='too long')
assert lines[-2:] == ['too long', KEYS] and lines[3] == 'abc[ ]' and result == 'waits', lines
assert edit([*'abc', '\r', 'd'], refuse='too long')[0][-2] == '~Goes out with your next message.~'

# A pasted text keeps its lines: only a typed Enter saves.
lines, saved, _ = edit(['\x1b[200~', 'a', '\r', 'b', '\x1b[201~'])
assert saved == [] and lines[3:5] == ['a', 'b[ ]'], lines
_, saved, _ = edit(['\x1b[200~', 'a', '\r', 'b', '\x1b[201~', '\r'])
assert saved == ['a\nb'], saved
PY

# The popup takes 90% of a narrow terminal and at least 16 rows.
python3 - <<'PY'
from screen import module
size = module.popup_size
assert size(80, 24) == ('90%', '16') and size(99, 40) == ('90%', '20') and size(200, 50) == ('70%', '25')
assert size(80, 12) == ('90%', '12') and size(None, None) == ('70%', '50%')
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
printf 'ok   no-selection opens the list of notes and kept texts\n'
printf 'ok   the list counts the notes and kept texts that do not fit\n'
printf 'ok   ? lists every key of a popup and how a note reaches the agent\n'
printf 'ok   n in the list writes a note on the clipboard, and nothing without a text there\n'
printf 'ok   k keeps the clipboard text in the list and the selected text in the other popup, where s sends the waiting notes\n'
printf 'ok   the note editor draws what it saves, keeps its keys on the last line and asks before it drops a text\n'
printf 'ok   clipboard preview requires a fresh one-shot arm and rejects a race\n'
printf 'ok   a service left by an older version can be stopped, no other process is\n'
