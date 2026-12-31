/**
 * Applies a scene recipe while variables are rolled (see shared/scene-recipes.ts).
 *
 * Each variable with conditions reads its rows through narrowSource(), which hides the rows that do not match.
 * When that leaves nothing, or forces a `??` fallback the workbook would not have used, the attempt is thrown away
 * and rolled again, so a condition on a later variable also steers the earlier ones it depends on.
 *
 * Pure module (no Electron / fs).
 */

import { cellMatches, rowId, type RecipeCondition } from '../../shared/scene-recipes'
import type { FragmentEntry, FragmentSource } from './processor'

/** Thrown to abandon an attempt; the message is only shown when every attempt failed. */
export class RecipeConflict extends Error {
  constructor(readonly variable: string) {
    super(`No match for the conditions on "${variable}".`)
    this.name = 'RecipeConflict'
  }
}

const columnName = (column: string): string =>
  column
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')

export function entryMatches(
  entry: { key?: string; fields?: ReadonlyMap<string, string> },
  value: string,
  conditions: RecipeCondition[]
): boolean {
  return conditions.every((condition) => {
    const column = condition.column?.trim() ?? ''
    if (column === '#') {
      return cellMatches(rowId(entry.key ?? '', value), condition)
    }
    if (column.toLowerCase() === 'key') return cellMatches(entry.key ?? '', condition)
    if (column) return cellMatches(entry.fields?.get(columnName(column)) ?? '', condition)
    // no column: the value itself, or the row's name
    if (condition.op === 'not') {
      return cellMatches(value, condition) && cellMatches(entry.key ?? '', condition)
    }
    return cellMatches(value, condition) || (!!entry.key && cellMatches(entry.key, condition))
  })
}

/** A cell that only points at other rows: its target is what the conditions are about. */
const isPointer = (entry: FragmentEntry): boolean => /^<[^<>|]+\/[^<>|]+>$/.test(entry.line.trim())

/** `source` without the sheet rows that do not match. `onEmptied` hears of every lookup the conditions emptied. */
export function narrowSource(
  source: FragmentSource,
  conditions: RecipeCondition[],
  onEmptied: () => void
): FragmentSource {
  if (!source.getEntries) return source
  return {
    ...source,
    getEntries: (path) => {
      const entries = source.getEntries!(path)
      if (!entries || entries.length === 0) return entries
      const kept = entries.filter(
        (entry) => isPointer(entry) || entryMatches(entry, entry.line, conditions)
      )
      if (kept.length === 0) onEmptied()
      return kept
    }
  }
}
