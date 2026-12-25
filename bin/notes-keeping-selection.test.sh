#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$ROOT/bin:$PATH"
fixture="$(mktemp -d "${TMPDIR:-/tmp}/nk-select.XXXXXX")"
export NOTES_KEEPING_DIR="$fixture/notes"
export NOTES_KEEPING_CODEX_STATE="$fixture/state"
export GIT_AUTHOR_NAME='notes-keeping test'
export GIT_AUTHOR_EMAIL='test@example.invalid'
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME"
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH="$ROOT/tests"
export TEST_ROOT="$ROOT"
export TEST_FIXTURE="$fixture"
export TEST_TMUX="nk-select-$$"
trap 'tmux -L "$TEST_TMUX" kill-server >/dev/null 2>&1 || true' EXIT

python3 - <<'PY'
import fcntl
import json
import os
import pty
import select
import shlex
import sqlite3
import struct
import subprocess
import termios
import time
from pathlib import Path

from load_script import load_script

root = Path(os.environ['TEST_ROOT'])
fixture = Path(os.environ['TEST_FIXTURE'])
cli = root / 'bin/notes-keeping'
adapter = root / 'bin/notes-keeping-codex'
module = load_script('selection_tui', str(root / 'bin/notes-keeping-tui'))
server_cmd = ['tmux', '-L', os.environ['TEST_TMUX'], '-f', '/dev/null']
env = {**os.environ, 'TERM': 'xterm-256color'}
env.pop('TMUX', None)
env.pop('TMUX_PANE', None)
# A tmux server that an agent started hands the agent's session id to everything it runs.
server_env = {**env, 'CLAUDE_CODE_SESSION_ID': 'started-tmux', 'PATH': f'{fixture}/bin:{env["PATH"]}'}
# The clipboard of the test, never the user's own.
clipboard = fixture / 'clipboard'
(fixture / 'bin').mkdir()
(fixture / 'bin/pbpaste').write_text(f'#!/bin/sh\ncat {shlex.quote(str(clipboard))}\n')
(fixture / 'bin/pbpaste').chmod(0o755)
# Stands in for an agent: a prompt box that takes a paste, and logs what Enter sends. As a dialog it takes no text.
agent = fixture / 'agent.py'
agent.write_text('''
import os, sys, tty
log, kind = sys.argv[1:]
tty.setraw(0)
os.write(1, b"\\x1b[?2004h\\x1b[2J\\x1b[Hagent is ready ")
text = b""
is_pasting = False
while True:
    data = os.read(0, 65536)
    if b"\\x1b[200~" in data:
        is_pasting = True
    text += data
    if b"\\x1b[201~" in data:
        is_pasting = False
    if kind != "dialog":
        os.write(1, data.replace(b"\\x1b[200~", b"").replace(b"\\x1b[201~", b"").replace(b"\\n", b"\\r\\n"))
    if not is_pasting and text.endswith(b"\\r"):
        open(log, "ab").write(text + b"END")
        text = b""
''')

def tmux(*args):
    return subprocess.check_output(server_cmd + list(args), env=server_env, text=True).strip()

selected = 'selected fixture URI https://example.org/proof'
line = 'before ' + selected + ' after'
source_command = 'printf "%s\\n" ' + shlex.quote(line) + '; exec sleep 120'
pane = tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', 'notes', '-c', str(fixture), source_command)
server = tmux('display-message', '-p', '#{socket_path}')
tmux('set-option', '-g', 'prefix', 'C-a')
tmux('set-option', '-g', 'mode-keys', 'vi')
copy_log = fixture / 'copy-command.txt'
tmux('set-option', '-s', 'copy-command', 'cat > ' + shlex.quote(str(copy_log)))
config = fixture / 'owned.conf'
config.write_bytes(subprocess.check_output([cli, 'tmux', 'print']))
tmux('source-file', str(config))
subprocess.run(
    [adapter, 'hook'], input=json.dumps({'session_id': 'selected01-fixture', 'cwd': str(fixture),
                                        'hook_event_name': 'SessionStart', 'source': 'startup'}),
    check=True, text=True, env={**env, 'TMUX': server + ',1,0', 'TMUX_PANE': pane},
)
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 36, 120, 0, 0))
client = subprocess.Popen(server_cmd + ['attach-session', '-t', 'notes'], env=env,
                          stdin=slave, stdout=slave, stderr=slave)
os.close(slave)

def expect(marker, seconds=5):
    out = bytearray()
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if select.select([master], [], [], 0.05)[0]:
            out.extend(os.read(master, 65536))
            if marker in out:
                return bytes(out)
    raise AssertionError(f'Missing {marker!r}; terminal output {out[-1800:]!r}')

def keys(data):
    os.write(master, data)

def until_format(fmt, expected):
    for _ in range(80):
        if tmux('display-message', '-pt', pane, fmt) == expected:
            return
        time.sleep(0.05)
    raise AssertionError(f'{fmt} did not become {expected}')

def select_line_part():
    keys(b'\x01[')
    until_format('#{pane_in_mode}', '1')
    for action in ('history-top', 'start-of-line'):
        tmux('send-keys', '-t', pane, '-X', action)
    tmux('send-keys', '-t', pane, '-X', '-N', str(len('before ')), 'cursor-right')
    tmux('send-keys', '-t', pane, '-X', 'begin-selection')
    tmux('send-keys', '-t', pane, '-X', '-N', str(len(selected) - 1), 'cursor-right')
    until_format('#{selection_present}', '1')

def held(session):
    shown = subprocess.check_output([cli, 'notes', 'show', '--session', session, '--json'], cwd=fixture, env=env, text=True)
    return json.loads(shown)

def until_closed(popup='pick-popup'):
    for _ in range(80):
        commands = subprocess.check_output(['ps', '-axo', 'command='], text=True)
        if f'{root}/bin/notes-keeping-tui {popup} ' not in commands:
            assert not list((fixture / 'state/runtime').glob('selection-*')), 'the selected text was left on disk'
            return
        time.sleep(0.05)
    raise AssertionError('the popup did not close')

def open_popup(last=b'Cancel'):
    # What an earlier popup drew must not pass for the new one.
    while select.select([master], [], [], 0.3)[0]:
        os.read(master, 65536)
    keys(b'\x01N')
    return expect(last)

def pick():
    select_line_part()
    return open_popup()

try:
    # A pane that runs Codex, whose hook names the conversation on it.
    expect(line.encode())
    tmux('set-option', '-p', '-t', pane, '@notes-keeping-session', 'selected01-fixture')
    shown = pick()
    assert b'selected fixture URI' in shown and b"this pane's conversation" in shown, shown
    # An arrow key is not Esc: it neither closes the popup nor asks to abandon the note, and leaves nothing in it.
    keys(b'\x1b[C')
    time.sleep(0.2)
    keys(b'n')
    shown = expect(b'Ctrl+J')
    assert b'Note for:' in shown and b"this pane's conversation" in shown, shown
    keys(b'Synthetic\x1b[1;5C\x1b[3~ nte')
    expect(b'nte')
    keys(b'\x1b')
    expect(b'Drop this note?')
    keys(b'n')
    expect(b'Ctrl+J')
    keys(b'\x1b[D\x1b[Do\r')
    until_closed()
    assert not copy_log.exists(), 'direct capture ran the normal copy command'
    assert not tmux('list-buffers', '-F', '#{buffer_name}'), 'direct capture added a paste buffer'

    select_line_part()
    keys(b'y')
    until_format('#{pane_in_mode}', '0')
    stamp = module.key_path('stamps', server, pane)
    for _ in range(80):
        if stamp.exists() and copy_log.exists():
            break
        time.sleep(0.05)
    assert stamp.exists() and copy_log.read_text() == selected
    open_popup()
    keys(b'k')
    until_closed()
    found = held('selected01-fixture')
    assert [(row['quote'], row['text']) for row in found['notes']] == [(selected, 'Synthetic note')], found
    assert [row['text'] for row in found['kept']] == [selected], found

    # Without a selection the popup lists the waiting notes and the kept texts.
    shown = open_popup(b'Close')
    for part in (b'Notes waiting (1)', b'goes out with your next message', b'Kept (1)', b'Synthetic note', selected.encode()):
        assert part in shown, (part, shown)
    assert b'conversation' not in shown and b'Undo' not in shown, shown
    # ? shows the help, and any key goes back to the list.
    keys(b'?')
    shown = expect(b'Back')
    assert b'takes every waiting note along' in shown and b'edit the selected note' in shown, shown
    keys(b'\x1b')
    expect(b'Close')
    # e opens the note with its text; the list comes back with what was saved.
    keys(b'e')
    expect(b'Ctrl+J')
    keys(b' two\nlines\r')
    expect(b'Synthetic note two lines')
    assert held('selected01-fixture')['notes'][0]['text'] == 'Synthetic note two\nlines'
    keys(b'e')
    expect(b'Ctrl+J')
    keys(b'\x7f' * len(' two\nlines') + b'\r')
    expect(b'Close')
    assert held('selected01-fixture')['notes'][0]['text'] == 'Synthetic note'
    keys(b'x')
    shown = expect(b'Undo')
    assert b'Removed.' in shown and b'No note waits.' in shown and b'Notes waiting (0)' in shown and b'Undo' in shown, shown
    assert held('selected01-fixture')['notes'] == [] and len(held('selected01-fixture')['kept']) == 1
    keys(b'u')
    expect(b'Restored.')
    assert len(held('selected01-fixture')['notes']) == 1
    keys(b'\x1b[B')
    keys(b'x')
    expect(b'Removed.')
    assert len(held('selected01-fixture')['notes']) == 1 and held('selected01-fixture')['kept'] == []
    keys(b'x')
    expect(b'Removed.')
    keys(b'u')
    expect(b'Restored.')
    keys(b'u')
    expect(b'Restored.')
    assert len(held('selected01-fixture')['notes']) == 1 and len(held('selected01-fixture')['kept']) == 1
    # Undo selects what it restored.
    keys(b'\x1b[Bx')
    expect(b'Nothing kept.')
    keys(b'u')
    expect(b'Restored.')
    keys(b'x')
    expect(b'Nothing kept.')
    assert len(held('selected01-fixture')['notes']) == 1
    keys(b'u')
    expect(b'Restored.')
    # A note that went out since the popup drew it is not taken back.
    subprocess.run([cli, 'note', 'send', '--session', 'selected01-fixture'], check=True, cwd=fixture, env=env, stdout=subprocess.DEVNULL)
    keys(b'\x1b[Ax')
    expect(b'is already sent')
    keys(b'u')
    time.sleep(0.5)
    assert held('selected01-fixture')['notes'] == [], 'a note that went out waits again'
    assert len(held('selected01-fixture')['kept']) == 1, 'x removed another entry than the one that was selected'
    keys(b'\x1b')
    until_closed('list-popup')
    assert not list(fixture.rglob('*.sock')) and not list(fixture.rglob('service.pid')), 'a background service was started'

    # A pane without Codex.
    pane = tmux('new-window', '-P', '-F', '#{pane_id}', '-c', str(fixture), source_command)
    expect(line.encode())
    shown = open_popup(b'Close')
    assert b'newest conversation' in shown, shown
    keys(b'q')
    until_closed('list-popup')

    copy_log.unlink()
    buffers = tmux('list-buffers', '-F', '#{buffer_name}')
    tmux('set-option', '-p', '-t', pane, '@notes-keeping-session', 'in-pane')
    shown = pick()
    assert b'selected fixture URI' in shown and b"this pane's conversation" in shown, shown
    keys(b'n')
    expect(b'Ctrl+J')
    keys(b'x' * 4001 + b'\x13')
    expect(b'4,000 characters')
    # A pasted line end is no Enter.
    keys(b'\x7f' * 4001 + b'\x1b[200~Is that\rper user?\x1b[201~')
    expect(b'per user?')
    keys(b'\r')
    until_closed()
    notes = held('in-pane')['notes']
    assert [(note['quote'], note['text']) for note in notes] == [(selected, 'Is that\nper user?')], notes
    assert not copy_log.exists() and tmux('list-buffers', '-F', '#{buffer_name}') == buffers, 'a marked range was copied'

    pick()
    keys(b'\x1b')
    until_closed()

    select_line_part()
    keys(b'y')
    until_format('#{pane_in_mode}', '0')
    stamp = module.key_path('stamps', server, pane)
    for _ in range(80):
        if stamp.exists():
            break
        time.sleep(0.05)
    # The first copy after an install, before anything else made the state folder.
    fresh = fixture / 'fresh'
    subprocess.run([cli, 'stamp', server, pane], check=True, env={**env, 'NOTES_KEEPING_CODEX_STATE': str(fresh)})
    assert (fresh / 'stamps').is_dir() and fresh.stat().st_mode & 0o777 == 0o700, oct(fresh.stat().st_mode)
    open_popup()
    keys(b'k')
    until_closed()
    assert len(held('in-pane')['notes']) == 1 and [kept['text'] for kept in held('in-pane')['kept']] == [selected], held('in-pane')

    tmux('set-option', '-p', '-u', '-t', pane, '@notes-keeping-session')
    assert b'newest conversation' in pick()
    keys(b'k')
    until_closed()
    assert len(held('in-pane')['kept']) == 2

    # n in the list writes a note on the clipboard text, for a program that takes the mouse itself.
    pane = tmux('new-window', '-P', '-F', '#{pane_id}', '-c', str(fixture), source_command)
    expect(line.encode())
    tmux('set-option', '-p', '-t', pane, '@notes-keeping-session', 'sending')
    clipboard.write_text('')
    open_popup(b'Close')
    keys(b'n')
    expect(b'The clipboard is empty.')
    assert held('sending')['notes'] == []
    clipboard.write_text('copied by\nthe agent\n')
    keys(b'n')
    shown = expect(b'Ctrl+J')
    assert b'copied by the agent' in shown, shown
    keys(b'why?\r')
    expect(b'Notes waiting (1)')
    keys(b'n')
    expect(b'Ctrl+J')
    keys(b'and this?\r')
    expect(b'Notes waiting (2)')
    notes = held('sending')['notes']
    assert [(note['quote'], note['text']) for note in notes] == [('copied by\nthe agent', 'why?'), ('copied by\nthe agent', 'and this?')], notes
    # k in the list keeps the clipboard text, and selects it.
    keys(b'k')
    expect(b'Kept (1)')
    assert [kept['text'] for kept in held('sending')['kept']] == ['copied by\nthe agent'] and held('sending')['notes'] == notes, held('sending')
    keys(b'x')
    expect(b'Nothing kept.')
    assert held('sending')['kept'] == [] and held('sending')['notes'] == notes, held('sending')
    # s in a pane where the agent has ended: a shell would run the notes as commands, so it gets nothing.
    keys(b'q')
    until_closed('list-popup')
    buffers = tmux('list-buffers', '-F', '#{buffer_name}')

    def in_pane(command, session='sending'):
        global pane
        pane = tmux('new-window', '-P', '-F', '#{pane_id}', '-c', str(fixture), command)
        if session:
            tmux('set-option', '-p', '-t', pane, '@notes-keeping-session', session)

    def stand_in(kind):
        log = fixture / f'{kind}.log'
        return log, shlex.join(['python3', str(agent), str(log), kind])

    in_pane('PS1="ready> " exec bash --norc --noprofile')
    expect(b'ready> ')
    open_popup(b'Close')
    keys(b's')
    expect(b'A shell runs in this pane')
    keys(b'q')
    until_closed('list-popup')
    assert tmux('capture-pane', '-p', '-t', pane) == 'ready>', tmux('capture-pane', '-p', '-t', pane)
    assert held('sending')['notes'] == notes
    # Where ps tells nothing about the terminal, tmux's own name of the command decides.
    ps = fixture / 'bin/ps'
    ps.write_text('#!/bin/sh\nexit 1\n')
    ps.chmod(0o755)
    path = os.environ['PATH']
    os.environ['PATH'] = f'{fixture}/bin:{path}'
    in_pane('exec sleep 120')
    until_format('#{pane_current_command}', 'sleep')
    assert not module.is_shell(server, pane)
    in_pane('exec bash --norc --noprofile')
    until_format('#{pane_current_command}', 'bash')
    assert module.is_shell(server, pane)
    os.environ['PATH'] = path
    ps.unlink()

    # A dialog of the agent takes no text: Enter would answer it, so it is not pressed, and the notes wait again.
    log, command = stand_in('dialog')
    in_pane(command)
    expect(b'agent is ready')
    open_popup(b'Close')
    keys(b's')
    expect(b'did not take the notes')
    keys(b'q')
    until_closed('list-popup')
    assert not log.exists() and held('sending')['notes'] == notes, held('sending')

    # The agent of the pane gets the notes as one message, also from copy mode and when a script started it.
    log, command = stand_in('agent')
    in_pane(f'bash -c {shlex.quote(command + "; true")}')
    expect(b'agent is ready')
    tmux('copy-mode', '-t', pane)
    open_popup(b'Close')
    keys(b's')
    expect(b'Sent to the agent.')
    for _ in range(80):
        if log.exists():
            break
        time.sleep(0.05)
    sent = log.read_bytes()
    start, end = b'\x1b[200~Notes-keeping: the user wrote these notes', b'> copied by\n> the agent\nand this?\x1b[201~\rEND'
    assert sent.startswith(start) and sent.endswith(end) and sent.count(b'END') == 1 and b'> the agent\nwhy?' in sent, sent
    assert held('sending')['notes'] == []
    keys(b's')
    expect(b'No note to send.')
    keys(b'q')
    until_closed('list-popup')

    # From the popup of a selected text too: s sends the waiting notes, and the text is still there to keep.
    subprocess.run([cli, 'note', 'add', '--quote', 'a part', '--text', 'with a selection', '--session', 'sending', '--as', 'human'], check=True, cwd=fixture, env=env, stdout=subprocess.DEVNULL)
    log, command = stand_in('selected')
    in_pane(command)
    # The window before this one shows the same words, and copy mode freezes a pane that has not drawn them yet.
    for _ in range(80):
        if 'agent is ready' in tmux('capture-pane', '-p', '-t', pane):
            break
        time.sleep(0.05)
    keys(b'\x01[')
    until_format('#{pane_in_mode}', '1')
    for action in ('start-of-line', 'begin-selection'):
        tmux('send-keys', '-t', pane, '-X', action)
    tmux('send-keys', '-t', pane, '-X', '-N', '4', 'cursor-right')
    until_format('#{selection_present}', '1')
    shown = open_popup()
    assert b'Send' in shown, shown
    keys(b's')
    expect(b'Sent to the agent.')
    for _ in range(80):
        if log.exists():
            break
        time.sleep(0.05)
    assert log.read_bytes().count(b'with a selection') == 1 and held('sending')['notes'] == [], log.read_bytes()
    keys(b'k')
    until_closed()
    assert [kept['text'] for kept in held('sending')['kept']] == ['agent'], held('sending')

    # A program that named no conversation: the notes are pasted, and Enter stays with the user.
    log, command = stand_in('other')
    subprocess.run([cli, 'note', 'add', '--quote', 'a part', '--text', 'for another agent', '--session', 'sending', '--as', 'human'], check=True, cwd=fixture, env=env, stdout=subprocess.DEVNULL)
    in_pane(command, None)
    expect(b'agent is ready')
    open_popup(b'Close')
    keys(b's')
    expect(b'Pasted, not sent')
    keys(b'q')
    until_closed('list-popup')
    shown = tmux('capture-pane', '-p', '-t', pane)
    assert not log.exists() and 'for another agent' in shown, (log.exists(), shown)
    assert held('sending')['notes'] == []
    assert tmux('list-buffers', '-F', '#{buffer_name}') == buffers, 'sending left a paste buffer'
    database = sqlite3.connect(module.notes_dir() / '.lists/lists.sqlite')
    assert database.execute('SELECT DISTINCT actor FROM log').fetchall() == [('human',)]
    database.close()
    print('ok   in a pane without Codex, marked or copied text becomes a note or a kept text of its conversation')
    print('ok   in a pane with Codex too; without a selection the popup lists, removes and restores them, and no service runs')
    print('ok   n in the list writes a note on the clipboard; s sends the waiting notes to the agent of the pane, and never to a shell or a dialog')
finally:
    os.close(master)
    if client.poll() is None:
        client.terminate()
        try:
            client.wait(timeout=2)
        except subprocess.TimeoutExpired:
            client.kill()
            client.wait()
PY
