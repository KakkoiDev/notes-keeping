import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = join(import.meta.dir, 'notes-keeping')
const fakeNtn = join(import.meta.dir, '..', 'tests', 'fixtures', 'fake-ntn')
const scratch: string[] = []

const ME = { object: 'user', id: 'user-me', type: 'bot', bot: { workspace_id: 'ws-1' } }
const CONFIG = {
  dataSource: 'ds-1',
  identity: { user: 'user-me', workspace: 'ws-1' },
  properties: { title: 'Name', status: 'Status', date: 'Due', assignee: 'Assignee', localId: 'Local ID' },
  statuses: { todo: 'Not started', 'in-progress': 'In progress', done: 'Done', declined: 'Declined', blocked: 'Blocked', paused: 'Paused' },
}

function fixture(state: object = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nk-sync-'))
  scratch.push(root)
  const notes = join(root, 'notes')
  mkdirSync(join(notes, '.worklist'), { recursive: true })
  writeFileSync(join(notes, '.worklist', 'notion.json'), JSON.stringify(CONFIG))
  const statePath = join(root, 'ntn.json')
  writeFileSync(statePath, JSON.stringify({ me: ME, pages: [], ...state }))
  const env = {
    ...process.env, NOTES_KEEPING_DIR: notes, NOTES_KEEPING_BRIDGE: '', NOTES_KEEPING_NTN: fakeNtn,
    FAKE_NTN_STATE: statePath, TZ: 'UTC',
  }
  return { root, notes, statePath, env }
}

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Fixture = ReturnType<typeof fixture>

function exec(f: Fixture, ...args: string[]) {
  const result = Bun.spawnSync([cli, 'tasks', ...args], { env: f.env })
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
}

function tasks(f: Fixture, ...args: string[]) {
  const result = exec(f, ...args)
  if (result.code !== 0) throw new Error(result.stderr || `Exit ${result.code}`)
  return JSON.parse(result.stdout)
}

function remote(f: Fixture) { return JSON.parse(readFileSync(f.statePath, 'utf8')) }
function setRemote(f: Fixture, change: (state: any) => void) {
  const state = remote(f)
  change(state)
  writeFileSync(f.statePath, JSON.stringify(state))
}
function requests(f: Fixture): { method: string; path: string; body: any }[] {
  const log = `${f.statePath}.log`
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
}
const writes = (f: Fixture) => requests(f).filter(request => request.method !== 'GET' && !request.path.endsWith('/query'))
const plain = (value: any) => value.map((item: any) => item.plain_text).join('')

test('a queued team task survives a failed sync and a restart, then links once with a readback', () => {
  const f = fixture({ down: true })
  const task = tasks(f, 'create', 'Draft the plan', '--destination', 'team', '--date', '2027-03-04')
  expect(task.sync).toEqual({ state: 'pending', url: null, error: null })
  expect(exec(f, 'sync').code).not.toBe(0)
  expect(tasks(f, 'list')[0].sync).toMatchObject({ state: 'pending', url: null, error: expect.stringContaining('503') })

  setRemote(f, state => { state.down = false })
  tasks(f, 'sync')
  const [page] = remote(f).pages
  expect(remote(f).pages).toHaveLength(1)
  expect(page.parent).toEqual({ data_source_id: 'ds-1' })
  expect(plain(page.properties.Name.title)).toBe('Draft the plan')
  expect(plain(page.properties['Local ID'].rich_text)).toBe(task.id)
  expect(page.properties.Status).toEqual({ status: { name: 'Not started' } })
  expect(page.properties.Due).toEqual({ date: { start: '2027-03-04' } })
  expect(requests(f).at(-1)).toMatchObject({ method: 'GET', path: `v1/pages/${page.id}` })
  expect(tasks(f, 'list')[0].sync).toEqual({ state: 'synced', url: page.url, error: null })

  tasks(f, 'sync')
  expect(writes(f)).toHaveLength(1)
})

test('an interrupted create is retried by finding the page it made instead of creating another', () => {
  const f = fixture({ crashAfterCreate: true })
  const task = tasks(f, 'create', 'Book the room', '--destination', 'team')
  expect(exec(f, 'sync').code).not.toBe(0)
  expect(remote(f).pages).toHaveLength(1)
  tasks(f, 'sync')
  expect(remote(f).pages).toHaveLength(1)
  expect(writes(f).filter(request => request.method === 'POST')).toHaveLength(1)
  expect(tasks(f, 'list')).toEqual([expect.objectContaining({ id: task.id, sync: { state: 'synced', url: 'https://notion.invalid/page-1', error: null } })])
})

test('private tasks and private fields never leave the machine', () => {
  const f = fixture()
  writeFileSync(join(f.notes, '2027-03-01-09-00-example-11111111.md'),
    '# Todo\n\n- [/] Shared review <!-- paused:waiting on secret vendor quote --> <!-- id:abc123 -->\n')
  tasks(f, 'create', 'Private dentist visit')
  expect(tasks(f, 'list')).toEqual([
    expect.objectContaining({ id: 'abc123', reason: 'waiting on secret vendor quote', sync: null }),
    expect.objectContaining({ title: 'Private dentist visit', sync: null }),
  ])
  tasks(f, 'edit', 'abc123', '--destination', 'team')
  tasks(f, 'sync')
  const sent = JSON.stringify(requests(f))
  expect(sent).not.toContain('secret vendor')
  expect(sent).not.toContain('dentist')
  expect(Object.keys(remote(f).pages[0].properties).sort()).toEqual(['Due', 'Local ID', 'Name', 'Status'])
  expect(tasks(f, 'list')[0]).toMatchObject({ reason: 'waiting on secret vendor quote', sync: { state: 'synced' } })
})

test('a team task made private before it syncs is dropped from the queue and never sent', () => {
  const f = fixture()
  const task = tasks(f, 'create', 'Plan the offsite', '--destination', 'team')
  tasks(f, 'edit', task.id, '--destination', 'private')
  tasks(f, 'sync')
  expect(JSON.stringify(requests(f))).not.toContain('offsite')
  expect(tasks(f, 'list')).toEqual([expect.objectContaining({ id: task.id, sync: null })])
})

test('a workspace identity mismatch stops every write and keeps the queue', () => {
  const f = fixture({ me: { ...ME, bot: { workspace_id: 'ws-other' } } })
  tasks(f, 'create', 'Draft the plan', '--destination', 'team')
  const result = exec(f, 'sync')
  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain('identity')
  expect(requests(f).map(request => request.path)).toEqual(['v1/users/me'])
  expect(tasks(f, 'list')[0].sync.state).toBe('pending')

  setRemote(f, state => { state.me = { ...ME, id: 'user-other' } })
  expect(exec(f, 'sync').code).not.toBe(0)
  expect(writes(f)).toEqual([])
})

test('inbound assignment, status and due date changes are imported and journaled', () => {
  const f = fixture()
  const task = tasks(f, 'create', 'Draft the plan', '--destination', 'team')
  tasks(f, 'sync')
  setRemote(f, state => {
    Object.assign(state.pages[0].properties, {
      Status: { status: { name: 'Done' } }, Due: { date: { start: '2027-03-05' } },
      Assignee: { people: [{ id: 'user-me', name: 'Sample Person' }] },
    })
    state.pages.push({ id: 'page-9', url: 'https://notion.invalid/page-9', properties: {
      Name: { title: [{ plain_text: 'Assigned from the board', text: { content: 'Assigned from the board' } }] },
      Status: { status: { name: 'In progress' } }, Due: { date: null },
      Assignee: { people: [{ id: 'user-me', name: 'Sample Person' }] },
    } })
  })
  tasks(f, 'sync')
  const list = tasks(f, 'list')
  expect(list).toEqual([
    expect.objectContaining({ id: task.id, status: 'done', date: '2027-03-05', assignee: 'Sample Person', sync: expect.objectContaining({ state: 'synced' }) }),
    expect.objectContaining({ title: 'Assigned from the board', status: 'in-progress', destination: 'team', assignee: 'Sample Person',
      sync: { state: 'synced', url: 'https://notion.invalid/page-9', error: null } }),
  ])
  using db = new Database(join(f.notes, '.worklist', 'tasks.sqlite'), { readonly: true })
  expect(db.query('SELECT task_id FROM journal WHERE source = ? ORDER BY task_id').all('notion')).toEqual(
    [{ task_id: task.id }, { task_id: list[1].id }].sort((a, b) => a.task_id.localeCompare(b.task_id)))
  expect(writes(f).filter(request => request.method === 'PATCH')).toEqual([])
})

test('a local and a remote edit to the same field needs attention instead of overwriting either side', () => {
  const f = fixture()
  const task = tasks(f, 'create', 'Draft the plan', '--destination', 'team')
  tasks(f, 'sync')
  tasks(f, 'edit', task.id, '--title', 'Draft the local plan', '--date', '2027-03-08')
  setRemote(f, state => {
    state.pages[0].properties.Name = { title: [{ plain_text: 'Draft the remote plan', text: { content: 'Draft the remote plan' } }] }
  })
  tasks(f, 'sync')
  expect(tasks(f, 'list')[0]).toMatchObject({ title: 'Draft the local plan', sync: { state: 'needs-attention', error: expect.stringContaining('title') } })
  expect(plain(remote(f).pages[0].properties.Name.title)).toBe('Draft the remote plan')
  expect(writes(f).filter(request => request.method === 'PATCH')).toEqual([])

  tasks(f, 'resolve', task.id, '--keep', 'local')
  tasks(f, 'sync')
  expect(plain(remote(f).pages[0].properties.Name.title)).toBe('Draft the local plan')
  expect(remote(f).pages[0].properties.Due).toEqual({ date: { start: '2027-03-08' } })
  expect(tasks(f, 'list')[0].sync.state).toBe('synced')
})

test('the recap lists completions from the previous working date across a weekend and a holiday', () => {
  const f = fixture()
  writeFileSync(join(f.notes, '.worklist', 'calendar.json'), JSON.stringify({ workdays: [1, 2, 3, 4, 5], holidays: ['2027-02-26'] }))
  const ids = ['Finished on Thursday', 'Finished on the holiday', 'Reopened later', 'Finished today'].map(title => tasks(f, 'create', title).id)
  for (const id of ids) tasks(f, 'edit', id, '--status', 'done')
  tasks(f, 'edit', ids[2]!, '--status', 'todo')
  using db = new Database(join(f.notes, '.worklist', 'tasks.sqlite'))
  const at = (day: string) => Date.parse(`${day}T10:00:00Z`)
  const done = db.query<{ seq: number; task_id: string }, []>("SELECT seq, task_id FROM journal WHERE json_extract(after, '$.status') = 'done'").all()
  const days: Record<string, string> = { [ids[0]!]: '2027-02-25', [ids[1]!]: '2027-02-26', [ids[2]!]: '2027-02-25', [ids[3]!]: '2027-03-01' }
  for (const row of done) db.run('UPDATE journal SET at = ? WHERE seq = ?', [at(days[row.task_id]!), row.seq])
  db.close()
  expect(tasks(f, 'recap', '--today', '2027-03-01')).toEqual({
    date: '2027-02-25',
    completed: [{ id: ids[0], title: 'Finished on Thursday', at: at('2027-02-25') }],
  })
})
