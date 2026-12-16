import {
  type ProxyNodeConfig,
  cleanServerHost,
  createTransportOptions,
  decodeBase64Safe,
  isInsecureParamEnabled,
  isValidPort,
  parseStandardUriContext,
  safeDecodeURIComponent
} from './uri-utils'

export function parseVmessUri(uri: string): ProxyNodeConfig | null {
  try {
    const raw = uri.replace(/^vmess:\/\//i, '').trim()
    const decoded = decodeBase64Safe(raw)
    if (!decoded) return null
    const json = JSON.parse(decoded) as Record<string, unknown>

    const server = cleanServerHost(String(json.add || json.address || ''))
    const port = Number(json.port)
    const uuid = String(json.id || '')
    if (!server || !isValidPort(port) || !uuid) return null

    const name = safeDecodeURIComponent(String(json.ps || '')).trim() || `${server}:${port}`
    const cipher = String(json.scy || json.cipher || 'auto')
    const alterId = Number(json.aid || 0)
    const network = String(json.net || 'tcp').toLowerCase()
    const isTls = json.tls === 'tls' || json.tls === true || json.tls === '1'
    const sni = json.sni ? String(json.sni) : (json.host ? String(json.host) : undefined)

    const node: ProxyNodeConfig = {
      name,
      type: 'vmess',
      server,
      port,
      uuid,
      alterId,
      cipher,
      udp: true,
      tls: isTls,
      network
    }

    if (sni) node.servername = sni
    if (json.alpn) {
      node.alpn = Array.isArray(json.alpn) ? json.alpn : String(json.alpn).split(',')
    }
    if (json.fp) node['client-fingerprint'] = String(json.fp)
    if (json.verify_cert === false || json.allowInsecure === '1' || json.allowInsecure === true || json['skip-cert-verify'] === true) {
      node['skip-cert-verify'] = true
    }

    if (network === 'ws') {
      node['ws-opts'] = {
        path: String(json.path || '/'),
        ...(json.host ? { headers: { Host: String(json.host) } } : {})
      }
    } else if (network === 'grpc') {
      node['grpc-opts'] = {
        'grpc-service-name': String(json.path || json.serviceName || '')
      }
    } else if (network === 'h2') {
      node['h2-opts'] = {
        host: json.host ? String(json.host).split(',').map((s) => s.trim()) : undefined,
        path: String(json.path || '/')
      }
    } else if (network === 'http') {
      node['http-opts'] = {
        path: json.path ? [String(json.path)] : undefined,
        headers: json.host ? { Host: [String(json.host)] } : undefined
      }
    } else if (network === 'httpupgrade') {
      node['httpupgrade-opts'] = {
        path: String(json.path || '/'),
        ...(json.host ? { headers: { Host: String(json.host) } } : {})
      }
    } else if (network === 'xhttp' || network === 'splithttp') {
      node['xhttp-opts'] = {
        path: String(json.path || '/'),
        ...(json.host ? { headers: { Host: String(json.host) } } : {}),
        ...(json.mode ? { mode: String(json.mode) } : {})
      }
    }

    return node
  } catch {
    return null
  }
}

export function parseVlessUri(uri: string): ProxyNodeConfig | null {
  try {
    const ctx = parseStandardUriContext(uri, 443)
    if (!ctx || !ctx.url.username) return null
    const { server, port, name, params } = ctx
    const uuid = ctx.url.username

    const security = params.get('security')?.toLowerCase() || (['1', 'tls', 'true'].includes(params.get('tls')?.toLowerCase() ?? '') ? 'tls' : 'none')
    const pbk = params.get('pbk')
    if (security === 'reality' && !pbk) return null
    const network = params.get('type')?.toLowerCase() || 'tcp'
    const flow = params.get('flow')
    const sni = params.get('sni') || params.get('host')
    const fp = params.get('fp')
    const sid = params.get('sid')
    const insecure = isInsecureParamEnabled(params)

    const node: ProxyNodeConfig = {
      name,
      type: 'vless',
      server,
      port,
      uuid,
      udp: true,
      network,
      ...createTransportOptions(network, params)
    }

    if (flow) node.flow = flow

    if (security === 'tls' || security === 'reality') {
      node.tls = true
      if (sni) node.servername = sni
      if (fp) node['client-fingerprint'] = fp
      if (insecure) node['skip-cert-verify'] = true
      if (security === 'reality' && pbk) {
        node['reality-opts'] = {
          'public-key': pbk,
          ...(sid ? { 'short-id': sid } : {})
        }
      }
    }

    const packetEncoding = params.get('packetEncoding') || params.get('packet-encoding')
    if (packetEncoding) node['packet-encoding'] = packetEncoding
    const alpn = params.get('alpn')
    if (alpn) node.alpn = alpn.split(',').map((s) => s.trim())

    return node
  } catch {
    return null
  }
}

export function parseTrojanUri(uri: string): ProxyNodeConfig | null {
  try {
    const ctx = parseStandardUriContext(uri, 443)
    if (!ctx || !ctx.url.username) return null
    const { server, port, name, params } = ctx
    const password = safeDecodeURIComponent(ctx.url.username)
    if (!password) return null

    const sni = params.get('sni') || params.get('peer')
    const alpn = params.get('alpn')
    const network = params.get('type')?.toLowerCase() || 'tcp'
    const fp = params.get('fp')
    const insecure = isInsecureParamEnabled(params)

    const node: ProxyNodeConfig = {
      name,
      type: 'trojan',
      server,
      port,
      password,
      udp: true,
      network,
      ...createTransportOptions(network, params)
    }

    if (sni) node.sni = sni
    if (alpn) node.alpn = alpn.split(',').map((s) => s.trim())
    if (fp) node['client-fingerprint'] = fp
    if (insecure) node['skip-cert-verify'] = true

    return node
  } catch {
    return null
  }
}
