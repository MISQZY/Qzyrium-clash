import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '../utils/atomicWrite'
import { resolveSafeChildPath } from '../utils/safe-path'
import { logger } from '../utils/logger'
import type { CustomThemePack } from '@shared/theme'
import { isCustomThemeId, MAX_THEME_BYTES, validateThemePack } from '@shared/theme-validation'

export class ThemeStore {
  private readonly dir: string
  private skippedFiles: string[] = []
  private fileCache = new Map<string, { mtimeMs: number; size: number; pack: CustomThemePack | null }>()

  getSkippedFiles(): string[] { return [...this.skippedFiles] }

  constructor(userDataDir: string) {
    this.dir = join(userDataDir, 'themes')
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true })
  }

  private pathFor(id: string): string {
    if (!isCustomThemeId(id)) {
      throw new Error(`Invalid theme id: ${id}`)
    }
    return resolveSafeChildPath(this.dir, id, 'json')
  }

  private scanThemes(): CustomThemePack[] {
    this.skippedFiles = []
    if (!existsSync(this.dir)) {
      this.fileCache.clear()
      return []
    }
    const entries = readdirSync(this.dir).filter((f) => f.endsWith('.json'))
    const activeFiles = new Set(entries)
    for (const cachedFile of this.fileCache.keys()) {
      if (!activeFiles.has(cachedFile)) this.fileCache.delete(cachedFile)
    }
    const themes: CustomThemePack[] = []
    for (const f of entries) {
      try {
        const filePath = join(this.dir, f)
        const stat = statSync(filePath)
        const cached = this.fileCache.get(f)
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          if (cached.pack) themes.push(cached.pack)
          else this.skippedFiles.push(f)
          continue
        }
        if (stat.size > MAX_THEME_BYTES) throw new Error('Theme is too large')
        const pack: unknown = JSON.parse(readFileSync(filePath, 'utf-8'))
        validateThemePack(pack)
        if (f !== `${pack.id}.json`) throw new Error('Theme id does not match filename')
        this.fileCache.set(f, { mtimeMs: stat.mtimeMs, size: stat.size, pack })
        themes.push(pack)
      } catch {
        this.skippedFiles.push(f)
        logger.warn(`Skipped invalid custom theme: ${f}`)
        try {
          const stat = statSync(join(this.dir, f))
          this.fileCache.set(f, { mtimeMs: stat.mtimeMs, size: stat.size, pack: null })
        } catch {
          this.fileCache.delete(f)
        }
      }
    }
    return themes
  }

  listThemes(): CustomThemePack[] {
    return structuredClone(this.scanThemes())
  }

  saveTheme(theme: CustomThemePack): CustomThemePack[] {
    validateThemePack(theme)
    const existing = this.scanThemes()
    const collision = existing.find(pack => pack.id.toLowerCase() === theme.id.toLowerCase() && pack.id !== theme.id)
    if (collision) throw new Error('Theme id already exists with different casing')
    writeFileAtomic(this.pathFor(theme.id), JSON.stringify(theme, null, 2))
    this.fileCache.delete(`${theme.id}.json`)
    return structuredClone(this.scanThemes())
  }

  deleteTheme(id: string): CustomThemePack[] {
    const p = this.pathFor(id)
    if (existsSync(p)) rmSync(p)
    this.fileCache.delete(`${id}.json`)
    return structuredClone(this.scanThemes())
  }
}
