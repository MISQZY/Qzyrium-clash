import { app, BrowserWindow, nativeTheme, screen, shell, type Rectangle, type WebContents } from 'electron'
import path from 'path'
import { pathToFileURL } from 'url'
import { getAppPaths } from '../utils/paths'
import { logger } from '../utils/logger'
import { BaseService } from './BaseService'
import { SettingService } from './SettingService'
import { IPC_CHANNELS } from '@shared/ipc'
import type { ThemeStore } from './ThemeStore'
import { bootAppearance } from '@shared/appearance'
import { watchWindowScale } from '../utils/window-scale'
import { trimProcessMemory } from '../utils/memory'
import { ProfileImportQueue } from '../utils/profile-import-queue'
import { LogBatcher } from '../utils/log-batcher'
import { WindowAutoReleaseScheduler } from '../utils/window-auto-release'
import { attachWindowSecurityGuards } from '../utils/window-security'
import { getTrayPopupBounds, trayPopupShape } from '../utils/tray-popup-position'
import type { LogEntry } from '@shared/types'

const getTrayEntryPath = () => path.resolve(__dirname, '../renderer/tray.html')

export class WindowService implements BaseService {
  private logBatcher = new LogBatcher(entries => this.send(IPC_CHANNELS.EVENT_LOG, entries))
  private imports = new ProfileImportQueue(request => this.broadcast(IPC_CHANNELS.EVENT_IMPORT_PROFILE, request))

  queueProfileImport(rawUrl: string): void {
    // Create/reveal the window before allowing the queue to deliver.
    this.show()
    this.imports.add(rawUrl)
  }

  importRendererReady(): void { this.imports.rendererReady() }
  completeProfileImport(id: string): void { this.imports.complete(id) }

  getRendererUrl(): string {
    return !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? process.env.ELECTRON_RENDERER_URL
      : pathToFileURL(path.join(__dirname, '../renderer/index.html')).href
  }

  private mainWindow: BrowserWindow | null = null
  private trayWindow: BrowserWindow | null = null
  private trayWindowReady = false
  private trayContentReady = false
  private trayWindowPendingBounds: Rectangle | null = null
  private settingService: SettingService
  private isQuitting = false
  private startHidden = false
  private ready = false
  private coreOnly = false
  private reloadTimer: ReturnType<typeof setTimeout> | null = null
  private crashReloadTimestamps: number[] = []
  private modeChanged?: () => void
  private startupVisible?: boolean
  private visibilityHandler?: (visible: boolean) => void
  private autoRelease = new WindowAutoReleaseScheduler({
    isEnabled: () => !!this.settingService.getSettings().general.autoReleaseWindow,
    getMinutes: () => this.settingService.getSettings().general.autoReleaseWindowMinutes ?? 5,
    getWindow: () => this.mainWindow,
    isReady: () => this.ready,
    isQuitting: () => this.isQuitting,
    isCoreOnly: () => this.coreOnly,
    onRelease: () => this.setCoreOnlyMode(true),
    now: () => Date.now(),
    setTimer: ((cb: () => void, ms: number) => setTimeout(cb, ms)) as typeof setTimeout,
    clearTimer: (timer => clearTimeout(timer)) as typeof clearTimeout
  })

  private cancelAutoRelease(reset = true): void {
    this.autoRelease.cancel(reset)
  }

  refreshAutoReleasePolicy = (retryDelay = 0): void => {
    this.autoRelease.refresh(retryDelay)
  }

  constructor(settingService: SettingService, private themeStore?: ThemeStore) {
    this.settingService = settingService
  }

  setVisibilityHandler(handler: (visible: boolean) => void): void {
    this.visibilityHandler = handler
  }

  setModeChangedHandler(handler: () => void): void { this.modeChanged = handler }

  isCoreOnlyMode(): boolean { return this.coreOnly }

  setStartupVisibility(visible: boolean): void { this.startupVisible = visible }

  setCoreOnlyMode(enabled: boolean): void {
    if (this.isQuitting || this.coreOnly === enabled) return
    this.cancelAutoRelease()
    this.coreOnly = enabled
    if (enabled) {
      this.logBatcher.clear()
      this.imports.resetRenderer()
      this.ready = false
      this.visibilityHandler?.(false)
      const window = this.mainWindow
      this.mainWindow = null
      // Destroy the renderer, bypassing the normal close-to-tray behavior.
      window?.destroy()
      setTimeout(() => {
        void trimProcessMemory()
      }, 500)
    } else {
      this.show()
    }
    this.modeChanged?.()
  }

  async initialize(): Promise<void> {
    nativeTheme.on('updated', this.updateTheme)
    if (this.coreOnly) return
    const isSilentArg = process.argv.includes('--silent') || process.argv.includes('-s')
    this.startHidden = this.startupVisible === undefined
      ? (isSilentArg || !!this.settingService.getSettings().general.silentStart)
      : !this.startupVisible
    await this.createWindow()
    if (this.startHidden) {
      this.visibilityHandler?.(false)
    }
  }

  async dispose(): Promise<void> {
    this.cancelAutoRelease()
    this.logBatcher.clear()
    nativeTheme.removeListener('updated', this.updateTheme)
    this.isQuitting = true
    this.destroyTrayWindow()
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.close()
    }
  }

  setQuitting(val: boolean): void {
    this.isQuitting = val
    if (val) this.cancelAutoRelease()
  }

  getMainWindow(): BrowserWindow | null {
    return this.mainWindow
  }

  getTrayWindow(): BrowserWindow | null {
    return this.trayWindow
  }

  updateTheme = (): void => {
    const { theme: preference, language } = this.settingService.getSettings().general
    const appearance = bootAppearance(preference, language, this.themeStore?.listThemes() ?? [], nativeTheme.shouldUseDarkColors)
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.setBackgroundColor(appearance.backgroundColor)
      if (process.platform === 'win32') {
        this.mainWindow.setTitleBarOverlay({ color: '#00000000', symbolColor: appearance.theme.titleBarOverlay.symbolColor, height: 36 })
      }
    }
    if (process.platform === 'win32' && this.trayWindow && !this.trayWindow.isDestroyed()) {
      this.trayWindow.setBackgroundColor(appearance.backgroundColor)
    }
  }

  setTitleBarOverlay = (overlay: { color?: string; symbolColor?: string }): void => {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return
    if (process.platform === 'win32') {
      this.mainWindow.setTitleBarOverlay({
        color: '#00000000',
        symbolColor: overlay.symbolColor ?? '#b4b9b7',
        height: 36
      })
    }
  }

  private isMainWindowVisible(): boolean {
    return Boolean(this.mainWindow && !this.mainWindow.isDestroyed() && this.mainWindow.isVisible() && !this.mainWindow.isMinimized())
  }

  syncLogHistory(sender: WebContents, clearSource?: 'app' | 'mihomo'): void {
    if (this.mainWindow?.webContents !== sender) return
    if (clearSource) logger.clearHistory(clearSource)
    // The snapshot includes everything in the pending IPC batch. Send it on the
    // same channel so live batches arrive after the replacement in order.
    this.logBatcher.clear()
    sender.send(IPC_CHANNELS.EVENT_LOG, logger.getHistory(), true)
  }

  broadcast(channel: string, data: unknown): void {
    if (channel === IPC_CHANNELS.EVENT_LOG) {
      if (this.mainWindow && !this.mainWindow.isDestroyed()) this.logBatcher.push(data as LogEntry)
      return
    }
    this.send(channel, data)
  }

  private send(channel: string, data: unknown): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed() && (channel !== IPC_CHANNELS.EVENT_TRAFFIC || this.isMainWindowVisible())) {
      this.mainWindow.webContents.send(channel, data)
    }
    if (
      this.trayWindow &&
      !this.trayWindow.isDestroyed() &&
      (channel !== IPC_CHANNELS.EVENT_TRAFFIC || this.trayWindow.isVisible())
    ) {
      this.trayWindow.webContents.send(channel, data)
    }
  }

  async createWindow(): Promise<BrowserWindow> {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      return this.mainWindow
    }
    const existing = typeof BrowserWindow?.getAllWindows === 'function'
      ? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w !== this.trayWindow)
      : null
    if (existing) {
      this.mainWindow = existing
      this.logBatcher.setPaused(!this.isMainWindowVisible())
      return existing
    }

    this.cancelAutoRelease()
    this.logBatcher.clear()
    this.logBatcher.setPaused(true)
    this.imports.resetRenderer()
    this.ready = false
    const { theme, language } = this.settingService.getSettings().general
    const appearance = bootAppearance(theme, language, this.themeStore?.listThemes() ?? [], nativeTheme.shouldUseDarkColors)

    const titleBarOverlay = process.platform === 'win32'
      ? { color: '#00000000', symbolColor: appearance.theme.titleBarOverlay.symbolColor, height: 36 }
      : undefined

    this.mainWindow = new BrowserWindow({
      title: 'Qzyrium-clash',
      icon: path.join(app.getAppPath(), 'resources', 'icon.png'),
      width: 1040,
      height: 720,
      minWidth: 840,
      minHeight: 620,
      show: false,
      center: true,
      titleBarStyle: 'hidden',
      titleBarOverlay,
      autoHideMenuBar: true,
      backgroundColor: appearance.backgroundColor,
      webPreferences: {
        additionalArguments: [`--qzyrium-appearance=${encodeURIComponent(JSON.stringify(appearance))}`],
        spellcheck: false,
        preload: path.join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    })

    watchWindowScale(this.mainWindow)
    this.mainWindow.webContents.on('did-start-loading', () => this.imports.resetRenderer())
    attachWindowSecurityGuards(this.mainWindow, path.resolve(__dirname, '../renderer/index.html'))

    this.updateTheme()

    this.mainWindow.on('ready-to-show', () => {
      logger.info('Main window ready-to-show event fired')
      this.ready = true
      if (this.startHidden) { this.refreshAutoReleasePolicy(); return }
      this.show()
    })

    this.mainWindow.webContents.on('did-finish-load', () => {
      logger.info('Main window did-finish-load event fired')
    })

    this.mainWindow.webContents.on('console-message', (event) => {
      logger.info(`[Renderer Console] [${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})`)
    })

    this.mainWindow.webContents.on('render-process-gone', (_, details) => {
      logger.error(`Renderer process gone: ${details.reason} (exitCode: ${details.exitCode})`)
      if (details.reason !== 'clean-exit') {
        const now = Date.now()
        this.crashReloadTimestamps = this.crashReloadTimestamps.filter(ts => now - ts < 30_000)
        if (this.crashReloadTimestamps.length >= 3) {
          logger.error('Renderer crashed repeatedly within 30s; halting automatic reload loop')
          return
        }
        this.crashReloadTimestamps.push(now)
        if (this.reloadTimer) clearTimeout(this.reloadTimer)
        this.reloadTimer = setTimeout(() => {
          this.reloadTimer = null
          if (this.mainWindow && !this.mainWindow.isDestroyed()) this.mainWindow.reload()
        }, 300)
      }
    })

    this.mainWindow.webContents.on('did-fail-load', (_, errorCode, errorDescription, validatedURL) => {
      logger.error(`Main window did-fail-load: ${errorCode} ${errorDescription} (${validatedURL})`)
      if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
        if (this.reloadTimer) clearTimeout(this.reloadTimer)
        this.reloadTimer = setTimeout(() => {
          this.reloadTimer = null
          if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            void this.mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL!).catch(err => logger.error('Failed to reload dev URL', err))
          }
        }, 500)
      }
    })

    this.mainWindow.on('closed', () => {
      if (this.reloadTimer) {
        clearTimeout(this.reloadTimer)
        this.reloadTimer = null
      }
      this.logBatcher.clear()
      this.ready = false
      this.mainWindow = null
    })

    this.mainWindow.on('close', (e) => {
      if (this.isQuitting) return
      e.preventDefault()
      this.close()
    })

    this.mainWindow.on('hide', () => {
      this.logBatcher.setPaused(true)
      this.broadcast(IPC_CHANNELS.EVENT_WINDOW_VISIBILITY, false)
      this.visibilityHandler?.(false)
      this.refreshAutoReleasePolicy()
      void trimProcessMemory()
    })

    this.mainWindow.on('show', () => {
      this.cancelAutoRelease()
      this.broadcast(IPC_CHANNELS.EVENT_WINDOW_VISIBILITY, true)
      this.logBatcher.setPaused(!this.isMainWindowVisible())
      this.visibilityHandler?.(true)
    })

    this.mainWindow.on('minimize', () => {
      this.logBatcher.setPaused(true)
      this.broadcast(IPC_CHANNELS.EVENT_WINDOW_VISIBILITY, false)
      this.visibilityHandler?.(false)
    })

    this.mainWindow.on('restore', () => {
      this.broadcast(IPC_CHANNELS.EVENT_WINDOW_VISIBILITY, true)
      this.logBatcher.setPaused(!this.isMainWindowVisible())
      this.visibilityHandler?.(true)
    })

    this.mainWindow.webContents.setWindowOpenHandler((details) => {
      try {
        const parsed = new URL(details.url)
        if (parsed.protocol === 'https:') {
          void shell.openExternal(details.url).catch(err => logger.warn(`Failed to open external URL: ${String(err)}`))
        } else {
          logger.warn(`Blocked opening non-HTTPS external URL scheme: ${parsed.protocol}`)
        }
      } catch {
        logger.warn(`Blocked invalid external URL: ${details.url}`)
      }
      return { action: 'deny' }
    })

    logger.info(`Loading renderer: ELECTRON_RENDERER_URL=${process.env.ELECTRON_RENDERER_URL}`)
    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
      void Promise.resolve(this.mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)).catch(err => logger.error('Failed to load renderer dev URL', err))
    } else {
      void Promise.resolve(this.mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))).catch(err => logger.error('Failed to load renderer index.html', err))
    }

    return this.mainWindow
  }

  minimize(): void {
    this.mainWindow?.minimize()
  }

  maximize(): void {
    if (this.mainWindow?.isMaximized()) {
      this.mainWindow.unmaximize()
    } else {
      this.mainWindow?.maximize()
    }
  }

  close(): void {
    const settings = this.settingService.getSettings()
    const action = settings.general.closeAction ?? (settings.general.minimizeToTray ? 'tray' : 'quit')
    if (action === 'tray') {
      this.mainWindow?.hide()
    } else if (action === 'core-only') {
      setImmediate(() => this.setCoreOnlyMode(true))
    } else {
      app.quit()
    }
  }

  show(): void {
    if (this.isQuitting) return
    this.cancelAutoRelease()
    if (this.coreOnly) {
      this.coreOnly = false
      this.modeChanged?.()
    }
    this.startHidden = false
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      void this.createWindow()
      return
    }
    if (!this.ready) return
    if (this.mainWindow.isMinimized()) this.mainWindow.restore()
    // Reveal before activation: a notification-area click during silent startup
    // can leave the first activating Show suppressed by the native popup loop.
    this.mainWindow.showInactive()
    this.mainWindow.focus()
  }

  getTrayWindowUrl(): string {
    return !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? new URL('tray.html', process.env.ELECTRON_RENDERER_URL).href
      : pathToFileURL(getTrayEntryPath()).href
  }

  private getTrayWindowBounds(trayBounds: Rectangle): Rectangle {
    const display = trayBounds.width > 0 && trayBounds.height > 0
      ? screen.getDisplayMatching(trayBounds)
      : screen.getPrimaryDisplay()
    return getTrayPopupBounds(trayBounds, display.workArea)
  }

  private revealTrayWindow(): void {
    const trayBounds = this.trayWindowPendingBounds
    const win = this.trayWindow
    if (!trayBounds || !win || win.isDestroyed() || this.isQuitting ||
        !this.trayWindowReady || !this.trayContentReady) return
    this.trayWindowPendingBounds = null
    const bounds = this.getTrayWindowBounds(trayBounds)
    const current = win.getBounds()
    if (current.x !== bounds.x || current.y !== bounds.y ||
        current.width !== bounds.width || current.height !== bounds.height) {
      win.setBounds(bounds)
    }
    win.setAlwaysOnTop(true, 'pop-up-menu')
    if (!win.isVisible()) {
      win.webContents.setBackgroundThrottling(false)
      win.showInactive()
    }
    win.moveTop()
  }

  trayRendererReady(sender: WebContents): void {
    if (sender !== this.trayWindow?.webContents) return
    this.trayContentReady = true
    this.revealTrayWindow()
    if (this.trayWindow && !this.trayWindow.isDestroyed() && !this.trayWindow.isVisible()) {
      this.trayWindow.webContents.setBackgroundThrottling(true)
    }
  }

  async showTrayWindow(trayBounds: Rectangle): Promise<void> {
    if (this.isQuitting) return
    this.trayWindowPendingBounds = trayBounds

    if (this.trayWindow && !this.trayWindow.isDestroyed()) {
      this.revealTrayWindow()
      return
    }

    const { theme, language } = this.settingService.getSettings().general
    const appearance = bootAppearance(theme, language, this.themeStore?.listThemes() ?? [], nativeTheme.shouldUseDarkColors)
    this.trayWindowReady = false
    this.trayContentReady = false

    const win = this.trayWindow = new BrowserWindow({
      title: 'Qzyrium-clash',
      ...this.getTrayWindowBounds(trayBounds),
      show: false,
      frame: false,
      thickFrame: false, // Disable the Windows entrance animation for this fixed-size popup.
      transparent: process.platform !== 'win32',
      backgroundColor: process.platform === 'win32' ? appearance.backgroundColor : undefined,
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      autoHideMenuBar: true,
      webPreferences: {
        backgroundThrottling: false,
        additionalArguments: [`--qzyrium-appearance=${encodeURIComponent(JSON.stringify(appearance))}`],
        spellcheck: false,
        preload: path.join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    })

    if (process.platform === 'win32' || process.platform === 'linux') {
      const applyShape = () => win.setShape(trayPopupShape(win.getBounds()))
      applyShape()
      win.on('resize', applyShape)
      win.on('move', applyShape)
    }
    watchWindowScale(win)
    attachWindowSecurityGuards(win, getTrayEntryPath())

    win.once('ready-to-show', () => {
      this.trayWindowReady = true
      this.revealTrayWindow()
    })

    win.on('closed', () => {
      this.trayWindow = null
      this.trayWindowReady = false
      this.trayContentReady = false
      this.trayWindowPendingBounds = null
    })

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

    try {
      if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
        await win.loadURL(this.getTrayWindowUrl())
      } else {
        await win.loadFile(getTrayEntryPath())
      }
    } catch (error) {
      if (!win.isDestroyed()) {
        logger.error('Failed to load tray window', error)
        win.destroy()
      }
    }
  }

  hideTrayWindow(): void {
    this.trayWindowPendingBounds = null
    if (this.trayWindow && !this.trayWindow.isDestroyed() && this.trayWindow.isVisible()) {
      this.trayWindow.hide()
      this.trayWindow.webContents.setBackgroundThrottling(true)
    }
  }

  destroyTrayWindow(): void {
    this.hideTrayWindow()
    if (this.trayWindow && !this.trayWindow.isDestroyed()) {
      this.trayWindow.destroy()
    }
    this.trayWindow = null
  }

  async openFolder(target: 'logs' | 'appLogs' | 'connectionLogs' | 'data' | 'profiles'): Promise<void> {
    const paths = getAppPaths()
    let folder = paths.userData
    if (target === 'logs') folder = paths.logsDir
    if (target === 'appLogs') folder = path.join(paths.logsDir, 'app')
    if (target === 'connectionLogs') folder = path.join(paths.logsDir, 'connections')
    if (target === 'profiles') folder = paths.profilesDir
    const error = await shell.openPath(folder)
    if (error) throw new Error(error)
  }
}
