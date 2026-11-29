import {
  type ProxyNodeConfig,
  cleanServerHost,
  decodeBase64Safe,
  isInsecureParamEnabled,
  isValidPort,
  parseStandardUriContext,
  safeDecodeURIComponent
} from './uri-utils'

export function parseShadowsocksUri(uri: string): ProxyNodeConfig | null {
  try {
    const hashIndex = uri.indexOf('#')
    const rawFragment = hashIndex !== -1 ? uri.slice(hashIndex + 1) : ''
    const withoutFragment = hashIndex !== -1 ? uri.slice(0, hashIndex) : uri
    const name = safeDecodeURIComponent(rawFragment).trim()

    const body = withoutFragment.replace(/^ss:\/\//i, '')
    const [mainPart, queryString] = body.split('?')
    let queryParams = new URLSearchParams(queryString || '')

    let cipher = ''
    let password = ''
    let server = ''
    let port = 0

    if (mainPart.includes('@')) {
      const atIndex = mainPart.lastIndexOf('@')
      const userInfoPart = mainPart.slice(0, atIndex)
      const serverPortPart = mainPart.slice(atIndex + 1).replace(/\/$/, '')

      if (userInfoPart.includes(':')) {
        const colonIndex = userInfoPart.indexOf(':')
        cipher = safeDecodeURIComponent(userInfoPart.slice(0, colonIndex))
        password = safeDecodeURIComponent(userInfoPart.slice(colonIndex + 1))
      } else {
        const decodedUserInfo = decodeBase64Safe(userInfoPart)
        if (!decodedUserInfo || !decodedUserInfo.includes(':')) return null
        const colonIndex = decodedUserInfo.indexOf(':')
        cipher = decodedUserInfo.slice(0, colonIndex)
        password = decodedUserInfo.slice(colonIndex + 1)
      }

      const lastColon = serverPortPart.lastIndexOf(':')
      if (lastColon === -1) return null
      server = cleanServerHost(serverPortPart.slice(0, lastColon))
      port = Number(serverPortPart.slice(lastColon + 1))
    } else {
      const decoded = decodeBase64Safe(mainPart)
      if (!decoded || !decoded.includes('@')) return null
      const atIndex = decoded.lastIndexOf('@')
      const userInfoPart = decoded.slice(0, atIndex)
      let serverPortPart = decoded.slice(atIndex + 1).replace(/\/.*$/, '')
      const qIndex = serverPortPart.indexOf('?')
      if (qIndex !== -1) {
        if (!queryString) queryParams = new URLSearchParams(serverPortPart.slice(qIndex + 1))
        serverPortPart = serverPortPart.slice(0, qIndex)
      }
      const hIndex = serverPortPart.indexOf('#')
      if (hIndex !== -1) {
        serverPortPart = serverPortPart.slice(0, hIndex)
      }

      const colonIndex = userInfoPart.indexOf(':')
      if (colonIndex === -1) return null
      cipher = userInfoPart.slice(0, colonIndex)
      password = userInfoPart.slice(colonIndex + 1)

      const lastColon = serverPortPart.lastIndexOf(':')
      if (lastColon === -1) return null
      server = cleanServerHost(serverPortPart.slice(0, lastColon))
      port = Number(serverPortPart.slice(lastColon + 1))
    }

    if (!server || !isValidPort(port) || !cipher || !password) {
      return null
    }

    const node: ProxyNodeConfig = {
      name: name || `${server}:${port}`,
      type: 'ss',
      server,
      port,
      cipher,
      password,
      udp: true
    }

    const plugin = queryParams.get('plugin')
    if (plugin) {
      const [pluginName, ...pluginOpts] = plugin.split(';')
      node.plugin = ['obfs-local', 'simple-obfs'].includes(pluginName) ? 'obfs' : pluginName
      const opts: Record<string, unknown> = {}
      for (const opt of pluginOpts) {
        const separator = opt.indexOf('=')
        const key = (separator === -1 ? opt : opt.slice(0, separator)).trim()
        // URLSearchParams has already decoded the plugin value; preserve '=' inside options.
        if (key) opts[key] = separator === -1 ? true : opt.slice(separator + 1)
      }
      if (node.plugin === 'obfs') {
        if (opts.obfs !== undefined) opts.mode = opts.obfs
        if (opts['obfs-host'] !== undefined) opts.host = opts['obfs-host']
        delete opts.obfs
        delete opts['obfs-host']
      }
      if (node.plugin === 'v2ray-plugin') opts.mode ??= 'websocket'
      if (Object.keys(opts).length) node['plugin-opts'] = opts
    }

    return node
  } catch {
    return null
  }
}

export function parseSnellUri(uri: string): ProxyNodeConfig | null {
  try {
    const ctx = parseStandardUriContext(uri, 0, 'Snell-')
    if (!ctx) return null
    const { url, server, port, name, params } = ctx
    const psk = safeDecodeURIComponent(url.username)
    if (!psk) return null

    const version = params.get('version') ? Number(params.get('version')) : 1
    const obfs = params.get('obfs')
    const obfsHost = params.get('obfs-host')

    const node: ProxyNodeConfig = {
      name,
      type: 'snell',
      server,
      port,
      psk,
      version: isNaN(version) ? 1 : version,
      udp: true
    }

    if (obfs) {
      node['obfs-opts'] = {
        mode: obfs,
        ...(obfsHost ? { host: obfsHost } : {})
      }
    }

    return node
  } catch {
    return null
  }
}

export function parseSocksHttpUri(uri: string): ProxyNodeConfig | null {
  try {
    const scheme = (uri.split('://')[0] || '').toLowerCase()
    const isHttps = scheme === 'https'
    const isHttp = isHttps || scheme === 'http'
    const defaultPort = isHttps ? 443 : isHttp ? 80 : 0
    const ctx = parseStandardUriContext(uri, defaultPort, isHttp ? (isHttps ? 'HTTPS-' : 'HTTP-') : '')
    if (!ctx) return null
    const { url, server, port, name, params } = ctx

    const type = isHttp ? 'http' : 'socks5'
    const node: ProxyNodeConfig = {
      name,
      type,
      server,
      port
    }

    if (url.username) node.username = safeDecodeURIComponent(url.username)
    if (url.password) node.password = safeDecodeURIComponent(url.password)

    if (isHttps) {
      node.tls = true
      const sni = params.get('sni') || params.get('peer')
      if (sni) node.sni = sni
      if (isInsecureParamEnabled(params)) node['skip-cert-verify'] = true
    }

    return node
  } catch {
    return null
  }
}

export function parseShadowsocksRUri(uri: string): ProxyNodeConfig | null {
  try {
    const raw = uri.replace(/^ssr:\/\//i, '').trim()
    const decoded = decodeBase64Safe(raw)
    if (!decoded) return null

    const questionIndex = decoded.indexOf('/?')
    const mainPart = questionIndex !== -1 ? decoded.slice(0, questionIndex) : decoded
    const queryPart = questionIndex !== -1 ? decoded.slice(questionIndex + 2) : ''

    const parts = mainPart.split(':')
    if (parts.length < 6) return null

    const server = cleanServerHost(parts[0])
    const port = Number(parts[1])
    const protocol = parts[2]
    const cipher = parts[3]
    const obfs = parts[4]
    const password = decodeBase64Safe(parts[5]) || parts[5]

    if (!server || !isValidPort(port) || !cipher || !password) return null

    const params = new URLSearchParams(queryPart)
    const rawRemarks = params.get('remarks')
    const name = (rawRemarks ? decodeBase64Safe(rawRemarks) : null) || `${server}:${port}`
    const protoParam = params.get('protoparam')
    const obfsParam = params.get('obfsparam')

    const node: ProxyNodeConfig = {
      name,
      type: 'ssr',
      server,
      port,
      cipher,
      password,
      protocol,
      obfs,
      udp: true
    }

    if (protoParam) node['protocol-param'] = decodeBase64Safe(protoParam) || protoParam
    if (obfsParam) node['obfs-param'] = decodeBase64Safe(obfsParam) || obfsParam

    return node
  } catch {
    return null
  }
}
