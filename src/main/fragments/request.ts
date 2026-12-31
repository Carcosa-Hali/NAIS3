import type { GenerationRequest, StyleLayer } from '../../shared/types'
import { removeComments } from '../../shared/nai-presets'
import type { RollPreviewResult, RollPick } from '../../shared/types'
import { liveRecipes, type SceneRecipe, type SceneSettings } from '../../shared/scene-recipes'
import {
  pickWeighted,
  processWildcards,
  restoreSequential,
  sequentialSnapshot,
  type FragmentEntry,
  type FragmentSource
} from './processor'
import { RecipeConflict } from './scene'
import { composeFragmentSources, type SpreadsheetSource } from './spreadsheet'
import {
  BlockStore,
  extractVariableDefinitions,
  PromptVariableError,
  resolveVariableBlocks,
  rollVariables,
  tidyCommas,
  type RolledVariable,
  type VariableDefinition
} from './variables'

export interface PreprocessOptions {
  /** External workbook (.xlsx) fragments, resolved as `<Sheet/Key>`. */
  sheets?: SpreadsheetSource | null
  /** Randomness source; tests inject a deterministic one. */
  rng?: () => number
}

const PICK_TEXT_LIMIT = 160

/** Rolls thrown away before a recipe counts as impossible: strictly first, then allowing `??` fallbacks. */
const STRICT_ATTEMPTS = 80
const LOOSE_ATTEMPTS = 40

/** What a scene recipe needs while rolling. */
interface SceneContext {
  settings: SceneSettings
  /** The workbook with switched-off rows included. */
  withOff: FragmentSource
}

/** Workbook with the scene's row settings, and the same with switched-off rows, as fragment sources. */
function sceneSources(
  source: FragmentSource,
  sheets: SpreadsheetSource | null | undefined,
  scene: SceneSettings | undefined
): { fragments: FragmentSource; context?: SceneContext } {
  const view = scene?.rows && sheets?.withRows ? sheets.withRows(scene.rows) : sheets
  const fragments = composeFragmentSources(source, view, { strict: true })
  if (!scene) return { fragments }
  const needsOff = liveRecipes(scene).some((recipe) => recipe.includeOff)
  const withOff =
    needsOff && sheets?.withRows
      ? composeFragmentSources(source, sheets.withRows(scene.rows, true), { strict: true })
      : fragments
  return { fragments, context: { settings: scene, withOff } }
}

/** Start of a `Text:` block (rendered lettering), at the start of the text or after a comma / line break. */
const TEXT_BLOCK = /(^|[,\n])[ \t]*Text:/

/**
 * Joins `extra` onto `main` with ", ". When `main` has a `Text:` block, `extra` goes right before it, so the
 * block stays the last thing in the prompt (NovelAI letters everything after `Text:`).
 */
export function joinBeforeText(main: string, extra: string): string {
  const addition = extra
    .trim()
    .replace(/^,+|,+$/g, '')
    .trim()
  if (!addition) return main
  const match = TEXT_BLOCK.exec(main)
  if (!match) {
    const head = main.trim().replace(/,+$/, '').trim()
    return head ? `${head}, ${addition}` : addition
  }
  const start = match.index + match[1].length
  const before = main.slice(0, start).replace(/[\s,]+$/, '')
  const block = main.slice(start).trimStart()
  return before ? `${before}, ${addition}, ${block}` : `${addition}, ${block}`
}

/** Joins two negative texts with ", ". */
function joinNegative(main: string, extra: string): string {
  const addition = extra
    .trim()
    .replace(/^,+|,+$/g, '')
    .trim()
  if (!addition) return main
  const head = main.trim().replace(/,+$/, '').trim()
  return head ? `${head}, ${addition}` : addition
}

/** `@pos(x, y)` in a character prompt: that character's position (0..1), wherever the text came from. */
const POSITION = /@pos\(([^()]*)\)/g
const COORDINATES = /^\s*(-?\d*\.?\d+)\s*[,;\s]\s*(-?\d*\.?\d+)\s*$/

/**
 * Removes every `@pos(...)` from a character prompt. The last readable one sets the position (clamped to 0..1),
 * so a more specific source written later (an act's own position) wins over an earlier default. An empty or
 * unreadable `@pos()` (a position cell left blank) is removed without setting anything.
 */
export function takePosition(text: string): { text: string; center?: { x: number; y: number } } {
  let center: { x: number; y: number } | undefined
  const rest = text.replace(POSITION, (_match, inner: string) => {
    const coordinates = COORDINATES.exec(inner)
    if (coordinates) {
      const clamp = (value: number): number => Math.min(1, Math.max(0, value))
      center = { x: clamp(Number(coordinates[1])), y: clamp(Number(coordinates[2])) }
    }
    return ''
  })
  if (rest === text) return { text }
  return { text: tidyCommas(rest), ...(center ? { center } : {}) }
}

function hasStyle(style: StyleLayer | undefined): style is StyleLayer {
  return !!style && (!!style.prompt.trim() || !!style.negativePrompt.trim())
}

/** Applies `fn` to every prompt text of a request, keeping the structure (and the merged prompt) intact. */
function mapRequestTexts(
  request: GenerationRequest,
  fn: (text: string) => string
): GenerationRequest {
  const parts = request.promptParts
    ? {
        base: fn(request.promptParts.base),
        additional: fn(request.promptParts.additional),
        detail: fn(request.promptParts.detail)
      }
    : undefined
  return {
    ...request,
    prompt: parts
      ? [parts.base, parts.additional, parts.detail].filter((part) => part.trim()).join(', ')
      : fn(request.prompt),
    negativePrompt: fn(request.negativePrompt),
    promptParts: parts,
    characterPrompts: request.characterPrompts.map((character) => ({
      ...character,
      prompt: fn(character.prompt),
      negativePrompt: fn(character.negativePrompt)
    }))
  }
}

/**
 * Two-step substitution shared by generation, the roll preview and the token preview.
 *
 *   collect(text) for every prompt text: strip comments, set `${...}` blocks (and references that contain one)
 *                 aside, collect `$Var = ...` definitions, expand `<fragments>` / `<Sheet/Key>` / wildcards.
 *                 Fragment lines and sheet cells are treated like prompt text: only the line (cell) that was
 *                 actually picked contributes its definitions and blocks.
 *   roll()        roll every collected definition once, in order (a definition may use `${...}` of earlier ones).
 *   finish(text)  for every prompt text: resolve the set-aside blocks (their chosen branch is expanded, which may
 *                 bring in more fragment lines containing blocks).
 *
 * Blocks therefore see definitions from anywhere in the request, in any order, including from fragments and cells.
 */
function createPipeline(
  fragments: FragmentSource,
  rng: () => number,
  strict: boolean,
  peek: boolean,
  onPick?: (path: string, entry: FragmentEntry) => void,
  pins: { name: string; lock: string }[] = [],
  collectOptions = false,
  scene?: SceneContext
): {
  recipe: () => string | undefined
  collect: (text: string) => string
  roll: () => RolledVariable[]
  finish: (text: string) => string
} {
  const store = new BlockStore()
  const definitions: VariableDefinition[] = pins
    .filter((pin) => pin.name.trim())
    .map((pin) => ({
      name: pin.name.trim().replace(/^\$/, ''),
      expression: pin.lock,
      pinned: true
    }))
  let values: ReadonlyMap<string, string> | null = null

  const hold = (text: string): string =>
    extractVariableDefinitions(store.mask(text, strict), definitions)

  /** Prompt text that enters the pipeline after variables were rolled (a picked line, a chosen branch). */
  const admit = (line: string): string => {
    const known = definitions.length
    const kept = hold(line)
    if (values !== null && definitions.length > known) {
      // Variables are already rolled, so a definition that only turns up now is too late.
      definitions.length = known
      if (strict) {
        throw new PromptVariableError(
          'A "$name = ..." definition was found in text that is only reached after variables are rolled (inside a ${...} branch, a row column, or a reference that uses ${...}). Put it in the prompt, or in a fragment/cell used outside ${...} blocks.'
        )
      }
    }
    return kept
  }

  const lookup: FragmentSource = {
    getLines: (path) => fragments.getLines(path),
    getEntries: fragments.getEntries ? (path) => fragments.getEntries!(path) : undefined,
    onPick
  }
  const expanding: FragmentSource = { ...lookup, select: admit }

  const rollOnce = (recipe?: SceneRecipe, allowFallback = false): RolledVariable[] => {
    const rolled: RolledVariable[] = []
    // Picks are only reported for the roll that is kept.
    const seen: [string, FragmentEntry][] = []
    const watched = (from: FragmentSource): FragmentSource => ({
      ...from,
      onPick: (path, entry) => void seen.push([path, entry])
    })
    const chances = { ...scene?.settings.chances, ...recipe?.chances }
    values = rollVariables(recipe ? withForced(definitions, recipe) : definitions, {
      source: watched(lookup),
      rng,
      strict,
      peek,
      collectOptions,
      prepare: (expression, known) =>
        resolveVariableBlocks(store.restore(expression), known, strict),
      record: (variable) => rolled.push(variable),
      chances: new Map(Object.entries(chances).map(([name, value]) => [name.toLowerCase(), value])),
      ...(recipe
        ? {
            conditions: conditionsByVariable(recipe),
            conditionSource: recipe.includeOff && scene ? watched(scene.withOff) : undefined,
            allowFallback
          }
        : {})
    })
    for (const [path, entry] of seen) onPick?.(path, entry)
    return rolled
  }

  let recipeName: string | undefined
  const rollScene = (): RolledVariable[] => {
    let candidates = liveRecipes(scene?.settings)
    if (candidates.length === 0) return rollOnce()
    const walks = sequentialSnapshot()
    const failures: string[] = []
    while (candidates.length > 0) {
      const recipe =
        candidates[
          pickWeighted(
            candidates.map((c) => c.share),
            rng
          )
        ]
      const blocked = new Map<string, number>()
      for (let attempt = 0; attempt < STRICT_ATTEMPTS + LOOSE_ATTEMPTS; attempt++) {
        try {
          const rolled = rollOnce(recipe, attempt >= STRICT_ATTEMPTS)
          recipeName = recipe.name
          return rolled
        } catch (error) {
          if (!(error instanceof RecipeConflict)) throw error
          restoreSequential(walks)
          blocked.set(error.variable, (blocked.get(error.variable) ?? 0) + 1)
        }
      }
      const worst = [...blocked].sort((a, b) => b[1] - a[1])[0]
      failures.push(`"${recipe.name}" (nothing fits its conditions on ${worst?.[0]})`)
      candidates = candidates.filter((c) => c !== recipe)
    }
    throw new PromptVariableError(`No recipe can be rolled: ${failures.join(', ')}.`)
  }

  return {
    recipe: () => recipeName,
    collect: (text) => processWildcards(hold(removeComments(text)), expanding, rng, peek),
    roll: rollScene,
    finish: (text) =>
      store.resolve(text, values ?? new Map(), strict, (branch) =>
        processWildcards(admit(branch), expanding, rng, peek)
      )
  }
}

function conditionsByVariable(recipe: SceneRecipe): Map<string, SceneRecipe['conditions']> {
  const map = new Map<string, SceneRecipe['conditions']>()
  for (const condition of recipe.conditions) {
    const id = condition.variable.replace(/^\$/, '').toLowerCase()
    map.set(id, [...(map.get(id) ?? []), condition])
  }
  return map
}

/**
 * Definitions with the recipe's forced expressions put in their place. The place matters: what comes later still
 * sees the forced value, and what the expression refers to is already rolled. Pins keep winning.
 */
function withForced(definitions: VariableDefinition[], recipe: SceneRecipe): VariableDefinition[] {
  let result = definitions
  for (const { name, lock } of recipe.force ?? []) {
    const id = name.replace(/^\$/, '').toLowerCase()
    if (!lock.trim()) continue
    const known = result.some((d) => d.name.toLowerCase() === id && !d.pinned)
    result = known
      ? result.map((d) =>
          d.name.toLowerCase() === id && !d.pinned ? { ...d, expression: lock } : d
        )
      : [...result, { name: name.replace(/^\$/, ''), expression: lock }]
  }
  return result
}

/**
 * Process each queued image once; split metadata and the transmitted prompt share the result.
 *
 * Comments go first so a commented-out line can neither define a variable nor consume a fragment.
 * Throws (so the queue item fails with a readable message instead of spending Anlas on a broken prompt)
 * when a variable is undefined or a known sheet has no such key.
 */
export function preprocessRequest(
  request: GenerationRequest,
  source: FragmentSource,
  options: PreprocessOptions = {}
): GenerationRequest {
  const rng = options.rng ?? Math.random
  const { fragments, context } = sceneSources(source, options.sheets, request.scene)
  const pipeline = createPipeline(
    fragments,
    rng,
    true,
    false,
    undefined,
    request.pinnedVariables,
    false,
    context
  )

  const style = hasStyle(request.style) ? request.style : undefined
  const collected = mapRequestTexts(request, pipeline.collect)
  // The style layer is prompt text like any other: it can use fragments, sheets and variables.
  const styleCollected = style
    ? {
        prompt: pipeline.collect(style.prompt),
        negativePrompt: pipeline.collect(style.negativePrompt)
      }
    : undefined
  const variables = pipeline.roll()
  const finished = mapRequestTexts(collected, pipeline.finish)
  delete finished.pinnedVariables
  delete finished.style
  delete finished.scene
  const recipe = pipeline.recipe()
  if (recipe) finished.rolledRecipe = recipe
  if (styleCollected) {
    finished.prompt = joinBeforeText(finished.prompt, pipeline.finish(styleCollected.prompt))
    finished.negativePrompt = joinNegative(
      finished.negativePrompt,
      pipeline.finish(styleCollected.negativePrompt)
    )
  }
  let positioned = false
  finished.characterPrompts = finished.characterPrompts.map((character) => {
    const taken = takePosition(character.prompt)
    if (!taken.center)
      return taken.text === character.prompt ? character : { ...character, prompt: taken.text }
    positioned = true
    return { ...character, prompt: taken.text, center: taken.center }
  })
  // Positions written in the prompts only mean something with coordinates on.
  if (positioned) finished.useCoords = true
  return variables.length > 0 ? { ...finished, rolledVariables: variables } : finished
}

export interface RollPreviewInput {
  prompt: string
  negativePrompt: string
  characters: { prompt: string; negativePrompt: string }[]
  /** Variables pinned in the pin panel. */
  pins?: { name: string; lock: string }[]
  /** Style layer, merged into the main prompt and negative like at generation time. */
  style?: StyleLayer
  scene?: SceneSettings
  /** false: leave out every variable's possible values (many previews in a row). */
  listOptions?: boolean
}

/**
 * One real random roll of the prompts without generating: the final texts, every variable's value and every
 * fragment / sheet row that was picked. Errors are reported instead of thrown, and `<*...>` walks are not advanced.
 */
export function rollPreview(
  input: RollPreviewInput,
  source: FragmentSource,
  sheets?: SpreadsheetSource | null,
  rng: () => number = Math.random
): RollPreviewResult {
  const picks: RollPick[] = []
  const record = (path: string, entry: FragmentEntry): void => {
    const text = entry.line.replace(/\s+/g, ' ').trim()
    picks.push({
      path,
      ...(entry.row !== undefined ? { row: entry.row } : {}),
      text: text.length > PICK_TEXT_LIMIT ? `${text.slice(0, PICK_TEXT_LIMIT)}…` : text
    })
  }
  let variables: RolledVariable[] = []
  try {
    const { fragments, context } = sceneSources(source, sheets, input.scene)
    const pipeline = createPipeline(
      fragments,
      rng,
      true,
      true,
      record,
      input.pins,
      input.listOptions !== false,
      context
    )
    const style = hasStyle(input.style) ? input.style : { prompt: '', negativePrompt: '' }
    const texts = [
      input.prompt,
      input.negativePrompt,
      ...input.characters.flatMap((c) => [c.prompt, c.negativePrompt]),
      style.prompt,
      style.negativePrompt
    ]
    const collected = texts.map(pipeline.collect)
    variables = pipeline.roll()
    const finished = collected.map(pipeline.finish)
    const styleNegative = finished.pop() ?? ''
    const stylePrompt = finished.pop() ?? ''
    const [mainPrompt, mainNegative, ...rest] = finished
    const prompt = joinBeforeText(mainPrompt, stylePrompt)
    const negativePrompt = joinNegative(mainNegative, styleNegative)
    return {
      ok: true,
      prompt,
      negativePrompt,
      characters: input.characters.map((_c, i) => {
        const taken = takePosition(rest[i * 2])
        return {
          prompt: taken.text,
          negativePrompt: rest[i * 2 + 1],
          ...(taken.center ? { center: taken.center } : {})
        }
      }),
      variables,
      picks,
      ...(pipeline.recipe() ? { recipe: pipeline.recipe() } : {})
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      variables,
      picks
    }
  }
}

/**
 * Deterministic, non-throwing substitution for token counts: variables take their first option,
 * fragments their first line, and sequential counters are left untouched. The texts are treated as one
 * prompt, so a variable defined in one field (say the main prompt) also resolves in the others.
 */
export function previewTexts(
  texts: string[],
  source: FragmentSource,
  sheets?: SpreadsheetSource | null
): string[] {
  const fragments = composeFragmentSources(source, sheets, { strict: false })
  const pipeline = createPipeline(fragments, () => 0, false, true)

  const collected = texts.map(pipeline.collect)
  pipeline.roll()
  return collected.map(pipeline.finish)
}
