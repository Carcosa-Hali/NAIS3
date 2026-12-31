import type { ControlRow, RolledVariable, SceneCatalog } from '@shared/types'

/** Readable names for what the workbook calls things. Nothing here knows any particular workbook. */

/** Text fields and selects of the desk. */
export const FIELD_CLASS =
  'h-8 min-w-0 rounded-md border border-line bg-paper px-2 text-[13px] text-ink outline-none focus-visible:border-accent'

/** `outfit_category` -> `Outfit category` */
export const readable = (name: string): string => {
  const text = name.replace(/_+/g, ' ').trim()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

export const controlOf = (catalog: SceneCatalog, variable: string): ControlRow | undefined =>
  catalog.controls.find((control) => sameName(control.variable, variable))

export const labelOf = (catalog: SceneCatalog, variable: string): string =>
  controlOf(catalog, variable)?.label || readable(variable)

export type FieldKind = 'rows' | 'values' | 'chance'

export interface Field {
  variable: string
  label: string
  group: string
  kind: FieldKind
  /** `rows`: the columns offered. */
  columns: string[]
}

const kindOf = (
  control: ControlRow | undefined,
  variable: RolledVariable | undefined
): FieldKind | null => {
  if (variable?.kind === 'chance') return 'chance'
  if (variable?.kind === 'row' || variable?.kind === 'deal') return control?.choices ? 'rows' : null
  // `value`: worked out from other variables; it can still be given a value of its own
  if (variable?.kind === 'random' || variable?.kind === 'value') return 'values'
  return null
}

/** Everything a condition can be about: the workbook's controls that the current prompts really use. */
export function sceneFields(catalog: SceneCatalog): Field[] {
  return catalog.controls.flatMap((control) => {
    const variable = catalog.variables.find((v) => sameName(v.name, control.variable))
    const kind = control.hidden ? null : kindOf(control, variable)
    if (!kind) return []
    return [
      {
        variable: control.variable,
        label: control.label,
        group: control.group,
        kind,
        columns: kind === 'rows' ? control.filters : []
      }
    ]
  })
}
