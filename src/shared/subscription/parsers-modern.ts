import {
  type ProxyNodeConfig,
  isInsecureParamEnabled,
  parseStandardUriContext,
  safeDecodeURIComponent
} from './uri-utils'

export function parseWireGuardUri(uri: string): ProxyNodeConfig | null {
  try {
    const ctx = parseStandardUriContext(uri, 51820, 'WireGuard-')
    if (!ctx) return null
    const { url, server, port, name, params } = ctx
    const privateKey = safeDecodeURIComponent(url.username)
    if (!privateKey) return null

    const publicKey = params.get('publickey') || params.get('public-key') || params.get('pk')
    const ipRaw = params.get('ip') || params.get('address')
    const presharedKey = params.get('pre-shared-key') || params.get('presharedkey') || params.get('preshared-key') || params.get('psk')
    const mtu = params.get('mtu') ? Number(params.get('mtu')) : undefined
    const reserved = params.get('reserved')

    if (!publicKey || !ipRaw) return null

    const ipList = ipRaw.split(',').map((s) => s.trim().replace(/\/\d+$/, '')).filter(Boolean)
    const ipv4 = ipList.find((addr) => !addr.includes(':')) || ipList[0]
    const ipv6 = ipList.find((addr) => addr.includes(':'))

    const node: ProxyNodeConfig = {
      name,
      type: 'wireguard',
      server,
      port,
      ip: ipv4,
      'public-key': publicKey,
      'private-key': privateKey,
      udp: true
    }

    if (ipv6) node.ipv6 = ipv6
    if (presharedKey) node['pre-shared-key'] = presharedKey
    if (mtu && !isNaN(mtu)) node.mtu = mtu
    if (reserved) {
      try {
        const cleanReserved = reserved.replace(/^\[|\]$/g, '')
        const parts = cleanReserved.split(',').map((v) => parseInt(v.trim(), 10)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 255)
        if (parts.length > 0) node.reserved = parts
      } catch {}
    }

    return node
  } catch {
    return null
  }
}

export function parseHysteriaUri(uri: string): ProxyNodeConfig | null {
  try {
    const ctx = parseStandardUriContext(uri, 443, 'Hysteria-')
    if (!ctx) return null
    const { url, server, port, name, params } = ctx

    const auth = params.get('auth') || url.username || ''
    const peer = params.get('peer') || params.get('sni')
    const rawUp = params.get('up') || params.get('upmbps')
    const rawDown = params.get('down') || params.get('downmbps')
    const up = rawUp && /^\d+$/.test(rawUp) ? `${rawUp} Mbps` : rawUp
    const down = rawDown && /^\d+$/.test(rawDown) ? `${rawDown} Mbps` : rawDown
    const obfs = params.get('obfs')
    const obfsParam = params.get('obfsParam') || params.get('obfs-param')
    const insecure = isInsecureParamEnabled(params)
    const alpn = params.get('alpn')
    const protocol = params.get('protocol') || 'udp'

    const node: ProxyNodeConfig = {
      name,
      type: 'hysteria',
      server,
      port,
      protocol,
      udp: true
    }

    if (auth) node['auth-str'] = auth
    if (up) node.up = up
    if (down) node.down = down
    if (obfs && obfs.toLowerCase() !== 'none') node.obfs = obfs
    if (obfsParam) node['obfs-param'] = obfsParam
    if (peer) node.sni = peer
    if (insecure) node['skip-cert-verify'] = true
    if (alpn) node.alpn = alpn.split(',').map((s) => s.trim())

    return node
  } catch {
    return null
  }
}

export function parseHysteria2Uri(uri: string): ProxyNodeConfig | null {
  try {
    let cleanUri = uri.replace(/^hy2:\/\//i, 'hysteria2://')
    let ports: string | undefined
    // Support port ranges or port hopping list in URI authority, e.g. host:20000-30000 or host:20000,20001
    // WHATWG URL constructor rejects non-integer ports.
    const portRangeMatch = /^(hysteria2:\/\/[^/?#]*?):(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)(?=[/?#]|$)/i.exec(cleanUri)
    if (portRangeMatch && (portRangeMatch[2].includes('-') || portRangeMatch[2].includes(','))) {
      ports = portRangeMatch[2]
      const firstPort = parseInt(ports.split(/[,-]/)[0], 10) || 443
      cleanUri = `${portRangeMatch[1]}:${firstPort}${cleanUri.slice(portRangeMatch[0].length)}`
    }
    const ctx = parseStandardUriContext(cleanUri, 443)
    if (!ctx) return null
    const { url, server, port, name, params } = ctx
    const password = safeDecodeURIComponent(url.password ? `${url.username}:${url.password}` : url.username)
    if (!password) return null

    const sni = params.get('sni')
    const obfs = params.get('obfs')
    const obfsPassword = params.get('obfs-password')
    const insecure = isInsecureParamEnabled(params)
    const alpn = params.get('alpn')
    const up = params.get('up') || params.get('upmbps')
    const down = params.get('down') || params.get('downmbps')
    const fingerprint = params.get('pinSHA256') || params.get('pinsha256')
    const mport = params.get('mport') || params.get('ports')
    if (mport) ports = mport

    const node: ProxyNodeConfig = {
      name,
      type: 'hysteria2',
      server,
      port,
      password,
      udp: true
    }

    if (ports) node.ports = ports
    if (sni) node.sni = sni
    if (alpn) node.alpn = alpn.split(',').map((s) => s.trim())
    if (up) node.up = /^\d+$/.test(up) ? `${up} Mbps` : up
    if (down) node.down = /^\d+$/.test(down) ? `${down} Mbps` : down
    if (fingerprint) node.fingerprint = fingerprint
    if (obfs && obfs.toLowerCase() !== 'none') {
      node.obfs = obfs
      if (obfsPassword) node['obfs-password'] = obfsPassword
    }
    if (insecure) node['skip-cert-verify'] = true

    return node
  } catch {
    return null
  }
}

export function parseTuicUri(uri: string): ProxyNodeConfig | null {
  try {
    const ctx = parseStandardUriContext(uri, 443)
    if (!ctx || !ctx.url.username) return null
    const { server, port, name, params } = ctx
    const uuid = ctx.url.username
    const password = ctx.url.password ? safeDecodeURIComponent(ctx.url.password) : undefined

    const sni = params.get('sni')
    const congestion = params.get('congestion_control') || params.get('congestion-control')
    const udpRelayMode = params.get('udp_relay_mode') || params.get('udp-relay-mode')
    const alpn = params.get('alpn')
    const insecure = isInsecureParamEnabled(params)
    const rawDisableSni = (params.get('disable_sni') || params.get('disable-sni'))?.toLowerCase()
    const disableSni = rawDisableSni === '1' || rawDisableSni === 'true'

    const node: ProxyNodeConfig = {
      name,
      type: 'tuic',
      server,
      port,
      uuid,
      udp: true,
      'ip-version': 'prefer-ipv4'
    }

    if (password) node.password = password
    if (sni) node.sni = sni
    if (congestion) node['congestion-controller'] = congestion
    if (udpRelayMode) node['udp-relay-mode'] = udpRelayMode
    if (alpn) node.alpn = alpn.split(',').map((s) => s.trim())
    if (insecure) node['skip-cert-verify'] = true
    if (disableSni) node['disable-sni'] = true

    return node
  } catch {
    return null
  }
}
