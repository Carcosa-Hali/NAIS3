import { create } from 'zustand'
import { EMPTY_DESK, type SceneDesk } from '@shared/scene-recipes'
import type { SceneValue } from '@shared/types'

/**
 * Scene desk settings as this window sees them. The main process holds the real copy; an edit is shown at once,
 * sent there and passed on to the other window.
 */

const UNDO_LIMIT = 50

interface SceneState {
  desk: SceneDesk
  loaded: boolean
  windowOpen: boolean
  /** Values of the image being generated, or of the last one. */
  rolled: { recipe?: string; values: SceneValue[] } | null
  past: SceneDesk[]
  /** Bumped when the prompts changed, so what is read from them is read again. */
  templateVersion: number
  edit: (patch: Partial<SceneDesk>) => void
  undo: () => void
  setWindow: (open: boolean) => void
}

const save = (desk: SceneDesk): void => void window.nais.invoke('scene:set', { desk })

export const useSceneStore = create<SceneState>((set, get) => ({
  desk: EMPTY_DESK,
  loaded: false,
  windowOpen: false,
  rolled: null,
  past: [],
  templateVersion: 0,
  edit: (patch) => {
    // Nothing may overwrite the stored settings before they were read.
    if (!get().loaded) return
    const desk = { ...get().desk, ...patch }
    set({ desk, past: [...get().past, get().desk].slice(-UNDO_LIMIT) })
    save(desk)
  },
  undo: () => {
    const past = [...get().past]
    const desk = past.pop()
    if (!desk) return
    set({ desk, past })
    save(desk)
  },
  setWindow: (open) => void window.nais.invoke('scene:window', { open })
}))

/** Loads the settings and follows changes made in the other window. Returns the unsubscribe function. */
export function bindSceneDesk(): () => void {
  void window.nais.invoke('scene:get', undefined).then((state) => {
    if (state?.desk) {
      useSceneStore.setState({ desk: state.desk, windowOpen: state.windowOpen, loaded: true })
    }
  })
  const offs = [
    window.nais.on('scene:changed', ({ desk }) => {
      if (JSON.stringify(desk) !== JSON.stringify(useSceneStore.getState().desk)) {
        // The other window's edit: undo here would silently take it back.
        useSceneStore.setState({ desk, past: [] })
      }
    }),
    window.nais.on('scene:windowChanged', ({ open }) =>
      useSceneStore.setState({ windowOpen: open })
    ),
    window.nais.on('generation:rolled', ({ recipe, values }) =>
      useSceneStore.setState({ rolled: { recipe, values } })
    ),
    window.nais.on('scene:templateChanged', () =>
      useSceneStore.setState((state) => ({ templateVersion: state.templateVersion + 1 }))
    )
  ]
  return () => offs.forEach((off) => off())
}
