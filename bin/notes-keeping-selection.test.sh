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
trap '"$ROOT/bin/notes-keeping" stop >/dev/null 2>&1 || true; tmux -L "$TEST_TMUX" kill-server >/dev/null 2>&1 || true' EXIT

python3 - <<'PY'
import fcntl
import json
import os
import pty
import re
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
server_env = {**env, 'CLAUDE_CODE_SESSION_ID': 'started-tmux'}

def tmux(*args):
    return subprocess.check_output(server_cmd + list(args), env=server_env, text=True).strip()

selected = 'selected fixture URI https://example.org/proof'
line = 'before ' + selected + ' after'
source_command = 'printf "%s\\n" ' + shlex.quote(line) + '; exec sleep 120'
pane = tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', 'notes', '-c', str(fixture), source_command)
server = tmux('display-message', '-p', '#{socket_path}')
session = tmux('display-message', '-p', '#{session_id}')
target = module.mapping_header(server, pane, session)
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
opened, _ = module.workspace(target)
note = module.notes_dir() / opened['target']
original = note.read_bytes()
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

def close_draft():
    keys(b'q')
    expect(b'Discard')
    keys(b'y')
    until_format('#{pane_in_mode}', '0')
    for _ in range(80):
        commands = subprocess.check_output(['ps', '-axo', 'command='], text=True)
        if f'{root}/bin/notes-keeping-tui popup ' not in commands:
            return
        time.sleep(0.05)
    raise AssertionError('Notes draft popup did not close')

try:
    expect(line.encode())
    select_line_part()
    keys(b'\x01N')
    direct = expect(b'Draft (in memory only')
    assert f'Send selection ({len(selected.encode())} bytes)'.encode() in direct, re.findall(rb'Send selection \([^)]*\)', direct)
    if b'selected fixture URI' not in direct.split(b'Draft (in memory only', 1)[1]:
        expect(b'selected fixture URI')
    assert not copy_log.exists(), 'direct capture ran the normal copy command'
    assert not tmux('list-buffers', '-F', '#{buffer_name}'), 'direct capture added a paste buffer'

    keys(b'r')
    composer = expect(b'Your reply')
    assert b'Reply to selected text' in composer and selected.encode() in composer
    keys(b'Unsaved reply\x1b')
    expect(b'Abandon these draft edits')
    keys(b'y')
    expect(b'Draft (in memory only')
    _, queue = module.request({'type': 'queue-read', **target})
    assert json.loads(queue) == []

    keys(b'r')
    expect(b'Your reply')
    keys(b'Synthetic reply\x13')
    expect(b'Reply queued.')
    keys(b'8')
    expect(b'Reply: Synthetic reply')
    _, queue = module.request({'type': 'queue-read', **target})
    assert json.loads(queue) == [{'agent': selected, 'user': 'Synthetic reply'}]
    close_draft()

    select_line_part()
    keys(b'y')
    until_format('#{pane_in_mode}', '0')
    stamp = module.key_path('stamps', server, pane)
    for _ in range(80):
        if stamp.exists() and copy_log.exists():
            break
        time.sleep(0.05)
    assert stamp.exists() and copy_log.read_text() == selected
    keys(b'\x01N')
    copied = expect(b'Draft (in memory only')
    if b'selected fixture URI' not in copied.split(b'Draft (in memory only', 1)[1]:
        expect(b'selected fixture URI')
    close_draft()

    subprocess.run([cli, 'stop'], check=True, stdout=subprocess.DEVNULL)
    keys(b'\x01N')
    expect(b'No todos in this session.')
    keys(b'r')
    expect(b'Open Notes with a marked tmux selection')
    keys(b'5')
    expect(b'Empty draft.')
    keys(b'r')
    expect(b'Open Notes with a marked tmux selection')
    keys(b'e')
    expect(b'Ctrl+S')
    keys(b'External terminal paste fixture\x13')
    pasted = expect(b'Draft (in memory only')
    if b'External terminal paste fixture' not in pasted:
        expect(b'External terminal paste fixture')
    close_draft()
    assert note.read_bytes() == original

    # A pane without Codex: the text goes to the store, as a note or a kept text.
    def held(session):
        shown = subprocess.check_output([cli, 'notes', 'show', '--session', session, '--json'], cwd=fixture, env=env, text=True)
        return json.loads(shown)

    def until_closed():
        for _ in range(80):
            commands = subprocess.check_output(['ps', '-axo', 'command='], text=True)
            if f'{root}/bin/notes-keeping-tui pick-popup ' not in commands:
                assert not list((fixture / 'state/runtime').glob('selection-*')), 'the selected text was left on disk'
                return
            time.sleep(0.05)
        raise AssertionError('the popup did not close')

    def open_popup():
        # What an earlier popup drew must not pass for the new one.
        while select.select([master], [], [], 0.3)[0]:
            os.read(master, 65536)
        keys(b'\x01N')
        return expect(b'Cancel')

    def pick():
        select_line_part()
        return open_popup()

    pane = tmux('new-window', '-P', '-F', '#{pane_id}', '-c', str(fixture), source_command)
    expect(line.encode())
    keys(b'\x01N')
    expect(b'mark or copy text first')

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
    print('ok   real tmux capture, quoted reply, queue and cancel, copy preservation, empty-draft guidance, and terminal paste without note writes')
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
