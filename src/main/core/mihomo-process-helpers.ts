import { ChildProcess, execFile } from 'child_process'
import axios from 'axios'
import { getSystemBinary } from '../utils/system-binaries'

export function terminateChildProcess(
  child: ChildProcess,
  isCurrentChild: () => boolean,
  force = false
): void {
  if (process.platform === 'win32' && child.pid) {
    try {
      execFile(
        getSystemBinary('taskkill.exe'),
        ['/pid', String(child.pid), '/t', '/f'],
        { windowsHide: true },
        (error) => {
          if (!force && error && isCurrentChild()) child.kill()
        }
      )
    } catch {
      if (!force) child.kill()
    }
    return
  }
  child.kill(force ? 'SIGKILL' : 'SIGTERM')
}

export async function waitForControllerReady(options: {
  port: number
  secret: string
  isCurrent: () => boolean
  isPrematurelyExited: () => boolean
  getExitCode: () => number | null
  onReady: () => void
  onTimeout: () => void
}): Promise<void> {
  const { port, secret, isCurrent, isPrematurelyExited, getExitCode, onReady, onTimeout } = options
  const deadline = Date.now() + 15_000
  const headers = secret ? { Authorization: `Bearer ${secret}` } : undefined
  let attempt = 0

  while (isCurrent() && Date.now() < deadline) {
    if (isPrematurelyExited()) {
      throw new Error(`Mihomo process terminated prematurely with exit code ${getExitCode()}`)
    }
    try {
      const { data } = await axios.get(`http://127.0.0.1:${port}/version`, {
        proxy: false,
        timeout: 500,
        headers
      })
      if (isCurrent() && typeof data?.version === 'string') {
        // The controller accepts requests before configuration (including TUN)
        // finishes loading. Wait for the proxy registry before publishing running.
        const { data: registry } = await axios.get(`http://127.0.0.1:${port}/proxies`, {
          proxy: false,
          timeout: 500,
          headers
        })
        if (isCurrent() && Array.isArray(registry?.proxies?.GLOBAL?.all)) {
          onReady()
          return
        }
      }
    } catch { /* The controller may still be loading its configuration. */ }
    if (isCurrent()) {
      const intervalMs = attempt++ < 8 ? 50 : 150
      await new Promise<void>((resolve) => setTimeout(resolve, intervalMs))
    }
  }

  if (isPrematurelyExited()) {
    throw new Error(`Mihomo process terminated prematurely with exit code ${getExitCode()}`)
  }
  onTimeout()
  throw new Error('Mihomo controller did not become ready within 15 seconds')
}
