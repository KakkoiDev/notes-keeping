import { afterEach, expect, setDefaultTimeout, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COMMANDS } from '../hooks/help'

// The conventions of https://clig.dev that every command keeps: help, exit codes, what goes to stderr, and output for people.
const bin = (name: string) => join(import.meta.dir, name)
const cli = bin('notes-keeping')
const scratch: string[] = []
setDefaultTimeout(60_000)

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// tmux, codex and an installed notes-keeping are fakes that log their arguments: no test can reach the real ones.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'nk-help-'))
  scratch.push(root)
  const [fakes, notes, calls, config] = ['fakes', 'notes', 'calls', 'tmux.conf'].map(name => join(root, name)) as [string, string, string, string]
  mkdirSync(fakes)
  mkdirSync(notes, { mode: 0o700 })
  for (const name of ['tmux', 'codex', 'notes-keeping']) {
    writeFileSync(join(fakes, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\n[ "$1" != -V ] || echo 'tmux 3.5'\n`)
    chmodSync(join(fakes, name), 0o755)
  }
  const env: Record<string, string | undefined> = {
    ...process.env, PATH: `${fakes}:${process.env.PATH}`, HOME: root, NOTES_KEEPING_DIR: notes, NOTES_KEEPING_BRIDGE: '', NOTES_KEEPING_SESSION: 's1',
    NOTES_KEEPING_CODEX_STATE: join(root, 'state'), NOTES_KEEPING_TMUX_CONF: config,
  }
  for (const name of ['CLAUDE_CODE_SESSION_ID', 'PI_SESSION_ID', 'CODEX_THREAD_ID', 'NOTES_KEEPING_COMMAND', 'TMUX', 'TMUX_PANE', 'DEBUG']) delete env[name]
  const start = async (args: string[], extra: Record<string, string> = {}) => {
    const done = Bun.spawn(args, { env: { ...env, ...extra }, cwd: root, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([new Response(done.stdout).text(), new Response(done.stderr).text(), done.exited])
    return { code, out, err }
  }
  const run = (...args: string[]) => start([cli, ...args])
  // stdin, stdout and stderr are one terminal.
  const terminal = async (...args: string[]) => (await start(['python3', '-c',
    'import pty, sys; pty.spawn(sys.argv[1:])', cli, ...args])).out.replaceAll('\r\n', '\n').replace(/^\^D\x08\x08/, '')
  const called = () => existsSync(calls) ? readFileSync(calls, 'utf8') : ''
  return { root, notes, config, start, run, terminal, called }
}

test('every command shows its help for --help, -h and help, does nothing else, and exits 0', async () => {
  const f = fixture()
  for (const [name, { about }] of Object.entries(COMMANDS)) {
    const words = name.split(' ')
    // codex has its own --help: that command only passes arguments on.
    const forms = name === 'codex' ? [['help', name]]
      : [['help', ...words], [...words, '--help'], [...words, '-h'], ...(name === '--file' ? [] : [[...words, '--wrong', 'x', '-h']])]
    for (const { code, out, err } of await Promise.all(forms.map(form => f.run(...form)))) {
      expect([name, code, err]).toEqual([name, 0, ''])
      expect(out).toStartWith(`${about}\n`)
      expect(out).toContain('\nUsage:\n')
    }
  }
  expect(Object.keys(COMMANDS).length).toBeGreaterThan(30)
  expect(f.called()).toBe('')
  for (const path of [f.config, join(f.root, 'state'), join(f.notes, '.lists')]) expect([path, existsSync(path)]).toEqual([path, false])
})

test('--help on a command that acts does not act', async () => {
  const f = fixture()
  for (const args of [['tmux', 'install'], ['tmux', 'uninstall'], ['stop']]) await f.run(...args, '--help')
  await f.start([bin('install-codex'), '--help'])
  expect(f.called()).toBe('')
  for (const path of [f.config, join(f.root, 'state')]) expect([path, existsSync(path)]).toEqual([path, false])
})

test('the top-level help names every group, the documentation and where to report a problem', async () => {
  const f = fixture()
  const { code, out, err } = await f.run('--help')
  expect([code, err]).toEqual([0, ''])
  for (const form of [[], ['-h'], ['help']]) expect(await f.run(...form)).toEqual({ code, out, err })
  for (const name of Object.keys(COMMANDS)) expect(out).toContain(name.split(' ')[0]!)
  expect(out).toContain('https://github.com/KakkoiDev/notes-keeping#')
  expect(out).toContain('https://github.com/KakkoiDev/notes-keeping/issues')
  expect(out.indexOf('Examples:')).toBeLessThan(out.indexOf('Commands:'))
})

test('the scripts behind the command show help too', async () => {
  const f = fixture()
  for (const name of ['install-codex', 'install-cli', 'notes-keeping-lists', 'notes-keeping-tasks', 'notes-keeping-bridge', 'notes-keeping-codex']) {
    const { code, out, err } = await f.start([bin(name), '--help'])
    expect([name, code, err]).toEqual([name, 0, ''])
    expect(out).toMatch(/usage|notes-file/i)
  }
})

test('a wrong command exits 2, writes nothing to stdout, and says what is wrong and what to type', async () => {
  const f = fixture()
  const refused = async (message: string, ...args: string[]) => {
    const { code, out, err } = await f.run(...args)
    expect([args, code, out]).toEqual([args, 2, ''])
    expect(err).toStartWith('notes-keeping: ')
    expect(err).toContain(message)
    expect(err).toContain('--help')
    expect(err.split('\n').length).toBeLessThan(9)
  }
  await refused('Did you mean "todo"?', 'tood')
  await refused('no command "frobnicate"', 'frobnicate')
  await refused('notes-keeping --file PATH show', 'show')
  await refused('the command comes first', '--json', 'todo', 'list')
  await refused('no command "nonsense"', 'help', 'nonsense')
  await refused('Did you mean "todo list"?', 'todo', 'lst')
  await refused('todo needs a command: add, set, list', 'todo')
  await refused('tasks needs a command: list, create, edit, sync, resolve, recap', 'tasks')
  await refused('Did you mean "tasks create"?', 'tasks', 'creat')
  await refused('no option --titel. Did you mean --title?', 'todo', 'add', '--titel', 'x')
  await refused('todo add does not take --reason', 'todo', 'add', '--title', 'x', '--reason', 'y')
  await refused('todo list takes no "extra"', 'todo', 'list', 'extra')
  await refused('--title needs a value', 'todo', 'add', '--title')
  await refused('--text=-', 'keep', '--text', '-x')
  await refused('context takes either --full or --changes', 'context')
  await refused('no option --statsu. Did you mean --status?', 'tasks', 'edit', 'abc', '--statsu', 'done')
  await refused('tasks create needs a title', 'tasks', 'create')
  await refused('tasks edit needs an ID', 'tasks', 'edit')
  await refused('nothing to change', 'tasks', 'edit', 'abc')
  await refused('Status must be one of', 'tasks', 'create', 'x', '--status', 'finished')
  await refused('--keep local or --keep remote', 'tasks', 'resolve', 'abc')
  await refused('--today takes a date', 'tasks', 'recap', '--today', '2027-13-45')
  await refused('--watch takes whole seconds', 'tasks', 'sync', '--watch', '1')
  await refused('--port takes a number', 'dashboard', '--port', 'http')
  await refused('stop takes no "now"', 'stop', 'now')
  await refused('version takes no "now"', 'version', 'now')
  await refused('tmux needs a command: install, uninstall, print', 'tmux')
  await refused('Did you mean "tmux install"?', 'tmux', 'instal')
  await refused('tmux install takes no "now"', 'tmux', 'install', 'now')
  await refused('unrecognized arguments', 'update', 'now')
  await refused('no command "shwo"', '--file', 'x.md', 'shwo')
  await refused('--file needs a path', '--file')
  await refused('Quote a text of several words', 'tasks', 'create', 'two', 'words')
  expect((await f.run('stop', 'now')).err).not.toContain('Quote')
  expect(f.called()).toBe('')
  expect(existsSync(join(f.notes, '.lists'))).toBe(false)
})

test('a refused change exits 1 for tasks as it does for todos', async () => {
  const f = fixture()
  expect(await f.run('tasks', 'edit', 'abc1234', '--status', 'done'))
    .toEqual({ code: 1, out: '', err: 'notes-keeping: no task has the ID abc1234. To see them: notes-keeping tasks list\n' })
  expect((await f.run('todo', 'set', 'abc1234', 'done')).code).toBe(1)
  expect(await f.run('tasks', 'sync')).toMatchObject({ code: 1, out: '' })
})

test('tasks print lines to a terminal or with --plain, and JSON to a pipe or with --json', async () => {
  const f = fixture()
  expect(await f.terminal('tasks', 'list')).toBe('No tasks yet. To add one: notes-keeping tasks create TITLE\n')
  const { id } = JSON.parse((await f.run('tasks', 'create', '--title', 'Write the guide', '--date', '2027-03-01', '--destination', 'team')).out)
  const line = `${id}  todo  Write the guide  (2027-03-01, team)\n`
  expect(await f.terminal('tasks', 'list')).toBe(line)
  expect((await f.run('tasks', 'list', '--plain')).out).toBe(line)
  expect(JSON.parse((await f.run('tasks', 'list')).out)).toMatchObject([{ id }])
  expect(JSON.parse(await f.terminal('tasks', 'list', '--json'))).toMatchObject([{ id }])
  expect((await f.run('tasks', 'edit', id, '--status', 'done', '--plain')).out).toBe(line.replace('  todo  ', '  done  '))
  const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('sv')
  writeFileSync(join(f.notes, '.worklist', 'calendar.json'), '{"workdays":[0,1,2,3,4,5,6]}')
  expect((await f.run('tasks', 'recap', '--today', tomorrow, '--plain')).out).toMatch(new RegExp(`^Done on \\d{4}-\\d\\d-\\d\\d: 1\\n${id}  Write the guide\\n$`))
  expect(await f.run('tasks', 'list', '--plain', '--json')).toMatchObject({ code: 2, out: '' })
})

test('--quiet leaves only the ID of what was added', async () => {
  const f = fixture()
  const nothing = { code: 0, out: '', err: '' }
  const { out } = await f.run('todo', 'add', '--title', 'One', '--quiet')
  expect(out).toMatch(/^[a-z0-9]{7,}\n$/)
  expect(await f.run('todo', 'set', out.trim(), 'done', '-q')).toEqual(nothing)
  expect(await f.run('keep', '--text', 'x', '-q')).toEqual(nothing)
  const task = (await f.run('tasks', 'create', 'Two', '-q')).out
  expect(task).toMatch(/^[a-z0-9]{7,}\n$/)
  expect(await f.run('tasks', 'edit', task.trim(), '--status', 'done', '-q')).toEqual(nothing)
  // --json asks for the whole answer, in both groups.
  for (const args of [['todo', 'add', '--title', 'x'], ['tasks', 'create', 'x'], ['tasks', 'edit', task.trim(), '--title', 'y']]) {
    expect(JSON.parse((await f.run(...args, '-q', '--json')).out)).toMatchObject({ id: expect.any(String) })
  }
})

test('an empty list says so to a person and prints nothing to a pipe', async () => {
  const f = fixture()
  expect(await f.run('todo', 'list')).toEqual({ code: 0, out: '', err: '' })
  expect(await f.terminal('todo', 'list')).toBe('No open todos. To add one: notes-keeping todo add --title TITLE\n')
})

test('nothing prints colors, even to a terminal', async () => {
  const f = fixture()
  await f.run('todo', 'add', '--title', 'One')
  for (const args of [['--help'], ['todo', '--help'], ['todo', 'list'], ['todo', 'fly'], ['tasks', 'list'], ['version']]) {
    const shown = await f.terminal(...args)
    expect(shown).not.toBe('')
    expect(shown).not.toContain('\u001b')
  }
})

test('a command that reads stdin does not wait for a person to type it', async () => {
  const f = fixture()
  expect(await f.terminal('engine', '--file', join(f.notes, 'a.md'))).toContain('reads one JSON request from stdin')
  expect(await f.terminal('turn-end', '--hook')).toContain('reads the input of a hook from stdin')
})

test('an unexpected failure is one readable message, with the trace on request', async () => {
  const f = fixture()
  // stdin is empty, so it is not the JSON of a hook.
  const plain = await f.run('context', '--full', '--hook')
  expect(plain.code).toBe(1)
  expect(plain.err).toStartWith('notes-keeping: unexpected error: ')
  expect(plain.err).toContain('https://github.com/KakkoiDev/notes-keeping/issues')
  expect(plain.err).not.toContain('    at ')
  expect((await f.start([cli, 'context', '--full', '--hook'], { DEBUG: '1' })).err).toContain('    at ')
})

test('the dashboard names a port that is taken and how to choose another', async () => {
  const f = fixture()
  const taken = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') })
  try {
    expect(await f.run('dashboard', '--port', String(taken.port)))
      .toEqual({ code: 1, out: '', err: `notes-keeping: port ${taken.port} is in use. Choose another with --port, or --port 0 for any free one.\n` })
  } finally {
    await taken.stop(true)
  }
})

test('tmux uninstall says when there is nothing to remove, and leaves the file alone', async () => {
  const f = fixture()
  const nothing = { code: 0, out: `No notes-keeping keys in ${f.config}. Nothing changed.\n`, err: '' }
  expect(await f.run('tmux', 'uninstall')).toEqual(nothing)
  writeFileSync(f.config, 'set -g mouse on\n')
  expect(await f.run('tmux', 'uninstall')).toEqual(nothing)
  writeFileSync(f.config, `set -g mouse on\n${(await f.run('tmux', 'print')).out}`)
  expect((await f.run('tmux', 'uninstall')).out).toContain('Removed')
  expect(readFileSync(f.config, 'utf8')).toBe('set -g mouse on\n')
})

test('--file takes --file=PATH, shows help before it writes, and takes any text after --', async () => {
  const f = fixture()
  const note = join(f.notes, '2027-02-28-12-00-example-11111111.md')
  writeFileSync(note, '# Objectives\n\n## Updates\n\n# Todo\n\n# Important\n\n# Chat\n')
  const before = readFileSync(note, 'utf8')
  expect((await f.run(`--file=${note}`, 'show')).out).toBe(before)
  expect((await f.run('--file', note, 'add', '--help')).out).toContain('Usage:')
  expect(readFileSync(note, 'utf8')).toBe(before)
  // Unquoted words are one text, and a -h among them is part of it: no write is lost to the help.
  expect((await f.run('--file', note, 'important', 'try', 'ls', '-h')).code).toBe(0)
  expect(readFileSync(note, 'utf8')).toContain('try ls -h')
  expect((await f.run('--file', note, 'add', '--', '--help')).code).toBe(0)
  expect((await f.run('--file', note, 'add', '--', '--help')).code).toBe(1)
  expect(readFileSync(note, 'utf8')).toContain('[ ] --help')
  expect(await f.run('--file', join(f.notes, 'none.md'), 'add', 'x'))
    .toEqual({ code: 1, out: '', err: `notes-keeping: no notes file at ${join(f.notes, 'none.md')}. Your notes files are in ${f.notes}\n` })
})

test('a missing program is named with where to get it', async () => {
  const f = fixture()
  const path = join(f.root, 'few')
  mkdirSync(path)
  for (const name of ['dirname', 'readlink']) writeFileSync(join(path, name), `#!/bin/sh\nPATH=/usr/bin:/bin exec ${name} "$@"\n`, { mode: 0o755 })
  expect(await f.start(['/bin/bash', cli, 'todo', 'list'], { PATH: path }))
    .toEqual({ code: 1, out: '', err: 'notes-keeping: bun is not installed. Get it from https://bun.sh\n' })
})
