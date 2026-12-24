// What an agent may not do to the notes, for the hosts that can stop a tool call: Claude Code, pi and Codex. Best effort: it stops
// mistakes, not intent.
const NAME = 'notes-keeping'
const FOLDER = '.notes-keeping'

export function isUnder(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`)
}

export function denial(path: string): string {
  return `${NAME}: ${path} is the user's notes; only the user writes them.`
}

// A redirect to a file (not 2>&1 or 2>/dev/null), an in-place edit, or a command that writes, moves or runs code.
const BASH_WRITE = /(?<![0-9])>(?!&)|\bsed\b[^|;&]*\s-i|\b(?:tee|rm|mv|cp|truncate|dd|touch|install|ln|python3?|perl|node|ruby|sqlite3)\b/

// A notes-keeping command that says the human acts.
const AS_HUMAN = /\bnotes-keeping\b.*(?:\s--as[=\s]\s*['"]?human\b)|"actor"\s*:\s*"captain".*\bnotes-keeping\b/

// Denies a shell command that acts as the human, or that names the notes folder and writes; a command can name a path many
// ways.
export function commandDenial(command: string, dir: string): string | undefined {
  if (AS_HUMAN.test(command)) return `${NAME}: an agent does not act as the user; run it without --as human or the captain actor.`
  const named = [dir, `~/${FOLDER}`, `$HOME/${FOLDER}`, `\${HOME}/${FOLDER}`].find(spelling => command.includes(spelling))
  return named !== undefined && BASH_WRITE.test(command) ? denial(named) : undefined
}
