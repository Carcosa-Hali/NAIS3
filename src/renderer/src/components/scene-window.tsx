import { useEffect } from 'react'
import { useLanguageStore } from '../lib/i18n'
import { bindSceneDesk } from '../stores/scene-store'
import { useThemeStore } from '../stores/theme-store'
import { SceneDeskPanel } from './scene-desk'

/** The second window: only the scene desk's controls. */
export function SceneWindow(): React.JSX.Element {
  useEffect(() => {
    const hydrate = (): void => {
      void useLanguageStore.getState().hydrate()
      void useThemeStore.getState().hydrate()
    }
    hydrate()
    // Theme and language are changed in the main window.
    window.addEventListener('focus', hydrate)
    const unbind = bindSceneDesk()
    return () => {
      window.removeEventListener('focus', hydrate)
      unbind()
    }
  }, [])
  return (
    <div className="h-screen bg-paper">
      <SceneDeskPanel />
    </div>
  )
}
