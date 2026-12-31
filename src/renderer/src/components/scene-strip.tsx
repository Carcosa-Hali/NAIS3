import {
  Loader2,
  Lock,
  LockOpen,
  Maximize2,
  Minimize2,
  PanelRight,
  PictureInPicture2,
  Square
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { SceneCatalog } from '@shared/types'
import { useT } from '../lib/i18n'
import { labelOf, sameName } from '../lib/scene-labels'
import { cn } from '../lib/utils'
import { useGenerationStore } from '../stores/generation-store'
import { useLayoutStore } from '../stores/layout-store'
import { useSceneStore } from '../stores/scene-store'
import { SceneDeskPanel } from './scene-desk'
import { Button } from './ui/button'

const EMPTY: SceneCatalog = { controls: [], variables: [], sheets: [], pins: 0 }

/**
 * One line under the image: generate, the values this image was given (click to keep one for the next images) and
 * where the controls are. Hidden while no workbook has controls, so the image keeps the space.
 */
export function SceneStrip(): React.JSX.Element | null {
  const t = useT()
  const desk = useSceneStore((s) => s.desk)
  const rolled = useSceneStore((s) => s.rolled)
  const windowOpen = useSceneStore((s) => s.windowOpen)
  const templateVersion = useSceneStore((s) => s.templateVersion)
  const edit = useSceneStore((s) => s.edit)
  const setWindow = useSceneStore((s) => s.setWindow)
  const generating = useGenerationStore((s) => (s.queue?.items.length ?? 0) > 0)
  const generate = useGenerationStore((s) => s.generate)
  const cancelAll = useGenerationStore((s) => s.cancelAll)
  const leftOpen = useLayoutStore((s) => s.leftOpen)
  const rightOpen = useLayoutStore((s) => s.rightOpen)
  const [catalog, setCatalog] = useState<SceneCatalog>(EMPTY)

  useEffect(() => {
    let alive = true
    void window.nais.invoke('scene:catalog', undefined).then((next) => {
      if (alive && next?.controls) setCatalog(next)
    })
    return () => {
      alive = false
    }
  }, [templateVersion])

  if (catalog.controls.length === 0) return null

  const locks = Object.entries(desk.locks)
  const lockOf = (variable: string): string | undefined =>
    locks.find(([name]) => sameName(name, variable))?.[0]
  const toggleLock = (variable: string, lock: string): void => {
    const held = lockOf(variable)
    const next = { ...desk.locks }
    if (held) delete next[held]
    else next[variable] = lock
    edit({ locks: next })
  }
  const wide = !leftOpen && !rightOpen && !desk.docked
  const toggleWide = (): void => {
    if (!wide && desk.docked) edit({ docked: false })
    useLayoutStore.setState({ leftOpen: wide, rightOpen: wide })
  }

  return (
    <div
      className="flex h-10 shrink-0 items-center gap-1.5"
      aria-label={t('ui.deskTitle')}
      role="toolbar"
    >
      {generating ? (
        <Button onClick={() => void cancelAll()}>
          <Square size={13} />
          {t('ui.cancel')}
        </Button>
      ) : (
        <Button variant="accent" onClick={() => void generate()}>
          {desk.active && locks.length > 0 ? t('ui.deskRerollRest') : t('ui.generate')}
        </Button>
      )}
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
        {rolled?.recipe && (
          <span className="shrink-0 rounded-md bg-accent-soft px-2 py-1 text-[12px] text-accent-ink">
            {rolled.recipe}
          </span>
        )}
        {rolled?.values.map(({ variable, column, value, lock }) => {
          const locked = desk.active && lockOf(variable) !== undefined
          return (
            <button
              key={`${variable}.${column ?? ''}`}
              className={cn(
                'flex max-w-64 shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-[12px] transition-colors hover:bg-surface-2',
                locked ? 'border-accent bg-accent-soft' : 'border-line'
              )}
              aria-pressed={locked}
              title={`${value}\n${locked ? t('ui.deskUnlockHint') : t('ui.deskLockHint')}`}
              disabled={!desk.active}
              onClick={() => toggleLock(variable, lock)}
            >
              <span className="shrink-0 text-faint">{labelOf(catalog, variable)}</span>
              <span className="truncate text-ink">{value || t('ui.none')}</span>
              {locked ? (
                <Lock size={11} className="shrink-0 text-accent-ink" />
              ) : (
                <LockOpen size={11} className="shrink-0 text-faint" />
              )}
            </button>
          )
        })}
        {!rolled && (
          <span className="flex items-center gap-1.5 text-[12px] text-faint">
            {generating && <Loader2 size={12} className="animate-spin" />}
            {t('ui.deskValuesAppearHere')}
          </span>
        )}
      </div>
      {locks.length > 0 && (
        <Button variant="ghost" size="sm" onClick={() => edit({ locks: {} })}>
          {t('ui.deskUnlockAll')}
        </Button>
      )}
      <Button
        size="icon"
        variant={windowOpen ? 'default' : 'ghost'}
        aria-pressed={windowOpen}
        aria-label={t('ui.deskOpenWindow')}
        title={t('ui.deskOpenWindow')}
        onClick={() => {
          if (!windowOpen && desk.docked) edit({ docked: false })
          setWindow(!windowOpen)
        }}
      >
        <PictureInPicture2 size={15} />
      </Button>
      <Button
        size="icon"
        variant={desk.docked ? 'default' : 'ghost'}
        aria-pressed={desk.docked}
        aria-label={t('ui.deskDock')}
        title={t('ui.deskDock')}
        onClick={() => {
          if (!desk.docked && windowOpen) setWindow(false)
          edit({ docked: !desk.docked })
        }}
      >
        <PanelRight size={15} />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        aria-pressed={wide}
        aria-label={t('ui.deskImageOnly')}
        title={t('ui.deskImageOnly')}
        onClick={toggleWide}
      >
        {wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </Button>
    </div>
  )
}

/** The same controls beside the image, for one monitor. */
export function DockedDesk(): React.JSX.Element | null {
  const docked = useSceneStore((s) => s.desk.docked)
  if (!docked) return null
  return (
    <aside className="ml-1.5 w-[430px] shrink-0 overflow-hidden rounded-xl border border-line">
      <SceneDeskPanel />
    </aside>
  )
}
