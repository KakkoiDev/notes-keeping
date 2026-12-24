import { afterEach, expect, setDefaultTimeout, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = join(import.meta.dir, 'notes-keeping')
const scratch: string[] = []
// One test starts up to twenty processes; a busy machine needs more than the default five seconds.
setDefaultTimeout(30_000)

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Where = { cwd: string; session?: string }

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nk-lists-')))
  scratch.push(root)
  const notes = join(root, 'notes')
  const dir = (name: string) => {
    const path = join(root, name)
    mkdirSync(path, { recursive: true })
    return path
  }
  dir('notes')
  const env = (session?: string) => {
    const { CLAUDE_CODE_SESSION_ID: _, NOTES_KEEPING_SESSION: __, ...rest } = process.env
    return { ...rest, NOTES_KEEPING_DIR: notes, ...(session === undefined ? {} : { NOTES_KEEPING_SESSION: session }) }
  }
  const run = ({ cwd, session }: Where, ...args: string[]) => {
    const done = Bun.spawnSync([cli, ...args], { cwd, env: env(session) })
    return { code: done.exitCode, out: done.stdout.toString(), err: done.stderr.toString() }
  }
  const json = (where: Where, ...args: string[]) => {
    const done = run(where, ...args, '--json')
    if (done.code !== 0) throw new Error(`exit ${done.code}: ${done.err}`)
    return JSON.parse(done.out)
  }
  const git = (cwd: string, ...args: string[]) => {
    const done = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd })
    if (done.exitCode !== 0) throw new Error(done.stderr.toString())
  }
  const rows = (sql: string) => {
    using db = new Database(join(notes, '.lists', 'lists.sqlite'), { readonly: true })
    return db.query(sql).all()
  }
  return { root, dir, run, json, git, rows, env }
}

test('a todo is added, moved and listed by its id', () => {
  const f = fixture()
  const here = { cwd: f.dir('app'), session: 's1' }
  const added = f.json(here, 'todo', 'add', '--title', 'Write the guide', '--detail', 'two pages\nwith a picture')
  expect(added).toMatchObject({ title: 'Write the guide', detail: 'two pages\nwith a picture', state: 'new', reason: null })
  expect(added.id).toMatch(/^[a-z0-9]{7,}$/)
  expect(f.json(here, 'todo', 'set', added.id, 'working')).toMatchObject({ id: added.id, state: 'working' })
  const question = 'waiting for your answer: CSV or JSON?'
  expect(f.json(here, 'todo', 'set', added.id, 'stuck', '--reason', question)).toMatchObject({ state: 'stuck', reason: question })
  expect(f.json(here, 'todo', 'list')).toEqual([{ ...added, state: 'stuck', reason: question }])
  expect(f.json(here, 'todo', 'set', added.id, 'working').reason).toBeNull()
  const second = f.json(here, 'todo', 'add', '--title', 'Write the guide')
  expect(second.id).not.toBe(added.id)
})

test('done and dropped leave the list but stay readable', () => {
  const f = fixture()
  const here = { cwd: f.dir('app'), session: 's1' }
  const [a, b, c] = ['One', 'Two', 'Three'].map(title => f.json(here, 'todo', 'add', '--title', title).id)
  f.json(here, 'todo', 'set', a, 'done')
  f.json(here, 'todo', 'set', b, 'dropped', '--reason', 'not needed')
  expect(f.json(here, 'todo', 'list').map((t: { id: string }) => t.id)).toEqual([c])
  expect(f.json(here, 'todo', 'list', '--all').map((t: { id: string; state: string }) => [t.id, t.state]))
    .toEqual([[a, 'done'], [b, 'dropped'], [c, 'new']])
  expect(f.run(here, 'todo', 'list').out).toBe(`${c}  new  Three\n`)
})

test('a refused command says why, exits non-zero and writes nothing', () => {
  const f = fixture()
  const here = { cwd: f.dir('app'), session: 's1' }
  const { id } = f.json(here, 'todo', 'add', '--title', 'Only one')
  const before = f.rows('SELECT * FROM log')
  const refused = (code: number, message: RegExp, ...args: string[]) => {
    const done = f.run(here, ...args)
    expect([args, done.code, done.out]).toEqual([args, code, ''])
    expect(done.err).toMatch(message)
  }
  refused(2, /reason/, 'todo', 'set', id, 'stuck')
  refused(2, /reason/, 'todo', 'set', id, 'stuck', '--reason', '  ')
  refused(2, /working, stuck, done or dropped/, 'todo', 'set', id, 'finished')
  refused(1, /no todo has the id nope123/, 'todo', 'set', 'nope123', 'done')
  refused(2, /title/, 'todo', 'add')
  refused(2, /title/, 'todo', 'add', '--title', 'two\nlines')
  refused(2, /--as/, 'todo', 'add', '--title', 'x', '--as', 'robot')
  refused(2, /Usage/, 'todo', 'fly')
  refused(2, /Usage/, 'todo', 'list', '--wrong')
  expect(f.rows('SELECT * FROM log')).toEqual(before)
  expect(f.json(here, 'todo', 'list')).toHaveLength(1)
})

test('a repeated request changes nothing and answers the same', () => {
  const f = fixture()
  const here = { cwd: f.dir('app'), session: 's1' }
  const add = ['todo', 'add', '--title', 'Once', '--request', 'r-1']
  const first = f.json(here, ...add)
  f.json(here, 'todo', 'set', first.id, 'done')
  expect(f.json(here, ...add)).toEqual(first)
  expect(f.json(here, 'todo', 'list', '--all')).toHaveLength(1)
  const other = f.run(here, 'todo', 'add', '--title', 'Another', '--request', 'r-1')
  expect(other.code).toBe(1)
  expect(other.err).toMatch(/r-1 was already used/)
})

test('writers at the same moment lose nothing, and one request sent twice at once lands once', async () => {
  const f = fixture()
  const cwd = f.dir('app')
  const start = (...args: string[]) => Bun.spawn([cli, ...args], { cwd, env: f.env('s1'), stdout: 'ignore', stderr: 'ignore' })
  const writers = [
    ...Array.from({ length: 6 }, (_, i) => start('todo', 'add', '--title', `Item ${i}`)),
    start('todo', 'add', '--title', 'Twice', '--request', 'same'),
    start('todo', 'add', '--title', 'Twice', '--request', 'same'),
  ]
  expect(await Promise.all(writers.map(writer => writer.exited))).toEqual(writers.map(() => 0))
  expect(f.json({ cwd, session: 's1' }, 'todo', 'list').map((t: { title: string }) => t.title).sort())
    .toEqual(['Item 0', 'Item 1', 'Item 2', 'Item 3', 'Item 4', 'Item 5', 'Twice'])
})

test('each conversation has its own list; a terminal uses the newest one of its directory', () => {
  const f = fixture()
  const cwd = f.dir('app')
  f.json({ cwd, session: 's1' }, 'todo', 'add', '--title', 'From one')
  f.json({ cwd, session: 's2' }, 'todo', 'add', '--title', 'From two')
  const titles = (where: Where) => f.json(where, 'todo', 'list').map((t: { title: string }) => t.title)
  expect(titles({ cwd, session: 's1' })).toEqual(['From one'])
  expect(titles({ cwd, session: 's2' })).toEqual(['From two'])
  expect(titles({ cwd, session: 's3' })).toEqual([])
  expect(titles({ cwd })).toEqual(['From two'])
  f.json({ cwd }, 'todo', 'add', '--title', 'Typed by hand')
  expect(titles({ cwd, session: 's2' })).toEqual(['From two', 'Typed by hand'])
  expect(titles({ cwd: f.dir('empty') })).toEqual([])
})

test('a list keeps the full path; worktrees of one repository are one project, a same-named folder is not', () => {
  const f = fixture()
  const repo = f.dir('work/app')
  f.git(repo, 'init', '-q')
  f.git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
  const tree = join(f.root, 'trees/app-2')
  f.git(repo, 'worktree', 'add', '-q', tree)
  const inside = f.dir('trees/app-2/src')
  const namesake = f.dir('other/app')
  f.json({ cwd: repo, session: 's1' }, 'todo', 'add', '--title', 'In the repository')
  expect(f.json({ cwd: inside }, 'todo', 'list')).toHaveLength(1)
  expect(f.json({ cwd: namesake }, 'todo', 'list')).toEqual([])
  f.json({ cwd: inside, session: 's2' }, 'todo', 'add', '--title', 'In the worktree')
  expect(f.rows('SELECT directory, project FROM lists ORDER BY rowid')).toEqual([
    { directory: repo, project: join(repo, '.git') },
    { directory: tree, project: join(repo, '.git') },
  ])
})

test('the log says who did what', () => {
  const f = fixture()
  const cwd = f.dir('app')
  const here = { cwd, session: 's1' }
  const { id } = f.json(here, 'todo', 'add', '--title', 'Logged', '--as', 'agent:pi')
  const stuck = ['todo', 'set', id, 'stuck', '--reason', 'no access', '--as', 'human']
  f.json(here, ...stuck)
  f.json(here, ...stuck)
  expect(f.rows('SELECT actor, action, todo, was, now, reason FROM log ORDER BY seq')).toEqual([
    { actor: 'agent:pi', action: 'todo.add', todo: id, was: null, now: 'new', reason: null },
    { actor: 'human', action: 'todo.set', todo: id, was: 'new', now: 'stuck', reason: 'no access' },
  ])
  const claude = Bun.spawnSync([cli, 'todo', 'add', '--title', 'By default'], { cwd, env: { ...f.env(), CLAUDE_CODE_SESSION_ID: 's9' } })
  expect(claude.exitCode).toBe(0)
  f.json({ cwd }, 'todo', 'add', '--title', 'In a terminal')
  expect(f.rows("SELECT actor FROM log WHERE action = 'todo.add' ORDER BY seq").slice(1)).toEqual([{ actor: 'agent:claude' }, { actor: 'human' }])
})
