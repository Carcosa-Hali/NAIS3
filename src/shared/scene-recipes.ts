/**
 * Scene recipes: weighted alternatives that narrow what a prompt's variables may roll.
 *
 * Every condition of a recipe must hold; separate recipes are alternatives, chosen by their share. A condition does
 * not replace a variable's definition (a pin does): the definition still runs, in its place, over fewer rows, so
 * whatever it depends on keeps working. Everything named here (variables, columns, values) comes from the workbook.
 *
 * Pure module, shared by the main process, the renderer and the tests.
 */

export interface RecipeCondition {
  /** Variable name without `$`. */
  variable: string
  /** Column of a row() / deal() variable, `key` for column A, `#` for one exact row (see rowId). Empty: the value. */
  column?: string
  op: 'is' | 'not'
  /** Any of these. A cell with a comma list matches when one of its items does; '' matches an empty cell. */
  values: string[]
}

export interface SceneRecipe {
  id: string
  name: string
  share: number
  enabled: boolean
  /** Rows that are switched off may be picked by the variables this recipe has conditions for. */
  includeOff?: boolean
  conditions: RecipeCondition[]
  /** Expressions that replace a definition where it stands, whatever its own options are. */
  force?: { name: string; lock: string }[]
  /** Percentages for chance() variables while this recipe is used. */
  chances?: Record<string, number>
}

export interface RowSetting {
  on?: boolean
  weight?: number
}

/** Sheet name (lower case) -> row id -> setting. */
export type RowSettings = Record<string, Record<string, RowSetting>>

export interface SceneSettings {
  recipes: SceneRecipe[]
  rows?: RowSettings
  /** Percentages used instead of the workbook's for chance() variables. */
  chances?: Record<string, number>
}

const tidy = (text: string): string => text.trim().toLowerCase().replace(/\s+/g, ' ')

/** Names a row by its key and text, not its position, so inserting or sorting rows does not lose its settings. */
export function rowId(key: string, value: string): string {
  let hash = 0x811c9dc5
  for (const char of tidy(value)) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193)
  return `${tidy(key)}~${(hash >>> 0).toString(36)}`
}

export function cellMatches(cell: string, condition: RecipeCondition): boolean {
  if (condition.values.length === 0) return true
  const wanted = condition.values.map(tidy)
  const whole = tidy(cell)
  const hit =
    wanted.includes(whole) ||
    (whole.includes(',') &&
      whole.split(',').some((item) => item.trim() && wanted.includes(item.trim())))
  return hit !== (condition.op === 'not')
}

/** Recipes that can be chosen at all. */
export const liveRecipes = (scene: SceneSettings | undefined): SceneRecipe[] =>
  (scene?.recipes ?? []).filter((recipe) => recipe.enabled && recipe.share > 0)
