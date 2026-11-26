import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'fs'
import { basename, dirname, extname, join, sep } from 'path'
import type { PanelImage, PanelTarget } from '../../shared/types'
import { getDb } from '../db'
import { sceneDir, storedThumbnailUrl } from './storage'

/**
 * Story panel images. A panel's images are saved like scene images, under
 * <scene folder>/story - <story>/<NNN panel name>/, so every panel has its own folder (named in reading order)
 * and the images can be found again by their path without any extra database column.
 */

const PREFIX = 'story - '

/** Folder names a panel's images are saved under (preset = story folder, scene = panel folder). */
export function panelFolderNames(target: PanelTarget): { presetName: string; sceneName: string } {
  return {
    presetName: `${PREFIX}${target.story}`,
    sceneName: `${String(target.index).padStart(3, '0')} ${target.name}`
  }
}

export function panelDir(target: PanelTarget): string {
  const { presetName, sceneName } = panelFolderNames(target)
  return sceneDir(presetName, sceneName)
}

const LIMIT = 200

export function panelImages(target: PanelTarget): PanelImage[] {
  const prefix = panelDir(target) + sep
  const rows = getDb()
    .prepare(
      `SELECT id, file_path, length(thumbnail) AS thumb_size, seed, favorite, created_at FROM images
       WHERE substr(file_path, 1, ?) = ? ORDER BY id DESC LIMIT ?`
    )
    .all(prefix.length, prefix, LIMIT) as {
    id: number
    file_path: string
    thumb_size: number | null
    seed: number | null
    favorite: number
    created_at: string
  }[]
  writeFavouritesFile(panelDir(target))
  return rows
    .filter((r) => existsSync(r.file_path))
    .map((r) => ({
      id: r.id,
      filePath: r.file_path,
      thumbnailUrl: storedThumbnailUrl('image', r.id, r.created_at, r.thumb_size),
      seed: r.seed,
      favorite: r.favorite === 1
    }))
}

/**
 * Copies, in panel order, every panel's favourite images (or its newest image when it has none) into `target`,
 * as `NNN panel name.png`, `NNN panel name_2.png`, … Returns how many files were written.
 */
export function exportPanels(story: string, names: string[], target: string): number {
  mkdirSync(target, { recursive: true })
  const safe = (s: string): string => s.replace(/[/\\:*?"<>|]/g, '_').trim()
  let count = 0
  names.forEach((name, i) => {
    const images = panelImages({ story, index: i + 1, name })
    const favourites = images.filter((image) => image.favorite).reverse() // oldest first
    const chosen = favourites.length > 0 ? favourites : images.slice(0, 1)
    chosen.forEach((image, n) => {
      const base = `${String(i + 1).padStart(3, '0')} ${safe(name)}${n > 0 ? `_${n + 1}` : ''}`
      copyFileSync(image.filePath, join(target, `${base}${extname(image.filePath) || '.png'}`))
      count++
    })
  })
  return count
}

/**
 * Favourites live in the database, so tools that only see the folders (such as a page stitcher) can't know about them.
 * Each panel folder therefore also gets a `favourites.json` listing its favourite image files, newest first:
 *   { "version": 1, "favourites": ["2026-11-26_10-05-57_123.png", ...] }
 * It is rewritten whenever a favourite changes and whenever the panel's images are listed.
 */
export const FAVOURITES_FILE = 'favourites.json'

function isPanelDir(dir: string): boolean {
  return basename(dirname(dir)).startsWith(PREFIX)
}

export function writeFavouritesFile(dir: string): void {
  if (!isPanelDir(dir) || !existsSync(dir)) return
  const prefix = dir + sep
  const rows = getDb()
    .prepare(
      `SELECT file_path FROM images WHERE favorite = 1 AND substr(file_path, 1, ?) = ? ORDER BY id DESC`
    )
    .all(prefix.length, prefix) as { file_path: string }[]
  const favourites = rows
    .filter((r) => existsSync(r.file_path) && !r.file_path.slice(prefix.length).includes(sep))
    .map((r) => basename(r.file_path))
  try {
    writeFileSync(
      join(dir, FAVOURITES_FILE),
      JSON.stringify({ version: 1, favourites }, null, 1),
      'utf-8'
    )
  } catch {
    // best effort: a read-only folder just means the stitcher falls back to the newest image
  }
}

/** The folder an image is saved in, if it is a panel folder (look it up before deleting the image). */
export function panelDirOfImage(id: number): string | null {
  const row = getDb().prepare('SELECT file_path FROM images WHERE id = ?').get(id) as
    | { file_path: string }
    | undefined
  const dir = row ? dirname(row.file_path) : null
  return dir && isPanelDir(dir) ? dir : null
}

/** After an image's favourite flag changes: refresh the list in its folder, if that folder is a panel folder. */
export function syncFavouritesForImage(id: number): void {
  const dir = panelDirOfImage(id)
  if (dir) writeFavouritesFile(dir)
}

/** Writes the list for every panel folder that holds a favourite (fills in folders favourited before this existed). */
export function syncAllFavourites(): number {
  try {
    return syncAll()
  } catch {
    // never let the list file get in the way of loading the stories
    return 0
  }
}

function syncAll(): number {
  const rows = getDb().prepare('SELECT file_path FROM images WHERE favorite = 1').all() as {
    file_path: string
  }[]
  const dirs = new Set(rows.map((r) => dirname(r.file_path)).filter(isPanelDir))
  dirs.forEach(writeFavouritesFile)
  return dirs.size
}
