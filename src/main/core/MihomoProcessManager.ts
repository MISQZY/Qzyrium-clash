import { ChildProcess, spawn } from 'child_process'
import { existsSync } from 'fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import yaml from 'yaml'
import { EventEmitter } from 'events'
import { CoreState, LogEntry } from '@shared/types'
import { getAppPaths, resolveCoreBinaryPath } from '../utils/paths'
import { logger } from '../utils/logger'
import { LogLines } from '../utils/log-lines'
import { parseMihomoLog } from '@shared/logs'
import { networkWatchdog } from '../utils/network-watchdog'
import { classifyKernelFailure, kernelFailureDetails, KernelOperationError } from '../utils/kernel-failure'
import type { KernelFailure, KernelFailureReason } from '@shared/kernel-failure'
import { ensureLinuxCoreCapabilities } from '../utils/linux-core-capabilities'
import { prepareExecutableForExecution } from '../utils/executable-security'
import { assertLocalPortAvailable, terminateChildProcess, waitForControllerReady } from './mihomo-process-helpers'

export class MihomoProcessManager extends EventEmitter {
  private childProcess: ChildProcess | null = null
  private state: CoreState = 'stopped'
  private binaryPath: string | null = null
  private customBinaryPath: string | null = null
  private explicitStop = false
  private startSequence = 0
  private failure: KernelFailure | null = null
  private failureOutput: string[] = []

  setBinaryPath(path: string | null): void {
    this.customBinaryPath = path
    this.binaryPath = path
  }

  getBinaryPath(): string | null {
    return this.customBinaryPath || this.binaryPath
  }

  getFailure(): KernelFailure | null { return this.failure }

  private reportFailure(error: unknown, context?: KernelFailureReason, exitCode?: number | null): void {
    if (this.failure) return
    this.failure = classifyKernelFailure(error, this.failureOutput, context, exitCode)
    logger.error(`Mihomo failure [${this.failure.reason}]${exitCode == null ? '' : `, exit code ${exitCode}`}\n${kernelFailureDetails(error, this.failureOutput)}`)
    this.emit('failure', this.failure)
  }

  constructor() {
    super()
  }

  getState(): CoreState {
    return this.state
  }

  private setState(newState: CoreState): void {
    if (this.state !== newState) {
      this.state = newState
      logger.info(`Mihomo core state changed to: ${newState}`)
      this.emit('state-change', newState)
    }
  }

  private async resolveBinaryPath(channel?: 'stable' | 'alpha'): Promise<string | null> {
    if (this.customBinaryPath && existsSync(this.customBinaryPath)) {
      this.binaryPath = this.customBinaryPath
      return this.binaryPath
    }
    const paths = getAppPaths()
    const resolved = typeof resolveCoreBinaryPath === 'function' ? resolveCoreBinaryPath(channel) : paths.coreBinaryPath
    if (resolved && existsSync(resolved)) {
      this.binaryPath = resolved
      return this.binaryPath
    }
    if (paths?.coreBinaryPath && existsSync(paths.coreBinaryPath)) {
      this.binaryPath = paths.coreBinaryPath
      return this.binaryPath
    }

    logger.warn(`Mihomo binary not found at ${resolved || paths?.coreBinaryPath}`)
    this.binaryPath = null
    return null
  }

  async assertPortsAvailable(controllerPort: number, configPath?: string): Promise<void> {
    await assertLocalPortAvailable(controllerPort, '127.0.0.1', 'external-controller')
    if (!configPath) return
    let parsed: Record<string, unknown> | null = null
    try {
      const raw = await fsPromises.readFile(configPath, 'utf8')
      const value = yaml.parse(raw)
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>
      }
    } catch {
      return
    }
    if (!parsed) return
    const host = parsed['allow-lan'] ? '0.0.0.0' : '127.0.0.1'
    for (const key of ['mixed-port', 'port', 'socks-port'] as const) {
      const port = parsed[key]
      if (typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535) {
        await assertLocalPortAvailable(port, host, key)
      }
    }
  }

  async start(
    workDir: string,
    configPath: string,
    controllerPort: number,
    secret: string,
    channelOrBinary?: string,
    lowMemoryMode = false
  ): Promise<void> {
    if (this.state === 'running' || this.state === 'starting') {
      logger.warn('Mihomo core is already running or starting')
      return
    }
    if (this.childProcess) {
      throw new Error('The previous Mihomo process has not stopped yet')
    }

    const sequence = ++this.startSequence
    this.failure = null
    this.failureOutput = []
    this.explicitStop = false
    this.setState('starting')

    const channel = (channelOrBinary === 'stable' || channelOrBinary === 'alpha') ? channelOrBinary : undefined
    if (channel) this.customBinaryPath = null
    else if (channelOrBinary) this.setBinaryPath(channelOrBinary)
    let binary = await this.resolveBinaryPath(channel)
    if (sequence !== this.startSequence || this.explicitStop || this.getState() !== 'starting') return
    if (!binary) {
      logger.warn('Cannot start Mihomo: executable is missing')
      const error = new KernelOperationError('missing-core', 'Mihomo core binary is missing')
      this.reportFailure(error)
      this.setState('error')
      const entry: LogEntry = {
        type: 'warning',
        payload: 'Mihomo executable is missing. Reinstall the application or check the bundled runtime resources.',
        time: new Date().toISOString(),
        source: 'mihomo'
      }
      logger.writeEntry(entry)
      this.emit('log', entry)
      throw error
    }

    const args = [
      '-d',
      workDir,
      '-f',
      configPath,
      '-ext-ctl',
      `127.0.0.1:${controllerPort}`
    ]

    logger.info(`Spawning Mihomo: ${binary} ${args.join(' ')}`)

    let exitedPrematurely = false
    let exitCode: number | null = null
    let spawnError: Error | undefined
    let startupListenError: string | null = null

    try {
      const linux = process.platform === 'linux'
      const paths = getAppPaths()
      const tun = linux ? (yaml.parse(await fsPromises.readFile(configPath, 'utf8')) as Record<string, unknown>)?.tun : undefined
      if (sequence !== this.startSequence || this.explicitStop || this.getState() !== 'starting') return
      if (linux && tun && (tun as Record<string, unknown>).enable) {
        binary = await ensureLinuxCoreCapabilities(binary)
      }
      if (sequence !== this.startSequence || this.explicitStop || this.getState() !== 'starting') return
      const command = linux ? process.execPath : prepareExecutableForExecution(binary, 'core')
      const launchArgs = linux ? [path.join(paths.geoFilesDir, 'linux-core-supervisor.cjs'), binary, JSON.stringify(tun ?? null), ...args] : args
      const goMemLimit = process.env.QZYRIUM_MIHOMO_MEMLIMIT?.trim() || (lowMemoryMode ? '32MiB' : '48MiB')
      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        GOGC: process.env.GOGC || (lowMemoryMode ? '20' : '35'),
        GOMEMLIMIT: process.env.GOMEMLIMIT || goMemLimit,
        ...(linux ? { ELECTRON_RUN_AS_NODE: '1' } : {})
      }
      const spawned = spawn(command, launchArgs, {
        windowsHide: true,
        ...(process.platform === 'win32' && command !== binary ? { cwd: path.dirname(command) } : {}),
        stdio: [linux ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        env: childEnv
      })
      this.childProcess = spawned

      const onPrematureExit = (code: number | null) => {
        if (this.startSequence === sequence && !this.explicitStop) {
          exitedPrematurely = true
          exitCode = code
        }
      }
      spawned.once('exit', onPrematureExit)

      const receiveLine = (line: string, fallback: string) => {
        if (this.childProcess !== spawned) return
        const entry = parseMihomoLog(line, fallback)
        if (!entry) return
        const payloadLower = entry.payload.toLowerCase()
        const isTunError = payloadLower.includes('start tun listening error') ||
          payloadLower.includes('configure tun interface') ||
          payloadLower.includes('create tun interface') ||
          payloadLower.includes('create tun device') ||
          payloadLower.includes('wintuncreateadapter') ||
          payloadLower.includes('wintunopenadapter') ||
          (payloadLower.includes('auto route') && payloadLower.includes('error'))
        const isListenError =
          payloadLower.includes('external controller listen error') ||
          /start (?:mixed|http|socks|redir|tproxy)[^:]*server error/i.test(entry.payload)
        if (isTunError || isListenError) entry.type = 'error'
        logger.writeEntry(entry)
        if (entry.type === 'error' || entry.type === 'warning') {
          this.failureOutput.push(entry.payload.slice(-2048))
          if (this.failureOutput.length > 20) this.failureOutput.shift()
        }
        this.emit('log', entry)
        if (isTunError) this.emit('tun-error', entry.payload)
        if (isListenError) {
          if (this.state === 'starting' && !startupListenError) {
            startupListenError = entry.payload
          } else if (this.state === 'running') {
            this.emit('listen-error', entry.payload)
          }
        }
      }
      const stdout = new LogLines((line) => receiveLine(line, 'info'))
      const stderr = new LogLines((line) => receiveLine(line, 'warning'))
      spawned.stdout?.on('data', (data: Buffer) => stdout.push(data))
      spawned.stderr?.on('data', (data: Buffer) => stderr.push(data))
      spawned.stdout?.on('end', () => stdout.end())
      spawned.stderr?.on('end', () => stderr.end())
      spawned.on('close', () => { stdout.end(); stderr.end() })

      spawned.on('error', (err) => {
        if (this.childProcess !== spawned) return
        spawnError = err
        logger.error('Failed to spawn Mihomo process', err)
        this.reportFailure(err)
        if (!spawned.pid) this.childProcess = null
        this.setState('error')
      })

      spawned.on('exit', (code, signal) => {
        logger.info(`Mihomo process exited with code ${code}, signal ${signal}`)
        if (this.childProcess !== spawned) return
        stdout.end(); stderr.end()
        this.childProcess = null
        if (!this.explicitStop) {
          this.reportFailure(new Error(`Mihomo exited unexpectedly, signal ${signal}`), 'crash', code)
          this.setState('error')
        } else if (this.state !== 'error') {
          this.setState('stopped')
        }
      })

      if (spawned.pid) {
        try {
          await networkWatchdog.trackCore(spawned.pid)
        } catch (error) {
          if (this.customBinaryPath) {
            logger.warn(`Network watchdog supervision is unavailable for custom Mihomo binary: ${String(error)}`)
          } else {
            throw new KernelOperationError('watchdog', kernelFailureDetails(error))
          }
        }
      }
      try {
        if (sequence !== this.startSequence || this.explicitStop) return
        if (spawnError) throw spawnError
        await this.waitForReady(
          spawned,
          controllerPort,
          secret,
          sequence,
          () => exitedPrematurely,
          () => exitCode,
          () => startupListenError
        )
        if (spawnError) throw spawnError
      } finally {
        spawned.removeListener('exit', onPrematureExit)
      }
    } catch (err) {
      if (sequence !== this.startSequence || this.explicitStop) return
      const failure = spawnError ?? err
      this.reportFailure(failure)
      this.setState('error')
      if (this.childProcess) {
        try { await this.stop(true) }
        catch (stopError) { logger.error('Failed to clean up unsuccessful Mihomo startup', stopError) }
      }
      this.setState('error')
      throw failure
    }
  }

  private async waitForReady(
    child: ChildProcess,
    port: number,
    secret: string,
    sequence: number,
    isPrematurelyExited: () => boolean,
    getExitCode: () => number | null,
    getStartupError?: () => string | null
  ): Promise<void> {
    try {
      await waitForControllerReady({
        port,
        secret,
        isCurrent: () => this.childProcess === child && !this.explicitStop && this.state === 'starting' && this.startSequence === sequence,
        isPrematurelyExited,
        getExitCode,
        getStartupError,
        onReady: () => this.setState('running'),
        onTimeout: () => {
          // An old probe must never change a replacement process's state.
          if (this.startSequence === sequence && !this.explicitStop && this.state === 'starting') {
            this.setState('error')
          }
        }
      })
    } catch (error) {
      if (this.startSequence !== sequence || this.explicitStop) return
      throw error
    }
  }

  cancelPendingStart(): void {
    this.startSequence++
    this.explicitStop = true
  }

  async stop(preserveErrorState = false): Promise<void> {
    this.startSequence++
    const child = this.childProcess
    if (!child) {
      if (!preserveErrorState) this.setState('stopped')
      return
    }

    this.explicitStop = true
    logger.info('Stopping Mihomo core process...')

    // Wait for this child's exit before a replacement can bind the same ports.
    // Keep the handle on failure so another start cannot orphan a live core.
    await new Promise<void>((resolve, reject) => {
      const onExit = () => { clearTimeout(timer); resolve() }
      const timer = setTimeout(() => {
        child.removeListener('exit', onExit)
        try {
          terminateChildProcess(child, () => this.childProcess === child, true)
        } catch {}
        if (this.childProcess === child) {
          this.setState('error')
        }
        reject(new Error('Timed out waiting for Mihomo to stop'))
      }, process.platform === 'linux' ? 65_000 : 5000)
      child.once('exit', onExit)
      try {
        terminateChildProcess(child, () => this.childProcess === child, false)
      } catch (err) {
        clearTimeout(timer)
        child.removeListener('exit', onExit)
        reject(err)
      }
    })
  }

  async restart(
    workDir: string,
    configPath: string,
    controllerPort: number,
    secret: string
  ): Promise<void> {
    await this.stop()
    await this.start(workDir, configPath, controllerPort, secret)
  }
}
