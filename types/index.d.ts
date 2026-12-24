export type Sections = {
  continuation: string | undefined
  sessions: readonly string[]
  objectives: string
  updates: string
  todo: string
  important: string
  chat: string
  logs: string
}

export type Notes = { path: string; sections: Sections }

export type NameParts = { date: string; time: string; project: string; shortId: string }

// row: the transcript row the selection lies in; isPlaced: the selection pane is drawn; hadFocus: it held the keyboard, so losing it closes it;
// isPasted: the selection lies in the text of the Paste view.
export type Select = { mode: 'menu' | 'reply'; selection: string; row?: string; isPlaced: boolean; hadFocus: boolean; isPasted?: true }

// A reply's anchor: the note's id, the transcript row (requestId) the quoted text was selected in, and which occurrence of it in that row.
export type Note = { id: string; row: string; at: number }

// pasted: agent holds text the captain pasted (from source, when named) and user the notes taken on it; whole, when agent
// is a part of it, holds the whole pasted text.
// saved: its id in the store of notes; without one it lives only as long as this process.
export type Pair = { agent: string; user: string; saved?: number; note?: Note; pasted?: { source?: string; whole?: string } }

export type ChatNote = Note & { agent: string; user: string }

// item: one todo item whole, opened from the Todos view; note: one reply, opened from its mark in the transcript; work:
// the firstmate fleet, work-item one row of it whole, and work-report that row's report read in the pane; paste: text the
// captain pasted, to select parts of and note.
export type Kept = { id: number; text: string }

export type View = 'paste' | 'todos' | 'objectives' | 'chat' | 'queue' | 'history' | 'logs' | 'item' | 'note' | 'work' | 'work-item' | 'work-report'

// The note the History view shows whole (preview) or is about to attach (confirm).
export type Opened = { name: string; step: 'preview' | 'confirm' }

// What `bridge fleet` reads from the head of a row's report: its title, its outcome line, what it asks the captain, and
// the file's mtime in epoch seconds.
export type ReportSummary = { title: string; outcome: string | null; ask: string | null; at: number }

// One row of `bridge fleet`: a task with a meta, or one linked to an open todo item. at: the epoch second of its last
// state line. flag: "?" waits on firstmate. answer: what a reply to it starts with.
export type FleetRow = {
  task: string
  kind: string | null
  title: string | null
  word: string
  at: number | null
  flag: '?' | ''
  waiting: string
  window: string | null
  live: boolean
  gone: boolean
  pr: string | null
  report: string | null
  // null when the row names no report or it could not be read.
  summary: ReportSummary | null
  // The open todo items, by id, a link ties to the row's task, in file order.
  todos: string[]
  answer: string | null
}

// One line under a to-do in the Todos view.
export type SubLine = { text: string }

// Earlier notes of this directory, newest first, as `notes list` prints them; more when older ones were left out.
export type Offer = { notes: { id: string; at: number; title: string; open: number; kept: number; waiting: number }[]; more: boolean }

// at: when the plugin read it, in clock milliseconds.
export type Fleet = { rows: FleetRow[]; at: number }

// What the Work view lists beside the work without a to-do: gone workers (6).
export type WorkShown = 'gone'

export type Todo = { id: string; text: string; status: 'todo' | 'in-progress' | 'done' | 'declined' | 'blocked' | 'paused' }

declare module 'claude-code' {
  interface PluginState {
    'notes-keeping': {
      notes: Notes | null
      select: Select | null
      handled: string
      queue: Pair[]
      kept: Kept[]
      removed: { noun: 'note' | 'keep'; id: number } | null
      editing: boolean
      draft: string
      pasteText: string
      view: View
      isNotesOpen: boolean
      offer: Offer | null
      picked: Opened | null
      cursor: string | null
      todoCursor: string | null
      todoOpen: string | null
      todoPausing: string | null
      noteOpen: string | null
      hidden: Todo['status'][]
      fleet: Fleet | null
      workShown: WorkShown[]
      workCursor: string | null
      workOpen: string | null
      workAnswering: boolean
      reportFrom: View
    }
  }
}
