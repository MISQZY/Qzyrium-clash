import { app } from 'electron'
import { isProcessElevated } from './elevation'
import { createElevateTaskSync, tryRunElevateTask } from './elevate-task'
import { readElevationState, recordElevationAttempt, rememberElevation } from './elevation-state'

function extractAdminRestartPid(): number | null {
  for (const arg of process.argv) {
    if (arg.startsWith('--admin-restart=')) {
      const val = parseInt(arg.slice('--admin-restart='.length), 10)
      if (!isNaN(val) && val > 0) return val
    }
  }
  return null
}

function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms))
  } catch {
    const start = Date.now()
    while (Date.now() - start < ms) { /* fallback */ }
  }
}

export function waitForAdminRelaunchExit(): number | null {
  const adminRestartPid = extractAdminRestartPid()
  if (adminRestartPid) {
    console.info(`Detected admin relaunch from process ${adminRestartPid}. Waiting for old instance to exit...`)
    const startTime = Date.now()
    while (Date.now() - startTime < 4000) {
      try {
        process.kill(adminRestartPid, 0)
        sleepSync(100)
      } catch {
        break
      }
    }
  }
  return adminRestartPid
}

export function handleWindowsAdminElevation(adminRestartPid: number | null): boolean {
  const useAdminLaunch =
    process.platform === 'win32' &&
    app.isPackaged &&
    !process.argv.includes('--noadmin') &&
    !process.argv.includes('noadmin') &&
    !process.argv.includes('--no-admin-task')
  if (!useAdminLaunch) return false

  if (isProcessElevated()) {
    rememberElevation()
    try {
      createElevateTaskSync()
    } catch {
      // Ignore background task creation errors
    }
    return false
  }

  if (!adminRestartPid) {
    const needsAdminLaunch = readElevationState()
    try {
      if (tryRunElevateTask(process.argv.slice(1))) {
        if (typeof recordElevationAttempt === 'function') recordElevationAttempt()
        app.exit(0)
        process.exit(0)
      }
    } catch {
      // First unprivileged launch before task is created, continue normal execution
    }
    return needsAdminLaunch
  }

  return false
}

export function acquireSingleInstanceLock(adminRestartPid: number | null): boolean {
  const isUpdated = process.argv.includes('--updated')
  let gotTheLock = app.requestSingleInstanceLock()
  if (!gotTheLock && (adminRestartPid || isUpdated)) {
    const retryStart = Date.now()
    while (!gotTheLock && Date.now() - retryStart < 5000) {
      sleepSync(200)
      gotTheLock = app.requestSingleInstanceLock()
    }
  }
  return gotTheLock
}
