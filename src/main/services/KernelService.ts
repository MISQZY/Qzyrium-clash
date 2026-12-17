import { createKernelRuntime } from './createKernelRuntime'
import type { ServiceCheckTarget } from '@shared/service-check'
import { powerMonitor } from 'electron'
import { installGeoResources } from '../core/installGeoResources'
import { KernelGlobeResolver } from '../core/KernelGlobeResolver'
import { KernelProxyGateway } from '../core/KernelProxyGateway'
import { KernelRestartScheduler } from '../core/KernelRestartScheduler'
import { cleanAbandonedServiceCheckDirs } from '../core/ServiceCheckProxy'
import type { ActiveConfigBuilder } from '../core/ActiveConfigBuilder'
import { restoreProxySelection } from '../core/ProxySelection'
import type { TrafficAccounting } from '../core/TrafficAccounting'
import { SubscriptionTrafficAccounting } from '../core/SubscriptionTrafficAccounting'
import { nativeMessage } from '@shared/localization'
import { IPC_CHANNELS } from '@shared/ipc'
import {
  ConnectionsSnapshot,
  MihomoRule,
  ProxyNode
} from '@shared/mihomo'
import type { GlobeLocations } from '@shared/geo'
import { CoreState, LogEntry, MihomoVersion, TrafficStats } from '@shared/types'
import type { MihomoApiClient } from '../core/MihomoApiClient'
import type { MihomoProcessManager } from '../core/MihomoProcessManager'
import { logger } from '../utils/logger'
import { getAppPaths } from '../utils/paths'
import type { CoreChannel } from '@shared/core-version'
import { BaseService } from './BaseService'
import { ProfileService } from './ProfileService'
import { SettingService } from './SettingService'
import type { GeoIpService } from './GeoIpService'
import { isProcessElevated } from '../utils/elevation'
import { flushSystemDns } from '../utils/network-transition'
import type { ProviderKind, ProviderSummary } from '@shared/mihomo'
import fs from 'node:fs/promises'
import axios from 'axios'
import { writeFileAtomicAsync } from '../utils/atomicWrite'
import type { AppConfig } from '@shared/app-config'
import type { EffectiveCoreValues, ConfigPreview } from '@shared/effective-core'
import { CoreDiagnosticsService } from '../core/CoreDiagnosticsService'
import { CoreBinaryManager } from '../core/CoreBinaryManager'
import { classifyKernelFailure, kernelFailureDetails, KernelOperationError } from '../utils/kernel-failure'
import { kernelFailureMessage, type KernelFailure, type KernelFailureReason } from '@shared/kernel-failure'

export class KernelService implements BaseService {
  private static readonly IDLE_CORE_TTL_MS = 90_000
  private diagnosticsService: CoreDiagnosticsService
  private binaryManager: CoreBinaryManager
  private isIdleCoreRunning = false
  private configReloadPending = false
  private idleStartPromise: Promise<void> | null = null
  private idleShutdownTimer?: ReturnType<typeof setTimeout>

  private clearIdleShutdownTimer(): void {
    if (this.idleShutdownTimer) {
      clearTimeout(this.idleShutdownTimer)
      this.idleShutdownTimer = undefined
    }
  }

  private touchIdleCore(): void {
    if (!this.isIdleCoreRunning || !this.isProcessRunning()) return
    this.clearIdleShutdownTimer()
    this.idleShutdownTimer = setTimeout(() => {
      this.idleShutdownTimer = undefined
      if (!this.isIdleCoreRunning) return
      if (this.diagnosticsService?.isBusy?.()) {
        this.touchIdleCore()
        return
      }
      void this.enqueueLifecycle(async () => {
        if (this.isIdleCoreRunning && !this.diagnosticsService?.isBusy?.()) {
          logger.info('Stopping idle Mihomo core after inactivity timeout')
          await this.stopCore()
        }
      }).catch(error => logger.warn(`Failed to stop idle core after timeout: ${String(error)}`))
    }, KernelService.IDLE_CORE_TTL_MS)
    this.idleShutdownTimer.unref?.()
  }

  isProcessRunning(): boolean {
    return this.processManager?.getState?.() === 'running'
  }

  hasPendingConfigReload(): boolean { return this.configReloadPending }

  async checkProxyServices(name: string, customTargets?: ServiceCheckTarget[]) {
    if (this.isIdleCoreRunning) this.touchIdleCore()
    try {
      return await this.diagnosticsService.check(name, customTargets)
    } finally {
      if (this.isIdleCoreRunning) this.touchIdleCore()
    }
  }

  private failure: KernelFailure | null = null
  getFailure(): KernelFailure | null { return this.failure }

  private reportFailure(error: unknown, context?: KernelFailureReason): KernelOperationError {
    const failure = this.failure ?? classifyKernelFailure(error, [], context)
    if (!this.failure) {
      this.failure = failure
      logger.error(`Kernel operation failed [${failure.reason}]\n${kernelFailureDetails(error)}`)
      this.broadcaster?.(IPC_CHANNELS.EVENT_CORE_FAILURE, failure)
    }
    return new KernelOperationError(failure.reason, kernelFailureMessage(failure, this.settingService.getSettings().general))
  }
  private ruleWarning: string | null = null

  getRuleWarning(): string | null { return this.ruleWarning }
  private processManager: MihomoProcessManager
  private apiClient: MihomoApiClient
  private settingService: SettingService
  private profileService: ProfileService
  private geoIp: GeoIpService
  private globeResolver: KernelGlobeResolver
  private lifecycle: Promise<void> = Promise.resolve()
  private restartScheduler = new KernelRestartScheduler({
    getGeneralSettings: () => this.settingService.getSettings().general,
    getStatus: () => this.getStatus(),
    enqueueLifecycle: task => this.enqueueLifecycle(task),
    startCore: () => this.startCore(),
    stopCore: () => this.stopCore(),
    recoverAfterWake: async isCurrent => {
      await this.apiClient.getVersion()
      await this.apiClient.closeAllConnections?.().catch(() => {})
      flushSystemDns()
      if (isCurrent() && this.getStatus() === 'running') this.apiClient.startTrafficStream()
    }
  })
  private proxyGateway = new KernelProxyGateway({
    getApiClient: () => this.apiClient,
    getSettingService: () => this.settingService,
    getProfileService: () => this.profileService,
    isProcessRunning: () => this.isProcessRunning(),
    startIdleCore: () => this.startIdleCore(),
    enqueueLifecycle: task => this.enqueueLifecycle(task),
    invalidateGlobe: () => this.invalidateGlobe(),
    broadcast: (channel, data) => this.broadcaster?.(channel, data)
  })
  private configBuilder: ActiveConfigBuilder
  private broadcaster: ((channel: string, data: unknown) => void) | null = null
  private sessionStartedAt: number | null = null
  private startupRunning?: boolean
  private trafficAccounting: TrafficAccounting
  private subscriptionTraffic = new SubscriptionTrafficAccounting()
  private connectionSample?: { request: Promise<ConnectionsSnapshot>; expiry?: ReturnType<typeof setTimeout> }

  private clearConnectionSample(): void {
    clearTimeout(this.connectionSample?.expiry)
    this.connectionSample = undefined
  }

  private resetDirectTraffic(): void {
    this.clearConnectionSample()
    this.trafficAccounting?.reset?.()
  }

  setStartupRunning(running: boolean): void { this.startupRunning = running }

  constructor(settingService: SettingService, profileService: ProfileService,
    runtime = createKernelRuntime(settingService.getSettings(), profileService)) {
    this.settingService = settingService
    this.profileService = profileService
    this.configBuilder = runtime.configBuilder
    this.processManager = runtime.processManager
    this.apiClient = runtime.apiClient
    this.geoIp = runtime.geoIp
    this.trafficAccounting = runtime.trafficAccounting

    this.diagnosticsService = new CoreDiagnosticsService(
      this.apiClient,
      this.processManager,
      this.settingService,
      async () => {
        if (!this.isProcessRunning()) {
          await this.startIdleCore()
        }
        if (!this.isProcessRunning()) throw new Error('Start the VPN core before checking services')
      }
    )

    this.binaryManager = new CoreBinaryManager(
      this.settingService,
      this.profileService,
      this.configBuilder,
      this.processManager,
      {
        stopCore: () => this.stopCore(),
        startCore: (settings, binary, persist) => this.startCore(settings, binary, persist),
        isRunning: () => ['running', 'starting'].includes(this.getStatus())
      }
    )

    this.globeResolver = new KernelGlobeResolver({
      profiles: profileService,
      geoIp: this.geoIp,
      status: () => this.getStatus(),
      settings: () => this.settingService.getSettings(),
      connections: () => this.getConnectionSnapshot(true),
      proxies: () => this.getProxies(),
      resolveHost: host => this.apiClient.resolveHost(host)
    })
    this.setupListeners()
  }

  setBroadcaster(fn: (channel: string, data: unknown) => void): void {
    this.broadcaster = fn
  }

  private setupListeners(): void {
    this.processManager.on('failure', (failure: KernelFailure) => {
      if (this.isIdleCoreRunning) return
      this.failure = failure
      this.broadcaster?.(IPC_CHANNELS.EVENT_CORE_FAILURE, failure)
    })
    this.processManager.on('state-change', (state: CoreState) => {
      this.clearConnectionSample()
      const wasIdle = this.isIdleCoreRunning
      if (wasIdle && (state === 'stopped' || state === 'error')) {
        this.isIdleCoreRunning = false
        this.clearIdleShutdownTimer()
      }
      if (!wasIdle) {
        if (state === 'starting' || state === 'running') this.failure = null
        this.restartScheduler.onProcessStateChange(state)
      }
      if (state === 'running' && !this.isIdleCoreRunning) this.sessionStartedAt = Date.now()
      else if (this.isIdleCoreRunning || state !== 'running') this.sessionStartedAt = null
      if (!wasIdle) {
        this.broadcaster?.(IPC_CHANNELS.EVENT_CORE_STATUS, this.getStatus())
      }
      if (state === 'running' && !this.isIdleCoreRunning) {
        this.apiClient.startTrafficStream()
      } else if (state === 'stopped' || state === 'error' || this.isIdleCoreRunning) {
        this.apiClient.stopAllStreams()
      }
    })

    this.processManager.on('log', (entry: LogEntry) => {
      this.broadcaster?.(IPC_CHANNELS.EVENT_LOG, entry)
    })

    this.processManager.on('tun-error', (errText: string) => {
      this.reportFailure(new Error(errText))
      this.broadcaster?.(IPC_CHANNELS.EVENT_TUN_ERROR, errText)
      if (this.settingService.getSettings().kernel.tun.enable) {
        void this.stop().catch(error => logger.error('Failed to stop core after TUN error', error))
      }
    })

    this.processManager.on('listen-error', (errText: string) => {
      if (this.isIdleCoreRunning) return
      this.reportFailure(new Error(errText))
      void this.stop().catch(error => logger.error('Failed to stop core after listener bind error', error))
    })

    this.apiClient.on('traffic', (stats: TrafficStats) => {
      this.broadcaster?.(IPC_CHANNELS.EVENT_TRAFFIC, stats)
    })

    // The process pipes are the single source of core logs, including startup
    // and background operation. A parallel WebSocket stream duplicates entries.
  }

  async initialize(): Promise<void> {
    powerMonitor?.on('suspend', this.restartScheduler.onSuspend)
    powerMonitor?.on('resume', this.restartScheduler.onResume)
    await cleanAbandonedServiceCheckDirs(getAppPaths().mihomoDir).catch(() => {})
    const settings = this.settingService.getSettings()
    if (this.startupRunning ?? settings.general.autoConnect) {
      await this.start()
    }
  }

  async dispose(): Promise<void> {
    this.clearIdleShutdownTimer()
    powerMonitor?.removeListener('suspend', this.restartScheduler.onSuspend)
    powerMonitor?.removeListener('resume', this.restartScheduler.onResume)
    await this.stop()
    this.geoIp.dispose()
  }

  getStatus(): CoreState {
    if (this.isIdleCoreRunning) return 'stopped'
    return typeof this.processManager?.getState === 'function' ? this.processManager.getState() : 'stopped'
  }

  getSessionStartedAt(): number | null { return this.sessionStartedAt }

  async getVersion(): Promise<MihomoVersion> {
    try {
      return await this.apiClient.getVersion()
    } catch {
      return { version: 'unknown', meta: true }
    }
  }

  private enqueueLifecycle(action: () => Promise<void>): Promise<void> {
    const task = this.lifecycle.then(action)
    this.lifecycle = task.catch(() => {})
    return task
  }

  start(): Promise<void> {
    this.failure = null
    const sequence = this.restartScheduler.markStartRequested()
    return this.enqueueLifecycle(() => this.startCore()).catch(error => {
      this.restartScheduler.scheduleIfCurrent(sequence)
      throw this.reportFailure(error)
    })
  }

  async startIdleCore(): Promise<void> {
    if (this.isProcessRunning()) {
      this.touchIdleCore()
      return
    }
    if (this.idleStartPromise) return this.idleStartPromise
    this.idleStartPromise = this.enqueueLifecycle(() => this.startIdleCoreInternal())
      .catch(error => logger.warn(`Failed to start idle core: ${String(error)}`))
      .finally(() => { this.idleStartPromise = null })
    return this.idleStartPromise
  }

  private async startIdleCoreInternal(): Promise<void> {
    if (this.isProcessRunning() || this.processManager.getState() === 'starting') return
    if (!this.profileService.getActiveProfile()) return
    const settings = this.settingService.getSettings()
    const idleSettings: AppConfig = {
      ...settings,
      kernel: { ...settings.kernel, tun: { ...settings.kernel.tun, enable: false } },
      sysProxy: { ...settings.sysProxy, enable: false }
    }
    const paths = getAppPaths()
    await installGeoResources(paths)
    const activeProfile = await this.configBuilder.build(idleSettings, false, undefined, false).catch(error => {
      throw this.reportFailure(error, 'configuration')
    })
    this.apiClient.reconfigure('127.0.0.1', settings.kernel.controllerPort, settings.kernel.controllerSecret)
    await this.processManager.assertPortsAvailable?.(settings.kernel.controllerPort, paths.activeConfigPath)
    this.isIdleCoreRunning = true
    try {
      await this.processManager.start(
        paths.mihomoDir,
        paths.activeConfigPath,
        settings.kernel.controllerPort,
        settings.kernel.controllerSecret,
        settings.kernel.channel,
        Boolean(settings.general?.lowMemoryMode)
      )
    } catch (error) {
      this.isIdleCoreRunning = false
      throw error
    }
    if (!this.isProcessRunning()) return
    this.configReloadPending = false
    this.warnInvalidRules(activeProfile?.id)
    await restoreProxySelection(activeProfile, this.apiClient).catch(() => {})
    this.touchIdleCore()
  }

  private async startCore(settings = this.settingService.getSettings(), binaryPath?: string, persistRules = true): Promise<void> {
    if (this.getStatus() === 'running' || this.getStatus() === 'starting') return
    this.failure = null
    this.resetDirectTraffic()
    this.invalidateGlobe()
    const paths = getAppPaths()

    if (settings.kernel.tun.enable && process.platform === 'win32' && !isProcessElevated()) {
      throw new KernelOperationError('permission', 'TUN requires administrator privileges')
    }

    // Capture the physical source before TUN can alter routing if the 3D globe is active.
    // Skip external unproxied origin lookups in lite dashboard mode or direct routing.
    if (!settings.general?.liteDashboard && settings.kernel?.mode !== 'direct') {
      const origin = this.geoIp.captureOrigin(false).catch(() => {})
      if (settings.kernel.tun.enable) await origin
    }

    // The Linux supervisor records the TUN interface at launch and the core
    // may need file capabilities before it can create that interface.
    if (this.isIdleCoreRunning && process.platform === 'linux' && settings.kernel.tun.enable) {
      await this.stopCore()
    }
    await installGeoResources(paths)
    const activeProfile = await this.configBuilder.build(settings, false, binaryPath, persistRules).catch(error => {
      throw this.reportFailure(error, 'configuration')
    })
    this.subscriptionTraffic.beginSession(activeProfile)

    this.apiClient.reconfigure(
      '127.0.0.1',
      settings.kernel.controllerPort,
      settings.kernel.controllerSecret
    )

    if (this.isIdleCoreRunning && this.isProcessRunning()) {
      try {
        await this.apiClient.reloadConfig(paths.activeConfigPath, true)
        this.configReloadPending = false
        this.isIdleCoreRunning = false
        this.clearIdleShutdownTimer()
        this.sessionStartedAt = Date.now()
        this.warnInvalidRules(activeProfile?.id)
        await restoreProxySelection(activeProfile, this.apiClient)
          .catch(error => logger.warn(`Could not restore proxy selections after startup: ${String(error)}`))
        this.apiClient.startTrafficStream()
        this.broadcaster?.(IPC_CHANNELS.EVENT_CORE_STATUS, 'running')
        return
      } catch {
        await this.processManager.stop()
        this.isIdleCoreRunning = false
        this.clearIdleShutdownTimer()
      }
    }

    this.isIdleCoreRunning = false
    this.clearIdleShutdownTimer()
    await this.processManager.assertPortsAvailable?.(settings.kernel.controllerPort, paths.activeConfigPath)
    await this.processManager.start(
      paths.mihomoDir,
      paths.activeConfigPath,
      settings.kernel.controllerPort,
      settings.kernel.controllerSecret,
      binaryPath ?? settings.kernel.channel,
      Boolean(settings.general?.lowMemoryMode)
    )
    this.warnInvalidRules(activeProfile?.id)
    if (this.isProcessRunning()) {
      this.configReloadPending = false
      await restoreProxySelection(activeProfile, this.apiClient)
        .catch(error => logger.warn(`Could not restore proxy selections after startup: ${String(error)}`))
    }
  }

  private warnInvalidRules(profileId?: string): void {
    this.ruleWarning = null
    if (!profileId || !this.profileService.getCustomRules(profileId).some((rule) => rule.enabled !== false && rule.validationError)) return
    const settings = this.settingService.getSettings()
    this.ruleWarning = nativeMessage(settings.general.language, 'invalidUserRulesMessage', settings.general)
    this.broadcaster?.(IPC_CHANNELS.EVENT_WARNING, this.ruleWarning)
  }

  stop(): Promise<void> {
    this.restartScheduler.markStopRequested()
    this.proxyGateway.cancelProviderUpdates()
    this.invalidateGlobe()
    if (this.processManager?.getState?.() === 'starting') {
      this.processManager?.cancelPendingStart?.()
    }
    return this.enqueueLifecycle(() => this.stopCore())
  }

  pauseStreams(): void {
    // Traffic remains active for tray statistics while the renderer is hidden.
    this.globeResolver.releaseCaches()
    this.geoIp.releaseWorker()
  }

  resumeStreams(): void {
    if (this.getStatus() === 'running') {
      this.apiClient.startTrafficStream()
    }
  }

  private async stopCore(): Promise<void> {
    this.clearIdleShutdownTimer()
    this.isIdleCoreRunning = false
    this.diagnosticsService?.abort?.()
    this.apiClient.stopAllStreams()
    if (this.getStatus() === 'running' || this.isProcessRunning()) {
      try {
        const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> => {
          let timer: ReturnType<typeof setTimeout> | undefined
          return Promise.race([
            promise,
            new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms) })
          ]).finally(() => clearTimeout(timer))
        }

        // Gracefully request Mihomo to teardown TUN adapter before process termination
        await withTimeout(this.apiClient.patchConfigs({ tun: { enable: false } }), 1500).catch(() => {})

        // Gracefully close active proxy streams in Mihomo engine
        await withTimeout(this.apiClient.closeAllConnections(), 500).catch(() => {})
      } catch {
        // Fallback silently if API is unreachable
      }
    }
    await this.processManager.stop()
    this.resetDirectTraffic()
    flushSystemDns()
  }

  restart(): Promise<void> {
    this.failure = null
    const sequence = this.restartScheduler.markStartRequested()
    this.proxyGateway.cancelProviderUpdates()
    this.invalidateGlobe()
    return this.enqueueLifecycle(async () => {
      await this.stopCore()
      await this.startCore()
    }).catch(error => {
      this.restartScheduler.scheduleIfCurrent(sequence)
      throw this.reportFailure(error)
    })
  }

  setProcessBinaryPath(binaryPath: string | null): void {
    this.processManager.setBinaryPath(binaryPath)
  }

  async switchCoreBinary(targetChannel: CoreChannel, candidateBinaryPath: string, installation?: {
    promote: () => Promise<string>
    rollback: () => Promise<void>
    commit?: () => Promise<void>
  }): Promise<void> {
    return this.enqueueLifecycle(async () => {
      await this.binaryManager.switchBinary(targetChannel, candidateBinaryPath, installation)
      this.broadcaster?.(IPC_CHANNELS.EVENT_SETTINGS_CHANGED, null)
    })
  }

  async reloadConfig(force = true): Promise<void> {
    this.diagnosticsService?.abort?.()
    return this.enqueueLifecycle(async () => {
      // Recheck after queued start/stop operations: applying a profile never starts a stopped core.
      if (!this.isProcessRunning()) return
      this.configReloadPending = true
      this.failure = null
      this.invalidateGlobe()
      const configPath = getAppPaths().activeConfigPath
      const previous = await fs.readFile(configPath, 'utf8').catch(() => '')
      const settings = this.settingService.getSettings()
      const effectiveSettings: AppConfig = !this.isIdleCoreRunning
        ? settings
        : {
            ...settings,
            kernel: { ...settings.kernel, tun: { ...settings.kernel.tun, enable: false } },
            sysProxy: { ...settings.sysProxy, enable: false }
          }
      let activeProfile
      try {
        activeProfile = await this.configBuilder.build(effectiveSettings, true)
      } catch (error) {
        if (previous) await writeFileAtomicAsync(configPath, previous)
        throw this.reportFailure(error, 'configuration')
      }
      try {
        await this.apiClient.reloadConfig(configPath, force)
      } catch (err) {
        // A rejected configuration leaves the old runtime intact. Do not destroy it with a restart.
        const rejected = axios.isAxiosError(err) && [400, 422].includes(err.response?.status ?? 0)
        let healthy = false
        if (!rejected) {
          try { await this.apiClient.getVersion(); healthy = true } catch { /* Recover an unreachable core below. */ }
        }
        if (rejected || healthy) {
          if (previous) await writeFileAtomicAsync(configPath, previous)
          throw this.reportFailure(err, rejected ? 'configuration' : undefined)
        }
        logger.warn('Hot config reload failed and the controller is unreachable; restarting the core')
        const wasIdle = this.isIdleCoreRunning
        await this.stopCore()
        if (wasIdle) await this.startIdleCoreInternal()
        else await this.startCore()
        return
      }
      logger.info('Mihomo configuration reloaded on the fly via REST API')
      this.configReloadPending = false
      this.warnInvalidRules(activeProfile?.id)
      // Selection restoration must not turn an applied configuration into a failed reload.
      await restoreProxySelection(activeProfile, this.apiClient)
        .catch(error => logger.warn(`Could not restore proxy selections after config reload: ${String(error)}`))
      await this.apiClient.closeAllConnections?.()
        .catch(error => logger.debug(`Could not close previous connections after reload: ${String(error)}`))
      this.invalidateGlobe()
      this.broadcaster?.(IPC_CHANNELS.EVENT_SETTINGS_CHANGED, null)
    }).catch(error => { throw this.reportFailure(error) })
  }

  // Proxied Mihomo API calls
  getProviders(kind: ProviderKind): Promise<ProviderSummary[]> { return this.proxyGateway.getProviders(kind) }
  updateProvider(kind: ProviderKind, name: string): Promise<void> { return this.proxyGateway.updateProvider(kind, name) }
  getConfigs(): Promise<Record<string, unknown>> { return this.proxyGateway.getConfigs() }
  getMixedPort(): Promise<number> {
    if (this.isIdleCoreRunning) this.touchIdleCore()
    return this.proxyGateway.getMixedPort()
  }
  getEffectiveCore(patch: Partial<AppConfig> = {}): Promise<EffectiveCoreValues> { return this.proxyGateway.getEffectiveCore(patch) }
  getConfigPreview(patch: Partial<AppConfig> = {}): Promise<ConfigPreview> { return this.proxyGateway.getConfigPreview(patch) }
  patchConfigs(patch: Record<string, unknown>): Promise<void> { return this.proxyGateway.patchConfigs(patch) }
  getProxies(): Promise<Record<string, ProxyNode>> { return this.proxyGateway.getProxies() }
  selectProxy(group: string, proxy: string): Promise<void> { return this.proxyGateway.selectProxy(group, proxy) }
  testDelay(name: string, url?: string, timeout?: number): Promise<number> {
    if (this.isIdleCoreRunning) this.touchIdleCore()
    return this.proxyGateway.testDelay(name, url, timeout).finally(() => {
      if (this.isIdleCoreRunning) this.touchIdleCore()
    })
  }
  getRules(scope?: 'summary'): Promise<MihomoRule[]> { return this.proxyGateway.getRules(scope) }

  async getConnections(scope?: 'summary'): Promise<ConnectionsSnapshot> {
    const snapshot = await this.getConnectionSnapshot(false, scope !== 'summary')
    return scope === 'summary' ? { ...snapshot, connections: [] } : snapshot
  }

  private async getConnectionSnapshot(preferRecent: boolean, retain = true): Promise<ConnectionsSnapshot> {
    if (this.getStatus() !== 'running') {
      return { downloadTotal: 0, uploadTotal: 0, connections: [],
        subscriptionTraffic: this.subscriptionTraffic.get(this.profileService.getActiveProfile()) }
    }
    const existing = this.connectionSample
    // The globe can reuse a recent full sample. Interactive polls always request fresh data.
    if (existing && (preferRecent || !existing.expiry)) return existing.request
    this.clearConnectionSample()

    const sample: NonNullable<KernelService['connectionSample']> = { request: this.apiClient.getConnections().then(raw => {
      if (this.connectionSample !== sample) throw new Error('Connection sample was invalidated')
      const snapshot = this.trafficAccounting.sample(raw)
      return {
        ...snapshot,
        subscriptionTraffic: this.subscriptionTraffic.sample(this.profileService.getActiveProfile(),
          (snapshot.vpnDownloadTotal ?? 0) + (snapshot.vpnUploadTotal ?? 0))
      }
    }) }
    this.connectionSample = sample
    try {
      const snapshot = await sample.request
      if (this.connectionSample !== sample) return snapshot
      if (retain) {
        sample.expiry = setTimeout(() => this.clearConnectionSample(), 2000)
        sample.expiry.unref()
      } else {
        this.clearConnectionSample()
      }
      return snapshot
    } catch (error) {
      if (this.connectionSample === sample) this.clearConnectionSample()
      throw error
    }
  }

  private invalidateGlobe(): void {
    this.globeResolver.invalidate()
  }

  getGlobeLocations(): Promise<GlobeLocations> {
    return this.globeResolver.getLocations()
  }

  async closeConnection(id: string): Promise<void> {
    await this.apiClient.closeConnection(id)
    this.clearConnectionSample()
  }

  async closeAllConnections(): Promise<void> {
    await this.apiClient.closeAllConnections()
    this.clearConnectionSample()
  }
}
