import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { revisionOf } from '../hooks/mutation'
import { sections } from '../hooks/notes'

test('over-cap note rotates old chat and logs before saving a mutation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nk-rotation-'))
  const path = join(dir, 'sample.md')
  const archive = path + '.archive.md'
  const chat = Array.from({ length: 90 }, (_, i) => `[AI_AGENT] sample ${i} ${'日'.repeat(1000)}\n[USER] reply ${i}\n\n`)
  const logs = Array.from({ length: 100 }, (_, i) => `- 2026-01-01T00:00:00Z | plugin | update | - | - | row ${i}\n`)
  const pending = '- 2026-01-01T00:00:00Z | plugin | recorded | - | - | nk-0123456789abcdef pending\n'
  const before = '# Objectives\n\nKeep goal\n\n## Updates\n\n# Todo\n\n- [ ] Keep open\n\n# Important\n\n# Chat\n\n' + chat.join('') + '# Logs\n\n' + logs.join('') + pending
  writeFileSync(path, before)
  writeFileSync(archive, '# Archived logs\n\nExisting archive\n')
  expect(Buffer.byteLength(before)).toBeGreaterThan(256 * 1024)
  const env = { ...process.env, NOTES_KEEPING_DIR: dir, NOTES_KEEPING_CODEX_STATE: join(dir, 'state'), NOTES_KEEPING_BRIDGE: '', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' }
  const run = (request: object) => spawnSync(join(import.meta.dir, 'notes-keeping-engine'), ['--file', path], { env, encoding: 'utf8', input: JSON.stringify({ version: 1, actor: 'captain', transport: 'test', at: Date.UTC(2026, 1, 1), ...request }) })
  const request = { kind: 'objective', text: 'New objective', eventId: '1111111111111111' }
  const result = run(request)
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
  const active = readFileSync(path, 'utf8')
  const archived = readFileSync(archive, 'utf8')
  expect(Buffer.byteLength(active)).toBeLessThanOrEqual(192 * 1024)
  expect(sections(active).objectives).toBe('Keep goal')
  expect(sections(active).updates).toContain('New objective')
  expect(sections(active).todo).toContain('Keep open')
  expect(active).toContain(pending.trim())
  expect(active).toContain(chat.at(-1)!.trim())
  expect(archived).toContain('Existing archive')
  expect(archived).toContain(chat[0]!)
  expect(archived).toContain(logs[0]!)
  for (const line of [...chat, ...logs]) {
    expect(Number(active.includes(line)) + Number(archived.includes(line))).toBe(1)
  }
  expect(run(request).status).toBe(0)
  expect(readFileSync(archive, 'utf8')).toBe(archived)
  expect(readFileSync(path, 'utf8')).toBe(active)
  const replacement = active.replace('Keep goal', 'Keep goal edited')
  expect(run({ kind: 'replace', text: replacement, expectedRevision: revisionOf(active), eventId: '2222222222222222' }).status).toBe(0)
  expect(readFileSync(path, 'utf8')).toContain('Keep goal edited')

  // Full-note saves on already oversized legacy notes recover too, but still
  // reject stale revisions before touching either file.
  const legacy = before.replace('Keep goal', 'Legacy goal')
  writeFileSync(path, legacy)
  const next = legacy.replace('Legacy goal', 'Legacy goal edited')
  const saveRequest = { kind: 'replace', text: next, expectedRevision: revisionOf(legacy), eventId: '3333333333333333' }
  const archiveBefore = readFileSync(archive, 'utf8')
  expect(run({ ...saveRequest, expectedRevision: revisionOf(active) }).status).not.toBe(0)
  expect(readFileSync(path, 'utf8')).toBe(legacy)
  expect(readFileSync(archive, 'utf8')).toBe(archiveBefore)
  expect(run(saveRequest).status).toBe(0)
  expect(Buffer.byteLength(readFileSync(path))).toBeLessThanOrEqual(192 * 1024)
  expect(readFileSync(path, 'utf8')).toContain('Legacy goal edited')
  expect(readFileSync(archive, 'utf8').startsWith(archiveBefore)).toBe(true)
})
