import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { validateIpcArguments } from './argument-validation'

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
      const expectedUrl = win === mainWindow ? source.getRendererUrl() : source.getTrayWindowUrl?.()
      if (!expectedUrl || !sameDocument(event.senderFrame.url, expectedUrl)) {
        throw new Error('Untrusted IPC sender')
      }
      validateIpcArguments(channel, args)
      return callback(event, ...args)
    })
  }
}

export type TrustedRegistrar = ReturnType<typeof createTrustedRegistrar>
