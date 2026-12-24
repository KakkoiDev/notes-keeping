import { Database } from 'bun:sqlite'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { nameParts, newestFirst, sections } from './notes'
import { columnsOf, todoLine } from './offer'
import { idFor, items, type Status } from './todo'
import type { Loaded } from '../types'

// new: nobody started it. stuck always has a reason. done and dropped are closed.
export const MOVES = ['working', 'stuck', 'done', 'dropped'] as const
export type Move = typeof MOVES[number]
export type State = 'new' | Move
export type Todo = { id: string; title: string; detail: string | null; state: State; reason: string | null }
// Who calls and from where. session: the harness's conversation id; undefined in a plain terminal.
export type Caller = { cwd: string; session: string | undefined; actor: string; request: string | undefined }
// One earlier conversation of the project. at: its last change, in epoch milliseconds.
export type Previous = { id: string; at: number; title: string; open: number; kept: number; waiting: number }
// The user's note on a part (quote) of the agent's text. row and at: the transcript row the part is in, and which
// occurrence of it there; null when the note came from elsewhere.
export type Note = { id: number; quote: string; text: string; row: string | null; at: number | null }
export type Kept = { id: number; text: string }
// What a conversation holds. waiting: notes not sent yet. elsewhere: open todos left out of a loaded old file, since another list already holds them.
export type View = { title: string | null; todos: Todo[]; kept: string[]; waiting: number; done: number; dropped: number; elsewhere: number }

export class ListError extends Error {}

const TODO = 'id, title, detail, state, reason'
const NOTE = 'id, quote, text, row, at'
const OFFERED = 3
// The columns that two words take at most.
const SHORT_TITLE = 20

// Each entry upgrades the store by one version.
const SCHEMA = [
  `CREATE TABLE lists (
     id INTEGER PRIMARY KEY, directory TEXT NOT NULL, project TEXT NOT NULL, created INTEGER NOT NULL
   );
   CREATE INDEX lists_by_project ON lists (project, id);
   CREATE TABLE sessions (session TEXT PRIMARY KEY, list INTEGER NOT NULL REFERENCES lists (id));
   CREATE TABLE todos (
     position INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, list INTEGER NOT NULL REFERENCES lists (id),
     title TEXT NOT NULL, detail TEXT, state TEXT NOT NULL, reason TEXT
   );
   CREATE INDEX todos_by_list ON todos (list, position);
   CREATE TABLE log (
     seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
     list INTEGER NOT NULL, todo TEXT, was TEXT, now TEXT, reason TEXT
   );
   CREATE TABLE requests (id TEXT PRIMARY KEY, command TEXT NOT NULL, answer TEXT NOT NULL);`,
  // loaded: the list this one continues. source: the old notes file it was read from; continues: the file that one names.
  `ALTER TABLE lists ADD COLUMN title TEXT;
   ALTER TABLE lists ADD COLUMN loaded INTEGER REFERENCES lists (id);
   ALTER TABLE lists ADD COLUMN source TEXT;
   ALTER TABLE lists ADD COLUMN continues TEXT;
   CREATE INDEX lists_by_loaded ON lists (loaded);
   CREATE UNIQUE INDEX lists_by_source ON lists (source);
   CREATE INDEX log_by_list ON log (list, at);
   CREATE TABLE kept (position INTEGER PRIMARY KEY, list INTEGER NOT NULL REFERENCES lists (id), text TEXT NOT NULL);
   CREATE INDEX kept_by_list ON kept (list, position);`,
  // log.session: the conversation that made the change. sessions.told: the last log row its agent knows about.
  `ALTER TABLE log ADD COLUMN session TEXT;
   ALTER TABLE sessions ADD COLUMN told INTEGER NOT NULL DEFAULT 0;`,
  // reminded: the last log row when its agent was last reminded at the end of a turn.
  `ALTER TABLE sessions ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0;`,
  // sent: when the note went to an agent; NULL while it waits.
  `CREATE TABLE notes (
     id INTEGER PRIMARY KEY, list INTEGER NOT NULL REFERENCES lists (id), quote TEXT NOT NULL, text TEXT NOT NULL, sent INTEGER
   );
   CREATE INDEX notes_by_list ON notes (list, id);`,
  // removed: when the user removed it; NULL while it counts.
  `ALTER TABLE notes ADD COLUMN row TEXT;
   ALTER TABLE notes ADD COLUMN at INTEGER;
   ALTER TABLE notes ADD COLUMN removed INTEGER;
   ALTER TABLE kept ADD COLUMN removed INTEGER;`,
]

// One database, so that a change, its log row and its request id are saved together or not at all.
export function openLists(root: string): Database {
  const dir = join(root, '.lists')
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
  } catch (error) {
    throw new ListError(`this command may not write ${dir} (${(error as { code?: string }).code}). If you run in a sandbox, ask the user to allow it.`)
  }
  const db = new Database(join(dir, 'lists.sqlite'), { strict: true })
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    if (version(db) < SCHEMA.length) {
      db.transaction(() => {
        for (const step of SCHEMA.slice(version(db))) db.exec(step)
        db.exec(`PRAGMA user_version = ${SCHEMA.length}`)
      }).immediate()
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function version(db: Database): number {
  return db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version
}

// directory: the top of the worktree, or cwd outside git. project: the same for every worktree of one repository.
type Place = { directory: string; project: string }

function placeOf(cwd: string): Place {
  const here = realpathSync(cwd)
  const git = spawnSync('git', ['-C', here, 'rev-parse', '--show-toplevel', '--git-common-dir'], { encoding: 'utf8' })
  const [top, common] = git.status === 0 ? git.stdout.split('\n') : []
  if (!top || !common) return { directory: here, project: here }
  return { directory: realpathSync(top), project: realpathSync(resolve(here, common)) }
}

// The conversation's own list; in a plain terminal, the newest list of the project.
function currentList(db: Database, caller: Caller): number | undefined {
  if (caller.session !== undefined) {
    return db.query<{ list: number }, [string]>('SELECT list FROM sessions WHERE session = ?').get(caller.session)?.list
  }
  return db.query<{ id: number }, [string]>('SELECT id FROM lists WHERE project = ? AND source IS NULL ORDER BY id DESC LIMIT 1')
    .get(placeOf(caller.cwd).project)?.id
}

function ensureList(db: Database, caller: Caller): number {
  const current = currentList(db, caller)
  if (current !== undefined) return current
  const { directory, project } = placeOf(caller.cwd)
  const list = Number(db.run('INSERT INTO lists (directory, project, created) VALUES (?, ?, ?)', [directory, project, Date.now()]).lastInsertRowid)
  if (caller.session !== undefined) db.run('INSERT INTO sessions (session, list) VALUES (?, ?)', [caller.session, list])
  return list
}

// The list, then the one it loaded, then the one that one loaded.
function chainOf(db: Database, list: number): number[] {
  return db.query<{ id: number }, [number]>(`
    WITH RECURSIVE chain (id, depth) AS (
      SELECT ?1, 0 UNION ALL SELECT loaded, depth + 1 FROM lists JOIN chain USING (id) WHERE loaded IS NOT NULL
    ) SELECT id FROM chain ORDER BY depth`).all(list).map(row => row.id)
}

// Runs one change. A request id seen before answers what it answered then, and changes nothing.
function change<T>(db: Database, caller: Caller, command: unknown[], run: () => T): T {
  return db.transaction(() => {
    const { request } = caller
    if (request === undefined) return run()
    const sent = JSON.stringify(command)
    const past = db.query<{ command: string; answer: string }, [string]>('SELECT command, answer FROM requests WHERE id = ?').get(request)
    if (past !== null) {
      if (past.command !== sent) throw new ListError(`request ${request} was already used for something else`)
      return JSON.parse(past.answer) as T
    }
    const answer = run()
    db.run('INSERT INTO requests (id, command, answer) VALUES (?, ?, ?)', [request, sent, JSON.stringify(answer)])
    return answer
  }).immediate()
}

type Entry = { action: string; list: number; todo?: string; was?: string | null; now?: string | null; reason?: string | null }

function record(db: Database, caller: Caller, { action, list, todo, was, now, reason }: Entry): void {
  db.run('INSERT INTO log (at, actor, session, action, list, todo, was, now, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [Date.now(), caller.actor, caller.session ?? null, action, list, todo ?? null, was ?? null, now ?? null, reason ?? null])
}

function takenIds(db: Database): Set<string> {
  return new Set(db.query<{ id: string }, []>('SELECT id FROM todos').all().map(todo => todo.id))
}

function insertTodo(db: Database, list: number, { id, title, detail, state, reason }: Todo): void {
  db.run('INSERT INTO todos (id, list, title, detail, state, reason) VALUES (?, ?, ?, ?, ?, ?)', [id, list, title, detail, state, reason])
}

export function addTodo(db: Database, caller: Caller, title: string, detail: string | null): Todo {
  return change(db, caller, ['todo.add', title, detail], () => {
    const list = ensureList(db, caller)
    const todo: Todo = { id: idFor(title, takenIds(db)), title, detail, state: 'new', reason: null }
    insertTodo(db, list, todo)
    record(db, caller, { action: 'todo.add', list, todo: todo.id, now: todo.state })
    return todo
  })
}

export function setTodo(db: Database, caller: Caller, id: string, state: Move, reason: string | null): Todo {
  return change(db, caller, ['todo.set', id, state, reason], () => {
    const found = db.query<Todo & { list: number }, [string]>(`SELECT ${TODO}, list FROM todos WHERE id = ?`).get(id)
    if (found === null) throw new ListError(`no todo has the id ${id}`)
    const { list, ...before } = found
    if (before.state === state && before.reason === reason) return before
    db.run('UPDATE todos SET state = ?, reason = ? WHERE id = ?', [state, reason, id])
    record(db, caller, { action: 'todo.set', list, todo: id, was: before.state, now: state, reason })
    return { ...before, state, reason }
  })
}

export function addNote(db: Database, caller: Caller, note: Omit<Note, 'id'>): Note {
  const { quote, text, row, at } = note
  return change(db, caller, ['note.add', quote, text, row, at], () => {
    const list = ensureList(db, caller)
    const id = Number(db.run('INSERT INTO notes (list, quote, text, row, at) VALUES (?, ?, ?, ?, ?)', [list, quote, text, row, at]).lastInsertRowid)
    record(db, caller, { action: 'note.add', list, now: text })
    return { id, ...note }
  })
}

export function keepText(db: Database, caller: Caller, text: string): Kept {
  return change(db, caller, ['keep', text], () => {
    const list = ensureList(db, caller)
    const id = Number(db.run('INSERT INTO kept (list, text) VALUES (?, ?)', [list, text]).lastInsertRowid)
    record(db, caller, { action: 'keep', list, now: text })
    return { id, text }
  })
}

// The notes and kept texts are the user's words: an agent adds one when asked, and changes none.
function changeOwn(db: Database, caller: Caller, noun: 'note' | 'keep', verb: string, id: number, text: string | null, write: (list: number) => void): { id: number } {
  if (caller.actor !== 'human') throw new ListError('only the user changes or removes a note or a kept text')
  return change(db, caller, [`${noun}.${verb}`, id, text], () => {
    const found = db.query<{ list: number }, [number]>(noun === 'note' ? 'SELECT list FROM notes WHERE id = ?' : 'SELECT list FROM kept WHERE position = ?').get(id)
    if (found === null) throw new ListError(`no ${noun === 'note' ? 'note' : 'kept text'} has the id ${id}`)
    write(found.list)
    record(db, caller, { action: `${noun}.${verb}`, list: found.list, was: `${id}`, now: text })
    return { id }
  })
}

export function editNote(db: Database, caller: Caller, id: number, text: string): { id: number } {
  return changeOwn(db, caller, 'note', 'edit', id, text, () => {
    if (db.run('UPDATE notes SET text = ? WHERE id = ? AND sent IS NULL', [text, id]).changes === 0) throw new ListError(`note ${id} is already sent`)
  })
}

export function removeOwn(db: Database, caller: Caller, noun: 'note' | 'keep', id: number): { id: number } {
  return changeOwn(db, caller, noun, 'remove', id, null, () => {
    if (noun === 'keep') db.run('UPDATE kept SET removed = ? WHERE position = ?', [Date.now(), id])
    else if (db.run('UPDATE notes SET removed = ? WHERE id = ? AND sent IS NULL', [Date.now(), id]).changes === 0) throw new ListError(`note ${id} is already sent`)
  })
}

// A removed or sent note waits again; a removed kept text is kept again.
export function restoreOwn(db: Database, caller: Caller, noun: 'note' | 'keep', id: number): { id: number } {
  return changeOwn(db, caller, noun, 'restore', id, null, () =>
    db.run(noun === 'note' ? 'UPDATE notes SET removed = NULL, sent = NULL WHERE id = ?' : 'UPDATE kept SET removed = NULL WHERE position = ?', [id]))
}

function isOpen(todo: Todo): boolean {
  return todo.state !== 'done' && todo.state !== 'dropped'
}

// Loaded todos first, each list's in the order they were added.
function todosOf(db: Database, chain: readonly number[]): Todo[] {
  return chain.toReversed().flatMap(list => db.query<Todo, [number]>(`SELECT ${TODO} FROM todos WHERE list = ? ORDER BY position`).all(list))
}

function keptOf(db: Database, chain: readonly number[]): Kept[] {
  return chain.toReversed().flatMap(list => db.query<Kept, [number]>('SELECT position AS id, text FROM kept WHERE list = ? AND removed IS NULL ORDER BY position').all(list))
}

function waitingOf(db: Database, chain: readonly number[]): Note[] {
  return chain.toReversed().flatMap(list => db.query<Note, [number]>(`SELECT ${NOTE} FROM notes WHERE list = ? AND sent IS NULL AND removed IS NULL ORDER BY id`).all(list))
}

function titleOf(db: Database, chain: readonly number[]): string | null {
  for (const list of chain) {
    const title = db.query<{ title: string | null }, [number]>('SELECT title FROM lists WHERE id = ?').get(list)?.title
    if (title) return title
  }
  return null
}

// The conversation's todos with those of the notes it loaded; the closed ones only with `all`.
export function listTodos(db: Database, caller: Caller, all: boolean): Todo[] {
  const list = currentList(db, caller)
  return list === undefined ? [] : todosOf(db, chainOf(db, list)).filter(todo => all || isOpen(todo))
}

function viewOf(db: Database, list: number, elsewhere = 0): View {
  const chain = chainOf(db, list)
  const todos = todosOf(db, chain)
  const count = (state: State) => todos.filter(todo => todo.state === state).length
  return { title: titleOf(db, chain), todos: todos.filter(isOpen), kept: keptOf(db, chain).map(kept => kept.text), waiting: waitingOf(db, chain).length, done: count('done'), dropped: count('dropped'), elsewhere }
}

// The agent of this conversation knows about every change so far.
function tell(db: Database, caller: Caller): void {
  db.run('UPDATE sessions SET told = (SELECT max(seq) FROM log) WHERE session = ?', [caller.session ?? null])
}

// What a resumed or compacted conversation works on.
export function fullContext(db: Database, caller: Caller): View | null {
  return change(db, caller, ['context.full'], () => {
    const list = currentList(db, caller)
    if (list === undefined) return null
    tell(db, caller)
    return viewOf(db, list)
  })
}

// The todos of the conversation's list that someone else changed since its agent was last told, and the notes that wait.
// The user is someone else, also with the conversation's --session.
// The notes wait until markSent, so that an answer nobody read does not lose them.
export function changedContext(db: Database, caller: Caller): { todos: Todo[]; notes: Note[] } {
  return change(db, caller, ['context.changes'], () => {
    const list = currentList(db, caller)
    if (list === undefined) return { todos: [], notes: [] }
    const chain = chainOf(db, list)
    const notes = waitingOf(db, chain)
    const changed = new Set(chain.flatMap(id => db.query<{ todo: string }, [number, string]>(`
      SELECT todo FROM log WHERE list = ?1 AND (session IS NOT ?2 OR actor = 'human') AND todo IS NOT NULL
        AND seq > (SELECT told FROM sessions WHERE session = ?2)`).all(id, caller.session!).map(row => row.todo)))
    if (changed.size === 0) return { todos: [], notes }
    tell(db, caller)
    return { todos: todosOf(db, chain).filter(todo => changed.has(todo.id)), notes }
  })
}

export function markSent(db: Database, notes: readonly Note[]): void {
  db.transaction(() => {
    for (const { id } of notes) db.run('UPDATE notes SET sent = ? WHERE id = ?', [Date.now(), id])
  }).immediate()
}

// Hands the waiting notes over: whoever asks first gets them.
export function sendNotes(db: Database, caller: Caller): Note[] {
  return change(db, caller, ['note.send'], () => {
    const list = currentList(db, caller)
    const notes = list === undefined ? [] : waitingOf(db, chainOf(db, list))
    markSent(db, notes)
    return notes
  })
}

// What the user sees of a conversation: its title, how many todos are open and how many of those are stuck, the notes
// that wait, the kept texts, and what the notes it loaded last brought.
export type Held = { title: string; open: number; stuck: number; notes: Note[]; kept: Kept[]; loaded: Loaded | null }

export function heldOf(db: Database, caller: Caller): Held {
  const list = currentList(db, caller)
  if (list === undefined) return { title: '', open: 0, stuck: 0, notes: [], kept: [], loaded: null }
  const chain = chainOf(db, list)
  const todos = todosOf(db, chain).filter(isOpen)
  return {
    title: headline(titleOf(db, chain), todos, []),
    open: todos.length,
    stuck: todos.filter(todo => todo.state === 'stuck').length,
    notes: waitingOf(db, chain),
    kept: keptOf(db, chain),
    loaded: loadedOf(db, list),
  }
}

function loadedOf(db: Database, list: number): Loaded | null {
  const load = db.query<{ loaded: number; id: number; at: number }, [number]>(`
    SELECT loaded, seq AS id, at FROM lists JOIN log ON log.list = lists.id AND action = 'notes.load'
    WHERE lists.id = ? AND loaded IS NOT NULL ORDER BY seq DESC LIMIT 1`).get(list)
  if (load === null) return null
  const { title, todos, kept } = viewOf(db, load.loaded)
  const notes = waitingOf(db, chainOf(db, load.loaded)).map(note => note.text)
  return { id: load.id, at: load.at, title: headline(title, todos, [...kept, ...notes]), todos: todos.map(todo => todo.title), kept, notes }
}

// What the conversation's agent left open at the end of a turn. Each change is reminded of once.
// isTitleOld: it changed a todo after it last wrote the title. working: the todos it set to working and left there.
export function turnEnd(db: Database, caller: Caller): { isTitleOld: boolean; working: Todo[] } {
  return change(db, caller, ['turn-end'], () => {
    const nothing = { isTitleOld: false, working: [] }
    const list = currentList(db, caller)
    if (list === undefined) return nothing
    const last = db.query<{ moved: number; titled: number; reminded: number }, [string]>(`
      SELECT coalesce(max(CASE WHEN todo IS NOT NULL AND actor <> 'human' THEN seq END), 0) AS moved,
        coalesce(max(CASE WHEN action = 'notes.title' THEN seq END), 0) AS titled,
        (SELECT reminded FROM sessions WHERE session = ?1) AS reminded
      FROM log WHERE session = ?1`).get(caller.session!)!
    if (last.moved <= last.reminded) return nothing
    const mine = new Set(db.query<{ todo: string }, [string, number]>(`
      SELECT todo FROM log AS own WHERE session = ? AND actor <> 'human' AND seq > ? AND seq = (SELECT max(seq) FROM log WHERE todo = own.todo)`)
      .all(caller.session!, last.reminded).map(row => row.todo))
    db.run('UPDATE sessions SET reminded = ? WHERE session = ?', [last.moved, caller.session!])
    return {
      isTitleOld: last.moved > last.titled,
      working: todosOf(db, chainOf(db, list)).filter(todo => todo.state === 'working' && mine.has(todo.id)),
    }
  })
}

const STATES: Record<Status, State> = { todo: 'new', 'in-progress': 'working', blocked: 'stuck', paused: 'stuck', done: 'done', declined: 'dropped' }

// An old notes file. A todo without an id has id undefined.
type OldFile = { sessions: readonly string[]; continues: string | null; kept: string[]; todos: (Omit<Todo, 'id'> & { id: string | undefined })[] }

function readOld(root: string, name: string): OldFile {
  const parsed = sections(readFileSync(join(root, name), 'utf8'))
  return {
    sessions: parsed.sessions,
    continues: parsed.continuation === undefined ? null : basename(parsed.continuation),
    // Each kept text opens with the tag of who said it.
    kept: parsed.important.split(/^\[(?:AI_AGENT|USER)\] /m).map(text => text.trim()).filter(text => text !== ''),
    todos: items(parsed.todo).map(item => ({
      id: item.id,
      title: item.label ?? item.text,
      detail: item.label === undefined ? null : item.text,
      state: STATES[item.status],
      reason: item.status === 'paused' ? item.reason || 'paused in the old notes' : item.status === 'blocked' ? 'blocked in the old notes' : null,
    })),
  }
}

// The old files of a project, newest first: they carry only the name of the folder they were written in.
function oldFiles(root: string, { directory, project }: Place): string[] {
  const names = new Set([basename(directory), basename(project) === '.git' ? basename(dirname(project)) : basename(project)])
  return newestFirst(readdirSync(root)).filter(name => names.has(nameParts(name)!.project))
}

const stem = (file: string) => file.replace(/\.md$/, '')

function writtenAt(file: string): number {
  const { date, time } = nameParts(file)!
  return new Date(`${date}T${time}:00`).getTime()
}

// A title of one or two words says too little: the first open todo follows it. Japanese has no spaces, so its length counts too.
function headline(title: string | null, todos: readonly { title: string }[], texts: readonly string[]): string {
  const first = todos[0]?.title
  if (title === null) return first ?? texts[0]?.split('\n')[0] ?? ''
  const isShort = title.split(/\s+/).length <= 2 && columnsOf(title) <= SHORT_TITLE
  return isShort && first !== undefined ? `${title}: ${first}` : title
}

// The project's earlier conversations that hold an open todo, a kept text or a waiting note, newest first. One that another conversation
// loaded is left out: that conversation is offered in its place.
function* previousNotes(db: Database, root: string, caller: Caller): Generator<Previous> {
  const place = placeOf(caller.cwd)
  const own = currentList(db, caller)
  const mine = new Set(caller.session === undefined || own === undefined ? [] : chainOf(db, own))
  const heads = db.query<{ id: number; at: number }, [string]>(`
    SELECT id, max(created, coalesce((SELECT max(at) FROM log WHERE log.list = lists.id), 0)) AS at
    FROM lists WHERE project = ? AND id NOT IN (SELECT loaded FROM lists WHERE loaded IS NOT NULL) ORDER BY at DESC, id DESC`).all(place.project)
  const imported = db.query<{ source: string | null; continues: string | null }, []>('SELECT source, continues FROM lists WHERE source IS NOT NULL').all()
  const hidden = new Set(imported.flatMap(row => [row.source, row.continues]))
  const candidates = [
    ...heads.map(head => ({ ...head, file: undefined })),
    ...oldFiles(root, place).map(file => ({ id: 0, at: writtenAt(file), file })),
  ].sort((a, b) => b.at - a.at)
  for (const { id, at, file } of candidates) {
    if (file === undefined) {
      const chain = chainOf(db, id)
      if (chain.some(list => mine.has(list))) continue
      const { title, todos, kept } = viewOf(db, id)
      const waiting = waitingOf(db, chain)
      if (todos.length + kept.length + waiting.length === 0) continue
      const texts = [...kept, ...waiting.map(note => note.text)]
      yield { id: `n${id}`, at, title: headline(title, todos, texts), open: todos.length, kept: kept.length, waiting: waiting.length }
    } else if (!hidden.has(file)) {
      const old = readOld(root, file)
      hidden.add(old.continues)
      const open = old.todos.filter(todo => todo.state !== 'done' && todo.state !== 'dropped')
      const isMine = caller.session !== undefined && old.sessions.includes(caller.session)
      if (!isMine && open.length + old.kept.length > 0) yield { id: stem(file), at, title: headline(null, open, old.kept), open: open.length, kept: old.kept.length, waiting: 0 }
    }
  }
}

export function listNotes(db: Database, root: string, caller: Caller, all: boolean): { notes: Previous[]; more: boolean } {
  const notes: Previous[] = []
  for (const note of previousNotes(db, root, caller)) {
    if (!all && notes.length === OFFERED) return { notes, more: true }
    notes.push(note)
  }
  return { notes, more: false }
}

// Reads an old file into a list of its own. The file is not changed. A todo the store already holds stays where it is.
function importOld(db: Database, root: string, file: string, place: Place): { list: number; elsewhere: number } {
  const old = readOld(root, file)
  const list = Number(db.run('INSERT INTO lists (directory, project, created, source, continues) VALUES (?, ?, ?, ?, ?)',
    [place.directory, place.project, writtenAt(file), file, old.continues]).lastInsertRowid)
  const taken = takenIds(db)
  let elsewhere = 0
  for (const todo of old.todos) {
    if (todo.id !== undefined && taken.has(todo.id)) {
      if (todo.state !== 'done' && todo.state !== 'dropped') elsewhere++
      continue
    }
    const id = todo.id ?? idFor(todo.detail ?? todo.title, taken)
    taken.add(id)
    insertTodo(db, list, { ...todo, id })
  }
  for (const text of old.kept) db.run('INSERT INTO kept (list, text) VALUES (?, ?)', [list, text])
  return { list, elsewhere }
}

function findNotes(db: Database, root: string, place: Place, id: string): { list: number; elsewhere: number } {
  const number = /^n(\d+)$/.exec(id)?.[1]
  const stored = db.query<{ id: number }, [number, string, string]>('SELECT id FROM lists WHERE (id = ? OR source = ?) AND project = ?')
    .get(Number(number ?? 0), `${id}.md`, place.project)
  if (stored !== null) return { list: stored.id, elsewhere: 0 }
  const file = oldFiles(root, place).find(name => stem(name) === id)
  if (file === undefined) throw new ListError(`no notes have the id ${id} in this directory; see notes-keeping notes list`)
  return importOld(db, root, file, place)
}

// The conversation's list continues the loaded one from now on. id: an ID, or the number the previous notes are listed under. Nothing is copied, so unloading undoes it exactly.
export function loadNotes(db: Database, root: string, caller: Caller, id: string | undefined): View {
  return change(db, caller, ['notes.load', id ?? null], () => {
    const isNumber = id !== undefined && /^\d+$/.test(id)
    const wanted = id !== undefined && !isNumber ? id : listNotes(db, root, caller, isNumber).notes[Number(id ?? 1) - 1]?.id
    if (wanted === undefined) throw new ListError(isNumber ? `no previous notes have the number ${id} in this directory; see notes-keeping notes list` : 'no previous notes for this directory')
    const { list: found, elsewhere } = findNotes(db, root, placeOf(caller.cwd), wanted)
    const list = ensureList(db, caller)
    if (found === list) throw new ListError(`${wanted} is this same conversation`)
    if (chainOf(db, found).includes(list)) throw new ListError(`${wanted} already continues this conversation`)
    db.run('UPDATE lists SET loaded = ? WHERE id = ?', [found, list])
    record(db, caller, { action: 'notes.load', list, now: `n${found}` })
    tell(db, caller)
    return viewOf(db, list, elsewhere)
  })
}

export function unloadNotes(db: Database, caller: Caller): View {
  return change(db, caller, ['notes.unload'], () => {
    const list = currentList(db, caller)
    const loaded = list === undefined ? null : db.query<{ loaded: number | null }, [number]>('SELECT loaded FROM lists WHERE id = ?').get(list)!.loaded
    if (list === undefined || loaded === null) throw new ListError('no notes are loaded')
    db.run('UPDATE lists SET loaded = NULL WHERE id = ?', [list])
    record(db, caller, { action: 'notes.unload', list, was: `n${loaded}` })
    return viewOf(db, list)
  })
}

export function titleNotes(db: Database, caller: Caller, title: string): { title: string } {
  return change(db, caller, ['notes.title', title], () => {
    const list = ensureList(db, caller)
    db.run('UPDATE lists SET title = ? WHERE id = ?', [title, list])
    record(db, caller, { action: 'notes.title', list, now: title })
    return { title }
  })
}

// What an agent reads after a load. Over `limit` characters the oldest todos become a count, then the oldest kept texts.
export function viewText(view: View, limit: number): string {
  const closed = [view.done > 0 ? `${view.done} done` : '', view.dropped > 0 ? `${view.dropped} dropped` : ''].filter(part => part !== '')
  const render = (skippedTodos: number, skippedKept: number) => [
    ...(view.title === null ? [] : [`Where it stands: ${view.title}`]),
    `Open todos: ${view.todos.length}`,
    ...(skippedTodos === 0 ? [] : [`${skippedTodos} older todos are not shown: notes-keeping todo list`]),
    ...view.todos.slice(skippedTodos).map(todoLine),
    ...(view.kept.length === 0 ? [] : [`Kept texts: ${view.kept.length}`]),
    ...(skippedKept === 0 ? [] : [`${skippedKept} older kept texts are not shown.`]),
    ...view.kept.slice(skippedKept).map(text => `- ${text.replaceAll('\n', '\n  ')}`),
    ...(view.waiting === 0 ? [] : [`Notes waiting: ${view.waiting}. They come with the user's next message.`]),
    ...(closed.length === 0 ? [] : [`Closed: ${closed.join(', ')}.`]),
    ...(view.elsewhere === 0 ? [] : [`${view.elsewhere} open todos of these notes are already in another conversation's list.`]),
  ].join('\n')
  let todos = 0
  let kept = 0
  let text = render(0, 0)
  while (text.length > limit && (todos < view.todos.length || kept < view.kept.length)) {
    if (todos < view.todos.length) todos++
    else kept++
    text = render(todos, kept)
  }
  return text
}
