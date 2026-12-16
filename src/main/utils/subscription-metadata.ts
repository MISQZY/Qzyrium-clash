import type { ProfileUserInfo } from '@shared/profile'
import { subscriptionName } from './subscription-name'

function parseUserInfo(header?: unknown): ProfileUserInfo | undefined {
  if (!header || typeof header !== 'string') return undefined
  const info: ProfileUserInfo = {}
  const pairs = header.split(';')
  for (const pair of pairs) {
    const [k, v] = pair.trim().split('=')
    if (!k || !v) continue
    const key = k.toLowerCase().trim()
    const num = Number(v.trim())
    if (Number.isFinite(num) && num >= 0 && num <= Number.MAX_SAFE_INTEGER) {
      if (key === 'upload') info.upload = num
      else if (key === 'download') info.download = num
      else if (key === 'total') info.total = num
      else if (key === 'expire') info.expire = num
    }
  }
  return Object.keys(info).length > 0 ? info : undefined
}

function getHeader(headers: Record<string, unknown> | undefined, key: string): string | undefined {
  if (!headers) return undefined
  const target = key.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      if (typeof v === 'string') return v
      if (Array.isArray(v) && typeof v[0] === 'string') return v[0]
    }
  }
  return undefined
}

function parseHttpsUrl(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  try {
    const url = new URL(trimmed)
    if (url.protocol === 'https:') return trimmed
  } catch {
    // Invalid URL
  }
  return undefined
}

const parseProfileLogo = parseHttpsUrl
const parseSupportUrl = parseHttpsUrl

function parseAnnounce(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  let text = raw.trim()
  if (!text) return undefined

  if (/^base64:/i.test(text)) {
    const encoded = text.slice(7).trim()
    try {
      const decoded = Buffer.from(encoded, 'base64').toString('utf8')
      if (decoded && !decoded.includes('\ufffd')) return decoded.trim()
    } catch {
      // fallback
    }
  }

  if (text.includes('%')) {
    try {
      text = decodeURIComponent(text)
    } catch {
      // keep original
    }
  }

  if (/^[A-Za-z0-9+/=]+$/.test(text) && text.length > 8 && text.length % 4 === 0) {
    try {
      const decoded = Buffer.from(text, 'base64').toString('utf-8')
      // eslint-disable-next-line no-control-regex -- Reject binary data while retaining tabs and line breaks.
      if (/[\p{L}\p{N}]/u.test(decoded) && !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(decoded)) {
        text = decoded
      }
    } catch {
      // keep original
    }
  }
  return text.trim() || undefined
}

function parseDisplayMode(raw: string | undefined): 'single' | 'full' | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'full' || normalized === 'single') return normalized
  if (normalized === 'simple') return 'single'
  return undefined
}

export function createHeaderReader(headers: Parameters<typeof subscriptionName>[0]) {
  const get = (...keys: string[]): string | undefined => {
    if (!headers) return undefined
    for (const key of keys) {
      const val = getHeader(headers, key)
      if (val !== undefined && val.trim().length > 0) return val.trim()
    }
    return undefined
  }

  const getBoolean = (...keys: string[]): boolean => {
    const raw = get(...keys)?.toLowerCase()
    return raw === '1' || raw === 'true' || raw === 'yes'
  }

  const getOptionalBoolean = (...keys: string[]): boolean | undefined => {
    const raw = get(...keys)?.toLowerCase()
    if (raw === undefined) return undefined
    if (raw === '1' || raw === 'true' || raw === 'yes') return true
    if (raw === '0' || raw === 'false' || raw === 'no') return false
    return undefined
  }

  const getInteger = (min: number, max: number, ...keys: string[]): number | undefined => {
    const val = get(...keys)
    if (val && /^\d+$/.test(val)) {
      const num = Number(val)
      if (Number.isInteger(num) && num >= min && num <= max) return num
    }
    return undefined
  }

  return { get, getBoolean, getOptionalBoolean, getInteger }
}

export function parseSubscriptionMetadata(headers: Parameters<typeof subscriptionName>[0], content: string) {
  const reader = createHeaderReader(headers)
  const hours = reader.getInteger(1, 720, 'profile-update-interval')
  const deviceStatus = (reader.getBoolean('x-hwid-limit') || reader.getBoolean('x-hwid-max-devices-reached'))
    ? ('limit' as const)
    : reader.getBoolean('x-hwid-not-supported')
      ? ('required' as const)
      : undefined

  const protocolsHiddenRaw = reader.getOptionalBoolean('protocols-hidden', 'profile-protocols-hidden', 'x-protocols-hidden')

  return {
    deviceStatus,
    serverInterval: hours ? hours * 60 : undefined,
    providerName: subscriptionName(headers, content),
    userInfo: parseUserInfo(reader.get('subscription-userinfo')),
    profileLogo: parseProfileLogo(reader.get('profile-logo', 'x-profile-logo')),
    announce: parseAnnounce(reader.get('announce', 'profile-announce', 'x-announce')),
    supportUrl: parseSupportUrl(reader.get('support-url', 'profile-web-page-url')),
    displayMode: parseDisplayMode(reader.get('display-mode', 'profile-display-mode', 'x-display-mode')),
    protocolsHidden: protocolsHiddenRaw === true,
    protocolsHiddenProvided: protocolsHiddenRaw !== undefined
  }
}
