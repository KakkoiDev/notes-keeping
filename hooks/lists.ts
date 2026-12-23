import { Database } from 'bun:sqlite'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { idFor } from './todo'

// new: nobody started it. stuck always has a reason. done and dropped are closed.
export const MOVES = ['working', 'stuck', 'done', 'dropped'] as const
export type Move = typeof MOVES[number]
export type State = 'new' | Move
export type Todo = { id: string; title: string; detail: string | null; state: State; reason: string | null }
// Who calls and from where. session: the harness's conversation id; undefined in a plain terminal.
export type Caller = { cwd: string; session: string | undefined; actor: string; request: string | undefined }

export class ListError extends Error {}

const TODO = 'id, title, detail, state, reason'

// One database, so that a change, its log row and its request id are saved together or not at all.
export function openLists(root: string): Database {
  const dir = join(root, '.lists')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const db = new Database(join(dir, 'lists.sqlite'), { strict: true })
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    if (version(db) === 0) {
      db.transaction(() => {
        if (version(db) !== 0) return
        db.exec(`
          CREATE TABLE lists (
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
          CREATE TABLE requests (id TEXT PRIMARY KEY, command TEXT NOT NULL, answer TEXT NOT NULL);
          PRAGMA user_version = 1;
        `)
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
function placeOf(cwd: string): { directory: string; project: string } {
  const here = realpathSync(cwd)
  const git = spawnSync('git', ['-C', here, 'rev-parse', '--show-toplevel', '--git-common-dir'], { encoding: 'utf8' })
  const [top, common] = git.status === 0 ? git.stdout.split('\n') : []
  if (!top || !common) return { directory: here, project: here }
  return { directory: realpathSync(top), project: realpathSync(resolve(here, common)) }
}

// The name of a project: the repository's folder, or the folder itself outside git.
export function projectName(project: string): string {
  return basename(project) === '.git' ? basename(dirname(project)) : basename(project)
}

// The conversation's own list; in a plain terminal, the newest list of the project.
function currentList(db: Database, caller: Caller): number | undefined {
  if (caller.session !== undefined) {
    return db.query<{ list: number }, [string]>('SELECT list FROM sessions WHERE session = ?').get(caller.session)?.list
  }
  return db.query<{ id: number }, [string]>('SELECT id FROM lists WHERE project = ? ORDER BY id DESC LIMIT 1').get(placeOf(caller.cwd).project)?.id
}

function ensureList(db: Database, caller: Caller): number {
  const current = currentList(db, caller)
  if (current !== undefined) return current
  const { directory, project } = placeOf(caller.cwd)
  const list = Number(db.run('INSERT INTO lists (directory, project, created) VALUES (?, ?, ?)', [directory, project, Date.now()]).lastInsertRowid)
  if (caller.session !== undefined) db.run('INSERT INTO sessions (session, list) VALUES (?, ?)', [caller.session, list])
  return list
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

function record(db: Database, caller: Caller, row: { action: string; list: number; todo: string; was: State | null; now: State; reason: string | null }): void {
  db.run('INSERT INTO log (at, actor, action, list, todo, was, now, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [Date.now(), caller.actor, row.action, row.list, row.todo, row.was, row.now, row.reason])
}

export function addTodo(db: Database, caller: Caller, title: string, detail: string | null): Todo {
  return change(db, caller, ['todo.add', title, detail], () => {
    const list = ensureList(db, caller)
    const taken = new Set(db.query<{ id: string }, []>('SELECT id FROM todos').all().map(todo => todo.id))
    const todo: Todo = { id: idFor(title, taken), title, detail, state: 'new', reason: null }
    db.run('INSERT INTO todos (id, list, title, detail, state, reason) VALUES (?, ?, ?, ?, ?, ?)', [todo.id, list, title, detail, todo.state, null])
    record(db, caller, { action: 'todo.add', list, todo: todo.id, was: null, now: todo.state, reason: null })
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

// The current list's todos in the order they were added; the closed ones only with `all`.
export function listTodos(db: Database, caller: Caller, all: boolean): Todo[] {
  const list = currentList(db, caller)
  if (list === undefined) return []
  return db.query<Todo, [number]>(`SELECT ${TODO} FROM todos WHERE list = ? ${all ? '' : "AND state NOT IN ('done', 'dropped')"} ORDER BY position`).all(list)
}
