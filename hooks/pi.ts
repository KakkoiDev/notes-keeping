import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Held } from './lists'
import type { Offer } from '../types'
import { commandDenial, denial } from './guard'
import { isLoad, loadedLines, offerContext, offerLines } from './offer'
import { isInNotes } from './real'

// Notes-keeping in pi. The data and the rules are in bin/notes-keeping-lists; this calls it at fixed moments.
const NAME = 'notes-keeping'
const BIN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin')
const TIMEOUT_MS = 10_000
// pi keeps one column free on each side of a line above the prompt.
const columns = () => (process.stdout.columns ?? 82) - 2

const notesDir = () => process.env.NOTES_KEEPING_DIR || join(homedir(), '.notes-keeping')
const hasLists = () => existsSync(join(notesDir(), '.lists/lists.sqlite'))

export default function (pi: ExtensionAPI) {
  let offer: Offer | undefined
  let isResumed = false
  // About the message in hand: whether the user sent it, and whether its agent was reminded before it finished.
  let isUser = false
  let isReminded = false

  // What one command on this conversation prints. What it says on stderr is told to the user; a failure prints nothing.
  async function lists(ctx: ExtensionContext, ...args: string[]): Promise<string> {
    try {
      const command = [...args, '--session', ctx.sessionManager.getSessionId()]
      const done = await pi.exec(join(BIN, 'notes-keeping-lists'), command, { cwd: ctx.cwd, timeout: TIMEOUT_MS })
      if (done.code === 0) {
        if (done.stderr.trim() !== '') ctx.ui.notify(done.stderr.trim(), 'info')
        return done.stdout.trim()
      }
      throw new Error(done.stderr.trim().replace(`${NAME}: `, '').split('\n')[0] || 'the command failed')
    } catch (error) {
      ctx.ui.notify(`${NAME}: ${error instanceof Error ? error.message : String(error)}`, 'warning')
      return ''
    }
  }

  pi.on('session_start', async (e, ctx) => {
    // Names the conversation on its tmux pane, for the notes-keeping key on selected text there.
    const pane = process.env.TMUX_PANE
    if (ctx.mode === 'tui' && pane) await pi.exec('tmux', ['set-option', '-p', '-t', pane, '@notes-keeping-session', ctx.sessionManager.getSessionId()])
    // A fork copies the messages into a conversation that has no notes yet.
    const isNew = e.reason === 'fork' || !ctx.sessionManager.getEntries().some(entry => entry.type === 'message')
    isResumed = !isNew && e.reason !== 'reload'
    if (!isNew || !ctx.hasUI || process.env.NOTES_KEEPING_OFFER === 'off') return
    const found = JSON.parse(await lists(ctx, 'notes', 'list', '--json') || 'null') as Offer | null
    if (found === null || found.notes.length === 0) return
    offer = found
    ctx.ui.setWidget(NAME, offerLines(found, basename(ctx.cwd), 'or just start', Date.now(), columns()))
  })

  pi.on('input', async (e, ctx) => {
    isUser = e.source !== 'extension'
    isReminded = false
    // A message sent while the agent works joins its turn: before_agent_start does not run for it.
    if (!isUser || e.streamingBehavior === undefined || e.text.startsWith('/') || !hasLists()) return
    const changes = await lists(ctx, 'context', '--changes')
    if (changes !== '') return { action: 'transform', text: `${e.text}\n\n${changes}` }
  })

  pi.on('before_agent_start', async (_e, ctx) => {
    const parts: string[] = []
    if (offer !== undefined) parts.push(offerContext(offer, `'${join(BIN, NAME)}'`, ctx.sessionManager.getSessionId(), Date.now()))
    offer = undefined
    ctx.ui.setWidget(NAME, undefined)
    if (isResumed && hasLists()) parts.push(await lists(ctx, 'context', '--full'))
    isResumed = false
    const content = parts.filter(part => part !== '').join('\n\n')
    if (content !== '') return { message: { customType: NAME, content, display: false } }
  })

  pi.on('before_agent_start', async (_e, ctx) => {
    if (!isUser || !hasLists()) return
    const content = await lists(ctx, 'context', '--changes')
    if (content !== '') return { message: { customType: NAME, content, display: true } }
  })

  // What a load brought stands where the offer was, until the next message.
  pi.on('tool_result', async (e, ctx) => {
    if (e.toolName !== 'bash' || e.isError || !isLoad(String(e.input.command))) return
    const { loaded } = JSON.parse(await lists(ctx, 'notes', 'show', '--json') || '{"loaded":null}') as Pick<Held, 'loaded'>
    ctx.ui.setWidget(NAME, loaded === null ? undefined : loadedLines(loaded, columns()))
  })

  pi.on('session_compact', async (_e, ctx) => {
    if (!hasLists()) return
    const content = await lists(ctx, 'context', '--full')
    // In the middle of a run it joins the next request; it starts none.
    if (content !== '') pi.sendMessage({ customType: NAME, content, display: false }, { triggerTurn: false })
  })

  pi.on('agent_before_settle', async (e, ctx) => {
    if (e.outcome !== 'completed' || e.continue || isReminded || !hasLists()) return
    const content = await lists(ctx, 'turn-end')
    if (content === '') return
    isReminded = true
    return { entries: [...e.entries, { type: 'custom_message', customType: NAME, content, display: false }], continue: true }
  })

  pi.on('tool_call', (e, ctx) => {
    let reason: string | undefined
    if (e.toolName === 'bash') reason = commandDenial((e.input as { command: string }).command, notesDir())
    if (e.toolName === 'write' || e.toolName === 'edit') {
      const path = resolve(ctx.cwd, (e.input as { path: string }).path.replace(/^~(?=\/)/, homedir()))
      if (isInNotes(path, notesDir())) reason = denial(path)
    }
    if (reason !== undefined) return { block: true, reason }
  })
}
