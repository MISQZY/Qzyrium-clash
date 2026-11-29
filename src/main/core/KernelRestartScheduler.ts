import type { CoreState } from '@shared/types'
import type { SettingService } from '../services/SettingService'
import { logger } from '../utils/logger'

export interface KernelRestartHost {
  getGeneralSettings: () => ReturnType<SettingService['getSettings']>['general']
  getStatus: () => CoreState
  enqueueLifecycle: (task: () => Promise<void>) => Promise<void>
  startCore: () => Promise<void>
  stopCore: () => Promise<void>
  recoverAfterWake: (isCurrent: () => boolean) => Promise<void>
}

export class KernelRestartScheduler {
  private desiredRunning = false
  private recoverySequence = 0
  private resumeTimer?: ReturnType<typeof setTimeout>
  private connectedBeforeSleep = false
  private restartTimer?: ReturnType<typeof setTimeout>
  private restartAttempts = 0
  private runningSince: number | null = null
  private suspended = false

  constructor(private host: KernelRestartHost) {}

  markStartRequested(): number {
    this.desiredRunning = true
    this.restartAttempts = 0
    this.cancelResume()
    return this.recoverySequence
  }

  markStopRequested(): void {
    this.desiredRunning = false
    this.cancelResume()
  }

  scheduleIfCurrent(sequence: number): void {
    if (sequence === this.recoverySequence) {
      this.scheduleCoreRestart()
    }
  }

  onProcessStateChange(state: CoreState): void {
    if (state === 'running') {
      this.runningSince = Date.now()
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
    } else if (state === 'error') {
      if (this.runningSince !== null && Date.now() - this.runningSince >= 60_000) {
        this.restartAttempts = 0
      }
      this.runningSince = null
      this.scheduleCoreRestart()
    }
  }

  scheduleCoreRestart(): void {
    const general = this.host.getGeneralSettings()
    if (!general.autoRestartCore || !this.desiredRunning || this.suspended || this.restartTimer || this.host.getStatus() === 'running') {
      return
    }
    if (this.restartAttempts >= (general.coreRestartMaxAttempts ?? 3)) {
      logger.warn('Automatic core restart attempt limit reached')
      return
    }
    const sequence = this.recoverySequence
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      const current = () =>
        this.desiredRunning &&
        !this.suspended &&
        sequence === this.recoverySequence &&
        !!this.host.getGeneralSettings().autoRestartCore
      if (!current()) return
      this.restartAttempts++
      logger.info(`Automatically restarting core (attempt ${this.restartAttempts})`)
      void this.host.enqueueLifecycle(async () => {
        if (!current()) return
        await this.host.stopCore()
        if (current()) await this.host.startCore()
      }).catch(error => {
        logger.error('Automatic core restart failed', error)
        if (current()) this.scheduleCoreRestart()
      })
    }, (general.coreRestartDelaySeconds ?? 5) * 1000)
    this.restartTimer.unref()
  }

  onSuspend = (): void => {
    this.suspended = true
    this.connectedBeforeSleep = this.desiredRunning && ['running', 'starting'].includes(this.host.getStatus())
    this.cancelResume()
  }

  onResume = (): void => {
    this.suspended = false
    this.cancelResume()
    const general = this.host.getGeneralSettings()
    if (this.host.getStatus() === 'error' && (!general.reconnectAfterSleep || !this.connectedBeforeSleep)) {
      this.scheduleCoreRestart()
    }
    if (!general.reconnectAfterSleep || !this.connectedBeforeSleep || !this.desiredRunning) return
    this.connectedBeforeSleep = false
    const sequence = this.recoverySequence
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = undefined
      void this.host.enqueueLifecycle(async () => {
        const current = () =>
          this.desiredRunning &&
          sequence === this.recoverySequence &&
          !!this.host.getGeneralSettings().reconnectAfterSleep
        if (!current()) return
        try {
          await this.host.recoverAfterWake(current)
        } catch {
          if (!current()) return
          logger.info('Recovering unresponsive core after wake-up')
          await this.host.stopCore()
          if (current()) await this.host.startCore()
        }
      }).catch(error => {
        logger.error('Connection recovery after wake-up failed', error)
        if (sequence === this.recoverySequence) this.scheduleCoreRestart()
      })
    }, (general.resumeDelaySeconds ?? 5) * 1000)
    this.resumeTimer.unref()
  }

  cancelResume(): void {
    this.recoverySequence++
    clearTimeout(this.restartTimer)
    this.restartTimer = undefined
    clearTimeout(this.resumeTimer)
    this.resumeTimer = undefined
  }
}
