/**
 * What the scene desk shows of the workbook: variables, columns, entries, counts and previews.
 *
 * Pure module (no Electron / fs).
 */

import type {
  ControlRow,
  RolledVariable,
  SceneCatalog,
  ScenePreviewRow,
  SceneTemplate,
  SceneValue,
  SheetColumnValues
} from '../../shared/types'
import {
  deskSettings,
  rowId,
  withLocks,
  type SceneDesk,
  type SceneRecipe,
  type WatchItem
} from '../../shared/scene-recipes'
import { countMatches, readControls, sheetColumnValues } from './controls'
import type { FragmentSource } from './processor'
import { rollPreview } from './request'
import type { SheetEntry, SpreadsheetSource } from './spreadsheet'

type Sheets = SpreadsheetSource | null | undefined

/** Values shown before anything was chosen. */
const DEFAULT_WATCHED = 4

const withOff = (sheets: Sheets): Sheets => sheets?.withRows?.(undefined, true) ?? sheets

/** `<places/*> <more/*[x=y]>` -> its references, split into sheet and key. */
function references(choices: string): { sheet: string; key: string }[] {
  return [...choices.matchAll(/<([^<>/]+)\/([^<>]+)>/g)].map((m) => ({
    sheet: m[1].trim(),
    key: m[2].trim()
  }))
}

/** The row a `row(<Sheet/key#12>)` lock names. */
function lockedRow(sheets: Sheets, lock: string): SheetEntry | undefined {
  const match = /<([^<>/]+)\/([^<>]*)#(\d+)>/.exec(lock)
  if (!match) return undefined
  return sheets?.everyRow?.(match[1]).find((row) => row.row === Number(match[3]))
}

/** The chosen watch list, or the first controls that pick rows. */
export function watchedItems(desk: SceneDesk, controls: ControlRow[]): WatchItem[] {
  if (desk.watch) return desk.watch
  return controls
    .filter((control) => control.choices && !control.hidden)
    .slice(0, DEFAULT_WATCHED)
    .map((control) => ({ variable: control.variable, column: control.show?.[0] ?? 'key' }))
}

export function watchValues(
  sheets: Sheets,
  variables: RolledVariable[],
  watch: WatchItem[]
): SceneValue[] {
  const out: SceneValue[] = []
  for (const { variable, column } of watch) {
    const rolled = variables.find((v) => v.name.toLowerCase() === variable.toLowerCase())
    if (!rolled) continue
    const row = column ? lockedRow(sheets, rolled.lock) : undefined
    const text = row
      ? column === 'key'
        ? row.key
        : row.fields.get(column!) || row.key
      : rolled.value
    out.push({
      variable: rolled.name,
      ...(column ? { column } : {}),
      value: text.replace(/\s+/g, ' ').trim().slice(0, 160),
      lock: rolled.lock
    })
  }
  return out
}

const hasTemplate = (template: SceneTemplate | null): template is SceneTemplate =>
  !!template && !!(template.prompt.trim() || template.characters.length)

export function sceneCatalog(
  sheets: Sheets,
  source: FragmentSource,
  template: SceneTemplate | null
): SceneCatalog {
  const controls = readControls(sheets)
  const named = new Set(
    controls.flatMap((c) => references(c.choices ?? '').map((r) => r.sheet.toLowerCase()))
  )
  const names =
    !sheets || sheets.unavailableReason !== undefined
      ? []
      : sheets
          .sheetNames()
          .filter(
            (name) => named.has(name.toLowerCase()) || sheets.columns(name).includes('weight')
          )
  const catalog: SceneCatalog = {
    controls,
    variables: [],
    sheets: [
      ...names.filter((n) => named.has(n.toLowerCase())),
      ...names.filter((n) => !named.has(n.toLowerCase()))
    ],
    pins: template?.pins.length ?? 0
  }
  if (!hasTemplate(template)) return catalog
  // Without pins or recipes: the workbook's own options and percentages.
  const result = rollPreview({ ...template, pins: [] }, source, sheets)
  catalog.variables = result.variables.map((variable) =>
    variable.kind === 'row' || variable.kind === 'deal'
      ? { ...variable, options: undefined }
      : variable
  )
  if (!result.ok) catalog.error = result.error
  return catalog
}

export function sceneColumns(sheets: Sheets, choices: string): SheetColumnValues[] {
  const all = withOff(sheets)
  const merged = new Map<string, { list: boolean; counts: Map<string, number> }>()
  for (const sheet of new Set(references(choices).map((r) => r.sheet))) {
    for (const column of sheetColumnValues(all, sheet)) {
      const target = merged.get(column.column) ?? { list: false, counts: new Map() }
      target.list ||= column.list
      for (const { value, count } of column.values) {
        target.counts.set(value, (target.counts.get(value) ?? 0) + count)
      }
      merged.set(column.column, target)
    }
  }
  return [...merged].map(([column, { list, counts }]) => ({
    column,
    list,
    values: [...counts]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
  }))
}

/** Every row of `choices` under its stable id, switched-off rows included. */
export function sceneEntries(
  sheets: Sheets,
  choices: string,
  show: string[]
): { id: string; label: string }[] {
  const all = withOff(sheets)
  const out = new Map<string, string>()
  for (const { sheet, key } of references(choices)) {
    for (const row of all?.getRows(sheet, key) ?? []) {
      const label = show
        .map((column) => (column === 'key' ? row.key : (row.fields.get(column) ?? '')).trim())
        .filter(Boolean)
        .join(' · ')
      const id = rowId(row.key, row.value)
      if (!out.has(id)) out.set(id, (label || row.key).replace(/\s+/g, ' ').slice(0, 120))
    }
  }
  return [...out].map(([id, label]) => ({ id, label }))
}

export function recipeCounts(
  sheets: Sheets,
  recipe: SceneRecipe,
  desk: SceneDesk
): { variable: string; on: number; off: number }[] {
  const controls = readControls(sheets)
  const names = [...new Set(recipe.conditions.map((c) => c.variable.toLowerCase()))]
  return names.flatMap((name) => {
    const control = controls.find((c) => c.variable.toLowerCase() === name)
    if (!control?.choices) return []
    const conditions = recipe.conditions.filter((c) => c.variable.toLowerCase() === name)
    return [
      {
        variable: control.variable,
        ...countMatches(sheets, control.choices, conditions, desk.rows)
      }
    ]
  })
}

export function scenePreview(
  sheets: Sheets,
  source: FragmentSource,
  template: SceneTemplate | null,
  desk: SceneDesk,
  count: number
): ScenePreviewRow[] {
  if (!hasTemplate(template)) return []
  const watch = watchedItems(desk, readControls(sheets))
  const scene = deskSettings(desk)
  return Array.from({ length: count }, () => {
    const result = rollPreview(
      {
        ...template,
        pins: withLocks(template.pins, desk),
        ...(scene ? { scene } : {}),
        listOptions: false
      },
      source,
      sheets
    )
    if (!result.ok) return { values: [], error: result.error }
    return {
      ...(result.recipe ? { recipe: result.recipe } : {}),
      values: watchValues(sheets, result.variables, watch)
    }
  })
}
