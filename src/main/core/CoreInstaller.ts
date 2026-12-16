import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import AdmZip from 'adm-zip'
import type { CoreChannel, CoreUpdateStatus } from '@shared/core-version'
import type { KernelService } from '../services/KernelService'
import { writeFileAtomicAsync } from '../utils/atomicWrite'
import { registerVerifiedCore } from '../utils/executable-security'
import { grantLinuxCoreCapabilities } from '../utils/linux-core-capabilities'
import { logger } from '../utils/logger'
import { getAppPaths } from '../utils/paths'
import type { CoreDownloadClient } from './CoreDownloadClient'
import {
  type CoresMetadata,
  type InstallationJournal,
  getCoreInstallationPaths,
  writeCoresMetadata
} from './CoreMetadataStore'

export interface CoreInstallParams {
  channel: CoreChannel
  downloadUrl: string
  expectedSha256: string
  remoteVersion: string
  remoteBuild?: string
  previousChannel: CoreChannel
}

export interface CoreInstallerHost {
  downloader: CoreDownloadClient
  setStatus: (status: CoreUpdateStatus) => void
  readMetadata: () => CoresMetadata
  recoverInstallation: (channel: CoreChannel) => Promise<void>
  switchBinary: (...args: Parameters<KernelService['switchCoreBinary']>) => Promise<void>
}

const MAX_EXTRACTED_CORE_BYTES = 256 * 1024 * 1024

export function unpackCoreArchive(archiveBuffer: Buffer, downloadUrl: string): Buffer {
  if (downloadUrl.endsWith('.zip')) {
    const zip = new AdmZip(archiveBuffer)
    const exeEntry = zip.getEntries().find((entry) => !entry.isDirectory && entry.entryName.toLowerCase().endsWith('.exe'))
    if (!exeEntry) {
      throw new Error('Downloaded zip archive does not contain a Mihomo executable')
    }
    if (exeEntry.header.size > MAX_EXTRACTED_CORE_BYTES) {
      throw new Error(`Extracted Mihomo binary exceeds maximum allowed size (${MAX_EXTRACTED_CORE_BYTES} bytes)`)
    }
    const extracted = exeEntry.getData()
    if (extracted.byteLength > MAX_EXTRACTED_CORE_BYTES) {
      throw new Error(`Extracted Mihomo binary exceeds maximum allowed size (${MAX_EXTRACTED_CORE_BYTES} bytes)`)
    }
    return extracted
  }
  if (downloadUrl.endsWith('.gz')) {
    return zlib.gunzipSync(archiveBuffer, { maxOutputLength: MAX_EXTRACTED_CORE_BYTES })
  }
  throw new Error(`Unsupported archive format: ${downloadUrl}`)
}

export async function installVerifiedCoreArchive(host: CoreInstallerHost, params: CoreInstallParams): Promise<void> {
  const { channel, downloadUrl, expectedSha256, remoteVersion, remoteBuild, previousChannel } = params
  if (!expectedSha256 || !/^[a-f0-9]{64}$/i.test(expectedSha256)) {
    throw new Error('No trusted SHA-256 checksum available for the core archive')
  }

  const paths = getAppPaths()
  const ext = process.platform === 'win32' ? '.exe' : ''
  const channelDir = path.join(paths.coresDir, channel)
  const targetBinary = path.join(channelDir, `mihomo${ext}`)

  host.setStatus({ state: 'downloading', percent: 0, version: remoteVersion, build: remoteBuild })
  logger.info(`Downloading Mihomo core for channel ${channel} from ${downloadUrl}...`)

  const archiveData = await host.downloader.downloadBinary(downloadUrl, 120_000, (progress) => {
    if (progress.total) {
      const percent = Math.min(100, Math.max(0, Math.round((progress.loaded / progress.total) * 100)))
      host.setStatus({ state: 'downloading', percent, version: remoteVersion, build: remoteBuild })
    }
  })

  const archiveBuffer = Buffer.from(archiveData)
  const actualSha256 = createHash('sha256').update(archiveBuffer).digest('hex')
  if (expectedSha256.toLowerCase() !== actualSha256.toLowerCase()) {
    const error = new Error(
      `SHA-256 verification mismatch for ${path.basename(downloadUrl)}: expected ${expectedSha256}, got ${actualSha256}`
    )
    logger.error(error.message)
    host.setStatus({ state: 'error', message: error.message })
    throw error
  }

  const executableBytes = unpackCoreArchive(archiveBuffer, downloadUrl)

  // Only archive bytes authenticated against official release metadata may
  // authorize a new elevated runtime copy. User metadata is never authority.
  registerVerifiedCore(executableBytes)

  await fsPromises.mkdir(channelDir, { recursive: true })
  const tempPath = path.join(channelDir, `mihomo-${randomUUID()}.tmp`)

  try {
    await fsPromises.writeFile(tempPath, executableBytes, {
      mode: process.platform === 'win32' ? 0o644 : 0o755
    })
    await grantLinuxCoreCapabilities(tempPath)

    host.setStatus({ state: 'testing', version: remoteVersion })

    const installation = getCoreInstallationPaths(channel)
    let journal: InstallationJournal | undefined
    await host.switchBinary(channel, tempPath, {
      promote: async () => {
        // Write intent before either rename so startup can recover every crash window.
        await host.recoverInstallation(channel)
        journal = {
          previousChannel,
          hadBinary: fs.existsSync(targetBinary),
          metadata: host.readMetadata(),
          committed: false
        }
        await writeFileAtomicAsync(installation.journal, JSON.stringify(journal))
        if (fs.existsSync(targetBinary)) {
          await fsPromises.rename(targetBinary, installation.backup)
        }
        await fsPromises.rename(tempPath, targetBinary)
        return targetBinary
      },
      rollback: () => host.recoverInstallation(channel),
      commit: async () => {
        if (!journal) throw new Error('Core installation journal is missing')
        const metadata = host.readMetadata()
        metadata.activeChannel = channel
        metadata[channel] = {
          version: remoteVersion,
          build: remoteBuild,
          sha256: actualSha256,
          installedAt: new Date().toISOString()
        }
        writeCoresMetadata(metadata, true)
        await writeFileAtomicAsync(installation.journal, JSON.stringify({ ...journal, committed: true }))
      }
    })
    await host.recoverInstallation(channel).catch(error =>
      logger.warn(`Core installed; cleanup will retry at startup: ${String(error)}`)
    )
  } catch (switchError) {
    if (fs.existsSync(tempPath)) {
      await fsPromises.unlink(tempPath).catch(() => {})
    }
    const message = switchError instanceof Error ? switchError.message : String(switchError)
    const rolledBack = switchError instanceof Error && 'rolledBack' in switchError && switchError.rolledBack === true
    host.setStatus({ state: 'error', message, rolledBack })
    throw switchError
  }
}
