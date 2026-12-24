import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isUnder } from './guard'

// The real path of a file that may not exist yet.
function realOf(path: string): string {
  return existsSync(path) || dirname(path) === path ? realpathSync(path) : join(realOf(dirname(path)), basename(path))
}

export function isInNotes(path: string, dir: string): boolean {
  return isUnder(path, dir) || isUnder(realOf(path), realOf(dir))
}
