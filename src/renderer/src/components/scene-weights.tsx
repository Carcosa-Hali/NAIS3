import { Loader2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { RowSetting } from '@shared/scene-recipes'
import type { EditorRow, SceneCatalog } from '@shared/types'
import { useT } from '../lib/i18n'
import { FIELD_CLASS, readable } from '../lib/scene-labels'
import { cn } from '../lib/utils'
import { useSceneStore } from '../stores/scene-store'
import { Button } from './ui/button'
import { Switch } from './ui/switch'

const MAX_ROWS = 150
/** Columns with more different values than this make poor filters. */
const MAX_FILTER_VALUES = 300

/** Rows of a sheet with their switch and weight. Changes are kept in the app; the workbook is never written. */
export function SceneWeights({ catalog }: { catalog: SceneCatalog }): React.JSX.Element {
  const t = useT()
  const settings = useSceneStore((s) => s.desk.rows)
  const edit = useSceneStore((s) => s.edit)
  const [chosen, setSheet] = useState('')
  const sheet = catalog.sheets.includes(chosen) ? chosen : (catalog.sheets[0] ?? '')
  const [data, setData] = useState<{ columns: string[]; rows: EditorRow[] } | null>(null)
  const [query, setQuery] = useState('')
  const [column, setColumn] = useState('')
  const [value, setValue] = useState('')

  useEffect(() => {
    let alive = true
    setData(null)
    if (sheet) {
      void window.nais.invoke('scene:rows', { sheet }).then((next) => {
        if (alive && next?.rows) setData(next)
      })
    }
    return () => {
      alive = false
    }
  }, [sheet, catalog])

  const key = sheet.trim().toLowerCase().replace(/\s+/g, ' ')
  const own = useMemo(() => settings[key] ?? {}, [settings, key])
  const state = (row: EditorRow): { on: boolean; weight: number; changed: boolean } => {
    const setting = own[row.id]
    return {
      on: setting?.on ?? !row.off,
      weight: setting?.weight ?? (row.off ? 1 : row.weight),
      changed: setting !== undefined
    }
  }

  const values = useMemo(() => {
    if (!data || !column) return []
    const counts = new Map<string, number>()
    for (const row of data.rows) {
      const cell = (row.fields[column] ?? '').trim()
      const items = cell.includes(',') ? cell.split(',').map((item) => item.trim()) : [cell]
      for (const item of new Set(items)) counts.set(item, (counts.get(item) ?? 0) + 1)
    }
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, MAX_FILTER_VALUES)
  }, [data, column])

  const hits = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (data?.rows ?? []).filter((row) => {
      if (column && value) {
        const cell = (row.fields[column] ?? '').trim()
        const wanted = value === '\u0000' ? '' : value
        if (cell !== wanted && !cell.split(',').some((item) => item.trim() === wanted)) return false
      }
      return (
        !q ||
        `${row.key} ${row.text} ${Object.values(row.fields).join(' ')}`.toLowerCase().includes(q)
      )
    })
  }, [data, query, column, value])

  const total = (data?.rows ?? []).reduce((sum, row) => {
    const { on, weight } = state(row)
    return sum + (on ? weight : 0)
  }, 0)

  /** Stores only what differs from the workbook, so resetting is forgetting. */
  const apply = (rows: EditorRow[], patch: RowSetting | null): void => {
    const next = { ...own }
    for (const row of rows) {
      if (!patch) {
        delete next[row.id]
        continue
      }
      const merged = { ...next[row.id], ...patch }
      if (merged.on === !row.off) delete merged.on
      if (merged.weight === (row.off ? 1 : row.weight)) delete merged.weight
      if (Object.keys(merged).length > 0) next[row.id] = merged
      else delete next[row.id]
    }
    const all = { ...settings }
    if (Object.keys(next).length > 0) all[key] = next
    else delete all[key]
    edit({ rows: all })
  }

  const changed = Object.keys(own).length
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <select
          className={cn(FIELD_CLASS, 'w-40')}
          aria-label={t('ui.deskSheet')}
          value={sheet}
          onChange={(e) => {
            setSheet(e.target.value)
            setColumn('')
            setValue('')
          }}
        >
          {catalog.sheets.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <input
          type="search"
          className={cn(FIELD_CLASS, 'min-w-36 flex-1')}
          value={query}
          placeholder={t('ui.deskFindRows')}
          aria-label={t('ui.deskFindRows')}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          className={cn(FIELD_CLASS, 'w-36')}
          aria-label={t('ui.deskFilterColumn')}
          value={column}
          onChange={(e) => {
            setColumn(e.target.value)
            setValue('')
          }}
        >
          <option value="">{t('ui.deskFilterColumn')}</option>
          {data?.columns.map((name) => (
            <option key={name} value={name}>
              {readable(name)}
            </option>
          ))}
        </select>
        {column && (
          <select
            className={cn(FIELD_CLASS, 'w-40')}
            aria-label={readable(column)}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          >
            <option value="">{t('ui.deskAny')}</option>
            {values.map(([item, count]) => (
              <option key={item || '\u0000'} value={item || '\u0000'}>
                {`${item || t('ui.deskEmpty')} (${count})`}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <Button size="sm" onClick={() => apply(hits, { on: true })}>
          {t('ui.deskTurnOnShown', hits.length)}
        </Button>
        <Button size="sm" onClick={() => apply(hits, { on: false })}>
          {t('ui.deskTurnOffShown', hits.length)}
        </Button>
        <Button
          size="sm"
          className="ml-auto"
          disabled={changed === 0}
          onClick={() => {
            const all = { ...settings }
            delete all[key]
            edit({ rows: all })
          }}
        >
          {t('ui.deskResetRows', changed)}
        </Button>
      </div>
      {!data ? (
        <Loader2 className="mx-auto mt-8 animate-spin text-muted" />
      ) : (
        <ul className="border-t border-line">
          {hits.slice(0, MAX_ROWS).map((row) => {
            const { on, weight, changed: isChanged } = state(row)
            const share = on && total > 0 ? (100 * weight) / total : 0
            return (
              <li
                key={`${row.id}#${row.row}`}
                className="grid grid-cols-[auto_minmax(0,1fr)_4rem_3.5rem_auto] items-center gap-2 border-b border-line py-1.5 text-[12.5px]"
              >
                <Switch
                  checked={on}
                  aria-label={t('ui.deskRowOn', row.key)}
                  onCheckedChange={(next: boolean) => apply([row], { on: next })}
                />
                <div className={cn('min-w-0', !on && 'text-muted')} title={row.text}>
                  <p className="truncate">
                    <span className="font-medium">{row.key}</span>
                    {column && row.fields[column] && (
                      <span className="ml-2 text-accent-ink">{row.fields[column]}</span>
                    )}
                  </p>
                  <p className="truncate text-[11.5px] text-muted">{row.text}</p>
                </div>
                <WeightInput
                  value={weight}
                  label={t('ui.deskRowWeight', row.key)}
                  onCommit={(next) => apply([row], { weight: next })}
                />
                <span className="text-right tabular-nums text-muted">{share.toFixed(1)}%</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn(!isChanged && 'invisible')}
                  onClick={() => apply([row], null)}
                >
                  {t('ui.deskReset')}
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {hits.length > MAX_ROWS && (
        <p className="mt-2 text-[12px] text-muted">
          {t('ui.deskMoreRows', hits.length - MAX_ROWS)}
        </p>
      )}
      <p className="mt-3 text-[12px] text-muted">{t('ui.deskWeightsNote')}</p>
    </div>
  )
}

function WeightInput({
  value,
  label,
  onCommit
}: {
  value: number
  label: string
  onCommit: (value: number) => void
}): React.JSX.Element {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = (): void => {
    const next = Number(text)
    if (text.trim() && Number.isFinite(next) && next >= 0 && next !== value) onCommit(next)
    else setText(String(value))
  }
  return (
    <input
      type="number"
      min={0}
      step={0.5}
      className={cn(FIELD_CLASS, 'w-16')}
      aria-label={label}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  )
}
