import { ChildProcess, execFile } from 'child_process'
import net from 'node:net'
import axios from 'axios'
import { getSystemBinary } from '../utils/system-binaries'
import { KernelOperationError } from '../utils/kernel-failure'

export function assertLocalPortAvailable(port: number, host = '127.0.0.1', label = 'port'): Promise<void> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        reject(new KernelOperationError('port-in-use', `listen tcp ${host}:${port}: bind: address already in use (${label})`))
      } else if (error.code === 'EACCES' || error.code === 'EPERM') {
        reject(new KernelOperationError('permission', `listen tcp ${host}:${port}: bind: permission denied (${label})`))
      } else {
        // Non-bind probe errors (e.g. unsupported address family) should not block core startup.
        resolve()
      }
    })
    server.listen({ host, port, exclusive: true }, () => {
      server.close(() => resolve())
    })
  })
}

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
          if (error && isCurrentChild()) child.kill()
        }
      )
    } catch {
      if (isCurrentChild()) child.kill()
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
  getStartupError?: () => string | null
  onReady: () => void
  onTimeout: () => void
}): Promise<void> {
  const { port, secret, isCurrent, isPrematurelyExited, getExitCode, getStartupError, onReady, onTimeout } = options
  const deadline = Date.now() + 15_000
  const headers = secret ? { Authorization: `Bearer ${secret}` } : undefined
  let attempt = 0

  while (isCurrent() && Date.now() < deadline) {
    const startupError = getStartupError?.()
    if (startupError) {
      throw new Error(startupError)
    }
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
        const lateStartupError = getStartupError?.()
        if (lateStartupError) {
          throw new Error(lateStartupError)
        }
        if (isCurrent() && Array.isArray(registry?.proxies?.GLOBAL?.all)) {
          onReady()
          return
        }
      }
    } catch {
      const startupError = getStartupError?.()
      if (startupError) throw new Error(startupError)
      /* The controller may still be loading its configuration. */
    }
    if (isCurrent()) {
      const intervalMs = attempt++ < 8 ? 50 : 150
      await new Promise<void>((resolve) => setTimeout(resolve, intervalMs))
    }
  }

  const finalStartupError = getStartupError?.()
  if (finalStartupError) {
    throw new Error(finalStartupError)
  }
  if (isPrematurelyExited()) {
    throw new Error(`Mihomo process terminated prematurely with exit code ${getExitCode()}`)
  }
  onTimeout()
  throw new Error('Mihomo controller did not become ready within 15 seconds')
}
