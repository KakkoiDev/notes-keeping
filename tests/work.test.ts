import { describe, expect, test } from 'claude-code/testing'

import type { FleetRow } from '../types'
import { ageOf, details, reportHead, reportLines, selectedRow, todoLines, unlinkedRows, unlinkedText, waitingText } from '../hooks/work'

const NOW = Date.UTC(2026, 10, 5, 2, 0, 0)
const S = Math.floor(NOW / 1000)
const row = (task: string, extra: Partial<FleetRow> = {}): FleetRow => ({
  task, kind: 'scout', title: null, word: 'working', at: S - 60, flag: '', waiting: '', window: `s:fm-${task}`, live: true, gone: false,
  pr: null, report: null, summary: null, todos: [], answer: null, ...extra,
})
const CLEANROOM = {
  title: 'Cleanroom POC - report (step 1 blocked)',
  outcome: 'BLOCKED at spec step 1. Local webapp app is not running.',
  ask: 'Start the webapp API server and web frontend locally.',
  at: S - 9 * 86400,
}

describe('waiting', () => {
  test('a gone worker reads "gone:" and the last line, not the bridge sentence', () => {
    expect(waitingText('firstmate: worker gone; last: webapp app not running')).toBe('gone: webapp app not running')
    expect(waitingText('firstmate: worker gone; no state line')).toBe('gone: no state line')
    expect(waitingText('worker: implementing')).toBe('worker: implementing')
  })
})

describe('unlinked rows', () => {
  test('the Work view lists the live workers no open to-do links; gone rows only while shown', () => {
    const rows = [
      row('run'),
      row('linked', { todos: ['ab12cd3'] }),
      row('ended', { word: 'finished', live: false }),
      row('old', { word: 'done', live: false, gone: true }),
    ]
    expect(unlinkedRows(rows, []).map(r => r.task)).toEqual(['run'])
    expect(unlinkedRows(rows, ['gone']).map(r => r.task)).toEqual(['run', 'old'])
  })
})

describe('report lines', () => {
  test('a row with a report summary gets its age, title and outcome; the ask only where the row waits on someone', () => {
    const r = row('cleanroom-poc', { flag: '?', report: '/fm/data/cleanroom-poc/report.md', summary: CLEANROOM })
    expect(reportLines(r, NOW)).toEqual([
      'report 9d  Cleanroom POC - report (step 1 blocked): BLOCKED at spec step 1. Local webapp app is not running.',
      'needs  Start the webapp API server and web frontend locally.',
    ].map(line => (line.length <= 85 ? line : `${line.slice(0, 84)}…`)))
    expect(reportLines({ ...r, flag: '' }, NOW)).toHaveLength(1)
  })

  test('a report with no outcome shows its title alone; one that could not be read shows its path; no report, no line', () => {
    expect(reportLines(row('x', { report: '/r.md', summary: { title: 'T', outcome: null, ask: null, at: S - 120 } }), NOW)).toEqual(['report 2m  T'])
    expect(reportLines(row('x', { report: '/gone/r.md' }), NOW)).toEqual(['report  /gone/r.md (not readable)'])
    expect(reportLines(row('x'), NOW)).toEqual([])
  })
})

describe('report head', () => {
  test('the reader opens on the title with its age and b at the right edge, then the kind and the to-do; no path line', () => {
    const r = row('cleanroom-poc', { report: '/fm/data/cleanroom-poc/report.md', summary: CLEANROOM })
    expect(reportHead(r, NOW, { label: 'Fix the cleanroom', mark: '[~]' })).toEqual([
      `${'Cleanroom POC - report (step 1 blocked)'.padEnd(89 - '9d ago · b: back'.length)}9d ago · b: back`,
      'scout · to-do: Fix the cleanroom [~]',
    ])
    expect(reportHead(r, NOW)).toEqual([`${'Cleanroom POC - report (step 1 blocked)'.padEnd(89 - '9d ago · b: back'.length)}9d ago · b: back`, 'scout'])
  })
})

describe('details', () => {
  test('the details put the report summary right under the name, before the raw state line', () => {
    const r = row('cleanroom-poc', { flag: '?', word: 'blocked', live: false, report: '/fm/data/cleanroom-poc/report.md', summary: CLEANROOM, waiting: 'firstmate: worker gone; last: app down' })
    expect(details(r, 'cleanroom-poc', NOW, undefined).slice(0, 6)).toEqual([
      'cleanroom-poc  ·  cleanroom-poc  ·  scout  ·  worker window gone',
      'report  Cleanroom POC - report (step 1 blocked)  (9d ago, v reads it here)',
      'outcome BLOCKED at spec step 1. Local webapp app is not running.',
      'needs   Start the webapp API server and web frontend locally.',
      'last    blocked 1m ago: gone: app down',
      'PR      none recorded',
    ])
  })
})

describe('lines from real fleet output', () => {
  test('a worker line names a PR link in its text as <repo>#<n>', () => {
    const done = row('w', { word: 'done', todos: ['t1'], waiting: 'PR https://github.com/acme/webapp/pull/28276', live: false })
    expect(todoLines([done], 't1', 'done', NOW)[0].text).toBe('      worker finished 1m ago · PR webapp#28276')
  })
  test('a worker line whose text already names its PR does not name it again', () => {
    const pr = 'https://github.com/acme/webapp/pull/28077'
    const done = row('w', { word: 'done', todos: ['t1'], waiting: `PR ${pr} checks green`, pr, live: false })
    expect(todoLines([done], 't1', 'done', NOW)[0].text).toBe('      worker finished 1m ago · PR webapp#28077 checks green')
  })
  test('a worker line with no time carries no age', () => {
    const stopped = row('w', { word: 'stopped', todos: ['t1'], at: null, live: false })
    expect(todoLines([stopped], 't1', 'done', NOW)[0].text).toBe('      worker stopped')
  })
  test('the reader head leaves out a kind the row does not have', () => {
    expect(reportHead(row('w', { kind: null, summary: CLEANROOM }), NOW, { label: 'Fix it', mark: '[~]' })[1]).toBe('to-do: Fix it [~]')
  })
})

describe('ages', () => {
  test('an age is the largest whole unit: s under a minute, m under an hour, h under a day, then d; no time is -, a time ahead is 0s', () => {
    expect(ageOf(null, NOW)).toBe('-')
    expect(ageOf(S, NOW)).toBe('0s')
    expect(ageOf(S + 30, NOW)).toBe('0s')
    expect(ageOf(S - 59, NOW)).toBe('59s')
    expect(ageOf(S - 60, NOW)).toBe('1m')
    expect(ageOf(S - 3599, NOW)).toBe('59m')
    expect(ageOf(S - 3600, NOW)).toBe('1h')
    expect(ageOf(S - 86399, NOW)).toBe('23h')
    expect(ageOf(S - 86400, NOW)).toBe('1d')
  })
})

describe('the line under the Todos list', () => {
  test('counts the live workers no to-do links; none of them, no line', () => {
    expect(unlinkedText({ rows: [row('linked', { todos: ['ab12cd3'] })], at: S })).toBeUndefined()
    expect(unlinkedText({ rows: [row('w'), row('w2'), row('ended', { word: 'finished', live: false }), row('old', { gone: true })], at: S })).toBe('Not on a to-do: 2 workers')
    expect(unlinkedText({ rows: [row('w')], at: S })).toBe('Not on a to-do: 1 worker')
  })
})

describe('selection in the Work view', () => {
  test('the ring stays on its row while shown, else the first row; no rows, none', () => {
    const rows = [row('a'), row('b')]
    expect(selectedRow(rows, 'b')).toBe('b')
    expect(selectedRow(rows, 'gone')).toBe('a')
    expect(selectedRow(rows, null)).toBe('a')
    expect(selectedRow([], 'a')).toBeUndefined()
  })
})
