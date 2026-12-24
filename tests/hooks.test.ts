import { expect, mock, test } from 'claude-code/testing'
import type { On, RenderElement } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { idFor, items, pausedContext, withoutIds } from '../hooks/todo'
import { isNotesFile, projectName, sections, stamp } from '../hooks/notes'
import type { Previous, Todo } from '../hooks/lists'
import type { Operation, Task } from '../hooks/worklist'

const HOME = '/home/me'
const ROOT = '/work/firstmate'
const DIR = `${HOME}/.notes-keeping`
const SESSION = 'abcdef12-3456-4789-8abc-def012345678'
const NEXT_ID = 'fedcba98-0000-4000-8000-000000000000'
const NOW = `${DIR}/2026-10-26-10-58-firstmate-abcdef12.md`
const FILE = '2026-10-26-10-58-firstmate-abcdef12.md'
const ACTION = 'app:cycleDiffBase'
const PYTHON = `${HOME}/.laya-venv/bin/python`

// An item line or its source line as written, with the id the plugin gives it; the text without ids, for assertions ids are not part of.
const tag = (text: string) => `${text} <!-- id:${idFor(text, new Set())} -->`
// The fake clock's time as a log row writes it, and a log row's item cell.
const UTC = new Date(2026, 9, 26, 10, 58).toISOString().replace(/\.\d{3}Z$/, 'Z')
// The same after one refresh tick.
const TICK = new Date(2026, 9, 26, 10, 58, 5).toISOString().replace(/\.\d{3}Z$/, 'Z')
const TICK2 = new Date(2026, 9, 26, 10, 58, 10).toISOString().replace(/\.\d{3}Z$/, 'Z')
const cell = (text: string) => `id:${idFor(text, new Set())} ${text}`
const logsOf = (md: string | undefined) => sections(md ?? '').logs.split('\n').filter(line => line !== '')
const bare = (text: string | undefined) => withoutIds(text ?? '')
// The note a reply to text selected in `row` carries in # Chat, the first in that row.
const anchor = (row: string, note: number) => ` <!-- note:s${note} row:${row} at:0 -->`

type Ask = { lines: { id: string; text: string }[]; statuses: { id: string; text: string }[]; answer: string }
const BRIDGE = `${ROOT}/config/notes-keeping-bridge`
// What the fake bridge reports for status, the change lines each notify sent, the updates pending hands out once, and each answer.
const bridge: {
  links: Record<string, { status: string | null; task: string; id?: string; by?: string; reason?: string }>
  notified: string[]
  calls: string[]
  argv: string[][]
  pending: { request: string; text: string; by: string; task: string }[]
  answers: { request: string; answer: unknown }[]
  // When set, status exits 1 with this on stderr.
  statusError: string | undefined
  // The request ids notify printed, in order; when firstmate acknowledged each (UTC), for picked.
  requests: string[]
  picked: Record<string, string>
} = { links: {}, notified: [], calls: [], argv: [], pending: [], answers: [], statusError: undefined, requests: [], picked: {} }
// The request id the fake bridge prints for its nth note.
const requestOf = (n: number) => `nk-${String(n).padStart(16, '0')}`
// What the fake Laya answers; left undefined, the call fails.
const laya: { answer: ((ask: Ask) => unknown) | undefined; asks: Ask[] } = { answer: undefined, asks: [] }
// What the fake label model answers per prompt; left undefined, the call fails as an API error.
const model: { answer: ((prompt: string) => string) | undefined; asks: string[] } = { answer: undefined, asks: [] }
// What pbpaste prints; left undefined, the clipboard cannot be read.
const clipboard: { text: string | undefined } = { text: undefined }
// The environment past HOME.
const shell: { vars: Record<string, string> } = { vars: {} }

async function flush(): Promise<void> {
  for (let i = 0; i < 5000; i++) await Promise.resolve()
}

type Fs = Record<string, string>
type Git = { calls: string[][]; remotes: string }
// isPlaced: whether a pane opened unasked is drawn; isFocusable: whether it may take the keyboard (no draft in the prompt).
// shown: the one pane the dock draws; the rest are tabs behind it. A pane holding the keyboard refuses another's focus.
type Ui = {
  panes: Map<string, { isFocused: boolean }>
  shown: string | undefined
  opened: { id: string; focus: boolean }[]
  closed: string[]
  status: (string | undefined)[]
  toasts: string[]
  isPlaced: boolean
  isFocusable: boolean
  fills: { text: string; mode: string }[]
  isFillable: boolean
  draft: string
  notices: { text: string; title: string | undefined }[]
  copied: string[]
  // When set, ui.copy copies nothing and answers this reason.
  copyRefused: 'no-surface' | 'no-clipboard' | 'refused' | undefined
  rows: Record<string, number | undefined>
}

function engine(
  on: On,
  fs: Fs,
  store: Record<string, unknown> = {},
  selection: () => string | { text: string } | undefined = () => undefined,
  head: { text: string } = { text: '' },
  session: { id: string } = { id: SESSION },
) {
  laya.answer = undefined
  laya.asks = []
  bridge.links = {}
  bridge.notified = []
  bridge.calls = []
  bridge.argv = []
  bridge.pending = []
  bridge.answers = []
  bridge.statusError = undefined
  bridge.requests = []
  bridge.picked = {}
  model.answer = undefined
  model.asks = []
  clipboard.text = undefined
  const clock = mock.clock(on, { now: new Date(2026, 9, 26, 10, 58).getTime() })
  mock.store(on, store)
  mock.env(on, { HOME, ...shell.vars })
  shell.vars = {}
  const git: Git = { calls: [], remotes: '' }
  // replaceError: when set, every write of the notes file fails with it.
  const mutation = { objectiveError: undefined as string | undefined, replaceError: undefined as string | undefined, objectives: [] as unknown[] }
  const worklist: { tasks: Task[]; requests: Operation[] } = { tasks: [], requests: [] }
  // What `notes list` answers, the calls the store got, and the stderr it fails with: every command, or only the verb in `refused`.
  const previous: { notes: Previous[]; more: boolean; calls: string[][]; error: string | undefined; refused: string | undefined } = { notes: [], more: false, calls: [], error: undefined, refused: undefined }
  // The conversation's todos, those others changed, its count of open todos, its notes and its kept texts, as the store holds them.
  const held: Held = { list: [], todos: [], open: 0, notes: [], kept: [] }
  const ui: Ui = { panes: new Map(), shown: undefined, opened: [], closed: [], status: [], toasts: [], isPlaced: true, isFocusable: true, fills: [], isFillable: true, draft: '', notices: [], copied: [], copyRefused: undefined, rows: {} }
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('session.id', () => ({ value: session.id }))
  on('session.root', () => ({ value: ROOT }))
  on('session.messages', () => ({ value: head.text === '' ? [] : [{ role: 'user', text: head.text, toolUses: [] }] }))
  on('fs.read', (_$, e) => {
    const text = fs[e.path]
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.write', (_$, e) => {
    fs[e.path] = e.text
    return { value: undefined }
  })
  on('fs.exists', (_$, e) => ({ value: Object.keys(fs).some(path => path === e.path || path.startsWith(`${e.path}/`)) }))
  on('fs.list', (_$, e) => ({
    value: Object.keys(fs)
      .filter(path => path.startsWith(`${e.path}/`))
      .map(path => path.slice(e.path.length + 1))
      .filter(name => !name.includes('/'))
      .map(name => ({ name, kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false })),
  }))
  on('process.run', async (_$, e) => {
    if (e.argv[0]?.endsWith('/notes-keeping-engine') || e.argv[1] === 'engine') {
      const request = JSON.parse(e.init?.stdin ?? '{}')
      if (request.kind === 'replace' && mutation.replaceError !== undefined) return { value: { exitCode: 1, stdout: '', stderr: mutation.replaceError, isStdoutTruncated: false, isStderrTruncated: false } }
      if (request.kind === 'objective') {
        mutation.objectives.push(request)
        if (mutation.objectiveError !== undefined) return { value: { exitCode: 1, stdout: '', stderr: mutation.objectiveError, isStdoutTruncated: false, isStderrTruncated: false } }
      }
    }
    if (e.argv[0]?.endsWith('/notes-keeping-lists')) {
      previous.calls.push(e.argv.slice(1))
      const { notes, more, refused } = previous
      const error = refused === undefined || e.argv.includes(refused) ? previous.error : undefined
      const isList = e.argv[1] === 'notes' && e.argv[2] === 'list'
      const stdout = error !== undefined ? '' : JSON.stringify(isList ? { notes, more } : onHeld(held, e.argv.slice(1)))
      if (error === undefined && !isList) fs[`${DIR}/.lists/lists.sqlite`] ??= 'a database'
      return { value: { exitCode: error === undefined ? 0 : 1, stdout, stderr: error ?? '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (e.argv.at(-1) === '--hook') {
      const request = JSON.parse(e.init?.stdin ?? '{}') as Operation
      worklist.requests.push(request)
      let result: Task | Task[] = worklist.tasks
      if (request.kind === 'edit') result = Object.assign(worklist.tasks.find(task => task.id === request.id)!, request.fields)
      if (request.kind === 'create') {
        result = { id: 'def456', reason: null, assignee: null, sync: null, ...request.fields }
        worklist.tasks.push(result)
      }
      return { value: { exitCode: 0, stdout: JSON.stringify(result), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (e.argv[0] === PYTHON) {
      const ask = JSON.parse(e.init?.stdin ?? '{}') as Ask
      laya.asks.push(ask)
      const stdout = laya.answer === undefined ? '' : JSON.stringify(laya.answer(ask))
      return { value: { exitCode: laya.answer === undefined ? 1 : 0, stdout, stderr: laya.answer === undefined ? 'boom' : '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (e.argv[0] === 'pbpaste') {
      return { value: { exitCode: clipboard.text === undefined ? 1 : 0, stdout: clipboard.text ?? '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (e.argv[0] === BRIDGE) {
      bridge.calls.push(e.argv[1] ?? '')
      bridge.argv.push([...e.argv])
      if (e.argv[1] === 'notify') bridge.notified.push(e.init?.stdin ?? '')
      if (e.argv[1] === 'answer') bridge.answers.push({ request: e.argv[2] ?? '', answer: JSON.parse(e.init?.stdin ?? '') })
      if (e.argv[1] === 'notify') {
        bridge.requests.push(requestOf(bridge.requests.length + 1))
        return { value: { exitCode: 0, stdout: `request_id=${bridge.requests.at(-1)}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
      }
      if (e.argv[1] === 'picked') {
        const stdout = JSON.stringify(Object.fromEntries(e.argv.slice(2).map(request => [request, bridge.picked[request] ?? null])))
        return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
      }
      if (e.argv[1] === 'status' && bridge.statusError !== undefined) return { value: { exitCode: 1, stdout: '', stderr: bridge.statusError, isStdoutTruncated: false, isStderrTruncated: false } }
      const stdout =
        e.argv[1] === 'status'
          ? JSON.stringify(bridge.links)
          : e.argv[1] === 'pending'
            ? JSON.stringify(bridge.pending.splice(0))
            : ''
      return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    git.calls.push([...e.argv])
    if (e.argv[3] === 'init') fs[`${DIR}/.git/HEAD`] = 'ref: refs/heads/main\n'
    const stdout = e.argv[3] === 'remote' ? git.remotes : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('model.complete', (_$, e) => {
    model.asks.push(e.prompt)
    const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return {
      value:
        model.answer === undefined
          ? { isAnswered: false as const, reason: 'api-error' as const, status: 529, error: 'overloaded' as const, usage }
          : { isAnswered: true as const, text: model.answer(e.prompt), usage },
    }
  })
  on('ui.selection', () => {
    const picked = selection()
    // A string lies in a transcript row; an object lies elsewhere (a pane, the prompt).
    return { value: picked === undefined ? undefined : typeof picked === 'string' ? { text: picked, requestId: 'row-1' } : { text: picked.text } }
  })
  on('ui.open', (_$, e) => {
    const focus = e.focus === true
    ui.opened.push({ id: e.id, focus })
    ui.rows[e.id] = e.rows
    if (!ui.isPlaced) return { value: { isPlaced: false as const, reason: 'narrow' } }
    const isHeld = [...ui.panes].some(([id, pane]) => id !== e.id && pane.isFocused)
    const isFocused = focus && ui.isFocusable && !isHeld
    ui.panes.set(e.id, { isFocused })
    if (isFocused || ui.shown === undefined) ui.shown = e.id
    return { value: { isPlaced: true as const } }
  })
  on('ui.close', (_$, e) => {
    ui.closed.push(e.id)
    ui.panes.delete(e.id)
    if (ui.shown === e.id) ui.shown = ui.panes.keys().next().value
    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: [...ui.panes].map(([id, pane]) => ({ id, title: id, isShown: id === ui.shown, isFocused: pane.isFocused, isPlaced: true })),
  }))
  on('ui.status', (_$, e) => {
    ui.status.push(e.text)
    return { value: undefined }
  })
  on('prompt.read', () => ({ value: { text: ui.draft, cursor: ui.draft.length } }))
  on('prompt.fill', (_$, e) => {
    ui.fills.push({ text: e.text, mode: e.mode })
    return { isFilled: ui.isFillable }
  })
  on('ui.notify', (_$, e) => {
    ui.notices.push({ text: e.text, title: e.title })
    return { value: { isSent: true as const, channel: 'terminal_bell' as const } }
  })
  on('ui.copy', (_$, e) => {
    if (ui.copyRefused !== undefined) return { value: { isCopied: false as const, reason: ui.copyRefused } }
    ui.copied.push(e.text)
    return { value: { isCopied: true as const } }
  })
  on('ui.toast', (_$, e) => {
    ui.toasts.push(e.text)
    return { value: undefined }
  })
  return { clock, git, ui, worklist, mutation, previous, held }
}

type HeldNote = { id: number; quote: string; text: string; row: string | null; at: number | null; session: string | null; isGone: boolean }
type Held = { list: Pick<Todo, 'id' | 'state' | 'title' | 'reason'>[]; todos: Todo[]; open: number; notes: HeldNote[]; kept: { id: number; text: string; isGone: boolean }[] }

// The commands of bin/notes-keeping-lists the plugin runs on one conversation, against `held`.
function onHeld(held: Held, args: string[]): unknown {
  // As the real command: a value that opens with a dash is taken only behind `=`.
  const option = (name: string) => {
    const joined = args.find(arg => arg.startsWith(`${name}=`))
    if (joined !== undefined) return joined.slice(name.length + 1)
    const value = args.includes(name) ? args[args.indexOf(name) + 1] : undefined
    if (value?.startsWith('-')) throw new Error(`${name} is ambiguous`)
    return value ?? null
  }
  const waiting = () => held.notes.filter(note => !note.isGone && note.session === option('--session')).map(({ isGone: _, session: __, ...note }) => note)
  const take = () => {
    const notes = waiting()
    for (const note of held.notes) if (note.session === option('--session')) note.isGone = true
    return notes
  }
  const [noun, verb] = args
  if (noun === 'notes') return { open: held.open, notes: waiting(), kept: held.kept.filter(one => !one.isGone).map(({ id, text }) => ({ id, text })) }
  if (noun === 'todo') return held.list
  if (noun === 'context') return { todos: held.todos.splice(0), notes: take() }
  if (verb === 'send') return take()
  if (verb === 'add') {
    const at = option('--at')
    const note = { id: held.notes.length + 1, quote: option('--quote') ?? '', text: option('--text') ?? '', row: option('--row'), at: at === null ? null : Number(at), session: option('--session'), isGone: false }
    held.notes.push(note)
    return note
  }
  if (noun === 'keep' && verb?.startsWith('--text')) {
    const one = { id: held.kept.length + 1, text: option('--text') ?? '', isGone: false }
    held.kept.push(one)
    return one
  }
  const one = (noun === 'keep' ? held.kept : held.notes).find(row => row.id === Number(args[2]))
  if (one === undefined) throw new Error(`the fake store cannot run ${args.join(' ')}`)
  if (verb === 'edit') one.text = option('--text') ?? ''
  else one.isGone = verb === 'remove'
  return { id: one.id }
}

function run($: Engine, args: string) {
  return $.command.run({
    command: 'notes-keeping',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
}

function commits(git: Git): string[] {
  return git.calls.filter(argv => argv[3] === 'commit').map(argv => argv[6] ?? '')
}

function submitting(on: On) {
  const sent: { text: string; context: readonly string[] | undefined }[] = []
  on('prompt.submit', (_$, e) => {
    sent.push({ text: e.text, context: e.context })
    return { text: e.text }
  })
  return sent
}

function submit($: Engine, text: string, origin: 'composer' | 'sdk' = 'composer') {
  return $.prompt.submit({ text, wait: false, origin: { kind: origin } })
}

test('a new Claude session reads the shared worklist before its first prompt, even without a note', async ($, on) => {
  const fs: Fs = {}
  const sent = submitting(on)
  const { worklist } = engine(on, fs)
  worklist.tasks.push({
    id: 'abc123', title: 'Review the draft', status: 'blocked', date: '2027-03-01', destination: 'team', reason: null,
    assignee: null, sync: { state: 'synced', url: 'https://notion.invalid/page-1', error: null },
  })

  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await $.prompt.submit({ text: 'meta', wait: false, isMeta: true, origin: { kind: 'composer' } })
  await submit($, 'What is open?')
  expect(sent[0]?.context?.join('\n') ?? '').not.toContain('abc123')
  expect(sent[1]?.context?.join('\n')).toContain('[!] abc123')
  expect(sent[1]?.context?.join('\n')).toContain('"Review the draft" (team, 2027-03-01) [synced https://notion.invalid/page-1]')
  expect(worklist.requests).toEqual([{ kind: 'list', openOnly: true }])
  expect(fs).toEqual({})

  expect((await run($, 'tasks edit abc123 {"status":"done"}')).text).toContain('[x] abc123')
  expect((await run($, 'tasks list')).text).toContain('[x] abc123')
  const fields = { title: 'Archive the draft', status: 'todo', date: null, destination: 'private' }
  expect((await run($, `tasks create ${JSON.stringify(fields)}`)).text).toContain('[ ] def456')
  expect(worklist.requests.slice(1)).toEqual([
    { kind: 'edit', id: 'abc123', fields: { status: 'done' } }, { kind: 'list' }, { kind: 'create', fields },
  ])
})

test('init, objectives and update write the session notes file and commit each write; important keeps a text in the store', async ($, on) => {
  const fs: Fs = {}
  const { git, held } = engine(on, fs, {}, () => 'Agent says merge?')
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })

  expect((await run($, 'init')).text).toBe(`Notes started: ${NOW}`)
  expect(fs[NOW]).toBe(`# Objectives\n\nSessions: ${SESSION}\n\n## Updates\n\n# Important\n\n# Chat\n`)
  expect((await run($, 'init')).text).toContain('already keeps')
  expect((await run($, 'objectives Plan the day')).text).toBe('Objectives set.')
  expect((await run($, 'update Change of plan')).text).toBe('Objectives updated under ## Updates.')
  expect((await run($, 'objectives Later goal')).text).toBe('Objectives updated under ## Updates.')
  expect((await run($, 'init Via init')).text).toBe(`This session keeps ${NOW}.\nObjectives updated under ## Updates.`)
  await run($, 'important')
  await run($, 'important typed by me')
  await flush()
  expect(held.kept.map(one => one.text)).toEqual(['Agent says merge?', 'typed by me'])

  const expected =
    [
      '# Objectives',
      '',
      `Sessions: ${SESSION}`,
      '',
      'Plan the day',
      '',
      '## Updates',
      '',
      '[UPDATE] 2026-10-26-10-58',
      tag('Change of plan'),
      '',
      '[UPDATE] 2026-10-26-10-58',
      tag('Later goal'),
      '',
      '[UPDATE] 2026-10-26-10-58',
      tag('Via init'),
      '',
      '# Todo',
      '',
      `- [ ] ${tag('Change of plan')}`,
      `- [ ] ${tag('Later goal')}`,
      `- [ ] ${tag('Via init')}`,
      '',
      '# Important',
      '',
      '# Chat',
      '',
      '# Logs',
      '',
      `- ${UTC} | captain | objective | - | - | Plan the day`,
      `- ${UTC} | captain | update | - | - | Change of plan`,
      `- ${UTC} | captain | update | - | - | Later goal`,
      `- ${UTC} | plugin | added | ${cell('Change of plan')} | none -> todo`,
      `- ${UTC} | plugin | added | ${cell('Later goal')} | none -> todo`,
      `- ${UTC} | captain | update | - | - | Via init`,
      `- ${UTC} | plugin | added | ${cell('Via init')} | none -> todo`,
      '',
    ].join('\n')
  expect(fs[NOW]?.split('# Logs')[0]).toBe(expected.split('# Logs')[0])
  expect(logsOf(fs[NOW]).sort()).toEqual(logsOf(expected).sort())
  expect(commits(git).filter(subject => !subject.startsWith('todo:'))).toEqual([
    `init: ${FILE}`,
    `objectives: ${FILE}`,
    `update: ${FILE}`,
    `update: ${FILE}`,
    `update: ${FILE}`,
  ])
  expect(git.calls.filter(argv => argv[3] === 'init')).toEqual([['git', '-C', DIR, 'init', '-q']])
  expect(git.calls.some(argv => argv.includes('push'))).toBe(false)
})

test('init with text sets the objectives; init --new starts a second file for the session', async ($, on) => {
  const fs: Fs = {}
  engine(on, fs)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'init one')
  expect(fs[NOW]).toBe(`# Objectives\n\nSessions: ${SESSION}\n\none\n\n## Updates\n\n# Important\n\n# Chat\n`)
  expect((await run($, 'init --new two')).text).toBe(`Notes started: ${DIR}/2026-10-26-10-58-firstmate-abcdef12-2.md`)
  expect(fs[`${DIR}/2026-10-26-10-58-firstmate-abcdef12-2.md`]).toContain('\n\ntwo\n')
})

test('a write with no notes file starts one, tells the user, and never takes the first prompt', async ($, on) => {
  const fs: Fs = {}
  const { git, ui } = engine(on, fs, {}, undefined, { text: 'First prompt of the session' })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  expect((await run($, 'update keep me')).text).toBe('Objectives set.')
  expect(ui.toasts).toEqual([`Notes started: ${NOW}`])
  expect(fs[NOW]).toContain(`# Objectives\n\nSessions: ${SESSION}\n\nkeep me\n\n## Updates\n`)
  expect(commits(git)).toEqual([`init: ${FILE}`, `objectives: ${FILE}`])
})

// $.fs.read rejects on a missing file: a binding to a deleted notes file failed every write, prompt and refresh.
test('a session bound to a notes file that was deleted starts a new one on its next write', async ($, on) => {
  const fs: Fs = {}
  const { ui } = engine(on, fs, { [`session:${SESSION}`]: `${DIR}/2026-10-20-09-00-firstmate-abcdef12.md` })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  expect((await run($, 'update keep me')).text).toBe('Objectives set.')
  expect(ui.toasts).toEqual([`Notes started: ${NOW}`])
  expect(fs[NOW]).toContain('\n\nkeep me\n')
  await run($, 'update and me')
  expect(bare(fs[NOW])).toContain('\nand me\n')
  expect(ui.toasts.filter(text => text.startsWith('Notes started'))).toHaveLength(1)
})

test('an unknown subcommand names the nearest one; a bare command or a bare objectives prints usage and writes nothing', async ($, on) => {
  const fs: Fs = {}
  engine(on, fs)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  const typo = (await run($, 'udpate the plan')).text ?? ''
  expect(typo.split('\n')[0]).toBe('unknown subcommand udpate, did you mean update?')
  expect(typo).toContain('Usage: /notes-keeping <subcommand>')
  expect((await run($, 'zzzzzzzz')).text?.split('\n')[0]).toBe('unknown subcommand zzzzzzzz')
  expect((await run($, '')).text?.startsWith('Usage: /notes-keeping <subcommand>')).toBe(true)
  expect((await run($, 'objectives')).text).toBe('Usage: /notes-keeping objectives <text>')
  expect((await run($, 'update')).text).toBe('Usage: /notes-keeping update <text>')
  expect(Object.keys(fs)).toEqual([])
})

test('a write warns while the notes repository has a remote', async ($, on) => {
  const { git } = engine(on, {})
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  expect((await run($, 'init plan')).text).toBe(`Notes started: ${NOW}`)
  git.remotes = 'origin\n'
  expect((await run($, 'update more')).text).toBe(
    `Objectives updated under ## Updates.\nWarning: ${DIR} has a git remote (origin). notes-keeping never pushes, but a push would publish your notes.`,
  )
})

test('Claude is denied Edit and Write on the notes folder; other paths pass', async ($, on) => {
  engine(on, {})
  const passed: string[] = []
  on('tool.call', (_$, e) => {
    passed.push(e.tool)
    return { result: {} }
  })
  const edit = await $.tool.call({ tool: 'Edit', file_path: NOW, old_string: 'a', new_string: 'b' })
  const write = await $.tool.call({ tool: 'Write', file_path: `${DIR}/new.md`, content: 'x' })
  const other = await $.tool.call({ tool: 'Write', file_path: `${HOME}/.notes-keeping-old/x.md`, content: 'x' })
  expect(JSON.stringify(edit)).toContain("is the user's notes")
  expect(JSON.stringify(write)).toContain("is the user's notes")
  expect(JSON.stringify(other)).not.toContain("is the user's notes")
  expect(passed).toEqual(['Write'])
})

test('the notes guard compares real paths, so a link or .. into the notes folder is denied; a Bash write naming the notes folder is denied', async ($, on) => {
  engine(on, {})
  const LINK = `${HOME}/alias`
  // The fake file system resolves .. and the one link LINK -> DIR; a path ending in missing.md does not exist.
  on('fs.stat', (_$, e) => {
    const parts: string[] = []
    for (const part of e.path.split('/')) {
      if (part === '..') parts.pop()
      else if (part !== '.') parts.push(part)
    }
    const norm = parts.join('/')
    if (norm.endsWith('/missing.md')) throw new Error(`ENOENT ${e.path}`)
    const realPath = norm === LINK || norm.startsWith(`${LINK}/`) ? DIR + norm.slice(LINK.length) : norm
    return { value: { kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false, realPath } }
  })
  const passed: string[] = []
  on('tool.call', (_$, e) => {
    passed.push(e.tool)
    return { result: {} }
  })
  const denied = async (call: Parameters<typeof $.tool.call>[0]) => JSON.stringify(await $.tool.call(call)).includes("is the user's notes")
  expect(await denied({ tool: 'Edit', file_path: `${LINK}/a.md`, old_string: 'a', new_string: 'b' })).toBe(true)
  expect(await denied({ tool: 'Write', file_path: `${HOME}/x/../.notes-keeping/a.md`, content: 'x' })).toBe(true)
  expect(await denied({ tool: 'Write', file_path: `${LINK}/missing.md`, content: 'x' })).toBe(true)
  expect(await denied({ tool: 'Write', file_path: `${HOME}/elsewhere/missing.md`, content: 'x' })).toBe(false)
  expect(await denied({ tool: 'Bash', command: 'echo x >> ~/.notes-keeping/a.md' })).toBe(true)
  expect(await denied({ tool: 'Bash', command: `sed -i '' s/a/b/ ${DIR}/a.md` })).toBe(true)
  expect(await denied({ tool: 'Bash', command: `python3 -c "open('$HOME/.notes-keeping/a.md', 'w')"` })).toBe(true)
  expect(await denied({ tool: 'Bash', command: 'cat ~/.notes-keeping/a.md 2>/dev/null' })).toBe(false)
  expect(await denied({ tool: 'Bash', command: 'echo x > /tmp/a.md' })).toBe(false)
  expect(passed).toEqual(['Write', 'Bash', 'Bash'])
})

test('a queued reply goes out with the next composer Enter, recorded as one turn in # Chat, once', async ($, on) => {
  const fs: Fs = {}
  const sent = submitting(on)
  const { git, ui } = engine(on, fs, {}, () => 'Shall I merge?')
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'init Plan')

  expect((await run($, 'reply Merge it')).text).toBe('Reply queued; it goes out with your next message.')
  expect(fs[NOW]?.endsWith('# Chat\n')).toBe(true)
  expect(ui.status.at(-1)).toBe('notes: 1 reply queued, sent with your next message. Ctrl+q: edit, remove, send')

  await submit($, 'from a script', 'sdk')
  await $.prompt.submit({ text: 'meta', wait: false, isMeta: true, origin: { kind: 'composer' } })
  await submit($, 'carry on')
  await submit($, 'plain')

  expect(sent.map(row => row.text)).toEqual([
    'from a script',
    'meta',
    '[AI_AGENT] Shall I merge?\n[USER] Merge it\n\ncarry on',
    'plain',
  ])
  expect(fs[NOW]?.endsWith(`# Chat\n\n[AI_AGENT] Shall I merge?${anchor('row-1', 1)}\n[USER] Merge it\n\n[USER] carry on\n`)).toBe(true)
  expect(ui.status.at(-1)).toBeUndefined()
  expect(commits(git)).toEqual([`init: ${FILE}`, `reply: ${FILE}`])
})

test('pasted text and the notes taken on it go out as one message with the next composer Enter, recorded in # Chat', async ($, on) => {
  const fs: Fs = {}
  const sent = submitting(on)
  const { git, ui } = engine(on, fs)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'init Plan')

  expect((await run($, 'note too early')).text).toBe('Paste text first: /notes-keeping paste [--from <source>] <text>.')
  expect((await run($, 'paste --from Slack Can we ship Friday?\nQA is still open.')).text).toBe(
    'Pasted text queued (from Slack); add notes with /notes-keeping note <text>. It goes out with your next message.',
  )
  expect((await run($, 'note QA owner is out this week')).text).toBe('Note added to the pasted text.')
  await run($, 'note ask for the QA list')
  expect(ui.status.at(-1)).toBe('notes: 1 note on pasted text queued, sent with your next message. Ctrl+q: edit, remove, send')

  await submit($, 'what should I answer?')

  const block = '[PASTED from Slack]\nCan we ship Friday?\nQA is still open.\n[USER] QA owner is out this week\nask for the QA list'
  expect(sent.map(row => row.text)).toEqual([`${block}\n\nwhat should I answer?`])
  expect(fs[NOW]?.endsWith(`# Chat\n\n${block}\n\n[USER] what should I answer?\n`)).toBe(true)
  expect(commits(git)).toEqual([`init: ${FILE}`, `reply: ${FILE}`])
})

test('paste with no text takes the clipboard; s moves it with its note into the prompt', async ($, on) => {
  const fs: Fs = {}
  const { ui } = engine(on, fs)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  clipboard.text = 'Deploy is red\n'
  expect((await run($, 'paste')).text).toBe('Pasted text queued; add notes with /notes-keeping note <text>. It goes out with your next message.')
  clipboard.text = undefined
  expect((await run($, 'paste')).text).toBe('Nothing to paste: give text, or copy some first.')
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  await pane.input({ key: 'reply:0', text: 'which deploy?' })
  await pane.press({ key: 'send' })
  expect(ui.fills.at(-1)).toEqual({ text: '[PASTED]\nDeploy is red\n[USER] which deploy?', mode: 'insert' })
  await pane.unmount()
})

test('a slash command leaves the queue for the next typed message', async ($, on) => {
  const sent = submitting(on)
  engine(on, {}, {}, () => 'Q?')
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'reply A')
  await $.prompt.submit({ text: '/model', wait: false, command: { name: 'model', args: '' }, origin: { kind: 'composer' } })
  await submit($, 'next')
  expect(sent.map(row => row.text)).toEqual(['/model', '[AI_AGENT] Q?\n[USER] A\n\nnext'])
})

test('after /clear the new session id keeps the notes file and the reply queue is dropped', async ($, on) => {
  const fs: Fs = {}
  const session = { id: SESSION }
  const sent = submitting(on)
  const { git, ui } = engine(on, fs, {}, () => 'Q?', undefined, session)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'init Plan')
  await run($, 'reply dropped')

  await $.session.end({ reason: 'clear', sessionId: SESSION, resume: { id: SESSION } })
  expect(ui.status.at(-1)).toBeUndefined()
  session.id = NEXT_ID
  expect((await run($, 'update after clear')).text).toBe('Objectives updated under ## Updates.')
  expect((await run($, 'init')).text).toContain(`already keeps ${NOW}`)
  await submit($, 'fresh')
  expect(sent.map(row => row.text)).toEqual(['fresh'])
  expect(fs[NOW]).toContain(`Sessions: ${SESSION}, ${NEXT_ID}\n\nPlan\n`)
  expect(fs[NOW]).toContain('after clear')
  expect(fs[NOW]).not.toContain('dropped')
  expect(commits(git).filter(subject => !subject.startsWith('todo:'))).toEqual([`init: ${FILE}`, `session: ${FILE}`, `update: ${FILE}`])
})

test('a session that ends by exit hands nothing to the next id: its first write starts a new file', async ($, on) => {
  const fs: Fs = {}
  const session = { id: SESSION }
  engine(on, fs, {}, undefined, undefined, session)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'init Plan')
  await $.session.end({ reason: 'prompt_input_exit', sessionId: SESSION, resume: { id: SESSION } })
  session.id = NEXT_ID
  expect((await run($, 'update x')).text).toBe('Objectives set.')
  expect(fs[`${DIR}/2026-10-26-10-58-firstmate-fedcba98.md`]).toContain(`Sessions: ${NEXT_ID}\n\nx\n`)
  expect(fs[NOW]).not.toContain(NEXT_ID)
})

test('history lists earlier notes of every project newest first and continues the picked one whole', async ($, on) => {
  const old = `${DIR}/2026-10-24-09-00-firstmate-11111111.md`
  const before = '# Initial Prompt\n\nOld plan\nA deleted line\n\n## Updates\n\n[UPDATE] 2026-10-24-10-00\nold change\n\n# Todo\n\n- [x] shipped\n- [~] old change\n\n# Important\n\n[USER] old fact\n\n# Chat\n\n[AI_AGENT] q\n[USER] old chat\n'
  const writes: string[] = []
  const fs: Fs = new Proxy<Fs>(
    { [old]: before, [`${DIR}/2026-10-25-18-30-dotfiles-22222222.md`]: '# Objectives\n\nYesterday plan\n' },
    { set: (target, path, text) => (writes.push(String(path)), Reflect.set(target, path, text)) },
  )
  const store: Record<string, unknown> = { [`todo:${old}`]: { seen: ['old plan', 'a deleted line'], ai: {}, pins: [] } }
  engine(on, fs, store)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'init Today plan')

  const list = (await run($, 'history')).text ?? ''
  expect(list.split('\n').slice(0, 3)).toEqual([
    ' 1. 2026-10-25 18:30  dotfiles  22222222  Yesterday plan',
    ' 2. 2026-10-24 09:00  firstmate  11111111  Old plan',
    '',
  ])

  const picked = await run($, 'history 2')
  expect(picked.text).toContain('Continuing 2026-10-24-09-00-firstmate-11111111.md')
  expect(picked.context?.[0]).toContain(`Session notes kept by notes-keeping: ${old}`)
  expect(picked.context?.[0]).toContain((fs[old] ?? 'missing').trimEnd())
  expect(bare(fs[NOW]).startsWith(`# Objectives\n\nContinuation of: 2026-10-24-09-00-firstmate-11111111.md\n\nSessions: ${SESSION}\n\nOld plan\nA deleted line\n\nToday plan\n\n## Updates\n\n[UPDATE] 2026-10-24-10-00\nold change\n\n# Todo\n\n- [~] old change\n\n# Important`)).toBe(true)
  expect(fs[NOW]).not.toContain('shipped')
  fs[PYTHON] = ''
  fakeLaya()
  await run($, 'todo sync')
  const asked = laya.asks.flatMap(ask => ask.lines.map(line => line.text))
  expect(asked).toContain('Today plan')
  expect(asked).not.toContain('A deleted line')

  await run($, 'update new requirement')
  await run($, 'history 2')
  expect(fs[old]).toBe(before)
  expect(writes).not.toContain(old)
  expect(fs[NOW]?.match(/old change/g)?.length).toBe(2)
})

for (const atHome of [false, true]) {
  test(`history imports and continues a note via ${atHome ? 'a home-relative' : 'an absolute'} path`, async ($, on) => {
    const source = `${atHome ? HOME : ''}/scratch/trimmed notes.md`
    const args = atHome ? '~/scratch/trimmed notes.md' : source
    const original = '# Objectives\n\nImported plan\n\n# Todo\n\n- [~] Open task <!-- id:abcdef12 -->\n- [x] Finished task\n\n# Chat\n\nOriginal chat\n'
    const writes: string[] = []
    const fs: Fs = new Proxy<Fs>({ [source]: original }, {
      set: (target, path, content) => (writes.push(String(path)), Reflect.set(target, path, content)),
    })
    engine(on, fs)
    on('fs.stat', (_$, e) => {
      if (e.path !== source) throw new Error(`ENOENT ${e.path}`)
      return { value: { kind: 'file' as const, size: original.length, mtimeMs: 0, isLink: false, realPath: source } }
    })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })

    const result = await run($, `history ${args}`)
    const paths = Object.keys(fs).filter(path => path.startsWith(`${DIR}/`) && isNotesFile(path.slice(DIR.length + 1)))
    expect(paths).toHaveLength(2)
    const copy = paths.find(path => path !== NOW)!
    const name = copy.slice(DIR.length + 1)
    const prefix = `2026-10-26-10-58-${projectName(ROOT)}-`
    expect(name.startsWith(prefix)).toBe(true)
    expect(name.slice(prefix.length)).toMatch(/^[a-zA-Z0-9]{8}\.md$/)
    expect(fs[copy]).toBe(original)
    expect(fs[source]).toBe(original)
    expect(writes).not.toContain(source)
    expect(result.text).toContain(`Continuing ${name}`)
    expect(result.context?.[0]).toContain(`Session notes kept by notes-keeping: ${copy}`)
    expect(result.context?.[0]).toContain(original.trimEnd())
    expect(fs[NOW]).toContain(`Continuation of: ${name}`)
    expect(fs[NOW]).toContain('Imported plan')
    expect(fs[NOW]).toContain('- [~] Open task <!-- id:abcdef12 -->')
    expect(fs[NOW]).not.toContain('Finished task')
    expect(fs[NOW]).not.toContain('Original chat')
    expect((await run($, 'history')).text).toContain('Imported plan')
  })
}

test('history reports unrecognized filenames and explains the required name when selected', async ($, on) => {
  const name = '2026-10-24-09-00-example-trimmed.md'
  const fs: Fs = { [`${DIR}/${name}`]: '# Objectives\n\nOld plan\n' }
  engine(on, fs)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })

  expect((await run($, 'history')).text?.split('\n')).toEqual([
    'No earlier notes.',
    `Skipped 1 file(s) with unrecognized names: "${name}"`,
  ])
  const noExtension = '2026-10-24-09-00-example-trimmed1'
  const valid = `${noExtension}.md`
  fs[`${DIR}/${noExtension}`] = '# Objectives\n\nAnother skipped plan\n'
  fs[`${DIR}/${valid}`] = '# Objectives\n\nEarlier plan\n'
  const list = (await run($, 'history')).text?.split('\n')
  expect(list?.slice(0, 2)).toEqual([
    ' 1. 2026-10-24 09:00  example  trimmed1  Earlier plan',
    `Skipped 2 file(s) with unrecognized names: "${name}", "${noExtension}"`,
  ])
  const result = await run($, `history ${name}`)
  expect(result.text).toContain('unrecognized name')
  expect(result.text).toContain('YYYY-MM-DD-HH-MM-<project>-<8 alphanumeric characters>')
  expect(result.context).toBeUndefined()
  expect((await run($, `history ${noExtension}`)).text).toContain('unrecognized name')
  expect(Object.keys(fs)).toEqual([`${DIR}/${name}`, `${DIR}/${noExtension}`, `${DIR}/${valid}`])
})

test('history logs the attach, one row per item carried over naming its id, and one per carried objective that has no item', async ($, on) => {
  const old = `${DIR}/2026-10-24-09-00-firstmate-11111111.md`
  const before = '# Objectives\n\nOld plan\n\n## Updates\n\n[UPDATE] 2026-10-24-10-00\nold change\n\n# Todo\n\n- [x] shipped\n- [~] old change\n- [ ] not yet\n\n# Important\n\n# Chat\n'
  const fs: Fs = { [BOUND]: NOTES, [old]: before }
  engine(on, fs, { [`session:${SESSION}`]: BOUND })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'history 1')
  const rows = logsOf(fs[BOUND])
  expect(rows).toContain(`- ${UTC} | captain | attach | - | - | 2026-10-24-09-00-firstmate-11111111.md`)
  expect(rows).toContain(`- ${UTC} | captain | added | ${cell('old change')} | none -> in-progress | copied from 2026-10-24-09-00-firstmate-11111111.md`)
  expect(rows).toContain(`- ${UTC} | captain | added | ${cell('not yet')} | none -> todo | copied from 2026-10-24-09-00-firstmate-11111111.md`)
  expect(rows).toContain(`- ${UTC} | captain | objective | - | - | copied from 2026-10-24-09-00-firstmate-11111111.md: Old plan`)
  expect(rows.join('\n')).not.toContain('shipped')
})

test('an attach whose notes write fails can be done again: the items it copies are logged as the first time', async ($, on) => {
  const old = `${DIR}/2026-10-24-09-00-firstmate-11111111.md`
  const fs: Fs = { [BOUND]: NOTES, [old]: '# Objectives\n\n# Todo\n\n- [ ] not yet\n\n# Important\n\n# Chat\n' }
  const { mutation } = engine(on, fs, { [`session:${SESSION}`]: BOUND })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  mutation.replaceError = 'notes changed since they were read'
  await run($, 'history 1').catch(() => undefined)
  expect(bare(fs[BOUND])).not.toContain('not yet')
  mutation.replaceError = undefined
  await run($, 'history 1')
  expect(logsOf(fs[BOUND])).toContain(`- ${UTC} | captain | added | ${cell('not yet')} | none -> todo | copied from 2026-10-24-09-00-firstmate-11111111.md`)
})

const NOTES = '# Objectives\n\nThe plan\n\n## Updates\n\n[UPDATE] t\nnew goal\n\n# Important\n\n[USER] agreed X\n\n# Chat\n\n[AI_AGENT] q\n[USER] a\n'
const BOUND = `${DIR}/2026-10-26-10-50-firstmate-abcdef12.md`

test('the first prompt after a compaction carries the whole notes file, once', async ($, on) => {
  const head = { text: 'First prompt of the session' }
  const sent = submitting(on)
  engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, undefined, head)

  await submit($, 'one')
  await submit($, 'two')
  const summary = (body: string) => `This session is being continued from a previous conversation that ran out of context. ${'x'.repeat(300)} ${body}`
  head.text = summary('first summary')
  await submit($, 'three')
  await submit($, 'four')
  head.text = summary('second summary')
  await submit($, 'five')

  expect(sent.map(row => row.context?.length ?? 0)).toEqual([0, 0, 1, 0, 1])
  const notes = sent[2]?.context?.[0] ?? ''
  expect(notes).toContain(`Session notes kept by notes-keeping: ${BOUND}`)
  expect(notes).toContain(NOTES.trimEnd())
})

test('every prompt, the one after a compaction too, lists the paused items with their reasons and asks for them to be re-evaluated', async ($, on) => {
  const head = { text: 'First prompt of the session' }
  const sent = submitting(on)
  const body = '- [ ] Open one\n- [/] Parked one <!-- paused:the review lane comes first --> <!-- id:ab12cd3 -->'
  engine(on, { [BOUND]: NOTES.replace('# Important', `# Todo\n\n${body}\n\n# Important`) }, { [`session:${SESSION}`]: BOUND }, undefined, head)
  await submit($, 'one')
  head.text = `This session is being continued from a previous conversation that ran out of context. ${'x'.repeat(300)} summary`
  await submit($, 'two')
  await submit($, 'three')
  const paused = pausedContext(body) ?? 'missing'
  expect(paused).toContain('- [/] Parked one (paused: the review lane comes first)')
  for (const row of sent) expect((row.context ?? []).join('\n')).toContain(paused)
  expect(sent[1]?.context?.[0]).toContain(`Session notes kept by notes-keeping: ${BOUND}`)
  expect(sent[1]?.context?.[1]).toBe(paused)
  expect(sent[2]?.context?.[0]).toContain('- [ ] Open one')
})

test('a session continued with claude -c carries the notes on its first prompt, once', async ($, on) => {
  const sent = submitting(on)
  engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, undefined, { text: 'Earlier prompt' })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  await submit($, 'back again')
  await submit($, 'and more')
  expect(sent.map(row => row.context?.length ?? 0)).toEqual([1, 1])
  expect(bare(sent[0]?.context?.[0])).toContain(NOTES.replace('# Important', '# Todo\n\n- [ ] new goal\n\n# Important').trimEnd())
  expect(sent[1]?.context?.[0]).toContain('- [ ] new goal')
})

test('a fresh session gets no notes on its first prompt', async ($, on) => {
  const head = { text: '' }
  const sent = submitting(on)
  engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, undefined, head)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  head.text = 'first'
  await submit($, 'first')
  expect(sent).toHaveLength(1)
  expect((sent[0]?.context ?? []).some(text => text.startsWith('Session notes kept by notes-keeping'))).toBe(false)
})

// Live, the first prompt of a session reads an empty transcript: its own message is not in it yet.
test('the second prompt of a fresh session, the first one the transcript holds, gets no whole notes file', async ($, on) => {
  const head = { text: '' }
  const sent = submitting(on)
  engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, undefined, head)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await submit($, 'one')
  head.text = 'one'
  await submit($, 'two')
  await submit($, 'three')
  expect(sent.map(row => (row.context ?? []).some(text => text.startsWith('Session notes kept by notes-keeping')))).toEqual([false, false, false])
})

test('a session with no notes file gets no context after a compaction', async ($, on) => {
  const head = { text: 'First prompt of the session' }
  const sent = submitting(on)
  engine(on, {}, {}, undefined, head)
  await submit($, 'one')
  head.text = 'summary'
  await submit($, 'two')
  expect(sent.map(row => row.context)).toEqual([undefined, undefined])
})

const OLDER = `${DIR}/2026-10-23-08-00-firstmate-00000000.md`
const OLD = `${DIR}/2026-10-24-09-00-firstmate-11111111.md`
const OLD_NOTES = '# Objectives\n\nContinuation of: 2026-10-23-08-00-firstmate-00000000.md\n\nOld plan\n\n## Updates\n\n[UPDATE] 2026-10-24-10-00\nold change\n\n# Todo\n\n- [x] shipped\n- [-] dropped\n- [ ] not yet\n\n# Important\n\n[USER] old fact\n\n# Chat\n\n[AI_AGENT] old question\n[USER] old answer\n'

// Attaches OLD with the history command, whose answer already gives Claude the file, in a fresh session, not a resumed one.
async function attach($: Engine, on: On, fs: Fs, head: { text: string }) {
  const first = head.text
  head.text = ''
  engine(on, fs, { [`session:${SESSION}`]: BOUND }, undefined, head)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  head.text = first
  expect((await run($, 'history 1')).text).toContain(`Continuing ${OLD.split('/').pop()}`)
}

test('after a compaction the prompt carries the attached file again while the notes still continue it', async ($, on) => {
  const head = { text: 'First prompt of the session' }
  const sent = submitting(on)
  const fs: Fs = { [BOUND]: NOTES, [OLD]: OLD_NOTES, [OLDER]: '# Objectives\n\nOlder plan\n' }
  await attach($, on, fs, head)
  await submit($, 'one')
  await submit($, 'two')
  head.text = `This session is being continued from a previous conversation that ran out of context. ${'x'.repeat(300)} summary`
  await submit($, 'three')
  await submit($, 'four')
  fs[BOUND] = (fs[BOUND] ?? '').replace(/Continuation of: .*\n\n/, '')
  head.text = `${head.text} again`
  await submit($, 'five')

  const carries = (i: number) => (sent[i]?.context ?? []).some(text => text.includes('[USER] old answer'))
  expect([0, 1, 2, 3, 4].map(carries)).toEqual([false, false, true, false, false])
  const after = (sent[2]?.context ?? []).join('\n')
  expect(after).toContain(`Session notes kept by notes-keeping: ${BOUND}`)
  expect(after).toContain(`Previous session's notes, attached to this session's notes as Continuation of: ${OLD}`)
  expect(after).not.toContain('Older plan')
})

// Claude Code 2.1.312 keeps the rows from before a compaction in session.messages(): the first message does not change.
test('a compaction of the main conversation makes the next prompt carry the whole notes file and the attached one, once; a skipped, precomputed or subagent one does not', async ($, on) => {
  const head = { text: 'First prompt of the session' }
  const sent = submitting(on)
  const fs: Fs = { [BOUND]: NOTES, [OLD]: OLD_NOTES }
  const compacting = { skip: undefined as string | undefined }
  on('session.compact', (_$, e) => (compacting.skip === undefined ? { messages: e.messages } : { skip: compacting.skip }))
  await attach($, on, fs, head)
  await submit($, 'one')
  await submit($, 'two')
  const compact = (input: { trigger?: 'manual' | 'precompute'; agentId?: string } = {}) => $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'one', toolUses: [] }], ...input })
  await compact()
  await submit($, 'three')
  await submit($, 'four')
  compacting.skip = 'nothing to compact'
  await compact()
  await submit($, 'five')
  compacting.skip = undefined
  await compact({ trigger: 'precompute' })
  await compact({ agentId: 'agent-1' })
  await submit($, 'six')

  const whole = (i: number) => (sent[i]?.context ?? []).some(text => text.startsWith(`Session notes kept by notes-keeping: ${BOUND}`))
  const previous = (i: number) => (sent[i]?.context ?? []).some(text => text.includes('[USER] old answer'))
  expect([0, 1, 2, 3, 4, 5].map(whole)).toEqual([false, false, true, false, false, false])
  expect([0, 1, 2, 3, 4, 5].map(previous)).toEqual([false, false, true, false, false, false])
})

test('a Continuation of: line edited to name a file that is not a notes file puts nothing of it in context', async ($, on) => {
  const head = { text: 'First prompt of the session' }
  const sent = submitting(on)
  const secret = `${HOME}/.ssh/id_rsa`
  const fs: Fs = { [BOUND]: NOTES.replace('The plan', 'Continuation of: ../.ssh/id_rsa\n\nThe plan'), [secret]: 'PRIVATE KEY' }
  engine(on, fs, { [`session:${SESSION}`]: BOUND }, undefined, head)
  await submit($, 'one')
  head.text = 'summary'
  await submit($, 'two')
  expect(sent[1]?.context?.[0]).toContain('Continuation of: ../.ssh/id_rsa')
  expect(sent.flatMap(row => row.context ?? []).join('\n')).not.toContain('PRIVATE KEY')
})

test('with nothing attached no prompt carries previous notes, before or after a compaction', async ($, on) => {
  const head = { text: 'First prompt of the session' }
  const sent = submitting(on)
  engine(on, { [BOUND]: NOTES, [OLD]: OLD_NOTES }, { [`session:${SESSION}`]: BOUND }, undefined, head)
  await submit($, 'one')
  head.text = 'summary'
  await submit($, 'two')
  expect(sent.flatMap(row => row.context ?? []).join('\n')).not.toContain('Previous session')
  expect(sent.flatMap(row => row.context ?? []).join('\n')).not.toContain('old answer')
})

const SELECT_PANE = {
  plugin: 'notes-keeping',
  component: 'Pane',
  requestId: 'notes-keeping-select',
  props: { title: 'Selection', isFocused: true, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 4 }, view: {} },
} as const

const NOTES_PANE = { ...SELECT_PANE, requestId: 'notes-keeping', props: { ...SELECT_PANE.props, title: 'Notes' } } as const

const BAND = {
  plugin: 'notes-keeping',
  component: 'AbovePrompt',
  requestId: 'band',
  props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

const HINT = {
  plugin: 'notes-keeping',
  component: 'PromptHint',
  requestId: 'hint',
  props: { isDraft: false, isWorking: false, hint: '? for shortcuts' },
} as const

function engineDraws(on: On) {
  on('ui.render', ($, e) => h($.ui.resolve(e).Text, {}, 'engine') as RenderElement)
}

// Esc and the close mark are the host's close: the pane is gone without the mod having asked.
function hostClose(ui: ReturnType<typeof engine>['ui'], id: string) {
  ui.panes.delete(id)
  if (ui.shown === id) ui.shown = ui.panes.keys().next().value
}

test('a selection opens a focused pane: i keeps it, n queues a note, x dismisses; each answered text stays down', async ($, on) => {
  const fs: Fs = { [BOUND]: '# Objectives\n\nPlan\n\n## Updates\n\n# Important\n\n# Chat\n' }
  let selection: string | undefined
  const { clock, ui, held } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })

  await clock.advance(1200)
  expect(ui.opened).toEqual([])

  selection = 'Keep this fact'
  await clock.advance(1200)
  expect(ui.opened).toEqual([{ id: 'notes-keeping-select', focus: true }])
  const first = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  expect((await first.find({ key: 'keep' }))?.props.hotkey).toBe('i')
  expect((await first.find({ key: 'dismiss' }))?.props.hotkey).toBe('x')
  expect((await first.find({ key: 'reply-open' }))?.props).toMatchObject({ hotkey: 'n', action: ACTION })
  await first.press({ key: 'keep' })
  expect(held.kept.map(one => one.text)).toEqual(['Keep this fact'])
  expect(ui.closed).toEqual(['notes-keeping-select'])
  await clock.advance(1200)
  expect(ui.opened).toHaveLength(1)
  await first.unmount()

  selection = 'Shall I push?'
  await clock.advance(1200)
  const second = await $.ui.mount({ ...SELECT_PANE, surface: 'desktop' })
  await second.press({ key: 'reply-open' })
  expect(ui.opened.at(-1)).toEqual({ id: 'notes-keeping-select', focus: true })
  expect((await second.find({ key: 'reply' }))?.props.autoFocus).toBe(true)
  await second.input({ key: 'reply', text: '   ' })
  expect(await second.find({ key: 'reply' })).toBeDefined()
  await second.input({ key: 'reply', text: 'Push now' })
  expect(ui.status.at(-1)).toBe('notes: 1 reply queued, sent with your next message. Ctrl+q: edit, remove, send')
  expect(fs[BOUND]?.endsWith('# Chat\n')).toBe(true)
  await clock.advance(1200)
  expect(await second.find({ key: 'reply' })).toBeUndefined()
  await second.unmount()

  selection = 'Noise'
  await clock.advance(1200)
  const third = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await third.press({ key: 'dismiss' })
  expect(fs[BOUND]).not.toContain('Noise')
  await third.unmount()
  const opens = ui.opened.length
  await clock.advance(1200)
  expect(ui.opened).toHaveLength(opens)

  selection = undefined
  await clock.advance(1200)
  selection = 'Noise'
  await clock.advance(1200)
  expect(ui.opened).toHaveLength(opens + 1)
})

test('a selection while the notes panel holds the keyboard shows the Selection pane, focused, with no Esc', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await run($, 'show')
  expect(ui.shown).toBe('notes-keeping')
  expect(ui.panes.get('notes-keeping')?.isFocused).toBe(true)
  selection = 'Keep this fact'
  await clock.advance(1200)
  expect(ui.shown).toBe('notes-keeping-select')
  expect(ui.panes.get('notes-keeping-select')?.isFocused).toBe(true)
})

test('text selected inside the notes panel does not open the reply menu; text selected in the chat while it is open does', async ($, on) => {
  let selection: string | { text: string } | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await run($, 'show')
  selection = { text: 'new goal' }
  await clock.advance(2400)
  expect(ui.opened.filter(open => open.id === 'notes-keeping-select')).toEqual([])
  selection = 'Keep this fact'
  await clock.advance(1800)
  expect(ui.opened.filter(open => open.id === 'notes-keeping-select')).toEqual([{ id: 'notes-keeping-select', focus: true }])
})

test('after the reply box is left for the Notes tab, a new selection in the chat opens the menu again', async ($, on) => {
  let selection: string | { text: string } | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'alpha'
  await clock.advance(1200)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await menu.press({ key: 'reply-open' })
  await menu.unmount()
  await clock.advance(600)
  await run($, 'show')
  // The person clicks the Notes tab: it is shown and takes the keyboard; the reply box waits behind it.
  ui.shown = 'notes-keeping'
  ui.panes.set('notes-keeping', { isFocused: true })
  ui.panes.set('notes-keeping-select', { isFocused: false })
  const opens = ui.opened.length
  selection = 'bravo'
  await clock.advance(1800)
  expect(ui.opened.slice(opens)).toEqual([{ id: 'notes-keeping-select', focus: true }])
  expect(ui.shown).toBe('notes-keeping-select')
})

test('a click in the chat that selects a word while the reply box is open closes it and opens the menu for the new word', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'alpha'
  await clock.advance(1200)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await menu.press({ key: 'reply-open' })
  await menu.unmount()
  await clock.advance(1200)
  const opens = ui.opened.length
  ui.panes.set('notes-keeping-select', { isFocused: false })
  selection = 'bravo'
  await clock.advance(3000)
  expect(ui.closed).toEqual(['notes-keeping-select'])
  expect(ui.opened.slice(opens)).toEqual([{ id: 'notes-keeping-select', focus: true }])
})

test('Esc or the close mark on the menu, or on the reply box with or without a draft, leaves the next selection able to open the menu', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  const picks = ['alpha', 'bravo', 'charlie']
  for (const [index, pick] of picks.entries()) {
    const before = ui.opened.length
    selection = pick
    await clock.advance(1800)
    expect(ui.opened.slice(before)).toEqual([{ id: 'notes-keeping-select', focus: true }])
    if (index > 0) {
      const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
      await menu.press({ key: 'reply-open' })
      await menu.unmount()
      await clock.advance(600)
    }
    hostClose(ui, 'notes-keeping-select')
    selection = undefined
    await clock.advance(1200)
  }
  selection = 'delta'
  await clock.advance(1800)
  expect(ui.panes.has('notes-keeping-select')).toBe(true)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  expect(await menu.find({ key: 'reply-open' })).toBeDefined()
  await menu.unmount()
})

// Mid-turn the terminal keeps the selection through Esc; a drag over the same text reads its shorter runs first.
test('after Esc on the reply box, selecting the same text again by a drag opens the menu', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'loopback jitter'
  await clock.advance(1200)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await menu.press({ key: 'reply-open' })
  await menu.unmount()
  await clock.advance(600)
  hostClose(ui, 'notes-keeping-select')
  await clock.advance(1200)
  const opens = ui.opened.length
  clipboard.text = 'loopback jitter'
  for (const run of ['lo', 'loopback', 'loopback jitte', 'loopback jitter']) {
    selection = run
    await clock.advance(600)
  }
  await clock.advance(600)
  expect(ui.opened.slice(opens)).toEqual([{ id: 'notes-keeping-select', focus: true }])
})

test('a reply box that never held the keyboard and is gone without a close event leaves the next selection able to open the menu', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'alpha'
  await clock.advance(1200)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  // A draft in the prompt keeps the keyboard: the reply box opens without it.
  ui.isFocusable = false
  await menu.press({ key: 'reply-open' })
  await menu.unmount()
  await clock.advance(1200)
  // The engine drops the pane with no ui.close hook run, as an unload does.
  ui.panes.delete('notes-keeping-select')
  ui.shown = undefined
  ui.isFocusable = true
  const opens = ui.opened.length
  selection = 'bravo'
  await clock.advance(1800)
  expect(ui.opened.slice(opens)).toEqual([{ id: 'notes-keeping-select', focus: true }])
  const shown = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  expect(await shown.find({ key: 'reply-open' })).toBeDefined()
  await shown.unmount()
})

test('the Ctrl+q chord with the reply box open leaves the reply box behind the Notes tab; the next selection replaces both', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'alpha'
  await clock.advance(1200)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await menu.press({ key: 'reply-open' })
  await menu.unmount()
  await clock.advance(600)
  await run($, 'show')
  expect([...ui.panes.keys()]).toEqual(['notes-keeping-select', 'notes-keeping'])
  ui.panes.set('notes-keeping-select', { isFocused: false })
  selection = 'bravo'
  await clock.advance(3000)
  const shown = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  expect(await shown.find({ key: 'reply-open' })).toBeDefined()
  expect(ui.panes.has('notes-keeping')).toBe(false)
  await shown.unmount()
})

test('Esc on the Notes panel and the chord toggle leave the next selection able to open the menu', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await run($, 'show')
  hostClose(ui, 'notes-keeping')
  selection = 'alpha'
  await clock.advance(1800)
  expect(ui.opened.filter(open => open.id === 'notes-keeping-select')).toHaveLength(1)
  hostClose(ui, 'notes-keeping-select')
  selection = undefined
  await clock.advance(1200)
  await run($, 'show')
  await run($, 'hide')
  selection = 'bravo'
  await clock.advance(1800)
  expect(ui.opened.filter(open => open.id === 'notes-keeping-select')).toHaveLength(2)
})

test('a selection still changing between polls, as during a drag, opens nothing until it holds', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'al'
  await clock.advance(600)
  selection = 'alpha br'
  await clock.advance(600)
  selection = 'alpha bravo'
  await clock.advance(600)
  expect(ui.opened).toEqual([])
  await clock.advance(600)
  expect(ui.opened).toEqual([{ id: 'notes-keeping-select', focus: true }])
})

// The engine copies a mouse selection to the clipboard when the button comes up; a held button has copied nothing yet.
test('a selection held still with the mouse button down opens nothing; the pane opens once the release copies it', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  clipboard.text = 'copied earlier'
  selection = 'alpha bravo'
  await clock.advance(2400)
  expect(ui.opened).toEqual([])
  clipboard.text = 'alpha bravo\n'
  await clock.advance(600)
  expect(ui.opened).toEqual([{ id: 'notes-keeping-select', focus: true }])
})

test('with copy on select off the clipboard never takes the selection: a still selection opens the pane after three seconds', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  clipboard.text = 'copied earlier'
  selection = 'alpha bravo'
  await clock.advance(3000)
  expect(ui.opened).toEqual([])
  await clock.advance(1200)
  expect(ui.opened).toEqual([{ id: 'notes-keeping-select', focus: true }])
})

test('debug says how often the selection poll ran, when it last ran, and why the recent selections opened no pane', async ($, on) => {
  let selection: string | undefined
  const { clock } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  expect((await run($, 'debug')).text).toContain('poll: 0 ticks, never ran')
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await clock.advance(1200)
  selection = 'alpha bravo'
  await clock.advance(600)
  clipboard.text = 'copied earlier'
  await clock.advance(600)
  const text = (await run($, 'debug')).text ?? ''
  expect(text).toContain('poll: 4 ticks, last 0.0 s ago, every 600 ms')
  expect(text).toContain('selection now: "alpha bravo" in row row-1')
  expect(text).toContain('select: none; handled: ""')
  expect(text.split('\n').slice(-3)).toEqual([
    '  1.2 s ago: no selection',
    '  0.6 s ago: still changing: alpha bravo',
    '  0.0 s ago: held, the clipboard has not taken it: alpha bravo',
  ])
})

test('debug records a poll that threw, with the error', async ($, on) => {
  let isBroken = false
  const { clock } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => {
    if (isBroken) throw new Error('selection refused')
    return undefined
  })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await clock.advance(600)
  isBroken = true
  await clock.advance(600)
  isBroken = false
  expect((await run($, 'debug')).text?.split('\n').slice(-2)).toEqual(['  0.6 s ago: no selection', '  0.0 s ago: error: no implementation for ui.selection'])
})

test('a key that is none of the hotkeys hands focus back to the prompt and closes the menu', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'alpha'
  await clock.advance(1200)
  expect(ui.panes.get('notes-keeping-select')).toEqual({ isFocused: true })
  await clock.advance(1200)
  expect(ui.closed).toEqual([])
  ui.panes.set('notes-keeping-select', { isFocused: false })
  await clock.advance(1200)
  expect(ui.closed).toEqual(['notes-keeping-select'])
  await clock.advance(1200)
  expect(ui.opened).toHaveLength(1)
})

test('switching to the Notes tab keeps the Selection pane and both tabs; it closes only when the prompt takes the keyboard', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'alpha'
  await clock.advance(1200)
  await clock.advance(600)
  await run($, 'show')
  expect([...ui.panes.keys()]).toEqual(['notes-keeping-select', 'notes-keeping'])
  // The person clicks the Notes tab: it is shown and takes the keyboard.
  ui.shown = 'notes-keeping'
  ui.panes.set('notes-keeping', { isFocused: true })
  ui.panes.set('notes-keeping-select', { isFocused: false })
  await clock.advance(1200)
  expect(ui.closed).toEqual([])
  // Back on the Selection tab, then a key that is none of r/i/x hands the keyboard to the prompt.
  ui.shown = 'notes-keeping-select'
  ui.panes.set('notes-keeping', { isFocused: false })
  ui.panes.set('notes-keeping-select', { isFocused: true })
  await clock.advance(600)
  ui.panes.set('notes-keeping-select', { isFocused: false })
  await clock.advance(600)
  expect(ui.closed).toEqual(['notes-keeping-select'])
})

test('the open pane outlives the selection the terminal drops when the dock narrows the transcript', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  let selection: string | undefined
  const { clock, ui, held } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'alpha bravo'
  await clock.advance(1200)
  selection = undefined
  await clock.advance(1200)
  await clock.advance(1200)
  expect(ui.closed).toEqual([])
  const pane = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await pane.press({ key: 'keep' })
  expect(held.kept.map(one => one.text)).toEqual(['alpha bravo'])
  await pane.unmount()
  selection = 'alpha bravo'
  await clock.advance(1200)
  expect(ui.opened).toHaveLength(1)
})

test('the reply box shows every line of the selected text, wrapped, and grows the pane to hold it', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  const picked = 'First line of the selection\nsecond line\nthird line\nfourth line\nfifth line'
  const { clock, ui } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => picked)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await clock.advance(1200)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await menu.press({ key: 'reply-open' })
  await menu.unmount()
  expect(ui.rows['notes-keeping-select']).toBe(8)
  const box = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  const quoted = (await box.findAll({ type: 'Text' })).filter(text => text.text.includes('First line'))
  expect(quoted.map(text => text.text)).toEqual([`[AI_AGENT] ${picked}`])
  expect(quoted[0]?.props.wrap).toBe('wrap')
  await box.unmount()
})

test('a reply box on a very long selection stops growing at 12 rows; the rest scrolls', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  const picked = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')
  const { clock, ui } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => picked)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await clock.advance(1200)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await menu.press({ key: 'reply-open' })
  await menu.unmount()
  expect(ui.rows['notes-keeping-select']).toBe(12)
  const box = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  expect((await box.findAll({ type: 'Text' })).some(text => text.text === `[AI_AGENT] ${picked}`)).toBe(true)
  await box.unmount()
})

// The terminal keeps the selection where it was on screen: once the dock narrows the transcript, the same rows hold other text.
const PICKED = 'Jev disagreement (effort-level)\n- Fix: remove effort-level from the authority list.'
const REFLOWED = '- Right steps the status forward: todo, in progress, done, declined.\n  - Left steps it back.'

test('the reply quotes the text selected, not the text the opened dock reflows under the kept selection', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  const sent = submitting(on)
  let selection = PICKED
  const { clock, ui } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await clock.advance(1200)
  // The reflow reaches the selection after the open has resolved, before the next poll.
  selection = REFLOWED
  await clock.advance(3000)
  expect(ui.opened).toEqual([{ id: 'notes-keeping-select', focus: true }])
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await menu.press({ key: 'reply-open' })
  await menu.unmount()
  const box = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await box.input({ key: 'reply', text: 'ok' })
  await box.unmount()
  await submit($, 'next')
  expect(sent.at(-1)?.text).toBe(`[AI_AGENT] ${PICKED}\n[USER] ok\n\nnext`)
  expect(fs[BOUND]?.endsWith(`[USER] a\n\n[AI_AGENT] ${PICKED}${anchor('row-1', 1)}\n[USER] ok\n\n[USER] next\n`)).toBe(true)
})

test('with a draft in the prompt the unfocused pane also keeps the text selected through the reflow', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  const { clock, ui, held } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => (ui.panes.has('notes-keeping-select') ? REFLOWED : PICKED))
  ui.isFocusable = false
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await clock.advance(1200)
  await clock.advance(3000)
  expect(ui.opened).toHaveLength(1)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await menu.press({ key: 'keep' })
  await menu.unmount()
  expect(held.kept.map(one => one.text)).toEqual([PICKED])
})

test('the text a closed dock leaves under the kept selection does not raise the pane again', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'ok received'
  await clock.advance(1200)
  const pane = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await pane.press({ key: 'dismiss' })
  await pane.unmount()
  selection = '[USER] Appr'
  await clock.advance(1200)
  await clock.advance(1200)
  expect(ui.opened).toHaveLength(1)
  selection = undefined
  await clock.advance(1200)
  selection = 'a new pick'
  await clock.advance(1200)
  expect(ui.opened).toHaveLength(2)
})

test('with a draft in the prompt the pane opens unfocused and stays until answered or replaced', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  ui.isFocusable = false
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  selection = 'alpha'
  await clock.advance(1200)
  selection = undefined
  await clock.advance(1200)
  expect(ui.closed).toEqual([])
  selection = 'bravo'
  await clock.advance(1200)
  expect(ui.opened.map(open => open.id)).toEqual(['notes-keeping-select', 'notes-keeping-select'])
})

test('the band carries the menu with digit keys only when the pane is not drawn', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  let selection: string | undefined
  const { clock, ui, held } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })

  selection = 'drawn in the pane'
  await clock.advance(1200)
  const placed = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await placed.find({ key: 'reply-open' })).toBeUndefined()
  await placed.unmount()

  selection = undefined
  await clock.advance(1200)
  ui.isPlaced = false
  selection = 'narrow terminal'
  await clock.advance(1200)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ key: 'reply-open' }))?.props).toMatchObject({ hotkey: '1', action: ACTION })
  expect((await band.find({ key: 'keep' }))?.props.hotkey).toBe('2')
  expect((await band.find({ key: 'dismiss' }))?.props.hotkey).toBe('3')
  await band.press({ key: 'keep' })
  expect(held.kept.map(one => one.text)).toEqual(['narrow terminal'])
  expect(await band.find({ key: 'keep' })).toBeUndefined()
  await band.unmount()
})

test('the Notes toggle under the prompt carries the chord action and opens and closes the notes pane', async ($, on) => {
  const { ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND })
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  const hint = await $.ui.mount({ ...HINT, surface: 'terminal' })
  expect(await hint.find({ type: 'Text', text: '? for shortcuts' })).toBeDefined()
  expect((await hint.find({ key: 'notes-toggle' }))?.props).toMatchObject({ action: ACTION, label: 'Notes: show (ctrl+q)' })
  await hint.press({ key: 'notes-toggle' })
  expect(ui.opened).toEqual([{ id: 'notes-keeping', focus: true }])
  expect((await hint.find({ key: 'notes-toggle' }))?.props.label).toBe('Notes: hide (ctrl+q)')
  await hint.press({ key: 'notes-toggle' })
  expect(ui.closed).toEqual(['notes-keeping'])
  expect((await hint.find({ key: 'notes-toggle' }))?.props.label).toBe('Notes: show (ctrl+q)')
  await hint.unmount()
})

test('the Notes toggle on an open notes pane the prompt holds the keyboard from hands the pane the keyboard instead of closing it', async ($, on) => {
  const { ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND })
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  const hint = await $.ui.mount({ ...HINT, surface: 'terminal' })
  await hint.press({ key: 'notes-toggle' })
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  // The person clicks the prompt: it takes the keyboard back from the pane.
  ui.panes.set('notes-keeping', { isFocused: false })
  await hint.press({ key: 'notes-toggle' })
  expect(ui.closed).toEqual([])
  expect(ui.opened).toEqual([{ id: 'notes-keeping', focus: true }, { id: 'notes-keeping', focus: true }])
  expect(ui.panes.get('notes-keeping')?.isFocused).toBe(true)
  await pane.unmount()
  expect((await hint.find({ key: 'notes-toggle' }))?.props.label).toBe('Notes: hide (ctrl+q)')
  // Holding the keyboard, the toggle closes it.
  await hint.press({ key: 'notes-toggle' })
  expect(ui.closed).toEqual(['notes-keeping'])
  await hint.unmount()
})

test('the Notes toggle closes an open notes pane the prompt holds the keyboard from while the prompt holds a draft', async ($, on) => {
  const { ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND })
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  const hint = await $.ui.mount({ ...HINT, surface: 'terminal' })
  await hint.press({ key: 'notes-toggle' })
  // The person types in the prompt: it holds the keyboard, and the engine refuses the pane focus over the draft.
  ui.panes.set('notes-keeping', { isFocused: false })
  ui.draft = 'half a message'
  ui.isFocusable = false
  await hint.press({ key: 'notes-toggle' })
  expect(ui.closed).toEqual(['notes-keeping'])
  expect(ui.opened).toEqual([{ id: 'notes-keeping', focus: true }])
  await hint.unmount()
})

test('the panel is the waiting notes and the kept texts: no tab, no todo list, no key of a view that is gone', async ($, on) => {
  const fs: Fs = { [BOUND]: '# Objectives\n\nSessions: s\n\nShip it\n\n## Updates\n\n# Todo\n\n- [ ] Ship it\n\n# Important\n\n[AI_AGENT] a fact\n\n# Chat\n\n[USER] hello\n', [BRIDGE]: '' }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await run($, 'show')
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  expect((await pane.findAll({ type: 'Button' })).map(button => [button.key, button.props.hotkey])).toEqual([['send', 's']])
  const texts = (await pane.findAll({ type: 'Text' })).map(found => found.text)
  expect(texts).toContain('Queued replies (0)')
  expect(texts).toContain('Kept (0)')
  expect(texts).toContain('[AI_AGENT] a fact')
  expect(texts).not.toContain('Ship it')
  expect(texts).not.toContain('[USER] hello')
  await clock.advance(5_000)
  await flush()
  expect(bridge.calls).toContain('status')
  expect(bridge.calls).not.toContain('fleet')
  await pane.unmount()
})

test('the todo command lists the todos of the store and of the notes file, and sets a status in the file as the captain', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Review this pr\n- [x] Ship the bridge'), [BRIDGE]: '', ...LISTS }
  const { held } = engine(on, fs, { ...SESSION_BOUND })
  held.list = [{ id: 't3', state: 'stuck', title: 'Test the limit', reason: 'no key' }]
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect((await run($, 'todo')).text).toBe('t3  stuck  Test the limit (no key)\n\nIn the notes file:\n1  [ ] Review this pr\n2  [x] Ship the bridge\n3  [ ] I want to see it live in the sidepanel.')

  expect((await run($, 'todo 1 done')).text).toBe('Review this pr: todo -> done')
  expect(bare(fs[BOUND])).toContain('- [x] Review this pr\n- [x] Ship the bridge')
  expect(logsOf(fs[BOUND]).at(-1)).toBe(`- ${UTC} | captain | status | ${cell('Review this pr')} | todo -> done`)
  expect(bridge.notified.at(-1)).toBe(`Review this pr: todo -> done (captain) [id:${idFor('Review this pr', new Set())}]\n`)

  expect((await run($, 'todo 1 paused the review lane comes first')).text).toBe('Review this pr: done -> paused')
  expect(bare(fs[BOUND])).toContain('- [/] Review this pr <!-- paused:the review lane comes first -->')

  const before = fs[BOUND]
  for (const args of ['1 paused', '1 blocked', '1', 'done', '1 done now']) expect((await run($, `todo ${args}`)).text).toMatch(/^Usage: /)
  for (const args of ['4 done', '0 done']) expect((await run($, `todo ${args}`)).text).toMatch(/^No item /)
  expect(fs[BOUND]).toBe(before)

  held.list = []
  expect((await run($, 'todo')).text).toMatch(/^In the notes file:/)
})

test('the queue view lists every queued reply in its own editable field, removes one, and s sends them all', async ($, on) => {
  let selection = 'First question'
  const fs: Fs = { [BOUND]: NOTES }
  const { ui } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'reply one')
  selection = 'Second question'
  await run($, 'reply two')
  const hint = await $.ui.mount({ ...HINT, surface: 'terminal' })
  await hint.press({ key: 'edit-queue' })
  expect(ui.opened.at(-1)).toEqual({ id: 'notes-keeping', focus: true })
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: 'Queued replies (2)' })).toBeDefined()
  expect((await pane.find({ key: 'reply:0' }))?.props).toMatchObject({ value: 'one' })
  expect((await pane.find({ key: 'reply:1' }))?.props).toMatchObject({ value: 'two' })
  await pane.input({ key: 'reply:1', text: 'two, reworded' })
  expect((await pane.find({ key: 'reply:1' }))?.props).toMatchObject({ value: 'two, reworded' })
  await pane.press({ key: 'remove:0' })
  expect(ui.status.at(-1)).toBe('notes: 1 reply queued, sent with your next message. Ctrl+q: edit, remove, send')
  expect((await pane.find({ key: 'reply:0' }))?.props).toMatchObject({ value: 'two, reworded' })
  expect(await pane.find({ key: 'reply:1' })).toBeUndefined()
  expect((await pane.find({ key: 'send' }))?.props).toMatchObject({ hotkey: 's' })
  ui.isFillable = false
  await pane.press({ key: 'send' })
  expect(await pane.find({ key: 'reply:0' })).toBeDefined()
  ui.isFillable = true
  await pane.press({ key: 'send' })
  expect(ui.fills.at(-1)).toEqual({ text: '[AI_AGENT] Second question\n[USER] two, reworded', mode: 'insert' })
  expect(fs[BOUND]).toContain(`[AI_AGENT] Second question${anchor('row-1', 2)}\n[USER] two, reworded`)
  expect(await pane.find({ type: 'Text', text: 'No replies queued.' })).toBeDefined()
  expect(await hint.find({ key: 'send-queue' })).toBeUndefined()
  await hint.unmount()
  await pane.unmount()
})

test('a queue moved into the prompt goes out once when Enter lands before the move finishes', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  const { ui } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => 'Question one')
  const sent = submitting(on)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'reply one')
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  const pressed = pane.press({ key: 'send' })
  for (let i = 0; i < 5000 && ui.fills.length === 0; i++) await Promise.resolve()
  await submit($, `${ui.fills.at(-1)?.text}\n\nmine`)
  await pressed
  expect(sent.at(-1)?.text).toBe('[AI_AGENT] Question one\n[USER] one\n\nmine')
  await pane.unmount()
})

test('two quick presses of send queue move the queue into the prompt once', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  const { ui } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => 'Question one')
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'reply one')
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  await Promise.all([pane.press({ key: 'send' }), pane.press({ key: 'send' })])
  expect(ui.fills).toEqual([{ text: '[AI_AGENT] Question one\n[USER] one', mode: 'insert' }])
  await pane.unmount()
})

test('the replies command opens the panel', async ($, on) => {
  engine(on, {}, {}, () => 'Question one')
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'reply answer')
  await run($, 'replies')
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  expect(await pane.find({ key: 'reply:0' })).toBeDefined()
  expect((await run($, '')).text).toContain('replies                    same as show')
  await pane.unmount()
})

test('a selection pane the terminal cannot seat says why once and names the bar keys, instead of silently showing the bar', async ($, on) => {
  let selection: string | undefined
  const { clock, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  ui.isPlaced = false
  selection = 'first pick'
  await clock.advance(1200)
  const told = () => ui.toasts.filter(text => text.startsWith('The selection panel'))
  expect(told()).toEqual(['The selection panel waits for a wider terminal (narrow); use the bar above the prompt: 1 Note, 2 Keep, 3 Dismiss.'])
  selection = undefined
  await clock.advance(1200)
  selection = 'second pick'
  await clock.advance(1200)
  expect(ui.opened).toHaveLength(2)
  expect(told()).toHaveLength(1)
})

// The captain's heading layout with his list shapes; the text is a stand-in.
const CAPTAIN_NOTES = [
  '# Objectives',
  '',
  'I want a todo list kept by the plugin',
  '',
  '- to-do: not started yet',
  '- ongoing: being worked on',
  '',
  '## Updates',
  '',
  '[Update] 2026-10-17-02',
  'I want to see it live in the sidepanel.',
  'And keep it in the md file.',
  '',
  '# Important',
  '',
  '# Chat',
  '',
].join('\n')
const SESSION_BOUND = { [`session:${SESSION}`]: BOUND }

function complete($: Engine, answer: string) {
  return $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
}

// The top label at p, the other options sharing the rest.
function verdict(said: { label: string; p: number }) {
  const labels = ['not-mentioned', 'started', 'finished', 'rejected']
  const rest = (1 - said.p) / (labels.length - 1)
  return { ...said, probs: Object.fromEntries(labels.map(label => [label, label === said.label ? said.p : rest])) }
}

// Laya reads an objective line as a task, as background for the to-do line and unsure for the ongoing one; replies are read by the table.
function fakeLaya(replies: Record<string, { label: string; p: number }> = {}) {
  laya.answer = ask => ({
    lines: Object.fromEntries(ask.lines.map(line => [line.id, line.text.startsWith('to-do') ? 0.05 : line.text.startsWith('ongoing') ? 0.5 : 0.95])),
    statuses: Object.fromEntries(ask.statuses.map(status => [status.id, verdict(replies[status.id] ?? { label: 'not-mentioned', p: 0.9 })])),
    predictMs: 1,
  })
}

test('at launch Laya picks items from the objectives and every update becomes one; judged lines are not asked twice', async ($, on) => {
  const fs: Fs = { [BOUND]: CAPTAIN_NOTES, [PYTHON]: '' }
  const { git } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(laya.asks).toHaveLength(1)
  expect(laya.asks[0]?.lines.map(line => line.text)).toEqual(['I want a todo list kept by the plugin', 'to-do: not started yet', 'ongoing: being worked on'])
  expect(laya.asks[0]?.statuses).toEqual([])
  expect(fs[BOUND]).toBe(
    CAPTAIN_NOTES.replace('I want a todo list kept by the plugin', tag('I want a todo list kept by the plugin'))
      .replace('- ongoing: being worked on', `- ${tag('ongoing: being worked on')}`)
      .replace('I want to see it live in the sidepanel.', tag('I want to see it live in the sidepanel.'))
      .replace(
        '# Important',
        `# Todo\n\n- [ ] ${tag('I want a todo list kept by the plugin')}\n- [ ] ${tag('ongoing: being worked on')}\n- [ ] ${tag('I want to see it live in the sidepanel.')}\n\n# Important`,
      ),
  )
  expect(commits(git)).toEqual([`todo: ${BOUND.split('/').pop()}`])

  // The captain deletes a line; a new launch does not bring it back and asks nothing.
  fs[BOUND] = (fs[BOUND] ?? '').replace(`- [ ] ${tag('ongoing: being worked on')}\n`, '')
  await run($, 'todo sync')
  expect(laya.asks).toHaveLength(1)
  expect(fs[BOUND]).not.toContain('- [ ] ongoing: being worked on')
})

test('/notes-keeping update adds an item with no Laya call for it, and todo lists the items', async ($, on) => {
  const fs: Fs = { [PYTHON]: '' }
  engine(on, fs)
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'init')
  await run($, 'objectives Plan the todo pane')
  await flush()
  await run($, 'update Add a Todo pane')
  await flush()
  expect(laya.asks.flatMap(ask => ask.lines)).toEqual([{ id: 'plan the todo pane', text: 'Plan the todo pane' }])
  expect(bare(fs[NOW])).toContain('\n# Todo\n\n- [ ] Plan the todo pane\n- [ ] Add a Todo pane\n\n# Important')
  expect((await run($, 'todo')).text).toBe('In the notes file:\n1  [ ] Plan the todo pane\n2  [ ] Add a Todo pane')
  expect((await run($, 'todo nonsense')).text).toMatch(/^Usage: \/notes-keeping todo \[sync \| /)
})

test('without Laya installed the updates still become items, one toast says why, and the lines wait for Laya', async ($, on) => {
  const fs: Fs = { [BOUND]: CAPTAIN_NOTES }
  const { ui } = engine(on, fs, { ...SESSION_BOUND })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(bare(fs[BOUND])).toContain('# Todo\n\n- [ ] I want to see it live in the sidepanel.\n\n# Important')
  expect(ui.toasts.filter(text => text.includes('no Laya'))).toHaveLength(1)
  expect(ui.toasts[0]).toContain(PYTHON)

  fs[PYTHON] = ''
  fakeLaya()
  await run($, 'todo sync')
  expect(bare(fs[BOUND])).toContain('- [ ] I want a todo list kept by the plugin')
})

test('at the end of a turn Laya reads the reply: a reply that names an item and is sure moves it, an unrelated confident one does not', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle\n- [ ] Write the docs\n- [ ] Rename the pane'), [PYTHON]: '' }
  const { git } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya({
    'add a ctrl+q toggle': { label: 'started', p: 0.9 },
    'write the docs': { label: 'rejected', p: 0.95 },
    'rename the pane': { label: 'started', p: 0.5 },
  })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  laya.asks.length = 0
  await complete($, 'Started on the ctrl+q toggle; tests pass. Pushed the branch.')
  await flush()
  expect(laya.asks.at(-1)?.answer).toBe('Started on the ctrl+q toggle; tests pass. Pushed the branch.')
  expect(bare(fs[BOUND])).toContain('- [~] Add a ctrl+q toggle\n- [ ] Write the docs\n- [ ] Rename the pane')
  expect(commits(git).at(-1)).toBe(`todo: ${BOUND.split('/').pop()}`)

  // A done item is not asked about again.
  fs[BOUND] = (fs[BOUND] ?? '').replace('- [~] Add a ctrl+q toggle', '- [x] Add a ctrl+q toggle')
  await complete($, 'Nothing else.')
  await flush()
  expect(laya.asks.at(-1)?.statuses.map(status => status.id)).toEqual(expect.arrayContaining(['write the docs', 'rename the pane']))
  expect(laya.asks.at(-1)?.statuses.map(status => status.id)).not.toContain('add a ctrl+q toggle')
})

const LOG = `${DIR}/todo-changes.log`

test('Laya leaves a status set by a hand edit of the file however sure; the edit is logged as an unknown writer, each move as Laya with its own probability', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle\n- [ ] Write the docs\n- [ ] Rename the pane\n- [x] Fix the flicker'), [PYTHON]: '' }
  const { git } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya({
    'add a ctrl+q toggle': { label: 'started', p: 0.96 },
    'write the docs': { label: 'finished', p: 0.97 },
    'rename the pane': { label: 'finished', p: 0.89 },
    'fix the flicker': { label: 'rejected', p: 0.95 },
  })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  laya.asks.length = 0
  await complete($, 'Nothing yet.')
  await flush()
  // The captain sets two by hand; Laya reads the next reply.
  fs[BOUND] = (fs[BOUND] ?? '').replace('- [ ] Write the docs', '- [~] Write the docs').replace('- [ ] Rename the pane', '- [~] Rename the pane')
  await complete($, 'The ctrl+q toggle, the docs, the pane rename and the flicker fix were reworked.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Add a ctrl+q toggle\n- [~] Write the docs\n- [~] Rename the pane\n- [x] Fix the flicker')
  expect(laya.asks.at(-1)?.statuses.map(status => status.id)).toEqual(expect.arrayContaining(['add a ctrl+q toggle', 'write the docs', 'rename the pane']))
  expect(laya.asks.at(-1)?.statuses.map(status => status.id)).not.toContain('fix the flicker')
  expect(logsOf(fs[BOUND])).toEqual([
    `- ${UTC} | unknown | status | ${cell('Write the docs')} | todo -> in-progress`,
    `- ${UTC} | unknown | status | ${cell('Rename the pane')} | todo -> in-progress`,
    `- ${UTC} | laya | status | ${cell('Add a ctrl+q toggle')} | todo -> in-progress | started 0.96`,
  ])
  // todo-changes.log is no longer written.
  expect(fs[LOG]).toBeUndefined()
  // The log is committed with the write that changed the statuses.
  expect(git.calls.filter(argv => argv[3] === 'add').length).toBeGreaterThan(0)
  expect(commits(git).at(-1)).toBe(`todo: ${BOUND.split('/').pop()}`)
})

test('a failed Laya call changes nothing and tells the user once per failure', async ($, on) => {
  const body = '- [ ] Add a ctrl+q toggle'
  const fs: Fs = { [BOUND]: setTodoFile(body), [PYTHON]: '' }
  const { ui } = engine(on, fs, { ...SESSION_BOUND })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  const before = fs[BOUND]
  await complete($, 'The ctrl+q toggle works.')
  await flush()
  expect(fs[BOUND]).toBe(before)
  expect(ui.toasts.at(-1)).toBe('notes-keeping todo: Laya failed: boom')
})

test('a subagent turn or an interrupted turn does not run Laya', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle'), [PYTHON]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  laya.asks.length = 0
  await $.turn.complete({ answer: 'x', durationMs: 1, isAborted: true, turnId: 't2', reason: 'aborted' })
  await $.turn.complete({ answer: 'x', durationMs: 1, isAborted: false, turnId: 't3', reason: 'answer', agentId: 'sub' })
  await flush()
  expect(laya.asks).toHaveLength(0)
})

test('every prompt carries the todo list; a prompt that carries the whole file does not repeat it', async ($, on) => {
  const sent = submitting(on)
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle\n- [~] Write the docs') }
  engine(on, fs, { ...SESSION_BOUND }, undefined, { text: 'Earlier prompt' })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  await submit($, 'first')
  await submit($, 'second')
  await submit($, 'third')
  expect(sent[0]?.context).toHaveLength(1)
  expect(sent[0]?.context?.[0]).toContain('# Todo')
  for (const row of sent.slice(1)) {
    expect(row.context).toHaveLength(1)
    expect(row.context?.[0]).toContain('in parallel')
    expect(row.context?.[0]).toContain('- [ ] Add a ctrl+q toggle\n- [~] Write the docs')
  }
})

function setTodoFile(body: string): string {
  return CAPTAIN_NOTES.replace('# Important', `# Todo\n\n${body}\n\n# Important`)
}

test('Laya leaves a status set with the todo command, however sure', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle\n- [ ] Write the docs'), [PYTHON]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya({ 'add a ctrl+q toggle': { label: 'started', p: 0.96 }, 'write the docs': { label: 'started', p: 0.96 } })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  // Back where it was before the turn ends: the file alone does not show that the captain chose it.
  await run($, 'todo 1 in-progress')
  await run($, 'todo 1 todo')
  await complete($, 'Started on the ctrl+q toggle and on the docs.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [ ] Add a ctrl+q toggle\n- [~] Write the docs')
})

test('a linked item follows its firstmate task: the bridge moves it to in-progress and Laya is not asked about it', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Review this pr\n- [ ] Write the docs'), [PYTHON]: '', [BRIDGE]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya({ 'review this pr': { label: 'finished', p: 0.95 }, 'write the docs': { label: 'started', p: 0.9 } })
  bridge.links = { 'Review this PR': { status: 'in-progress', task: 'pr-review' } }
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Review this pr\n- [ ] Write the docs')
  expect(logsOf(fs[BOUND])).toContain(`- ${UTC} | firstmate | status | id:${idFor('Review this pr', new Set())} Review this pr | todo -> in-progress | pr-review`)

  laya.asks.length = 0
  await complete($, 'Finished the review this PR needed; started writing the docs.')
  await flush()
  expect(laya.asks.at(-1)?.statuses.map(status => status.id)).toContain('write the docs')
  expect(laya.asks.at(-1)?.statuses.map(status => status.id)).not.toContain('review this pr')
  expect(bare(fs[BOUND])).toContain('- [~] Review this pr\n- [~] Write the docs')

  bridge.links = { 'Review this PR': { status: 'done', task: 'pr-review' } }
  await complete($, 'Nothing.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [x] Review this pr')
})

test('a linked item whose task could not be started is blocked with the reason logged, and moves on when the task reports', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Write the docs\n- [ ] Review this pr\n- [x] Ship the release'), [PYTHON]: '', [BRIDGE]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  bridge.links = { 'review this pr': { status: 'blocked', task: 'pr-review', by: 'firstmate', reason: 'no free worktree slot' } }
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(bare(fs[BOUND])).toContain('- [!] Review this pr')
  expect(logsOf(fs[BOUND])).toContain(`- ${UTC} | firstmate | status | id:${idFor('Review this pr', new Set())} Review this pr | todo -> blocked | pr-review, by firstmate: no free worktree slot`)
  expect((await run($, 'todo')).text).toContain('2  [!] Review this pr')
  await run($, 'todo 2 todo')
  expect(bare(fs[BOUND])).toContain('- [ ] Review this pr')
  bridge.links = { 'review this pr': { status: 'in-progress', task: 'pr-review', by: 'firstmate' } }
  await complete($, 'Nothing.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Review this pr')
})

test('a linked item firstmate pauses is paused with the reason written on it and logged; a fresh reason replaces it; a later report resumes it', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Review this pr'), [PYTHON]: '', [BRIDGE]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  bridge.links = { 'review this pr': { status: 'paused', task: 'pr-review', by: 'firstmate', reason: 'the fix lane comes first' } }
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(bare(fs[BOUND])).toContain('- [/] Review this pr <!-- paused:the fix lane comes first -->')
  expect(logsOf(fs[BOUND])).toContain(`- ${UTC} | firstmate | status | id:${idFor('Review this pr', new Set())} Review this pr | todo -> paused | pr-review, by firstmate: the fix lane comes first`)
  expect((await run($, 'todo')).text).toContain('1  [/] Review this pr')
  bridge.links = { 'review this pr': { status: 'paused', task: 'pr-review', by: 'firstmate', reason: 'still behind the fix lane' } }
  await complete($, 'Nothing.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [/] Review this pr <!-- paused:still behind the fix lane -->')
  bridge.links = { 'review this pr': { status: 'in-progress', task: 'pr-review', by: 'firstmate' } }
  await complete($, 'Nothing.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Review this pr\n')
})

test('a status the captain sets on a linked item stays until the linked task changes state', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Review this pr'), [PYTHON]: '', [BRIDGE]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  bridge.links = { 'review this pr': { status: 'in-progress', task: 'pr-review' } }
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Review this pr')
  fs[BOUND] = (fs[BOUND] ?? '').replace('- [~] Review this pr', '- [ ] Review this pr')
  await complete($, 'Nothing.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [ ] Review this pr')
  bridge.links = { 'review this pr': { status: 'done', task: 'pr-review' } }
  await complete($, 'Nothing.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [x] Review this pr')
})

test('a linked item with no task state is left alone and still kept from Laya', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Review this pr'), [PYTHON]: '', [BRIDGE]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya({ 'review this pr': { label: 'finished', p: 0.95 } })
  bridge.links = { 'review this pr': { status: null, task: 'pr-review' } }
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  await complete($, 'The review of this PR is finished.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [ ] Review this pr')
  expect(laya.asks.flatMap(ask => ask.statuses).map(status => status.id)).not.toContain('review this pr')
  expect(laya.asks.at(-1)?.answer).toBe('The review of this PR is finished.')
})

test('the bridge is told of new items and of every status change with who made it: Laya, firstmate, the captain', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle\n- [ ] Review this pr'), [PYTHON]: '', [BRIDGE]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya({ 'add a ctrl+q toggle': { label: 'started', p: 0.9 } })
  // The first run takes the list as it is: nothing is new yet.
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  const seeded = bridge.notified.length

  await complete($, 'Started on the ctrl+q toggle.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Add a ctrl+q toggle')
  bridge.links = { 'review this pr': { status: 'in-progress', task: 'pr-review' } }
  await complete($, 'Nothing.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Review this pr')
  expect(bridge.notified.slice(seeded)).toEqual([
    `Add a ctrl+q toggle: todo -> in-progress (laya) [id:${idFor('Add a ctrl+q toggle', new Set())}]\n`,
    `Review this pr: todo -> in-progress (firstmate pr-review) [id:${idFor('Review this pr', new Set())}]\n`,
  ])

  await run($, 'update Ship the bridge')
  await flush()
  expect(bridge.notified.at(-1)).toBe(`+ [ ] Ship the bridge [id:${idFor('Ship the bridge', new Set())}]\n`)

  const at = items(sections(fs[BOUND] ?? '').todo).findIndex(item => item.text === 'Ship the bridge') + 1
  await run($, `todo ${at} in-progress`)
  await flush()
  expect(bridge.notified.at(-1)).toBe(`Ship the bridge: todo -> in-progress (captain) [id:${idFor('Ship the bridge', new Set())}]\n`)
})

test('a todo note that adds an item is recorded: an update gets one recorded row with the request id notify printed; Laya, firstmate and captain status moves get none', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle\n- [ ] Review this pr'), [PYTHON]: '', [BRIDGE]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya({ 'add a ctrl+q toggle': { label: 'started', p: 0.9 } })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  const recorded = () => logsOf(fs[BOUND]).filter(row => row.includes('| recorded |'))
  await complete($, 'Started on the ctrl+q toggle.')
  await flush()
  bridge.links = { 'review this pr': { status: 'in-progress', task: 'pr-review' } }
  await complete($, 'Nothing.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Review this pr')
  expect(recorded()).toEqual([])

  await run($, 'update Ship the bridge')
  await flush()
  expect(recorded()).toEqual([`- ${UTC} | plugin | recorded | - | - | ${bridge.requests.at(-1)} Ship the bridge`])

  const at = items(sections(fs[BOUND] ?? '').todo).findIndex(item => item.text === 'Ship the bridge') + 1
  await run($, `todo ${at} in-progress`)
  await flush()
  expect(bridge.notified.at(-1)).toContain('(captain)')
  expect(recorded()).toHaveLength(1)
})

// A recorded row written `minutes` before the fake clock's start.
const R1 = 'nk-00000000000000a1'
const R2 = 'nk-00000000000000a2'
const recordedAgo = (minutes: number, request: string, summary: string) =>
  `- ${new Date(new Date(2026, 9, 26, 10, 58).getTime() - minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')} | captain | recorded | - | - | ${request} ${summary}`
async function withRows($: Engine, on: On, rows: string[]) {
  const fs: Fs = { [BOUND]: withLogs(rows), [PYTHON]: '', [BRIDGE]: '' }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  await clock.advance(5_000)
  await flush()
  return { clock, fs }
}
const withLogs = (rows: string[]) => `${setTodoFile('- [ ] **Build the table**: build the fleet table <!-- id:ab12cd3 -->')}\n# Logs\n\n${rows.join('\n')}\n`

test('a picked-up row lands once firstmate acknowledged a recorded note: "picked up by firstmate HH:MM", once, and the bridge is asked only about rows not picked up', async ($, on) => {
  const { clock, fs } = await withRows($, on, [recordedAgo(1, R1, 'answer decide-x: yes')])
  expect(bridge.argv.filter(argv => argv[1] === 'picked').at(-1)).toEqual([BRIDGE, 'picked', R1])
  expect(logsOf(fs[BOUND]).filter(row => row.includes('| picked-up |'))).toEqual([])
  bridge.picked[R1] = '2026-10-26T01:59:30Z'
  await clock.advance(5_000)
  await flush()
  expect(logsOf(fs[BOUND]).filter(row => row.includes('| picked-up |'))).toEqual([`- ${TICK2} | firstmate | picked-up | - | - | ${R1} picked up by firstmate 01:59`])
  const asked = bridge.argv.filter(argv => argv[1] === 'picked').length
  await clock.advance(5_000)
  await flush()
  expect(logsOf(fs[BOUND]).filter(row => row.includes('| picked-up |'))).toHaveLength(1)
  expect(bridge.argv.filter(argv => argv[1] === 'picked').length).toBe(asked)
})

test('the panel opens on a "Not picked up" group listing each item past 5 minutes with its age since recorded; an item leaves once its picked-up row lands', async ($, on) => {
  const { clock } = await withRows($, on, [recordedAgo(12, R1, 'answer decide-x: yes'), recordedAgo(2, R2, 'Ship the bridge')])
  await run($, 'show')
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  const texts = async () => (await pane.findAll({ type: 'Text' })).map(found => found.text ?? '')
  const at = (await texts()).indexOf('Not picked up by firstmate (1)')
  expect(at).toBeGreaterThan(-1)
  expect((await texts())[at + 1]).toBe('  answer decide-x: yes · recorded 12m ago')
  expect((await texts()).indexOf('Queued replies (0)')).toBeGreaterThan(at)
  expect((await texts()).some(text => text.includes('Ship the bridge'))).toBe(false)
  bridge.picked[R1] = '2026-10-26T02:00:00Z'
  await clock.advance(5_000)
  await flush()
  expect((await texts()).some(text => text.startsWith('Not picked up'))).toBe(false)
  await pane.unmount()
})

// Audit todo-drop-audit 2026-11-05, M1 and M4: the captain pasted the panel's list into an update and wrote the ask after
// a ||||| separator; the item, the inbox note and the per-prompt context carried only the first line, and Laya closed the
// item on a finish cue in firstmate's reply with no task done.
const PASTED_HEAD = '4: [-] declined: hidden 5: [!] blocked: shown'
const PASTED_ASK = "[~] Link all todos to correct tasks ||||| I'm seeing that we have many ongoing tasks. maybe we should add a new todo item state: paused [|] and the reason has to be recorded somewhere."
const PASTED_UPDATE = ['[UPDATE] 2026-11-05-13-31', PASTED_HEAD, '- [ ] Review the sprint plan', '- [x] Ship the bridge', PASTED_ASK].join('\n')

async function pastedUpdate($: Engine, on: On): Promise<{ fs: Fs; sent: ReturnType<typeof submitting> }> {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle'), [PYTHON]: '', [BRIDGE]: '' }
  const sent = submitting(on)
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  fs[BOUND] = (fs[BOUND] ?? '').replace('\n\n# Todo', `\n\n${PASTED_UPDATE}\n\n# Todo`)
  await complete($, '')
  await flush()
  expect(bare(fs[BOUND])).toContain(`- [ ] ${PASTED_HEAD}`)
  return { fs, sent }
}

test('an update whose ask follows a pasted list and a ||||| separator reaches the bridge note whole', async ($, on) => {
  await pastedUpdate($, on)
  const note = bridge.notified.at(-1) ?? ''
  expect(note).toContain(`+ [ ] ${PASTED_HEAD} [id:${idFor(PASTED_HEAD, new Set())}]`)
  expect(note).toContain(PASTED_ASK)
  expect(note).toContain('- [ ] Review the sprint plan')
})

test('the per-prompt context carries the ask that follows a paste in an update, in the captain\'s words', async ($, on) => {
  const { sent } = await pastedUpdate($, on)
  await submit($, 'carry on')
  const context = (sent.at(-1)?.context ?? []).join('\n')
  expect(context).toContain('Todo list kept by notes-keeping')
  expect(context).toContain(PASTED_ASK)
})

test('a finish cue in a reply does not close an item no linked task finished: Laya leaves it open', async ($, on) => {
  const { fs } = await pastedUpdate($, on)
  fakeLaya(Object.fromEntries(items(sections(fs[BOUND] ?? '').todo).map(item => [item.text.toLowerCase(), { label: 'finished', p: 0.95 }])))
  const seeded = bridge.notified.length
  await complete($, 'The declined hidden and blocked shown filter is done and merged.')
  await flush()
  expect(bare(fs[BOUND])).toContain(`- [ ] ${PASTED_HEAD}`)
  expect(bridge.notified.slice(seeded).join('')).not.toContain('-> done')
})

test('a hand edit made between turns reaches the bridge within one refresh', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  fs[BOUND] = (fs[BOUND] ?? '').replace(`- [ ] ${tag('Add a ctrl+q toggle')}`, `- [x] ${tag('Add a ctrl+q toggle')}\n- [ ] Typed by hand`)
  await clock.advance(5_000)
  await flush()
  expect(bridge.notified).toEqual([`Add a ctrl+q toggle: todo -> done (unknown) [id:${idFor('Add a ctrl+q toggle', new Set())}]\n+ [ ] Typed by hand\n`])
  expect(logsOf(fs[BOUND])).toEqual([
    `- ${TICK} | unknown | status | ${cell('Add a ctrl+q toggle')} | todo -> done`,
    `- ${TICK} | unknown | added | Typed by hand | none -> todo`,
    `- ${TICK} | plugin | recorded | - | - | ${bridge.requests.at(-1)} Add a ctrl+q toggle: todo -> done (unknown) (+1 more)`,
  ])
  // Writing the log rows is not itself a change: the next ticks send and log nothing and write nothing.
  const written = fs[BOUND]
  await clock.advance(5_000)
  await flush()
  await clock.advance(5_000)
  await flush()
  expect(bridge.notified).toHaveLength(1)
  expect(fs[BOUND]).toBe(written)
})

test('a linked item follows its firstmate task within one refresh, with no turn ending: the move is logged and sent as firstmate', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Check tenant API leak'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  bridge.links = { 'Check tenant API leak': { status: 'in-progress', task: 'leak-curl-tenants' } }
  await clock.advance(5_000)
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Check tenant API leak')
  expect(logsOf(fs[BOUND])).toContain(`- ${TICK} | firstmate | status | ${cell('Check tenant API leak')} | todo -> in-progress | leak-curl-tenants`)
  expect(bridge.notified).toContain(`Check tenant API leak: todo -> in-progress (firstmate leak-curl-tenants) [id:${idFor('Check tenant API leak', new Set())}]\n`)
})

test('a refresh with no new bridge report writes nothing, logs nothing and sends nothing', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Check tenant API leak'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  bridge.links = { 'Check tenant API leak': { status: 'in-progress', task: 'leak-curl-tenants' } }
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Check tenant API leak')
  const written = fs[BOUND]
  const sent = bridge.notified.length
  await clock.advance(5_000)
  await flush()
  await clock.advance(5_000)
  await flush()
  expect(fs[BOUND]).toBe(written)
  expect(bridge.notified).toHaveLength(sent)
})

test('a refresh applies bridge reports only: it asks neither Laya nor the label model, even with a new update line and an unlabeled item waiting', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Check tenant API leak'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  fakeLabels()
  laya.asks.length = 0
  model.asks.length = 0
  fs[BOUND] = (fs[BOUND] ?? '').replace('## Updates', 'Write the release notes for the filter.\n\n## Updates')
  bridge.links = { 'Check tenant API leak': { status: 'in-progress', task: 'leak-curl-tenants' } }
  await clock.advance(5_000)
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Check tenant API leak')
  expect(laya.asks).toEqual([])
  expect(model.asks).toEqual([])
})

test('a firstmate move whose notes write fails lands on the next refresh, logged and sent once as firstmate', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Check tenant API leak'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock, mutation } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  bridge.links = { 'Check tenant API leak': { status: 'done', task: 'leak-curl-tenants' } }
  mutation.replaceError = 'notes changed since they were read'
  await clock.advance(5_000)
  await flush()
  expect(bare(fs[BOUND])).toContain('- [ ] Check tenant API leak')
  expect(bridge.notified).toEqual([])
  mutation.replaceError = undefined
  await clock.advance(5_000)
  await flush()
  expect(bare(fs[BOUND])).toContain('- [x] Check tenant API leak')
  expect(logsOf(fs[BOUND]).filter(row => row.includes('| status |'))).toEqual([`- ${TICK2} | firstmate | status | ${cell('Check tenant API leak')} | todo -> done | leak-curl-tenants`])
  expect(bridge.notified).toEqual([`Check tenant API leak: todo -> done (firstmate leak-curl-tenants) [id:${idFor('Check tenant API leak', new Set())}]\n`])
})

test('a firstmate move on an item whose status changes while Laya reads the reply lands on the next run', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Check tenant API leak\n- [ ] Review this pr'), [PYTHON]: '', [BRIDGE]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  bridge.links = { 'Check tenant API leak': { status: 'done', task: 'leak-curl-tenants' } }
  const read = laya.answer
  laya.answer = ask => {
    fs[BOUND] = (fs[BOUND] ?? '').replace('- [ ] Check tenant', '- [~] Check tenant')
    return read?.(ask)
  }
  await complete($, 'Nothing.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Check tenant API leak')
  laya.answer = read
  await complete($, 'Nothing.')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [x] Check tenant API leak')
})

test('a captain change whose notes write fails leaves no change by an unknown writer in the log', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Review this pr'), [PYTHON]: '', [BRIDGE]: '' }
  const { mutation } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  mutation.replaceError = 'notes changed since they were read'
  expect((await run($, 'todo 1 done')).text).toContain('notes changed since they were read')
  await flush()
  expect(bare(fs[BOUND])).toContain('- [ ] Review this pr')
  mutation.replaceError = undefined
  await complete($, 'Nothing.')
  await flush()
  expect(logsOf(fs[BOUND]).filter(row => row.includes('| status |'))).toEqual([])
  expect(bridge.notified).toEqual([])
})

test('a hand edit whose log write fails is told once, stops no other refresh work, and is logged and sent once writes work', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Review this pr'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock, mutation, ui } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  const told = ui.toasts.length
  const drains = bridge.calls.filter(verb => verb === 'pending').length
  fs[BOUND] = (fs[BOUND] ?? '').replace('- [ ] Review', '- [x] Review')
  mutation.replaceError = 'notes changed since they were read'
  for (let i = 0; i < 2; i++) {
    await clock.advance(5_000)
    await flush()
  }
  expect(ui.toasts.slice(told).filter(text => text.includes('a change made in the file'))).toHaveLength(1)
  expect(bridge.calls.filter(verb => verb === 'pending').length - drains).toBe(2)
  expect(bridge.notified).toEqual([])
  mutation.replaceError = undefined
  await clock.advance(5_000)
  await flush()
  expect(logsOf(fs[BOUND]).filter(row => row.includes('| unknown | status |'))).toHaveLength(1)
  expect(bridge.notified).toEqual([`Review this pr: todo -> done (unknown) [id:${idFor('Review this pr', new Set())}]\n`])
})

test('a bridge status that fails on every refresh is told once, and the list is left as it is', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Check tenant API leak'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock, ui } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  const written = fs[BOUND]
  const told = ui.toasts.length
  bridge.statusError = 'no state dir'
  for (let i = 0; i < 3; i++) {
    await clock.advance(5_000)
    await flush()
  }
  expect(ui.toasts.slice(told)).toEqual(['notes-keeping todo: bridge status failed: no state dir'])
  expect(fs[BOUND]).toBe(written)
})

test('an update firstmate queues through the bridge lands under ## Updates within one refresh, logged as firstmate, and its item id is answered', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  bridge.pending = [{ request: 'r1', text: 'Ship the spawn todo', by: 'firstmate', task: 'spawn-x' }]
  await clock.advance(5_000)
  await flush()
  const id = idFor('Ship the spawn todo', new Set())
  expect(bridge.answers).toEqual([{ request: 'r1', answer: { id } }])
  const when = stamp(new Date(2026, 9, 26, 10, 58, 5).getTime())
  expect(sections(fs[BOUND] ?? '').updates).toContain(`[UPDATE] ${when}\nShip the spawn todo <!-- id:${id} -->`)
  expect(fs[BOUND]).toContain(`- [ ] Ship the spawn todo <!-- id:${id} -->`)
  expect(logsOf(fs[BOUND])).toContain(`- ${TICK} | firstmate | update | id:${id} Ship the spawn todo | - | spawn-x, by firstmate: Ship the spawn todo`)
  expect(logsOf(fs[BOUND]).filter(line => / \| (captain|unknown) \| /.test(line))).toEqual([])
  // A request is answered once: the next ticks write nothing more.
  const written = fs[BOUND]
  await clock.advance(5_000)
  await flush()
  expect(bridge.answers).toHaveLength(1)
  expect(fs[BOUND]).toBe(written)
})

test('a queued update whose text an item already has answers that item\'s id and adds no second item', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Ship the spawn todo <!-- id:ab12cd3 -->'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  bridge.pending = [{ request: 'r1', text: 'Ship the spawn todo', by: 'crew-7', task: 'spawn-x' }]
  await clock.advance(5_000)
  await flush()
  expect(bridge.answers).toEqual([{ request: 'r1', answer: { id: 'ab12cd3' } }])
  expect(bare(fs[BOUND]).match(/^- \[ \] Ship the spawn todo$/gm)).toHaveLength(1)
  expect(logsOf(fs[BOUND]).at(-1)).toBe(`- ${TICK} | firstmate | update | id:ab12cd3 Ship the spawn todo | - | spawn-x, by crew-7: Ship the spawn todo`)
})

test('a queued update that would make no todo item is answered with why and writes nothing', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  const before = fs[BOUND]
  bridge.pending = [{ request: 'r1', text: 'Project: dotfiles', by: 'firstmate', task: 'spawn-x' }]
  await clock.advance(5_000)
  await flush()
  expect(bridge.answers).toEqual([{ request: 'r1', answer: { error: 'the update makes no todo item' } }])
  expect(fs[BOUND]).toBe(before)
})

test('a bound interactive session asks the bridge for pending updates for its own notes file on each refresh', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle'), [PYTHON]: '', [BRIDGE]: '' }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  await clock.advance(5_000)
  await flush()
  expect(bridge.argv.filter(call => call[1] === 'pending')).toEqual([[BRIDGE, 'pending', BOUND]])
})

test('an item linked by id keeps its link and its bridge status when the captain edits its text', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Review this pr <!-- id:ab12cd3 -->\n- [ ] Write the docs <!-- id:ef45gh6 -->'), [PYTHON]: '', [BRIDGE]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  bridge.links = { 'id:ab12cd3': { status: 'in-progress', task: 'pr-review', id: 'ab12cd3' } }
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(fs[BOUND]).toContain('- [~] Review this pr <!-- id:ab12cd3 -->')

  // The captain rewrites the item and sets it back to todo: the same report leaves it there, and Laya is still not asked.
  fs[BOUND] = (fs[BOUND] ?? '').replace('- [~] Review this pr <!-- id:ab12cd3 -->', '- [ ] Review the PR again, with diagrams <!-- id:ab12cd3 -->')
  laya.asks.length = 0
  await complete($, 'Reviewed the PR again with diagrams; started the docs.')
  await flush()
  expect(fs[BOUND]).toContain('- [ ] Review the PR again, with diagrams <!-- id:ab12cd3 -->')
  expect(laya.asks.flatMap(ask => ask.statuses).map(status => status.text)).not.toContain('Review the PR again, with diagrams')

  bridge.links = { 'id:ab12cd3': { status: 'done', task: 'pr-review', id: 'ab12cd3', by: 'crew-7' } }
  await complete($, 'Nothing.')
  await flush()
  expect(fs[BOUND]).toContain('- [x] Review the PR again, with diagrams <!-- id:ab12cd3 -->')
  expect(logsOf(fs[BOUND])).toContain(`- ${UTC} | unknown | status | id:ab12cd3 Review the PR again, with diagrams | in-progress -> todo`)
  expect(logsOf(fs[BOUND]).at(-1)).toBe(`- ${UTC} | firstmate | status | id:ab12cd3 Review the PR again, with diagrams | todo -> done | pr-review, by crew-7, replaced a hand-set status`)
})

test('an objective line edited after it got its id stays linked to its item: no second item, and the item keeps its text', async ($, on) => {
  const fs: Fs = { [BOUND]: CAPTAIN_NOTES, [PYTHON]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  const line = tag('I want a todo list kept by the plugin')
  expect(fs[BOUND]).toContain(`\n${line}\n`)
  expect(fs[BOUND]).toContain(`- [ ] ${line}`)

  fs[BOUND] = (fs[BOUND] ?? '').replace(`\n${line}\n`, `\n${line.replace('kept by the plugin', 'kept and shown by the plugin')}\n`)
  await run($, 'update Ship the bridge')
  await flush()
  expect(bare(fs[BOUND])).not.toContain('- [ ] I want a todo list kept and shown by the plugin')
  expect(fs[BOUND]).toContain(`- [ ] ${line}`)
  expect(bare(fs[BOUND]).match(/^- \[ \] /gm)).toHaveLength(4)
})

test('without the bridge file the plugin runs no bridge, and still logs a todo change made outside it as an unknown writer', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle'), [PYTHON]: '' }
  const store: Record<string, unknown> = { ...SESSION_BOUND }
  const { clock } = engine(on, fs, store)
  fakeLaya({ 'add a ctrl+q toggle': { label: 'started', p: 0.9 } })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  await complete($, 'Started on the ctrl+q toggle.')
  await run($, 'update Ship the bridge')
  await flush()
  fs[BOUND] = (fs[BOUND] ?? '').replace('- [ ] Ship the bridge', '- [~] Ship the bridge')
  await clock.advance(5_000)
  await flush()
  expect(bare(fs[BOUND])).toContain('- [~] Add a ctrl+q toggle')
  expect(bridge.calls).toEqual([])
  expect(logsOf(fs[BOUND]).at(-1)).toBe(`- ${TICK} | unknown | status | ${cell('Ship the bridge')} | todo -> in-progress`)
})

test('the refresh tick binds no carried notes file to a new session id while there is no bridge', async ($, on) => {
  const fs: Fs = {}
  const session = { id: SESSION }
  const store: Record<string, unknown> = {}
  const { clock } = engine(on, fs, store, undefined, undefined, session)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await run($, 'init Plan')
  await $.session.end({ reason: 'clear', sessionId: SESSION, resume: { id: SESSION } })
  session.id = NEXT_ID
  await clock.advance(5_000)
  await flush()
  expect(store[`session:${NEXT_ID}`]).toBeUndefined()
  expect(fs[NOW]).not.toContain(NEXT_ID)
})

// The fake label model names an item by its first three words.
function fakeLabels() {
  model.answer = prompt => `"${(prompt.split('Item: ')[1] ?? '').split(' ').slice(0, 3).join(' ')}."`
}

test('a new item gets a short label from the model once, written beside its whole text and shown in the todo command and the context', async ($, on) => {
  const sent = submitting(on)
  const fs: Fs = { [BOUND]: CAPTAIN_NOTES, [PYTHON]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  fakeLabels()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(bare(fs[BOUND])).toContain(
    '# Todo\n\n- [ ] **I want a**: I want a todo list kept by the plugin\n- [ ] **ongoing: being worked**: ongoing: being worked on\n- [ ] **I want to**: I want to see it live in the sidepanel.\n\n# Important',
  )
  expect(model.asks).toHaveLength(3)

  expect((await run($, 'todo')).text).toBe('In the notes file:\n1  [ ] I want a\n2  [ ] ongoing: being worked\n3  [ ] I want to')
  await run($, 'todo 1 in-progress')
  expect(bare(fs[BOUND])).toContain('- [~] **I want a**: I want a todo list kept by the plugin')

  await submit($, 'next')
  expect(sent.at(-1)?.context?.[0]).toContain('- [~] I want a: I want a todo list kept by the plugin')

  // Labels are kept: later runs ask the model nothing.
  await run($, 'todo sync')
  await complete($, 'Nothing yet.')
  await flush()
  expect(model.asks).toHaveLength(3)
})

test('an item already in the list without a label gets one once; a label written by hand is kept', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [x] Fix the flicker in the pane\n- [ ] **Mine**: Rename the pane'), [PYTHON]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  fakeLabels()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(bare(fs[BOUND])).toContain('- [x] **Fix the flicker**: Fix the flicker in the pane\n- [ ] **Mine**: Rename the pane')
  expect(model.asks.filter(prompt => prompt.includes('Rename the pane'))).toHaveLength(0)
})

test('without a label from the model an item shows its text cut short, the whole text stays in the file, one toast says why, and it is not asked again', async ($, on) => {
  const long = `Ship the todo labels ${'and keep every word of the long line '.repeat(5)}to the end`
  const fs: Fs = { [BOUND]: CAPTAIN_NOTES.replace('## Updates\n\n', `## Updates\n\n[Update] 2026-10-17-01\n${long}\n\n`), [PYTHON]: '' }
  const { ui } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(bare(fs[BOUND])).toContain(`\n- [ ] ${long}\n`)
  const asked = model.asks.length
  expect(asked).toBeGreaterThan(0)
  expect(ui.toasts.filter(text => text.includes('no label from haiku'))).toHaveLength(1)

  const label = (await run($, 'todo')).text?.split('\n').find(line => line.includes('Ship the todo labels')) ?? ''
  expect(label).toMatch(/^\d+  \[ \] Ship the todo labels/)
  expect(label.endsWith('…')).toBe(true)

  await run($, 'todo sync')
  expect(model.asks).toHaveLength(asked)
})

test('a model reply that is not a short label leaves the item unlabeled', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('- [ ] Write the docs'), [PYTHON]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  model.answer = () => 'Here is a label you could use for this item, I think'
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(bare(fs[BOUND])).toContain('- [ ] Write the docs\n')
})

test('an item cut at 120 characters before the text was kept whole is not added again from its whole line', async ($, on) => {
  const long = `Keep the whole text ${'of a very long update line '.repeat(6)}to the end`
  const cut = `${long.slice(0, 119).trimEnd()}…`
  const notes = CAPTAIN_NOTES.replace('## Updates\n\n', `## Updates\n\n[Update] 2026-10-17-01\n${long}\n\n`)
  const fs: Fs = { [BOUND]: notes.replace('# Important', `# Todo\n\n- [ ] **Old label**: ${cut}\n\n# Important`), [PYTHON]: '' }
  const store = { ...SESSION_BOUND, [`todo:${BOUND}`]: { seen: [cut.toLowerCase()], ai: { [cut.toLowerCase()]: 'todo' }, pins: [] } }
  engine(on, fs, store)
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  expect(fs[BOUND]?.split('Keep the whole text').length).toBe(3)
  expect(bare(fs[BOUND])).toContain(`- [ ] **Old label**: ${cut}`)
})

// Every host call the plugin makes reaches one of the engine's hooks; each hook notes the time it ran.
function marking(on: On, marks: number[]): On {
  return ((event: string, ...rest: unknown[]) => {
    const hook = rest.pop() as (...args: unknown[]) => unknown
    // A process.spawn hook must stay an async generator; the editor's spawn is not part of the todo run.
    if (event === 'process.spawn') return (on as (...args: unknown[]) => unknown)(event, ...rest, hook)
    return (on as (...args: unknown[]) => unknown)(event, ...rest, (...args: unknown[]) => {
      marks.push(performance.now())
      return hook(...args)
    })
  }) as On
}

// The engine unloads the plugin when its hooks worker answers no heartbeat for 5000 ms while a dispatch waits on it; the todo
// run after a turn holds the worker between two host calls, so the longest such stretch is what a press during it waits on.
test('the todo run after a turn over 100 items and a long reply never holds the hooks worker for a second between host calls', { timeoutMs: 30_000 }, async ($, on) => {
  const syllables = ['ba', 'ce', 'di', 'fo', 'gu', 'ha', 'ke', 'li', 'mo', 'nu', 'pa', 're', 'si', 'to', 'vu', 'wa', 'ze', 'ji', 'qo', 'xu']
  const word = (n: number) => [Math.floor(n / 400) % 20, Math.floor(n / 20) % 20, n % 20].map(i => syllables[i]).join('')
  const shared = Array.from({ length: 40 }, (_, i) => word(7000 + i))
  const texts = Array.from({ length: 100 }, (_, i) =>
    [0, 1, 2, 3].map(j => word(i * 4 + j)).concat(Array.from({ length: 10 }, (_, j) => shared[(i + j * 3) % shared.length] ?? '')).join(' '),
  )
  const answer = Array.from({ length: 150 }, (_, s) => `The ${texts[s % texts.length]?.split(' ').slice(0, 12).join(' ')} part is under way.`).join(' ')
  const fs: Fs = { [BOUND]: setTodoFile(texts.map(text => `- [ ] ${text}`).join('\n')), [PYTHON]: '' }
  const marks: number[] = []
  engine(marking(on, marks), fs, { ...SESSION_BOUND })
  laya.answer = ask => ({ lines: {}, statuses: Object.fromEntries(ask.statuses.map(status => [status.id, verdict({ label: 'started', p: 0.9 })])) })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  marks.length = 0
  await complete($, answer)
  for (let i = 0; i < 20 && !fs[BOUND]?.includes(`- [~] ${texts[99]}`); i++) await flush()
  expect(bare(fs[BOUND])).toContain(`- [~] ${texts[99]}`)
  const held = Math.max(...marks.slice(1).map((at, i) => at - (marks[i] ?? at)))
  expect(held).toBeLessThan(1000)
})

const SENTRY = 'Investigate the Sentry production alert'

// Audit 2026-10-29, sections 3.1 and 3.5: Laya, leaning "started" with rejected at 0.05, declined the Sentry item on one
// refusal cue in Claude's reply, firstmate never heard of it, and the captain's four clicks reached firstmate as "(captain)".
test('the Sentry decline: a refusal word leaves the item, so does Laya however sure of a refusal or a finish; the captain changes reach firstmate as the captain', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile(`- [ ] ${SENTRY}`), [PYTHON]: '', [BRIDGE]: '' }
  engine(on, fs, { ...SESSION_BOUND })
  let probs = { 'not-mentioned': 0.25, started: 0.6, finished: 0.1, rejected: 0.05 }
  laya.answer = ask => ({ lines: {}, statuses: Object.fromEntries(ask.statuses.map(status => [status.id, { label: 'started', p: probs.started, probs }])), predictMs: 1 })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  const seeded = bridge.notified.length
  for (const reply of ['The Sentry alert was skipped this turn.', "I won't touch the Sentry alert now.", 'The Sentry alert is not something I can open without a login.']) {
    await complete($, reply)
    await flush()
    expect(bare(fs[BOUND])).toContain(`- [ ] ${SENTRY}`)
  }
  expect(bridge.notified.slice(seeded)).toEqual([])
  expect(logsOf(fs[BOUND])).toEqual([])

  // Laya itself sure of a refusal: still not declined. Only the captain or firstmate declines.
  probs = { 'not-mentioned': 0, started: 0.03, finished: 0.02, rejected: 0.95 }
  laya.answer = ask => ({ lines: {}, statuses: Object.fromEntries(ask.statuses.map(status => [status.id, { label: 'rejected', p: 0.95, probs }])), predictMs: 1 })
  await complete($, 'The Sentry alert is not ours; I dropped it.')
  await flush()
  expect(bare(fs[BOUND])).toContain(`- [ ] ${SENTRY}`)
  expect(bridge.notified.slice(seeded)).toEqual([])

  // Laya sure of a finish does not close it: only a linked task that is done does.
  probs = { 'not-mentioned': 0, started: 0.03, finished: 0.95, rejected: 0.02 }
  laya.answer = ask => ({ lines: {}, statuses: Object.fromEntries(ask.statuses.map(status => [status.id, { label: 'finished', p: 0.95, probs }])), predictMs: 1 })
  await complete($, 'The Sentry alert is fixed.')
  await flush()
  const id = idFor(SENTRY, new Set())
  expect(bare(fs[BOUND])).toContain(`- [ ] ${SENTRY}`)
  expect(bridge.notified.slice(seeded)).toEqual([])
  expect(logsOf(fs[BOUND])).toEqual([])

  // The captain's own changes, each sent and logged as theirs.
  for (const to of ['in-progress', 'done', 'declined', 'todo']) await run($, `todo 1 ${to}`)
  await flush()
  expect(bridge.notified.slice(-4)).toEqual(
    ['todo -> in-progress', 'in-progress -> done', 'done -> declined', 'declined -> todo'].map(change => `${SENTRY}: ${change} (captain) [id:${id}]\n`),
  )
  expect(logsOf(fs[BOUND]).map(row => row.split(' | ')[1])).toEqual(['captain', 'captain', 'captain', 'captain'])
})

test('an objective, update or status from a command the captain did not type is logged as an unknown writer', async ($, on) => {
  const fs: Fs = { [BOUND]: setTodoFile('') }
  engine(on, fs, { ...SESSION_BOUND })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  await $.command.run({ command: 'notes-keeping', args: 'update From a script', origin: { kind: 'sdk' }, presentation: { isFullscreen: true, columns: 200 } })
  await flush()
  expect(logsOf(fs[BOUND])[0]).toBe(`- ${UTC} | unknown | update | - | - | From a script`)
  await $.command.run({ command: 'notes-keeping', args: 'todo 2 declined', origin: { kind: 'sdk' }, presentation: { isFullscreen: true, columns: 200 } })
  expect(logsOf(fs[BOUND]).at(-1)).toBe(`- ${UTC} | unknown | status | ${cell('From a script')} | todo -> declined`)
})

test('the # Logs section stays out of Claude\'s context and Laya\'s input; every prompt says where it is', async ($, on) => {
  const sent = submitting(on)
  const row = `- ${UTC} | captain | status | id:ab12cd3 Ship the logs tab | todo -> done`
  const fs: Fs = { [BOUND]: `${setTodoFile('- [ ] Ship the logs tab <!-- id:ab12cd3 -->')}\n# Logs\n\n${row}\n- Write the release notes for the logs\n`, [PYTHON]: '' }
  engine(on, fs, { ...SESSION_BOUND }, undefined, { text: 'Earlier prompt' })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  await complete($, 'Shipped the logs tab.')
  await flush()
  const asked = laya.asks.flatMap(ask => [...ask.lines.map(line => line.text), ...ask.statuses.map(status => status.text), ask.answer])
  expect(asked.join('\n')).not.toContain('release notes')
  expect(bare(fs[BOUND])).not.toContain('- [ ] Write the release notes')
  await submit($, 'first')
  await submit($, 'second')
  expect(sent[0]?.context?.[0]).toContain('# Todo')
  for (const one of sent) {
    expect(one.context?.[0]).not.toContain(row)
    expect(one.context?.[0]).toContain(`Action log: the # Logs section of ${BOUND} holds who (human or AI agent)`)
  }
})

test('the first log rows a notes file gets bring its rows from todo-changes.log along, which is left as it was', async ($, on) => {
  const name = BOUND.split('/').pop() ?? ''
  const legacy = [
    `2026-10-25-17-35 ${name} | Review this pr | todo -> in-progress | laya started 1.00`,
    '2026-10-25-17-36 other.md | Something else | todo -> done | laya finished 0.97',
    '',
  ].join('\n')
  const fs: Fs = { [BOUND]: setTodoFile('- [~] Review this pr'), [LOG]: legacy }
  engine(on, fs, { ...SESSION_BOUND })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  await run($, 'update Ship the logs')
  await flush()
  const then = new Date(2026, 9, 25, 17, 35).toISOString().replace(/\.\d{3}Z$/, 'Z')
  expect(logsOf(fs[BOUND])).toEqual([
    `- ${then} | laya | status | ${cell('Review this pr')} | todo -> in-progress | started 1.00 (posterior), from todo-changes.log`,
    `- ${UTC} | captain | update | - | - | Ship the logs`,
    `- ${UTC} | plugin | added | ${cell('Ship the logs')} | none -> todo`,
  ])
  expect(fs[LOG]).toBe(legacy)
})

test('only the objectives and updates make todo items: lines in # Important, # Chat or # Logs never do, and a hand edit there is no todo change', async ($, on) => {
  const row = `- ${UTC} | captain | update | - | - | to-do: from the logs`
  const fs: Fs = {
    [BOUND]: setTodoFile('- [ ] Add a ctrl+q toggle').replace('# Important\n', '# Important\n\nto-do: from important\n').replace('# Chat\n', '# Chat\n\nto-do: from the chat\n') + `\n# Logs\n\n${row}\n`,
    [PYTHON]: '',
    [BRIDGE]: '',
  }
  const { clock } = engine(on, fs, { ...SESSION_BOUND })
  fakeLaya()
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  await complete($, 'Nothing changed.')
  await flush()
  expect(laya.asks.flatMap(ask => ask.lines.map(line => line.text)).filter(text => text.includes('from'))).toEqual([])
  expect(items(sections(fs[BOUND] ?? '').todo).filter(item => /from|typed/.test(item.text))).toEqual([])
  const notified = bridge.notified.length
  const rows = logsOf(fs[BOUND])
  fs[BOUND] = (fs[BOUND] ?? '').replace('to-do: from important', 'to-do: from important\nto-do: typed in important').concat('- to-do: typed in the logs\n')
  await clock.advance(5_000)
  await flush()
  expect(bridge.notified.length).toBe(notified)
  expect(logsOf(fs[BOUND]).slice(0, rows.length)).toEqual(rows)
  expect(items(sections(fs[BOUND] ?? '').todo).filter(item => /from|typed/.test(item.text))).toEqual([])
})

test('a click in the notes pane while the prompt holds the keyboard hands the keyboard to the pane', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  const { ui } = engine(on, fs, { ...SESSION_BOUND }, () => 'Question one')
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await flush()
  await run($, 'reply one')
  await run($, 'reply two')
  await run($, 'show')
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  // The person clicks the prompt: it takes the keyboard back from the pane.
  ui.panes.set('notes-keeping', { isFocused: false })
  const opens = ui.opened.length
  await pane.press({ key: 'remove:0' })
  await flush()
  expect((await pane.find({ key: 'reply:0' }))?.props).toMatchObject({ value: 'two' })
  expect(ui.opened.slice(opens)).toEqual([{ id: 'notes-keeping', focus: true }])
  expect(ui.panes.get('notes-keeping')?.isFocused).toBe(true)
  // A press while the pane already holds the keyboard opens nothing again.
  await pane.press({ key: 'remove:0' })
  await flush()
  expect(ui.opened.slice(opens)).toEqual([{ id: 'notes-keeping', focus: true }])
  await pane.unmount()
})

// One block of an assistant reply as the transcript draws it, in the row `requestId`.
function reply(requestId: string, text: string, isFirstOfReply = true) {
  return { plugin: 'notes-keeping', component: 'AssistantMessage', requestId, surface: 'terminal', props: { text, isFirstOfReply } } as const
}

test('marked assistant text keeps source lines and nested indentation at wide and narrow widths', async ($, on) => {
  const note = ' <!-- note:k3x9 row:row-1 at:0 -->'
  const fs: Fs = { [BOUND]: `# Objectives\n\nPlan\n\n## Updates\n\n# Important\n\n# Chat\n\n[AI_AGENT] Waiting item${note}\n[USER] Keep watching\n` }
  engine(on, fs, { [`session:${SESSION}`]: BOUND })
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  const source = ['Work remains:', '- First item', '  - Nested detail', '  - Waiting item', 'Next step.'].join('\n')

  // Wide mirrors a closed side pane; narrow mirrors an open one.
  for (const columns of [160, 48]) {
    const row = await $.ui.mount({ ...reply('row-1', source), viewport: { columns, rows: 40 } })
    expect((await row.findAll({ type: 'Markdown' })).map(part => part.props.text)).toEqual([
      'Work remains:\n- First item\n  - Nested detail',
      'Next step.',
    ])
    expect((await row.find({ key: 'note-line:3' }))?.props.marginLeft).toBe(2)
    expect((await row.find({ type: 'Text', text: 'Waiting item' }))?.props.color).toBe('magenta')
    await row.unmount()
  }
})

// The row as the terminal lays it out: a column stacks its children, a row joins them, Markdown drops the
// blank lines around its text.
function screen(node: unknown): string {
  if (typeof node === 'string') return node
  const { type, props = {}, children = [] } = node as { type: string; props?: Record<string, unknown>; children?: unknown[] }
  if (type === 'Markdown') return String(props.text).replace(/^\n+|\n+$/g, '')
  if (children.length === 0) return String(props.label ?? '')
  const text = children.map(screen).join(type === 'Box' && props.flexDirection === 'column' ? '\n' : '')
  return ' '.repeat(Number(props.marginLeft ?? 0)) + text
}

test('a noted multi-line selection keeps its exact text: one run per line, no added space, line breaks kept', async ($, on) => {
  const note = ' <!-- note:k3x9 row:row-1 at:0 -->'
  const fs: Fs = { [BOUND]: `# Objectives\n\nPlan\n\n## Updates\n\n# Important\n\n# Chat\n\n[AI_AGENT] line of my_var here.\n- second item${note}\n[USER] Check this\n` }
  engine(on, fs, { [`session:${SESSION}`]: BOUND })
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  const source = ['Intro.', '', 'First line of my_var here.', '- second item', '', 'Outro.'].join('\n')

  const row = await $.ui.mount(reply('row-1', source))
  const drawn = await row.drawn()
  const body = (drawn as unknown as { children: unknown[] }).children[1]
  expect(screen(body).replace(/^ +$/gm, '')).toBe(source)
  // A noted line is one Button, so the engine wraps it as one run of text.
  expect((await row.findAll({ type: 'Button' })).map(button => button.text)).toEqual(['First line of my_var here.', '- second item'])
  expect((await row.findAll({ type: 'Text', text: /my_var|second item/ })).filter(text => text.props.color === 'magenta').map(text => text.text)).toEqual([
    'line of my_var here.',
    'second item',
  ])
  await row.unmount()
})

test('with many notes on one reply, every one, multi-line included, is drawn red or listed, and a click opens it', async ($, on) => {
  const source = [
    'Check the [config] file first.',
    'Then restart it.',
    '',
    'The quick brown fox jumps.',
    '',
    'Run this:',
    '```sh',
    'make all',
    '```',
    'and wait.',
  ].join('\n')
  const noted: [id: string, at: number, agent: string][] = [
    ['aaaa', 0, 'the [config] file first.\nThen restart'],
    ['bbbb', 0, 'brown fox'],
    ['cccc', 1, 'brown fox'],
    ['dddd', 0, 'quick brown'],
    ['eeee', 0, 'this:\nmake all\nand wait'],
  ]
  const chat = noted.map(([id, at, agent]) => `[AI_AGENT] ${agent} <!-- note:${id} row:row-1 at:${at} -->\n[USER] on ${id}`).join('\n\n')
  const fs: Fs = { [BOUND]: `# Objectives\n\nPlan\n\n## Updates\n\n# Important\n\n# Chat\n\n${chat}\n` }
  engine(on, fs, { [`session:${SESSION}`]: BOUND })
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()

  const row = await $.ui.mount(reply('row-1', source))
  const buttons = await row.findAll({ type: 'Button' })
  const opens = buttons.map(button => String(button.key).split(':')[1])
  expect([...new Set(opens)].sort()).toEqual(['aaaa', 'bbbb', 'cccc', 'dddd', 'eeee'])
  const red = (await row.findAll({ type: 'Text' })).filter(text => text.props.color === 'magenta').map(text => text.text)
  expect(red).toEqual(['the [config] file first.', 'Then restart', 'quick', 'brown fox', 'this:', 'and wait'])
  // A line opens its first note; each other note on it has its own button below.
  const also = buttons.filter(button => String(button.key).startsWith('also:'))
  expect(also.map(button => button.text)).toEqual(['also: brown fox', 'also: brown fox'])
  await row.press({ key: String(also[1]?.key) })
  await row.unmount()
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: '[USER] on cccc' })).toBeDefined()
  await pane.unmount()
})

test('marked assistant text passes intact multiline markdown to the renderer', async ($, on) => {
  const note = ' <!-- note:k3x9 row:row-1 at:0 -->'
  const fs: Fs = { [BOUND]: `# Objectives\n\nPlan\n\n## Updates\n\n# Important\n\n# Chat\n\n[AI_AGENT] Highlight me${note}\n[USER] Check this\n` }
  engine(on, fs, { [`session:${SESSION}`]: BOUND })
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  const markdown = '- First item\n- Second item\n\n| Name | Value |\n| --- | --- |\n| One | 1 |'
  const row = await $.ui.mount(reply('row-1', `Highlight me\n${markdown}`))
  const rendered = await row.findAll({ type: 'Markdown' })
  expect(rendered.map(part => part.props.text)).toContain(markdown)
  await row.unmount()
})

test('marked assistant text preserves spaces beside the selected text', async ($, on) => {
  const note = ' <!-- note:k3x9 row:row-1 at:0 -->'
  const fs: Fs = { [BOUND]: `# Objectives\n\nPlan\n\n## Updates\n\n# Important\n\n# Chat\n\n[AI_AGENT] brown fox${note}\n[USER] Keep watching\n` }
  engine(on, fs, { [`session:${SESSION}`]: BOUND })
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()

  const row = await $.ui.mount(reply('row-1', 'The quick brown fox jumps.'))
  expect((await row.findAll({ type: 'Button' })).map(button => button.text)).toEqual(['The quick brown fox jumps.'])
  await row.unmount()
})

test('a reply to text selected in an assistant row marks that text as a link in the row, queued and once sent; a click opens the note', async ($, on) => {
  const fs: Fs = { [BOUND]: '# Objectives\n\nPlan\n\n## Updates\n\n# Important\n\n# Chat\n' }
  let selection: string | undefined
  const sent = submitting(on)
  const { clock, ui } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => selection)
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  const source = 'The quick **brown** fox jumps.'

  // No note yet: the engine draws the row.
  const before = await $.ui.mount(reply('row-1', source))
  expect(await before.find({ type: 'Markdown' })).toBeUndefined()

  selection = 'brown fox'
  await clock.advance(1200)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await menu.press({ key: 'reply-open' })
  await menu.input({ key: 'reply', text: 'Too slow' })
  await menu.unmount()
  selection = undefined

  // The row already on screen redraws as soon as the note is added.
  expect((await before.find({ type: 'Text', text: 'brown fox' }))?.props.color).toBe('magenta')
  await before.unmount()

  const queued = await $.ui.mount(reply('row-1', source))
  expect((await queued.find({ type: 'Text', text: 'brown fox' }))?.props.color).toBe('magenta')
  const noteKey = (await queued.findAll({ type: 'Button' })).find(button => button.key?.startsWith('note:'))?.key ?? ''
  const id = noteKey.split(':')[1]
  // The drawing replaces the engine's, gutter included: the reply's bullet on its first block, two blanks on the others.
  expect(await queued.find({ type: 'Text', text: '⏺ ' })).toBeDefined()
  await queued.press({ key: noteKey })
  const queuedNote = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  expect((await queuedNote.find({ key: 'note:reply' }))?.props).toMatchObject({ value: 'Too slow', submitLabel: 'update note' })
  await queuedNote.input({ key: 'note:reply', text: 'Much too slow' })
  expect(ui.toasts.at(-1)).toBe('Queued note updated.')
  await queuedNote.unmount()
  await queued.unmount()
  const later = await $.ui.mount(reply('row-1', source, false))
  expect(await later.find({ type: 'Text', text: '⏺ ' })).toBeUndefined()
  expect(await later.find({ type: 'Text', text: '  ' })).toBeDefined()
  await later.unmount()
  // Another row holding the same text is not the one selected.
  const other = await $.ui.mount(reply('row-2', source))
  expect(await other.find({ type: 'Markdown' })).toBeUndefined()
  await other.unmount()

  await submit($, 'carry on')
  expect(sent.at(-1)?.text).toBe('[AI_AGENT] brown fox\n[USER] Much too slow\n\ncarry on')
  expect(sections(fs[BOUND] ?? '').chat).toBe(`[AI_AGENT] brown fox <!-- note:${id} row:row-1 at:0 -->\n[USER] Much too slow\n\n[USER] carry on`)

  const row = await $.ui.mount(reply('row-1', source))
  expect((await row.find({ type: 'Text', text: 'brown fox' }))?.props.color).toBe('magenta')
  await row.press({ key: noteKey })
  expect(ui.opened.at(-1)).toEqual({ id: 'notes-keeping', focus: true })
  await row.unmount()
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: '[AI_AGENT] brown fox' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: '[USER] Much too slow' })).toBeDefined()
  expect(await pane.find({ key: 'note:reply' })).toBeUndefined()
  expect((await pane.find({ key: 'view:back' }))?.props).toMatchObject({ hotkey: 'b' })
  await pane.press({ key: 'view:back' })
  expect(await pane.find({ type: 'Text', text: 'Queued replies (0)' })).toBeDefined()
  expect(await pane.find({ key: 'view:back' })).toBeUndefined()
  await pane.unmount()
})

test('a resumed session marks the rows its notes file anchors as soon as it starts, before anything else reads the file', async ($, on) => {
  const note = ' <!-- note:k3x9 row:row-1 at:0 -->'
  const fs: Fs = { [BOUND]: `# Objectives\n\nPlan\n\n## Updates\n\n# Important\n\n# Chat\n\n[AI_AGENT] brown fox${note}\n[USER] Too slow\n` }
  engine(on, fs, { [`session:${SESSION}`]: BOUND })
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await flush()
  const row = await $.ui.mount(reply('row-1', 'The quick brown fox jumps.'))
  expect((await row.find({ type: 'Text', text: 'brown fox' }))?.props.color).toBe('magenta')
  expect(await row.find({ key: 'note:k3x9:1' })).toBeDefined()
  await row.unmount()
})

test('a reply moved into the prompt with s keeps its anchor in # Chat', async ($, on) => {
  const fs: Fs = { [BOUND]: '# Objectives\n\nPlan\n\n## Updates\n\n# Important\n\n# Chat\n' }
  engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => 'brown fox')
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'reply Too slow')
  await run($, 'show')
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  await pane.press({ key: 'send' })
  await pane.unmount()
  expect(sections(fs[BOUND] ?? '').chat).toBe(`[AI_AGENT] brown fox${anchor('row-1', 1)}\n[USER] Too slow`)
})

test('a command missing what it needs says so and writes nothing: reply with no selection or no text, important with neither, note with no text', async ($, on) => {
  let selection: string | undefined
  const fs: Fs = {}
  const { git } = engine(on, fs, {}, () => selection)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  expect((await run($, 'reply too slow')).text).toBe('Select the text to reply to first.')
  expect((await run($, 'important')).text).toBe('Nothing to keep: give text or select some first.')
  expect((await run($, 'note')).text).toBe('Usage: /notes-keeping note <text>')
  selection = 'Agent says merge?'
  expect((await run($, 'reply')).text).toBe('Usage: /notes-keeping reply <your reply>')
  expect(fs).toEqual({})
  expect(commits(git)).toEqual([])
  expect((await run($, 'replies')).text).toBeUndefined()
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: 'Queued replies (0)' })).toBeDefined()
  await pane.unmount()
})

test('history with no other notes says so; a pick that matches none says so and attaches nothing; past 20 notes the rest are counted', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  engine(on, fs, { ...SESSION_BOUND })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  expect((await run($, 'history')).text).toBe('No earlier notes.')
  for (let day = 1; day <= 22; day++) fs[`${DIR}/2026-09-${String(day).padStart(2, '0')}-09-00-firstmate-${String(day).padStart(8, '0')}.md`] = `# Objectives\n\nPlan ${day}\n`
  const list = (await run($, 'history')).text?.split('\n') ?? []
  expect(list[0]).toBe(' 1. 2026-09-22 09:00  firstmate  00000022  Plan 22')
  expect(list[19]).toBe('20. 2026-09-03 09:00  firstmate  00000003  Plan 3')
  expect(list[20]).toBe('(2 older not listed)')
  await flush()
  const before = fs[BOUND]
  expect((await run($, 'history 23')).text).toBe('No earlier notes match "23".')
  expect((await run($, 'history nope')).text).toBe('No earlier notes match "nope".')
  expect(fs[BOUND]).toBe(before)
})

test('send with a prompt box that refuses the fill keeps every reply queued and says so', async ($, on) => {
  const fs: Fs = { [BOUND]: NOTES }
  const { ui } = engine(on, fs, { [`session:${SESSION}`]: BOUND }, () => 'Question one')
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'reply one')
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  ui.isFillable = false
  await pane.press({ key: 'send' })
  expect(ui.toasts).toContain('The prompt box cannot take the replies now; they stay queued.')
  expect((await pane.find({ key: 'reply:0' }))?.props).toMatchObject({ value: 'one' })
  expect(await pane.find({ type: 'Text', text: 'Queued replies (1)' })).toBeDefined()
  expect(sections(fs[BOUND] ?? '').chat).not.toContain('Question one')
  await pane.unmount()
})

const PREVIOUS: Previous[] = [
  { id: 'n7', at: new Date(2026, 9, 24, 9).getTime(), title: 'export half done', open: 12, kept: 5, waiting: 0 },
  { id: '2026-10-20-09-00-firstmate-aaaaaaaa', at: new Date(2026, 9, 20, 9).getTime(), title: 'import guide', open: 3, kept: 0, waiting: 0 },
]
const START = { cwd: ROOT, surface: 'terminal', isInteractive: true } as const

async function bandText($: Engine): Promise<string> {
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const text = JSON.stringify(await band.findAll({ type: 'Text' }))
  await band.unmount()
  return text
}

test('in tmux the conversation is named on its pane, also after /clear; a run without a screen names nothing', async ($, on) => {
  shell.vars = { TMUX_PANE: '%7' }
  const session = { id: SESSION }
  const { clock, git } = engine(on, {}, {}, undefined, undefined, session)
  const named = () => git.calls.filter(argv => argv[0] === 'tmux')
  await $.session.start({ ...START, isInteractive: false })
  await clock.advance(1200)
  expect(named()).toEqual([])
  await $.session.start(START)
  await clock.advance(5000)
  expect(named()).toEqual([['tmux', 'set-option', '-p', '-t', '%7', '@notes-keeping-session', SESSION]])
  await $.session.end({ sessionId: SESSION, reason: 'clear', resume: { id: SESSION } })
  session.id = NEXT_ID
  await clock.advance(1200)
  expect(named().at(-1)?.at(-1)).toBe(NEXT_ID)
  expect(named()).toHaveLength(2)
})

test('a new conversation shows the previous notes of its directory until the first message', async ($, on) => {
  const sent = submitting(on)
  const { clock, previous } = engine(on, {})
  engineDraws(on)
  previous.notes = PREVIOUS
  previous.more = true
  await $.session.start(START)
  await clock.advance(1200)

  const text = await bandText($)
  for (const shown of ['Previous notes in firstmate', 'Sat 24 Oct', 'export half done', '12 open · 5 kept', 'Tue 20 Oct', 'import guide', '3 open', 'load 1', 'show older notes']) expect(text).toContain(shown)
  expect(text).not.toContain('0 kept')
  expect(previous.calls).toEqual([['notes', 'list', '--json', '--session', SESSION]])

  await $.prompt.submit({ text: 'meta', wait: false, isMeta: true, origin: { kind: 'composer' } })
  expect(await bandText($)).toContain('Previous notes')
  await submit($, 'load 1')
  await submit($, 'next')
  const [meta, first, second] = sent.map(row => row.context?.join('\n') ?? '')
  expect(meta).not.toContain('export half done')
  expect(first).toMatch(new RegExp(`1 .*export half done.*n7`))
  expect(first).toMatch(new RegExp(`notes-keeping' notes load ID --session ${SESSION}`))
  expect(first).toContain('Only if the user asks')
  expect(second).not.toContain('export half done')
  await clock.advance(1200)
  expect(await bandText($)).not.toContain('Previous notes')
  expect(previous.calls).toHaveLength(1)
})

test('the previous notes are offered again after /clear, for the new conversation', async ($, on) => {
  const session = { id: SESSION }
  submitting(on)
  const { clock, previous } = engine(on, {}, {}, undefined, undefined, session)
  engineDraws(on)
  previous.notes = PREVIOUS
  await $.session.start(START)
  await clock.advance(1200)
  await submit($, 'work')

  await $.session.end({ reason: 'clear', sessionId: SESSION, resume: { id: SESSION } })
  session.id = NEXT_ID
  await clock.advance(1200)
  expect(previous.calls.at(-1)).toEqual(['notes', 'list', '--json', '--session', NEXT_ID])
  expect(await bandText($)).toContain('export half done')

  // Another conversation takes this one's place: it is not a new one.
  await $.session.end({ reason: 'resume', sessionId: NEXT_ID, resume: { id: NEXT_ID } })
  await clock.advance(1200)
  expect(await bandText($)).not.toContain('export half done')
  expect(previous.calls).toHaveLength(2)
})

test('a resumed conversation and one with nobody at the prompt look for no previous notes', async ($, on) => {
  const head = { text: 'an earlier message' }
  const { clock, previous } = engine(on, {}, {}, undefined, head)
  previous.notes = PREVIOUS
  await $.session.start(START)
  await clock.advance(1200)
  head.text = ''
  await $.session.start({ ...START, isInteractive: false })
  await clock.advance(1200)
  expect(previous.calls).toEqual([])
})

test('NOTES_KEEPING_OFFER=off, which firstmate sets for the agents it starts, hides the previous notes', async ($, on) => {
  shell.vars = { NOTES_KEEPING_OFFER: 'off' }
  const { clock, previous } = engine(on, {})
  previous.notes = PREVIOUS
  await $.session.start(START)
  await clock.advance(1200)
  expect(previous.calls).toEqual([])
})

test('no previous notes draw nothing and tell the agent nothing; a failed look is told once', async ($, on) => {
  const session = { id: SESSION }
  const sent = submitting(on)
  const { clock, previous, ui } = engine(on, {}, {}, undefined, undefined, session)
  engineDraws(on)
  await $.session.start(START)
  await clock.advance(1200)
  expect(await bandText($)).not.toContain('Previous notes')
  await submit($, 'one')
  expect(sent[0]?.context?.join('\n') ?? '').not.toContain('notes load')

  previous.error = 'notes-keeping: database is locked'
  await $.session.end({ reason: 'clear', sessionId: SESSION, resume: { id: SESSION } })
  session.id = NEXT_ID
  await clock.advance(3000)
  expect(ui.toasts.filter(text => text.includes('database is locked'))).toHaveLength(1)
  expect(previous.calls).toHaveLength(2)
})

const LISTS = { [`${DIR}/.lists/lists.sqlite`]: 'a database' }

test('each message carries what others changed in the todo list, once', async ($, on) => {
  const sent = submitting(on)
  const { previous, held } = engine(on, { ...LISTS })
  held.todos.push({ id: 'abc1234', title: 'Write the guide', detail: null, state: 'done', reason: null })
  await submit($, 'one')
  await submit($, 'nothing changed')
  await $.prompt.submit({ text: 'meta', wait: false, isMeta: true, origin: { kind: 'composer' } })
  // A turn Claude Code starts by itself must not take the notes that wait for the user's next message.
  await $.prompt.submit({ text: 'a task ended', wait: false, origin: { kind: 'task-notification' } })
  expect(previous.calls).toEqual(Array(2).fill(['context', '--changes', '--json', '--session', SESSION]))
  const [one, quiet, meta] = sent.map(row => row.context?.join('\n') ?? '')
  expect(one).toContain('abc1234  done  Write the guide')
  expect([quiet, meta]).toEqual(['', ''])
})

test('without a todo store no message starts a process; a failed read is told and the message still goes', async ($, on) => {
  const fs: Fs = {}
  const sent = submitting(on)
  const { previous, ui } = engine(on, fs)
  await submit($, 'one')
  expect(previous.calls).toEqual([])
  Object.assign(fs, LISTS)
  previous.error = 'notes-keeping: database is locked'
  await submit($, 'two')
  expect(sent.map(row => row.text)).toEqual(['one', 'two'])
  expect(ui.toasts.filter(text => text.includes('database is locked'))).toHaveLength(1)
})

test('an agent may not act as the human in a notes-keeping command, nor open the todo store past it', async ($, on) => {
  engine(on, {})
  on('tool.call', () => ({ result: {} }))
  const denied = async (command: string) => JSON.stringify(await $.tool.call({ tool: 'Bash', command })).includes('deny')
  for (const command of [
    'notes-keeping todo set abc1234 done --as human',
    "'/opt/nk/bin/notes-keeping' todo add --title 'a; b' --as=human",
    `echo '{"kind":"objective","actor":"captain"}' | notes-keeping engine`,
    `sqlite3 ${DIR}/.lists/lists.sqlite 'DELETE FROM todos'`,
  ]) expect([command, await denied(command)]).toEqual([command, true])
  for (const command of [
    'notes-keeping todo set abc1234 done --as agent:pi',
    'notes-keeping todo add --title "Ask a human"',
    'grep -rn "as human" docs',
  ]) expect([command, await denied(command)]).toEqual([command, false])
})

test('the panel lists the waiting notes and the kept texts of the store; remove takes one out, u puts it back', async ($, on) => {
  const { held, ui, clock } = engine(on, { ...LISTS, [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND })
  engineDraws(on)
  held.open = 12
  held.notes.push({ id: 1, quote: 'CSV', text: 'or JSON?', row: null, at: null, session: SESSION, isGone: false })
  held.kept.push({ id: 1, text: 'Deploys run from main only.', isGone: false })
  await $.session.start(START)
  expect(ui.status.at(-1)).toBe('notes: 12 open · 1 reply queued, sent with your next message. Ctrl+q: edit, remove, send')
  await run($, 'replies')
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  expect((await pane.find({ key: 'reply:0' }))?.props).toMatchObject({ value: 'or JSON?' })
  expect(await pane.find({ type: 'Text', text: 'Deploys run from main only.' })).toBeDefined()
  // What the notes file already holds stays readable.
  expect(await pane.find({ type: 'Text', text: '[USER] agreed X' })).toBeDefined()
  expect(await pane.find({ key: 'undo' })).toBeUndefined()

  await pane.press({ key: 'drop:1' })
  expect(await pane.find({ type: 'Text', text: 'Deploys run from main only.' })).toBeUndefined()
  expect((await pane.find({ key: 'undo' }))?.props.hotkey).toBe('u')
  await pane.press({ key: 'undo' })
  expect(await pane.find({ type: 'Text', text: 'Deploys run from main only.' })).toBeDefined()

  await pane.press({ key: 'remove:0' })
  expect(ui.status.at(-1)).toBe('notes: 12 open')
  await pane.press({ key: 'undo' })
  await pane.input({ key: 'reply:0', text: 'JSON please' })
  expect(held.notes[0]).toMatchObject({ text: 'JSON please', isGone: false })

  // One added from elsewhere shows while the view is open.
  held.notes.push({ id: 2, quote: 'from tmux', text: 'why?', row: null, at: null, session: SESSION, isGone: false })
  await clock.advance(5_000)
  expect((await pane.find({ key: 'reply:1' }))?.props).toMatchObject({ value: 'why?' })

  // Or as soon as the command opens the panel.
  held.kept.push({ id: 2, text: 'also from tmux', isGone: false })
  await run($, 'replies')
  expect(await pane.find({ type: 'Text', text: 'also from tmux' })).toBeDefined()
  await pane.unmount()
})

test('a waiting note of the store goes out in the text of the next message, from the terminal or the phone', async ($, on) => {
  const sent = submitting(on)
  const { held } = engine(on, { ...LISTS })
  const note = (id: number) => ({ id, quote: 'CSV', text: 'or JSON?', row: null, at: null, session: SESSION, isGone: false })
  held.notes.push(note(1))
  await $.prompt.submit({ text: 'a task ended', wait: false, origin: { kind: 'task-notification' } })
  await submit($, 'one')
  held.notes.push(note(2))
  await $.prompt.submit({ text: 'two', wait: false, origin: { kind: 'bridge' } })
  await submit($, 'three')
  const quoted = '[AI_AGENT] CSV\n[USER] or JSON?\n\n'
  expect(sent.map(row => row.text)).toEqual(['a task ended', `${quoted}one`, `${quoted}two`, 'three'])
})

test('a bullet of a reply can be noted and kept', async ($, on) => {
  const { held, ui } = engine(on, {}, {}, () => '- use CSV')
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'reply -1 from me')
  await run($, 'important')
  expect(held.notes).toMatchObject([{ quote: '- use CSV', text: '-1 from me' }])
  expect(held.kept).toMatchObject([{ text: '- use CSV' }])
  expect(ui.toasts).toEqual([])
})

test('replies the prompt box refuses still go out with the next message when the store cannot take them back', async ($, on) => {
  const sent = submitting(on)
  const { previous, ui } = engine(on, { [BOUND]: NOTES }, { [`session:${SESSION}`]: BOUND }, () => 'Question one')
  engineDraws(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: false })
  await run($, 'reply one')
  ui.isFillable = false
  previous.error = 'notes-keeping: database is locked'
  previous.refused = 'restore'
  const pane = await $.ui.mount({ ...NOTES_PANE, surface: 'terminal' })
  await pane.press({ key: 'send' })
  await pane.unmount()
  await submit($, 'go')
  expect(sent.at(-1)?.text).toBe('[AI_AGENT] Question one\n[USER] one\n\ngo')
})

test('when the store refuses, a reply still goes out with the next message and a text to keep stays selected', async ($, on) => {
  let selection = 'Question one'
  const sent = submitting(on)
  const { previous, ui, clock } = engine(on, {}, {}, () => selection)
  engineDraws(on)
  await $.session.start(START)
  previous.error = 'notes-keeping: database is locked'
  await run($, 'reply my words')
  expect(ui.toasts.at(-1)).toBe('The reply is queued, but only until this session ends: database is locked')
  await submit($, 'go')
  expect(sent.at(-1)?.text).toBe('[AI_AGENT] Question one\n[USER] my words\n\ngo')

  await clock.advance(1200)
  selection = 'Keep this'
  await clock.advance(1200)
  const menu = await $.ui.mount({ ...SELECT_PANE, surface: 'terminal' })
  await menu.press({ key: 'keep' })
  expect(ui.toasts.at(-1)).toBe('Not kept: database is locked')
  expect(await menu.find({ key: 'keep' })).toBeDefined()
  await menu.unmount()
})
