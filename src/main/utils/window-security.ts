import { app, type BrowserWindow } from 'electron'
import path from 'path'
import { fileURLToPath } from 'url'
import { logger } from './logger'

export function attachWindowSecurityGuards(window: BrowserWindow, rendererEntryPath: string): void {
  window.webContents.on('will-attach-webview', (e) => {
    e.preventDefault()
  })

  // Deny unsolicited web API permissions, allowing trusted local clipboard reads
  window.webContents.session.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'clipboard-read' || permission === 'clipboard-sanitized-write')
  })
  window.webContents.session.setPermissionCheckHandler((_webContents, permission) => {
    return permission === 'clipboard-read' || permission === 'clipboard-sanitized-write'
  })
  window.webContents.setWebRTCIPHandlingPolicy?.('disable_non_proxied_udp')

  // Navigation security guards: block navigating the top frame or subframes away from app
  window.webContents.on('will-navigate', (event, navigationUrl) => {
    const devUrl = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
    if (devUrl) {
      try {
        const navOrigin = new URL(navigationUrl).origin
        const devOrigin = new URL(devUrl).origin
        if (navOrigin !== devOrigin) {
          event.preventDefault()
          logger.warn(`Blocked unauthorized navigation attempt to: ${navigationUrl}`)
        }
      } catch {
        event.preventDefault()
        logger.warn(`Blocked malformed navigation attempt: ${navigationUrl}`)
      }
      return
    }
    try {
      const parsed = new URL(navigationUrl)
      if (parsed.protocol !== 'file:' || path.resolve(fileURLToPath(parsed)) !== rendererEntryPath) {
        event.preventDefault()
        logger.warn(`Blocked unauthorized navigation attempt to: ${navigationUrl}`)
      }
    } catch {
      event.preventDefault()
      logger.warn(`Blocked malformed navigation attempt: ${navigationUrl}`)
    }
  })

  window.webContents.on('will-frame-navigate', (event) => {
    event.preventDefault()
  })
}
