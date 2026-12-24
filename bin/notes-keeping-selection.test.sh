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
import signal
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
server_env = {**env, 'CLAUDE_CODE_SESSION_ID': 'started-tmux'}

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

def resize(rows, columns):
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', rows, columns, 0, 0))
    client.send_signal(signal.SIGWINCH)
    until_format('#{window_width}', str(columns))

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
    # A key that sends an escape sequence is not Esc: it neither closes the popup nor asks to abandon the note.
    keys(b'\x1b[A\x1b[D\x1b[3~n')
    expect(b'Ctrl+S')
    keys(b'Synthetic\x1b[D\x1bOC\x1b[3~\x1b[1;5D note')
    typed = expect(b' note')
    assert b'Abandon' not in typed, typed
    keys(b'\x1b')
    expect(b'Abandon')
    keys(b'\x1b[C')
    expect(b'Continuing edit')
    keys(b'\x13')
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
    keys(b'i')
    until_closed()
    found = held('selected01-fixture')
    assert [(row['quote'], row['text']) for row in found['notes']] == [(selected, 'Synthetic note')], found
    assert [row['text'] for row in found['kept']] == [selected], found

    # Without a selection the popup lists the waiting notes and the kept texts.
    shown = open_popup(b'Close')
    for part in (b"this pane's conversation", b'0 open todos', b'1 note waiting', b'NOTES WAITING', b'KEPT', b'Synthetic note', selected.encode()):
        assert part in shown, (part, shown)
    keys(b'x')
    shown = expect(b'Removed.')
    assert b'No note waits.' in shown and b'0 notes waiting' in shown, shown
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
    keys(b'jx')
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
    keys(b'\x01N')
    shown = expect(b'Close')
    assert b'newest conversation' in shown, shown
    keys(b'q')
    until_closed('list-popup')

    # A list longer than the popup says what it leaves out.
    resize(30, 110)
    tmux('set-option', '-p', '-t', pane, '@notes-keeping-session', 'long-list')
    for number in range(3):
        subprocess.run([cli, 'note', 'add', '--quote', f'quote {number}', '--text', f'note {number}', '--session', 'long-list', '--as', 'human'], check=True, cwd=fixture, env=env, stdout=subprocess.DEVNULL)
    subprocess.run([cli, 'keep', '--text', 'kept fixture', '--session', 'long-list', '--as', 'human'], check=True, cwd=fixture, env=env, stdout=subprocess.DEVNULL)
    shown = open_popup(b'Close')
    assert b'... 1 kept text below' in shown and b'kept fixture' not in shown, shown
    keys(b'jjj')
    expect(b'kept fixture')
    keys(b'q')
    until_closed('list-popup')
    resize(36, 120)

    copy_log.unlink()
    buffers = tmux('list-buffers', '-F', '#{buffer_name}')
    tmux('set-option', '-p', '-t', pane, '@notes-keeping-session', 'in-pane')
    shown = pick()
    assert b'selected fixture URI' in shown and b"this pane's conversation" in shown, shown
    keys(b'n')
    expect(b'Ctrl+S')
    keys(b'x' * 4001 + b'\x13')
    expect(b'4,000 characters')
    keys(b'n' + b'\x7f' * 4001 + b'Is that per user?\x13')
    until_closed()
    notes = held('in-pane')['notes']
    assert [(note['quote'], note['text']) for note in notes] == [(selected, 'Is that per user?')], notes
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
    keys(b'i')
    until_closed()
    assert len(held('in-pane')['notes']) == 1 and [kept['text'] for kept in held('in-pane')['kept']] == [selected], held('in-pane')

    tmux('set-option', '-p', '-u', '-t', pane, '@notes-keeping-session')
    assert b'newest conversation' in pick()
    keys(b'i')
    until_closed()
    assert len(held('in-pane')['kept']) == 2
    database = sqlite3.connect(module.notes_dir() / '.lists/lists.sqlite')
    assert database.execute('SELECT DISTINCT actor FROM log').fetchall() == [('human',)]
    database.close()
    print('ok   in a pane without Codex, marked or copied text becomes a note or a kept text of its conversation')
    print('ok   in a pane with Codex too; without a selection the popup lists, removes and restores them, and no service runs')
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
