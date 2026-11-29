import { app } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { AppConfig } from '@shared/app-config'
import { renderingSwitches } from '@shared/rendering-policy'
import { normalizeSettings } from '@shared/settings-config'
import { SUBSCRIPTION_IMPORT_SCHEMES } from '@shared/clash-url'
import { logger } from './logger'

export function resolveBootUserData(): void {
  const customUserData =
    process.env?.QZYRIUM_USER_DATA ||
    process.argv.find((arg) => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length)

  if (customUserData) {
    try {
      const resolvedUserData = path.isAbsolute(customUserData)
        ? customUserData
        : path.resolve(app.getAppPath() || process.cwd(), customUserData)
      app.setPath('userData', resolvedUserData)
    } catch { /* Use default path */ }
    return
  }

  // Ensure seamless userData directory compatibility with legacy qzyrium-vpn path
  try {
    const appData = app.getPath('appData')
    const legacyDir = path.join(appData, 'qzyrium-vpn')
    const currentDir = app.getPath('userData')
    if (!existsSync(currentDir) && existsSync(legacyDir)) {
      app.setPath('userData', legacyDir)
    }
  } catch { /* Use default path */ }
}

export function readBootSettings(userDataDir = app.getPath('userData')): AppConfig | undefined {
  for (const name of ['settings.json', 'settings.json.bak']) {
    try {
      return normalizeSettings(JSON.parse(readFileSync(path.join(userDataDir, name), 'utf8')))
    } catch { /* Match SettingService recovery before Chromium starts. */ }
  }
  return undefined
}

export function applyBootRenderingSwitches(): AppConfig | undefined {
  let lowMemoryMode = false
  let isolateGpu = false
  let bootSettings: AppConfig | undefined
  try {
    bootSettings = readBootSettings()
    lowMemoryMode = bootSettings?.general.lowMemoryMode === true
    isolateGpu = bootSettings?.general.isolateGpu === true || (typeof process !== 'undefined' && process.argv?.includes('--isolate-gpu'))
    // Memory saving must retain GPU composition for interactive Windows resize.
    if (bootSettings?.general.disableGpu === true) {
      app.disableHardwareAcceleration()
    }
  } catch {
    // First launch and settings recovery use accelerated rendering by default.
    if (typeof process !== 'undefined' && process.argv?.includes('--isolate-gpu')) {
      isolateGpu = true
    }
  }

  for (const [name, value] of renderingSwitches(process.platform, lowMemoryMode, isolateGpu)) {
    app.commandLine.appendSwitch(name, value)
  }
  app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp')
  return bootSettings
}

export function registerAppProtocolClients(): void {
  for (const scheme of SUBSCRIPTION_IMPORT_SCHEMES) {
    try {
      if (process.defaultApp) {
        if (process.argv.length >= 2) {
          app.setAsDefaultProtocolClient(scheme, process.execPath, [path.resolve(process.argv[1])])
        }
      } else if (!app.isDefaultProtocolClient(scheme)) {
        app.setAsDefaultProtocolClient(scheme)
      }
    } catch (err) {
      logger.warn(`Failed to register protocol client for ${scheme}: ${String(err)}`)
    }
  }
}
