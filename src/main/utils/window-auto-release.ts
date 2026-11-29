import type { BrowserWindow } from 'electron'

export interface AutoReleaseHost {
  isEnabled: () => boolean
  getMinutes: () => number
  getWindow: () => BrowserWindow | null
  isReady: () => boolean
  isQuitting: () => boolean
  isCoreOnly: () => boolean
  onRelease: () => void
  now?: () => number
  setTimer?: typeof setTimeout
  clearTimer?: typeof clearTimeout
}

export class WindowAutoReleaseScheduler {
  private timer?: ReturnType<typeof setTimeout>
  private revision = 0
  private hiddenSince: number | null = null

  constructor(private host: AutoReleaseHost) {}

  cancel(reset = true): void {
    const clear = this.host.clearTimer ?? clearTimeout
    if (this.timer) clear(this.timer)
    this.timer = undefined
    this.revision++
    if (reset) this.hiddenSince = null
  }

  refresh = (retryDelay = 0): void => {
    this.cancel(false)
    const window = this.host.getWindow()
    if (
      this.host.isQuitting() ||
      this.host.isCoreOnly() ||
      !this.host.isEnabled() ||
      !window ||
      window.isDestroyed() ||
      window.isVisible()
    ) {
      return
    }
    const now = this.host.now ?? (() => Date.now())
    const schedule = this.host.setTimer ?? setTimeout
    this.hiddenSince ??= now()
    const minutes = this.host.getMinutes()
    const delay = Math.max(retryDelay, Math.max(1, Math.min(1440, minutes)) * 60_000 - (now() - this.hiddenSince))
    const revision = this.revision
    this.timer = schedule(() => {
      this.timer = undefined
      void this.tryAutoRelease(window, revision)
    }, delay)
    this.timer?.unref()
  }

  private async tryAutoRelease(window: BrowserWindow, revision: number): Promise<void> {
    const current = () =>
      revision === this.revision &&
      !this.host.isQuitting() &&
      !this.host.isCoreOnly() &&
      this.host.getWindow() === window &&
      !window.isDestroyed() &&
      !window.isVisible()
    if (!current()) return
    try {
      // Preserve pending imports, editors and unsaved drafts in a hidden window.
      const idle = this.host.isReady() && await window.webContents.executeJavaScript(
        `!document.querySelector('[role="dialog"], [role="alertdialog"], [data-unsaved-changes="true"], [aria-busy="true"]')`
      )
      if (!current()) return
      if (idle === true) this.host.onRelease()
      else this.refresh(30_000)
    } catch {
      if (current()) this.refresh(30_000)
    }
  }
}
