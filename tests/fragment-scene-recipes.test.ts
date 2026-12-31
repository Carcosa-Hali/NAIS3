import { describe, expect, it } from 'vitest'
import type { GenerationRequest } from '../src/shared/types'
import { rowId, type SceneRecipe, type SceneSettings } from '../src/shared/scene-recipes'
import { countMatches, editorRows } from '../src/main/fragments/controls'
import {
  nextSequentialIndex,
  resetSequentialCounters,
  type FragmentSource
} from '../src/main/fragments/processor'
import { preprocessRequest, rollPreview } from '../src/main/fragments/request'
import { createSpreadsheetSource, type ParsedSheet } from '../src/main/fragments/spreadsheet'

const empty: FragmentSource = { getLines: () => null }

function sheet(name: string, table: string[][]): ParsedSheet {
  return {
    name,
    header: table[0],
    rows: table.map((cells, i) => ({ key: cells[0], value: cells[1], cells, row: i + 1 }))
  }
}

const PLACES = [
  ['key', 'tags', 'season', 'spot', 'wear'],
  ['square', 'snowy square', 'winter', 'open', 'coat'],
  ['lodge', 'lodge', 'winter', 'open, seat', 'coat'],
  ['beach', 'beach', 'summer', 'open', 'swim'],
  ['cafe', 'cafe', 'summer', 'seat', 'casual']
]
const POSES = [
  ['key', 'tags', 'pair', 'extras', 'spot', 'weight'],
  ['talk', 'talking', '0', '0', 'any', '3'],
  ['cards', 'cards', '0', '0', 'seat', '1'],
  ['trio', 'trio', '0', '1', 'any', '0'],
  ['dinner', 'dinner', '1', '1', 'seat', '0']
]
const PEOPLE = [
  ['key', 'tags', 'pools'],
  ['ann', 'ann', 'a'],
  ['bea', 'bea', 'a'],
  ['cid', 'cid', 'a, b']
]
const book = createSpreadsheetSource([
  sheet('places', PLACES),
  sheet('poses', POSES),
  sheet('people', PEOPLE)
])

const PROMPT = [
  '$place = row(<places/*>)',
  '$pose = row(<poses/*[spot~=any,${place.spot}] ?? poses/*>)',
  '$wear = random(${place.wear})',
  '$film = chance(20)',
  '$one = deal(<people/*>)',
  '$two = deal(<people/*>)',
  '${place.key}~${pose.key}~${wear}~${film}~${one.key}~${two.key}'
].join('\n')

const recipe = (patch: Partial<SceneRecipe>): SceneRecipe => ({
  id: 'r',
  name: 'r',
  share: 1,
  enabled: true,
  conditions: [],
  ...patch
})
const is = (variable: string, column: string | undefined, ...values: string[]) => ({
  variable,
  column,
  op: 'is' as const,
  values
})

function rolls(scene: SceneSettings | undefined, n = 200, sheets = book): string[][] {
  return Array.from({ length: n }, () => {
    const request = {
      prompt: PROMPT,
      negativePrompt: '',
      characterPrompts: [],
      scene
    } as unknown as GenerationRequest
    const out = preprocessRequest(request, empty, { sheets })
    return [...out.prompt.split('~'), out.rolledRecipe ?? '']
  })
}

describe('scene recipes', () => {
  it('changes nothing without recipes', () => {
    const all = rolls(undefined)
    expect(all.some((r) => r[1] === 'trio')).toBe(false)
    expect(new Set(all.map((r) => r[0])).size).toBe(4)
  })

  it('needs every condition of a recipe, on several variables', () => {
    const scene = {
      recipes: [
        recipe({ conditions: [is('place', 'season', 'winter'), is('pose', 'key', 'cards')] })
      ]
    }
    // cards needs a seat: only the lodge is a winter place with one
    expect(new Set(rolls(scene).map((r) => `${r[0]}/${r[1]}`))).toEqual(new Set(['lodge/cards']))
  })

  it('treats recipes as alternatives by share, and can use switched-off rows', () => {
    const scene = {
      recipes: [
        recipe({ name: 'A', share: 3, conditions: [is('place', 'season', 'winter')] }),
        recipe({
          name: 'B',
          share: 1,
          includeOff: true,
          conditions: [is('pose', 'pair', '0'), is('pose', 'extras', '1')]
        })
      ]
    }
    const all = rolls(scene, 600)
    expect(all.filter((r) => r[6] === 'A').every((r) => ['square', 'lodge'].includes(r[0]))).toBe(
      true
    )
    expect(all.filter((r) => r[6] === 'B').every((r) => r[1] === 'trio')).toBe(true)
    const share = all.filter((r) => r[6] === 'A').length / all.length
    expect(share).toBeGreaterThan(0.65)
    expect(share).toBeLessThan(0.85)
  })

  it('supports "is not" and one exact row', () => {
    const not = { variable: 'place', column: 'season', op: 'not' as const, values: ['winter'] }
    expect(rolls({ recipes: [recipe({ conditions: [not] })] }).some((r) => r[0] === 'lodge')).toBe(
      false
    )
    const exact = is('place', '#', rowId('cafe', 'cafe'))
    expect(
      rolls({ recipes: [recipe({ conditions: [exact] })] }).every((r) => r[0] === 'cafe')
    ).toBe(true)
  })

  it('forces a value the definition does not offer, without touching what comes before', () => {
    const scene = {
      recipes: [
        recipe({
          conditions: [is('place', 'season', 'winter')],
          force: [{ name: 'wear', lock: 'gown' }]
        })
      ]
    }
    expect(rolls(scene).every((r) => r[2] === 'gown' && r[0] !== 'beach')).toBe(true)
  })

  it('never deals one person twice, whichever variable is narrowed', () => {
    const scene = {
      recipes: [recipe({ conditions: [is('one', 'key', 'ann', 'bea'), is('two', 'key', 'ann')] })]
    }
    expect(rolls(scene).every((r) => r[4] === 'bea' && r[5] === 'ann')).toBe(true)
  })

  it('uses app percentages, then recipe percentages, for chance()', () => {
    expect(rolls({ recipes: [], chances: { film: 100 } }).every((r) => r[3] === 'yes')).toBe(true)
    const scene = { recipes: [recipe({ chances: { film: 0 } })], chances: { film: 100 } }
    expect(rolls(scene).every((r) => r[3] === 'no')).toBe(true)
    const wanted = { recipes: [recipe({ conditions: [is('film', undefined, 'yes')] })] }
    expect(rolls(wanted).every((r) => r[3] === 'yes')).toBe(true)
  })

  it('names the recipe and variable when nothing can be rolled', () => {
    const scene = { recipes: [recipe({ name: 'Odd', conditions: [is('pose', 'extras', '1')] })] }
    expect(() => rolls(scene, 1)).toThrow(/"Odd" \(nothing fits its conditions on pose\)/)
  })

  it('does not hide other mistakes behind a recipe', () => {
    const request = {
      prompt: '$a = random(<nowhere/*>)\n${a}',
      negativePrompt: '',
      characterPrompts: [],
      scene: { recipes: [recipe({ conditions: [is('b', 'key', 'x')] })] }
    } as unknown as GenerationRequest
    expect(() => preprocessRequest(request, empty, { sheets: book })).toThrow(/nowhere/)
  })

  it('does not let abandoned rolls advance a walk', () => {
    resetSequentialCounters()
    const prompt = '$p = row(<places/*>)\n$q = row(<*people/*>)\n$r = random(${p.season})\n${q.key}'
    const scene = { recipes: [recipe({ conditions: [is('r', undefined, 'winter')] })] }
    const request = { prompt, negativePrompt: '', characterPrompts: [], scene } as never
    const got = [1, 2, 3].map(() => preprocessRequest(request, empty, { sheets: book }).prompt)
    expect(got).toEqual(['ann', 'bea', 'cid'])
    expect(nextSequentialIndex('people/*', 3, true)).toBe(0)
  })

  it('reports the recipe and real percentages in the preview', () => {
    const result = rollPreview(
      {
        prompt: PROMPT,
        negativePrompt: '',
        characters: [],
        scene: { recipes: [recipe({ name: 'P' })] }
      },
      empty,
      book
    )
    expect(result.ok && result.recipe).toBe('P')
    const film = result.variables.find((v) => v.name === 'film')
    expect(film?.chance).toEqual({ percent: 20, workbook: 20 })
    expect(result.picks.filter((p) => p.path.startsWith('places')).length).toBe(1)
  })
})

describe('row settings', () => {
  it('switches rows on and off and changes weights, by key and text', () => {
    const rows = {
      poses: {
        [rowId('talk', 'talking')]: { on: false },
        [rowId('trio', 'trio')]: { on: true, weight: 5 }
      },
      places: { [rowId('beach', 'beach')]: { weight: 0 } }
    }
    const all = rolls({ recipes: [], rows }, 300)
    expect(all.some((r) => r[1] === 'talk')).toBe(false)
    expect(all.some((r) => r[1] === 'trio')).toBe(true)
    expect(all.some((r) => r[0] === 'beach')).toBe(false)
  })

  it('keeps settings when rows are inserted above', () => {
    const moved = createSpreadsheetSource([
      sheet('places', PLACES),
      sheet('poses', [POSES[0], ['new', 'new', '0', '0', 'any', '1'], ...POSES.slice(1)]),
      sheet('people', PEOPLE)
    ])
    const rows = { poses: { [rowId('talk', 'talking')]: { on: false } } }
    expect(rolls({ recipes: [], rows }, 200, moved).some((r) => r[1] === 'talk')).toBe(false)
  })

  it('lists switched-off rows and counts matches on and off', () => {
    expect(
      editorRows(book, 'poses', ['extras']).map((r) => [r.key, r.off, r.fields.extras])
    ).toEqual([
      ['talk', false, '0'],
      ['cards', false, '0'],
      ['trio', true, '1'],
      ['dinner', true, '1']
    ])
    expect(countMatches(book, '<poses/*>', [is('pose', 'extras', '1')])).toEqual({ on: 0, off: 2 })
  })

  it('finds a pinned row again after it moved, when its key is unique', () => {
    const request = {
      prompt: '$p := row(<places/cafe#2>)\n${p}',
      negativePrompt: '',
      characterPrompts: []
    } as unknown as GenerationRequest
    expect(preprocessRequest(request, empty, { sheets: book }).prompt).toBe('cafe')
  })
})
