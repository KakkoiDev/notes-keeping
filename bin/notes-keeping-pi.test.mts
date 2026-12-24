import { afterEach, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// These run the pi on PATH, with a fake model and a settings folder of their own.
const ROOT = join(import.meta.dir, '..')
const cli = join(import.meta.dir, 'notes-keeping')
const scratch: string[] = []
const running: { kill(): void }[] = []
setDefaultTimeout(30_000)

afterEach(() => {
  for (const one of running.splice(0)) one.kill()
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type Message = { role: string; text: string }
type Event = { type: string; [key: string]: unknown }

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nk-pi-')))
  scratch.push(root)
  for (const name of ['notes', 'app', 'pi', 'sessions']) mkdirSync(join(root, name))
  const { CLAUDE_CODE_SESSION_ID: _, NOTES_KEEPING_SESSION: __, NOTES_KEEPING_OFFER: ___, PI_SESSION_ID: ____, CODEX_THREAD_ID: _____, ...rest } = process.env
  const env = { ...rest, NOTES_KEEPING_DIR: join(root, 'notes'), PI_CODING_AGENT_DIR: join(root, 'pi'), FAKE_MODEL_LOG: join(root, 'model.log') }
  const app = join(root, 'app')
  const notes = (session: string, ...args: string[]) => {
    const done = Bun.spawnSync([cli, ...args, '--session', session, '--json'], { cwd: app, env })
    if (done.exitCode !== 0) throw new Error(done.stderr.toString())
    return JSON.parse(done.stdout.toString())
  }
  // Every request the model got, oldest first.
  const requests = (): Message[][] => (existsSync(env.FAKE_MODEL_LOG)
    ? readFileSync(env.FAKE_MODEL_LOG, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [])
  return { root, app, env, notes, requests }
}

function command(f: ReturnType<typeof fixture>, session: string, ...more: string[]): string[] {
  return [
    'pi', ...more, '--offline', '-ne', '-ns', '-np', '-nc', '--no-themes', '--provider', 'fake', '--model', 'fake-1',
    '-e', join(ROOT, 'tests/fixtures/pi-model.ts'), '-e', join(ROOT, 'hooks/pi.ts'),
    '--session-dir', join(f.root, 'sessions'), '--session-id', session,
  ]
}

async function start(f: ReturnType<typeof fixture>, session: string, extra: Record<string, string> = {}) {
  const pi = Bun.spawn(command(f, session, '--mode', 'rpc'), { cwd: f.app, env: { ...f.env, ...extra }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  running.push(pi)
  const events: Event[] = []
  void (async () => {
    let rest = ''
    for await (const chunk of pi.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()!
      events.push(...lines.filter(line => line !== '').map(line => JSON.parse(line) as Event))
    }
  })()
  // Waits for an event that comes after the first `from` ones.
  const until = async (from: number, isIt: (event: Event) => boolean): Promise<Event> => {
    for (let waited = 0; waited < 20_000; waited += 10) {
      const found = events.slice(from).find(isIt)
      if (found !== undefined) return found
      if (pi.exitCode !== null) throw new Error(`pi ended: ${await new Response(pi.stderr).text()}`)
      await Bun.sleep(10)
    }
    throw new Error(`no such event in ${JSON.stringify(events.slice(from).map(event => event.type))}`)
  }
  const ask = async (command: Event) => {
    const from = events.length
    pi.stdin.write(`${JSON.stringify(command)}\n`)
    pi.stdin.flush()
    const answer = await until(from, event => event.type === 'response' && event.command === command.type)
    if (answer.success !== true) throw new Error(JSON.stringify(answer))
    return answer
  }
  const say = async (message: string) => {
    const from = events.length
    await ask({ type: 'prompt', message })
    await until(from, event => event.type === 'agent_settled')
  }
  const widget = () => events.filter(event => event.method === 'setWidget').at(-1)?.widgetLines as string[] | undefined
  const warnings = () => events.filter(event => event.method === 'notify').map(event => String(event.message))
  // Startup is over once pi answers.
  await ask({ type: 'get_state' })
  return { ask, say, widget, warnings, until, events, end: async () => { pi.kill(); await pi.exited } }
}

const texts = (messages: Message[] | undefined) => (messages ?? []).map(message => message.text)

test('a new conversation shows the earlier notes, and tells the agent once what "load 1" means', async () => {
  const f = fixture()
  f.notes('old', 'todo', 'add', '--title', 'Write the guide')
  f.notes('old', 'notes', 'title', 'guide half done')
  const pi = await start(f, 'new')
  expect(pi.widget()?.[0]).toBe('Previous notes in app')
  expect(pi.widget()?.[1]).toMatch(/^ {2}1 {2}Today \d\d:\d\d {2}guide half done {2}1 open$/)
  expect(pi.widget()?.at(-1)).toBe('Say "load 1", or just start.')
  await pi.say('load 1')
  expect(pi.widget()).toBeUndefined()
  const offered = texts(f.requests()[0]).find(text => text.includes('"load 1"') && text.includes('guide half done'))
  expect(offered).toContain('notes load ID --session new')
  await pi.say('go on')
  expect(texts(f.requests().at(-1)).filter(text => text.includes('guide half done'))).toHaveLength(1)
})

test('what a load brought stands above the prompt until the next message; unloading takes it away', async () => {
  const f = fixture()
  f.notes('old', 'todo', 'add', '--title', 'Write the guide')
  f.notes('old', 'keep', '--text', 'Deploys run from main only.')
  const pi = await start(f, 'new')
  await pi.say('hello')
  await pi.say(`run: '${cli}' notes load 1 --session new`)
  const lines = ['Loaded: Write the guide  Say "unload it" to undo.', '  Todo   Write the guide', '  Kept   Deploys run from main only.']
  expect(pi.widget()).toEqual(lines)
  await pi.say('go on')
  expect(pi.widget()).toBeUndefined()
  // A load that fails brings nothing.
  await pi.say(`run: '${cli}' notes load 9 --session new`)
  expect(pi.widget()).toBeUndefined()
  await pi.say(`run: '${cli}' notes unload --session new && '${cli}' notes load 1 --session new`)
  expect(pi.widget()).toEqual(lines)
  await pi.say(`run: '${cli}' notes unload --session new`)
  expect(pi.widget()).toBeUndefined()
})

test('no notes, or NOTES_KEEPING_OFFER=off, shows nothing', async () => {
  const f = fixture()
  const empty = await start(f, 'one')
  expect(empty.widget()).toBeUndefined()
  f.notes('old', 'todo', 'add', '--title', 'Write the guide')
  const off = await start(f, 'two', { NOTES_KEEPING_OFFER: 'off' })
  expect(off.widget()).toBeUndefined()
  await off.say('hello')
  expect(texts(f.requests()[0])).toEqual(['hello'])
})

test('a waiting note goes out once, with the next message', async () => {
  const f = fixture()
  const pi = await start(f, 's1')
  await pi.say('first')
  f.notes('s1', 'note', 'add', '--quote', 'CSV', '--text', 'or JSON?')
  expect(pi.warnings()).toEqual([])
  await pi.say('second')
  expect(pi.warnings()).toEqual(['1 note sent.'])
  await pi.say('third')
  expect(pi.warnings()).toHaveLength(1)
  expect(texts(f.requests()[1]).some(text => text.includes('> CSV\nor JSON?'))).toBe(true)
  expect(texts(f.requests().at(-1)).filter(text => text.includes('or JSON?'))).toHaveLength(1)
  // The user sees it in the conversation.
  const shown = pi.events.filter(event => event.type === 'message_end').map(event => event.message as { display?: boolean })
  expect(shown.some(message => message.display === true && JSON.stringify(message).includes('or JSON?'))).toBe(true)
})

test('a message another extension sends leaves the note for the user\'s next one', async () => {
  const f = fixture()
  const pi = await start(f, 's1')
  f.notes('s1', 'note', 'add', '--quote', 'CSV', '--text', 'or JSON?')
  await pi.say('/other from a program')
  expect(texts(f.requests().at(-1))).toEqual(['from a program'])
  await pi.say('mine')
  expect(texts(f.requests().at(-1)).filter(text => text.includes('or JSON?'))).toHaveLength(1)
})

test('/new and a fork in a running pi are offered the conversation they leave', async () => {
  const f = fixture()
  const pi = await start(f, 's1')
  await pi.say('first')
  await pi.say('second')
  f.notes('s1', 'todo', 'add', '--title', 'Write the guide')
  const { data } = await pi.ask({ type: 'get_fork_messages' }) as unknown as { data: { messages: { entryId: string; text: string }[] } }
  await pi.ask({ type: 'fork', entryId: data.messages.find(message => message.text === 'second')!.entryId })
  expect(pi.widget()?.[1]).toContain('1 open')
  await pi.say('second again')
  expect(pi.widget()).toBeUndefined()
  expect(texts(f.requests().at(-1))[0]).toBe('first')
  await pi.ask({ type: 'new_session' })
  expect(pi.widget()?.[1]).toContain('1 open')
})

test('a waiting note goes with a message sent while the agent works', async () => {
  const f = fixture()
  const pi = await start(f, 's1')
  const from = pi.events.length
  await pi.ask({ type: 'prompt', message: `wait: ${join(f.root, 'go')}` })
  await pi.until(from, event => event.type === 'agent_start')
  f.notes('s1', 'note', 'add', '--quote', 'CSV', '--text', 'or JSON?')
  await pi.ask({ type: 'prompt', message: 'also this', streamingBehavior: 'steer' })
  writeFileSync(join(f.root, 'go'), '')
  await pi.until(from, event => event.type === 'agent_settled')
  const sent = texts(f.requests().at(-1)).find(text => text.startsWith('also this'))
  expect(sent).toContain('> CSV\nor JSON?')
  expect(pi.warnings()).toEqual(['1 note sent.'])
})

test('a resumed or compacted conversation gets its list and kept texts back', async () => {
  const f = fixture()
  const first = await start(f, 's1')
  await first.say('hello')
  f.notes('s1', 'todo', 'add', '--title', 'Write the guide')
  f.notes('s1', 'keep', '--text', 'Deploys run from main only.')
  await first.end()
  const pi = await start(f, 's1')
  expect(pi.widget()).toBeUndefined()
  await pi.say('again')
  const whole = (messages: Message[] | undefined) => texts(messages)
    .filter(text => text.includes('Write the guide') && text.includes('Deploys run from main only.'))
  expect(whole(f.requests().at(-1))).toHaveLength(1)
  await pi.say('and again')
  expect(whole(f.requests().at(-1))).toHaveLength(1)
  for (let i = 0; i < 3; i++) await pi.say(`${i} ${'long '.repeat(20_000)}`)
  await pi.ask({ type: 'compact' })
  await pi.say('after')
  const after = f.requests().at(-1)
  expect(texts(after)).not.toContain('again')
  expect(whole(after)).toHaveLength(1)
})

test('an agent about to finish is reminded once of the todo it left working, and acts as an agent', async () => {
  const f = fixture()
  const pi = await start(f, 's1')
  await pi.say(`run: ${cli} todo add --title 'Write the guide'`)
  const [todo] = f.notes('s1', 'todo', 'list')
  expect(todo.title).toBe('Write the guide')
  const before = f.requests().length
  await pi.say(`run: ${cli} todo set ${todo.id} working`)
  expect(f.requests().at(-1)?.at(-1)?.text).toContain(`${todo.id}  Write the guide`)
  // The command, its result, and the one answer to the reminder.
  expect(f.requests().length - before).toBe(3)
  await pi.say(`run: ${cli} keep --text kept; ${cli} keep remove 1`)
  expect(texts(f.requests().at(-1)).join('\n')).toContain('only the user changes or removes a note or a kept text')
})

test('an agent that changes todos after its reminder still finishes', async () => {
  const f = fixture()
  const pi = await start(f, 's1')
  await pi.say(`always: ${cli} todo add --title more`)
  // The command and its result, then the same again for the one reminder.
  expect(f.requests()).toHaveLength(4)
  expect(f.notes('s1', 'todo', 'list')).toHaveLength(2)
})

test('in tmux, pi names its conversation on its pane; a pi that an agent starts there does not', async () => {
  const f = fixture()
  const { TMUX: _, TMUX_PANE: __, ...env } = f.env
  const socket = join(f.root, 'tmux.sock')
  const tmux = (...args: string[]) => Bun.spawnSync(['tmux', '-S', socket, '-f', '/dev/null', ...args], { cwd: f.app, env }).stdout.toString().trim()
  const pane = tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-x', '100', '-y', '30', ...command(f, 'shown'))
  running.push({ kill: () => tmux('kill-server') })
  const named = () => tmux('show-options', '-pqv', '-t', pane, '@notes-keeping-session')
  for (let waited = 0; named() === '' && waited < 10_000; waited += 100) await Bun.sleep(100)
  expect(named()).toBe('shown')
  const nested = await start(f, 'nested', { TMUX: `${socket},1,0`, TMUX_PANE: pane })
  await nested.say('hello')
  expect(named()).toBe('shown')
})

test('the agent cannot act as the user or write in the notes folder', async () => {
  const f = fixture()
  const pi = await start(f, 's1')
  const file = join(f.root, 'notes/mine.md')
  writeFileSync(file, 'mine')
  const answer = async (message: string) => {
    await pi.say(message)
    return f.requests().at(-1)?.at(-1)?.text
  }
  expect(await answer(`run: ${cli} todo add --title x --as human`)).toContain('an agent does not act as the user')
  expect(await answer(`write: ${file}`)).toContain('only the user writes them')
  expect(await answer('write: ../notes/mine.md')).toContain('only the user writes them')
  symlinkSync(join(f.root, 'notes'), join(f.app, 'link'))
  expect(await answer('write: link/new.md')).toContain('only the user writes them')
  expect(await answer(`run: echo x > ${file}`)).toContain('only the user writes them')
  expect(readFileSync(file, 'utf8')).toBe('mine')
  await answer('write: free.md')
  expect(readFileSync(join(f.app, 'free.md'), 'utf8')).toBe('x')
})

test('a store that cannot be read is told to the user, and the message still goes', async () => {
  const f = fixture()
  mkdirSync(join(f.root, 'notes/.lists'))
  writeFileSync(join(f.root, 'notes/.lists/lists.sqlite'), 'not a database '.repeat(100))
  const pi = await start(f, 's1')
  await pi.say('hello')
  expect(pi.warnings().some(text => text.startsWith('notes-keeping: '))).toBe(true)
  expect(texts(f.requests()[0])).toEqual(['hello'])
})
