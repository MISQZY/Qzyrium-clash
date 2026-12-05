import { app, session } from 'electron'
import { autoUpdater } from 'electron-updater'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import yaml from 'yaml'
import { IPC_CHANNELS } from '@shared/ipc'
import { RELEASE_REPOSITORY, type AppUpdaterStatus, type WhatsNewPayload } from '@shared/updater'
import type { BaseService } from './BaseService'
import { logger } from '../utils/logger'
import { WhatsNewLoader } from '../core/WhatsNewLoader'

const UPDATE_CHECK_RETRY_DELAYS = [2000, 4000]
const TRANSIENT_UPDATE_CHECK_ERROR = /\bERR_(?:NETWORK_CHANGED|CONNECTION_ABORTED)\b/

function hasTrustedWindowsUpdatePublisher(): boolean {
  try {
    const config = yaml.parse(readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8'))
    const publishers: unknown[] = Array.isArray(config?.publisherName) ? config.publisherName : [config?.publisherName]
    return publishers.length > 0 && publishers.every(name => typeof name === 'string' && name.trim().length > 0)
  } catch {
    return false
  }
}

export interface UpdateProxyProvider {
  isCoreRunning: () => boolean
  startIdleCore: () => Promise<void>
  getMixedPort: () => Promise<number>
}

export class UpdateService implements BaseService {
  private status: AppUpdaterStatus = { state: 'idle' }
  private checking: Promise<AppUpdaterStatus> | null = null
  private downloading: Promise<void> | null = null
  private whatsNew: Promise<WhatsNewPayload | null> = Promise.resolve(null)
  private listeners: Array<() => void> = []
  private installing = false
  public isQuittingForUpdate = false
  private checkInProgress = false
  private lifetime = new AbortController()

  constructor(
    private broadcast: (channel: string, payload: unknown) => void,
    private prepareInstall: () => Promise<void>,
    private autoCheckEnabled: () => boolean = () => true,
    private recoverInstall: () => Promise<void> = async () => {},
    private proxyFallback?: UpdateProxyProvider
  ) {}

  private whatsNewLoader = new WhatsNewLoader({
    ensureProxy: async (allowIdle) => {
      if (!this.proxyFallback || (!this.proxyFallback.isCoreRunning() && !allowIdle)) {
        throw new Error('Proxy fallback unavailable')
      }
      if (!this.proxyFallback.isCoreRunning()) {
        await this.proxyFallback.startIdleCore()
      }
      const port = await this.proxyFallback.getMixedPort()
      await this.applyProxy(port)
    },
    clearProxyIfIdle: async () => {
      if (!this.checkInProgress && !this.downloading) {
        await this.clearProxy()
      }
    },
    hasProxyApplied: () => this.proxyApplied
  })

  async initialize(): Promise<void> {
    this.whatsNew = this.whatsNewLoader.loadStartupWhatsNew()
    // NSIS needs installation metadata. Portable executables and dev runs cannot update in place.
    const isSupportedPlatform = process.platform === 'win32' || (process.platform === 'linux' && !!process.env.APPIMAGE)
    if (!app.isPackaged || !isSupportedPlatform || process.env.PORTABLE_EXECUTABLE_DIR ||
      (process.platform === 'win32' && !hasTrustedWindowsUpdatePublisher())) {
      this.setStatus({ state: 'unsupported' })
      return
    }
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false
    autoUpdater.setFeedURL({ provider: 'github', ...RELEASE_REPOSITORY })
    this.listen('checking-for-update', () => this.setStatus({ state: 'checking' }))
    this.listen('update-not-available', () => {
      this.setStatus({ state: 'not-available' })
      void this.clearProxy()
    })
    this.listen('update-available', (info: { version: string }) => this.setStatus({ state: 'available', version: info.version }))
    this.listen('download-progress', (progress: { percent: number }) => this.setStatus({ state: 'downloading', percent: Math.min(100, Math.max(0, Math.round(progress.percent))) }))
    this.listen('update-downloaded', (info: { version: string }) => {
      if (this.installing) return
      this.installing = true
      this.setStatus({ state: 'downloaded', version: info.version })
      void this.clearProxy()
      // Cleanup finishes before the installer starts replacing files or relaunching the app.
      void this.prepareInstall().then(() => {
        this.isQuittingForUpdate = true
        if (typeof app?.releaseSingleInstanceLock === 'function') {
          app.releaseSingleInstanceLock()
        }
        autoUpdater.quitAndInstall(true, true)
      }).catch((error) => this.fail(error))
    })
    this.listen('before-quit-for-update' as any, () => {
      this.isQuittingForUpdate = true
      if (typeof app?.releaseSingleInstanceLock === 'function') {
        app.releaseSingleInstanceLock()
      }
    })
    // Check failures also reject checkForUpdates(); handle them once in the retry loop.
    this.listen('error', (error: Error) => { if (!this.checkInProgress) this.fail(error) })
    if (this.autoCheckEnabled()) void this.checkUpdates(false)
  }

  private listen(event: Parameters<typeof autoUpdater.on>[0], listener: Parameters<typeof autoUpdater.on>[1]): void {
    autoUpdater.on(event, listener)
    this.listeners.push(() => autoUpdater.removeListener(event, listener))
  }

  private setStatus(status: AppUpdaterStatus): void {
    this.status = status
    this.broadcast(IPC_CHANNELS.EVENT_UPDATER_STATUS, status)
  }

  private fail(error: unknown): void {
    logger.error('Application update failed', error)
    this.setStatus({ state: 'error', message: error instanceof Error ? error.message : String(error) })
    void this.clearProxy()
    if (this.installing) {
      this.installing = false
      this.isQuittingForUpdate = false
      void this.recoverInstall().catch((recoveryError) => logger.error('Unable to restore session after failed installation', recoveryError))
    }
  }

  getStatus(): AppUpdaterStatus { return this.status }
  private cachedCurrentNotes: Promise<WhatsNewPayload | null> | null = null

  async getWhatsNew(force = false): Promise<WhatsNewPayload | null> {
    const startup = await this.whatsNew
    if (startup) return startup
    const retried = await this.whatsNewLoader.retryPendingStartupWhatsNew()
    if (retried) {
      this.whatsNew = Promise.resolve(retried)
      return retried
    }
    if (force) {
      if (!this.cachedCurrentNotes) {
        this.cachedCurrentNotes = this.whatsNewLoader.fetchCurrentNotes().then((result) => {
          if (!result) this.cachedCurrentNotes = null
          return result
        }).catch((err) => {
          this.cachedCurrentNotes = null
          throw err
        })
      }
      return this.cachedCurrentNotes
    }
    return null
  }

  private proxyApplied = false

  private async clearProxy(): Promise<void> {
    if (!this.proxyApplied) return
    this.proxyApplied = false
    try {
      const updaterSession = (autoUpdater as unknown as { netSession?: { setProxy?: (opts: { mode: string }) => Promise<void> } }).netSession
      if (updaterSession?.setProxy) {
        await updaterSession.setProxy({ mode: 'system' })
      }
      if (typeof session !== 'undefined' && session?.defaultSession?.setProxy) {
        await session.defaultSession.setProxy({ mode: 'system' })
      }
    } catch (err) {
      logger.warn(`Could not clear update proxy rules: ${String(err)}`)
    }
  }

  private async applyProxy(port: number): Promise<void> {
    this.proxyApplied = true
    const proxyRules = `http=127.0.0.1:${port};https=127.0.0.1:${port}`
    try {
      const updaterSession = (autoUpdater as unknown as { netSession?: { setProxy?: (opts: { proxyRules: string }) => Promise<void> } }).netSession
      if (updaterSession?.setProxy) {
        await updaterSession.setProxy({ proxyRules })
      }
      if (typeof session !== 'undefined' && session?.defaultSession?.setProxy) {
        await session.defaultSession.setProxy({ proxyRules })
      }
    } catch (err) {
      logger.warn(`Could not set update proxy rules: ${String(err)}`)
    }
  }

  checkUpdates(allowIdle = false): Promise<AppUpdaterStatus> {
    if (this.lifetime.signal.aborted) return Promise.resolve(this.status)
    if (this.checking) return this.checking
    if (this.downloading || ['unsupported', 'available', 'downloading', 'downloaded'].includes(this.status.state)) return Promise.resolve(this.status)
    this.checkInProgress = true
    this.checking = (async () => {
      let triedProxy = false
      let retries = 0
      while (!this.lifetime.signal.aborted) {
        try {
          await autoUpdater.checkForUpdates()
          break
        } catch (error) {
          if (this.lifetime.signal.aborted) break
          if (!triedProxy && this.proxyFallback && (this.proxyFallback.isCoreRunning() || allowIdle)) {
            triedProxy = true
            try {
              if (!this.proxyFallback.isCoreRunning()) {
                await this.proxyFallback.startIdleCore()
              }
              const port = await this.proxyFallback.getMixedPort()
              await this.applyProxy(port)
              logger.info(`Update check falling back to proxy on port ${port}`)
              continue
            } catch (proxyError) {
              logger.warn(`Proxy fallback before update check failed: ${String(proxyError)}`)
            }
          }
          // Route changes, including a switch to the proxy, can abort a request.
          const retryDelay = UPDATE_CHECK_RETRY_DELAYS[retries]
          if (retryDelay === undefined || !(error instanceof Error) || !TRANSIENT_UPDATE_CHECK_ERROR.test(error.message)) {
            this.fail(error)
            break
          }
          retries++
          logger.warn('Connection interrupted during update check; retrying after routes settle')
          try { await delay(retryDelay, undefined, { signal: this.lifetime.signal }) } catch { break }
        }
      }
      return this.status
    })().finally(() => { this.checking = null; this.checkInProgress = false })
    return this.checking
  }

  downloadUpdate(): Promise<void> {
    if (this.downloading) return this.downloading
    if (this.status.state !== 'available') return Promise.resolve()
    this.setStatus({ state: 'downloading', percent: 0 })
    this.downloading = (async () => {
      try {
        await autoUpdater.downloadUpdate()
      } catch (error) {
        if (this.proxyFallback) {
          try {
            if (!this.proxyFallback.isCoreRunning()) {
              await this.proxyFallback.startIdleCore()
            }
            const port = await this.proxyFallback.getMixedPort()
            await this.applyProxy(port)
            logger.info(`Retrying update download via proxy on port ${port}`)
            await autoUpdater.downloadUpdate()
            return
          } catch (proxyError) {
            logger.warn(`Proxy update download retry failed: ${String(proxyError)}`)
          }
        }
        this.fail(error)
      } finally {
        this.downloading = null
      }
    })()
    return this.downloading
  }

  async dispose(): Promise<void> {
    this.lifetime.abort()
    for (const remove of this.listeners) remove()
    this.listeners = []
    this.cachedCurrentNotes = null
    await this.clearProxy()
  }
}
