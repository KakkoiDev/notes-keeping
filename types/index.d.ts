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

// row: the transcript row the selection lies in; isPlaced: the selection pane is drawn; hadFocus: it held the keyboard, so losing it closes it.
export type Select = { mode: 'menu' | 'reply'; selection: string; row?: string; isPlaced: boolean; hadFocus: boolean }

// A reply's anchor: the note's id, the transcript row (requestId) the quoted text was selected in, and which occurrence of it in that row.
export type Note = { id: string; row: string; at: number }

// pasted: agent holds text the captain pasted (from source, when named) and user the notes taken on it.
// saved: its id in the store of notes; without one it lives only as long as this process.
export type Pair = { agent: string; user: string; saved?: number; note?: Note; pasted?: { source?: string } }

export type ChatNote = Note & { agent: string; user: string }

export type Kept = { id: number; text: string }

// What the panel shows: the waiting notes and kept texts, or one note opened from its mark in the transcript.
export type View = 'notes' | 'note'

// Earlier notes of this directory, newest first, as `notes list` prints them; more when older ones were left out.
export type Offer = { notes: { id: string; at: number; title: string; open: number; kept: number; waiting: number }[]; more: boolean }

// What a load brought into the conversation. id is new for each load; at is when it happened.
export type Loaded = { id: number; at: number; title: string; todos: string[]; kept: string[]; notes: string[] }

declare module 'claude-code' {
  interface PluginState {
    'notes-keeping': {
      notes: Notes | null
      select: Select | null
      handled: string
      queue: Pair[]
      kept: Kept[]
      removed: { noun: 'note' | 'keep'; id: number } | null
      view: View
      isHelp: boolean
      isNotesOpen: boolean
      offer: Offer | null
      loaded: Loaded | null
      noteOpen: string | null
    }
  }
}
