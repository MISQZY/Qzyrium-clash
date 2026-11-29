import { execFile, execFileSync } from 'child_process'
import path from 'path'
import { existsSync } from 'fs'
import { promisify } from 'util'
import { app } from 'electron'
import { logger } from './logger'
import { checkElevateTask, tryRunElevateTask } from './elevate-task'
import { getSystemBinary } from './system-binaries'
import { runElevatedViaWscript } from './wscript-elevation'

const execFileAsync = promisify(execFile)

let cachedElevated: boolean | null = null
let pendingElevatedCheck: Promise<boolean> | null = null

export function isProcessElevated(): boolean {
  if (cachedElevated !== null) return cachedElevated

  if (process.platform !== 'win32') {
    cachedElevated = process.getuid ? process.getuid() === 0 : false
    return cachedElevated
  }

  try {
    const fltmc = getSystemBinary('fltmc.exe')
    execFileSync(fltmc, [], { stdio: 'ignore', windowsHide: true })
    cachedElevated = true
    return true
  } catch {
    // fltmc fails with exit code 1 when not elevated
  }

  try {
    const whoami = getSystemBinary('whoami.exe')
    const out = execFileSync(whoami, ['/groups'], { encoding: 'utf8', windowsHide: true })
    cachedElevated = out.includes('S-1-16-12288') || out.includes('S-1-16-16384')
  } catch {
    cachedElevated = false
  }

  return cachedElevated
}

/** Non-blocking elevation check for IPC handlers so the main event loop stays responsive. */
export async function isProcessElevatedAsync(): Promise<boolean> {
  if (cachedElevated !== null) return cachedElevated
  if (pendingElevatedCheck) return pendingElevatedCheck

  pendingElevatedCheck = (async () => {
    if (process.platform !== 'win32') {
      cachedElevated = process.getuid ? process.getuid() === 0 : false
      return cachedElevated
    }

    try {
      const fltmc = getSystemBinary('fltmc.exe')
      await execFileAsync(fltmc, [], { windowsHide: true })
      cachedElevated = true
      return true
    } catch {
      // fltmc fails with exit code 1 when not elevated
    }

    try {
      const whoami = getSystemBinary('whoami.exe')
      const { stdout } = await execFileAsync(whoami, ['/groups'], { encoding: 'utf8', windowsHide: true })
      cachedElevated = stdout.includes('S-1-16-12288') || stdout.includes('S-1-16-16384')
    } catch {
      cachedElevated = false
    }

    return cachedElevated
  })().finally(() => {
    pendingElevatedCheck = null
  })

  return pendingElevatedCheck
}

export function restartAsAdmin(): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      const electronApp = app
      if (!electronApp) {
        resolve(false)
        return
      }

      if (process.platform !== 'win32') {
        logger.warn('Administrator restart is supported only on Windows. On Linux, configure Mihomo network capabilities with setcap/polkit.')
        resolve(false)
        return
      }

      const portableExe = process.env?.PORTABLE_EXECUTABLE_FILE
      const execPath = portableExe && existsSync(portableExe) ? portableExe : process.execPath
      const isPackaged = electronApp.isPackaged
      const workingDir = portableExe && process.env?.PORTABLE_EXECUTABLE_DIR && existsSync(process.env.PORTABLE_EXECUTABLE_DIR)
        ? process.env.PORTABLE_EXECUTABLE_DIR
        : (isPackaged ? path.dirname(execPath) : (electronApp.getAppPath() || process.cwd()))
      const appUserData = typeof electronApp.getPath === 'function' ? electronApp.getPath('userData') : ''

      const filteredArgs = (isPackaged ? process.argv.slice(1) : process.argv.slice(2))
        .filter((a: string) => !a.startsWith('--admin-restart'))
        .map((a: string) => {
          if (a.startsWith('--user-data-dir=') && appUserData) {
            return `--user-data-dir=${appUserData}`
          }
          return a
        })

      const rawArgs = isPackaged
        ? filteredArgs
        : (typeof electronApp.getAppPath === 'function' ? [electronApp.getAppPath(), ...filteredArgs] : filteredArgs)

      if (!isPackaged && appUserData && !rawArgs.some((a: string) => a.startsWith('--user-data-dir='))) {
        rawArgs.push(`--user-data-dir=${appUserData}`)
      }

      const args = [...rawArgs, `--admin-restart=${process.pid}`]

      // Release single-instance lock before launching elevated instance to avoid collision
      if (typeof electronApp.releaseSingleInstanceLock === 'function') {
        electronApp.releaseSingleInstanceLock()
      }

      // Try launching via the Task Scheduler bypass task first (no UAC prompt, no PowerShell)
      // Only for packaged applications: in development, the scheduled task points to the installed app!
      if (isPackaged) {
        try {
          if (checkElevateTask() && tryRunElevateTask(args)) {
            electronApp.exit(0)
            resolve(true)
            return
          }
        } catch (taskErr) {
          logger.warn(`Elevate task launch attempt failed, falling back to direct UAC elevation: ${String(taskErr)}`)
        }
      }

      // Native UAC elevation via Windows Script Host (prompts UAC for the executable itself, not PowerShell)
      void runElevatedViaWscript({ target: execPath, args, workingDir, windowStyle: 1 })
        .then(() => {
          electronApp.exit(0)
          resolve(true)
        })
        .catch((err: unknown) => {
          const exitCode = (err as { code?: number | string })?.code
          const message = err instanceof Error ? err.message : String(err)
          if (exitCode === 1223 || exitCode === '1223' || message.includes('1223')) {
            logger.info('User cancelled UAC elevation prompt')
          } else {
            logger.warn(`Failed to relaunch process as Administrator: ${String(err)}`)
          }
          if (typeof electronApp.requestSingleInstanceLock === 'function') {
            electronApp.requestSingleInstanceLock()
          }
          resolve(false)
        })
    } catch (err) {
      if (app && typeof app.requestSingleInstanceLock === 'function') {
        app.requestSingleInstanceLock()
      }
      logger.error('Failed to relaunch process as Administrator', err)
      resolve(false)
    }
  })
}
