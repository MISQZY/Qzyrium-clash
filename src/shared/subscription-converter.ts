import yaml from 'yaml'
import {
  type ProxyNodeConfig,
  type StandardUriContext,
  createTransportOptions,
  decodeBase64Safe,
  parseStandardUriContext
} from './subscription/uri-utils'
import {
  parseShadowsocksRUri,
  parseShadowsocksUri,
  parseSnellUri,
  parseSocksHttpUri
} from './subscription/parsers-legacy'
import {
  parseHysteria2Uri,
  parseHysteriaUri,
  parseTuicUri,
  parseWireGuardUri
} from './subscription/parsers-modern'
import {
  parseTrojanUri,
  parseVlessUri,
  parseVmessUri
} from './subscription/parsers-v2ray'

export type { ProxyNodeConfig, StandardUriContext }
export {
  createTransportOptions,
  decodeBase64Safe,
  parseHysteria2Uri,
  parseHysteriaUri,
  parseShadowsocksRUri,
  parseShadowsocksUri,
  parseSnellUri,
  parseSocksHttpUri,
  parseStandardUriContext,
  parseTrojanUri,
  parseTuicUri,
  parseVlessUri,
  parseVmessUri,
  parseWireGuardUri
}

type UriParser = (uri: string) => ProxyNodeConfig | null

const URI_PARSER_REGISTRY: ReadonlyArray<{ pattern: RegExp; parse: UriParser }> = [
  { pattern: /^ssr:\/\//i, parse: parseShadowsocksRUri },
  { pattern: /^ss:\/\//i, parse: parseShadowsocksUri },
  { pattern: /^vmess:\/\//i, parse: parseVmessUri },
  { pattern: /^vless:\/\//i, parse: parseVlessUri },
  { pattern: /^trojan:\/\//i, parse: parseTrojanUri },
  { pattern: /^(?:hysteria2|hy2):\/\//i, parse: parseHysteria2Uri },
  { pattern: /^hysteria:\/\//i, parse: parseHysteriaUri },
  { pattern: /^(?:wireguard|wg):\/\//i, parse: parseWireGuardUri },
  { pattern: /^snell:\/\//i, parse: parseSnellUri },
  { pattern: /^tuic:\/\//i, parse: parseTuicUri },
  { pattern: /^(?:socks5h?|socks|https?):\/\//i, parse: parseSocksHttpUri }
]

export function parseProxyUri(rawLine: string): ProxyNodeConfig | null {
  const line = rawLine.trim()
  if (!line || line.startsWith('#')) return null

  for (const entry of URI_PARSER_REGISTRY) {
    if (entry.pattern.test(line)) {
      return entry.parse(line)
    }
  }

  return null
}

export function parseProxyList(text: string): ProxyNodeConfig[] {
  const lines = text.split(/\r?\n/)
  const proxies: ProxyNodeConfig[] = []

  for (const line of lines) {
    const parsed = parseProxyUri(line)
    if (parsed) {
      proxies.push(parsed)
    }
  }

  return proxies
}

function reserveUniqueName(base: string, occupiedLower: Set<string>): string {
  let name = base
  for (let suffix = 1; occupiedLower.has(name.toUpperCase()); suffix++) name = `${base} (${suffix})`
  occupiedLower.add(name.toUpperCase())
  return name
}

// Mihomo installs these policies and its synthetic GLOBAL selector in the proxy namespace.
const BUILTIN_PROXY_NAMES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL'])

export function deduplicateProxyNames(nodes: ProxyNodeConfig[]): void {
  const names = nodes.map(node => typeof node.name === 'string' && node.name.trim()
    ? node.name.trim() : `${node.server}:${node.port}`)
  // Preserve original names even when they match a suffix generated for an earlier duplicate.
  const occupied = new Set([...BUILTIN_PROXY_NAMES, ...names.map(name => name.toUpperCase())])
  const seen = new Set(BUILTIN_PROXY_NAMES)
  for (const [index, node] of nodes.entries()) {
    const name = names[index]
    const key = name.toUpperCase()
    node.name = seen.has(key) ? reserveUniqueName(name, occupied) : name
    seen.add(node.name.toUpperCase())
  }
}

export function convertSubscriptionToClashYaml(content: string): string {
  return normalizeSubscription(content).content
}

export function normalizeSubscription(content: string): { content: string; config?: Record<string, unknown> } {
  if (!content || typeof content !== 'string') return { content }

  const trimmed = content.trim()
  if (!trimmed) return { content }

  // 1. Check if content is already valid Clash/Mihomo YAML with proxy or rule definitions
  try {
    const parsed = yaml.parse(content)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (['proxies', 'proxy-providers', 'proxy-groups', 'rules', 'rule-providers'].some((k) => k in parsed)) {
        return { content, config: parsed }
      }
    }
  } catch {
    // Continue to Base64 / URI checks
  }

  // 2. Try decoding as Base64
  let candidateText = trimmed
  const decoded = decodeBase64Safe(trimmed)
  if (decoded) {
    try {
      const parsedDecoded = yaml.parse(decoded)
      if (parsedDecoded && typeof parsedDecoded === 'object' && !Array.isArray(parsedDecoded)) {
        if (['proxies', 'proxy-providers', 'proxy-groups', 'rules', 'rule-providers'].some((k) => k in parsedDecoded)) {
          return { content: decoded, config: parsedDecoded }
        }
      }
    } catch {
      // Decoded payload is not YAML
    }
    candidateText = decoded
  }

  // 3. Try parsing proxy URIs from candidate text (either decoded Base64 or raw text)
  const proxies = parseProxyList(candidateText)
  if (proxies.length > 0) {
    deduplicateProxyNames(proxies)
    const proxyNames = proxies.map((p) => p.name)
    const occupied = new Set(proxyNames.map(name => name.toUpperCase()))
    const selectGroupName = reserveUniqueName('PROXY', occupied)
    const autoGroupName = reserveUniqueName('AUTO', occupied)
    const config = {
      proxies,
      'proxy-groups': [
        {
          name: selectGroupName,
          type: 'select',
          proxies: [autoGroupName, ...proxyNames]
        },
        {
          name: autoGroupName,
          type: 'url-test',
          url: 'https://www.gstatic.com/generate_204',
          interval: 300,
          tolerance: 50,
          proxies: [...proxyNames]
        }
      ],
      rules: [
        `MATCH,${selectGroupName}`
      ]
    }
    return { content: yaml.stringify(config) }
  }

  return { content }
}
