import yaml from 'yaml'
import { IPC_CHANNELS } from '@shared/ipc'
import {
  type MihomoRule,
  type ProviderKind,
  type ProviderSummary,
  type ProxyGroup,
  type ProxyNode,
  isProxyGroup
} from '@shared/mihomo'
import type { AppConfig } from '@shared/app-config'
import { mergeSettings } from '@shared/settings-config'
import { resolveEffectiveCore, type EffectiveCoreValues, type ConfigPreview } from '@shared/effective-core'
import { parseProfileConfig } from '@shared/profile-config'
import { offlineRules, summarizeRules } from '@shared/rules'
import type { ProfileService } from '../services/ProfileService'
import type { SettingService } from '../services/SettingService'
import { logger } from '../utils/logger'
import { getAppPaths } from '../utils/paths'
import { offlineProxies } from '../utils/offline-proxies'
import type { MihomoApiClient } from './MihomoApiClient'
import { MihomoConfigFactory } from './MihomoConfigFactory'

export interface KernelProxyHost {
  getApiClient: () => MihomoApiClient
  getSettingService: () => SettingService
  getProfileService: () => ProfileService
  isProcessRunning: () => boolean
  startIdleCore: () => Promise<void>
  enqueueLifecycle: (task: () => Promise<void>) => Promise<void>
  invalidateGlobe: () => void
  broadcast: (channel: string, data: unknown) => void
}

export class KernelProxyGateway {
  private providerUpdates = new AbortController()

  constructor(private host: KernelProxyHost) {}

  async getProviders(kind: ProviderKind): Promise<ProviderSummary[]> {
    if (!this.host.isProcessRunning()) return []
    return this.host.getApiClient().getProviders(kind)
  }

  async updateProvider(kind: ProviderKind, name: string): Promise<void> {
    const { signal } = this.providerUpdates
    return this.host.enqueueLifecycle(async () => {
      signal.throwIfAborted()
      if (!this.host.isProcessRunning()) throw new Error('Start the VPN core before updating providers')
      const api = this.host.getApiClient()
      const providers = await api.getProviders(kind, signal)
      signal.throwIfAborted()
      const provider = providers.find(item => item.name === name)
      if (!provider || provider.vehicleType.toLowerCase() !== 'http') throw new Error('Provider cannot be updated remotely')
      await api.updateProvider(kind, name, signal)
      signal.throwIfAborted()
      this.host.invalidateGlobe()
      this.host.broadcast(IPC_CHANNELS.EVENT_SETTINGS_CHANGED, null)
    })
  }

  cancelProviderUpdates(): void {
    const pending = this.providerUpdates
    this.providerUpdates = new AbortController()
    pending.abort(new Error('Provider update cancelled because the VPN core is stopping'))
  }

  async getConfigs(): Promise<Record<string, unknown>> {
    return this.host.getApiClient().getConfigs()
  }

  async getMixedPort(): Promise<number> {
    const configs = await this.getConfigs()
    const port = configs['mixed-port']
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Mihomo mixed listener is unavailable')
    }
    return port
  }

  async getEffectiveCore(patch: Partial<AppConfig> = {}): Promise<EffectiveCoreValues> {
    const settings = mergeSettings(this.host.getSettingService().getSettings(), patch)
    const profileService = this.host.getProfileService()
    const profile = profileService.getActiveProfile()
    const content = profile ? await profileService.getProfileContent(profile.id) : null
    if (profile && content === null) throw new Error('Profile file is missing')
    return resolveEffectiveCore(content === null ? {} : parseProfileConfig(content), settings)
  }

  async getConfigPreview(patch: Partial<AppConfig> = {}): Promise<ConfigPreview> {
    const settings = mergeSettings(this.host.getSettingService().getSettings(), patch)
    const profileService = this.host.getProfileService()
    const profile = profileService.getActiveProfile()
    const content = profile ? await profileService.getProfileContent(profile.id) : null
    if (profile && content === null) throw new Error('Profile file is missing')
    return {
      profileName: profile?.name ?? null,
      original: content ?? '',
      effective: MihomoConfigFactory.synthesize(content, settings, profile ? profileService.getCustomRules(profile.id) : [])
    }
  }

  async patchConfigs(patch: Record<string, unknown>): Promise<void> {
    await this.host.getApiClient().patchConfigs(patch)
    this.host.invalidateGlobe()
  }

  async getProxies(): Promise<Record<string, ProxyNode>> {
    if (this.host.isProcessRunning()) {
      try {
        return await this.host.getApiClient().getProxies()
      } catch (err) {
        logger.warn(`Failed to load proxies from API: ${String(err)}`)
      }
    }
    const profileService = this.host.getProfileService()
    const profile = profileService.getActiveProfile()
    if (!profile) return {}
    try {
      const content = await profileService.getProfileContent(profile.id)
      if (content === null) return {}
      return await offlineProxies(yaml.parse(content) as Record<string, unknown>, getAppPaths().mihomoDir, profile.selectedGroupProxies)
    } catch (err) {
      logger.warn(`Failed to load offline proxies: ${String(err)}`)
      return {}
    }
  }

  async selectProxy(group: string, proxy: string): Promise<void> {
    return this.host.enqueueLifecycle(async () => {
      const profileService = this.host.getProfileService()
      const profile = profileService.getActiveProfile()
      if (!profile) throw new Error('No active profile')
      const proxies = await this.getProxies()
      if (!Object.hasOwn(proxies, group) || !(proxies[group] as ProxyGroup | undefined)?.all?.includes(proxy)) {
        throw new Error('Proxy is not available in this group')
      }
      const api = this.host.getApiClient()
      if (this.host.isProcessRunning()) {
        await api.selectProxy(group, proxy)
        if (this.host.getSettingService().getSettings().general.autoCloseConnection) {
          await api.closeAllConnections().catch(err => logger.warn(`Failed to close existing connections after proxy switch: ${String(err)}`))
        }
      }
      const selectionUpdates: Record<string, string> = { [group]: proxy }
      const effectiveDisplayMode = profile.displayMode ?? profile.serverDisplayMode ?? 'full'
      if (group === 'GLOBAL' || effectiveDisplayMode === 'single' || (effectiveDisplayMode as string) === 'simple') {
        for (const [name, g] of Object.entries(proxies)) {
          if (name !== group && isProxyGroup(g) && (g.type === 'Selector' || (g.type as string) === 'select') && g.all?.includes(proxy)) {
            if (this.host.isProcessRunning()) {
              try { await api.selectProxy(name, proxy) } catch {}
            }
            selectionUpdates[name] = proxy
          }
        }
      }
      if (typeof profileService.setSelectedProxies === 'function') {
        await profileService.setSelectedProxies(profile.id, selectionUpdates)
      } else {
        for (const [name, value] of Object.entries(selectionUpdates)) {
          await profileService.setSelectedProxy(profile.id, name, value)
        }
      }
      this.host.invalidateGlobe()
    })
  }

  async testDelay(name: string, url?: string, timeout?: number): Promise<number> {
    const general = this.host.getSettingService().getSettings().general
    if (!this.host.isProcessRunning()) {
      await this.host.startIdleCore()
      if (!this.host.isProcessRunning()) {
        throw new Error('Start the VPN core before testing latency')
      }
    }
    return this.host.getApiClient().testProxyDelay(name, url ?? general.delayTestUrl, timeout ?? general.delayTestTimeout)
  }

  async getRules(scope?: 'summary'): Promise<MihomoRule[]> {
    if (this.host.isProcessRunning()) {
      try {
        const rules = await this.host.getApiClient().getRules()
        return scope === 'summary' ? summarizeRules(rules) : rules
      } catch (err) {
        logger.warn(`Failed to fetch rules from Mihomo API, falling back to offline rules: ${String(err)}`)
      }
    }
    const profileService = this.host.getProfileService()
    const profile = profileService.getActiveProfile()
    if (!profile) return []
    try {
      const content = await profileService.getProfileContent(profile.id)
      if (content === null) return []
      const customRules = profileService.getCustomRules(profile.id)
      const rules = offlineRules(yaml.parse(content) as Record<string, unknown>, customRules)
      return scope === 'summary' ? summarizeRules(rules) : rules
    } catch (err) {
      logger.warn(`Failed to load offline rules: ${String(err)}`)
      return []
    }
  }
}
