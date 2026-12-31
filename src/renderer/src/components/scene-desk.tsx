import { AlertCircle, Copy, Loader2, Plus, RefreshCw, Trash2, Undo2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  forceLock,
  sameRecipes,
  type RecipeCondition,
  type SceneRecipe,
  type WatchItem
} from '@shared/scene-recipes'
import type { SceneCatalog, ScenePreviewRow, SheetColumnValues } from '@shared/types'
import { useT } from '../lib/i18n'
import {
  controlOf,
  FIELD_CLASS,
  labelOf,
  readable,
  sameName,
  sceneFields,
  type Field
} from '../lib/scene-labels'
import { cn } from '../lib/utils'
import { useSceneStore } from '../stores/scene-store'
import { SceneWeights } from './scene-weights'
import { Button } from './ui/button'
import { Switch } from './ui/switch'

const TABS = ['compose', 'weights', 'preview'] as const
type Tab = (typeof TABS)[number]
const TAB_LABEL = {
  compose: 'ui.deskCompose',
  weights: 'ui.deskWeights',
  preview: 'ui.deskPreview'
} as const

const CARD = 'rounded-lg border border-line bg-surface p-3'
/** Column that names one exact row. */
const EXACT = '#'
const MAX_VALUES = 120
const PREVIEWS = 20

const newId = (): string => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

/** What the desk can offer for the prompts in use; read again when they change. */
function useCatalog(): { catalog: SceneCatalog | null; refresh: () => void } {
  const version = useSceneStore((s) => s.templateVersion)
  const [catalog, setCatalog] = useState<SceneCatalog | null>(null)
  const refresh = useCallback(() => {
    void window.nais.invoke('scene:catalog', undefined).then((next) => {
      if (next?.controls) setCatalog(next)
    })
  }, [])
  useEffect(refresh, [refresh, version])
  return { catalog, refresh }
}

export function SceneDeskPanel(): React.JSX.Element {
  const t = useT()
  const [tab, setTab] = useState<Tab>('compose')
  const desk = useSceneStore((s) => s.desk)
  const edit = useSceneStore((s) => s.edit)
  const undo = useSceneStore((s) => s.undo)
  const canUndo = useSceneStore((s) => s.past.length > 0)
  const { catalog, refresh } = useCatalog()

  return (
    <section
      className="@container flex h-full min-h-0 flex-col bg-paper"
      aria-label={t('ui.deskTitle')}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line px-3 py-2">
        <nav className="flex gap-1" aria-label={t('ui.deskTitle')}>
          {TABS.map((id) => (
            <Button
              key={id}
              variant={tab === id ? 'default' : 'ghost'}
              aria-current={tab === id ? 'page' : undefined}
              onClick={() => setTab(id)}
            >
              {t(TAB_LABEL[id])}
            </Button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" disabled={!canUndo} onClick={undo}>
            <Undo2 size={13} />
            {t('ui.deskUndo')}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('ui.deskReadWorkbook')}
            title={t('ui.deskReadWorkbook')}
            onClick={refresh}
          >
            <RefreshCw size={14} />
          </Button>
          <label className="flex items-center gap-1.5 pl-1 text-[12.5px] text-muted">
            <Switch
              checked={desk.active}
              onCheckedChange={(active: boolean) => edit({ active })}
              aria-label={t('ui.deskActive')}
            />
            {t('ui.deskActive')}
          </label>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {!catalog ? (
          <Loader2 className="mx-auto mt-10 animate-spin text-muted" />
        ) : (
          <>
            {catalog.error && <Notice text={catalog.error} />}
            {catalog.controls.length === 0 ? (
              <p className="p-6 text-center text-[13px] text-muted">{t('ui.deskNoControls')}</p>
            ) : tab === 'compose' ? (
              <Compose catalog={catalog} />
            ) : tab === 'weights' ? (
              <SceneWeights catalog={catalog} />
            ) : (
              <Preview catalog={catalog} />
            )}
          </>
        )}
      </div>
    </section>
  )
}

function Notice({ text }: { text: string }): React.JSX.Element {
  return (
    <p
      role="alert"
      className="mb-3 flex gap-2 rounded-md border border-danger/50 p-2 text-[12.5px] text-danger-ink"
    >
      <AlertCircle size={14} className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">{text}</span>
    </p>
  )
}

function Compose({ catalog }: { catalog: SceneCatalog }): React.JSX.Element {
  const t = useT()
  const desk = useSceneStore((s) => s.desk)
  const edit = useSceneStore((s) => s.edit)
  const fields = useMemo(() => sceneFields(catalog), [catalog])
  const total = desk.recipes.reduce((sum, r) => sum + (r.enabled ? r.share : 0), 0)
  const setRecipe = (id: string, next: SceneRecipe | null): void =>
    edit({
      recipes: next
        ? desk.recipes.map((r) => (r.id === id ? next : r))
        : desk.recipes.filter((r) => r.id !== id)
    })

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-3 @3xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
        {catalog.pins > 0 && desk.active && (
          <p className="text-[12.5px] text-muted">{t('ui.deskPinsActive', catalog.pins)}</p>
        )}
        {desk.recipes.length === 0 && (
          <p className={cn(CARD, 'text-[13px] text-muted')}>{t('ui.deskNoRecipes')}</p>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-3 @5xl:grid-cols-[repeat(2,minmax(0,1fr))]">
          {desk.recipes.map((recipe) => (
            <RecipeCard
              key={recipe.id}
              recipe={recipe}
              percent={recipe.enabled && total > 0 ? (100 * recipe.share) / total : 0}
              catalog={catalog}
              fields={fields}
              onChange={(next) => setRecipe(recipe.id, next)}
              onCopy={() =>
                edit({
                  recipes: desk.recipes.flatMap((r) =>
                    r === recipe
                      ? [
                          r,
                          { ...structuredClone(r), id: newId(), name: t('ui.deskCopyOf', r.name) }
                        ]
                      : [r]
                  )
                })
              }
            />
          ))}
        </div>
        <div>
          <Button
            onClick={() =>
              edit({
                recipes: [
                  ...desk.recipes,
                  {
                    id: newId(),
                    name: t('ui.deskNewRecipe'),
                    share: 1,
                    enabled: true,
                    conditions: []
                  }
                ]
              })
            }
          >
            <Plus size={14} />
            {t('ui.deskAddRecipe')}
          </Button>
        </div>
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
        <SetCard />
        <DefaultsCard fields={fields} catalog={catalog} />
        <WatchCard catalog={catalog} fields={fields} />
      </div>
    </div>
  )
}

function RecipeCard({
  recipe,
  percent,
  catalog,
  fields,
  onChange,
  onCopy
}: {
  recipe: SceneRecipe
  percent: number
  catalog: SceneCatalog
  fields: Field[]
  onChange: (next: SceneRecipe | null) => void
  onCopy: () => void
}): React.JSX.Element {
  const t = useT()
  const used = useSceneStore((s) => s.rolled?.recipe === recipe.name)
  const rows = useSceneStore((s) => s.desk.rows)
  const [open, setOpen] = useState<string | null>(null)
  const [counts, setCounts] = useState<{ variable: string; on: number; off: number }[]>([])
  const conditionsKey = JSON.stringify(recipe.conditions)

  useEffect(() => {
    let alive = true
    const timer = setTimeout(() => {
      void window.nais.invoke('scene:counts', { recipe }).then((next) => {
        if (alive && Array.isArray(next)) setCounts(next)
      })
    }, 200)
    return () => {
      alive = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conditionsKey, rows])

  const off = counts.reduce((sum, c) => sum + c.off, 0)
  const blocked = counts.find((c) => c.on + (recipe.includeOff ? c.off : 0) === 0)
  const forced = recipe.force ?? []
  const chances = Object.entries(recipe.chances ?? {})

  const conditionId = (c: RecipeCondition): string => `${c.variable}|${c.column ?? ''}`
  const setCondition = (id: string, next: RecipeCondition | null): void =>
    onChange({
      ...recipe,
      conditions: recipe.conditions.flatMap((c) =>
        conditionId(c) === id ? (next ? [next] : []) : [c]
      )
    })
  const setForced = (name: string, values: string[] | null): void =>
    onChange({
      ...recipe,
      force: forced.flatMap((f) =>
        f.name === name ? (values ? [{ name, values, lock: forceLock(values) }] : []) : [f]
      )
    })
  const setChance = (name: string, value: number | null): void => {
    const next = { ...recipe.chances }
    if (value === null) delete next[name]
    else next[name] = value
    onChange({ ...recipe, chances: next })
  }

  const add = (code: string): void => {
    const [variable, column] = code.split('|')
    const field = fields.find((f) => f.variable === variable)
    if (!field) return
    if (field.kind === 'rows') {
      const condition: RecipeCondition = { variable, column, op: 'is', values: [] }
      if (!recipe.conditions.some((c) => conditionId(c) === conditionId(condition))) {
        onChange({ ...recipe, conditions: [...recipe.conditions, condition] })
      }
      setOpen(`c:${conditionId(condition)}`)
    } else if (field.kind === 'values') {
      if (!forced.some((f) => sameName(f.name, variable))) {
        onChange({ ...recipe, force: [...forced, { name: variable, lock: '', values: [] }] })
      }
      setOpen(`f:${variable}`)
    } else {
      if (recipe.chances?.[variable] === undefined) setChance(variable, 100)
      setOpen(`p:${variable}`)
    }
  }

  const chip = (id: string, label: string, value: string, strong = false): React.JSX.Element => (
    <button
      key={id}
      className={cn(
        'max-w-full rounded-md border px-2 py-1 text-left text-[12.5px] transition-colors',
        strong
          ? 'border-warning/60 text-warning-ink'
          : 'border-transparent bg-accent-soft text-ink',
        open === id && 'border-accent'
      )}
      aria-expanded={open === id}
      onClick={() => setOpen(open === id ? null : id)}
    >
      <span className="text-muted">{label}: </span>
      <span className="break-words font-medium">{value}</span>
    </button>
  )
  const summary = (values: string[]): string =>
    values.length === 0
      ? t('ui.deskAny')
      : values.slice(0, 3).join(', ') + (values.length > 3 ? ` +${values.length - 3}` : '')

  return (
    <section
      className={cn(CARD, 'min-w-0', !recipe.enabled && 'opacity-60', used && 'border-accent')}
      aria-label={recipe.name}
    >
      <div className="flex items-center gap-1">
        <TextField
          value={recipe.name}
          label={t('ui.deskRecipeName')}
          className="flex-1 border-transparent bg-transparent px-0 font-medium"
          onCommit={(name) => onChange({ ...recipe, name })}
        />
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('ui.deskCopy')}
          title={t('ui.deskCopy')}
          onClick={onCopy}
        >
          <Copy size={13} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('ui.deskDelete')}
          title={t('ui.deskDelete')}
          onClick={() => onChange(null)}
        >
          <Trash2 size={13} />
        </Button>
        <Switch
          checked={recipe.enabled}
          onCheckedChange={(enabled: boolean) => onChange({ ...recipe, enabled })}
          aria-label={t('ui.deskUseRecipe')}
        />
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {recipe.conditions.map((c) =>
          chip(
            `c:${conditionId(c)}`,
            `${labelOf(catalog, c.variable)}${c.column && c.column !== EXACT && c.column !== 'key' ? ` · ${readable(c.column)}` : ''}`,
            `${c.op === 'not' ? `${t('ui.deskIsNot')} ` : ''}${summary(c.values.map((v) => c.labels?.[v] ?? (v || t('ui.deskEmpty'))))}`
          )
        )}
        {forced.map((f) =>
          chip(`f:${f.name}`, labelOf(catalog, f.name), summary(f.values ?? [f.lock]), true)
        )}
        {chances.map(([name, value]) =>
          chip(`p:${name}`, labelOf(catalog, name), `${value}%`, true)
        )}
        <select
          className={cn(FIELD_CLASS, 'w-40')}
          aria-label={t('ui.deskAddCondition')}
          value=""
          onChange={(e) => add(e.target.value)}
        >
          <option value="">{t('ui.deskAddCondition')}</option>
          {fields
            .filter((f) => f.kind === 'rows')
            .map((f) => (
              <optgroup key={f.variable} label={f.label}>
                {f.columns.map((column) => (
                  <option key={column} value={`${f.variable}|${column}`}>
                    {readable(column)}
                  </option>
                ))}
                <option value={`${f.variable}|${EXACT}`}>{t('ui.deskExactEntry')}</option>
              </optgroup>
            ))}
          <optgroup label={t('ui.deskOverrides')}>
            {fields
              .filter((f) => f.kind !== 'rows')
              .map((f) => (
                <option key={f.variable} value={`${f.variable}|`}>
                  {f.label}
                </option>
              ))}
          </optgroup>
        </select>
      </div>

      {recipe.conditions
        .filter((c) => open === `c:${conditionId(c)}`)
        .map((c) => (
          <ConditionEditor
            key={conditionId(c)}
            condition={c}
            catalog={catalog}
            onChange={(next) => setCondition(conditionId(c), next)}
          />
        ))}
      {forced
        .filter((f) => open === `f:${f.name}`)
        .map((f) => (
          <ForceEditor
            key={f.name}
            name={f.name}
            values={f.values ?? [f.lock]}
            catalog={catalog}
            onChange={(values) => setForced(f.name, values)}
          />
        ))}
      {chances
        .filter(([name]) => open === `p:${name}`)
        .map(([name, value]) => (
          <EditorBox key={name} onRemove={() => setChance(name, null)}>
            <Percent
              label={labelOf(catalog, name)}
              value={value}
              onCommit={(next) => setChance(name, next)}
            />
          </EditorBox>
        ))}

      <div className="mt-2.5">
        <Range
          label={t('ui.deskShare')}
          value={recipe.share}
          max={10}
          step={0.5}
          shown={`${Math.round(percent)}%`}
          onCommit={(share) => onChange({ ...recipe, share })}
        />
      </div>
      {counts.length > 0 && (
        <p className="mt-1.5 text-[12px] text-muted">
          {counts
            .map((c) =>
              t(
                'ui.deskMatches',
                labelOf(catalog, c.variable),
                c.on + (recipe.includeOff ? c.off : 0)
              )
            )
            .join(' · ')}
        </p>
      )}
      {(off > 0 || recipe.includeOff) && (
        <label className="mt-1.5 flex items-center gap-2 text-[12.5px] text-ink">
          <input
            type="checkbox"
            className="accent-[var(--accent)]"
            checked={recipe.includeOff === true}
            onChange={(e) => onChange({ ...recipe, includeOff: e.target.checked })}
          />
          {t('ui.deskIncludeOff', off)}
        </label>
      )}
      {blocked && recipe.enabled && (
        <p className="mt-2 text-[12.5px] text-danger-ink">
          {t('ui.deskNothingMatches', labelOf(catalog, blocked.variable))}
        </p>
      )}
    </section>
  )
}

function EditorBox({
  children,
  onRemove
}: {
  children: React.ReactNode
  onRemove: () => void
}): React.JSX.Element {
  const t = useT()
  return (
    <div className="mt-2 rounded-md bg-surface-2 p-2">
      {children}
      <div className="mt-2 flex justify-end">
        <Button variant="ghost" size="sm" onClick={onRemove}>
          <X size={12} />
          {t('ui.deskRemove')}
        </Button>
      </div>
    </div>
  )
}

function ConditionEditor({
  condition,
  catalog,
  onChange
}: {
  condition: RecipeCondition
  catalog: SceneCatalog
  onChange: (next: RecipeCondition | null) => void
}): React.JSX.Element {
  const t = useT()
  const control = controlOf(catalog, condition.variable)
  const choices = control?.choices ?? ''
  const show = (control?.show ?? ['key']).join(',')
  const exact = condition.column === EXACT
  const [options, setOptions] = useState<{ id: string; label: string; count?: number }[] | null>(
    null
  )

  useEffect(() => {
    let alive = true
    setOptions(null)
    if (exact) {
      void window.nais
        .invoke('scene:entries', { choices, show: show.split(',') })
        .then((entries) => alive && setOptions(Array.isArray(entries) ? entries : []))
    } else {
      void window.nais.invoke('scene:columns', { choices }).then((columns: SheetColumnValues[]) => {
        if (!alive) return
        const wanted = (condition.column ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_')
        const column = Array.isArray(columns) ? columns.find((c) => c.column === wanted) : undefined
        setOptions(
          (column?.values ?? []).map(({ value, count }) => ({ id: value, label: value, count }))
        )
      })
    }
    return () => {
      alive = false
    }
  }, [choices, show, exact, condition.column])

  const toggle = (id: string, label: string): void => {
    const has = condition.values.includes(id)
    const values = has ? condition.values.filter((v) => v !== id) : [...condition.values, id]
    const labels = { ...condition.labels }
    if (has) delete labels[id]
    else if (exact) labels[id] = label
    onChange({ ...condition, values, ...(exact ? { labels } : {}) })
  }

  return (
    <EditorBox onRemove={() => onChange(null)}>
      <div className="mb-2 flex gap-1">
        {(['is', 'not'] as const).map((op) => (
          <Button
            key={op}
            size="sm"
            variant={condition.op === op ? 'default' : 'ghost'}
            aria-pressed={condition.op === op}
            onClick={() => onChange({ ...condition, op })}
          >
            {op === 'is' ? t('ui.deskIsAnyOf') : t('ui.deskIsNot')}
          </Button>
        ))}
      </div>
      <ValuePicker options={options} selected={condition.values} onToggle={toggle} />
    </EditorBox>
  )
}

/** Values of a variable that rolls texts: its own options, or anything typed. */
function ForceEditor({
  name,
  values,
  catalog,
  onChange
}: {
  name: string
  values: string[]
  catalog: SceneCatalog
  onChange: (values: string[] | null) => void
}): React.JSX.Element {
  const t = useT()
  const [typed, setTyped] = useState('')
  const variable = catalog.variables.find((v) => sameName(v.name, name))
  const choices = controlOf(catalog, name)?.choices
  const [keys, setKeys] = useState<string[]>([])
  useEffect(() => {
    if (!choices) return
    let alive = true
    void window.nais
      .invoke('scene:entries', { choices, show: ['key'] })
      .then(
        (rows) => alive && Array.isArray(rows) && setKeys([...new Set(rows.map((r) => r.label))])
      )
    return () => {
      alive = false
    }
  }, [choices])
  // An option with syntax in it cannot be repeated as plain text.
  const own = (variable?.options ?? []).map((o) => o.label).filter((l) => l && !/[<>,|@$]/.test(l))
  const options = [...new Set([...values, ...own, ...keys])].filter(Boolean)
  const toggle = (id: string): void =>
    onChange(values.includes(id) ? values.filter((v) => v !== id) : [...values.filter(Boolean), id])
  return (
    <EditorBox onRemove={() => onChange(null)}>
      <p className="mb-2 text-[12px] text-muted">{t('ui.deskForceHint')}</p>
      <ValuePicker
        options={options.map((o) => ({ id: o, label: o }))}
        selected={values}
        onToggle={toggle}
      />
      <form
        className="mt-2 flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          const value = typed.trim()
          if (value && !values.includes(value)) onChange([...values.filter(Boolean), value])
          setTyped('')
        }}
      >
        <input
          className={cn(FIELD_CLASS, 'flex-1')}
          value={typed}
          placeholder={t('ui.deskOtherValue')}
          aria-label={t('ui.deskOtherValue')}
          onChange={(e) => setTyped(e.target.value)}
        />
        <Button type="submit">{t('ui.deskAddValue')}</Button>
      </form>
    </EditorBox>
  )
}

function ValuePicker({
  options,
  selected,
  onToggle
}: {
  options: { id: string; label: string; count?: number }[] | null
  selected: string[]
  onToggle: (id: string, label: string) => void
}): React.JSX.Element {
  const t = useT()
  const [query, setQuery] = useState('')
  if (!options) return <Loader2 size={15} className="animate-spin text-muted" />
  const q = query.trim().toLowerCase()
  const hits = options.filter((o) => o.label.toLowerCase().includes(q))
  const picked = hits.filter((o) => selected.includes(o.id))
  const shown = [...picked, ...hits.filter((o) => !selected.includes(o.id))].slice(0, MAX_VALUES)
  return (
    <>
      {options.length > 12 && (
        <input
          className={cn(FIELD_CLASS, 'mb-2 w-full')}
          value={query}
          placeholder={t('ui.deskFindValue', options.length)}
          aria-label={t('ui.deskFindValue', options.length)}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="flex max-h-56 flex-wrap gap-1 overflow-y-auto">
        {shown.map((o) => {
          const on = selected.includes(o.id)
          return (
            <button
              key={o.id}
              className={cn(
                'max-w-full truncate rounded-md border px-2 py-1 text-left text-[12.5px]',
                on ? 'border-accent bg-accent text-on-accent' : 'border-line bg-paper text-ink'
              )}
              aria-pressed={on}
              title={o.label}
              onClick={() => onToggle(o.id, o.label)}
            >
              {o.label || t('ui.deskEmpty')}
              {o.count !== undefined && <span className="ml-1.5 opacity-70">{o.count}</span>}
            </button>
          )
        })}
        {hits.length === 0 && <span className="text-[12.5px] text-muted">{t('ui.noMatches')}</span>}
        {hits.length > shown.length && (
          <span className="p-1 text-[12px] text-muted">
            {t('ui.controlsMoreEntries', hits.length - shown.length)}
          </span>
        )}
      </div>
    </>
  )
}

function SetCard(): React.JSX.Element {
  const t = useT()
  const desk = useSceneStore((s) => s.desk)
  const edit = useSceneStore((s) => s.edit)
  const [name, setName] = useState('')
  const saved = desk.sets[desk.setName]
  const dirty = !!saved && !sameRecipes(desk.recipes, saved)
  const store = (key: string): void =>
    edit({ setName: key, sets: { ...desk.sets, [key]: structuredClone(desk.recipes) } })
  return (
    <section className={CARD}>
      <h3 className="mb-2 text-[13.5px] font-medium text-ink">{t('ui.deskSets')}</h3>
      <div className="flex gap-1.5">
        <select
          className={cn(FIELD_CLASS, 'flex-1')}
          aria-label={t('ui.deskSets')}
          value={saved ? desk.setName : ''}
          onChange={(e) => {
            const next = desk.sets[e.target.value]
            if (next) edit({ setName: e.target.value, recipes: structuredClone(next) })
          }}
        >
          <option value="" disabled>
            {t('ui.deskNoSet')}
          </option>
          {Object.keys(desk.sets).map((key) => (
            <option key={key}>{key}</option>
          ))}
        </select>
        {saved && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('ui.deskDeleteSet', desk.setName)}
            title={t('ui.deskDeleteSet', desk.setName)}
            onClick={() => {
              const sets = { ...desk.sets }
              delete sets[desk.setName]
              edit({ sets, setName: '' })
            }}
          >
            <Trash2 size={13} />
          </Button>
        )}
      </div>
      {dirty && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button variant="accent" size="sm" onClick={() => store(desk.setName)}>
            {t('ui.deskSaveChanges')}
          </Button>
          <Button size="sm" onClick={() => edit({ recipes: structuredClone(saved) })}>
            {t('ui.deskDiscardChanges')}
          </Button>
        </div>
      )}
      <form
        className="mt-2 flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return
          store(name.trim())
          setName('')
        }}
      >
        <input
          className={cn(FIELD_CLASS, 'flex-1')}
          value={name}
          placeholder={t('ui.deskNewSetName')}
          aria-label={t('ui.deskNewSetName')}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit">{t('ui.deskSaveAsNew')}</Button>
      </form>
    </section>
  )
}

/** The real percentage of every chance() variable, and the app's own instead of it. */
function DefaultsCard({
  fields,
  catalog
}: {
  fields: Field[]
  catalog: SceneCatalog
}): React.JSX.Element | null {
  const t = useT()
  const chances = useSceneStore((s) => s.desk.chances)
  const edit = useSceneStore((s) => s.edit)
  const rows = fields.filter((f) => f.kind === 'chance')
  if (rows.length === 0) return null
  return (
    <section className={CARD}>
      <h3 className="mb-2 text-[13.5px] font-medium text-ink">{t('ui.deskDefaults')}</h3>
      <div className="grid gap-2.5">
        {rows.map(({ variable, label }) => {
          const workbook =
            catalog.variables.find((v) => sameName(v.name, variable))?.chance?.workbook ?? 0
          const own = chances[variable]
          const set = (value: number | undefined): void => {
            const next = { ...chances }
            if (value === undefined || value === workbook) delete next[variable]
            else next[variable] = value
            edit({ chances: next })
          }
          return (
            <div key={variable}>
              <Percent label={label} value={own ?? workbook} onCommit={set} />
              {own !== undefined && (
                <button
                  className="text-[12px] text-accent-ink underline-offset-2 hover:underline"
                  onClick={() => set(undefined)}
                >
                  {t('ui.deskResetToWorkbook', workbook)}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function WatchCard({
  catalog,
  fields
}: {
  catalog: SceneCatalog
  fields: Field[]
}): React.JSX.Element {
  const t = useT()
  const watch = useSceneStore((s) => s.desk.watch)
  const rolled = useSceneStore((s) => s.rolled)
  const edit = useSceneStore((s) => s.edit)
  const [columns, setColumns] = useState<Record<string, string[]>>({})
  useEffect(() => {
    let alive = true
    void Promise.all(
      fields
        .filter((f) => f.kind === 'rows')
        .map(async ({ variable }) => {
          const sheet = /<([^<>/]+)\//.exec(controlOf(catalog, variable)?.choices ?? '')?.[1]
          const result = sheet ? await window.nais.invoke('workbook:outline', undefined) : null
          const found = result?.sheets?.find((s) => sameName(s.name, sheet!))
          return [variable, found?.columns ?? []] as const
        })
    ).then((entries) => alive && setColumns(Object.fromEntries(entries)))
    return () => {
      alive = false
    }
  }, [catalog, fields])

  const current: WatchItem[] =
    watch ??
    rolled?.values.map(({ variable, column }) => ({ variable, column })) ??
    catalog.controls
      .filter((c) => c.choices && !c.hidden)
      .slice(0, 4)
      .map((c) => ({ variable: c.variable, column: c.show?.[0] ?? 'key' }))
  return (
    <section className={CARD}>
      <h3 className="mb-2 text-[13.5px] font-medium text-ink">{t('ui.deskWatch')}</h3>
      <ul className="grid gap-1.5">
        {current.map((item, index) => (
          <li key={`${item.variable}.${index}`} className="flex items-center gap-1.5 text-[12.5px]">
            <span className="min-w-0 flex-1 truncate text-ink">
              {labelOf(catalog, item.variable)}
            </span>
            {columns[item.variable] && (
              <select
                className={cn(FIELD_CLASS, 'w-32')}
                aria-label={t('ui.deskWatchColumn', labelOf(catalog, item.variable))}
                value={item.column ?? 'key'}
                onChange={(e) =>
                  edit({
                    watch: current.map((w, i) =>
                      i === index ? { ...w, column: e.target.value } : w
                    )
                  })
                }
              >
                {[...new Set([item.column ?? 'key', 'key', ...columns[item.variable]])].map((c) => (
                  <option key={c} value={c}>
                    {readable(c)}
                  </option>
                ))}
              </select>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('ui.deskRemoveValue', labelOf(catalog, item.variable))}
              onClick={() => edit({ watch: current.filter((_, i) => i !== index) })}
            >
              <X size={12} />
            </Button>
          </li>
        ))}
      </ul>
      <select
        className={cn(FIELD_CLASS, 'mt-2 w-full')}
        aria-label={t('ui.deskAddWatch')}
        value=""
        onChange={(e) => {
          const field = fields.find((f) => f.variable === e.target.value)
          if (!field) return
          const column =
            field.kind === 'rows'
              ? (controlOf(catalog, field.variable)?.show?.[0] ?? 'key')
              : undefined
          edit({ watch: [...current, { variable: field.variable, ...(column ? { column } : {}) }] })
        }}
      >
        <option value="">{t('ui.deskAddWatch')}</option>
        {fields
          .filter((f) => !current.some((w) => sameName(w.variable, f.variable)))
          .map((f) => (
            <option key={f.variable} value={f.variable}>
              {f.label}
            </option>
          ))}
      </select>
    </section>
  )
}

function Preview({ catalog }: { catalog: SceneCatalog }): React.JSX.Element {
  const t = useT()
  const edit = useSceneStore((s) => s.edit)
  const [rows, setRows] = useState<ScenePreviewRow[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [kept, setKept] = useState<number | null>(null)
  const roll = useCallback(() => {
    setBusy(true)
    setKept(null)
    void window.nais
      .invoke('scene:preview', { count: PREVIEWS })
      .then((next) => setRows(Array.isArray(next) ? next : []))
      .finally(() => setBusy(false))
  }, [])
  useEffect(roll, [roll])
  const columns = rows?.find((r) => r.values.length > 0)?.values ?? []
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Button onClick={roll} disabled={busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          {t('ui.rollAgain')}
        </Button>
        <p className="text-[12.5px] text-muted">{t('ui.deskPreviewHint')}</p>
      </div>
      {rows && rows.length === 0 && (
        <p className="text-[13px] text-muted">{t('ui.deskNoPrompts')}</p>
      )}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr className="border-b border-line text-left text-muted">
                <th className="px-2 py-1.5 font-normal">{t('ui.deskRecipe')}</th>
                {columns.map((c) => (
                  <th key={`${c.variable}.${c.column}`} className="px-2 py-1.5 font-normal">
                    {labelOf(catalog, c.variable)}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr
                  key={index}
                  className={cn(
                    'border-b border-line align-top',
                    kept === index && 'bg-accent-soft'
                  )}
                >
                  {row.error ? (
                    <td colSpan={columns.length + 2} className="px-2 py-1.5 text-danger-ink">
                      {row.error}
                    </td>
                  ) : (
                    <>
                      <td className="px-2 py-1.5 text-muted">{row.recipe ?? t('ui.none')}</td>
                      {row.values.map((v) => (
                        <td key={`${v.variable}.${v.column}`} className="px-2 py-1.5 text-ink">
                          <span className="line-clamp-2 break-words">{v.value}</span>
                        </td>
                      ))}
                      <td className="px-2 py-1 text-right">
                        <Button
                          size="sm"
                          onClick={() => {
                            setKept(index)
                            edit({
                              locks: Object.fromEntries(row.values.map((v) => [v.variable, v.lock]))
                            })
                          }}
                        >
                          {kept === index ? t('ui.deskKept') : t('ui.deskKeep')}
                        </Button>
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/** Text that is saved when the field is left or Enter is pressed. */
function TextField({
  value,
  label,
  className,
  onCommit
}: {
  value: string
  label: string
  className?: string
  onCommit: (value: string) => void
}): React.JSX.Element {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <input
      className={cn(FIELD_CLASS, className)}
      aria-label={label}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onCommit(text)}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  )
}

/** A slider that is saved when it is let go, so dragging is one edit. */
function Range({
  label,
  value,
  max,
  step,
  shown,
  onCommit
}: {
  label: string
  value: number
  max: number
  step: number
  shown?: string
  onCommit: (value: number) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = (): void => {
    if (draft !== value) onCommit(draft)
  }
  return (
    <label className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_3rem] items-center gap-2 text-[12.5px]">
      <span className="truncate text-ink" title={label}>
        {label}
      </span>
      <input
        type="range"
        className="w-full accent-[var(--accent)]"
        min={0}
        max={max}
        step={step}
        value={draft}
        aria-label={label}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="text-right tabular-nums text-muted">{shown ?? `${draft}%`}</span>
    </label>
  )
}

const Percent = (props: {
  label: string
  value: number
  onCommit: (value: number) => void
}): React.JSX.Element => <Range {...props} max={100} step={5} />
