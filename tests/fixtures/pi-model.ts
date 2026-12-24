import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai'
import { appendFileSync, existsSync } from 'node:fs'

// A model for the tests of hooks/pi.ts. It writes each request it gets to $FAKE_MODEL_LOG, one JSON line of {role, text}
// each, and does what the last message of the user says: "run: COMMAND", "write: PATH", "wait: PATH" (until that file is
// there), else it answers "ok". After "always: COMMAND" it runs that for every message, a reminder too. The command /other TEXT sends TEXT as another extension does.
type Message = { role: string; content: string | { type: string; text?: string }[] }

const textOf = ({ content }: Message) => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''))

export default function (pi: ExtensionAPI) {
  pi.registerCommand('other', { handler: async text => pi.sendUserMessage(text) })
  const faux = createFauxCore({ api: 'fake', provider: 'fake', models: [{ id: 'fake-1', contextWindow: 200_000 }] })
  pi.registerProvider('fake', {
    api: 'fake', baseUrl: 'http://127.0.0.1:9', apiKey: 'none',
    models: [{ id: 'fake-1', name: 'fake', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 1000 }],
    streamSimple: (model, context, options) => {
      faux.setResponses([async () => {
        const messages = (context.messages as Message[]).filter(message => message.role !== 'system')
        appendFileSync(process.env.FAKE_MODEL_LOG!, `${JSON.stringify(messages.map(message => ({ role: message.role, text: textOf(message) })))}\n`)
        const last = messages.at(-1)
        const always = messages.map(message => /^always: (.*)/.exec(textOf(message))?.[1]).find(command => command !== undefined)
        if (always !== undefined && last?.role === 'user') return fauxAssistantMessage(fauxToolCall('bash', { command: always }), { stopReason: 'toolUse' })
        const [, verb, value] = last?.role === 'user' ? (/^(run|write|wait): (.*)/.exec(textOf(last)) ?? []) : []
        if (verb === 'run') return fauxAssistantMessage(fauxToolCall('bash', { command: value }), { stopReason: 'toolUse' })
        if (verb === 'write') return fauxAssistantMessage(fauxToolCall('write', { path: value, content: 'x' }), { stopReason: 'toolUse' })
        if (verb === 'wait') while (!existsSync(value!)) await new Promise(done => setTimeout(done, 20))
        return fauxAssistantMessage('ok')
      }])
      return faux.streamSimple(model, context, options)
    },
  })
}
