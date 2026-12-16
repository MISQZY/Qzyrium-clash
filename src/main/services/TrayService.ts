import type { NetworkModeController } from './NetworkModeController'
import { app, Menu, nativeImage, Tray, NativeImage, Notification, screen, type Rectangle } from 'electron'
import path from 'path'
import { platform } from 'node:process'
import { BaseService } from './BaseService'
import { KernelService } from './KernelService'
import { SysProxyService } from './SysProxyService'
import { WindowService } from './WindowService'
import { SettingService } from './SettingService'
import type { ProfileService } from './ProfileService'
import { nativeMessages } from '@shared/localization'
import { getRoutingType, getVpnStatus, type VpnStatus } from '@shared/vpn-status'
import { IPC_CHANNELS } from '@shared/ipc'
import { supportsTrayHoverWindow } from '@shared/tray-popup'
import { createTrayIcon } from '../utils/tray-icon'
import type { ProxyNode } from '@shared/mihomo'
import type { RoutingType, TrafficStats, TunnelMode } from '@shared/types'
import { formatBytes } from '@shared/format'
import { activateProfile } from '../utils/activate-profile'
import { logger } from '../utils/logger'
import { buildTrayContextMenu } from './TrayMenuBuilder'

export class TrayService implements BaseService {
  private tray: Tray | null = null
  private windowService: WindowService
  private kernelService: KernelService
  private sysProxyService: SysProxyService
  private statusIcons: Partial<Record<VpnStatus, NativeImage>> = {}
  private cachedProxies: Record<string, ProxyNode> = {}
  private isRefreshingProxies = false
  private traffic = { up: 0, down: 0, totalUp: 0, totalDown: 0 }
  private trayHoverTimer: ReturnType<typeof setTimeout> | null = null
  private lastTrayIconStatus: VpnStatus | null = null
  private lastTrayToolTip: string | null = null

  constructor(
    windowService: WindowService,
    kernelService: KernelService,
    sysProxyService: SysProxyService,
    private settingService: SettingService,
    private commands: NetworkModeController,
    private profileService?: ProfileService
  ) {
    this.windowService = windowService
    this.kernelService = kernelService
    this.sysProxyService = sysProxyService
  }

  async initialize(): Promise<void> {
    this.createTray()
    if (this.kernelService.getStatus() === 'running') {
      void this.refreshProxies().then(() => this.updateContextMenu())
    }
  }

  async dispose(): Promise<void> {
    this.clearTrayHoverTimer()
    this.windowService.hideTrayWindow?.()
    if (this.tray) {
      this.tray.destroy()
      this.tray = null
    }
    this.statusIcons = {}
    this.cachedProxies = {}
    this.traffic = { up: 0, down: 0, totalUp: 0, totalDown: 0 }
    this.lastTrafficSample = 0
    this.lastTrayIconStatus = null
    this.lastTrayToolTip = null
  }

  setProxySelection(group: string, proxy: string): void {
    if (this.cachedProxies[group]) {
      this.cachedProxies[group].now = proxy
    }
    this.updateContextMenu()
    this.windowService.broadcast?.(IPC_CHANNELS.EVENT_SETTINGS_CHANGED, null)
  }

  private lastToolTipUpdate = 0
  private lastTrafficSample = 0

  updateTraffic(stats: TrafficStats): void {
    if (!this.tray) return
    const now = Date.now()
    const upRate = Math.max(0, Number.isFinite(stats.up) ? stats.up : 0)
    const downRate = Math.max(0, Number.isFinite(stats.down) ? stats.down : 0)
    this.traffic.up = upRate
    this.traffic.down = downRate
    const deltaSec = this.lastTrafficSample > 0
      ? Math.max(0, Math.min(5, (now - this.lastTrafficSample) / 1000))
      : 1
    this.traffic.totalUp += Math.round(upRate * deltaSec)
    this.traffic.totalDown += Math.round(downRate * deltaSec)
    this.lastTrafficSample = now
    if (this.kernelService.getStatus() === 'running' && now - this.lastToolTipUpdate >= 5000) {
      this.lastToolTipUpdate = now
      this.updateToolTip()
    }
  }

  private isTrayWindowHoverEnabled(): boolean {
    return supportsTrayHoverWindow(platform) && this.settingService.getSettings().general?.trayHoverMode === 'window'
  }

  private clearTrayHoverTimer(): void {
    if (this.trayHoverTimer) {
      clearTimeout(this.trayHoverTimer)
      this.trayHoverTimer = null
    }
  }

  private isCursorInsideRect(point: { x: number; y: number }, rect: Rectangle, padding: number): boolean {
    if (rect.width <= 0 || rect.height <= 0) return false
    return (
      point.x >= rect.x - padding &&
      point.x <= rect.x + rect.width + padding &&
      point.y >= rect.y - padding &&
      point.y <= rect.y + rect.height + padding
    )
  }

  private trackTrayHover(trayBounds: Rectangle): void {
    this.trayHoverTimer = setTimeout(() => {
      this.trayHoverTimer = null
      const trayWin = this.windowService.getTrayWindow?.()
      if (!trayWin || trayWin.isDestroyed()) return
      const cursor = screen.getCursorScreenPoint()
      if (this.isTrayWindowHoverEnabled() && (this.isCursorInsideRect(cursor, trayBounds, 12) ||
          (trayWin.isVisible() && this.isCursorInsideRect(cursor, trayWin.getBounds(), 12)))) {
        this.trackTrayHover(trayBounds)
        return
      }
      this.windowService.hideTrayWindow?.()
    }, 200)
  }

  private setToolTipIfChanged(text: string): void {
    if (!this.tray || this.lastTrayToolTip === text) return
    this.lastTrayToolTip = text
    this.tray.setToolTip(text)
  }

  private updateToolTip(): void {
    if (!this.tray) return
    if (this.isTrayWindowHoverEnabled()) {
      this.setToolTipIfChanged('')
      return
    }
    const coreStatus = this.kernelService.getStatus()
    const settings = this.settingService.getSettings()
    const messages = nativeMessages(settings.general)
    const locale = settings.general?.language === 'ru' ? 'ru' : 'en'
    const routing = getRoutingType(settings.kernel.tun.enable, this.sysProxyService.getStatus().enabled)
    const status = getVpnStatus(coreStatus, routing, settings.kernel.mode)
    const statusMessage = messages[status === 'on' ? 'vpnOn' : status === 'off' ? 'vpnOff' : status]
    const profileLabel = this.profileService?.getActiveProfile()?.name
    const header = profileLabel
      ? `Qzyrium-clash — ${profileLabel}: ${statusMessage} (${messages[coreStatus]})`
      : `Qzyrium-clash: ${statusMessage} (${messages[coreStatus]})`

    if (coreStatus !== 'running') {
      this.setToolTipIfChanged(header)
      return
    }

    const rateUnit = locale === 'ru' ? '/с' : '/s'
    const downRate = `${formatBytes(this.traffic.down, locale)}${rateUnit}`
    const upRate = `${formatBytes(this.traffic.up, locale)}${rateUnit}`
    const downTotal = formatBytes(this.traffic.totalDown, locale)
    const upTotal = formatBytes(this.traffic.totalUp, locale)

    this.setToolTipIfChanged(
      `${header}\n↓ ${downTotal} (${downRate})   ↑ ${upTotal} (${upRate})`
    )
  }

  clearProxies(): void {
    this.cachedProxies = {}
    this.updateContextMenu()
  }

  async refreshProxies(retries = 2): Promise<void> {
    if (this.isRefreshingProxies) return
    if (typeof this.kernelService?.getProxies !== 'function') return
    if (this.kernelService.getStatus() !== 'running') {
      this.cachedProxies = {}
      return
    }
    this.isRefreshingProxies = true
    try {
      for (let i = 0; i < retries; i++) {
        try {
          const proxies = await this.kernelService.getProxies()
          if (proxies && Object.keys(proxies).length > 0) {
            this.cachedProxies = proxies
            break
          }
        } catch {
          if (i < retries - 1) {
            await new Promise((resolve) => setTimeout(resolve, 300))
          }
        }
      }
    } finally {
      this.isRefreshingProxies = false
    }
  }

  async setRoutingMode(mode: TunnelMode): Promise<void> {
    try {
      await this.commands.setRoutingMode(mode)
      if (this.kernelService.getStatus() === 'running') {
        await this.refreshProxies()
      }
      this.updateContextMenu()
    } catch (err) {
      logger.error(`Failed to set routing mode to ${mode}`, err)
    }
  }

  private async selectProfile(id: string): Promise<void> {
    if (!this.profileService) return
    try {
      await activateProfile(this.profileService, this.kernelService, id)
      if (this.kernelService.getStatus() === 'running') {
        await this.refreshProxies()
      }
    } catch (err) {
      logger.error(`Failed to activate profile ${id} from tray`, err)
    } finally {
      this.windowService.broadcast?.(IPC_CHANNELS.EVENT_SETTINGS_CHANGED, null)
      this.updateContextMenu()
    }
  }

  async setRoutingType(type: RoutingType): Promise<void> {
    try {
      if (type === 'tun') {
        if (typeof this.commands.setTunEnabled === 'function') {
          await this.commands.setTunEnabled(true)
        }
      } else if (type === 'sysproxy') {
        if (typeof this.commands.setSystemProxy === 'function') {
          await this.commands.setSystemProxy(true)
        }
      } else {
        const settings = this.settingService.getSettings()
        if (settings.kernel?.tun?.enable && typeof this.commands.setTunEnabled === 'function') {
          await this.commands.setTunEnabled(false)
        }
        if (typeof this.commands.setSystemProxy === 'function' && (this.sysProxyService.getStatus().enabled || settings.sysProxy?.enable)) {
          await this.commands.setSystemProxy(false)
        }
      }
    } catch (err) {
      logger.error(`Failed to set routing type to ${type}`, err)
      const settings = this.settingService.getSettings()
      const messages = nativeMessages(settings.general)
      if (type === 'tun' && typeof Notification?.isSupported === 'function' && Notification.isSupported()) {
        new Notification({
          title: 'Qzyrium Clash',
          body: messages.tunRequiresAdmin || (err instanceof Error ? err.message : String(err))
        }).show()
      }
    } finally {
      this.updateContextMenu()
    }
  }

  private createTray(): void {
    let icon: NativeImage
    const iconPath = path.join(app.getAppPath(), 'resources', 'icon.png')

    try {
      icon = nativeImage.createFromPath(iconPath)
      if (icon.isEmpty()) {
        icon = nativeImage.createEmpty()
      }
    } catch {
      icon = nativeImage.createEmpty()
    }

    for (const status of ['on', 'off', 'starting', 'error'] as const) {
      this.statusIcons[status] = createTrayIcon(icon, status)
    }
    this.tray = new Tray(this.statusIcons.off!)
    this.tray.setToolTip(this.isTrayWindowHoverEnabled() ? '' : 'Qzyrium-clash')

    this.tray.on('click', () => {
      this.windowService.hideTrayWindow?.()
      this.windowService.show()
    })
    this.tray.on('double-click', () => {
      this.windowService.hideTrayWindow?.()
      this.windowService.show()
    })
    this.tray.on('right-click', () => {
      this.windowService.hideTrayWindow?.()
    })
    this.tray.on('mouse-enter', () => {
      if (!this.isTrayWindowHoverEnabled() || this.trayHoverTimer !== null) return
      const cursor = screen.getCursorScreenPoint()
      const trayBounds = this.tray?.getBounds()
      const bounds = trayBounds?.width && trayBounds.height ? trayBounds : { ...cursor, width: 1, height: 1 }
      if (!this.isCursorInsideRect(cursor, bounds, 0)) return
      this.trackTrayHover(bounds)
      void this.windowService.showTrayWindow?.(bounds)
    })

    this.updateContextMenu()
  }

  updateContextMenu(): void {
    if (!this.tray) return

    const coreStatus = this.kernelService.getStatus()
    const sysProxyStatus = this.sysProxyService.getStatus()
    const settings = this.settingService.getSettings()
    const messages = nativeMessages(settings.general)
    const routing = getRoutingType(settings.kernel.tun.enable, sysProxyStatus.enabled)
    const status = getVpnStatus(coreStatus, routing, settings.kernel.mode)
    if (this.lastTrayIconStatus !== status) {
      this.lastTrayIconStatus = status
      this.tray.setImage(this.statusIcons[status]!)
    }

    if (coreStatus === 'running' && Object.keys(this.cachedProxies).length === 0 && !this.isRefreshingProxies) {
      void this.refreshProxies().then(() => {
        if (Object.keys(this.cachedProxies).length > 0) {
          this.updateContextMenu()
        }
      })
    } else if (coreStatus !== 'running' && Object.keys(this.cachedProxies).length > 0) {
      this.cachedProxies = {}
    }

    if (coreStatus !== 'running') {
      this.traffic = { up: 0, down: 0, totalUp: 0, totalDown: 0 }
    }
    if (!this.isTrayWindowHoverEnabled()) {
      this.clearTrayHoverTimer()
      this.windowService.hideTrayWindow?.()
    }
    this.updateToolTip()

    const template = buildTrayContextMenu({
      coreStatus,
      sysProxyStatus,
      settings,
      messages,
      cachedProxies: this.cachedProxies,
      profiles: this.profileService?.getProfiles() || [],
      activeProfileId: this.profileService?.getActiveProfile()?.id,
      isCoreOnly: this.windowService.isCoreOnlyMode(),
      actions: {
        onOpen: () => this.windowService.show(),
        onToggleCore: async () => {
          try {
            if (this.kernelService.getStatus() === 'running') {
              await this.kernelService.stop()
            } else {
              await this.kernelService.start()
            }
          } catch (err) {
            logger.error('Failed to toggle VPN core from tray', err)
          } finally {
            this.updateContextMenu()
          }
        },
        onSelectProfile: (id) => void this.selectProfile(id),
        onSetRoutingType: (type) => void this.setRoutingType(type),
        onSetRoutingMode: (mode) => void this.setRoutingMode(mode),
        onSelectProxy: async (groupName, nodeName) => {
          if (this.cachedProxies[groupName]?.now === nodeName) return
          try {
            if (typeof this.kernelService.selectProxy === 'function') {
              await this.kernelService.selectProxy(groupName, nodeName)
            }
            this.setProxySelection(groupName, nodeName)
          } catch (err) {
            logger.error(`Failed to select proxy ${nodeName} in group ${groupName}`, err)
          }
        },
        onToggleCoreOnly: () => this.windowService.setCoreOnlyMode(!this.windowService.isCoreOnlyMode()),
        onRestart: async () => {
          try {
            await this.kernelService.restart()
          } catch (err) {
            logger.error('Failed to restart VPN core from tray', err)
          } finally {
            this.updateContextMenu()
          }
        },
        onQuit: () => {
          this.windowService.setQuitting(true)
          app.quit()
        }
      }
    })

    const contextMenu = Menu.buildFromTemplate(template)
    this.tray.setContextMenu(contextMenu)
  }
}
