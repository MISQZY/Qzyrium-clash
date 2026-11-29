import fs from 'node:fs'
import path from 'node:path'
import {
  type CoreChannel,
  type CoreUpdateStatus,
  type CoreVersionInfo,
  type GithubReleasePayload,
  extractBuildIdentifier,
  matchMihomoAsset,
  parseChecksumFromBody,
  parseChecksumsTxt
} from '@shared/core-version'
import { IPC_CHANNELS } from '@shared/ipc'
import { logger } from '../utils/logger'
import { getAppPaths, resolveCoreBinaryPath } from '../utils/paths'
import type { BaseService } from './BaseService'
import type { KernelService } from './KernelService'
import type { SettingService } from './SettingService'
import type { NetworkModeController } from './NetworkModeController'
import { CoreDownloadClient } from '../core/CoreDownloadClient'
import { installVerifiedCoreArchive } from '../core/CoreInstaller'
import {
  type CoresMetadata,
  inspectCoreBinary,
  readCoresMetadata,
  recoverCoreInstallation,
  writeCoresMetadata
} from '../core/CoreMetadataStore'

export class CoreService implements BaseService {
  private status: CoreUpdateStatus = { state: 'idle' }
  private checking = new Map<CoreChannel, Promise<CoreUpdateStatus>>()
  private operation: Promise<unknown> = Promise.resolve()
  private binaryInfoCache = new Map<string, { mtimeMs: number; size: number; info: { version: string; build?: string; raw: string } }>()
  private pendingInfo: Promise<CoreVersionInfo> | null = null
  private downloader: CoreDownloadClient

  constructor(
    private settingService: SettingService,
    private kernelService: KernelService,
    private broadcast: (channel: string, payload: unknown) => void = () => {},
    private network?: Pick<NetworkModeController, 'runExclusive'>
  ) {
    this.downloader = new CoreDownloadClient(settingService, kernelService)
  }

  async initialize(): Promise<void> {
    const paths = getAppPaths()
    if (!fs.existsSync(paths.coresDir)) {
      fs.mkdirSync(paths.coresDir, { recursive: true })
    }
    // Recovery must finish before KernelService initializes and starts the selected core.
    // Both journals can restore the same settings and metadata files.
    for (const channel of ['stable', 'alpha'] as const) {
      await this.recoverInstallation(channel)
    }
  }

  private recoverInstallation(channel: CoreChannel): Promise<void> {
    return recoverCoreInstallation(channel, async (previousChannel) => {
      const settings = this.settingService.getSettings()
      await this.settingService.updateSettings({ kernel: { ...settings.kernel, channel: previousChannel } })
    })
  }

  private switchBinary(...args: Parameters<KernelService['switchCoreBinary']>): Promise<void> {
    const action = () => this.kernelService.switchCoreBinary(...args)
    return this.network ? this.network.runExclusive(action) : action()
  }

  async dispose(): Promise<void> {
    this.status = { state: 'idle' }
    this.binaryInfoCache.clear()
    this.pendingInfo = null
  }

  getStatus(): CoreUpdateStatus {
    return this.status
  }

  private setStatus(status: CoreUpdateStatus): void {
    this.status = status
    this.broadcast(IPC_CHANNELS.EVENT_CORE_UPDATE_STATUS, status)
  }

  private readMetadata(): CoresMetadata {
    return readCoresMetadata(this.settingService.getSettings().kernel.channel ?? 'stable')
  }

  private writeMetadata(metadata: CoresMetadata): void {
    writeCoresMetadata(metadata)
  }

  async inspectBinary(binaryPath: string): Promise<{ version: string; build?: string; raw: string }> {
    try {
      const stat = await fs.promises.stat(binaryPath)
      const cached = this.binaryInfoCache.get(binaryPath)
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        return cached.info
      }
      const info = await inspectCoreBinary(binaryPath)
      if (info.version !== 'unknown') {
        this.binaryInfoCache.set(binaryPath, { mtimeMs: stat.mtimeMs, size: stat.size, info })
      }
      return info
    } catch {
      this.binaryInfoCache.delete(binaryPath)
      return { version: 'unknown', raw: '' }
    }
  }

  getInfo(): Promise<CoreVersionInfo> {
    if (this.pendingInfo) return this.pendingInfo
    this.pendingInfo = this.computeInfo().finally(() => {
      this.pendingInfo = null
    })
    return this.pendingInfo
  }

  private async computeInfo(): Promise<CoreVersionInfo> {
    const paths = getAppPaths()
    const ext = process.platform === 'win32' ? '.exe' : ''
    const currentChannel = this.settingService.getSettings().kernel.channel ?? 'stable'
    const metadata = this.readMetadata()

    const stableCustomPath = path.join(paths.coresDir, 'stable', `mihomo${ext}`)
    const alphaPath = path.join(paths.coresDir, 'alpha', `mihomo${ext}`)

    const hasAlpha = fs.existsSync(alphaPath)
    const hasCustomStable = fs.existsSync(stableCustomPath)

    const [bundledInfo, customStableInfo, alphaInfo] = await Promise.all([
      this.inspectBinary(paths.coreBinaryPath),
      hasCustomStable ? this.inspectBinary(stableCustomPath) : Promise.resolve(undefined),
      hasAlpha ? this.inspectBinary(alphaPath) : Promise.resolve(undefined)
    ])
    const stableInfo = customStableInfo ?? bundledInfo

    const activePath = resolveCoreBinaryPath(currentChannel)
    const activeInfo = currentChannel === 'alpha'
      ? (alphaInfo ?? bundledInfo)
      : stableInfo

    const isBundled = activePath === paths.coreBinaryPath

    return {
      channel: currentChannel,
      installedVersion: activeInfo.version,
      installedBuild: activeInfo.build ?? (currentChannel === 'alpha' ? metadata.alpha?.build : metadata.stable?.build),
      installedPath: activePath,
      isBundled,
      alphaInstalled: hasAlpha,
      alphaVersion: alphaInfo?.version,
      alphaBuild: alphaInfo?.build ?? metadata.alpha?.build,
      stableInstalled: true,
      stableVersion: stableInfo.version,
      stableBuild: stableInfo.build ?? metadata.stable?.build
    }
  }

  private fetchGithub<T>(endpoint: string): Promise<T> {
    return this.downloader.fetchGithub<T>(endpoint)
  }

  private fetchText(url: string, timeout = 10_000): Promise<string> {
    return this.downloader.fetchText(url, timeout)
  }

  private downloadBinary(url: string, timeout = 60_000): Promise<ArrayBuffer> {
    return this.downloader.downloadBinary(url, timeout)
  }

  async updateGeoData(): Promise<{ success: boolean; updated: string[]; error?: string }> {
    return this.downloader.updateGeoData()
  }

  async checkUpdate(channel?: CoreChannel): Promise<CoreUpdateStatus> {
    const targetChannel = channel ?? this.settingService.getSettings().kernel.channel ?? 'stable'
    const pending = this.checking.get(targetChannel)
    if (pending) return pending

    this.setStatus({ state: 'checking' })

    const checking = (async (): Promise<CoreUpdateStatus> => {
      try {
        const info = await this.getInfo()
        let release: GithubReleasePayload

        if (targetChannel === 'alpha') {
          release = await this.fetchGithub<GithubReleasePayload>('/releases/tags/Prerelease-Alpha')
        } else {
          release = await this.fetchGithub<GithubReleasePayload>('/releases/latest')
        }

        const asset = matchMihomoAsset(release.assets, process.platform, process.arch)
        if (!asset) {
          throw new Error(`No compatible Mihomo binary found in ${release.tag_name} for ${process.platform}-${process.arch}`)
        }
        const assetUrl = new URL(asset.browser_download_url)
        if (assetUrl.protocol !== 'https:' || assetUrl.hostname !== 'github.com' || assetUrl.port ||
          assetUrl.username || assetUrl.password || !assetUrl.pathname.startsWith('/MetaCubeX/mihomo/releases/download/')) {
          throw new Error('Core release archive must belong to the official Mihomo repository')
        }

        let sha256 = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest ?? '')?.[1].toLowerCase()
        // Try checksums.txt asset
        const checksumsAsset = release.assets.find((a) => a.name === 'checksums.txt')
        if (!sha256 && checksumsAsset) {
          try {
            const checksumsData = await this.fetchText(checksumsAsset.browser_download_url, 10_000)
            const parsed = parseChecksumsTxt(checksumsData)
            sha256 = parsed.get(asset.name)
          } catch (checksumErr) {
            logger.warn(`Failed to fetch checksums.txt: ${String(checksumErr)}`)
          }
        }

        if (!sha256 && release.body) {
          sha256 = parseChecksumFromBody(release.body, asset.name) ?? undefined
        }

        // Determine release version and build
        let remoteVersion = release.tag_name
        let remoteBuild: string | undefined

        if (targetChannel === 'alpha') {
          const versionAsset = release.assets.find((a) => a.name === 'version.txt')
          if (versionAsset) {
            try {
              const versionData = await this.fetchText(versionAsset.browser_download_url, 5000)
              const txt = versionData.trim()
              if (txt) {
                remoteVersion = txt
                remoteBuild = extractBuildIdentifier(txt, asset.name)
              }
            } catch {
              // fallback to asset name
            }
          }
          if (!remoteBuild) {
            remoteBuild = extractBuildIdentifier(asset.name, asset.name)
          }
        }

        const currentInstalledVersion = targetChannel === 'alpha' ? info.alphaVersion : info.stableVersion
        const currentInstalledBuild = targetChannel === 'alpha' ? info.alphaBuild : info.stableBuild

        const isInstalled = targetChannel === 'alpha' ? info.alphaInstalled : true
        const isSameVersion = isInstalled && currentInstalledVersion === remoteVersion
        const isSameBuild = !remoteBuild || (isInstalled && currentInstalledBuild === remoteBuild)

        let status: CoreUpdateStatus
        if (isInstalled && isSameVersion && isSameBuild) {
          status = {
            state: 'up-to-date',
            version: remoteVersion,
            build: remoteBuild
          }
        } else {
          status = {
            state: 'available',
            version: remoteVersion,
            build: remoteBuild,
            releaseName: release.name || release.tag_name,
            downloadUrl: asset.browser_download_url,
            sha256,
            releaseDate: release.published_at || release.created_at
          }
        }

        this.setStatus(status)
        return status
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logger.error('Core update check failed', err)
        const errorStatus: CoreUpdateStatus = { state: 'error', message }
        this.setStatus(errorStatus)
        return errorStatus
      }
    })().finally(() => {
      this.checking.delete(targetChannel)
    })

    this.checking.set(targetChannel, checking)
    return checking
  }

  private enqueueOperation(action: () => Promise<CoreVersionInfo>): Promise<CoreVersionInfo> {
    const task = this.operation.then(action).catch(error => {
      const message = error instanceof Error ? error.message : String(error)
      const rolledBack = error instanceof Error && 'rolledBack' in error && error.rolledBack === true
      this.setStatus({ state: 'error', message, rolledBack })
      throw error
    })
    this.operation = task.catch(() => {})
    return task
  }

  installCore(channel: CoreChannel): Promise<CoreVersionInfo> {
    return this.enqueueOperation(() => this.installCoreNow(channel))
  }

  private async installCoreNow(channel: CoreChannel): Promise<CoreVersionInfo> {
    const updateCheck = await this.checkUpdate(channel)
    if (updateCheck.state === 'error') {
      throw new Error(updateCheck.message)
    }

    // Reuse an installed or bundled binary when this channel is already current.
    if (updateCheck.state === 'up-to-date') {
      return this.switchChannelNow(channel)
    }

    if (updateCheck.state !== 'available') {
      throw new Error('No core update available for download')
    }

    const { downloadUrl, sha256: expectedSha256, version: remoteVersion, build: remoteBuild } = updateCheck
    await installVerifiedCoreArchive(
      {
        downloader: this.downloader,
        setStatus: status => this.setStatus(status),
        readMetadata: () => this.readMetadata(),
        recoverInstallation: target => this.recoverInstallation(target),
        switchBinary: (...args) => this.switchBinary(...args)
      },
      {
        channel,
        downloadUrl,
        expectedSha256: expectedSha256 ?? '',
        remoteVersion,
        remoteBuild,
        previousChannel: this.settingService.getSettings().kernel.channel ?? 'stable'
      }
    )

    this.setStatus({ state: 'installed', version: remoteVersion, build: remoteBuild })
    return await this.getInfo()
  }

  switchChannel(channel: CoreChannel): Promise<CoreVersionInfo> {
    return this.enqueueOperation(() => this.switchChannelNow(channel))
  }

  private async switchChannelNow(channel: CoreChannel): Promise<CoreVersionInfo> {
    const paths = getAppPaths()
    const ext = process.platform === 'win32' ? '.exe' : ''
    const targetBinary = channel === 'alpha'
      ? path.join(paths.coresDir, 'alpha', `mihomo${ext}`)
      : path.join(paths.coresDir, 'stable', `mihomo${ext}`)

    const hasBinary = fs.existsSync(targetBinary)
    const effectiveBinary = hasBinary
      ? targetBinary
      : (channel === 'stable' ? paths.coreBinaryPath : null)

    if (!effectiveBinary || !fs.existsSync(effectiveBinary)) {
      // Binary for this channel is not installed yet: download and install it!
      logger.info(`Core binary for channel ${channel} not found locally; initiating download...`)
      return await this.installCoreNow(channel)
    }

    this.setStatus({ state: 'testing' })
    try {
      await this.switchBinary(channel, effectiveBinary)
      const metadata = this.readMetadata()
      metadata.activeChannel = channel
      this.writeMetadata(metadata)
      const info = await this.getInfo()
      this.setStatus({ state: 'installed', version: info.installedVersion, build: info.installedBuild })
      return info
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const rolledBack = err instanceof Error && 'rolledBack' in err && err.rolledBack === true
      this.setStatus({ state: 'error', message, rolledBack })
      throw err
    }
  }
}
