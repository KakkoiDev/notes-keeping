#!/usr/bin/env bash
set -uo pipefail

ADAPTER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/notes-keeping-codex"
TMP_ROOT="${TMPDIR:-/tmp}"
H="$(mktemp -d "$TMP_ROOT/nk-codex.XXXXXX")"
trap '"${ADAPTER%/*}/notes-keeping-tui" stop >/dev/null 2>&1 || true' EXIT
export NOTES_KEEPING_DIR="$H/notes"
export NOTES_KEEPING_CODEX_STATE="$H/state"
export GIT_AUTHOR_NAME='notes-keeping test'
export GIT_AUTHOR_EMAIL='test@example.invalid'
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME"
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
export NOTES_KEEPING_BRIDGE="$H/bridge"
pass=0
fail=0

printf '%s\n' '#!/usr/bin/env bash' "cat >> \"\$NOTES_KEEPING_DIR/bridge-notify\"" > "$NOTES_KEEPING_BRIDGE"
chmod +x "$NOTES_KEEPING_BRIDGE"

check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
    printf 'ok   %s\n' "$1"
  else
    fail=$((fail + 1))
    printf 'FAIL %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3"
  fi
}

hook() {
  printf '{"session_id":"thread-123","cwd":"/work/sample","hook_event_name":"%s","source":"startup"}\n' "$1" | "$ADAPTER" hook
}

hook SessionStart >/dev/null
file="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["path"])' "$H/state/sessions/thread-123.json")"
check 'session start creates a per-session notes file' yes "$([ -f "$file" ] && echo yes || echo no)"
check 'new notes file records the Codex session' yes "$(grep -q 'Sessions: thread-123' "$file" && echo yes || echo no)"

added="$($ADAPTER --file "$file" add 'Ship the adapter')"
id="${added%% *}"
check 'add writes an open item with an id' yes "$(grep -q -- "- \[ \] Ship the adapter <!-- id:$id -->" "$file" && echo yes || echo no)"
check 'add records Codex in the action log' yes "$(grep -q '| codex | added |' "$file" && echo yes || echo no)"
check 'add refuses a duplicate item' 2 "$($ADAPTER --file "$file" add 'Ship the adapter' >/dev/null 2>&1; echo $?)"

prompt="$(hook UserPromptSubmit)"
check 'prompt hook says how to change a todo of the old file' yes "$(case "$prompt" in *"--file \\\"$file\\\" status"*) echo yes ;; *) echo no ;; esac)"
check 'prompt hook injects the current open todo' yes "$(case "$prompt" in *'- [ ] Ship the adapter'*) echo yes ;; *) echo no ;; esac)"

$ADAPTER --file "$file" status "$id" in-progress >/dev/null
$ADAPTER --file "$file" status "$id" paused --reason 'waiting for review' >/dev/null
check 'status changes reuse the shared marker format' yes "$(grep -q -- "- \[/\] Ship the adapter <!-- paused:waiting for review --> <!-- id:$id -->" "$file" && echo yes || echo no)"
check 'each status change gets a Codex log row' 2 "$(grep -c '| codex | status |' "$file" | tr -d ' ')"
check 'existing bridge receives adds and status changes' 3 "$(grep -Ec '^\+ \[ \] Ship the adapter|Ship the adapter: (todo -> in-progress|in-progress -> paused) \(codex\)' "$H/notes/bridge-notify" | tr -d ' ')"
check 'prompt hook includes a paused reason' yes "$(hook UserPromptSubmit | grep -q 'paused: waiting for review' && echo yes || echo no)"
check 'compaction start restores todo context' yes "$(printf '{"session_id":"thread-123","cwd":"/work/sample","hook_event_name":"SessionStart","source":"compact"}\n' | "$ADAPTER" hook | grep -q 'paused: waiting for review' && echo yes || echo no)"

$ADAPTER --file "$file" objective 'Deliver Codex support' >/dev/null
$ADAPTER --file "$file" objective 'Second objective becomes update' >/dev/null
$ADAPTER --file "$file" update 'Adapter tests pass' >/dev/null
$ADAPTER --file "$file" important 'Keep this exact fact' >/dev/null
check 'objective command uses the existing notes section' yes "$(grep -q '^Deliver Codex support$' "$file" && echo yes || echo no)"
check 'later objective uses the existing update format' yes "$(grep -q '^Second objective becomes update$' "$file" && echo yes || echo no)"
check 'update command uses the existing update format' 2 "$(grep -c '^\[UPDATE\] ' "$file" | tr -d ' ')"
check 'objective and update changes are logged' 3 "$(grep -Ec '\| codex \| (objective|update) \|' "$file" | tr -d ' ')"
check 'important command uses AI attribution and logs it' yes "$(grep -q '^\[AI_AGENT\] Keep this exact fact$' "$file" && grep -q '| codex | important |' "$file" && echo yes || echo no)"

same="$(hook SessionStart >/dev/null; find "$H/notes" -maxdepth 1 -name '*.md' | wc -l | tr -d ' ')"
check 'repeated session start reuses the binding' 1 "$same"

printf '{"session_id":"never-started","cwd":"/work/sample","hook_event_name":"SessionEnd"}\n' | "$ADAPTER" hook >/dev/null
check 'session end never creates an orphan note or binding' no "$([ -e "$H/state/sessions/never-started.json" ] && echo yes || echo no)"

trim_test() {
  python3 - "${ADAPTER%/*}" <<'PY'
import json
import os
import subprocess
import sys
from pathlib import Path

bin_dir = Path(sys.argv[1])
root = Path(os.environ['NOTES_KEEPING_DIR'])
note = root / 'trim.md'
archive = note.with_name(note.name + '.archive.md')
prefix = (
    b'# Objectives\r\n\r\nSessions: sample\r\n\r\nKeep objective\r\n\r\n'
    b'## Updates\r\n\r\n# Todo\r\n\r\n- [ ] Keep open\r\n- [/] Keep paused\r\n- [x] Keep done\r\n\r\n'
    b'# Important\r\n\r\n# Chat\r\n\r\n# Calls\r\n\r\nKeep call\r\n\r\n# Logs\r\n\r\n'
)
old = b'- 2025-01-01T00:00:00Z | unknown | update | - | - | ' + b'a' * (260 * 1024) + b'\r\n'
middle = b'- 2025-01-02T00:00:00Z | unknown | update | - | - | middle\r\n'
pending = b'- 2025-01-03T00:00:00Z | unknown | recorded | - | - | nk-0123456789abcdef pending\r\n'
new = b'- 2025-01-04T00:00:00Z | unknown | update | - | - | newest\r\n'
tail = b'# Other\r\n' + old[:80] + b'\r\n'
before = prefix + old + pending + new + middle + tail
note.write_bytes(before)

def run(*flags):
    return subprocess.run(
        [bin_dir / 'notes-keeping-bridge', 'trim', note, '--by', 'operator', *flags],
        capture_output=True, text=True,
    )

def trim(*flags):
    done = run(*flags)
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)

def git(*args):
    return subprocess.check_output(['git', '-C', root, *args])

head = git('rev-parse', 'HEAD')
preview = trim('--keep-logs', '1', '--dry-run')
assert preview['moved'] == 2 and preview['afterBytes'] == len(prefix + pending + new + tail), preview
assert note.read_bytes() == before and not archive.exists() and git('rev-parse', 'HEAD') == head

note.write_bytes(before + b'newer change\r\n')
conflict = run('--keep-logs', '1', '--revision', preview['revision'])
assert conflict.returncode != 0 and 'note changed' in conflict.stderr, conflict
assert note.read_bytes() == before + b'newer change\r\n' and not archive.exists()
assert git('rev-parse', 'HEAD') == head
note.write_bytes(before)

archive.symlink_to(note)
refused = run('--keep-logs', '1')
assert refused.returncode != 0 and note.read_bytes() == before and archive.is_symlink(), refused
archive.unlink()

# Force the post-trim commit to fail after archiving, then retry with the same revision.
hooks = root / '.git' / 'trim-test-hooks'
hooks.mkdir()
subprocess.run(['git', '-C', root, 'config', 'core.hooksPath', hooks], check=True)
hook = hooks / 'pre-commit'
hook.write_text('#!/bin/sh\ntest ! -s trim.md.archive.md\n')
hook.chmod(0o700)
refused = run('--keep-logs', '1', '--revision', preview['revision'])
assert refused.returncode != 0 and 'live note restored' in refused.stderr, refused
assert note.read_bytes() == before
archived = archive.read_bytes()
assert old + middle in archived
hook.unlink()

result = trim('--keep-logs', '1', '--revision', preview['revision'])
assert result['moved'] == 2 and result['afterBytes'] == preview['afterBytes'], result
assert note.read_bytes() == prefix + pending + new + tail
assert archive.read_bytes() == archived and pending not in archived
assert git('show', 'HEAD~:trim.md') == before
assert git('show', 'HEAD:trim.md') == note.read_bytes()
assert git('show', 'HEAD:trim.md.archive.md') == archive.read_bytes()

again = trim('--keep-logs', '0')
assert again['moved'] == 1 and note.read_bytes() == prefix + pending + tail, again
archive_after = archive.read_bytes()
assert old + middle in archive_after and new in archive_after
assert trim('--keep-logs', '0')['moved'] == 0 and archive.read_bytes() == archive_after

large = '# Objectives\n\n' + 'x' * (256 * 1024 - 1 - len('# Objectives\n\n'))
request = {
    'version': 1, 'kind': 'replace', 'actor': 'unknown', 'transport': 'test',
    'eventId': '0' * 32, 'at': 0, 'text': large, 'commit': False,
}
large_note = root / 'large.md'
done = subprocess.run([bin_dir / 'notes-keeping-engine', '--file', large_note],
                      input=json.dumps(request), capture_output=True, text=True)
assert done.returncode == 0 and large_note.read_text() == large, done.stderr
request['text'] += 'xx'
done = subprocess.run([bin_dir / 'notes-keeping-engine', '--file', root / 'too-large.md'],
                      input=json.dumps(request), capture_output=True, text=True)
assert done.returncode != 0 and 'text is invalid or too large' in done.stderr, done.stderr
PY
}

check 'bridge trim previews, checks revisions, and archives only old log rows with local history' 0 "$(trim_test; echo $?)"

# Codex remembers the real folder of the version it was installed from, and refuses another one.
mkdir -p "$H/fake" "$H/v1" "$H/v2"
cp -R "$(dirname "$ADAPTER")" "$H/v1/bin"
cp -R "$(dirname "$ADAPTER")" "$H/v2/bin"
cat > "$H/fake/codex" <<'FAKE'
#!/usr/bin/env bash
source="$(dirname "$0")/source"
case "$*" in
  'plugin marketplace add '*)
    root="$(cd "$4" && pwd -P)"
    [ ! -f "$source" ] || [ "$(cat "$source")" = "$root" ] || exit 1
    echo "$root" > "$source" ;;
  'plugin marketplace remove notes-keeping') [ -f "$source" ] && rm "$source" ;;
esac
FAKE
printf '#!/usr/bin/env bash\n' > "$H/fake/notes-keeping"
chmod +x "$H/fake/codex" "$H/fake/notes-keeping"
install_codex() { PATH="$H/fake:$PATH" "$H/current/bin/install-codex" >/dev/null 2>&1; echo $?; }
ln -s "$H/v1" "$H/current"
check 'the installer adds the plugin to a new Codex' 0 "$(install_codex)"
ln -sfn "$H/v2" "$H/current"
check 'the installer runs again after an update' 0 "$(install_codex)"
check 'and Codex then uses the new version' "$(cd "$H/v2" && pwd -P)" "$(cat "$H/fake/source")"

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
