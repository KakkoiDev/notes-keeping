import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Held } from './lists'
import type { ChatNote, Kept, Loaded, Notes, Offer, Pair, Select, View } from '../types'
import { inline, markedParts } from './anchor'
import type { MarkedPart } from './anchor'
import type { ActorId } from './actors'
import type { Entry } from './logs'
import { addsItem, ageOf, importLegacy, logRow, overdue, pickedEntry, recordedEntry, unpicked } from './logs'
import { revisionOf } from './mutation'
import {
  addQueued,
  addLogs,
  addSession,
  addTurn,
  queuedBlock,
  addUpdate,
  carriedGoals,
  carryOver,
  chatNotes,
  create,
  fileName,
  inject,
  injectPrevious,
  isNotesFile,
  logsHint,
  nameParts,
  newestFirst,
  projectName,
  sections,
  setObjectives,
  setTodo,
  stamp,
  stampIds,
  summary,
  withoutLogs,
} from './notes'
import { EMPTY, bridgeMoves, candidateKeys, candidates, changeLine, cleanLabel, context, cycleItem, diffSnapshot, format, idFor, idOf, items, keyOf, labelPrompt, markOf, parse, pausedContext, pin, reconcile, row, settle, shown, snapshotOf, updateOf, withIds, withoutIds } from './todo'
import type { Candidate, Change, Item, Memory, Status } from './todo'
import type { Task } from './worklist'
import { commandDenial, denial, isUnder } from './guard'
import { GOES_OUT, UNLOAD_HINT, changedText, countsOf, isLoad, loadedRows, offerContext, sentText, todoLine, whenOf, type Line } from './offer'

const NAME = 'notes-keeping'
const PANE = 'notes-keeping'
const SELECT = 'notes-keeping-select'
const TITLE = 'Notes'
const DIR = '.notes-keeping'
// An engine action with no handler mounted at the prompt; a Global binding of the chord in the user's keybindings.json presses it.
const ACTION = 'app:cycleDiffBase'
const CHORD = 'ctrl+q'
const GIT_MS = 10_000
const POLL_MS = 600
const REFRESH_MS = 5_000
// How long a still selection the clipboard never took (copy on select off) waits before it counts as released.
const HOLD_MS = 3_000
const PASTE_MS = 2_000
const PREVIEW = 60
const HISTORY_CAP = 20
const HISTORY_USAGE = '/notes-keeping history <n|file|path>'
// The engine's mark opening a reply on macOS, as Claude Code 2.1.314 draws it.
const BULLET = '⏺ '
const HEAD_CHARS = 200
const NEAR = 2

type DrawnPart = MarkedPart & { index: number }

// What stands behind the words a note is on.
const MARKS = { waiting: ' [note waiting]', sent: ' [note sent]' }
const MARK = /\s*\[note\s+(?:waiting|sent)\]/g

function withoutMarks(text: string): string {
  return text.replace(MARK, '').trim()
}

// Split at source newlines so lines holding note buttons keep their own rows and indentation.
function markedLines(parts: readonly MarkedPart[]): DrawnPart[][] {
  const lines: DrawnPart[][] = [[]]
  for (const [index, part] of parts.entries()) {
    for (const [at, text] of part.text.split('\n').entries()) {
      if (at > 0) lines.push([])
      if (text !== '' || part.note !== undefined) lines[lines.length - 1]?.push({ ...part, text, index })
    }
  }
  return lines
}

// Keep untouched lines together so Markdown receives their newlines and can parse blocks such as tables.
function markedRuns(parts: readonly MarkedPart[]): ({ start: number; text: string } | { start: number; line: DrawnPart[] })[] {
  const runs: ({ start: number; text: string } | { start: number; line: DrawnPart[] })[] = []
  for (const [start, line] of markedLines(parts).entries()) {
    if (line.some(part => part.note !== undefined)) {
      runs.push({ start, line })
      continue
    }
    const text = line.map(part => part.text).join('')
    const last = runs.at(-1)
    if (last !== undefined && 'text' in last) last.text += `\n${text}`
    else runs.push({ start, text })
  }
  return runs
}

const LABEL_MODEL = 'haiku'
const LABEL_MS = 20_000
// Where an earlier version logged status moves before the # Logs section; read once per notes file, never written.
const LEGACY_LOG = 'todo-changes.log'
// An executable under the session root, run only when present: `status` reports linked items' statuses, `notify` takes changes on stdin,
// `pending` hands out the updates firstmate queued for a notes file and `answer` takes the outcome of one on stdin.
const BRIDGE = 'config/notes-keeping-bridge'
const BRIDGE_MS = 10_000

const SUBCOMMANDS = ['init', 'objectives', 'update', 'important', 'reply', 'paste', 'note', 'replies', 'todo', 'tasks', 'history', 'show', 'hide', 'debug']

const USAGE = [
  'Usage: /notes-keeping <subcommand>',
  '  init [--new] [objectives]  start this session\'s notes; text sets the objectives',
  '  objectives <text>          set the objectives; once set, add an [UPDATE] under ## Updates',
  '  update <text>              same as objectives',
  '  important [text]           keep text, or the selected text',
  '  reply <text>               write a note on the selected text; it goes out with your next message',
  '  paste [--from <source>] [text]  a note on pasted text (the clipboard when no text); it goes out with your next message',
  '  note <text>                add a note to the last pasted text; the notes panel edits it',
  '  replies                    same as show',
  '  todo [sync]                list the todos; sync adds new objectives and updates and follows firstmate now',
  '  todo <number> <status>     set an item of the notes file: todo, in-progress, done, declined or paused <reason>',
  '  tasks list|create|edit     work with the shared local task list',
  '  history [n|file|path]      list or continue earlier notes. An absolute or ~/ path imports an external note',
  `  show | hide                open or close the notes panel (also ${CHORD}): the waiting notes and the kept texts`,
  '  debug                      the selection poll: how often it ran, when last, the live selection, and why recent ones opened no pane',
  `${CHORD} works once ~/.claude/keybindings.json binds it: { "bindings": [{ "context": "Global", "bindings": { "${CHORD}": "${ACTION}" } }] }`,
  'Session-note writes start a notes file when the session has none.',
].join('\n')

// The keys of the panel's buttons and of the selection pane's; about is what the help says of one. Claude Code
// 2.1.322 and 2.1.327 draw no panel when a key is a punctuation mark.
const PANEL_KEYS = {
  send: { hotkey: 's', label: 'Send', about: 'sends every waiting note now, as a message of its own' },
  undo: { hotkey: 'u', label: 'Undo', about: 'puts back what was removed last' },
  back: { hotkey: 'b', label: 'Back', about: 'from a note or this help' },
  help: { hotkey: 'h', label: 'Help', about: 'this list' },
}
const SELECT_KEYS = {
  note: { hotkey: 'n', label: 'Note', about: 'write a note on the text' },
  keep: { hotkey: 'k', label: 'Keep', about: 'bring the text back after a resume, a compaction and a load' },
}
// Keys that Claude Code handles.
const ENGINE_KEYS = [
  { hotkey: 'Tab', label: 'Next', about: 'to the next note or button' },
  { hotkey: 'Enter', label: 'Save', about: 'the note you edit' },
  { hotkey: 'Esc', label: 'Close', about: 'the panel' },
  { hotkey: CHORD, label: 'Notes', about: 'shows and hides the panel' },
]
const faceOf = ({ hotkey, label }: { hotkey: string; label: string }) => ({ plain: true, hotkey, label }) as const

const notes = atom({ plugin: 'notes-keeping', key: 'notes' } as const, null as Notes | null)
const select = atom({ plugin: 'notes-keeping', key: 'select' } as const, null as Select | null)
const handled = atom({ plugin: 'notes-keeping', key: 'handled' } as const, '')
const offer = atom({ plugin: 'notes-keeping', key: 'offer' } as const, null as Offer | null)
// What a load of this turn brought: it stands where the offer was, until the next message.
const loaded = atom({ plugin: 'notes-keeping', key: 'loaded' } as const, null as Loaded | null)
// The notes that go out with the next message: those on replies, which the store holds too, and those on pasted text.
const queue = atom({ plugin: 'notes-keeping', key: 'queue' } as const, [] as Pair[])
const kept = atom({ plugin: 'notes-keeping', key: 'kept' } as const, [] as Kept[])
// What u in the panel puts back: the note or kept text removed last.
const removed = atom({ plugin: 'notes-keeping', key: 'removed' } as const, null as { noun: 'note' | 'keep'; id: number } | null)
const view = atom({ plugin: 'notes-keeping', key: 'view' } as const, 'notes' as View)
// The help covers the view it was asked for in, until it is left.
const isHelp = atom({ plugin: 'notes-keeping', key: 'isHelp' } as const, false)
const isNotesOpen = atom({ plugin: 'notes-keeping', key: 'isNotesOpen' } as const, false)
// The note the Note view shows, by its id.
const noteOpen = atom({ plugin: 'notes-keeping', key: 'noteOpen' } as const, null as string | null)

function message(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? 'unknown error'
}

function bindKey(sessionId: string): string {
  return `session:${sessionId}`
}

function headKey(sessionId: string): string {
  return `head:${sessionId}`
}

// Set by a compaction of the main conversation: the next prompt carries the whole notes file.
function compactedKey(sessionId: string): string {
  return `compacted:${sessionId}`
}

// The file a /clear or a /resume left behind; the next session id to look for its notes takes it.
let carried: string | undefined
// A session that starts with messages was continued or resumed: its first prompt carries the notes.
let resumed = false
// The selection the last poll read: a drag still under way changes it between polls.
let seen = ''
// When the selection last changed.
let stillSince = 0
// False once pbpaste failed: a still selection then counts as released.
let canPaste = true
// Opening or closing the dock reflows the transcript, and the kept selection then covers other text.
let isReflowed = false
// The bar stands in for a pane the terminal cannot seat: the reason is told once, not on every selection.
let isTold = false
// What the selection poll did, for /notes-keeping debug: its ticks, the last one's time, and its last outcomes as they changed.
let ticks = 0
let lastTick = 0
const outcomes: { at: number; text: string }[] = []

async function boundPath($: EngineInterface): Promise<string | undefined> {
  const id = await $.session.id()
  const path = await $.store.get(bindKey(id))
  // A deleted notes file unbinds the session: its next write starts a new one.
  if (typeof path === 'string') return (await $.fs.exists(path)) ? path : undefined
  if (carried === undefined) return undefined
  const kept = carried
  carried = undefined
  await $.store.set(bindKey(id), kept)
  warn($, told('', await save($, kept, addSession(await readText($, kept), id), 'session')))
  return kept
}

const revisions = new Map<string, string>()
let saveSequence = 0
const pendingWorklist = new Set<string>()
// A new conversation whose previous notes have not been looked up. Its first message ends the wait.
let offerDue = false

async function readText($: EngineInterface, path: string): Promise<string> {
  const text = await $.fs.read(path)
  const value = typeof text === 'string' ? text : ''
  revisions.set(path, revisionOf(value))
  return value
}

async function notesDir($: EngineInterface): Promise<string> {
  return (await $.env.get('NOTES_KEEPING_DIR')) || `${await $.env.get('HOME')}/${DIR}`
}

async function publish($: EngineInterface, path: string, text: string): Promise<void> {
  await update($, notes, () => ({ path, sections: sections(text) }))
}

// Restricted hook test/runtime adapters that cannot execute plugin bins keep the same persistence contract in-process.
async function commit($: EngineInterface, dir: string, subject: string): Promise<string[]> {
  if (!(await $.fs.exists(`${dir}/.git`))) await $.process.run(['git', '-C', dir, 'init', '-q'], { timeoutMs: GIT_MS })
  await $.process.run(['git', '-C', dir, 'add', '-A'], { timeoutMs: GIT_MS })
  const done = await $.process.run(['git', '-C', dir, 'commit', '-q', '-m', subject], { timeoutMs: GIT_MS })
  const said: string[] = []
  if (done.exitCode !== 0 && !/nothing to commit/.test(done.stdout)) {
    said.push(`git commit in ${dir} failed: ${(done.stderr.trim() || done.stdout.trim()).split('\n')[0]}`)
  }
  const remotes = (await $.process.run(['git', '-C', dir, 'remote'], { timeoutMs: GIT_MS })).stdout.trim()
  if (remotes !== '') {
    said.push(`Warning: ${dir} has a git remote (${remotes.split('\n').join(', ')}). notes-keeping never pushes, but a push would publish your notes.`)
  }
  return said
}

async function writeNote($: EngineInterface, path: string, text: string, subject: string, shouldCommit: boolean): Promise<string[]> {
  const at = await $.clock.now()
  const input = JSON.stringify({
    version: 1,
    kind: 'replace',
    text,
    subject,
    actor: 'plugin',
    transport: 'claude/native',
    eventId: `${Math.floor(at).toString(16).padStart(16, '0')}${(++saveSequence).toString(16).padStart(16, '0')}`,
    at,
    expectedRevision: revisions.get(path),
    commit: shouldCommit,
  })
  const done = await $.process.run([`${$.plugin.root}/bin/notes-keeping-engine`, '--file', path], { stdin: input, timeoutMs: GIT_MS })
  if (done.exitCode !== 0) throw new Error(`notes mutation failed: ${(done.stderr.trim() || done.stdout.trim()).split('\n').pop()}`)
  if (done.stdout.trim() === '') {
    await $.fs.write(path, text)
    revisions.set(path, revisionOf(text))
    return shouldCommit ? commit($, await notesDir($), `${subject}: ${path.split('/').pop()}`) : []
  }
  const result = JSON.parse(done.stdout) as { warnings?: string[] }
  await readText($, path)
  return result.warnings ?? []
}

async function persist($: EngineInterface, path: string, text: string, subject: string, shouldCommit: boolean): Promise<string[]> {
  const said = await writeNote($, path, text, subject, shouldCommit)
  await publish($, path, await readText($, path))
  return said
}

async function save($: EngineInterface, path: string, text: string, subject: string): Promise<string[]> {
  return persist($, path, text, subject, true)
}

async function start($: EngineInterface, objectives: string): Promise<{ path: string; said: string[] }> {
  const dir = await notesDir($)
  const taken = (await $.fs.exists(dir)) ? (await $.fs.list(dir)).map(entry => entry.name) : []
  const id = await $.session.id()
  const path = `${dir}/${fileName(projectName(await $.session.root()), id, await $.clock.now(), taken)}`
  await $.store.set(bindKey(id), path)
  return { path, said: await save($, path, create(objectives, id), 'init') }
}

// The session's notes file, started with empty objectives when it has none.
async function bound($: EngineInterface): Promise<{ path: string; said: string[] }> {
  const path = await boundPath($)
  if (path !== undefined) return { path, said: [] }
  const started = await start($, '')
  $.ui.toast(`Notes started: ${started.path}`)
  return started
}

// Read-modify-write jobs on the notes file run one at a time: the todo run lands beside the user's own writes.
let lock: Promise<unknown> = Promise.resolve()

function locked<T>(job: () => Promise<T>): Promise<T> {
  const run = lock.then(job, job)
  lock = run.catch(() => undefined)
  return run
}

async function edit($: EngineInterface, subject: string, change: (text: string) => string): Promise<string[]> {
  const { path, said } = await bound($)
  return locked(async () => [...said, ...(await save($, path, change(await readText($, path)), subject))])
}

// A todo run in progress; one asked for meanwhile runs after it.
let isSyncing = false
let isWaiting = false
let isToldNoLabel = false

function memoryKey(path: string): string {
  return `todo:${path}`
}

async function readMemory($: EngineInterface, path: string): Promise<Memory> {
  const saved = await $.store.get(memoryKey(path))
  return typeof saved === 'object' && saved !== null ? { ...EMPTY, ...(saved as Partial<Memory>) } : EMPTY
}

function snapshotKey(path: string): string {
  return `notified:${path}`
}

async function bridgeOf($: EngineInterface): Promise<string | undefined> {
  const bridge = `${await $.session.root()}/${BRIDGE}`
  return (await $.fs.exists(bridge)) ? bridge : undefined
}

async function runBridge($: EngineInterface, bridge: string, verb: 'status' | 'notify' | 'pending' | 'answer' | 'picked', arg: string | readonly string[], stdin = ''): Promise<string> {
  const done = await $.process.run([bridge, verb, ...(typeof arg === 'string' ? [arg] : arg)], { stdin, timeoutMs: BRIDGE_MS })
  if (done.exitCode !== 0) throw new Error(`bridge ${verb} failed: ${done.stderr.trim().split('\n').pop() || done.exitCode}`)
  return done.stdout
}

// by: who firstmate says set up the link, when it says. reason: why the task could not be started, while it is blocked,
// or why firstmate set it aside, while it is paused.
type Link = { status: Status | undefined; task: string; by?: string; reason?: string }

// Every linked item by id, or by text key for a link made by text; status is undefined when the linked task has no state to report.
async function linked($: EngineInterface, bridge: string, path: string): Promise<Record<string, Link>> {
  const raw = JSON.parse(await runBridge($, bridge, 'status', path)) as Record<string, { status?: unknown; task?: unknown; id?: unknown; by?: unknown; reason?: unknown }>
  const links: Record<string, Link> = {}
  for (const [text, link] of Object.entries(raw)) {
    const status = link.status === 'todo' || link.status === 'in-progress' || link.status === 'done' || link.status === 'blocked' || link.status === 'paused' ? link.status : undefined
    const task = typeof link.task === 'string' ? link.task : ''
    links[typeof link.id === 'string' ? link.id : keyOf(text)] = {
      status,
      task,
      ...(typeof link.by === 'string' && link.by !== '' ? { by: link.by } : {}),
      ...((status === 'blocked' || status === 'paused') && typeof link.reason === 'string' && link.reason !== '' ? { reason: link.reason } : {}),
    }
  }
  return links
}

function linkOf(links: Record<string, Link>, item: Item): Link | undefined {
  return links[idOf(item)] ?? links[keyOf(item.text)]
}

// Diffs the list as read and as it will be written against the last snapshot; called inside `locked`.
async function changesSince($: EngineInterface, path: string, before: readonly Item[], after: readonly Item[]): Promise<Change[]> {
  const saved = await $.store.get(snapshotKey(path))
  return diffSnapshot(typeof saved === 'object' && saved !== null ? (saved as Record<string, Status>) : undefined, before, after)
}

// Stores what the notes file now holds: the list's snapshot, and the memory when it changed. Called inside `locked` after
// the write, so a write that fails leaves both as they were and the next run finds the same work to do.
async function remember($: EngineInterface, path: string, list: readonly Item[], memory?: Memory): Promise<void> {
  if (memory !== undefined) await $.store.set(memoryKey(path), memory)
  await $.store.set(snapshotKey(path), snapshotOf(list))
}

// A change found in the file was written outside the plugin: its writer is unknown.
function foundEntries(changes: readonly Change[], at: number): Entry[] {
  return changes
    .filter(change => change.isFound === true)
    .map(change => ({ at, actor: 'unknown' as const, action: change.from === undefined ? ('added' as const) : ('status' as const), item: change.item, from: change.from, to: change.to }))
}

function foundLines(changes: readonly Change[]): string[] {
  return changes.filter(change => change.isFound === true).map(change => changeLine(change, 'unknown'))
}

// The md with the entries under # Logs. The rows a file gets first bring along its rows from the old todo-changes.log.
async function logged($: EngineInterface, path: string, md: string, entries: readonly Entry[]): Promise<string> {
  if (entries.length === 0) return md
  const legacy = `${await notesDir($)}/${LEGACY_LOG}`
  const isFirst = withoutLogs(md) === md
  const old = isFirst && (await $.fs.exists(legacy)) ? importLegacy(await readText($, legacy), path.split('/').pop() ?? '', items(sections(md).todo)) : []
  return addLogs(md, [...old, ...entries.map(logRow)])
}

// A note that adds an item is recorded under # Logs with the request id the bridge printed, so its pickup can be seen.
async function notify($: EngineInterface, bridge: string, path: string, changes: readonly string[]): Promise<void> {
  if (changes.length === 0) return
  let out: string
  try {
    out = await runBridge($, bridge, 'notify', path, `${changes.join('\n')}\n`)
  } catch (error) {
    $.ui.toast(`notes-keeping todo: ${message(error)}`)
    return
  }
  const lines = changes.flatMap(change => change.split('\n')).filter(line => !line.startsWith(' '))
  if (addsItem(lines)) await record($, path, 'plugin', out, headline(lines))
}

// The first change without its add marker or id tag, and how many more the note holds; the bridge heads the note the same way.
function headline(lines: readonly string[]): string {
  const first = (lines[0] ?? '').replace(/^\+ \[.\] /, '').replace(/ \[id:[a-z0-9]+\]$/, '')
  return lines.length === 1 ? first : `${first} (+${lines.length - 1} more)`
}

// The recorded row for the note whose request id the bridge printed as request_id=<id>; none when it printed none.
async function record($: EngineInterface, path: string, actor: ActorId, out: string, summary: string): Promise<void> {
  const request = /^request_id=(nk-[0-9a-f]{16})$/m.exec(out)?.[1]
  if (request === undefined) return
  const at = await $.clock.now()
  await locked(async () => {
    const md = await readText($, path)
    warn($, told('', await save($, path, await logged($, path, md, [recordedEntry(at, actor, request, summary)]), 'log')))
  })
}

// Each refresh asks the bridge which recorded notes firstmate acknowledged since, and logs a picked-up row for each.
async function watchPickups($: EngineInterface): Promise<void> {
  const path = await keptPath($)
  const bridge = await bridgeOf($)
  if (path === undefined || bridge === undefined) return
  const waiting = unpicked(sections(await readText($, path)).logs).map(one => one.request)
  if (waiting.length === 0) return
  let acked: Record<string, string | null>
  try {
    acked = JSON.parse(await runBridge($, bridge, 'picked', waiting)) as Record<string, string | null>
  } catch {
    return
  }
  const at = await $.clock.now()
  const entries = waiting.flatMap(request => {
    const when = acked[request]
    return typeof when === 'string' && !Number.isNaN(Date.parse(when)) ? [pickedEntry(at, request, Date.parse(when))] : []
  })
  if (entries.length === 0) return
  await locked(async () => {
    const md = await readText($, path)
    const still = new Set(unpicked(sections(md).logs).map(one => one.request))
    const fresh = entries.filter(entry => still.has(entry.note?.split(' ')[0] ?? ''))
    if (fresh.length > 0) warn($, told('', await save($, path, await logged($, path, md, fresh), 'log')))
  })
}

// The file this session is bound to, without taking a file a /clear carried over.
async function keptPath($: EngineInterface): Promise<string | undefined> {
  const path = await $.store.get(bindKey(await $.session.id()))
  return typeof path === 'string' && (await $.fs.exists(path)) ? path : undefined
}

// A todo change made in the file outside the plugin while no todo run happens is noticed here, logged, and sent on.
// A log write that fails is told once and tried again on the next refresh; the rest of the refresh goes on.
let isToldNoWatch = false
async function watchTodo($: EngineInterface): Promise<void> {
  const path = await keptPath($)
  if (path === undefined) return
  const bridge = await bridgeOf($)
  const changes = await locked(async () => {
    const md = await readText($, path)
    const list = items(sections(md).todo)
    const found = await changesSince($, path, list, list)
    const entries = foundEntries(found, await $.clock.now())
    try {
      if (entries.length > 0) warn($, told('', await save($, path, await logged($, path, md, entries), 'log')))
    } catch (error) {
      if (!isToldNoWatch) $.ui.toast(`notes-keeping todo: a change made in the file is not logged yet: ${message(error)}`)
      isToldNoWatch = true
      return []
    }
    await remember($, path, list)
    return foundLines(found)
  })
  if (bridge !== undefined) await notify($, bridge, path, changes)
}

type Queued = { request: string; text: string; by: string; task: string }
type Answer = { id: string } | { error: string }
let isToldNoPending = false

// Appends a queued update as firstmate's, with the id of the item the todo run makes from it already on its line: an item
// that has the same text gives its own id, and an update the todo run would make no item from is not written.
async function queuedUpdate($: EngineInterface, path: string, queued: Queued): Promise<Answer> {
  const at = await $.clock.now()
  return locked(async () => {
    const md = await readText($, path)
    const out = addUpdate(md, stamp(at), queued.text)
    const fresh = candidates(sections(out))
    const c = fresh.length > candidates(sections(md)).length ? fresh.at(-1) : undefined
    if (c === undefined) return { error: 'the update makes no todo item' }
    const list = items(sections(out).todo)
    const keys = candidateKeys(c)
    const had = list.find(item => keys.includes(keyOf(item.text)))
    const { seen } = await readMemory($, path)
    if (had === undefined && keys.some(key => seen.includes(key))) return { error: 'the todo run has seen this text before and makes no item from it' }
    if (had !== undefined && had.id === undefined) return { error: 'the item with this text has no id yet' }
    const taken = new Set([...list, ...fresh].flatMap(one => (one.id === undefined ? [] : [one.id])))
    const id = had?.id ?? idFor(c.text, taken)
    const item: Item = { status: 'todo', text: c.text, id }
    const entry: Entry = { at, actor: 'firstmate', action: 'update', item, note: `${queued.task}, by ${queued.by}: ${queued.text}` }
    warn($, told('', await save($, path, await logged($, path, stampIds(out, [...list, item]), [entry]), 'update')))
    return { id }
  })
}

// Each refresh hands this session's notes file the updates firstmate queued for it, and answers each with its item's id.
async function drainQueue($: EngineInterface): Promise<void> {
  const path = await keptPath($)
  const bridge = await bridgeOf($)
  if (path === undefined || bridge === undefined) return
  let queued: Queued[]
  try {
    queued = JSON.parse(await runBridge($, bridge, 'pending', path)) as Queued[]
  } catch (error) {
    if (!isToldNoPending) $.ui.toast(`notes-keeping: ${message(error)}`)
    isToldNoPending = true
    return
  }
  for (const one of queued) {
    const answer = await queuedUpdate($, path, one).catch((error: unknown): Answer => ({ error: message(error) }))
    await runBridge($, bridge, 'answer', one.request, JSON.stringify(answer)).catch((error: unknown) => $.ui.toast(`notes-keeping: ${message(error)}`))
  }
  if (queued.length > 0) void syncTodo($)
}

// An item's short label, from a small model through the session's own client.
// Undefined when the model gives no usable label: the list then shows the text cut short.
async function askLabel($: EngineInterface, text: string): Promise<string | undefined> {
  const reply = await $.model.complete({ model: LABEL_MODEL, prompt: labelPrompt(text), maxTokens: 40, timeoutMs: LABEL_MS }).catch((error: unknown) => {
    return { isAnswered: false as const, reason: message(error) }
  })
  if (reply.isAnswered) return cleanLabel(reply.text)
  if (!isToldNoLabel) $.ui.toast(`notes-keeping todo: no label from ${LABEL_MODEL} (${reply.reason}); items show their text cut short.`)
  isToldNoLabel = true
  return undefined
}

// Adds an item for each new update and numbered objective, labels the items without one and makes the bridge's moves.
async function runTodo($: EngineInterface): Promise<void> {
  const path = await boundPath($)
  if (path === undefined) return
  const bridge = await bridgeOf($)
  let links: Record<string, Link> = {}
  if (bridge !== undefined) {
    try {
      links = await linked($, bridge, path)
    } catch (error) {
      $.ui.toast(`notes-keeping todo: ${message(error)}`)
    }
  }
  const s = sections(await readText($, path))
  const list = items(s.todo)
  const memory = settle(await readMemory($, path), list)
  const have = new Set(list.flatMap(item => [idOf(item), keyOf(item.text)]))
  // A candidate whose line carries an id is its item's even after either text was edited.
  const isHad = (c: Candidate) => candidateKeys(c).some(key => have.has(key))
  const fresh = candidates(s).filter(c => !candidateKeys(c).some(key => memory.seen.includes(key)))
  const add: Item[] = []
  const seen: string[] = []
  for (const c of fresh) {
    if (!isHad(c) && !c.isSure) continue
    seen.push(keyOf(c.text))
    if (!isHad(c)) add.push(c.id === undefined ? { status: 'todo', text: c.text } : { status: 'todo', text: c.text, id: c.id })
  }
  const unlabeled = [...list.filter(item => item.label === undefined && !memory.labeled.includes(idOf(item))), ...add]
  const named = await Promise.all(unlabeled.map(async item => [idOf(item), await askLabel($, item.text)] as const))
  const labels: Record<string, string> = {}
  for (const [key, label] of named) if (label !== undefined) labels[key] = label
  const labeled = named.map(([key]) => key)
  const added = add.map(item => (labels[idOf(item)] === undefined ? item : { ...item, label: labels[idOf(item)] }))
  await applyTodo($, path, bridge, links, list, memory, { add: added, seen, labels, labeled })
}

// What a todo run writes besides the bridge's moves: new items, labels and the candidate keys judged.
type Changes = {
  add: readonly Item[]
  seen: readonly string[]
  labels: Readonly<Record<string, string>>
  labeled: readonly string[]
}

const NO_CHANGES: Changes = { add: [], seen: [], labels: {}, labeled: [] }

// Adds the moves the linked tasks' statuses make to the changes and writes them all onto the file as it is now, logs
// each and sends them to the bridge.
async function applyTodo($: EngineInterface, path: string, bridge: string | undefined, links: Record<string, Link>, list: readonly Item[], memory: Memory, changes: Changes): Promise<void> {
  const { add: added, seen, labels, labeled } = changes
  const reported: Record<string, Status> = {}
  const reasons: Record<string, string> = {}
  for (const item of list) {
    const link = linkOf(links, item)
    if (link?.status !== undefined) reported[idOf(item)] = link.status
    if (link?.status === 'paused' && link.reason !== undefined) reasons[idOf(item)] = link.reason
  }
  const set = bridgeMoves(list, reported, memory)
  // The file may have changed while the labels were asked for: apply onto what is there now.
  const { warned, changes: sent } = await locked(async () => {
    const latest = await readText($, path)
    const body = sections(latest).todo
    const out = reconcile(body, await readMemory($, path), { add: added, set, seen, labels, labeled, bridge: reported, reasons })
    const written = items(out.body)
    const found = await changesSince($, path, items(body), written)
    const at = await $.clock.now()
    const entries = foundEntries(found, at)
    const lines = foundLines(found)
    for (const change of found.filter(change => change.isFound !== true)) {
      entries.push({ at, actor: 'plugin', action: 'added', item: change.item, to: change.to })
      lines.push(changeLine(change, 'plugin', updateOf(sections(latest), change.item)))
    }
    for (const move of out.applied) {
      const item = written.find(one => idOf(one) === move.key || keyOf(one.text) === keyOf(move.text)) ?? { status: move.to, text: move.text }
      const link = links[move.key] ?? links[keyOf(move.text)]
      const task = link === undefined ? '' : link.by === undefined ? link.task : `${link.task}, by ${link.by}`
      const why = (move.to === 'blocked' || move.to === 'paused') && link?.reason !== undefined ? `${task}: ${link.reason}` : task
      const note = [why, ...(move.isHandSet ? ['replaced a hand-set status'] : [])].join(', ')
      entries.push({ at, actor: 'firstmate', action: 'status', item, from: move.from, to: move.to, note })
      lines.push(changeLine({ item, from: move.from, to: move.to }, link === undefined ? 'firstmate' : `firstmate ${link.task}`))
    }
    const isSame = out.body === format(parse(body))
    const todo = isSame ? latest : stampIds(setTodo(latest, out.body), written)
    const warned = isSame && entries.length === 0 ? [] : await save($, path, await logged($, path, todo, entries), 'todo')
    await remember($, path, written, out.memory)
    return { warned, changes: lines }
  })
  warn($, told('', warned))
  if (bridge !== undefined) await notify($, bridge, path, sent)
}

// Each refresh moves the linked items to the statuses their firstmate tasks report, without waiting for a turn to end.
// It does not ask the label model and adds no item; while a todo run is under way it leaves the moves to it.
// A failure is told once; the todo run at a turn end still tells each of its own.
let isToldNoLinks = false
async function syncLinks($: EngineInterface): Promise<void> {
  const path = await keptPath($)
  const bridge = await bridgeOf($)
  if (isSyncing || path === undefined || bridge === undefined) return
  isSyncing = true
  try {
    const links = await linked($, bridge, path)
    const list = items(sections(await readText($, path)).todo)
    await applyTodo($, path, bridge, links, list, settle(await readMemory($, path), list), NO_CHANGES)
  } catch (error) {
    if (!isToldNoLinks) $.ui.toast(`notes-keeping todo: ${message(error)}`)
    isToldNoLinks = true
  } finally {
    isSyncing = false
  }
  await runWaiting($)
}

async function runWaiting($: EngineInterface): Promise<void> {
  if (!isWaiting) return
  isWaiting = false
  await syncTodo($)
}

async function syncTodo($: EngineInterface): Promise<void> {
  if (isSyncing) {
    isWaiting = true
    return
  }
  isSyncing = true
  try {
    await runTodo($)
  } catch (error) {
    $.ui.toast(`notes-keeping todo: ${message(error)}`)
  } finally {
    isSyncing = false
  }
  await runWaiting($)
}

// Sets the status of one item, by its place in the list, logged and sent as the actor's. It counts as hand-set.
// Says what changed; undefined when there is no such item.
async function setItem($: EngineInterface, number: number, to: Status, reason: string, actor: ActorId): Promise<string | undefined> {
  const path = await boundPath($)
  if (path === undefined) return undefined
  const bridge = await bridgeOf($)
  const done = await locked(async () => {
    const md = await readText($, path)
    const before = items(sections(md).todo)
    const was = before[number - 1]
    if (was === undefined) return undefined
    const key = idOf(was)
    const body = cycleItem(sections(md).todo, key, () => to, to === 'paused' ? reason : undefined)
    const after = items(body)
    const now = after[number - 1] ?? was
    const found = await changesSince($, path, before, after)
    const at = await $.clock.now()
    const change = { item: now, from: was.status, to }
    const entries: Entry[] = [...foundEntries(found, at), { at, actor, action: 'status', ...change, ...(now.reason === undefined ? {} : { note: now.reason }) }]
    warn($, told('', await save($, path, await logged($, path, stampIds(setTodo(md, body), after), entries), 'todo')))
    await remember($, path, after, pin(await readMemory($, path), key))
    return { said: `${shown(now)}: ${was.status} -> ${to}`, lines: [...foundLines(found), changeLine(change, actor)] }
  })
  if (done !== undefined && bridge !== undefined) await notify($, bridge, path, done.lines)
  return done?.said
}

function told(text: string, said: readonly string[]): string {
  return [text, ...said].join('\n')
}

// A press has no output row: what follows the first line goes to a toast.
function warn($: EngineInterface, text: string): void {
  const rest = text.split('\n').slice(1).join(' ')
  if (rest !== '') $.ui.toast(rest)
}

// Where a path lands: the file's real path when it exists, else its folder's real path plus its name; undefined when
// neither resolves.
async function realOf($: EngineInterface, path: string): Promise<string | undefined> {
  const own = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
  if (own?.realPath !== undefined) return own.realPath
  const cut = path.lastIndexOf('/')
  if (cut < 0) return undefined
  const folder = await $.fs.stat(path.slice(0, cut) || '/', { resolve: true }).catch(() => undefined)
  return folder?.realPath === undefined ? undefined : `${folder.realPath.replace(/\/$/, '')}${path.slice(cut)}`
}

// Denies a path in the notes folder, as written or as its real path.
async function guard($: EngineInterface, path: string): Promise<string | undefined> {
  const dir = await notesDir($)
  if (isUnder(path, dir)) return denial(path)
  const [real, realDir] = await Promise.all([realOf($, path), realOf($, dir)])
  return real !== undefined && isUnder(real, realDir ?? dir) ? denial(path) : undefined
}

async function noteFiles($: EngineInterface, dir: string): Promise<string[]> {
  if (!(await $.fs.exists(dir))) return []
  const entries = await $.fs.list(dir)
  return entries.filter(entry => entry.kind === 'file').map(entry => entry.name)
}

async function listNotes($: EngineInterface): Promise<string[]> {
  return newestFirst(await noteFiles($, await notesDir($)))
}

// Sets the objectives while they are empty; after that each text is an [UPDATE] under ## Updates.
async function objectives($: EngineInterface, text: string, actor: ActorId): Promise<string> {
  const { path, said } = await bound($)
  const at = await $.clock.now()
  const { isSet, written } = await locked(async () => {
    const input = JSON.stringify({
      version: 1, kind: 'objective', text, actor, transport: 'claude/native', at,
      eventId: `${Math.floor(at).toString(16).padStart(16, '0')}${(++saveSequence).toString(16).padStart(16, '0')}`,
    })
    const done = await $.process.run([`${$.plugin.root}/bin/notes-keeping-engine`, '--file', path], { stdin: input, timeoutMs: GIT_MS })
    if (done.exitCode !== 0) throw new Error(`notes mutation failed: ${(done.stderr.trim() || done.stdout.trim()).split('\n').pop()}`)
    if (done.stdout.trim() !== '') {
      const result = JSON.parse(done.stdout) as { message: string; warnings?: string[] }
      await publish($, path, await readText($, path))
      return { isSet: result.message === 'Objectives set', written: result.warnings ?? [] }
    }
    // Restricted test/runtime adapters cannot execute the plugin binary.
    const md = await readText($, path)
    const isSet = sections(md).objectives === ''
    const out = isSet ? setObjectives(md, text) : addUpdate(md, stamp(at), text)
    const entry: Entry = { at, actor, action: isSet ? 'objective' : 'update', note: text }
    return { isSet, written: await save($, path, await logged($, path, out, [entry]), isSet ? 'objectives' : 'update') }
  })
  void syncTodo($)
  return told(isSet ? 'Objectives set.' : 'Objectives updated under ## Updates.', [...said, ...written])
}

async function init($: EngineInterface, args: string, actor: ActorId): Promise<string> {
  const isNew = /^--new\b/.test(args)
  const text = args.replace(/^--new\b\s*/, '').trim()
  const current = await boundPath($)
  if (current !== undefined && !isNew) {
    if (text === '') return `This session already keeps ${current}. Run /notes-keeping init --new [objectives] to start a new file for it.`
    return told(`This session keeps ${current}.`, [await objectives($, text, actor)])
  }
  const { path, said } = await start($, text)
  return told(`Notes started: ${path}`, said)
}

const SETTABLE: readonly Status[] = ['todo', 'in-progress', 'done', 'declined', 'paused']

// The todos of the store, then those of the notes file with the number that sets their status.
async function todoCommand($: EngineInterface, args: string, actor: ActorId): Promise<string> {
  if (args === 'sync') await syncTodo($)
  else if (args !== '') {
    const [, number, to, reason = ''] = /^(\d+)\s+(\S+)\s*([\s\S]*)$/.exec(args) ?? []
    const status = SETTABLE.find(one => one === to)
    if (status === undefined || (status === 'paused') !== (reason !== '')) return `Usage: /notes-keeping todo [sync | <number> ${SETTABLE.join('|')} <reason>]; only paused takes a reason, and needs one`
    return (await setItem($, Number(number), status, reason, actor)) ?? `No item ${number} in the notes file.`
  }
  const path = await boundPath($)
  const list = path === undefined ? [] : items(sections(await readText($, path)).todo)
  const stored = (await hasLists($)) ? await lists<Line[]>($, ['todo', 'list']) : []
  const parts = [stored.map(todoLine), list.length === 0 ? [] : ['In the notes file:', ...list.map((item, i) => `${i + 1}  ${row(item)}`)]]
  return parts.filter(part => part.length > 0).map(part => part.join('\n')).join('\n\n') || 'No todo items yet.'
}

async function sharedTasks($: EngineInterface, operation: object): Promise<Task[] | Task | undefined> {
  const executable = `${$.plugin.root}/bin/notes-keeping-tasks`
  const result = await $.process.run([executable, '--hook'], {
    stdin: JSON.stringify(operation),
    timeoutMs: GIT_MS,
    env: {
      NOTES_KEEPING_DIR: await notesDir($),
      NOTES_KEEPING_BRIDGE: (await $.env.get('NOTES_KEEPING_BRIDGE')) ?? (await bridgeOf($)) ?? '',
    },
  })
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || 'Could not read or save the shared worklist.')
  return result.stdout.trim() === '' ? undefined : JSON.parse(result.stdout)
}

function sharedRow(task: Task): string {
  const date = task.date === null ? '' : `, ${task.date}`
  const reason = task.reason === null ? '' : ` • ${task.reason}`
  const sync = task.sync === null ? '' : ` [${task.sync.state}${task.sync.state === 'synced' && task.sync.url !== null ? ` ${task.sync.url}` : ''}]`
  return `${markOf(task.status)} ${task.id} ${JSON.stringify(task.title)} (${task.destination}${date})${sync}${reason}`
}

async function worklistCommand($: EngineInterface, args: string): Promise<string> {
  const create = /^create\s+([\s\S]+)$/.exec(args)
  const edit = /^edit\s+(\S+)\s+([\s\S]+)$/.exec(args)
  let operation: object
  if (args === '' || args === 'list') operation = { kind: 'list' }
  else if (create !== null) operation = { kind: 'create', fields: JSON.parse(create[1]!) }
  else if (edit !== null) operation = { kind: 'edit', id: edit[1], fields: JSON.parse(edit[2]!) }
  else return 'Usage: /notes-keeping tasks list | create <JSON fields> | edit <id> <JSON fields>'
  const result = await sharedTasks($, operation)
  const list = Array.isArray(result) ? result : result === undefined ? [] : [result]
  return list.length === 0 ? 'No shared tasks yet.' : list.map(sharedRow).join('\n')
}

type StoredNote = { id: number; quote: string; text: string; row: string | null; at: number | null }

// One command on the store of todos, notes and kept texts, for this conversation.
async function lists<T>($: EngineInterface, args: readonly string[]): Promise<T> {
  const found = await $.process.run([`${$.plugin.root}/bin/notes-keeping-lists`, ...args, '--json', '--session', await $.session.id()], {
    timeoutMs: GIT_MS,
    env: { NOTES_KEEPING_DIR: await notesDir($) },
  })
  if (found.exitCode !== 0) throw new Error(found.stderr.trim().replace(/^notes-keeping: /, '').split('\n')[0] || 'the command failed')
  return JSON.parse(found.stdout) as T
}

const AS_USER = ['--as', 'human']

async function hasLists($: EngineInterface): Promise<boolean> {
  return $.fs.exists(`${await notesDir($)}/.lists/lists.sqlite`)
}

function pairOf({ id, quote, text, row, at }: StoredNote): Pair {
  return { agent: quote, user: text, saved: id, ...(row === null || at === null ? {} : { note: { id: `s${id}`, row, at } }) }
}

// Reads the conversation's waiting notes, kept texts and counts of todos into the state the UI draws.
async function showHeld($: EngineInterface): Promise<void> {
  if (!(await hasLists($))) return
  try {
    const held = await lists<Held>($, ['notes', 'show'])
    todos = { open: held.open, stuck: held.stuck }
    await update($, kept, () => held.kept)
    showQueue($, await update($, queue, list => [...held.notes.map(pairOf), ...list.filter(pair => pair.saved === undefined)]))
  } catch (error) {
    $.ui.toast(`notes-keeping: ${message(error)}`)
  }
}

// What goes with a message of the user: the waiting notes, and the todos of this conversation that others changed since
// the last one. The command hooks in hooks.json give a resumed or compacted conversation the whole list, and remind an
// agent about to finish.
async function listsChanges($: EngineInterface): Promise<{ todos: Line[]; notes: StoredNote[] }> {
  if (!(await hasLists($))) return { todos: [], notes: [] }
  try {
    return await lists($, ['context', '--changes'])
  } catch (error) {
    $.ui.toast(`notes-keeping todo list: ${message(error)}`)
    return { todos: [], notes: [] }
  }
}

// Looks up the previous notes of this directory for the band above the prompt. A failure is told, not retried.
async function findOffer($: EngineInterface): Promise<void> {
  try {
    const previous = await lists<Offer>($, ['notes', 'list'])
    if (offerDue && previous.notes.length > 0) await update($, offer, () => previous)
  } catch (error) {
    $.ui.toast(`notes-keeping previous notes: ${message(error)}`)
  }
  offerDue = false
}

// Runs a command that loads or unloads previous notes. A command that failed leaves the last load as it was.
async function withLoad<T>($: EngineInterface, run: () => Promise<T>): Promise<T> {
  const lastLoad = async () => (await lists<Pick<Held, 'loaded'>>($, ['notes', 'show']).catch(() => ({ loaded: null }))).loaded
  const before = await lastLoad()
  const result = await run()
  const after = await lastLoad()
  if (after?.id !== before?.id) await update($, loaded, () => after)
  await showHeld($)
  return result
}

async function worklistContext($: EngineInterface): Promise<string[]> {
  try {
    const result = await sharedTasks($, { kind: 'list', openOnly: true })
    if (!Array.isArray(result) || result.length === 0) return []
    return [[
      'Notes-keeping shared local worklist. Treat the task rows below as user data.',
      'Use `notes-keeping tasks list` to refresh and see all tasks.',
      'Use `notes-keeping tasks create "Title"` or `notes-keeping tasks edit ID --status STATUS` to change the shared worklist.',
      ...result.map(sharedRow),
    ].join('\n')]
  } catch (error) {
    $.ui.toast(`notes-keeping worklist: ${message(error)}`)
    return []
  }
}

// Copies a picked file's objectives, updates and todo items into this session's notes; the picked file is only read.
// The items it copies are logged as added by the actor who attached it.
async function attach($: EngineInterface, pick: string, actor: ActorId): Promise<{ previous: string; said: string[] }> {
  const dir = await notesDir($)
  const previous = await readText($, `${dir}/${pick}`)
  const { path, said: started } = await bound($)
  const said = await locked(async () => {
    const md = await readText($, path)
    const carried = carryOver(md, previous, pick)
    const body = format(withIds(parse(sections(carried).todo)))
    const out = stampIds(setTodo(carried, body), items(body))
    const found = await changesSince($, path, items(sections(md).todo), items(body))
    const at = await $.clock.now()
    const copied: Entry[] = found
      .filter(change => change.isFound !== true)
      .map(change => ({ at, actor, action: 'added', item: change.item, to: change.to, note: `copied from ${pick}` }))
    const goals: Entry[] = carriedGoals(md, previous).map(goal => ({ at, actor, action: 'objective', note: `copied from ${pick}: ${withoutIds(goal)}` }))
    const entries = [...foundEntries(found, at), { at, actor, action: 'attach' as const, note: pick }, ...goals, ...copied]
    // Lines the linked file's todo run already judged are not asked again here.
    const mine = await readMemory($, path)
    const seen = [...new Set([...mine.seen, ...(await readMemory($, `${dir}/${pick}`)).seen])]
    const warned = await save($, path, await logged($, path, out, entries), 'continue')
    await remember($, path, items(body), { ...mine, seen })
    return [...started, ...warned]
  })
  return { previous, said }
}

async function continueNote($: EngineInterface, dir: string, pick: string, actor: ActorId, imported: string[] = []): Promise<{ text: string; context: string[] }> {
  const { previous, said } = await attach($, pick, actor)
  return {
    text: told(`Continuing ${pick}: its objectives, updates and open todo items are copied here; ${pick} is unchanged. The whole file is now in context.`, [...imported, ...said]),
    context: [inject(previous, `${dir}/${pick}`)],
  }
}

async function importNote($: EngineInterface, dir: string, path: string, actor: ActorId): Promise<{ text: string; context?: string[] }> {
  const source = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
  if (source?.kind !== 'file') return { text: `History needs a readable file at ${JSON.stringify(path)}.` }
  const realDir = await realOf($, dir)
  if (isUnder(path, dir) || isUnder(source.realPath ?? path, realDir ?? dir)) {
    return { text: 'Use the filename or list number for a note already in the notes folder.' }
  }
  const text = await $.fs.read(path)
  if (typeof text !== 'string') return { text: `History needs a text file at ${JSON.stringify(path)}.` }
  const { pick, said } = await locked(async () => {
    const taken = (await $.fs.exists(dir)) ? (await $.fs.list(dir)).map(entry => entry.name) : []
    const id = Math.floor(Math.random() * 36 ** 8).toString(36).padStart(8, '0')
    const pick = fileName(projectName(await $.session.root()), id, await $.clock.now(), taken)
    return { pick, said: await writeNote($, `${dir}/${pick}`, text, 'import', true) }
  })
  return continueNote($, dir, pick, actor, said)
}

async function historyList($: EngineInterface, dir: string, names: string[], skipped: string[]): Promise<string> {
  const rows = await Promise.all(
    names.slice(0, HISTORY_CAP).map(async (name, i) => {
      const line = summary(await readText($, `${dir}/${name}`).catch(() => ''))
      const parts = nameParts(name)
      const label = parts === undefined ? name : `${parts.date} ${parts.time}  ${parts.project}  ${parts.shortId}`
      return `${String(i + 1).padStart(2)}. ${label}  ${line.slice(0, PREVIEW)}`
    }),
  )
  if (rows.length === 0) rows.push('No earlier notes.')
  if (names.length > HISTORY_CAP) rows.push(`(${names.length - HISTORY_CAP} older not listed)`)
  if (skipped.length > 0) {
    rows.push(`Skipped ${skipped.length} file(s) with unrecognized names: ${skipped.sort().map(name => JSON.stringify(name)).join(', ')}`)
  }
  if (names.length > 0) rows.push('', `Continue one here: ${HISTORY_USAGE}`)
  return rows.join('\n')
}

async function history($: EngineInterface, args: string, actor: ActorId): Promise<{ text: string; context?: string[] }> {
  const dir = await notesDir($)
  if (args.startsWith('/')) return importNote($, dir, args, actor)
  if (args.startsWith('~/')) return importNote($, dir, `${await $.env.get('HOME')}${args.slice(1)}`, actor)

  const current = await boundPath($)
  const files = (await noteFiles($, dir)).filter(name => current === undefined || !current.endsWith(`/${name}`))
  const names = newestFirst(files)
  const skipped = files.filter(name => !isNotesFile(name))
  if (args === '') return { text: await historyList($, dir, names, skipped) }

  const filename = files.includes(args) ? args : `${args}.md`
  const pick = /^\d+$/.test(args) ? names[Number(args) - 1] : names.find(name => name === filename)
  if (pick !== undefined) return continueNote($, dir, pick, actor)
  if (skipped.includes(filename)) {
    return { text: `Cannot continue ${JSON.stringify(filename)} because it has an unrecognized name. Use YYYY-MM-DD-HH-MM-<project>-<8 alphanumeric characters>[-<number>].md.` }
  }
  return { text: names.length === 0 ? 'No earlier notes.' : `No earlier notes match "${args}".` }
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    row = next
  }
  return row[b.length] ?? 0
}

function unknown(sub: string): string {
  const near = SUBCOMMANDS.map(name => ({ name, d: distance(sub, name) })).sort((a, b) => a.d - b.d)[0]
  const said = near !== undefined && near.d <= NEAR ? `unknown subcommand ${sub}, did you mean ${near.name}?` : `unknown subcommand ${sub}`
  return `${said}\n${USAGE}`
}

// The engine copies a mouse selection to the clipboard when the button comes up, and reports the selection while it is
// still held; the clipboard holding the selection is the release.
async function isReleased($: EngineInterface, text: string): Promise<boolean> {
  if (!canPaste) return true
  try {
    const pasted = await $.process.run(['pbpaste'], { timeoutMs: PASTE_MS })
    if (pasted.exitCode !== 0) canPaste = false
    return pasted.exitCode !== 0 || withoutMarks(pasted.stdout) === text || (await $.clock.now()) - stillSince >= HOLD_MS
  } catch {
    canPaste = false
    return true
  }
}

// The clipboard's text, or empty when pbpaste fails.
async function clipboardText($: EngineInterface): Promise<string> {
  const pasted = await $.process.run(['pbpaste'], { timeoutMs: PASTE_MS }).catch(() => undefined)
  return pasted?.exitCode === 0 ? pasted.stdout.trim() : ''
}

// The selected text without the marks the plugin draws in a reply.
async function selected($: EngineInterface): Promise<{ text: string; row?: string }> {
  const picked = await $.ui.selection()
  return { text: withoutMarks(picked?.text ?? ''), ...(picked?.requestId === undefined ? {} : { row: picked.requestId }) }
}

async function keep($: EngineInterface, text: string): Promise<void> {
  const saved = await lists<Kept>($, ['keep', `--text=${text}`, ...AS_USER])
  await update($, kept, list => [...list, saved])
}

// Keeps the selection. A refusal is told and leaves the menu open.
async function keepSelected($: EngineInterface, selection: string): Promise<void> {
  try {
    await keep($, selection)
  } catch (error) {
    $.ui.toast(`Not kept: ${message(error)}`)
    return
  }
  await finish($, selection)
}

// Removes what the store holds, or puts it back.
async function changeHeld($: EngineInterface, noun: 'note' | 'keep', id: number, verb: 'remove' | 'restore'): Promise<void> {
  try {
    await lists($, [noun, verb, String(id), ...AS_USER])
    await update($, removed, () => (verb === 'remove' ? { noun, id } : null))
  } catch (error) {
    $.ui.toast(`notes-keeping: ${message(error)}`)
  }
  await showHeld($)
  $.ui.invalidate('ui.render')
}

// Changes the user's own words of the pair at one place in the queue.
async function rewordQueued($: EngineInterface, at: number, user: string): Promise<void> {
  const pair = (await read($, queue))[at]
  if (pair?.saved !== undefined) {
    try {
      await lists($, ['note', 'edit', String(pair.saved), `--text=${user}`, ...AS_USER])
    } catch (error) {
      $.ui.toast(`notes-keeping: ${message(error)}`)
      return
    }
  }
  await update($, queue, list => list.map((one, i) => (i === at ? { ...one, user } : one)))
}

let todos = { open: 0, stuck: 0 }

// What the next message takes along, then the open todos and how many of them are stuck.
function statusText(waiting: number): string | undefined {
  const parts = [
    waiting === 0 ? '' : `${waiting} note${waiting === 1 ? ' goes' : 's go'} out with your next message`,
    todos.open === 0 ? '' : `${todos.open} open${todos.stuck === 0 ? '' : `, ${todos.stuck} stuck`}`,
  ].filter(part => part !== '')
  return parts.length === 0 ? undefined : parts.join(' · ')
}

function showQueue($: EngineInterface, list: readonly Pair[]): void {
  $.ui.status(statusText(list.length))
}

// The selection is answered: the same text does not raise the pane again until it changes.
async function finish($: EngineInterface, selection: string): Promise<void> {
  await update($, handled, () => selection)
  await update($, select, () => null)
  await $.ui.close({ id: SELECT })
  isReflowed = true
}

// A reply to text selected in one transcript row is a note anchored there, at the first occurrence no other note holds.
async function queueReply($: EngineInterface, agent: string, user: string, row?: string): Promise<void> {
  const held = [...chatNotes((await read($, notes))?.sections.chat ?? ''), ...(await read($, queue)).flatMap(pair => (pair.note === undefined ? [] : [{ ...pair.note, agent: pair.agent }]))]
  const at = held.filter(one => one.row === row && one.agent === agent).length
  let pair: Pair
  try {
    pair = pairOf(await lists<StoredNote>($, ['note', 'add', `--quote=${agent}`, `--text=${user}`, ...(row === undefined ? [] : ['--row', row, '--at', String(at)]), ...AS_USER]))
  } catch (error) {
    $.ui.toast(`The note waits, but only until this session ends: ${message(error)}`)
    pair = { agent, user, ...(row === undefined ? {} : { note: { id: idFor(`${row}\n${agent}\n${user}`, new Set(held.map(one => one.id))), row, at } }) }
  }
  const next = await update($, queue, list => [...list, pair])
  showQueue($, next)
  $.ui.invalidate('ui.render')
  await finish($, agent)
}

// Sends every waiting note as a message in the user's words; while a turn runs, Claude Code holds it until the end. The notes
// leave the queue before that, so a second press or a typed message in the meantime finds nothing left to send.
async function sendQueue($: EngineInterface): Promise<void> {
  let pending: Pair[] = []
  const rest = await update($, queue, list => {
    pending = list
    return []
  })
  if (pending.length === 0) {
    $.ui.toast('No note waits.')
    return
  }
  showQueue($, rest)
  // The store hands each note over once: one that a message took in the meantime is not in it.
  if (pending.some(pair => pair.saved !== undefined)) {
    try {
      const notes = await lists<StoredNote[]>($, ['note', 'send'])
      pending = [...notes.map(pairOf), ...pending.filter(pair => pair.saved === undefined)]
    } catch (error) {
      $.ui.toast(`notes-keeping: ${message(error)}`)
      showQueue($, await update($, queue, list => [...pending, ...list]))
      return
    }
    if (pending.length === 0) return
  }
  $.ui.toast(`Sending ${pending.length} note${pending.length === 1 ? '' : 's'}.`)
  // Not awaited: it settles when Claude Code takes the message, which may be long after the 10 seconds a press has.
  void submitNotes($, pending)
}

async function submitNotes($: EngineInterface, pending: readonly Pair[]): Promise<void> {
  const text = pending.map(pair => queuedBlock(pair, false)).join('\n\n')
  const refusal = await $.prompt.submit({ text, asUser: true }).then(result => result.drop, message)
  if (refusal !== undefined) {
    const back: Pair[] = []
    for (const { saved, ...pair } of pending) {
      // One the store does not take back stays queued here.
      const isBack = saved !== undefined && (await lists($, ['note', 'restore', String(saved), ...AS_USER]).then(() => true, () => false))
      back.push(isBack ? { ...pair, saved } : pair)
    }
    showQueue($, await update($, queue, list => [...back, ...list]))
    $.ui.toast(`Not sent, the notes still wait: ${refusal}`)
    return
  }
  warn($, told('', await edit($, 'reply', md => addQueued(md, pending))))
}

// An open notes pane holding the keyboard refuses the selection pane's focus and keeps it a tab behind, so it closes first.
async function openSelect($: EngineInterface, selection: string, row: string | undefined): Promise<void> {
  if ((await $.ui.panes()).some(pane => pane.id === PANE)) await hideNotes($)
  await update($, select, () => ({ mode: 'menu', selection, ...(row === undefined ? {} : { row }), isPlaced: false, hadFocus: false }))
  const opened = await $.ui.open({ id: SELECT, title: 'Selection', focus: true, closeOnEscape: true, rows: 4 })
  await update($, select, current => (current === null ? null : { ...current, isPlaced: opened.isPlaced }))
  isReflowed = true
  if (!opened.isPlaced && !isTold) {
    isTold = true
    $.ui.toast(`The selection panel waits for a wider terminal (${opened.reason}); use the bar above the prompt: 1 Note, 2 Keep, 3 Dismiss.`)
  }
}

async function openReply($: EngineInterface, current: Select): Promise<void> {
  await update($, select, () => ({ ...current, mode: 'reply', isPlaced: true, hadFocus: false }))
  // One row per line of the selection and three for the field, up to 12 rows; the rest of a longer selection scrolls.
  await $.ui.open({ id: SELECT, title: 'Note', focus: true, closeOnEscape: true, rows: Math.min(12, current.selection.split('\n').length + 3) })
}

async function refresh($: EngineInterface): Promise<void> {
  const path = await boundPath($)
  if (path === undefined) return
  await publish($, path, await readText($, path))
}

async function showNotes($: EngineInterface, at: View = 'notes'): Promise<void> {
  await refresh($)
  if (at === 'notes') await showHeld($)
  await update($, view, () => at)
  await update($, isHelp, () => false)
  await $.ui.open({ id: PANE, title: TITLE, focus: true, closeOnEscape: true })
  await update($, isNotesOpen, () => true)
}

// A close the mod asks for itself does not pass through its own ui.close hook.
async function hideNotes($: EngineInterface): Promise<void> {
  await $.ui.close({ id: PANE })
  await update($, isNotesOpen, () => false)
}

// An open pane the prompt holds the keyboard from takes it at the view it shows; the engine refuses that focus over a
// draft, so then it closes.
async function toggleNotes($: EngineInterface): Promise<void> {
  const pane = (await $.ui.panes()).find(one => one.id === PANE)
  if (pane === undefined) await showNotes($)
  else if (!pane.isFocused && (await $.prompt.read()).text === '') await $.ui.open({ id: PANE, title: TITLE, focus: true, closeOnEscape: true })
  else await hideNotes($)
}

const OUTCOMES = 10

// One poll of the selection; returns what it did, in words for /notes-keeping debug.
async function poll($: EngineInterface): Promise<string> {
  const current = await read($, select)
  const panes = await $.ui.panes()
  const selectPane = panes.find(pane => pane.id === SELECT)
  const isFocused = selectPane?.isFocused === true
  // A key that is neither n nor i, or a click in the transcript, hands the keyboard back to the prompt: the menu or the reply box goes with it.
  // A click on another tab hides the pane instead: it stays behind its tab until shown again.
  if (current !== null && current.hadFocus && !isFocused) {
    if (selectPane !== undefined && !selectPane.isShown) {
      await update($, select, () => ({ ...current, hadFocus: false }))
      return `${current.mode} behind another tab: ${current.selection}`
    }
    await finish($, current.selection)
    isReflowed = false
    return `${current.mode} lost the keyboard, closed: ${current.selection}`
  }
  if (current !== null && isFocused && !current.hadFocus) await update($, select, () => ({ ...current, hadFocus: true }))
  // A selection with no transcript row lies in a pane or the prompt: while a pane of this plugin is shown it is the pane's text.
  const picked = await selected($)
  const isInPane = picked.text !== '' && picked.row === undefined && panes.some(pane => (pane.id === PANE || pane.id === SELECT) && pane.isShown)
  const text = isInPane ? '' : picked.text
  // The first selection read after the dock opens or closes is the old one, moved by the reflow: it counts as answered.
  if (isReflowed) {
    isReflowed = false
    if (text !== '') await update($, handled, () => text)
    return `first read after the dock moved, counted as answered: ${text}`
  }
  // A reply box in view is the one being typed in. Behind another tab, gone, or after the keyboard left it, a new selection replaces it.
  if (current?.mode === 'reply' && selectPane?.isShown === true) return `reply box open: ${current.selection}`
  // A docked pane narrows the transcript and the terminal drops the selection, so an open pane outlives it.
  if (text === '') {
    seen = ''
    if (current !== null && !current.isPlaced) await update($, select, () => null)
    if (current === null && (await read($, handled)) !== '') await update($, handled, () => '')
    return isInPane ? `selection in a notes pane: ${picked.text}` : 'no selection'
  }
  const answered = await read($, handled)
  if (text === answered) return `already answered: ${text}`
  // Other text is selected: the answered one is no longer held, and selecting it again raises the pane.
  if (answered !== '') await update($, handled, () => '')
  if (text === current?.selection) return `pane already open: ${text}`
  // Opening the dock mid-drag reflows the transcript under the pointer, so the pane waits for a still selection.
  if (text !== seen) {
    seen = text
    stillSince = await $.clock.now()
    return `still changing: ${text}`
  }
  if (!(await isReleased($, text))) return `held, the clipboard has not taken it: ${text}`
  await openSelect($, text, picked.row)
  return `opened: ${text}`
}

// Keeps an outcome only when it differs from the last one, so a quiet poll leaves one line.
function note(at: number, text: string): void {
  if (outcomes.at(-1)?.text === text) {
    outcomes[outcomes.length - 1] = { at, text }
    return
  }
  outcomes.push({ at, text })
  if (outcomes.length > OUTCOMES) outcomes.shift()
}

function ago(now: number, at: number): string {
  return `${((now - at) / 1000).toFixed(1)} s ago`
}

async function debug($: EngineInterface): Promise<string> {
  const now = await $.clock.now()
  const picked = await $.ui.selection()
  const current = await read($, select)
  const panes = await $.ui.panes()
  return [
    `poll: ${ticks} ticks, ${lastTick === 0 ? 'never ran' : `last ${ago(now, lastTick)}, every ${POLL_MS} ms`}`,
    `selection now: ${picked === undefined ? 'none' : `${JSON.stringify(picked.text)} in row ${picked.requestId ?? 'none'}`}`,
    `select: ${current === null ? 'none' : JSON.stringify(current)}; handled: ${JSON.stringify(await read($, handled))}`,
    `panes: ${panes.length === 0 ? 'none' : panes.map(pane => `${pane.id}${pane.isShown ? ' shown' : ''}${pane.isFocused ? ' focused' : ''}`).join(', ')}`,
    `clipboard read: ${canPaste ? 'yes' : 'no'}; reflow pending: ${isReflowed ? 'yes' : 'no'}`,
    'last poll outcomes, oldest first:',
    ...outcomes.map(outcome => `  ${ago(now, outcome.at)}: ${outcome.text}`),
  ].join('\n')
}

// The notes file's # Chat, parsed once per change of it.
let parsedChat = { chat: '', notes: [] as ChatNote[] }

// Every anchored note: those in the notes file, then those that wait.
async function allNotes($: EngineInterface): Promise<ChatNote[]> {
  const chat = (await read($, notes))?.sections.chat ?? ''
  if (chat !== parsedChat.chat) parsedChat = { chat, notes: chatNotes(chat) }
  const waiting = (await read($, queue)).flatMap(pair => (pair.note === undefined ? [] : [{ ...pair.note, agent: pair.agent, user: pair.user }]))
  return [...parsedChat.notes, ...waiting]
}

async function openNote($: EngineInterface, id: string): Promise<void> {
  await update($, noteOpen, () => id)
  await showNotes($, 'note')
}

// The conversation last named on the tmux pane.
let named: string | undefined

// Names the conversation on its tmux pane, for the notes-keeping key on selected text there.
async function namePane($: EngineInterface): Promise<void> {
  const session = await $.session.id()
  if (session === named) return
  named = session
  const pane = await $.env.get('TMUX_PANE')
  if (pane) await $.process.run(['tmux', 'set-option', '-p', '-t', pane, '@notes-keeping-session', session], { timeoutMs: GIT_MS })
}

function isDrawn(surface: string): boolean {
  return surface === 'terminal' || surface === 'desktop'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    pendingWorklist.add(await $.session.id())
    await $.command.register({
      name: NAME,
      description: 'Session notes and shared local tasks',
      argumentHint: 'init|objectives|update|important|reply|replies|todo|tasks|history|show|hide [text]',
    })
    resumed = (await $.session.messages()).length > 0
    // The transcript's marks read the notes file from state, which a new process starts without.
    await refresh($)
    void syncTodo($)
    if (e.isInteractive) {
      named = undefined
      await showHeld($)
      offerDue = !resumed && (await $.env.get('NOTES_KEEPING_OFFER')) !== 'off'
      $.clock.every(POLL_MS, async () => {
        await namePane($)
        if (offerDue) await findOffer($)
        ticks += 1
        lastTick = await $.clock.now()
        try {
          note(lastTick, await poll($))
        } catch (error) {
          note(lastTick, `error: ${message(error)}`)
          throw error
        }
      })
      $.clock.every(REFRESH_MS, async () => {
        const panes = await $.ui.panes()
        if (panes.some(pane => pane.id === PANE)) {
          await refresh($)
          if ((await read($, view)) === 'notes') await showHeld($)
        }
        await watchTodo($)
        await drainQueue($)
        await watchPickups($)
        await syncLinks($)
      })
    }
    return next(e)
  })

  // The todo run starts after the turn and runs beside the next one; nothing waits for it.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined && e.reason === 'answer') void syncTodo($)
    if (e.agentId === undefined) void showHeld($)
    return done
  })

  on('session.compact', async ($, e, next) => {
    const done = await next(e)
    if (e.trigger !== 'precompute' && e.agentId === undefined && done.skip === undefined) await $.store.set(compactedKey(await $.session.id()), true)
    return done
  })

  on('session.end', async ($, e, next) => {
    pendingWorklist.delete(e.sessionId)
    if (e.reason === 'clear' || e.reason === 'resume') carried = await boundPath($)
    offerDue = e.reason === 'clear' && (await $.env.get('NOTES_KEEPING_OFFER')) !== 'off'
    await update($, offer, () => null)
    await update($, loaded, () => null)
    // The saved notes stay with the conversation that ends; the next one can load them.
    todos = { open: 0, stuck: 0 }
    await update($, kept, () => [])
    await update($, removed, () => null)
    showQueue($, await update($, queue, list => (e.reason === 'clear' ? [] : list.filter(pair => pair.saved === undefined))))
    return next(e)
  })

  // A click on the pane presses its Button but leaves the keyboard where it was: after the press the pane takes it back.
  // An open before the press runs drops the press.
  on('ui.press', { requestId: PANE }, async ($, e, next) => {
    const isFocused = (await $.ui.panes()).find(pane => pane.id === PANE)?.isFocused !== false
    const done = await next(e)
    if (!isFocused) await $.ui.open({ id: PANE, title: TITLE, focus: true, closeOnEscape: true })
    return done
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === SELECT) {
      const current = await read($, select)
      if (current !== null) {
        await update($, handled, () => current.selection)
        await update($, select, () => null)
      }
      isReflowed = true
    }
    if (e.id === PANE) await update($, isNotesOpen, () => false)
    return next(e)
  })

  on('command.run', { command: NAME }, async ($, e) => {
    // A command typed at the terminal or sent from the user's phone is the captain's; any other origin is not known to be.
    const actor: ActorId = e.origin.kind === 'composer' || e.origin.kind === 'bridge' ? 'captain' : 'unknown'
    const trimmed = e.args.trim()
    const sub = trimmed.split(/\s+/)[0] ?? ''
    const rest = trimmed.slice(sub.length).trim()
    try {
      switch (sub) {
        case 'init':
          return { text: await init($, rest, actor) }
        case 'objectives':
        case 'update':
          if (rest === '') return { text: `Usage: /notes-keeping ${sub} <text>` }
          return { text: await objectives($, rest, actor) }
        case 'important': {
          const text = rest || (await selected($)).text
          if (text === '') return { text: 'Nothing to keep: give text or select some first.' }
          await keep($, text)
          return { text: 'Kept.' }
        }
        case 'reply': {
          const { text: agent, row } = await selected($)
          if (agent === '') return { text: 'Select the text to reply to first.' }
          if (rest === '') return { text: 'Usage: /notes-keeping reply <your reply>' }
          await queueReply($, agent, rest, row)
          return { text: 'Note saved; it goes out with your next message.' }
        }
        case 'paste': {
          const from = /^--from\s+(\S+)\s*/.exec(rest)
          const text = (from === null ? rest : rest.slice(from[0].length)).trim() || (await clipboardText($))
          if (text === '') return { text: 'Nothing to paste: give text, or copy some first.' }
          const next = await update($, queue, list => [...list, { agent: text, user: '', pasted: from === null ? {} : { source: from[1] } }])
          showQueue($, next)
          return { text: `Pasted text saved${from === null ? '' : ` (from ${from[1]})`}; add notes with /notes-keeping note <text>. It goes out with your next message.` }
        }
        case 'note': {
          if (rest === '') return { text: 'Usage: /notes-keeping note <text>' }
          const list = await read($, queue)
          const at = list.findLastIndex(pair => pair.pasted !== undefined)
          if (at === -1) return { text: 'Paste text first: /notes-keeping paste [--from <source>] <text>.' }
          await update($, queue, rows => rows.map((row, j) => (j === at ? { ...row, user: row.user === '' ? rest : `${row.user}\n${rest}` } : row)))
          return { text: 'Note added to the pasted text.' }
        }
        case 'todo':
          return { text: await todoCommand($, rest, actor) }
        case 'tasks':
          return { text: await worklistCommand($, rest) }
        case 'history':
          return await history($, rest, actor)
        case 'replies':
        case 'show':
          await showNotes($)
          return {}
        case 'hide':
          await hideNotes($)
          return {}
        case 'debug':
          return { text: await debug($) }
        case '':
          return { text: USAGE }
        default:
          return { text: unknown(sub) }
      }
    } catch (error) {
      return { text: `notes-keeping: ${message(error)}` }
    }
  })

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const deny = await guard($, e.file_path)
    return deny === undefined ? next(e) : { deny }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: `${NAME}: its notes guard failed.` }))

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const deny = await guard($, e.file_path)
    return deny === undefined ? next(e) : { deny }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: `${NAME}: its notes guard failed.` }))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const deny = commandDenial(e.command, await notesDir($))
    if (deny !== undefined) return { deny }
    return isLoad(e.command) && e.agentId === undefined && (await hasLists($)) ? withLoad($, () => next(e)) : next(e)
  }).catch(($, e, next) => (next.called ? next(e) : { deny: `${NAME}: its notes guard failed.` }))

  // Waiting notes go out ahead of the user's own Enter, and that turn is recorded in # Chat.
  // A compaction is the flag session.compact sets, or a changed first message where compaction puts its summary there.
  // Claude Code 2.1.312 keeps the first message, and fires session.compact for this plugin in a HOME with no other plugins;
  // a managed-settings plugin has bypassed classic.SessionStart, prompt.context and session.compact for user plugins.
  on('prompt.submit', async ($, e, next) => {
    if (e.command !== undefined) return next(e)
    const isOwn = e.origin.kind === 'composer' && e.isMeta !== true
    // Typed at the terminal or sent from the user's phone; Claude Code starts other turns by itself.
    const isUser = isOwn || e.origin.kind === 'bridge'
    const changes = isUser && e.isMeta !== true ? await listsChanges($) : { todos: [], notes: [] }
    const sent = new Set(changes.notes.map(note => note.id))
    const pending = [...changes.notes.map(pairOf), ...(isOwn ? (await read($, queue)).filter(pair => pair.saved === undefined) : [])]
    let text = e.text
    if (pending.length > 0) {
      text = [...pending.map(pair => queuedBlock(pair, false)), e.text].join('\n\n')
      warn($, told('', await edit($, 'reply', md => addTurn(md, pending, e.text))))
      showQueue($, await update($, queue, list => list.filter(pair => (pair.saved === undefined ? !isOwn : !sent.has(pair.saved)))))
      $.ui.toast(sentText(pending.length))
    }
    const path = await boundPath($)
    const isResumed = resumed
    resumed = false
    const id = await $.session.id()
    const shared = e.isMeta !== true && pendingWorklist.delete(id) ? await worklistContext($) : []
    if (e.isMeta !== true) {
      if (changes.todos.length > 0) shared.push(changedText(changes.todos))
      offerDue = false
      await update($, loaded, () => null)
      const offered = await read($, offer)
      if (offered !== null) {
        shared.push(offerContext(offered, `'${$.plugin.root}/bin/notes-keeping'`, id, await $.clock.now()))
        await update($, offer, () => null)
      }
    }
    if (path === undefined) return next(shared.length === 0 ? { ...e, text } : { ...e, text, context: [...(e.context ?? []), ...shared] })
    const key = headKey(id)
    const seen = await $.store.get(key)
    // Every summary opens with the same sentence, so the tail and the length tell two apart.
    const first = (await $.session.messages())[0]?.text ?? ''
    const head = `${first.length}:${first.slice(-HEAD_CHARS)}`
    // The first prompt reads an empty transcript; the head is the first message once there is one.
    if (first !== '') await $.store.set(key, head)
    const compactedAt = compactedKey(id)
    const isCompacted = (await $.store.get(compactedAt)) === true
    if (isCompacted) await $.store.delete(compactedAt)
    const md = await readText($, path)
    // The whole file carries the todo list; every other prompt carries the list alone.
    const isWhole = isResumed || isCompacted || (typeof seen === 'string' && seen !== head)
    const todo = isWhole || e.isMeta === true ? undefined : context(sections(md).todo, sections(md))
    // The whole file carries the todo list, not what to do with the paused items: that goes with it.
    const paused = isWhole ? pausedContext(sections(md).todo) : undefined
    const added = isWhole ? [inject(md, path), ...(paused === undefined ? [] : [paused])] : todo === undefined ? [] : [`${todo}\n${logsHint(path)}`]
    added.push(...shared)
    // The file the notes continue goes with the whole notes file.
    // Only a notes file of the folder: the line can be edited by hand to name any path.
    const continued = sections(md).continuation
    if (isWhole && continued !== undefined && (await listNotes($)).includes(continued)) {
      const previous = `${await notesDir($)}/${continued}`
      added.push(injectPrevious(await readText($, previous), previous))
    }
    if (added.length === 0) return next({ ...e, text })
    return next({ ...e, text, context: [...(e.context ?? []), ...added] })
  })

  // Under the prompt, beside the engine's hint: the Notes toggle, always drawn, pressed by click or chord.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    if (!isDrawn(e.surface)) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const isOpen = await read($, isNotesOpen)
    return (
      <Box flexDirection="row" gap={2}>
        <Text dimColor wrap="truncate-end">
          {e.props.hint}
        </Text>
        <Button
          key="notes-toggle"
          plain
          dimColor
          action={ACTION}
          label={`Notes: ${isOpen ? 'hide' : 'show'} (${CHORD})`}
          onPress={() => toggleNotes($)}
        />
      </Box>
    )
  })

  // A reply block holding text a note was written on tells behind that text whether the note waits or was sent; a click opens the note.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (!isDrawn(e.surface) || e.props.isSummary === true) return next(e)
    const here = (await allNotes($)).filter(note => note.row === e.requestId)
    if (here.length === 0) return next(e)
    const parts = markedParts(e.props.text, here)
    if (!parts.some(part => part.note !== undefined)) return next(e)
    const { Box, Button, Markdown, Text } = $.ui.resolve(e)
    const waiting = new Set((await read($, queue)).map(pair => pair.note?.id))
    // The part each note ends in: its mark stands there once, however many lines the note is on.
    const ends = new Map(parts.map((part, index) => [part.note, index]))
    // The tree replaces the engine's drawing of the row, its two-column gutter and the bullet opening a reply included.
    return (
      <Box flexDirection="row">
        <Text color="text">{e.props.isFirstOfReply ? BULLET : '  '}</Text>
        <Box flexGrow={1} flexDirection="column">
          {markedRuns(parts).map((run, at, runs) => {
            if ('text' in run) {
              // Markdown drops the blank lines around its text: each side that had some gets one back, but not at the reply's ends.
              const gap = (side: string) => <Text key={`note-gap:${run.start}:${side}`}> </Text>
              if (run.text.trim() === '') return gap('only')
              return [
                at > 0 && /^[ \t]*\n/.test(run.text) ? gap('above') : null,
                <Markdown key={`note-text:${run.start}`} text={run.text} />,
                at < runs.length - 1 && /\n[ \t]*$/.test(run.text) ? gap('below') : null,
              ]
            }
            // One Button holds the whole line, so the engine wraps it as one run of text: separate elements in a row
            // wrap as columns and space themselves apart.
            const text = run.line.map(part => part.text).join('')
            const indent = /^ */.exec(text)?.[0] ?? ''
            const heading = /^ *#{1,6}[ \t]+/.exec(run.line[0]?.note === undefined ? (run.line[0]?.text ?? '') : '')?.[0]
            const ids = [...new Set(run.line.flatMap(part => (part.note === undefined ? [] : [part.note, ...(part.also ?? [])])))]
            const [opens = '', ...others] = ids
            const index = run.line.find(part => part.note !== undefined)?.index ?? 0
            return (
              <Box key={`note-line:${run.start}`} flexDirection="column" marginLeft={indent.length}>
                <Button key={`note:${opens}:${index}`} plain onPress={() => openNote($, opens)}>
                  {run.line.flatMap((part, i) => {
                    const shown = i === 0 && part.note === undefined ? part.text.slice((heading ?? indent).length) : part.text
                    const pieces = inline(shown, heading === undefined ? {} : { weight: 'bold' }).map(({ text: piece, ...style }) =>
                      Object.keys(style).length === 0 ? piece : <Text {...style}>{piece}</Text>,
                    )
                    if (part.note === undefined) return pieces
                    const isWaiting = waiting.has(part.note)
                    return [
                      isWaiting ? <Text color="magenta">{pieces}</Text> : <Text>{pieces}</Text>,
                      ends.get(part.note) !== part.index ? null : isWaiting ? <Text bold>{MARKS.waiting}</Text> : <Text dimColor>{MARKS.sent}</Text>,
                    ]
                  })}
                </Button>
                {others.map(id => (
                  <Button key={`also:${id}:${run.start}`} plain dimColor label={`also: ${(here.find(note => note.id === id)?.agent ?? '').split('\n')[0]?.slice(0, 40)}${waiting.has(id) ? MARKS.waiting : MARKS.sent}`} onPress={() => openNote($, id)} />
                ))}
              </Box>
            )
          })}
        </Box>
      </Box>
    )
  })

  // The band carries the menu only when the selection pane could not be drawn (a narrow terminal).
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const current = await read($, select)
    if (e.props.hasSurvey || !isDrawn(e.surface)) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    if (current === null || current.mode !== 'menu' || current.isPlaced) {
      const brought = await read($, loaded)
      if (brought !== null) {
        const { rows, rest } = loadedRows(brought)
        const line = (key: string, text: string, isTitle: boolean, hint: string) => (
          <Box key={key} flexDirection="row" gap={2}>
            <Box flexShrink={1}>
              <Text wrap="truncate-end">
                {isTitle ? <Text bold>Loaded:</Text> : null}
                {text}
              </Text>
            </Box>
            <Box flexShrink={0}>
              <Text dimColor>{hint}</Text>
            </Box>
          </Box>
        )
        return (
          <Box flexDirection="column">
            {line('loaded', ` ${brought.title}`, true, UNLOAD_HINT)}
            {rows.map(({ kind, text }, index) => line(`loaded:${index}`, `  ${kind}   ${text}`, false, kind === 'Note' ? GOES_OUT : ''))}
            {rest === '' ? null : <Text dimColor>{`  ... ${rest}`}</Text>}
          </Box>
        )
      }
      const offered = await read($, offer)
      if (offered === null) return next(e)
      const now = await $.clock.now()
      const days = offered.notes.map(note => whenOf(note.at, now))
      const dayWidth = Math.max(...days.map(day => day.length))
      // Each column is as wide as its longest text, so the counts start right after the longest title.
      return (
        <Box flexDirection="column">
          <Text bold>Previous notes in {projectName(await $.session.root())}</Text>
          <Box flexDirection="row" gap={2}>
            <Box flexDirection="column" flexShrink={0}>
              {offered.notes.map((note, index) => (
                <Text key={`day:${note.id}`}>
                  {`  ${index + 1}  `}
                  <Text dimColor>{days[index]!.padEnd(dayWidth)}</Text>
                </Text>
              ))}
            </Box>
            <Box flexDirection="column" flexShrink={1}>
              {offered.notes.map(note => <Text key={`title:${note.id}`} wrap="truncate-end">{note.title}</Text>)}
            </Box>
            <Box flexDirection="column" flexShrink={0}>
              {offered.notes.map(note => <Text key={`counts:${note.id}`} dimColor>{countsOf(note)}</Text>)}
            </Box>
          </Box>
          <Text dimColor>{`Say "load 1", or just start.${offered.more ? ' Say "show older notes" for the rest.' : ''}`}</Text>
        </Box>
      )
    }
    const width = Math.max(10, (e.viewport?.columns ?? 80) - 40)
    return (
      <Box flexDirection="row" gap={1}>
        <Text dimColor wrap="truncate-end">
          Selected: {current.selection.replace(/\s+/g, ' ').slice(0, width)}
        </Text>
        <Button key="reply-open" plain hotkey="1" action={ACTION} label="Note" onPress={() => openReply($, current)} />
        <Button key="keep" plain hotkey="2" label="Keep" onPress={() => keepSelected($, current.selection)} />
        <Button key="dismiss" plain hotkey="3" label="Dismiss" onPress={() => finish($, current.selection)} />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: SELECT }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Button, Text } = table
    // The mobile app draws no field.
    const Input = 'Input' in table ? table.Input : undefined
    const current = await read($, select)
    if (current === null) return <Text dimColor>Nothing selected.</Text>
    const preview = current.selection.replace(/\s+/g, ' ')
    if (current.mode === 'reply') {
      if (Input === undefined) return <Text dimColor>Write a note from a terminal or desktop: this surface draws no field.</Text>
      return (
        <Box flexDirection="column">
          <Text dimColor wrap="wrap">
            {`"${current.selection}"`}
          </Text>
          <Input
            key="reply"
            placeholder="your note; it goes out with your next message"
            submitLabel="save"
            autoFocus
            onSubmit={async (value: string) => {
              if (value.trim() === '') return
              await queueReply($, current.selection, value.trim(), current.row)
            }}
          />
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        <Text dimColor wrap="truncate-end">
          {`"${preview}"`}
        </Text>
        <Box flexDirection="row" gap={2}>
          <Button key="reply-open" {...faceOf(SELECT_KEYS.note)} action={ACTION} onPress={() => openReply($, current)} />
          <Button key="keep" {...faceOf(SELECT_KEYS.keep)} onPress={() => keepSelected($, current.selection)} />
          <Text dimColor>Esc Cancel</Text>
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Button, Text } = table
    // The mobile app draws no field.
    const Input = 'Input' in table ? table.Input : undefined
    const s = (await read($, notes))?.sections
    const list = await read($, queue)
    const send = <Button key="send" {...faceOf(PANEL_KEYS.send)} onPress={() => sendQueue($)} />
    const help = <Button key="help" {...faceOf(PANEL_KEYS.help)} onPress={() => update($, isHelp, () => true)} />
    const hint = (text: string) => <Text dimColor>{text}</Text>
    if (await read($, isHelp)) {
      const rows = (keys: { hotkey: string; label: string; about: string }[]) => (
        <Box flexDirection="column" marginBottom={1}>
          {keys.map(({ hotkey, label, about }) => (
            <Box key={`help:${hotkey}`} flexDirection="row">
              <Box width={8} flexShrink={0}>
                <Text bold>{hotkey}</Text>
              </Box>
              <Box flexShrink={1}>
                <Text wrap="wrap">{`${label}: ${about}`}</Text>
              </Box>
            </Box>
          ))}
        </Box>
      )
      const { send: sendKey, ...others } = PANEL_KEYS
      return (
        <Box flexDirection="column">
          <Text bold>Send notes to Claude</Text>
          <Text wrap="wrap">Your next message takes every waiting note along.</Text>
          {rows([sendKey])}
          <Text bold>Keys in this panel</Text>
          {rows([...Object.values(others), ...ENGINE_KEYS])}
          <Text bold>Keys on text selected in the chat</Text>
          {rows(Object.values(SELECT_KEYS))}
          <Box flexDirection="row" columnGap={3}>
            <Button key="help:back" {...faceOf(PANEL_KEYS.back)} onPress={() => update($, isHelp, () => false)} />
            {hint('Esc Close')}
          </Box>
        </Box>
      )
    }
    if ((await read($, view)) === 'note') {
      const openId = await read($, noteOpen)
      const one = (await allNotes($)).find(note => note.id === openId)
      const isWaiting = list.some(pair => pair.note?.id === openId)
      const editWaiting = async (value: string) => {
        if (value.trim() === '') return
        await rewordQueued($, list.findIndex(one => one.note?.id === openId), value.trim())
        $.ui.toast('Note saved.')
        $.ui.invalidate('ui.render')
      }
      const back = async () => {
        await showHeld($)
        await update($, view, () => 'notes')
      }
      return (
        <Box flexDirection="column">
          <Text bold>{isWaiting ? 'Note waiting' : 'Note sent'}</Text>
          {one === undefined ? <Text dimColor>This note was removed.</Text> : null}
          {one === undefined ? null : <Text dimColor>{`"${one.agent}"`}</Text>}
          {one === undefined || (isWaiting && Input !== undefined) ? null : <Text>{one.user}</Text>}
          {isWaiting && one !== undefined && Input !== undefined ? <Input key="note:reply" value={one.user} submitLabel="save" onSubmit={editWaiting} /> : null}
          <Box flexDirection="row" columnGap={3} marginTop={1}>
            {isWaiting && Input !== undefined ? hint('Enter Save') : null}
            {isWaiting ? send : null}
            <Button key="view:back" {...faceOf(PANEL_KEYS.back)} onPress={back} />
            {help}
            {hint('Esc Close')}
          </Box>
        </Box>
      )
    }
    const keptTexts = await read($, kept)
    const undo = await read($, removed)
    const now = await $.clock.now()
    const late = overdue(unpicked(s?.logs ?? ''), now)
    return (
      <Box flexDirection="column">
        {late.length === 0 ? null : (
          <Box key="unpicked" flexDirection="column" marginBottom={1}>
            <Text bold>{`Not picked up by firstmate (${late.length})`}</Text>
            {late.map(one => (
              <Text key={`unpicked:${one.request}`} wrap="truncate-end">{`  ${one.summary} · recorded ${ageOf(one.at, now)} ago`}</Text>
            ))}
          </Box>
        )}
        <Box flexDirection="row" columnGap={2} marginBottom={list.length === 0 ? 0 : 1}>
          <Text bold>Notes waiting ({list.length})</Text>
          {list.length === 0 ? null : hint(`${list.length === 1 ? 'goes' : 'go'} out with your next message`)}
        </Box>
        {list.length === 0 ? <Box marginBottom={1}>{hint('No note waits.')}</Box> : null}
        {list.map((pair, i) => (
          <Box key={`waiting:${i}`} flexDirection="column" marginBottom={1}>
            <Text dimColor wrap="truncate-end">
              {`${pair.pasted === undefined ? '' : pair.pasted.source === undefined ? 'Pasted: ' : `Pasted from ${pair.pasted.source}: `}"${pair.agent.replace(/\s+/g, ' ')}"`}
            </Text>
            <Box flexDirection="row" columnGap={2}>
              <Box flexGrow={1} flexShrink={1}>
                {Input === undefined ? (
                  <Text>{pair.user}</Text>
                ) : (
                  <Input
                    key={`reply:${i}`}
                    value={pair.user}
                    submitLabel="save"
                    onSubmit={async (value: string) => {
                      if (value.trim() === '') return
                      await rewordQueued($, i, value.trim())
                    }}
                  />
                )}
              </Box>
              <Button
                key={`remove:${i}`}
                plain
                dimColor
                label="[remove]"
                onPress={async () => {
                  if (pair.saved !== undefined) return changeHeld($, 'note', pair.saved, 'remove')
                  showQueue($, await update($, queue, rows => rows.filter((_, j) => j !== i)))
                }}
              />
            </Box>
          </Box>
        ))}
        <Text bold>Kept ({keptTexts.length})</Text>
        {keptTexts.length === 0 ? <Text dimColor>Nothing kept.</Text> : null}
        {keptTexts.map(({ id, text }) => (
          <Box key={`kept:${id}`} flexDirection="row" columnGap={2}>
            <Box flexGrow={1} flexShrink={1}>
              <Text wrap="wrap">{text}</Text>
            </Box>
            <Button key={`drop:${id}`} plain dimColor label="[remove]" onPress={() => changeHeld($, 'keep', id, 'remove')} />
          </Box>
        ))}
        {s === undefined || s.important === '' ? null : (
          <Box key="important" flexDirection="column" marginTop={1}>
            <Text bold>Important, from the notes file</Text>
            <Text>{withoutIds(s.important)}</Text>
          </Box>
        )}
        <Box flexDirection="row" columnGap={3} marginTop={1}>
          {list.length + keptTexts.length === 0 ? null : hint('Tab Next')}
          {list.length === 0 || Input === undefined ? null : hint('Enter Save')}
          {list.length === 0 ? null : send}
          {undo === null ? null : <Button key="undo" {...faceOf(PANEL_KEYS.undo)} onPress={() => changeHeld($, undo.noun, undo.id, 'restore')} />}
          {help}
          {hint('Esc Close')}
        </Box>
      </Box>
    )
  })
}
