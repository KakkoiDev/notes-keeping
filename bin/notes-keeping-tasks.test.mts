import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = join(import.meta.dir, 'notes-keeping')
const engine = join(import.meta.dir, 'notes-keeping-engine')
const bridge = join(import.meta.dir, 'notes-keeping-bridge')
const scratch: string[] = []

function fixture(useBridge = false) {
  const root = mkdtempSync(join(tmpdir(), 'nk-tasks-'))
  scratch.push(root)
  const notes = join(root, 'notes')
  const home = join(root, 'bridge')
  mkdirSync(notes)
  mkdirSync(join(home, 'state'), { recursive: true })
  const env = {
    ...process.env,
    NOTES_KEEPING_DIR: notes,
    NOTES_KEEPING_CODEX_STATE: join(root, 'runtime'),
    NOTES_KEEPING_BRIDGE: useBridge ? bridge : '',
    NOTES_KEEPING_FLEET_CACHE: join(root, 'cache'),
    FM_HOME: home,
    FM_ROOT: home,
  }
  return { root, notes, home, env }
}

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function run(args: string[], env: Record<string, string | undefined>, stdin?: string) {
  const result = Bun.spawnSync(args, { env, stdin: stdin === undefined ? undefined : Buffer.from(stdin) })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString() || `Exit ${result.exitCode}`)
  return result.stdout.toString()
}

function tasks(f: ReturnType<typeof fixture>, ...args: string[]) {
  return JSON.parse(run([cli, 'tasks', ...args], f.env))
}

function journal(notes: string) {
  using db = new Database(join(notes, '.worklist', 'tasks.sqlite'), { readonly: true })
  return db.query('SELECT action, task_id, source FROM journal ORDER BY seq').all()
}

test('creates and edits stable IDs, validates input, and journals each change', () => {
  const f = fixture()
  const created = tasks(f, 'create', 'Write guide')
  expect(created).toMatchObject({ title: 'Write guide', status: 'todo', date: null, destination: 'private' })
  const edited = tasks(f, 'edit', created.id, '--title', 'Review guide', '--status', 'paused', '--date', '2027-02-28', '--destination', 'team')
  expect(edited).toMatchObject({ id: created.id, title: 'Review guide', status: 'paused', date: '2027-02-28', destination: 'team' })
  expect(tasks(f, 'list')).toEqual([edited])
  expect(() => tasks(f, 'edit', created.id, '--date', '2027-02-29')).toThrow('date')
  expect(tasks(f, 'edit', created.id, '--title', 'Review guide')).toEqual(edited)
  expect(tasks(f, 'edit', created.id, '--date', 'none').date).toBeNull()
  expect(journal(f.notes)).toEqual([
    { action: 'create', task_id: created.id, source: 'cli' },
    { action: 'edit', task_id: created.id, source: 'cli' },
    { action: 'edit', task_id: created.id, source: 'cli' },
  ])
})

test('imports legacy notes unchanged and preserves bridge outcomes by ID after a rename', () => {
  const f = fixture(true)
  const old = join(f.notes, '2027-02-27-12-00-example-11111111.md')
  const recent = join(f.notes, '2027-02-28-12-00-example-22222222.md')
  const body = '# Objectives\n\n1. Keep notes <!-- id:abc123 -->\n\n# Todo\n\n- [ ] **Old label**: Keep notes <!-- id:abc123 -->\n- [ ] Older item\n\n# Important\n\nKeep this paragraph.\n'
  writeFileSync(old, body)
  writeFileSync(recent, '# Todo\n\n- [~] Keep notes <!-- id:abc123 -->\n')
  run([bridge, 'link', 'sample-task', 'id:abc123'], f.env)
  expect(tasks(f, 'list')).toEqual([
    expect.objectContaining({ id: 'abc123', title: 'Keep notes', status: 'in-progress' }),
    expect.objectContaining({ title: 'Older item', status: 'todo', id: expect.any(String) }),
  ])
  const renamed = tasks(f, 'edit', 'abc123', '--title', 'Keep session notes', '--destination', 'team')
  expect(renamed.id).toBe('abc123')
  writeFileSync(join(f.home, 'state', 'notes-todo-links.jsonl'),
    `${JSON.stringify({ task: 'sample-task', outcome: 'done', at: Math.ceil(Date.now() / 1000) })}\n`, { flag: 'a' })
  expect(JSON.parse(run([bridge, 'status', old], f.env))['id:abc123']).toMatchObject({ status: 'done', task: 'sample-task' })
  expect(tasks(f, 'list')[0]).toMatchObject({ id: 'abc123', title: 'Keep session notes', destination: 'team', status: 'done' })
  expect(journal(f.notes).filter(row => row.task_id === 'abc123')).toEqual([
    { action: 'create', task_id: 'abc123', source: 'notes' },
    { action: 'edit', task_id: 'abc123', source: 'cli' },
    { action: 'edit', task_id: 'abc123', source: 'bridge' },
  ])
  expect(readFileSync(old, 'utf8')).toBe(body)
})

test('existing note engine writes enter the worklist without replacing unrelated shared edits', () => {
  const f = fixture()
  const path = join(f.notes, '2027-02-28-12-00-example-11111111.md')
  const body = '# Todo\n\n- [ ] Review notes <!-- id:abc123 -->\n'
  writeFileSync(path, body)
  const request = (kind: string, details: object) => run([engine, '--file', path], f.env, JSON.stringify({
    version: 1, kind, actor: 'plugin', transport: 'claude/native', eventId: crypto.randomUUID().replaceAll('-', ''),
    at: Date.now(), ...details,
  }))

  tasks(f, 'edit', 'abc123', '--title', 'Review shared notes', '--date', '2027-02-28')
  request('status', { selector: 'abc123', status: 'in-progress' })
  request('add', { text: 'Archive the draft' })
  expect(journal(f.notes).map(row => row.source)).toEqual(['notes', 'cli', 'notes', 'notes'])
  const list = tasks(f, 'list')
  expect(list).toEqual([
    expect.objectContaining({ id: 'abc123', title: 'Review shared notes', date: '2027-02-28', status: 'in-progress' }),
    expect.objectContaining({ title: 'Archive the draft', id: expect.any(String) }),
  ])
})

test('a legacy note write during first import records the edit even if a newer note carries the same ID', () => {
  const f = fixture()
  const old = join(f.notes, '2027-02-27-12-00-example-11111111.md')
  const recent = join(f.notes, '2027-02-28-12-00-example-22222222.md')
  const withStatus = (mark: string) => `# Todo\n\n- [${mark}] Review notes <!-- id:abc123 -->\n`
  writeFileSync(old, withStatus(' '))
  writeFileSync(recent, withStatus('~'))
  run([engine, '--file', old], f.env, JSON.stringify({
    version: 1, kind: 'status', actor: 'plugin', transport: 'claude/native', eventId: 'e'.repeat(32),
    at: Date.now(), selector: 'abc123', status: 'done',
  }))
  expect(tasks(f, 'list')).toEqual([expect.objectContaining({ id: 'abc123', status: 'done' })])
  expect(journal(f.notes).map(row => row.action)).toEqual(['create', 'edit'])
})

test('CLI and dashboard edit the same task concurrently without losing disjoint changes', async () => {
  const f = fixture()
  const server = Bun.spawn([cli, 'dashboard', '--port', '0'], { env: f.env, stdout: 'pipe', stderr: 'inherit' })
  try {
    const reader = server.stdout.getReader()
    const line = await reader.read()
    const origin = /http:\/\/127\.0\.0\.1:\d+/.exec(new TextDecoder().decode(line.value))?.[0]
    if (origin === undefined) throw new Error('Dashboard did not start')
    const request = (path: string, method = 'GET', body?: object, caller = origin) => fetch(origin + path, {
      method, headers: { Origin: caller, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    })
    const page = await request('/')
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Notes-keeping')
    expect((await request('/api/tasks', 'POST', { title: 'Unexpected request' }, 'https://example.test')).status).toBe(403)
    const created = await request('/api/tasks', 'POST', { title: 'Check draft' })
    expect(created.status).toBe(201)
    const { id } = await created.json() as { id: string }
    expect(tasks(f, 'list')).toEqual([expect.objectContaining({ id, title: 'Check draft' })])
    const cliEdit = Bun.spawn([cli, 'tasks', 'edit', id, '--status', 'blocked'], { env: f.env, stdout: 'pipe' })
    const [webEdit, code] = await Promise.all([
      request(`/api/tasks/${id}`, 'PATCH', { title: 'Check final draft', destination: 'team' }),
      cliEdit.exited,
    ])
    expect(code).toBe(0)
    expect(webEdit.status).toBe(200)
    const list = await (await request('/api/tasks')).json()
    expect(list).toEqual([expect.objectContaining({ id, title: 'Check final draft', destination: 'team', status: 'blocked' })])
    expect(tasks(f, 'list')).toEqual(list)
    expect(journal(f.notes).map(row => row.source).sort()).toEqual(['cli', 'dashboard', 'dashboard'])
  } finally {
    server.kill()
    await server.exited
  }
})
