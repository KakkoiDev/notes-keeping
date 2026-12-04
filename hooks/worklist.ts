import { Database } from 'bun:sqlite'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { newestFirst, sections } from './notes'
import { EMPTY, STATUSES, bridgeMoves, format, idFor, keyOf, parse, withIds, type Status } from './todo'

const DESTINATIONS = ['private', 'team'] as const
type Destination = typeof DESTINATIONS[number]
type Fields = { title: string; status: Status; date: string | null; destination: Destination }
// assignee is read from Notion only. reason stays local.
export type Row = Fields & { id: string; reason: string | null; assignee: string | null }
export type SyncState = { state: 'pending' | 'synced' | 'needs-attention'; url: string | null; error: string | null }
export type Task = Row & { sync: SyncState | null }
type NoteTask = Pick<Task, 'id' | 'title' | 'status' | 'reason'>
export type Source = 'cli' | 'claude' | 'dashboard' | 'notes' | 'bridge' | 'notion'
export type Operation =
  | { kind: 'list'; openOnly?: boolean }
  | { kind: 'create'; fields: Fields }
  | { kind: 'edit'; id: string; fields: Partial<Fields> }
// The fields published to a team data source. Everything else on a task stays local.
export const SHARED = ['title', 'status', 'date'] as const
export type Shared = Pick<Fields, typeof SHARED[number]>

export class TaskError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

export function notesDirectory(): string {
  return resolve(process.env.NOTES_KEEPING_DIR || join(homedir(), '.notes-keeping'))
}

export function taskFields(input: unknown): Partial<Fields> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new TaskError('Task fields must be a JSON object.')
  const fields: Partial<Fields> = {}
  for (const [key, value] of Object.entries(input)) {
    switch (key) {
      case 'title':
        if (typeof value !== 'string' || value.trim() === '' || value.trim().length > 1000 || /[\u0000-\u001f\u007f]/.test(value)) {
          throw new TaskError('Title must be a single line of 1 to 1,000 characters.')
        }
        fields.title = value.trim()
        break
      case 'status':
        if (!STATUSES.includes(value)) throw new TaskError(`Status must be one of ${STATUSES.join(', ')}.`)
        fields.status = value
        break
      case 'date': {
        const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : undefined
        if (value !== null && (date === undefined || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value || date.getUTCFullYear() === 0)) {
          throw new TaskError('Use a date in YYYY-MM-DD format or clear the date.')
        }
        fields.date = value
        break
      }
      case 'destination':
        if (!DESTINATIONS.includes(value)) throw new TaskError('Destination must be private or team.')
        fields.destination = value
        break
      default:
        throw new TaskError(`Unknown task field: ${key}.`)
    }
  }
  return fields
}

export function createTask(input: unknown): Operation {
  const { title, status = 'todo', date = null, destination = 'private' } = taskFields(input)
  if (title === undefined) throw new TaskError('Title is required.')
  return { kind: 'create', fields: { title, status, date, destination } }
}

export function editTask(id: string, input: unknown): Operation {
  if (!/^[a-z0-9]+$/.test(id)) throw new TaskError('Invalid task ID.')
  return { kind: 'edit', id, fields: taskFields(input) }
}

function taskItems(todo: string): NoteTask[] {
  return withIds(parse(todo)).flatMap(line => 'item' in line ? [{
    id: line.item.id!, title: line.item.text, status: line.item.status, reason: line.item.reason ?? null,
  }] : [])
}

export function shared(task: Shared): Shared {
  return { title: task.title, status: task.status, date: task.date }
}

export function sharingConfigured(root: string): boolean {
  return existsSync(join(root, '.worklist', 'notion.json'))
}

export function openStore(root: string): Database {
  const dir = join(root, '.worklist')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const db = new Database(join(dir, 'tasks.sqlite'), { strict: true })
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL,
        date TEXT, destination TEXT NOT NULL, reason TEXT
      );
      CREATE TABLE IF NOT EXISTS journal (
        seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, action TEXT NOT NULL,
        task_id TEXT NOT NULL, source TEXT NOT NULL, before TEXT, after TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS journal_by_task ON journal (task_id, seq);
      CREATE TABLE IF NOT EXISTS notes (
        path TEXT PRIMARY KEY, version TEXT NOT NULL, snapshot TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bridge_reports (
        bridge TEXT NOT NULL, task_id TEXT NOT NULL, report TEXT NOT NULL,
        PRIMARY KEY (bridge, task_id)
      );
      CREATE TABLE IF NOT EXISTS links (
        task_id TEXT PRIMARY KEY, page_id TEXT UNIQUE, url TEXT, confirmed TEXT,
        attention TEXT, remote TEXT, error TEXT
      );
      CREATE TABLE IF NOT EXISTS outbox (task_id TEXT PRIMARY KEY, rev INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
    if (!db.query<{ name: string }, []>('PRAGMA table_info(tasks)').all().some(column => column.name === 'assignee')) {
      db.exec('ALTER TABLE tasks ADD COLUMN assignee TEXT')
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

const COLUMNS = 'id, title, status, date, destination, reason, assignee'

export function allTasks(db: Database, openOnly = false): Row[] {
  const filter = openOnly ? "WHERE status NOT IN ('done', 'declined')" : ''
  return db.query<Row, []>(`SELECT ${COLUMNS} FROM tasks ${filter} ORDER BY rowid`).all()
}

export function findTask(db: Database, id: string): Row | null {
  return db.query<Row, [string]>(`SELECT ${COLUMNS} FROM tasks WHERE id = ?`).get(id)
}

export function enqueue(db: Database, id: string): void {
  db.run('INSERT INTO outbox (task_id, rev) VALUES (?, 1) ON CONFLICT (task_id) DO UPDATE SET rev = rev + 1', [id])
  db.run('INSERT INTO links (task_id) VALUES (?) ON CONFLICT (task_id) DO NOTHING', [id])
}

// A team task's shared edit is queued for Notion in the same transaction as the change.
export function saveTask(db: Database, task: Row, before: Row | null, source: Source, sharing = false): Row {
  if (before !== null && task.title === before.title && task.status === before.status && task.date === before.date &&
      task.destination === before.destination && task.reason === before.reason && task.assignee === before.assignee) return before
  db.run(`INSERT INTO tasks (id, title, status, date, destination, reason, assignee) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET title = excluded.title, status = excluded.status, date = excluded.date,
    destination = excluded.destination, reason = excluded.reason, assignee = excluded.assignee`,
  [task.id, task.title, task.status, task.date, task.destination, task.reason, task.assignee])
  db.run('INSERT INTO journal (at, action, task_id, source, before, after) VALUES (?, ?, ?, ?, ?, ?)',
    [Date.now(), before === null ? 'create' : 'edit', task.id, source, before === null ? null : JSON.stringify(before), JSON.stringify(task)])
  if (sharing && source !== 'notion' && task.destination === 'team' && (before === null || before.destination !== 'team' ||
      SHARED.some(field => task[field] !== before[field]))) enqueue(db, task.id)
  return task
}

function syncState(db: Database, id: string): SyncState | null {
  const link = db.query<{ page_id: string | null; url: string | null; attention: string | null; error: string | null; queued: number }, [string]>(
    'SELECT page_id, url, attention, error, EXISTS (SELECT 1 FROM outbox WHERE outbox.task_id = links.task_id) AS queued FROM links WHERE task_id = ?').get(id)
  if (link === null) return null
  if (link.attention !== null) return { state: 'needs-attention', url: link.url, error: link.attention }
  if (link.queued === 1 || link.page_id === null) return { state: 'pending', url: link.url, error: link.error }
  return { state: 'synced', url: link.url, error: null }
}

export function withSync(db: Database, row: Row): Task {
  return { ...row, sync: syncState(db, row.id) }
}

function applyNote(db: Database, path: string, sharing: boolean): void {
  let stat
  try { stat = statSync(path, { bigint: true }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  if (!stat.isFile()) return
  const version = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  const stored = db.query<{ version: string; snapshot: string }, [string]>('SELECT version, snapshot FROM notes WHERE path = ?').get(path)
  if (stored?.version === version) return
  let markdown: string
  try { markdown = readFileSync(path, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  const current = taskItems(sections(markdown).todo)
  const previous: NoteTask[] = stored === null ? [] : JSON.parse(stored.snapshot)
  const prior = new Map(previous.map(item => [item.id, item]))
  for (const item of current) {
    const existing = findTask(db, item.id)
    const old = prior.get(item.id)
    if (existing === null) {
      saveTask(db, { ...item, date: null, destination: 'private', assignee: null }, null, 'notes')
    } else if (old !== undefined) {
      // Session notes stay independent. Merge only fields that actually changed in this note.
      const status = item.status === old.status ? existing.status : item.status
      saveTask(db, {
        ...existing,
        title: item.title === old.title ? existing.title : item.title,
        status,
        reason: status !== 'paused' ? null : item.reason === old.reason ? existing.reason : item.reason,
      }, existing, 'notes', sharing)
    }
  }
  db.run(`INSERT INTO notes (path, version, snapshot) VALUES (?, ?, ?)
    ON CONFLICT (path) DO UPDATE SET version = excluded.version, snapshot = excluded.snapshot`, [path, version, JSON.stringify(current)])
}

function syncNotes(db: Database, root: string, written?: string): void {
  const sharing = sharingConfigured(root)
  const named = newestFirst(readdirSync(root, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name))
  const known = db.query<{ path: string }, []>('SELECT path FROM notes').all()
  const paths = new Set([...named.map(name => join(root, name)), ...known.map(note => note.path)])
  if (written !== undefined) paths.add(written)
  for (const path of paths) applyNote(db, path, sharing)
}

export function recordNoteTasks(root: string, path: string, write: () => void): void {
  using db = openStore(root)
  // Save the old note snapshot first so a later read can recover a write interrupted after the file rename.
  db.transaction(() => syncNotes(db, root, path)).immediate()
  db.transaction(() => {
    write()
    applyNote(db, path, sharingConfigured(root))
  }).immediate()
}

type BridgeReport = { task?: string; status?: Status | null; reason?: string | null }
type BridgeReader = { path: string; read: (path: string, todo: string) => Record<string, BridgeReport> | undefined }

function syncBridge(db: Database, bridge: BridgeReader, sharing: boolean): void {
  const list = allTasks(db)
  if (list.length === 0) return
  const todo = format(list.map(task => ({ item: {
    id: task.id, text: task.title, status: task.status, reason: task.reason ?? undefined,
  } })))
  const reports = bridge.read(bridge.path, `# Todo\n\n${todo}\n`)
  if (reports === undefined) return
  const scope = JSON.stringify([bridge.path, process.env.FM_HOME, process.env.FM_ROOT])
  const previous = new Map(db.query<{ task_id: string; report: string }, [string]>(
    'SELECT task_id, report FROM bridge_reports WHERE bridge = ?').all(scope).map(row => [row.task_id, row.report]))
  const textReports = new Map(Object.entries(reports).filter(([key]) => !key.startsWith('id:')).map(([title, report]) => [keyOf(title), report]))
  for (const task of list) {
    // Existing links by ID win. Keep text links usable after a shared title edit.
    let link = reports[`id:${task.id}`] ?? textReports.get(keyOf(task.title))
    if (link === undefined && textReports.size > 0) {
      const titles = db.query<{ title: string }, [string]>(
        "SELECT json_extract(after, '$.title') AS title FROM journal WHERE task_id = ? GROUP BY title ORDER BY max(seq) DESC").all(task.id)
      link = titles.map(row => textReports.get(keyOf(row.title))).find(report => report !== undefined)
    }
    if (link === undefined) {
      if (previous.has(task.id)) db.run('DELETE FROM bridge_reports WHERE bridge = ? AND task_id = ?', [scope, task.id])
      continue
    }
    const { status, task: linked, reason } = link
    if (status != null && !STATUSES.includes(status)) continue
    const report = JSON.stringify([linked, status, reason])
    if (report === previous.get(task.id)) continue
    if (status != null) {
      const item = { id: task.id, text: task.title, status: task.status }
      const move = bridgeMoves([item], { [task.id]: status }, EMPTY)[task.id]
      if (move !== undefined || (status === 'paused' && task.status === status)) {
        saveTask(db, { ...task, status, reason: status === 'paused' && typeof reason === 'string' ? reason : null }, task, 'bridge', sharing)
      }
    }
    db.run(`INSERT INTO bridge_reports (bridge, task_id, report) VALUES (?, ?, ?)
      ON CONFLICT (bridge, task_id) DO UPDATE SET report = excluded.report`, [scope, task.id, report])
  }
}

export function newId(db: Database, title: string): string {
  return idFor(title, new Set(db.query<{ id: string }, []>('SELECT id FROM tasks').all().map(task => task.id)))
}

export function runTask(root: string, operation: Operation, source: Source, bridge?: BridgeReader): Task | Task[] {
  using db = openStore(root)
  const sharing = sharingConfigured(root)
  return db.transaction(() => {
    syncNotes(db, root)
    if (bridge !== undefined) syncBridge(db, bridge, sharing)
    if (operation.kind === 'list') return allTasks(db, operation.openOnly).map(row => withSync(db, row))
    if (operation.kind === 'create') {
      const id = newId(db, operation.fields.title)
      return withSync(db, saveTask(db, { id, ...operation.fields, reason: null, assignee: null }, null, source, sharing))
    }
    const before = findTask(db, operation.id)
    if (before === null) throw new TaskError('Task not found.', 404)
    const task = { ...before, ...operation.fields }
    return withSync(db, saveTask(db, { ...task, reason: task.status === 'paused' ? before.reason : null }, before, source, sharing))
  }).immediate()
}
