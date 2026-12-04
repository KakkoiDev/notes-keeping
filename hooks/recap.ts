import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openStore, TaskError } from './worklist'

// Kept in <notes directory>/.worklist/calendar.json. Weekdays use 0 for Sunday; holidays are YYYY-MM-DD.
type Calendar = { workdays: number[]; holidays: string[] }
export type Recap = { date: string; completed: { id: string; title: string; at: number }[] }

function readCalendar(root: string): Calendar {
  const path = join(root, '.worklist', 'calendar.json')
  let input: any
  try { input = JSON.parse(readFileSync(path, 'utf8')) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { workdays: [1, 2, 3, 4, 5], holidays: [] }
    throw new TaskError(`${path}: ${(error as Error).message}`)
  }
  const workdays = input?.workdays ?? [1, 2, 3, 4, 5]
  const holidays = input?.holidays ?? []
  if (!Array.isArray(workdays) || workdays.length === 0 || !workdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6) ||
      !Array.isArray(holidays) || !holidays.every(day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day))) {
    throw new TaskError(`${path} needs workdays as weekday numbers 0 to 6 and holidays as YYYY-MM-DD dates.`)
  }
  return { workdays, holidays }
}

function localDate(at: number): string {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function previousWorkingDate(today: string, calendar: Calendar): string {
  const day = new Date(`${today}T00:00:00Z`)
  for (let step = 0; step < 366; step++) {
    day.setUTCDate(day.getUTCDate() - 1)
    const date = day.toISOString().slice(0, 10)
    if (calendar.workdays.includes(day.getUTCDay()) && !calendar.holidays.includes(date)) return date
  }
  throw new TaskError('The work calendar has no working day in the past year.')
}

// Tasks moved to done on the previous working date, in local time, that were not reopened afterwards.
export function recap(root: string, today = localDate(Date.now())): Recap {
  const date = previousWorkingDate(today, readCalendar(root))
  using db = openStore(root)
  const events = db.query<{ seq: number; at: number; task_id: string; status: string; before: string | null }, []>(
    "SELECT seq, at, task_id, json_extract(after, '$.status') AS status, json_extract(before, '$.status') AS before FROM journal ORDER BY seq").all()
  const completed = new Map<string, number>()
  for (const event of events) {
    if (event.status !== 'done') completed.delete(event.task_id)
    else if (event.before !== 'done') {
      if (localDate(event.at) === date) completed.set(event.task_id, event.at)
      else completed.delete(event.task_id)
    }
  }
  const titles = new Map(db.query<{ id: string; title: string }, []>('SELECT id, title FROM tasks').all().map(task => [task.id, task.title]))
  return {
    date,
    completed: [...completed].sort((a, b) => a[1] - b[1]).map(([id, at]) => ({ id, title: titles.get(id) ?? id, at })),
  }
}
