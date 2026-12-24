// What every command of notes-keeping is and takes: its help, and the errors about how it was typed.
export const REPOSITORY = 'https://github.com/KakkoiDev/notes-keeping'
const ISSUES = `${REPOSITORY}/issues`

// options names entries of OPTIONS. docs is a heading of the README.
type Command = { about: string; usage: string; options?: readonly string[]; examples?: readonly string[]; more?: string; docs: string }

const OPTIONS: Record<string, [syntax: string, about: string]> = {
  title: ['--title TITLE', 'one line, up to 1,000 characters'],
  detail: ['--detail TEXT', 'more about the todo'],
  reason: ['--reason TEXT', 'why; stuck needs one'],
  quote: ['--quote TEXT', 'the part of the reply the note is on, up to 20,000 characters'],
  text: ['--text TEXT', 'up to 4,000 characters'],
  row: ['--row ROW', 'the panel row the note is on; goes with --at'],
  at: ['--at N', 'the place in that row'],
  all: ['--all', 'the older or closed ones too'],
  full: ['--full', 'the todos and kept texts'],
  changes: ['--changes', 'the waiting notes, and the todos that someone else changed; marks the notes sent'],
  hook: ['--hook', "read a Claude Code hook's input from stdin and answer as that hook"],
  as: ['--as WHO', 'human or agent:NAME; the default is the agent that runs the command, else human'],
  session: ['--session ID', 'the conversation; the default is the one the command runs in'],
  request: ['--request ID', 'makes a repeat of the same change harmless'],
  status: ['--status STATUS', 'todo, in-progress, done, declined, blocked or paused'],
  date: ['--date YYYY-MM-DD', 'the due date; none clears it'],
  destination: ['--destination WHERE', 'private or team'],
  watch: ['--watch SECONDS', 'keep syncing, with this pause; at least 10'],
  keep: ['--keep local|remote', 'which side to keep'],
  today: ['--today YYYY-MM-DD', 'recap as if it were this day'],
  port: ['--port PORT', 'the port to listen on, 4370 by default; 0 takes any free one'],
  json: ['--json', 'print JSON'],
  plain: ['--plain', 'print lines of text; the default in a terminal, while a pipe gets JSON'],
  quiet: ['-q, --quiet', 'print only errors, and the ID of what was added'],
  help: ['-h, --help', 'show this help'],
}

const LISTS = ['as', 'session', 'request', 'json']
const CHANGE = [...LISTS, 'quiet']
const TASKS = ['json', 'plain']
const TODOS = 'todos-for-any-agent'
const PREVIOUS = 'previous-notes-for-any-agent'
const NOTES = 'notes-and-kept-texts-for-any-agent'
const WORKLIST = 'shared-local-worklist'
const NOTION = 'notion-sync-for-team-tasks'
const TMUX = 'selected-text-in-tmux-for-any-agent'
const INSTALL = 'install'

// Groups of commands: `notes-keeping todo` alone is no command.
export const GROUPS: Record<string, { about: string; docs: string }> = {
  todo: { about: 'Keep the todo list of a conversation.', docs: TODOS },
  notes: { about: 'Continue an earlier conversation, and see what this one holds.', docs: PREVIOUS },
  note: { about: 'Write notes on parts of a reply; they go out with your next message.', docs: NOTES },
  tasks: { about: 'Keep the worklist that every conversation shares.', docs: WORKLIST },
  tmux: { about: 'Set up the tmux keys that write a note on selected text.', docs: TMUX },
}

export const COMMANDS: Record<string, Command> = {
  'todo add': { about: 'Add a todo.', usage: '--title TITLE [--detail TEXT]', options: ['title', 'detail', ...CHANGE], examples: ["todo add --title 'Write the import guide' --detail 'two pages'"], docs: TODOS },
  'todo set': { about: 'Move a todo.', usage: 'ID working|stuck|done|dropped [--reason TEXT]', options: ['reason', ...CHANGE], examples: ['todo set ab12cd3 done', "todo set ab12cd3 stuck --reason 'waiting for your answer: CSV or JSON?'"], docs: TODOS },
  'todo list': { about: 'List the open todos.', usage: '[--all]', options: ['all', ...LISTS], examples: ['todo list --all'], docs: TODOS },
  'notes list': { about: 'List the three newest earlier conversations of this project.', usage: '[--all]', options: ['all', ...LISTS], examples: ['notes list --all'], docs: PREVIOUS },
  'notes load': { about: 'Continue an earlier conversation here: its open todos, kept texts and waiting notes.', usage: '[NUMBER|ID]', options: LISTS, examples: ['notes load 1'], more: 'NUMBER is the one that notes list shows. Without it, the newest is loaded. To undo it: notes-keeping notes unload', docs: PREVIOUS },
  'notes unload': { about: 'Undo the last load.', usage: '', options: LISTS, docs: PREVIOUS },
  'notes title': { about: 'Say in one line where the work of this conversation stands.', usage: 'TITLE', options: CHANGE, examples: ["notes title 'export half done, waiting on test data'"], docs: PREVIOUS },
  'notes show': { about: 'Show the waiting notes and the kept texts, with their IDs.', usage: '', options: LISTS, docs: NOTES },
  'note add': { about: 'Write a note on a part of a reply.', usage: '--quote TEXT --text TEXT [--row ROW --at N]', options: ['quote', 'text', 'row', 'at', ...CHANGE], examples: ["note add --quote 'The limit is 100 a minute.' --text 'Is that per user?'"], docs: NOTES },
  'note edit': { about: 'Change a waiting note.', usage: 'ID --text TEXT', options: ['text', ...CHANGE], examples: ["note edit 12 --text 'Per user or per team?'"], docs: NOTES },
  'note remove': { about: 'Remove a waiting note.', usage: 'ID', options: CHANGE, more: 'To undo it: notes-keeping note restore ID', docs: NOTES },
  'note restore': { about: 'Put a removed note back.', usage: 'ID', options: CHANGE, docs: NOTES },
  'note send': { about: 'Print the waiting notes and mark them sent.', usage: '', options: LISTS, docs: NOTES },
  keep: { about: 'Keep a text for the rest of the conversation.', usage: '--text TEXT', options: ['text', ...CHANGE], examples: ["keep --text 'Deploys run from main only.'"], docs: NOTES },
  'keep remove': { about: 'Remove a kept text.', usage: 'ID', options: CHANGE, more: 'To undo it: notes-keeping keep restore ID', docs: NOTES },
  'keep restore': { about: 'Put a removed kept text back.', usage: 'ID', options: CHANGE, docs: NOTES },
  'tasks list': { about: 'List the shared tasks.', usage: '', options: TASKS, docs: WORKLIST },
  'tasks create': { about: 'Add a shared task.', usage: 'TITLE [--status STATUS] [--date YYYY-MM-DD] [--destination private|team]', options: ['title', 'status', 'date', 'destination', ...TASKS, 'quiet'], examples: ["tasks create 'Review the draft' --date 2027-03-01"], more: 'The title can also be given as --title TITLE.', docs: WORKLIST },
  'tasks edit': { about: 'Change a shared task.', usage: 'ID [--title TITLE] [--status STATUS] [--date YYYY-MM-DD|none] [--destination private|team]', options: ['title', 'status', 'date', 'destination', ...TASKS, 'quiet'], examples: ['tasks edit ab12cd3 --status done', 'tasks edit ab12cd3 --date none'], docs: WORKLIST },
  'tasks sync': { about: 'Send and fetch the changes of team tasks in Notion.', usage: '[--watch SECONDS]', options: ['watch', ...TASKS], examples: ['tasks sync --watch 60'], docs: NOTION },
  'tasks resolve': { about: 'Settle a task that was changed both here and in Notion.', usage: 'ID --keep local|remote', options: ['keep', ...TASKS], examples: ['tasks resolve ab12cd3 --keep local'], more: 'The changes of the other side are lost.', docs: NOTION },
  'tasks recap': { about: 'List the tasks completed on the previous working day.', usage: '[--today YYYY-MM-DD]', options: ['today', ...TASKS], docs: 'previous-working-day-recap' },
  dashboard: { about: 'Show the shared tasks in a browser, until Ctrl+C.', usage: '[--port PORT]', options: ['port'], examples: ['dashboard --port 0'], docs: WORKLIST },
  '--file': {
    about: 'Show or change one notes file.', usage: 'PATH show|status|add|objective|update|important [TEXT]',
    examples: ['--file note.md show', "--file note.md add 'Ship the adapter'", "--file note.md status ITEM_ID paused --reason 'waiting for review'"],
    more: [
      'show                               print the file',
      '  status ITEM STATUS [--reason TEXT] move a todo; ITEM is its ID or exact label, STATUS is',
      '                                     todo, in-progress, done, declined, blocked or paused',
      '  add TEXT                           add a todo',
      '  objective TEXT                     set the objective',
      '  update TEXT                        add an update',
      '  important TEXT                     add a fact to keep',
      '  Write -- before a text that is itself an option, such as: add -- --help',
    ].join('\n'),
    docs: 'the-notes-file-of-a-codex-conversation',
  },
  'tmux install': { about: 'Add the notes-keeping keys to ~/.tmux.conf and to the running tmux.', usage: '', options: ['quiet'], more: 'To see them first: notes-keeping tmux print. To undo it: notes-keeping tmux uninstall', docs: TMUX },
  'tmux uninstall': { about: 'Take the notes-keeping keys out of ~/.tmux.conf.', usage: '', options: ['quiet'], more: 'Restart tmux to get the earlier keys back.', docs: TMUX },
  'tmux print': { about: 'Print the lines that install would add, and change nothing.', usage: '', docs: TMUX },
  codex: { about: 'Start Codex so that its hooks know the tmux pane.', usage: '[CODEX ARGUMENTS]', more: "Every argument goes to Codex: notes-keeping codex --help shows Codex's own help.", docs: 'codex-cli' },
  update: { about: 'Install the newest published version.', usage: '[--quiet]', options: ['quiet'], docs: INSTALL },
  version: { about: 'Print the version.', usage: '', more: 'The same as notes-keeping --version.', docs: INSTALL },
  stop: { about: 'End the background service that versions up to 24 December 2026 started.', usage: '', docs: TMUX },
  context: { about: 'Print what an agent should read, for its hooks.', usage: '--full|--changes', options: ['full', 'changes', 'hook', ...LISTS], examples: ['context --changes --session ID'], docs: PREVIOUS },
  'turn-end': { about: 'Remind an agent about to finish of what it left open, for its hooks.', usage: '', options: ['hook', ...LISTS], docs: PREVIOUS },
  engine: { about: 'Apply one JSON request from stdin to a notes file, for other programs.', usage: '--file PATH < REQUEST', docs: 'the-notes-file-of-a-codex-conversation' },
}

const SECTIONS: [title: string, names: readonly string[]][] = [
  ['Commands', ['todo', 'notes', 'note', 'keep', 'tasks', 'dashboard', '--file']],
  ['Setup', ['tmux', 'codex', 'update', 'version', 'stop']],
  ['For hooks and other programs', ['context', 'turn-end', 'engine']],
]
const NAMES = SECTIONS.flatMap(([, names]) => names)

// The commands under a word, such as add, set and list for todo.
export function verbsOf(word: string): string[] {
  return Object.keys(COMMANDS).filter(name => name.startsWith(`${word} `)).map(name => name.slice(word.length + 1))
}

function columns(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([left]) => left.length))
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join('\n')
}

function usageOf(name: string): string {
  return `notes-keeping ${name} ${COMMANDS[name]!.usage}`.trimEnd()
}

function examplesOf(name: string): string[] {
  return (COMMANDS[name]!.examples ?? []).map(example => `  notes-keeping ${example}`)
}

function page(parts: readonly (string | false)[]): string {
  return parts.filter(part => part !== false).join('\n\n')
}

function section(title: string, lines: readonly string[]): string | false {
  return lines.length > 0 && `${title}:\n${lines.join('\n')}`
}

function rootHelp(): string {
  return page([
    'notes-keeping keeps todos, notes and kept texts next to your conversations with coding agents.',
    'Usage:\n  notes-keeping COMMAND [OPTIONS]',
    section('Examples', ['todo add', 'notes load', 'tasks edit'].map(name => examplesOf(name)[0]!)),
    ...SECTIONS.map(([title, names]) => section(title, [columns(names.map(name => [name, (GROUPS[name] ?? COMMANDS[name]!).about]))])),
    'For more about one: notes-keeping COMMAND --help',
    `Documentation: ${REPOSITORY}#commands\nReport a problem: ${ISSUES}`,
  ])
}

// The help for the words of a command; words after the ones that name it are ignored. undefined: there is no such command.
export function help(words: readonly string[]): string | undefined {
  const [word, verb] = words
  if (word === undefined) return rootHelp()
  const name = `${word} ${verb}` in COMMANDS ? `${word} ${verb}` : word
  const verbs = verbsOf(name).map(each => `${name} ${each}`)
  const subcommands = section('Commands', verbs.length === 0 ? [] : [columns(verbs.map(each => [each, COMMANDS[each]!.about]))])
  const more = verbs.length > 0 && `For more about one: notes-keeping ${name} COMMAND --help`
  const group = GROUPS[name]
  if (group !== undefined) {
    return page([
      group.about, section('Examples', verbs.flatMap(each => examplesOf(each).slice(0, 1))),
      section('Usage', verbs.map(each => `  ${usageOf(each)}`)), subcommands, more, `Documentation: ${REPOSITORY}#${group.docs}`,
    ])
  }
  const command = COMMANDS[name]
  if (command === undefined) return undefined
  return page([
    command.about, section('Examples', examplesOf(name)), section('Usage', [`  ${usageOf(name)}`]),
    command.more !== undefined && `  ${command.more}`,
    subcommands, section('Options', [columns([...(command.options ?? []), 'help'].map(option => OPTIONS[option]!))]), more,
    `Documentation: ${REPOSITORY}#${command.docs}`,
  ])
}

// How many letters to add, drop, change or swap with the next one to get from one word to the other.
function distance(a: string, b: string): number {
  const rows = [Array.from({ length: b.length + 1 }, (_, index) => index)]
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? rows[i - 2]![j - 2]! + 1 : Infinity
      row.push(Math.min(rows[i - 1]![j]! + 1, row[j - 1]! + 1, rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1), swapped))
    }
    rows.push(row)
  }
  return rows[a.length]![b.length]!
}

function closest(typed: string, known: readonly string[]): string | undefined {
  const near = known.map(word => ({ word, off: distance(typed, word) })).sort((a, b) => a.off - b.off)[0]
  return near !== undefined && near.off <= Math.max(1, Math.floor(typed.length / 3)) ? near.word : undefined
}

// A command typed wrong. name is the command, or the words of it that are right.
export class UsageError extends Error {
  constructor(message: string, readonly command = '') { super(message) }
}

export function unknownCommand(word: string): UsageError {
  if (word.startsWith('-')) return new UsageError(`the command comes first, before ${word}`)
  const near = closest(word, NAMES)
  if (near !== undefined) return new UsageError(`no command "${word}". Did you mean "${near}"?`)
  if (FILE_VERBS.includes(word)) return new UsageError(`${word} works on one file: notes-keeping --file PATH ${word}`, '--file')
  return new UsageError(`no command "${word}"`)
}

export const FILE_VERBS: readonly string[] = ['show', 'status', 'add', 'objective', 'update', 'important']

export function wrongVerb(group: string, verb: string | undefined): UsageError {
  const verbs = group === '--file' ? FILE_VERBS : verbsOf(group)
  if (verb === undefined) return new UsageError(`${group} needs a command: ${verbs.join(', ')}`, group)
  const near = closest(verb, verbs)
  return new UsageError(`no command "${verb}" in ${group}. ${near === undefined ? `There are: ${verbs.join(', ')}` : `Did you mean "${group} ${near}"?`}`, group)
}

export function extraArgument(command: string, extra: string): UsageError {
  return new UsageError(`${command} takes no "${extra}"${/TITLE|TEXT/.test(COMMANDS[command]?.usage ?? '') ? '. Quote a text of several words' : ''}`, command)
}

// The options a command takes, as parseArgs wants them.
export function optionsOf(command: string): Record<string, { type: 'string' | 'boolean'; short?: string }> {
  return Object.fromEntries((COMMANDS[command]!.options ?? []).map(name => {
    const [syntax] = OPTIONS[name]!
    return [name, { type: / /.test(syntax.replace(/^-\w, /, '')) ? 'string' : 'boolean', ...(/^-(\w),/.test(syntax) ? { short: syntax[1]! } : {}) }]
  }))
}

// An error of parseArgs, in words that say what to type.
export function optionError(error: unknown, command: string): UsageError {
  const { code, message } = error as Error & { code?: string }
  const typed = /'(?:-\w, )?(--?[\w-]+)/.exec(message)?.[1] ?? ''
  if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    if (typed.slice(2) in OPTIONS) return new UsageError(`${command} does not take ${typed}`, command)
    const near = closest(typed.slice(2), COMMANDS[command]!.options ?? [])
    return new UsageError(`no option ${typed}${near === undefined ? '' : `. Did you mean --${near}?`}`, command)
  }
  if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' && !/does not take/.test(message)) {
    return new UsageError(`${typed} needs a value. Write one that starts with a dash as ${typed}=-VALUE`, command)
  }
  return new UsageError(message.split('\n')[0]!, command)
}

// Written as is: console.error may add colors.
export function complain(message: string): void {
  process.stderr.write(`notes-keeping: ${message}\n`)
}

// Tells what went wrong, the message first: other programs show only that line. Returns the exit code. typed is the command
// that ran, for an error that names none.
export function report(error: unknown, isExpected: (error: unknown) => boolean, typed = ''): 1 | 2 {
  if (error instanceof UsageError) {
    const { message } = error
    const command = error.command || typed
    const usage = command in COMMANDS ? `\nUsage: ${usageOf(command)}` : command in GROUPS ? `\nUsage: notes-keeping ${command} ${verbsOf(command).join('|')}` : ''
    complain(`${message}${usage}\nFor help: notes-keeping ${command === '' ? '' : `${command} `}--help`)
    return 2
  }
  if (isExpected(error)) {
    complain((error as Error).message)
    return 1
  }
  const { message, stack } = error instanceof Error ? error : new Error(String(error))
  complain(`unexpected error: ${message}\n${process.env.DEBUG ? stack : 'To see where it happened, run it again with DEBUG=1.'}\nPlease report it: ${ISSUES}`)
  return 1
}
