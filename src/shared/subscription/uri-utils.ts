export interface ProxyNodeConfig extends Record<string, unknown> {
  name: string
  type: string
  server: string
  port: number
}

export function safeDecodeURIComponent(val: string): string {
  try {
    return decodeURIComponent(val)
  } catch {
    return val
  }
}

export function cleanServerHost(host: string): string {
  return host.replace(/^\[|\]$/g, '').trim()
}

function hasBinaryControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if ((code >= 0 && code <= 8) || code === 11 || code === 12 || (code >= 14 && code <= 31)) {
      return true
    }
  }
  return false
}

export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

export function isInsecureParamEnabled(params: URLSearchParams): boolean {
  for (const key of ['allow_insecure', 'allowInsecure', 'insecure', 'skip-cert-verify']) {
    const value = params.get(key)?.toLowerCase()
    if (value === '1' || value === 'true') return true
  }
  return false
}

export interface StandardUriContext {
  url: URL
  server: string
  port: number
  name: string
  params: URLSearchParams
}

export function parseStandardUriContext(
  uri: string,
  defaultPort = 443,
  defaultNamePrefix = ''
): StandardUriContext | null {
  try {
    const url = new URL(uri)
    const server = cleanServerHost(url.hostname)
    const port = Number(url.port || defaultPort)
    if (!server || !isValidPort(port)) return null
    const name = safeDecodeURIComponent(url.hash.replace(/^#/, '')).trim() || `${defaultNamePrefix}${server}:${port}`
    return { url, server, port, name, params: url.searchParams }
  } catch {
    return null
  }
}

export function createTransportOptions(network: string, params: URLSearchParams): Record<string, unknown> {
  const path = params.get('path') || '/'
  const host = params.get('host')
  const serviceName = params.get('serviceName')

  const opts: Record<string, unknown> = {}
  if (network === 'ws') {
    opts['ws-opts'] = {
      path,
      ...(host ? { headers: { Host: host } } : {})
    }
  } else if (network === 'grpc') {
    opts['grpc-opts'] = {
      'grpc-service-name': serviceName ?? params.get('path') ?? ''
    }
  } else if (network === 'httpupgrade') {
    opts['httpupgrade-opts'] = {
      path,
      ...(host ? { headers: { Host: host } } : {})
    }
  } else if (network === 'xhttp' || network === 'splithttp') {
    const xhttpMode = params.get('mode') || params.get('xhttp-mode')
    opts['xhttp-opts'] = {
      path,
      ...(host ? { headers: { Host: host } } : {}),
      ...(xhttpMode ? { mode: xhttpMode } : {})
    }
  }
  return opts
}

export function decodeBase64Safe(input: string): string | null {
  const cleaned = input.trim().replace(/\s+/g, '')
  if (cleaned.length < 2 || cleaned.replace(/=+$/, '').length % 4 === 1) return null
  if (!/^[A-Za-z0-9+/_-]+={0,3}$/.test(cleaned)) return null

  try {
    const normalized = cleaned.replace(/-/g, '+').replace(/_/g, '/')
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
    let decoded = ''
    if (typeof Buffer !== 'undefined') {
      decoded = Buffer.from(padded, 'base64').toString('utf8')
    } else if (typeof atob === 'function') {
      const binary = atob(padded)
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
      decoded = new TextDecoder('utf-8').decode(bytes)
    }
    if (!decoded || hasBinaryControlChars(decoded)) return null
    return decoded
  } catch {
    return null
  }
}
