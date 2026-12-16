import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc'
import { validateIpcArguments } from './argument-validation'

const TRAY_ALLOWED_CHANNELS = new Set<string>([
  IPC_CHANNELS.APP_GET_BOOT_SNAPSHOT,
  IPC_CHANNELS.APP_GET_SETTINGS,
  IPC_CHANNELS.APP_COPY_TO_CLIPBOARD,
  IPC_CHANNELS.APP_TRAY_RENDERER_READY,
  IPC_CHANNELS.APP_TRAY_SET_ROUTING_TYPE,
  IPC_CHANNELS.APP_TRAY_SET_ROUTING_MODE,
  IPC_CHANNELS.APP_SHOW_MAIN_WINDOW,
  IPC_CHANNELS.APP_QUIT,
  IPC_CHANNELS.KERNEL_GET_STATUS,
  IPC_CHANNELS.KERNEL_START,
  IPC_CHANNELS.KERNEL_STOP,
  IPC_CHANNELS.KERNEL_RESTART,
  IPC_CHANNELS.SYSPROXY_GET_STATUS,
  IPC_CHANNELS.PROFILE_GET_ACTIVE,
  IPC_CHANNELS.MIHOMO_GET_PROXIES,
  IPC_CHANNELS.MIHOMO_SELECT_PROXY,
  IPC_CHANNELS.THEME_GET_CUSTOM_THEMES,
  IPC_CHANNELS.WINDOW_SET_TITLEBAR_OVERLAY
])

interface RendererSource {
  getMainWindow(): BrowserWindow | null
  getTrayWindow?: () => BrowserWindow | null
  getRendererUrl(): string
  getTrayWindowUrl?: () => string
}

function sameDocument(actual: string, expected: string): boolean {
  try {
    const source = new URL(actual)
    const target = new URL(expected)
    // Query parameters and hash routes do not change the trusted document.
    source.search = target.search = ''
    source.hash = target.hash = ''
    return source.href === target.href
  } catch { return false }
}

/** Every invocation rechecks the current window, main frame and document. */
export function createTrustedRegistrar(ipc: Pick<IpcMain, 'handle'>, source: RendererSource) {
  return function handle<Args extends unknown[], Result>(channel: string,
    callback: (event: IpcMainInvokeEvent, ...args: Args) => Result) {
    ipc.handle(channel, (event, ...args: Args) => {
      const mainWindow = source.getMainWindow()
      const candidates = [mainWindow, source.getTrayWindow?.() ?? null]
      const win = candidates.find((candidate) =>
        candidate && !candidate.isDestroyed() && !candidate.webContents.isDestroyed() &&
        event.sender === candidate.webContents
      )
      if (!win || !event.senderFrame || event.senderFrame !== win.webContents.mainFrame) {
        throw new Error('Untrusted IPC sender')
      }
      const isMain = win === mainWindow
      const expectedUrl = isMain ? source.getRendererUrl() : source.getTrayWindowUrl?.()
      if (!expectedUrl || !sameDocument(event.senderFrame.url, expectedUrl)) {
        throw new Error('Untrusted IPC sender')
      }
      if (!isMain && !TRAY_ALLOWED_CHANNELS.has(channel)) {
        throw new Error('Untrusted IPC sender')
      }
      validateIpcArguments(channel, args)
      return callback(event, ...args)
    })
  }
}

export type TrustedRegistrar = ReturnType<typeof createTrustedRegistrar>
