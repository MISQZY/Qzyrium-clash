import { execFile } from 'node:child_process'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { type CoreChannel, extractBuildIdentifier } from '@shared/core-version'
import { prepareExecutableForExecution } from '../utils/executable-security'
import { writeFileAtomic } from '../utils/atomicWrite'
import { logger } from '../utils/logger'
import { getAppPaths } from '../utils/paths'

const runFile = promisify(execFile)

export interface CoreChannelMetadata {
  version: string
  build?: string
  sha256?: string
  installedAt: string
}

export interface CoresMetadata {
  activeChannel: CoreChannel
  stable?: CoreChannelMetadata
  alpha?: CoreChannelMetadata
}

export interface InstallationJournal {
  previousChannel: CoreChannel
  hadBinary: boolean
  metadata: CoresMetadata
  committed: boolean
}

export function getCoreInstallationPaths(channel: CoreChannel) {
  const directory = path.join(getAppPaths().coresDir, channel)
  return {
    binary: path.join(directory, process.platform === 'win32' ? 'mihomo.exe' : 'mihomo'),
    backup: path.join(directory, 'mihomo.backup'),
    journal: path.join(directory, 'installation.json')
  }
}

export function getCoresMetadataPath(): string {
  return path.join(getAppPaths().coresDir, 'metadata.json')
}

export function readCoresMetadata(defaultChannel: CoreChannel): CoresMetadata {
  const file = getCoresMetadataPath()
  try {
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as CoresMetadata
    }
  } catch (err) {
    logger.warn(`Failed to parse cores metadata: ${String(err)}`)
  }
  return { activeChannel: defaultChannel }
}

export function writeCoresMetadata(metadata: CoresMetadata, throwOnError = false): void {
  const file = getCoresMetadataPath()
  try {
    const payload = JSON.stringify(metadata, null, 2)
    if (typeof writeFileAtomic === 'function') {
      writeFileAtomic(file, payload, 'utf-8')
    } else {
      fs.writeFileSync(file, payload, 'utf8')
    }
  } catch (err) {
    logger.error('Failed to write cores metadata', err)
    if (throwOnError) throw err
  }
}

export async function recoverCoreInstallation(
  channel: CoreChannel,
  onRollbackChannel: (previousChannel: CoreChannel) => Promise<void>
): Promise<void> {
  const paths = getCoreInstallationPaths(channel)
  if (!fs.existsSync(paths.journal)) return
  let journal: InstallationJournal
  try {
    journal = JSON.parse(fs.readFileSync(paths.journal, 'utf8')) as InstallationJournal
    if (!['stable', 'alpha'].includes(journal.previousChannel) || typeof journal.hadBinary !== 'boolean' ||
      typeof journal.committed !== 'boolean' || !journal.metadata || typeof journal.metadata !== 'object') {
      throw new Error(`Invalid ${channel} core installation journal`)
    }
  } catch (err) {
    logger.error(`Corrupt ${channel} core installation journal; quarantining to prevent startup failure`, err)
    await fsPromises.rename(paths.journal, `${paths.journal}.corrupt.${Date.now()}`).catch(async () => {
      await fsPromises.unlink(paths.journal).catch(() => {})
    })
    return
  }
  if (!journal.committed) {
    if (fs.existsSync(paths.backup)) {
      if (fs.existsSync(paths.binary)) await fsPromises.unlink(paths.binary)
      await fsPromises.rename(paths.backup, paths.binary)
    } else if (!journal.hadBinary) {
      if (fs.existsSync(paths.binary)) await fsPromises.unlink(paths.binary)
    } else if (!fs.existsSync(paths.binary)) {
      throw new Error(`Cannot recover the previous ${channel} core: binary and backup are missing`)
    }
    await onRollbackChannel(journal.previousChannel)
    writeCoresMetadata(journal.metadata)
    logger.warn(`Recovered interrupted ${channel} core installation`)
  } else if (fs.existsSync(paths.backup)) {
    await fsPromises.unlink(paths.backup)
  }
  await fsPromises.unlink(paths.journal)
}

export async function inspectCoreBinary(binaryPath: string): Promise<{ version: string; build?: string; raw: string }> {
  try {
    if (!fs.existsSync(binaryPath)) return { version: 'unknown', raw: '' }
    const executable = prepareExecutableForExecution(binaryPath, 'core')
    const { stdout } = await runFile(executable, ['-v'], {
      windowsHide: true, timeout: 5000,
      ...(executable !== binaryPath ? { cwd: path.dirname(executable) } : {})
    })
    const raw = stdout.trim()
    const match = /Mihomo\s+(?:Meta\s+)?([^\s]+)(?:.*?((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+[^\r\n]+))?/i.exec(raw)
    const version = match?.[1] || raw.split('\n')[0].trim()
    const build = match?.[2] ? extractBuildIdentifier(raw) : undefined
    return { version, build: build ?? extractBuildIdentifier(version), raw }
  } catch (err) {
    logger.warn(`Failed to inspect binary at ${binaryPath}: ${String(err)}`)
    return { version: 'unknown', raw: '' }
  }
}
