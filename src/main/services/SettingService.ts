import fs from 'fs'
import { AppConfig } from '@shared/app-config'
import { mergeSettings } from '@shared/settings-config'
import { createInitialSettings, restoreSettings } from '../core/SettingsFactory'
import { getAppPaths } from '../utils/paths'
import { logger } from '../utils/logger'
import { BaseService } from './BaseService'
import { writeFileAtomicAsync } from '../utils/atomicWrite'

export class SettingService implements BaseService {
  private config: AppConfig = createInitialSettings()
  private settingsPath: string
  private pendingSave: Promise<void> = Promise.resolve()
  private primaryCorruptOnDisk = false

  constructor() {
    const paths = getAppPaths()
    this.settingsPath = paths.settingsFilePath
  }

  private async quarantineCorruptPrimary(): Promise<void> {
    if (!this.primaryCorruptOnDisk) return
    try {
      await fs.promises.rename(this.settingsPath, `${this.settingsPath}.corrupt.${Date.now()}`)
      this.primaryCorruptOnDisk = false
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.primaryCorruptOnDisk = false
      }
    }
  }

  async initialize(): Promise<void> {
    this.primaryCorruptOnDisk = false
    try {
      const raw = await fs.promises.readFile(this.settingsPath, 'utf-8')
      const parsed = JSON.parse(raw)
      this.config = restoreSettings(parsed, this.config)
      logger.info('Loaded application settings from disk')
    } catch (err) {
      const isMissing = (err as NodeJS.ErrnoException).code === 'ENOENT'
      try {
        const bak = await fs.promises.readFile(`${this.settingsPath}.bak`, 'utf-8')
        const parsedBak = JSON.parse(bak)
        this.config = restoreSettings(parsedBak, createInitialSettings())
        try {
          await writeFileAtomicAsync(this.settingsPath, JSON.stringify(this.config, null, 2), 'utf-8', false)
        } catch (error) {
          this.primaryCorruptOnDisk = !isMissing
          logger.error('Failed to restore primary settings file', error)
        }
        logger.warn('Recovered application settings from backup file (.bak)')
      } catch {
        this.config = createInitialSettings()
        if (isMissing) {
          await this.save()
          logger.info('Created initial application settings')
        } else {
          this.primaryCorruptOnDisk = true
          logger.error('Failed to load settings file, preserving corrupt file on disk and using defaults', err)
        }
      }
    }
    logger.configureSettings(this.config.general)
  }

  async dispose(): Promise<void> {
    // Only wait for in-flight saves; never overwrite disk or clobber .bak with
    // defaults if the primary file failed to load or nothing changed.
    await this.pendingSave
  }

  getSettings(): AppConfig {
    return structuredClone(this.config)
  }

  updateSettings(patch: Partial<AppConfig>): Promise<AppConfig> {
    const snapshot = structuredClone(patch)
    const update = this.pendingSave.then(() => this.applyUpdate(snapshot))
    this.pendingSave = update.then(() => {}, (err) => logger.error('Failed to save settings file', err))
    return update
  }

  private async applyUpdate(patch: Partial<AppConfig>): Promise<AppConfig> {
    const next = mergeSettings(this.config, patch)
    const shouldBackup = !this.primaryCorruptOnDisk
    if (this.primaryCorruptOnDisk) await this.quarantineCorruptPrimary()
    await writeFileAtomicAsync(this.settingsPath, JSON.stringify(next, null, 2), 'utf-8', shouldBackup)
    this.primaryCorruptOnDisk = false
    this.config = next
    logger.configureSettings(next.general)
    return this.getSettings()
  }

  private save(): Promise<void> {
    const save = this.pendingSave.then(async () => {
      const shouldBackup = !this.primaryCorruptOnDisk
      if (this.primaryCorruptOnDisk) await this.quarantineCorruptPrimary()
      await writeFileAtomicAsync(this.settingsPath, JSON.stringify(this.config, null, 2), 'utf-8', shouldBackup)
      this.primaryCorruptOnDisk = false
    })
    this.pendingSave = save.catch((err) => logger.error('Failed to save settings file', err))
    return save
  }
}
