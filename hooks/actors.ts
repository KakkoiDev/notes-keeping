// Who can act on a notes file. Every row of its # Logs section names exactly one of these ids. A file change the plugin
// did not make and cannot attribute is `unknown`, never the captain. `laya` is the classifier earlier versions ran: only
// rows already written name it.
export const ACTORS = [
  { id: 'captain', kind: 'human', label: 'Captain (human)' },
  { id: 'firstmate', kind: 'ai-agent', label: 'Firstmate (AI agent, Claude Opus 5.5 via bridge)' },
  { id: 'codex', kind: 'ai-agent', label: 'Codex (AI agent)' },
  { id: 'laya', kind: 'ai-agent', label: 'Laya (AI classifier, aac6fef/laya-mlx)' },
  { id: 'plugin', kind: 'plugin', label: 'Plugin (notes-keeping)' },
  { id: 'unknown', kind: 'unknown', label: 'Unknown writer' },
] as const

export type ActorId = (typeof ACTORS)[number]['id']
