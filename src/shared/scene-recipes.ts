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
  /** Readable names of values that are ids (`#`). */
  labels?: Record<string, string>
  /** Any of these. A cell with a comma list matches when one of its items does; '' matches an empty cell. */
  values: string[]
}

export interface ForcedValue {
  name: string
  lock: string
  /** The values the lock was built from, for editing. */
  values?: string[]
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
  force?: ForcedValue[]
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

/** A value shown under the image: a variable, and for rows the column to show (`key` = column A). */
export interface WatchItem {
  variable: string
  column?: string
}

/** Everything the scene desk keeps. One copy lives in the main process; every window edits that one. */
export interface SceneDesk {
  /** Off: nothing here is sent with a generation. */
  active: boolean
  recipes: SceneRecipe[]
  /** Name of the saved set the recipes came from. */
  setName: string
  sets: Record<string, SceneRecipe[]>
  rows: RowSettings
  chances: Record<string, number>
  /** null: not chosen yet, the first few controls are shown. */
  watch: WatchItem[] | null
  /** Values kept for the next images: variable -> expression. */
  locks: Record<string, string>
  docked: boolean
}

export const EMPTY_DESK: SceneDesk = {
  active: true,
  recipes: [],
  setName: '',
  sets: {},
  rows: {},
  chances: {},
  watch: null,
  locks: {},
  docked: false
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const numbers = (value: unknown): Record<string, number> =>
  Object.fromEntries(
    Object.entries(isObject(value) ? value : {}).filter(
      (entry): entry is [string, number] =>
        typeof entry[1] === 'number' && Number.isFinite(entry[1])
    )
  )

function readRecipes(value: unknown): SceneRecipe[] {
  if (!Array.isArray(value)) return []
  return value.filter(isObject).map((raw, index) => ({
    id: typeof raw.id === 'string' ? raw.id : `recipe-${index}`,
    name: typeof raw.name === 'string' ? raw.name : '',
    share: typeof raw.share === 'number' && raw.share >= 0 ? raw.share : 1,
    enabled: raw.enabled !== false,
    ...(raw.includeOff === true ? { includeOff: true } : {}),
    conditions: (Array.isArray(raw.conditions) ? raw.conditions : []).filter(
      (c): c is RecipeCondition =>
        isObject(c) && typeof c.variable === 'string' && Array.isArray(c.values)
    ),
    force: (Array.isArray(raw.force) ? raw.force : []).filter(
      (f): f is ForcedValue =>
        isObject(f) && typeof f.name === 'string' && typeof f.lock === 'string'
    ),
    chances: numbers(raw.chances)
  }))
}

/** Stored settings, whatever state they are in, as a complete desk. */
export function readDesk(value: unknown): SceneDesk {
  if (!isObject(value)) return EMPTY_DESK
  return {
    active: value.active !== false,
    recipes: readRecipes(value.recipes),
    setName: typeof value.setName === 'string' ? value.setName : '',
    sets: Object.fromEntries(
      Object.entries(isObject(value.sets) ? value.sets : {}).map(([k, v]) => [k, readRecipes(v)])
    ),
    rows: isObject(value.rows) ? (value.rows as RowSettings) : {},
    chances: numbers(value.chances),
    watch: Array.isArray(value.watch)
      ? value.watch.filter((w): w is WatchItem => isObject(w) && typeof w.variable === 'string')
      : null,
    locks: Object.fromEntries(
      Object.entries(isObject(value.locks) ? value.locks : {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    ),
    docked: value.docked === true
  }
}

/** What a generation gets from the desk; undefined when it is off or changes nothing. */
export function deskSettings(desk: SceneDesk): SceneSettings | undefined {
  if (!desk.active) return undefined
  const { recipes, rows, chances } = desk
  if (!recipes.length && !Object.keys(rows).length && !Object.keys(chances).length) return undefined
  return { recipes, rows, chances }
}

/** `pins` with the desk's locks on top: a lock replaces a pin of the same variable. */
export function withLocks(
  pins: { name: string; lock: string }[],
  desk: SceneDesk
): { name: string; lock: string }[] {
  if (!desk.active) return pins
  const locks = Object.entries(desk.locks).map(([name, lock]) => ({ name, lock }))
  const locked = new Set(locks.map((l) => l.name.toLowerCase()))
  return [...locks, ...pins.filter((p) => !locked.has(p.name.toLowerCase()))]
}

/** The expression that forces one of these values; '' for none. */
export function forceLock(values: string[]): string {
  const clean = values.map((v) => v.trim()).filter(Boolean)
  return clean.length > 1 ? `random(${clean.join(', ')})` : (clean[0] ?? '')
}

/** Whether the recipes on the desk still are what was saved. */
export const sameRecipes = (a: SceneRecipe[], b: SceneRecipe[] | undefined): boolean =>
  JSON.stringify(readRecipes(a)) === JSON.stringify(readRecipes(b ?? []))
