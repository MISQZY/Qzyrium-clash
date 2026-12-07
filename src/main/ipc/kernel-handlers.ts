import { IPC_CHANNELS } from '@shared/ipc'
import type { ServiceManager } from '../services/ServiceManager'
import type { TrustedRegistrar } from './trusted-handler'
import type { ProviderKind } from '@shared/mihomo'
import type { AppConfig } from '@shared/app-config'
import type { CoreChannel } from '@shared/core-version'
import type { ServiceCheckTarget } from '@shared/service-check'

export function registerKernelHandlers(
  handle: TrustedRegistrar,
  services: Pick<ServiceManager, 'kernelService' | 'trayService' | 'coreService'>
): void {
  handle(IPC_CHANNELS.KERNEL_GET_SESSION_STARTED_AT, () => services.kernelService.getSessionStartedAt())

  handle(IPC_CHANNELS.KERNEL_GET_RULE_WARNING, () => services.kernelService.getRuleWarning())
  handle(IPC_CHANNELS.KERNEL_GET_FAILURE, () => services.kernelService.getFailure())

  handle(IPC_CHANNELS.KERNEL_GET_STATUS, () => {
    return services.kernelService.getStatus()
  })

  handle(IPC_CHANNELS.KERNEL_START, async () => {
    await services.kernelService.start()
  })

  handle(IPC_CHANNELS.KERNEL_STOP, async () => {
    await services.kernelService.stop()
  })

  handle(IPC_CHANNELS.KERNEL_RESTART, async () => {
    await services.kernelService.restart()
  })

  handle(IPC_CHANNELS.KERNEL_GET_VERSION, async () => {
    return await services.kernelService.getVersion()
  })

  handle(IPC_CHANNELS.KERNEL_GET_CORE_INFO, () => {
    return services.coreService.getInfo()
  })

  handle(IPC_CHANNELS.KERNEL_CHECK_CORE_UPDATE, (_, channel?: CoreChannel) => {
    return services.coreService.checkUpdate(channel)
  })

  handle(IPC_CHANNELS.KERNEL_INSTALL_CORE_UPDATE, (_, channel: CoreChannel) => {
    return services.coreService.installCore(channel)
  })

  handle(IPC_CHANNELS.KERNEL_SWITCH_CHANNEL, (_, channel: CoreChannel) => {
    return services.coreService.switchChannel(channel)
  })

  handle(IPC_CHANNELS.KERNEL_UPDATE_GEO_DATA, () => {
    return services.coreService.updateGeoData()
  })

  handle(IPC_CHANNELS.MIHOMO_GET_CONFIGS, async () => {
    return await services.kernelService.getConfigs()
  })

  handle(IPC_CHANNELS.MIHOMO_GET_EFFECTIVE_CORE, (_, patch?: Partial<AppConfig>) => services.kernelService.getEffectiveCore(patch))
  handle(IPC_CHANNELS.MIHOMO_GET_CONFIG_PREVIEW, (_, patch?: Partial<AppConfig>) => services.kernelService.getConfigPreview(patch))

  handle(IPC_CHANNELS.MIHOMO_PATCH_CONFIGS, async (_, patch: Record<string, unknown>) => {
    await services.kernelService.patchConfigs(patch)
  })

  handle(IPC_CHANNELS.MIHOMO_GET_PROXIES, async () => {
    return await services.kernelService.getProxies()
  })

  handle(IPC_CHANNELS.MIHOMO_CHECK_SERVICES, (_, name: string, targets?: ServiceCheckTarget[]) => services.kernelService.checkProxyServices(name, targets))

  handle(IPC_CHANNELS.MIHOMO_GET_PROVIDERS, (_, kind: ProviderKind) => services.kernelService.getProviders(kind))
  handle(IPC_CHANNELS.MIHOMO_UPDATE_PROVIDER, (_, kind: ProviderKind, name: string) => services.kernelService.updateProvider(kind, name))

  handle(IPC_CHANNELS.MIHOMO_SELECT_PROXY, async (_, group: string, proxy: string) => {
    await services.kernelService.selectProxy(group, proxy)
    services.trayService.setProxySelection(group, proxy)
  })

  handle(
    IPC_CHANNELS.MIHOMO_TEST_DELAY,
    async (_, name: string, url?: string, timeout?: number) => {
      return await services.kernelService.testDelay(name, url, timeout)
    }
  )

  handle(IPC_CHANNELS.MIHOMO_GET_RULES, async (_, scope?: 'summary') => {
    if (scope !== undefined && scope !== 'summary') throw new Error('Invalid rules scope')
    return await services.kernelService.getRules(scope)
  })

  handle(IPC_CHANNELS.MIHOMO_GET_CONNECTIONS, async (_, scope?: 'summary') => {
    return await services.kernelService.getConnections(scope)
  })

  handle(IPC_CHANNELS.MIHOMO_GET_GLOBE_LOCATIONS, () => services.kernelService.getGlobeLocations())

  handle(IPC_CHANNELS.MIHOMO_CLOSE_CONNECTION, async (_, id: string) => {
    await services.kernelService.closeConnection(id)
  })

  handle(IPC_CHANNELS.MIHOMO_CLOSE_ALL_CONNECTIONS, async () => {
    await services.kernelService.closeAllConnections()
  })
}
