/**
 * Shared prompt variables.
 *
 * Define once, anywhere in any prompt field (main, negative, character, character negative):
 *
 *   $Location = random(WEDDING, PARTY, PERFORMANCE)
 *   $Location = random(<Venues/Event types>)        <- every column-B row of that key (or a saved fragment)
 *
 * The value is rolled once per generated image and is the same in every field. Use it with:
 *
 *   ${Location}                                      -> the rolled value
 *   ${Location: WEDDING => church, altar | PARTY => balloons | * => plain room}
 *
 * Branches are separated by `|`, labels by `,` (any of them matches), `*` is the default, and a branch body may
 * contain `<fragments>`, `<Sheet/Key>` and nested `${...}` blocks. No matching branch and no `*` -> nothing.
 * Names and labels are case-insensitive. `$Name = ...` lines are removed from the prompt before it is sent.
 *
 * More forms:
 *
 *   $Mood = random(calm @3, tense @1)                -> " @n" sets an option's relative weight (default 1)
 *   $Place = row(<Sheet/Key>)                        -> picks one row; ${Place} = its column B,
 *                                                       ${Place.header_name} = any other column of that row
 *   $Place = row(<*Sheet/Key>)                       -> walks the rows in order instead
 *   $Pick = deal(<Sheet/*[pools~=group]>)            -> like row(), but never a row that another row() / deal()
 *                                                       of the same image already took (drawing without replacement)
 *   $Mood := calm                                    -> fixed value: wins over every "=" definition of Mood
 *   <Sheet/${Place.category}_${Mood} ?? Sheet/default>  -> references may use variables (looked up after rolling)
 *
 * Definitions are rolled in the order they were collected, so an expression may use `${...}` of a variable
 * defined before it (e.g. `$Outfit = random(<Outfits/${Place.category}>)`).
 *
 * Pure module (no Electron / fs).
 */

import type { RolledVariable } from '../../shared/types'
import { cellMatches, type RecipeCondition } from '../../shared/scene-recipes'
import { entryMatches, narrowSource, RecipeConflict } from './scene'
import {
  lookupAlternatives,
  nextSequentialIndex,
  pickWeighted,
  splitWeight,
  type FragmentEntry,
  type FragmentSource
} from './processor'

const NAME = String.raw`[\p{L}_][\p{L}\p{N}_]*`
const DEFINITION_LINE = new RegExp(String.raw`^\s*\$(${NAME})\s*(:=|=)\s*(.*?)\s*$`, 'u')
/** `name` or `name.field` (a column of a row() variable). */
const BLOCK_BODY = new RegExp(
  String.raw`^\s*(${NAME}(?:\.[\p{L}\p{N}_]+)?)\s*(?::([\s\S]*))?$`,
  'u'
)
const REFERENCE = /^<\s*(\*)?([^<>]*)>$/
const MAX_DEPTH = 10

export class PromptVariableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PromptVariableError'
  }
}

export interface VariableDefinition {
  name: string
  expression: string
  /** `$Name := ...`: overrides every ordinary definition of the same name. */
  fixed?: boolean
  /** Pinned in the app's pin panel: overrides `:=` and `=` definitions of the same name. */
  pinned?: boolean
}

/** Most choices kept per variable for the pin panel's value list. */
export const MAX_VARIABLE_OPTIONS = 3000

export type { RolledVariable }

/** Pulls `$Name = ...` / `$Name := ...` lines out of `text`, appending them to `into`. Returns the remaining text. */
export function extractVariableDefinitions(text: string, into: VariableDefinition[]): string {
  if (!text.includes('$')) return text
  const kept: string[] = []
  for (const line of text.split('\n')) {
    const match = DEFINITION_LINE.exec(line)
    if (match) {
      into.push(
        match[2] === ':='
          ? { name: match[1], expression: match[3], fixed: true }
          : { name: match[1], expression: match[3] }
      )
    } else kept.push(line)
  }
  return kept.join('\n')
}

/**
 * Indexes of `separator` outside any (), [], {} and outside `<fragment>` references.
 * `<...>` is only skipped when it looks like a fragment reference, so a stray "<" is just text.
 */
function topLevelIndexes(text: string, separator: string): number[] {
  const found: number[] = []
  const closers: string[] = []
  const closeFor: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '<') {
      const reference = /^<[^<>]*>/.exec(text.slice(i))
      if (reference) {
        i += reference[0].length - 1
        continue
      }
    }
    if (closeFor[char]) {
      closers.push(closeFor[char])
      continue
    }
    if (closers.length > 0 && char === closers[closers.length - 1]) {
      closers.pop()
      continue
    }
    if (closers.length === 0 && text.startsWith(separator, i)) {
      found.push(i)
      i += separator.length - 1
    }
  }
  return found
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = []
  let start = 0
  for (const index of topLevelIndexes(text, separator)) {
    parts.push(text.slice(start, index))
    start = index + separator.length
  }
  parts.push(text.slice(start))
  return parts
}

export interface RollOptions {
  /** Resolves `<name>` / `<Sheet/Key>` inside random(...) and row(...). */
  source: FragmentSource
  rng: () => number
  /** true: problems throw PromptVariableError (generation). false: problems yield an empty value (previews). */
  strict: boolean
  /** true: `row(<*...>)` reads its next row without advancing the walk (previews). */
  peek?: boolean
  /** Prepares an expression before it is evaluated (resolves `${...}` of variables rolled so far). */
  prepare?: (expression: string, values: ReadonlyMap<string, string>) => string
  /** Receives every rolled variable, in rolling order. */
  record?: (variable: RolledVariable) => void
  /** true: every rolled variable also lists the values it could have taken (for the pin panel). */
  collectOptions?: boolean
  /** Sheet rows already taken by row() / deal() in this roll; deal() skips them. Created by rollVariables. */
  taken?: Set<string>
  /** Conditions of the scene recipe in use, by variable name (lower case). */
  conditions?: ReadonlyMap<string, RecipeCondition[]>
  /** Source used for variables with conditions when the recipe may pick switched-off rows. */
  conditionSource?: FragmentSource
  /** Percentages used instead of the workbook's for chance() variables, by name (lower case). */
  chances?: ReadonlyMap<string, number>
  /** Accept a `??` fallback that only the conditions made necessary. */
  allowFallback?: boolean
}

/** Identity of a sheet row (or fragment line) for deal(): the same row reached by any key or pool. */
function rowIdentity(path: string, entry: FragmentEntry): string {
  const sheet = entry.sheet ?? path.split('/')[0]
  return `${sheet.trim().toLowerCase()}#${entry.row ?? entry.line}`
}

type VariableOption = NonNullable<RolledVariable['options']>[number]

function fail(strict: boolean, message: string): void {
  if (strict) throw new PromptVariableError(message)
}

/** Key under which a row() variable's column names are kept, for error messages. Cannot clash with a name. */
const columnsKey = (id: string): string => `${id}.`

interface PoolItem {
  text: string
  weight: number
  lock: string
  from?: { path: string; entry: FragmentEntry }
}

/**
 * A reference that picks exactly this entry. Sheet rows use their own key (`<Sheet/key#12>`), so a row reached
 * through a pool (`<Sheet/*>`, `<Sheet/**[col=x]>`) is still pinned by a plain, readable reference.
 */
function referenceLock(path: string, entry: FragmentEntry): string {
  if (entry.row === undefined) return `<${path}>`
  if (entry.key !== undefined && entry.sheet !== undefined) {
    return `<${entry.sheet}/${entry.key}#${entry.row}>`
  }
  return `<${path}#${entry.row}>`
}

function shorten(text: string, limit = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

/** Unique (by lock) value choices, capped. */
function optionList(items: VariableOption[]): VariableOption[] {
  const seen = new Set<string>()
  const out: VariableOption[] = []
  for (const item of items) {
    if (seen.has(item.lock)) continue
    seen.add(item.lock)
    out.push(item)
    if (out.length >= MAX_VARIABLE_OPTIONS) break
  }
  return out
}

function rowOptionLabel(entry: FragmentEntry): string {
  const text = shorten(entry.line, 80)
  const head = entry.key !== undefined ? `${entry.key} · #${entry.row}` : `#${entry.row}`
  return text ? `${head} — ${text}` : head
}

function expandPool(args: string, options: RollOptions, name: string): PoolItem[] {
  const pool: PoolItem[] = []
  for (const raw of splitTopLevel(args, ',')) {
    const { text: arg, weight } = splitWeight(raw)
    if (!arg || weight <= 0) continue
    const reference = REFERENCE.exec(arg)
    if (!reference || reference[1]) {
      pool.push({ text: arg, weight, lock: arg })
      continue
    }
    const found = lookupAlternatives(options.source, reference[2].split('??'), (entries) =>
      entries.some((entry) => entry.line.trim())
    )
    if (found === null) continue // `<A ?? >`: nothing
    const entries = found.entries?.filter((entry) => entry.line.trim()) ?? []
    if (entries.length === 0) {
      fail(options.strict, `Variable "${name}": random(): <${reference[2].trim()}> has no entries.`)
      continue
    }
    for (const entry of entries) {
      pool.push({
        text: entry.line.trim(),
        weight: weight * entry.weight,
        lock: `random(${referenceLock(found.path, entry)})`,
        from: { path: found.path, entry }
      })
    }
  }
  return pool
}

interface PickedRow {
  path: string
  entry: FragmentEntry
  /** Every row the pick was made from (the last level when an index sheet was followed). */
  entries: FragmentEntry[]
}

/**
 * row(<Sheet/Key>): one row, following a picked cell that is only another reference (`<Other/Key>`).
 * deal: skip rows another row() / deal() of this roll already took. The picked row is marked as taken either way.
 */
function pickRow(
  argument: string,
  options: RollOptions,
  name: string,
  deal = false
): PickedRow | null {
  const fn = deal ? 'deal' : 'row'
  let reference = REFERENCE.exec(argument.trim())
  if (!reference) {
    fail(
      options.strict,
      `Variable "${name}": ${fn}() takes one reference, like ${fn}(<Sheet/Key>).`
    )
    return null
  }
  /** The row picked one level up, when the current reference came from an index cell. */
  let previous: PickedRow | null = null
  for (let depth = 0; depth <= MAX_DEPTH; depth++) {
    const sequential = Boolean(reference[1])
    if (previous) {
      // Only an index cell pointing at sheet rows is followed. A cell that is just a saved fragment
      // (`<Folder/Name>`) is a value of its own row, so that row is the pick.
      let target: ReturnType<typeof lookupAlternatives> = null
      try {
        target = lookupAlternatives(options.source, reference[2].split('??'))
      } catch {
        target = null
      }
      if (!target?.entries?.some((entry) => entry.sheet !== undefined)) {
        options.taken?.add(rowIdentity(previous.path, previous.entry))
        return previous
      }
    }
    const found = lookupAlternatives(options.source, reference[2].split('??'))
    if (found === null) return null // `<A ?? >`: nothing
    const all = found.entries ?? []
    if (all.length === 0) {
      fail(options.strict, `Variable "${name}": ${fn}(): <${reference[2].trim()}> has no rows.`)
      return null
    }
    const taken = options.taken
    const entries =
      deal && taken ? all.filter((entry) => !taken.has(rowIdentity(found.path, entry))) : all
    if (entries.length === 0) {
      fail(
        options.strict,
        `Variable "${name}": deal(): every row of <${reference[2].trim()}> was already taken by another row() or deal() of this image.`
      )
      return null
    }
    const entry = sequential
      ? entries[nextSequentialIndex(found.path, entries.length, options.peek === true)]
      : entries[
          pickWeighted(
            entries.map((e) => e.weight),
            options.rng
          )
        ]
    options.source.onPick?.(found.path, entry)

    // A cell holding nothing but another sheet reference (an index sheet pointing at the real rows): follow it.
    const inner = REFERENCE.exec(entry.line.trim())
    if (!inner || inner[2].includes('|') || !inner[2].includes('/')) {
      options.taken?.add(rowIdentity(found.path, entry))
      return { path: found.path, entry, entries }
    }
    previous = { path: found.path, entry, entries }
    reference = inner
  }
  fail(options.strict, `Variable "${name}": ${fn}() references are nested too deeply.`)
  return null
}

/**
 * row(<A> @3, <B>) / deal(...): several weighted references. One reference is chosen by its weight, then a row of
 * it is picked as usual. deal() moves on to another reference when every row of the chosen one is taken, and fails
 * only when none has a free row. A single reference behaves exactly like before. The option list (previews) holds
 * the rows of every reference.
 */
function pickRowAmong(
  args: string,
  options: RollOptions,
  name: string,
  deal: boolean
): PickedRow | null {
  const parts = splitTopLevel(args, ',')
    .map(splitWeight)
    .filter((part) => part.text)
  if (parts.length <= 1 && (parts[0]?.weight ?? 1) > 0) return pickRow(args, options, name, deal)
  const fn = deal ? 'deal' : 'row'
  let remaining = parts.filter((part) => part.weight > 0)
  if (remaining.length === 0) {
    fail(options.strict, `Variable "${name}": ${fn}() has no reference with a weight above 0.`)
    return null
  }
  while (remaining.length > 0) {
    const index = pickWeighted(
      remaining.map((part) => part.weight),
      options.rng
    )
    const part = remaining[index]
    const last = remaining.length === 1
    // earlier attempts must not fail the image: only the last free reference reports its problem
    const picked = pickRow(part.text, last ? options : { ...options, strict: false }, name, deal)
    if (picked) {
      if (!options.collectOptions) return picked
      const entries = [...picked.entries]
      for (const other of parts) {
        if (other === part) continue
        const reference = REFERENCE.exec(other.text.trim())
        if (!reference) continue
        try {
          const found = lookupAlternatives(options.source, reference[2].split('??'))
          for (const entry of found?.entries ?? []) entries.push(entry)
        } catch {
          // an unknown sheet only matters for the reference that is picked
        }
      }
      return { ...picked, entries }
    }
    remaining = remaining.filter((_, i) => i !== index)
  }
  return null
}

interface Evaluated {
  value: string
  lock: string
  fields?: ReadonlyMap<string, string>
  options?: VariableOption[]
  chance?: RolledVariable['chance']
  /** The picked row's key (row() / deal()). */
  key?: string
  kind?: RolledVariable['kind']
  sheet?: string
}

/** A list's items: literal options and every non-empty line of each `<reference>`. Weights are ignored. */
function listItems(args: string, options: RollOptions, name: string): string[] {
  return expandPool(args, options, name).map((item) => item.text)
}

/** Fields of shuffle() / list(): `.1`, `.2`, ... and `.count`. */
function listFields(items: string[]): Map<string, string> {
  const fields = new Map<string, string>()
  items.forEach((item, index) => fields.set(String(index + 1), item))
  fields.set('count', String(items.length))
  return fields
}

/** A number argument: a literal (`15`, `15%`) or a `<reference>` whose picked line is a number. */
function numberArgument(text: string, options: RollOptions, name: string): number | null {
  let raw = text.trim()
  const reference = REFERENCE.exec(raw)
  if (reference && !reference[1]) {
    const found = lookupAlternatives(options.source, reference[2].split('??'), (entries) =>
      entries.some((entry) => entry.line.trim())
    )
    const entries = found?.entries?.filter((entry) => entry.line.trim()) ?? []
    if (entries.length === 0) {
      fail(options.strict, `Variable "${name}": <${reference[2].trim()}> has no value.`)
      return null
    }
    raw =
      entries[
        pickWeighted(
          entries.map((e) => e.weight),
          options.rng
        )
      ].line.trim()
  }
  const value = Number(raw.replace(/%$/, '').trim())
  if (!Number.isFinite(value)) {
    fail(options.strict, `Variable "${name}": "${raw}" is not a number.`)
    return null
  }
  return value
}

function evaluate(name: string, expression: string, options: RollOptions): Evaluated {
  const call = /^([a-z]+)\s*\(([\s\S]*)\)$/i.exec(expression)
  const fn = call?.[1].toLowerCase()
  const args = call?.[2] ?? ''

  if (fn === 'random') {
    let pool = expandPool(args, options, name)
    const conditions = options.conditions?.get(name.toLowerCase())
    if (conditions && pool.length > 0) {
      // literal options; rows were already narrowed by the source
      pool = pool.filter((item) => item.from || conditions.every((c) => cellMatches(item.text, c)))
      if (pool.length === 0) throw new RecipeConflict(name)
    }
    if (pool.length === 0) {
      fail(options.strict, `Variable "${name}": random() has no options.`)
      return { value: '', lock: '' }
    }
    const item =
      pool[
        pickWeighted(
          pool.map((p) => p.weight),
          options.rng
        )
      ]
    if (item.from) options.source.onPick?.(item.from.path, item.from.entry)
    return {
      kind: 'random',
      value: item.text,
      lock: item.lock,
      ...(options.collectOptions
        ? { options: optionList(pool.map((p) => ({ label: shorten(p.text), lock: p.lock }))) }
        : {})
    }
  }

  if (fn === 'row' || fn === 'deal') {
    const picked = pickRowAmong(args, options, name, fn === 'deal')
    if (!picked) return { kind: fn, value: '', lock: '', fields: new Map() }
    return {
      kind: fn,
      sheet: picked.entry.sheet ?? picked.path.split('/')[0],
      value: picked.entry.line,
      ...(picked.entry.key !== undefined ? { key: picked.entry.key } : {}),
      lock: `row(${referenceLock(picked.path, picked.entry)})`,
      fields: picked.entry.fields ?? new Map(),
      ...(options.collectOptions
        ? {
            options: optionList(
              picked.entries.map((entry) => ({
                label: rowOptionLabel(entry),
                lock: `row(${referenceLock(picked.path, entry)})`
              }))
            )
          }
        : {})
    }
  }

  if (fn === 'shuffle' || fn === 'list') {
    const items = listItems(args, options, name)
    if (items.length === 0) fail(options.strict, `Variable "${name}": ${fn}() has no items.`)
    if (fn === 'shuffle') {
      for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(options.rng() * (i + 1))
        ;[items[i], items[j]] = [items[j], items[i]]
      }
    }
    return {
      kind: 'list',
      value: items.join(', '),
      lock: `list(${items.join(', ')})`,
      fields: listFields(items)
    }
  }

  if (fn === 'chance') {
    const parts = splitTopLevel(args, ',').map((part) => part.trim())
    const workbook = numberArgument(parts[0] ?? '', options, name)
    const percent = options.chances?.get(name.toLowerCase()) ?? workbook
    const yes = parts[1] || 'yes'
    const no = parts.length > 2 ? parts[2] : 'no'
    if (percent === null) return { value: no, lock: no }
    let value = options.rng() * 100 < percent ? yes : no
    const conditions = options.conditions?.get(name.toLowerCase())
    if (conditions) {
      const allowed = [yes, no].filter((label) => conditions.every((c) => cellMatches(label, c)))
      if (allowed.length === 1) value = allowed[0]
    }
    return {
      kind: 'chance',
      value,
      lock: value,
      chance: { percent, workbook: workbook ?? percent },
      ...(options.collectOptions
        ? { options: [yes, no].map((label) => ({ label, lock: label })) }
        : {})
    }
  }

  if (fn === 'calc') {
    try {
      const value = formatNumber(calculate(args))
      return { kind: 'calc', value, lock: value }
    } catch (error) {
      fail(
        options.strict,
        `Variable "${name}": calc(${args.trim().slice(0, 60)}): ${error instanceof Error ? error.message : String(error)}`
      )
      return { value: '', lock: '' }
    }
  }

  if (!expression) fail(options.strict, `Variable "${name}" has no value.`)
  return { kind: 'value', value: expression, lock: expression }
}

/** evaluate() under the recipe's conditions on this variable; throws RecipeConflict when they cannot hold. */
function evaluateNarrowed(name: string, expression: string, options: RollOptions): Evaluated {
  const conditions = options.conditions?.get(name.toLowerCase())
  if (!conditions || conditions.length === 0) return evaluate(name, expression, options)
  let emptied = false
  const source = narrowSource(options.conditionSource ?? options.source, conditions, () => {
    emptied = true
  })
  let result: Evaluated
  try {
    result = evaluate(name, expression, { ...options, source })
  } catch (error) {
    if (error instanceof RecipeConflict) throw error
    // The conditions left nothing to pick (or everything left is taken). Other errors would fail without them too.
    if (emptied || options.taken?.size) throw new RecipeConflict(name)
    throw error
  }
  if (emptied && !options.allowFallback) throw new RecipeConflict(name)
  const entry = { key: result.key, fields: result.fields }
  if (!entryMatches(entry, result.value, conditions)) throw new RecipeConflict(name)
  return result
}

function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value)
  return String(Math.round(value * 10000) / 10000)
}

/**
 * Arithmetic for calc(): numbers, + - * / %, parentheses and min / max / round / floor / ceil / abs.
 * A small recursive-descent parser, so no code is ever evaluated.
 */
export function calculate(text: string): number {
  const tokens = text.match(/\d+(?:\.\d+)?|\.\d+|[a-z]+|[-+*/%(),]|\S/gi) ?? []
  let position = 0
  const peek = (): string | undefined => tokens[position]
  const take = (expected?: string): string => {
    const token = tokens[position++]
    if (token === undefined) throw new Error('the expression ends too early')
    if (expected !== undefined && token !== expected) throw new Error(`expected "${expected}"`)
    return token
  }
  const functions: Record<string, (values: number[]) => number> = {
    min: (v) => Math.min(...v),
    max: (v) => Math.max(...v),
    round: (v) => Math.round(v[0]),
    floor: (v) => Math.floor(v[0]),
    ceil: (v) => Math.ceil(v[0]),
    abs: (v) => Math.abs(v[0])
  }
  const primary = (): number => {
    const token = take()
    if (token === '-') return -primary()
    if (token === '+') return primary()
    if (token === '(') {
      const value = sum()
      take(')')
      return value
    }
    const fn = functions[token.toLowerCase()]
    if (fn) {
      take('(')
      const values = [sum()]
      while (peek() === ',') {
        take(',')
        values.push(sum())
      }
      take(')')
      return fn(values)
    }
    const value = Number(token)
    if (!Number.isFinite(value)) throw new Error(`"${token}" is not a number`)
    return value
  }
  const product = (): number => {
    let value = primary()
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = take()
      const right = primary()
      if (op === '*') value *= right
      else if (right === 0) throw new Error('division by zero')
      else value = op === '/' ? value / right : value % right
    }
    return value
  }
  const sum = (): number => {
    let value = product()
    while (peek() === '+' || peek() === '-') {
      value = take() === '+' ? value + product() : value - product()
    }
    return value
  }
  if (tokens.length === 0) throw new Error('nothing to calculate')
  const result = sum()
  if (position < tokens.length) throw new Error(`unexpected "${tokens[position]}"`)
  return result
}

/**
 * Rolls every definition once, in order (fixed `:=` definitions first). Variable names are case-insensitive.
 * A row() variable also sets `name.field` for every column of its row.
 */
export function rollVariables(
  definitions: VariableDefinition[],
  options: RollOptions
): Map<string, string> {
  options.taken ??= new Set<string>()
  const values = new Map<string, string>()
  const fixed = new Set<string>()
  const seen = new Set<string>()
  const ordered: VariableDefinition[] = []

  // Pins (from the pin panel) come first and silently win over every definition of the same name.
  for (const definition of definitions) {
    if (!definition.pinned) continue
    const id = definition.name.toLowerCase()
    if (fixed.has(id)) continue
    fixed.add(id)
    ordered.push(definition)
  }
  const pinned = new Set(fixed)
  /** The definition a pin overrides (its value list is what the pin panel offers). */
  const shadowed = new Map<string, VariableDefinition>()
  for (const definition of definitions) {
    if (definition.pinned) continue
    const id = definition.name.toLowerCase()
    if (!pinned.has(id)) continue
    if (definition.fixed || !shadowed.has(id)) shadowed.set(id, definition)
  }
  for (const definition of definitions) {
    if (!definition.fixed || definition.pinned) continue
    const id = definition.name.toLowerCase()
    if (pinned.has(id)) continue
    if (fixed.has(id)) {
      fail(options.strict, `Variable "${definition.name}" is fixed (:=) more than once.`)
      continue
    }
    fixed.add(id)
    ordered.push(definition)
  }
  for (const definition of definitions) {
    if (definition.fixed || definition.pinned) continue
    const id = definition.name.toLowerCase()
    if (seen.has(id) && !fixed.has(id)) {
      fail(options.strict, `Variable "${definition.name}" is defined more than once.`)
      continue
    }
    seen.add(id)
    if (!fixed.has(id)) ordered.push(definition)
  }

  for (const { name, expression, pinned: isPinned } of ordered) {
    const id = name.toLowerCase()
    let prepared = expression
    if (options.prepare) {
      try {
        prepared = options.prepare(expression, values)
      } catch (error) {
        if (error instanceof PromptVariableError) {
          throw new PromptVariableError(
            `In "$${name} = ${expression.slice(0, 60)}": ${error.message} Definitions are rolled in order, so an expression can only use variables defined before it.`
          )
        }
        throw error
      }
    }
    const result = isPinned
      ? evaluate(name, prepared.trim(), options)
      : evaluateNarrowed(name, prepared.trim(), options)
    const original = isPinned && options.collectOptions ? shadowed.get(id) : undefined
    if (original) {
      // Preview only: list what the overridden definition could take, without recording picks or failing.
      try {
        const quiet: RollOptions = {
          ...options,
          strict: false,
          source: { ...options.source, onPick: undefined },
          // listing the overridden definition's choices must not mark rows as taken
          taken: new Set(options.taken)
        }
        const expression = options.prepare
          ? options.prepare(original.expression, values)
          : original.expression
        const overridden = evaluate(name, expression.trim(), quiet)
        const choices = overridden.options
        if (choices && choices.length > 0) result.options = choices
        // the panel offers controls for the definition the pin overrides (deal stays deal, its sheet)
        if (overridden.kind) result.kind = overridden.kind
        if (overridden.sheet) result.sheet = overridden.sheet
      } catch {
        // the pin's own value stays the only choice
      }
    }
    values.set(id, result.value)
    if (result.fields) {
      for (const [field, text] of result.fields) values.set(`${id}.${field}`, text)
      values.set(columnsKey(id), [...result.fields.keys()].join(', '))
    }
    options.record?.({
      name,
      value: result.value,
      lock: result.lock,
      ...(result.kind ? { kind: result.kind } : {}),
      ...(result.sheet ? { sheet: result.sheet } : {}),
      ...(result.chance ? { chance: result.chance } : {}),
      ...(isPinned ? { pinned: true } : {}),
      ...(result.options && result.options.length > 0 ? { options: result.options } : {})
    })
  }
  return values
}

/**
 * Index of the ">" closing a `<reference>` that starts at `open`, or -1 when it is not a reference.
 * `${...}` blocks inside it are skipped, so their `=>` arrows do not end the reference.
 */
function findReferenceEnd(text: string, open: number): number {
  for (let i = open + 1; i < text.length; i++) {
    if (text.startsWith('${', i)) {
      const end = findBlockEnd(text, i + 1)
      if (end < 0) return -1
      i = end
      continue
    }
    if (text[i] === '<' || text[i] === '\n') return -1
    if (text[i] === '>') return i
  }
  return -1
}

/** Index of the "}" closing the "{" at `open`, or -1. */
function findBlockEnd(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return i
  }
  return -1
}

/** Blocks that resolve to nothing leave stray commas ("a, , b"); clean those lines up. */
export function tidyCommas(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(/(?:\s*,){2,}/g, ',')
        .replace(/^\s*,\s*/, '')
        .replace(/\s*,\s*$/, '')
    )
    .join('\n')
}

/**
 * Holds `${...}` blocks that were set aside while fragments were expanded. A block is replaced in the text by a
 * placeholder made of two private-use characters, so fragment expansion never touches (or half-expands) its
 * branches; the chosen branch is expanded later, once every `$Var = ...` definition in the request is known.
 */
export class BlockStore {
  private readonly blocks: string[] = []

  /**
   * Replaces each top-level `${...}` block, and each `<reference>` that contains a `${...}` block, with a
   * placeholder. An unclosed block is an error (strict) or left as text.
   */
  mask(text: string, strict: boolean): string {
    if (!text.includes('${')) return text
    let out = ''
    let i = 0
    while (i < text.length) {
      if (text.startsWith('${', i)) {
        const end = findBlockEnd(text, i + 1)
        if (end < 0) {
          fail(strict, `Unclosed "\${" near: ${text.slice(i, i + 40)}`)
          out += text.slice(i)
          break
        }
        out += this.hold(text.slice(i, end + 1))
        i = end + 1
        continue
      }
      if (text[i] === '<') {
        const end = findReferenceEnd(text, i)
        if (end > 0) {
          const reference = text.slice(i, end + 1)
          out += reference.includes('${') ? this.hold(reference) : reference
          i = end + 1
          continue
        }
      }
      out += text[i]
      i++
    }
    return out
  }

  /** Puts the original text of every placeholder back (for definition expressions). */
  restore(text: string): string {
    return text.replace(PLACEHOLDER, (_match, index: string) => this.blocks[Number(index)] ?? '')
  }

  private hold(text: string): string {
    return `${OPEN}${this.blocks.push(text) - 1}${CLOSE}`
  }

  /**
   * Resolves every placeholder in `text`. The chosen branch goes through `expand` (fragments, wildcards), which may
   * itself bring in new placeholders from fragment lines; those are resolved in the next round.
   */
  resolve(
    text: string,
    values: ReadonlyMap<string, string>,
    strict: boolean,
    expand: (branch: string) => string
  ): string {
    let current = text
    let emptied = false
    for (let round = 0; current.includes(OPEN); round++) {
      if (round > MAX_DEPTH) {
        fail(strict, 'Variable blocks are nested too deeply.')
        return current.replace(PLACEHOLDER, '')
      }
      current = current.replace(PLACEHOLDER, (_match, index: string) => {
        const block = this.blocks[Number(index)] ?? ''
        const result = expand(resolveVariableBlocks(block, values, strict))
        if (result.trim() === '') emptied = true
        return result
      })
    }
    return emptied ? tidyCommas(current) : current
  }
}

const OPEN = ''
const CLOSE = ''
const PLACEHOLDER = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g')

/** Replaces every `${...}` block in `text` using the rolled `values`. */
export function resolveVariableBlocks(
  text: string,
  values: ReadonlyMap<string, string>,
  strict: boolean
): string {
  if (!text.includes('${')) return text
  const state = { emptied: false }
  const result = resolveInner(text, values, strict, state, 0)
  return state.emptied ? tidyCommas(result) : result
}

function resolveInner(
  text: string,
  values: ReadonlyMap<string, string>,
  strict: boolean,
  state: { emptied: boolean },
  depth: number
): string {
  if (depth > MAX_DEPTH) {
    fail(strict, 'Variable blocks are nested too deeply.')
    return text
  }
  let out = ''
  let cursor = 0
  while (cursor < text.length) {
    const start = text.indexOf('${', cursor)
    if (start < 0) {
      out += text.slice(cursor)
      break
    }
    out += text.slice(cursor, start)
    const end = findBlockEnd(text, start + 1)
    if (end < 0) {
      fail(strict, `Unclosed "\${" near: ${text.slice(start, start + 40)}`)
      out += text.slice(start)
      break
    }
    const replacement = evaluateBlock(text.slice(start + 2, end), values, strict, state, depth)
    if (replacement.trim() === '') state.emptied = true
    out += replacement
    cursor = end + 1
  }
  return out
}

function evaluateBlock(
  inner: string,
  values: ReadonlyMap<string, string>,
  strict: boolean,
  state: { emptied: boolean },
  depth: number
): string {
  const parsed = BLOCK_BODY.exec(inner)
  if (!parsed) {
    fail(strict, `Invalid variable block "\${${inner.slice(0, 40)}}".`)
    return ''
  }
  const [, name, branchText] = parsed
  const value = values.get(name.toLowerCase())
  if (value === undefined) {
    const dot = name.indexOf('.')
    const owner = dot > 0 ? name.slice(0, dot).toLowerCase() : null
    const columns = owner !== null ? values.get(columnsKey(owner)) : undefined
    if (columns !== undefined) {
      fail(
        strict,
        `"${name}": the row picked for "${name.slice(0, dot)}" has no column "${name.slice(dot + 1)}". Columns: ${columns || '(none)'}.`
      )
    } else if (owner !== null && values.has(owner)) {
      fail(strict, `"${name}": "${name.slice(0, dot)}" is not a row(...) variable.`)
    } else {
      fail(
        strict,
        `Variable "${name}" is not defined (add a line like "$${name} = random(A, B, C)").`
      )
    }
    return ''
  }
  if (branchText === undefined) return value

  const current = value.trim().toLowerCase()
  let fallback: string | null = null
  for (const branch of splitTopLevel(branchText, '|')) {
    if (!branch.trim()) continue
    const arrow = topLevelIndexes(branch, '=>')[0]
    if (arrow === undefined) {
      fail(strict, `Branch "${branch.trim().slice(0, 40)}" in \${${name}: ...} needs "=>".`)
      continue
    }
    const labels = splitTopLevel(branch.slice(0, arrow), ',').map((label) =>
      label.trim().toLowerCase()
    )
    const body = branch.slice(arrow + 2).trim()
    if (labels.includes(current)) return resolveInner(body, values, strict, state, depth + 1)
    if (labels.includes('*') && fallback === null) fallback = body
  }
  return fallback === null ? '' : resolveInner(fallback, values, strict, state, depth + 1)
}
