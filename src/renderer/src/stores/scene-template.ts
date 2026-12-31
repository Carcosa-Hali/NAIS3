import type { SceneTemplate } from '@shared/types'
import { enabledCharacters, useCharactersStore } from './characters-store'
import { useGenerationStore } from './generation-store'
import { pinsForRequest, usePinsStore } from './pins-store'
import { styleForRequest, useStyleStore } from './style-store'

const DELAY_MS = 500

/**
 * Keeps the main process told which prompts this window would generate from: the controls window has none of its
 * own, but previews and counts are about these. Returns the unsubscribe function.
 */
export function publishTemplate(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let sent = ''
  const send = (): void => {
    const { request } = useGenerationStore.getState()
    const style = styleForRequest()
    const template: SceneTemplate = {
      prompt: request.prompt,
      negativePrompt: request.negativePrompt,
      characters: enabledCharacters().map(({ prompt, negativePrompt }) => ({
        prompt,
        negativePrompt
      })),
      pins: pinsForRequest(),
      ...(style ? { style } : {})
    }
    const text = JSON.stringify(template)
    if (text === sent) return
    sent = text
    void window.nais.invoke('scene:template', template)
  }
  const later = (): void => {
    clearTimeout(timer)
    timer = setTimeout(send, DELAY_MS)
  }
  later()
  const offs = [
    useGenerationStore.subscribe((state, before) => {
      if (state.request !== before.request) later()
    }),
    useCharactersStore.subscribe(later),
    useStyleStore.subscribe(later),
    usePinsStore.subscribe((state, before) => {
      if (state.pins !== before.pins) later()
    })
  ]
  return () => {
    clearTimeout(timer)
    offs.forEach((off) => off())
  }
}
