import { BrowserWindow } from 'electron'

let extra: BrowserWindow | null = null

/** Registers the window that is not the app itself (the scene desk's controls). */
export function setExtraWindow(window: BrowserWindow | null): void {
  extra = window
}

/** The app's own window. */
export function appWindow(): BrowserWindow | undefined {
  return BrowserWindow.getAllWindows().find((window) => window !== extra)
}
