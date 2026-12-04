import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Database } from 'bun:sqlite'
import { STATUSES, type Status } from './todo'
import {
  allTasks, enqueue, findTask, newId, openStore, saveTask, shared, SHARED, TaskError, withSync, type Row, type Shared,
} from './worklist'

// Kept in <notes directory>/.worklist/notion.json, never in the repository.
export type NotionConfig = {
  dataSource: string
  identity: { user: string; workspace?: string }
  properties: { title: string; status: string; date: string; assignee: string; localId: string }
  statuses: Partial<Record<Status, string>>
}

type Page = { id: string; url: string; properties: Record<string, any> }
type Remote = { shared: Shared; unknownStatus: string | null; assignee: string | null; assignees: string[]; localId: string; url: string }
type Link = { task_id: string; page_id: string | null; url: string | null; confirmed: string | null; attention: string | null; remote: string | null }

export class IdentityError extends Error {}

export interface NotionClient {
  me(): any
  create(dataSource: string, properties: object): Page
  get(pageId: string): Page
  update(pageId: string, properties: object): Page
  query(dataSource: string, filter: object): Page[]
}

// Drives the official Notion CLI: `ntn api PATH -X METHOD`, JSON body on stdin, JSON response on stdout.
export function ntnClient(executable = process.env.NOTES_KEEPING_NTN || 'ntn'): NotionClient {
  function api(path: string, method: string, body?: object): any {
    const result = spawnSync(executable, ['api', path, '-X', method], {
      input: body === undefined ? undefined : JSON.stringify(body),
      stdio: [body === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      encoding: 'utf8', timeout: 30000,
    })
    if (result.error !== undefined || result.status !== 0) {
      const detail = (result.stderr || result.error?.message || `exit ${result.status}`).trim().split('\n').slice(-1)[0]
      throw new Error(`ntn ${method} ${path}: ${detail}`)
    }
    try { return JSON.parse(result.stdout) } catch { throw new Error(`ntn ${method} ${path}: response is not JSON`) }
  }
  return {
    me: () => api('v1/users/me', 'GET'),
    create: (dataSource, properties) => api('v1/pages', 'POST', { parent: { data_source_id: dataSource }, properties }),
    get: pageId => api(`v1/pages/${pageId}`, 'GET'),
    update: (pageId, properties) => api(`v1/pages/${pageId}`, 'PATCH', { properties }),
    query(dataSource, filter) {
      const pages: Page[] = []
      let cursor: string | undefined
      do {
        const body: any = api(`v1/data_sources/${dataSource}/query`, 'POST', { filter, page_size: 100, ...(cursor === undefined ? {} : { start_cursor: cursor }) })
        pages.push(...body.results)
        cursor = body.has_more ? body.next_cursor : undefined
      } while (cursor !== undefined)
      return pages
    },
  }
}

export function readConfig(root: string): NotionConfig {
  const path = join(root, '.worklist', 'notion.json')
  let config: any
  try { config = JSON.parse(readFileSync(path, 'utf8')) } catch (error) {
    throw new TaskError(`Notion sync is not configured: ${path}: ${(error as Error).message}`)
  }
  const text = (value: unknown) => typeof value === 'string' && value !== ''
  if (!text(config?.dataSource) || !text(config?.identity?.user) ||
      (config.identity.workspace !== undefined && !text(config.identity.workspace)) ||
      !['title', 'status', 'date', 'assignee', 'localId'].every(key => text(config.properties?.[key])) ||
      config.statuses === null || typeof config.statuses !== 'object' ||
      !Object.entries(config.statuses).every(([status, name]) => STATUSES.includes(status as Status) && text(name))) {
    throw new TaskError(`${path} needs dataSource, identity.user, properties.{title,status,date,assignee,localId} and statuses.`)
  }
  return config
}

function plain(items: any[] | undefined): string {
  return (items ?? []).map(item => item.plain_text ?? item.text?.content ?? '').join('')
}

function richText(content: string) {
  return [{ text: { content } }]
}

function readPage(config: NotionConfig, page: Page): Remote {
  const { properties: names } = config
  const property = (name: string) => page.properties?.[name]
  const statusName: string | undefined = property(names.status)?.status?.name
  const status = (Object.entries(config.statuses) as [Status, string][]).find(([, name]) => name === statusName)?.[0]
  const people: any[] = property(names.assignee)?.people ?? []
  return {
    shared: { title: plain(property(names.title)?.title), status: status ?? 'todo', date: property(names.date)?.date?.start?.slice(0, 10) ?? null },
    unknownStatus: status === undefined ? String(statusName ?? 'empty') : null,
    assignee: people.length === 0 ? null : people.map(person => person.name ?? person.id).join(', '),
    assignees: people.map(person => person.id),
    localId: plain(property(names.localId)?.rich_text),
    url: page.url,
  }
}

function properties(config: NotionConfig, fields: Partial<Shared>): Record<string, object> {
  const out: Record<string, object> = {}
  const names = config.properties
  if (fields.title !== undefined) out[names.title] = { title: richText(fields.title) }
  if (fields.status !== undefined) {
    const name = config.statuses[fields.status]
    if (name === undefined) throw new Error(`no Notion status is configured for ${fields.status}`)
    out[names.status] = { status: { name } }
  }
  if (fields.date !== undefined) out[names.date] = { date: fields.date === null ? null : { start: fields.date } }
  return out
}

function checkIdentity(config: NotionConfig, me: any): void {
  const workspace = me?.bot?.workspace_id
  if (me?.id !== config.identity.user || (config.identity.workspace !== undefined && workspace !== config.identity.workspace)) {
    throw new IdentityError(`Notion identity is user ${me?.id ?? 'unknown'} in workspace ${workspace ?? 'unknown'}, ` +
      `expected user ${config.identity.user}${config.identity.workspace === undefined ? '' : ` in workspace ${config.identity.workspace}`}. No changes were sent.`)
  }
}

const LEASE = 'sync-lease'
const LEASE_MS = 10 * 60 * 1000

function lease(db: Database, take: boolean): void {
  db.transaction(() => {
    if (!take) return void db.run('DELETE FROM meta WHERE key = ?', [LEASE])
    const held = db.query<{ value: string }, [string]>('SELECT value FROM meta WHERE key = ?').get(LEASE)
    if (held !== null && Number(held.value) > Date.now()) throw new TaskError('Another Notion sync is running.', 409)
    db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [LEASE, String(Date.now() + LEASE_MS)])
  }).immediate()
}

function linkOf(db: Database, id: string): Link | null {
  return db.query<Link, [string]>('SELECT task_id, page_id, url, confirmed, attention, remote FROM links WHERE task_id = ?').get(id)
}

function setLink(db: Database, id: string, values: Partial<Omit<Link, 'task_id'>> & { error?: string | null }): void {
  const entries = Object.entries(values)
  db.run('INSERT INTO links (task_id) VALUES (?) ON CONFLICT (task_id) DO NOTHING', [id])
  db.run(`UPDATE links SET ${entries.map(([key]) => `${key} = ?`).join(', ')} WHERE task_id = ?`,
    [...entries.map(([, value]) => value as string | null), id])
}

// Three-way merge of one task against the last state both sides agreed on.
function reconcile(db: Database, id: string, remote: Remote): 'ok' | 'attention' {
  return db.transaction(() => {
    const task = findTask(db, id)!
    const link = linkOf(db, id)!
    const confirmed: Shared = link.confirmed === null ? remote.shared : JSON.parse(link.confirmed)
    if (remote.unknownStatus !== null) {
      setLink(db, id, { attention: `Notion status ${remote.unknownStatus} has no local status.`, remote: null, url: remote.url })
      return 'attention'
    }
    const merged = shared(task)
    const conflicts: string[] = []
    for (const field of SHARED) {
      if (remote.shared[field] === confirmed[field] || remote.shared[field] === merged[field]) continue
      if (merged[field] === confirmed[field]) (merged as any)[field] = remote.shared[field]
      else conflicts.push(field)
    }
    if (conflicts.length > 0) {
      setLink(db, id, { attention: `Changed locally and in Notion: ${conflicts.join(', ')}.`, remote: JSON.stringify(remote.shared), url: remote.url })
      return 'attention'
    }
    saveTask(db, { ...task, ...merged, assignee: remote.assignee }, task, 'notion')
    setLink(db, id, { confirmed: JSON.stringify(remote.shared), url: remote.url, attention: null, remote: null })
    return 'ok'
  }).immediate()
}

function changed(db: Database, id: string): Partial<Shared> {
  const task = findTask(db, id)!
  const confirmed: Shared = JSON.parse(linkOf(db, id)!.confirmed!)
  return Object.fromEntries(SHARED.filter(field => task[field] !== confirmed[field]).map(field => [field, task[field]]))
}

function finishPush(db: Database, id: string, rev: number): void {
  db.transaction(() => {
    db.run('DELETE FROM outbox WHERE task_id = ? AND rev = ?', [id, rev])
    setLink(db, id, { error: null })
  }).immediate()
}

function push(db: Database, client: NotionClient, config: NotionConfig, id: string, rev: number, remotes: Map<string, Page>): void {
  let link = linkOf(db, id)!
  // A conflict waits for `tasks resolve`; an unmapped status is checked again on every pass.
  if (link.attention !== null && link.remote !== null) return
  const task = findTask(db, id)!
  if (link.page_id === null) {
    // A create that failed after Notion stored the page left our ID on it; find it before creating another.
    const [found] = client.query(config.dataSource, { property: config.properties.localId, rich_text: { equals: id } })
    const page = found ?? client.get(client.create(config.dataSource, {
      ...properties(config, shared(task)), [config.properties.localId]: { rich_text: richText(id) },
    }).id)
    const remote = readPage(config, page)
    db.transaction(() => setLink(db, id, { page_id: page.id, url: page.url, confirmed: JSON.stringify(remote.shared) })).immediate()
    if (found === undefined && SHARED.some(field => remote.shared[field] !== task[field])) {
      db.transaction(() => setLink(db, id, { attention: 'Notion did not keep the created fields.', remote: JSON.stringify(remote.shared) })).immediate()
      return
    }
    if (reconcile(db, id, remote) === 'attention') return
    link = linkOf(db, id)!
  } else {
    const page = remotes.get(link.page_id) ?? client.get(link.page_id)
    if (reconcile(db, id, readPage(config, page)) === 'attention') return
  }
  const fields = changed(db, id)
  if (Object.keys(fields).length > 0) {
    client.update(link.page_id!, properties(config, fields))
    const remote = readPage(config, client.get(link.page_id!))
    const lost = (Object.keys(fields) as (keyof Shared)[]).filter(field => remote.shared[field] !== fields[field])
    if (lost.length > 0) {
      db.transaction(() => setLink(db, id, { attention: `Notion did not keep: ${lost.join(', ')}.`, remote: JSON.stringify(remote.shared) })).immediate()
      return
    }
    db.transaction(() => setLink(db, id, { confirmed: JSON.stringify(remote.shared), url: remote.url })).immediate()
  }
  finishPush(db, id, rev)
}

export type SyncSummary = { synced: number; pending: number; attention: number; imported: number; errors: string[] }

export function syncOnce(root: string, client: NotionClient = ntnClient()): SyncSummary {
  const config = readConfig(root)
  using db = openStore(root)
  lease(db, true)
  try {
    // Stop before any read or write when the CLI is signed in to another identity.
    checkIdentity(config, client.me())
    const errors: string[] = []
    let imported = 0
    db.transaction(() => {
      for (const task of allTasks(db)) if (task.destination === 'team' && linkOf(db, task.id) === null) enqueue(db, task.id)
    }).immediate()

    const remotes = new Map<string, Page>()
    for (const page of client.query(config.dataSource, { property: config.properties.assignee, people: { contains: config.identity.user } })) {
      remotes.set(page.id, page)
    }
    const linked = new Map(db.query<{ task_id: string; page_id: string }, []>('SELECT task_id, page_id FROM links WHERE page_id IS NOT NULL').all()
      .map(row => [row.page_id, row.task_id]))
    for (const page of remotes.values()) {
      if (linked.has(page.id)) continue
      const remote = readPage(config, page)
      const own = remote.localId === '' ? null : findTask(db, remote.localId)
      if (own !== null && linkOf(db, own.id)?.page_id == null) continue
      if (remote.unknownStatus !== null) {
        errors.push(`Assigned page ${page.id} has Notion status ${remote.unknownStatus}, which has no local status.`)
        continue
      }
      db.transaction(() => {
        const row: Row = { id: newId(db, remote.shared.title), ...remote.shared, destination: 'team', reason: null, assignee: remote.assignee }
        saveTask(db, row, null, 'notion')
        setLink(db, row.id, { page_id: page.id, url: page.url, confirmed: JSON.stringify(remote.shared) })
      }).immediate()
      imported++
    }

    const queued = new Map(db.query<{ task_id: string; rev: number }, []>('SELECT task_id, rev FROM outbox').all().map(row => [row.task_id, row.rev]))
    for (const [pageId, taskId] of linked) {
      if (queued.has(taskId) || findTask(db, taskId) === null) continue
      try {
        reconcile(db, taskId, readPage(config, remotes.get(pageId) ?? client.get(pageId)))
      } catch (error) {
        errors.push(`${taskId}: ${(error as Error).message}`)
      }
    }
    for (const [taskId, rev] of queued) {
      const task = findTask(db, taskId)
      if (task === null || task.destination !== 'team') {
        db.transaction(() => {
          db.run('DELETE FROM outbox WHERE task_id = ? AND rev = ?', [taskId, rev])
          db.run('DELETE FROM links WHERE task_id = ? AND page_id IS NULL', [taskId])
        }).immediate()
        continue
      }
      try {
        push(db, client, config, taskId, rev, remotes)
      } catch (error) {
        const message = (error as Error).message
        errors.push(`${taskId}: ${message}`)
        db.transaction(() => setLink(db, taskId, { error: message })).immediate()
      }
    }
    const states = allTasks(db).map(task => withSync(db, task).sync?.state)
    return {
      attention: states.filter(state => state === 'needs-attention').length,
      pending: states.filter(state => state === 'pending').length,
      synced: states.filter(state => state === 'synced').length,
      imported, errors,
    }
  } catch (error) {
    // Pending tasks show why the pass stopped.
    db.transaction(() => db.run('UPDATE links SET error = ? WHERE task_id IN (SELECT task_id FROM outbox)', [(error as Error).message])).immediate()
    throw error
  } finally {
    lease(db, false)
  }
}

// Settles a needs-attention task: keep the local fields and send them, or take the fields Notion holds.
export function resolve(root: string, id: string, keep: 'local' | 'remote'): void {
  using db = openStore(root)
  db.transaction(() => {
    const task = findTask(db, id)
    const link = task === null ? null : linkOf(db, id)
    if (task === null || link?.attention == null || link.remote === null) throw new TaskError('This task does not need attention.', 404)
    const remote: Shared = JSON.parse(link.remote)
    if (keep === 'remote') saveTask(db, { ...task, ...remote }, task, 'notion')
    setLink(db, id, { confirmed: link.remote, attention: null, remote: null })
    enqueue(db, id)
  }).immediate()
}
