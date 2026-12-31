import { BrowserWindow, ipcMain, screen, shell } from 'electron'
import { is } from '@electron-toolkit/utils'
import { join } from 'path'
import { readDesk, type SceneDesk } from '../shared/scene-recipes'
import type { GenerationRequest, IpcInvokeMap, SceneTemplate } from '../shared/types'
import { appWindow, setExtraWindow } from './app-window'
import { getSetting, setSetting } from './db/settings'
import { editorRows, readControls } from './fragments/controls'
import { fragmentSource } from './fragments/repo'
import {
  recipeCounts,
  sceneCatalog,
  sceneColumns,
  sceneEntries,
  scenePreview,
  watchedItems,
  watchValues
} from './fragments/scene-desk'
import { currentWorkbook, refreshWorkbook } from './fragments/workbook'
import { broadcast } from './ipc'

/**
 * Scene desk: its settings, its window and what it reads from the workbook. The settings live here, once, so the
 * controls window and the main window always edit the same ones.
 */

const DESK_SETTING = 'scene_desk'
const BOUNDS_SETTING = 'scene_window_bounds'
const MAX_PREVIEWS = 200

let desk: SceneDesk | null = null
/** Sent by the main window whenever its prompts change. */
let template: SceneTemplate | null = null
let deskWindow: BrowserWindow | null = null

function parsed(key: string): unknown {
  try {
    return JSON.parse(getSetting(key) ?? 'null')
  } catch {
    return null
  }
}

const currentDesk = (): SceneDesk => (desk ??= readDesk(parsed(DESK_SETTING)))

function handle<C extends keyof IpcInvokeMap>(
  channel: C,
  handler: (req: IpcInvokeMap[C]['req']) => Promise<IpcInvokeMap[C]['res']> | IpcInvokeMap[C]['res']
): void {
  ipcMain.handle(channel, (_event, req) => handler(req))
}

/** Last size and place, if that place is still on a connected display. */
function savedBounds(): Partial<Electron.Rectangle> {
  const value = parsed(BOUNDS_SETTING) as Partial<Electron.Rectangle> | null
  if (!value || ![value.x, value.y, value.width, value.height].every(Number.isFinite)) return {}
  const bounds = value as Electron.Rectangle
  const area = screen.getDisplayMatching(bounds).workArea
  const visible =
    bounds.x < area.x + area.width - 80 &&
    bounds.x + bounds.width > area.x + 80 &&
    bounds.y >= area.y - 10 &&
    bounds.y < area.y + area.height - 80
  return visible ? bounds : { width: bounds.width, height: bounds.height }
}

function openDeskWindow(): void {
  if (deskWindow) {
    if (deskWindow.isMinimized()) deskWindow.restore()
    deskWindow.focus()
    return
  }
  // The other display, the first time.
  const main = appWindow()
  const here = main ? screen.getDisplayMatching(main.getBounds()).id : undefined
  const other = screen.getAllDisplays().find((display) => display.id !== here)?.workArea
  const window = new BrowserWindow({
    width: 1180,
    height: 860,
    ...(other ? { x: other.x + 60, y: other.y + 60 } : {}),
    ...savedBounds(),
    minWidth: 460,
    minHeight: 420,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0f0f10',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false }
  })
  deskWindow = window
  setExtraWindow(window)
  window.once('ready-to-show', () => window.show())
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.on('close', () => setSetting(BOUNDS_SETTING, JSON.stringify(window.getNormalBounds())))
  window.on('closed', () => {
    deskWindow = null
    setExtraWindow(null)
    broadcast('scene:windowChanged', { open: false })
  })
  // The controls go when the app's own window does; alone they would keep it running unseen.
  main?.once('closed', () => {
    if (!window.isDestroyed()) window.close()
  })
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void window.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#scene-desk`)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'scene-desk' })
  }
  broadcast('scene:windowChanged', { open: true })
}

/** Tells every window which values the image that is starting got. */
export function announceRoll(id: string, request: GenerationRequest): void {
  const sheets = currentWorkbook()
  broadcast('generation:rolled', {
    id,
    ...(request.rolledRecipe ? { recipe: request.rolledRecipe } : {}),
    values: watchValues(
      sheets,
      request.rolledVariables ?? [],
      watchedItems(currentDesk(), readControls(sheets))
    )
  })
}

export function registerSceneIpc(): void {
  handle('scene:get', () => ({ desk: currentDesk(), windowOpen: deskWindow !== null }))
  handle('scene:set', (request) => {
    desk = readDesk(request.desk)
    setSetting(DESK_SETTING, JSON.stringify(desk))
    broadcast('scene:changed', { desk })
  })
  handle('scene:template', (next) => {
    template = next
    broadcast('scene:templateChanged', {})
  })
  handle('scene:window', ({ open }) => {
    if (open) openDeskWindow()
    else deskWindow?.close()
  })
  handle('scene:catalog', async () =>
    sceneCatalog(await refreshWorkbook(), fragmentSource(), template)
  )
  handle('scene:columns', async ({ choices }) => sceneColumns(await refreshWorkbook(), choices))
  handle('scene:entries', async ({ choices, show }) =>
    sceneEntries(await refreshWorkbook(), choices, show)
  )
  handle('scene:counts', async ({ recipe }) =>
    recipeCounts(await refreshWorkbook(), recipe, currentDesk())
  )
  handle('scene:rows', async ({ sheet }) => {
    const sheets = await refreshWorkbook()
    const columns = sheets?.columns(sheet).filter((c) => c && c !== 'weight') ?? []
    return { columns, rows: editorRows(sheets, sheet, columns) }
  })
  handle('scene:preview', async ({ count }) =>
    scenePreview(
      await refreshWorkbook(),
      fragmentSource(),
      template,
      currentDesk(),
      Math.min(MAX_PREVIEWS, Math.max(1, Math.round(count)))
    )
  )
}
