import { describe, expect, it } from 'vitest'
import {
  deskSettings,
  EMPTY_DESK,
  forceLock,
  readDesk,
  rowId,
  sameRecipes,
  withLocks,
  type SceneDesk
} from '../src/shared/scene-recipes'
import type { SceneTemplate } from '../src/shared/types'
import type { FragmentSource } from '../src/main/fragments/processor'
import {
  recipeCounts,
  sceneCatalog,
  sceneColumns,
  sceneEntries,
  scenePreview
} from '../src/main/fragments/scene-desk'
import { createSpreadsheetSource, type ParsedSheet } from '../src/main/fragments/spreadsheet'

const empty: FragmentSource = { getLines: () => null }

function sheet(name: string, table: string[][]): ParsedSheet {
  return {
    name,
    header: table[0],
    rows: table.map((cells, i) => ({ key: cells[0], value: cells[1], cells, row: i + 1 }))
  }
}

const book = createSpreadsheetSource([
  sheet('places', [
    ['key', 'tags', 'scene', 'season'],
    ['a', 'snow', 'Square', 'winter'],
    ['a', 'sand', 'Beach', 'summer']
  ]),
  sheet('poses', [
    ['key', 'tags', 'extras', 'weight'],
    ['talk', 'talking', '0', '1'],
    ['trio', 'trio', '1', '0']
  ]),
  sheet('controls', [
    ['variable', 'label', 'choices', 'show', 'filters'],
    ['place', 'Place', '<places/*>', 'scene', 'season'],
    ['pose', 'Pose', '<poses/*>', '', 'extras'],
    ['film', 'Film', '', '', '']
  ])
])
const template: SceneTemplate = {
  prompt:
    '$place = row(<places/*>)\n$pose = row(<poses/*>)\n$film = chance(20)\n${place}, ${pose}, ${film}',
  negativePrompt: '',
  characters: [],
  pins: [{ name: 'film', lock: 'yes' }]
}
const desk = (patch: Partial<SceneDesk>): SceneDesk => ({ ...EMPTY_DESK, ...patch })

describe('scene desk settings', () => {
  it('reads anything that was stored without failing', () => {
    expect(readDesk(null)).toEqual(EMPTY_DESK)
    const odd = readDesk({
      recipes: [{ name: 3, conditions: 'x' }, 7],
      rows: [],
      chances: { a: 'b' }
    })
    expect(odd.recipes).toHaveLength(1)
    expect(odd.recipes[0]).toMatchObject({ share: 1, enabled: true, conditions: [] })
    expect(odd.chances).toEqual({})
  })

  it('sends nothing when it is off or empty', () => {
    expect(deskSettings(EMPTY_DESK)).toBeUndefined()
    expect(deskSettings(desk({ active: false, chances: { film: 1 } }))).toBeUndefined()
    expect(deskSettings(desk({ chances: { film: 1 } }))?.chances).toEqual({ film: 1 })
  })

  it('puts locks over pins of the same variable', () => {
    const locked = desk({ locks: { Film: 'no' } })
    expect(withLocks(template.pins, locked)).toEqual([{ name: 'Film', lock: 'no' }])
    expect(withLocks(template.pins, { ...locked, active: false })).toEqual(template.pins)
  })

  it('writes forced values as one value or a choice', () => {
    expect(forceLock(['gown'])).toBe('gown')
    expect(forceLock(['gown', ' coat '])).toBe('random(gown, coat)')
    expect(forceLock([''])).toBe('')
  })

  it('notices changed recipes, not missing defaults', () => {
    const recipe = { id: 'a', name: 'A', share: 1, enabled: true, conditions: [] }
    expect(sameRecipes([recipe], [{ ...recipe, chances: {}, force: [] }])).toBe(true)
    expect(sameRecipes([recipe], [{ ...recipe, share: 2 }])).toBe(false)
  })
})

describe('what the desk reads from the workbook', () => {
  it('gives the workbook’s own percentages, whatever is pinned', () => {
    const catalog = sceneCatalog(book, empty, template)
    expect(catalog.variables.find((v) => v.name === 'film')?.chance?.workbook).toBe(20)
    expect(catalog.sheets).toEqual(['places', 'poses'])
    expect(catalog.pins).toBe(1)
  })

  it('offers values that only switched-off rows have', () => {
    const extras = sceneColumns(book, '<poses/*>').find((c) => c.column === 'extras')
    expect(extras?.values.map((v) => v.value).sort()).toEqual(['0', '1'])
    expect(sceneEntries(book, '<poses/*>', ['key']).map((e) => e.label)).toEqual(['talk', 'trio'])
  })

  it('counts matches per variable', () => {
    const recipe = {
      id: 'r',
      name: 'r',
      share: 1,
      enabled: true,
      conditions: [
        { variable: 'place', column: 'season', op: 'is' as const, values: ['winter'] },
        { variable: 'pose', column: 'extras', op: 'is' as const, values: ['1'] }
      ]
    }
    expect(recipeCounts(book, recipe, EMPTY_DESK)).toEqual([
      { variable: 'place', on: 1, off: 0 },
      { variable: 'pose', on: 0, off: 1 }
    ])
    const rows = { poses: { [rowId('trio', 'trio')]: { on: true } } }
    expect(recipeCounts(book, recipe, desk({ rows }))[1]).toMatchObject({ on: 1, off: 0 })
  })

  it('previews with locks and shows the chosen columns', () => {
    const rows = scenePreview(
      book,
      empty,
      template,
      desk({ locks: { place: 'row(<places/a#3>)' } }),
      5
    )
    expect(rows).toHaveLength(5)
    for (const row of rows) {
      expect(row.values[0]).toMatchObject({ variable: 'place', column: 'scene', value: 'Beach' })
    }
    expect(scenePreview(book, empty, null, EMPTY_DESK, 5)).toEqual([])
  })
})
