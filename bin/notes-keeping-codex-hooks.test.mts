import { afterEach, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// These run the hooks as Codex 0.178 does: its JSON on stdin, one process for each event.
const ROOT = join(import.meta.dir, '..')
const cli = join(import.meta.dir, 'notes-keeping')
const scratch: string[] = []
const running: (() => void)[] = []
setDefaultTimeout(30_000)

afterEach(() => {
  for (const stop of running.splice(0)) stop()
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Vars = Record<string, string | undefined>
type Answer = {
  systemMessage?: string
  decision?: string
  reason?: string
  hookSpecificOutput?: { hookEventName: string; additionalContext?: string; permissionDecision?: string; permissionDecisionReason?: string }
}

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nk-codex-')))
  scratch.push(root)
  for (const name of ['notes', 'app', 'bin']) mkdirSync(join(root, name))
  writeFileSync(join(root, 'bin/notes-keeping'), `#!/bin/sh\nexec '${cli}' "$@"\n`, { mode: 0o755 })
  const vars: Vars = {
    ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, NOTES_KEEPING_DIR: join(root, 'notes'), NOTES_KEEPING_CODEX_STATE: join(root, 'state'), PLUGIN_ROOT: ROOT,
    GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  }
  for (const name of ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'NOTES_KEEPING_SESSION', 'NOTES_KEEPING_OFFER', 'TMUX', 'TMUX_PANE']) delete vars[name]
  const app = join(root, 'app')
  // One command of the notes: the user's, or the agent's when it runs in Codex's shell.
  const notes = (session: string, args: string[], extra: Vars = {}) => {
    const done = Bun.spawnSync([cli, ...args, '--session', session, '--json'], { cwd: app, env: { ...vars, ...extra } })
    if (done.exitCode !== 0) throw new Error(done.stderr.toString())
    return JSON.parse(done.stdout.toString())
  }
  const agent = (session: string, ...args: string[]) => notes(session, args, { CODEX_THREAD_ID: session })
  // Runs the commands that the plugin's manifest has for this event.
  const hook = (session: string, event: string, input: Record<string, unknown> = {}, extra: Vars = {}): Answer => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'hooks/codex-hooks.json'), 'utf8')) as { hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]> }
    const subject = String(input.tool_name ?? input.source ?? '')
    const commands = (manifest.hooks[event] ?? []).filter(one => one.matcher === undefined || new RegExp(`^(${one.matcher})$`).test(subject)).flatMap(one => one.hooks)
    let answer: Answer = {}
    for (const { command } of commands) {
      const done = Bun.spawnSync(['sh', '-c', command], {
        cwd: app, env: { ...vars, ...extra }, stdin: new Blob([JSON.stringify({ session_id: session, cwd: app, hook_event_name: event, ...input })]),
      })
      if (done.exitCode !== 0) throw new Error(done.stderr.toString())
      const out = done.stdout.toString().trim()
      if (out !== '') answer = { ...answer, ...JSON.parse(out) as Answer }
    }
    return answer
  }
  const context = (session: string, event: string, input: Record<string, unknown>) => hook(session, event, input).hookSpecificOutput?.additionalContext ?? ''
  return { root, app, vars, dir: join(root, 'notes'), notes, agent, hook, context }
}

test('a new conversation shows the previous notes and tells the agent how to load one and to keep todos', () => {
  const f = fixture()
  expect(f.hook('c0', 'SessionStart', { source: 'startup' }).systemMessage).toBeUndefined()
  f.agent('c1', 'todo', 'add', '--title', 'Ship it')
  f.agent('c1', 'notes', 'title', 'Rate limits')
  for (const source of ['startup', 'clear', 'fork']) {
    const { systemMessage, hookSpecificOutput } = f.hook('c2', 'SessionStart', { source })
    expect(systemMessage).toContain('Previous notes in app\n  1  ')
    expect(systemMessage).toMatch(/1 {2}Today \d\d:\d\d {2}Rate limits: Ship it {2}1 open\n/)
    expect(systemMessage).toContain('Say "load 1"')
    expect(hookSpecificOutput).toMatchObject({ hookEventName: 'SessionStart' })
    expect(hookSpecificOutput?.additionalContext).toContain('notes load ID --session c2')
    expect(hookSpecificOutput?.additionalContext).toContain('todo add --title TITLE --session c2')
  }
  const off = f.hook('c2', 'SessionStart', { source: 'startup' }, { NOTES_KEEPING_OFFER: 'off' })
  expect(off.systemMessage).toBeUndefined()
  expect(off.hookSpecificOutput?.additionalContext).not.toContain('Rate limits')
  expect(off.hookSpecificOutput?.additionalContext).toContain('todo add --title TITLE --session c2')
})

test('after a load the user sees what it brought, after another command nothing', () => {
  const f = fixture()
  f.agent('c1', 'todo', 'add', '--title', 'Ship it')
  const after = (command: string) => f.hook('c2', 'PostToolUse', { tool_name: 'Bash', tool_input: { command } })
  expect(after(`'${cli}' notes load 9 --session c2`)).toEqual({})
  f.agent('c2', 'notes', 'load', '1')
  expect(after('git status')).toEqual({})
  expect(after(`'${cli}' notes load 1 --session c2`)).toEqual({ systemMessage: 'Loaded: Ship it  Say "unload it" to undo.\n  Todo   Ship it' })
  f.agent('c2', 'notes', 'unload')
  expect(after(`'${cli}' notes unload --session c2`)).toEqual({})
})

test('codex exec, where nobody can answer, gets no offer', () => {
  const f = fixture()
  f.agent('c1', 'todo', 'add', '--title', 'Ship it')
  const started = (source: unknown) => {
    const transcript_path = join(f.root, 'rollout.jsonl')
    writeFileSync(transcript_path, `${JSON.stringify({ type: 'session_meta', payload: { id: 'c2', source } })}\n{}\n`)
    return f.hook('c2', 'SessionStart', { source: 'startup', transcript_path }).systemMessage
  }
  expect(started('exec')).toBeUndefined()
  expect(started('cli')).toContain('Previous notes')
  expect(f.hook('c2', 'SessionStart', { source: 'startup', transcript_path: join(f.root, 'none') }).systemMessage).toContain('Previous notes')
})

test('a resumed or compacted conversation gets its todos and kept texts back, and no offer', () => {
  const f = fixture()
  f.agent('c1', 'todo', 'add', '--title', 'Ship it')
  f.notes('c1', ['keep', '--text', 'Deploys run from main only.'])
  for (const source of ['resume', 'compact']) {
    const { systemMessage, hookSpecificOutput } = f.hook('c1', 'SessionStart', { source })
    expect(systemMessage).toBeUndefined()
    expect(hookSpecificOutput?.additionalContext).toContain('Ship it')
    expect(hookSpecificOutput?.additionalContext).toContain('Deploys run from main only.')
  }
  expect(f.context('c3', 'SessionStart', { source: 'resume' })).toContain('todo add --title TITLE --session c3')
})

test('a message carries the waiting notes once, and the todos that someone else changed', () => {
  const f = fixture()
  expect(f.hook('c1', 'UserPromptSubmit', { prompt: 'hi' })).toEqual({})
  const { id } = f.agent('c1', 'todo', 'add', '--title', 'Ship it')
  expect(f.hook('c1', 'UserPromptSubmit', { prompt: 'hi' })).toEqual({})
  f.notes('c1', ['note', 'add', '--quote', 'The limit is 100', '--text', 'per user?'])
  f.notes('c1', ['todo', 'set', id, 'dropped'])
  const { systemMessage, hookSpecificOutput } = f.hook('c1', 'UserPromptSubmit', { prompt: 'go on' })
  expect(systemMessage).toBe('1 note sent.')
  const changes = hookSpecificOutput?.additionalContext
  expect(changes).toContain('> The limit is 100\nper user?')
  expect(changes).toContain(`${id}  dropped  Ship it`)
  expect(f.hook('c1', 'UserPromptSubmit', { prompt: 'and?' })).toEqual({})
})

test('an agent that leaves a todo working is reminded once before it finishes', () => {
  const f = fixture()
  expect(f.hook('c1', 'Stop', { stop_hook_active: false })).toEqual({})
  const { id } = f.agent('c1', 'todo', 'add', '--title', 'Ship it')
  f.agent('c1', 'todo', 'set', id, 'working')
  f.agent('c1', 'notes', 'title', 'Shipping')
  const answer = f.hook('c1', 'Stop', { stop_hook_active: false })
  expect(answer).toMatchObject({ decision: 'block' })
  expect(answer.reason).toContain(`${id}  Ship it`)
  // It goes on because of the reminder, and starts something else: it is left to finish.
  f.agent('c1', 'todo', 'set', f.agent('c1', 'todo', 'add', '--title', 'Announce it').id, 'working')
  expect(f.hook('c1', 'Stop', { stop_hook_active: true })).toEqual({})
})

test('the agent cannot act as the user or write in the notes folder', () => {
  const f = fixture()
  const denied = (tool_name: string, command: string) => {
    const said = f.hook('c1', 'PreToolUse', { tool_name, tool_input: { command } }).hookSpecificOutput
    if (said !== undefined) expect(said).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' })
    return said?.permissionDecisionReason
  }
  const patch = (...lines: string[]) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n')
  expect(denied('Bash', 'notes-keeping todo add --title x --as human')).toContain('--as human')
  expect(denied('Bash', `rm ${f.dir}/a.md`)).toContain(f.dir)
  expect(denied('Bash', 'notes-keeping todo list')).toBeUndefined()
  for (const line of [`*** Add File: ${f.dir}/a.md`, '*** Update File: ../notes/a.md', `*** Delete File: ${f.dir}/a.md`]) {
    expect(denied('apply_patch', patch(line, '+x'))).toContain('/notes/a.md')
  }
  expect(denied('apply_patch', patch('*** Update File: a.md', `*** Move to: ${f.dir}/a.md`))).toContain('/notes/a.md')
  expect(denied('apply_patch', patch('*** Update File: a.md', `+${f.dir}/a.md`))).toBeUndefined()
})

test("Codex's shell acts as the agent codex, also when a Claude Code session started it", () => {
  const f = fixture()
  const done = Bun.spawnSync([cli, 'todo', 'add', '--title', 'By default'], { cwd: f.app, env: { ...f.vars, CODEX_THREAD_ID: 'c1', CLAUDE_CODE_SESSION_ID: 'outer' } })
  expect(done.exitCode).toBe(0)
  expect(f.notes('c1', ['notes', 'show']).open).toBe(1)
  // The user would have changed it, and the agent would be told.
  expect(f.hook('c1', 'UserPromptSubmit', { prompt: 'hi' })).toEqual({})
})

test('in tmux, Codex names its conversation on its pane; one that an agent starts there does not', async () => {
  const f = fixture()
  const server = `nk-codex-${process.pid}`
  running.push(() => Bun.spawnSync(['tmux', '-L', server, 'kill-server']))
  // The hook looks for a parent process named codex.
  const codex = join(f.root, 'codex')
  symlinkSync('/bin/bash', codex)
  const script = (name: string, session: string, then: string) => {
    const input = JSON.stringify({ session_id: session, cwd: f.app, hook_event_name: 'SessionStart', source: 'startup' })
    writeFileSync(join(f.root, name), `printf '%s' '${input}' | '${join(ROOT, 'bin/notes-keeping-codex')}' hook >/dev/null\n${then}\n`)
  }
  script('exec.sh', 'in-exec', `touch '${f.root}/exec-ran'`)
  script('tui.sh', 'in-tui', [
    `touch '${f.root}/named'`,
    `python3 -c 'import subprocess, sys; subprocess.run(sys.argv[1:], start_new_session=True)' '${codex}' '${f.root}/exec.sh'`,
    `touch '${f.root}/done'`, 'sleep 60',
  ].join('\n'))
  const tmux = (...args: string[]) => Bun.spawnSync(['tmux', '-L', server, '-f', '/dev/null', ...args], { cwd: f.app, env: f.vars }).stdout.toString().trim()
  tmux('new-session', '-d', '-s', 'w', codex, join(f.root, 'tui.sh'))
  const nameAfter = async (file: string) => {
    for (let waited = 0; waited < 15_000 && !existsSync(join(f.root, file)); waited += 50) await Bun.sleep(50)
    return tmux('show-options', '-pqv', '-t', 'w', '@notes-keeping-session')
  }
  expect(await nameAfter('named')).toBe('in-tui')
  expect(await nameAfter('done')).toBe('in-tui')
  expect(existsSync(join(f.root, 'exec-ran'))).toBe(true)
})
