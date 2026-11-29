export interface ParsedSubscriptionUrl {
  url: string
  name?: string
}

export const SUBSCRIPTION_IMPORT_SCHEMES = ['clash', 'clash-meta', 'clashmeta', 'qzyrium', 'mihomo'] as const
const importScheme = new RegExp(`^(?:${SUBSCRIPTION_IMPORT_SCHEMES.join('|')}):\\/\\/`, 'i')

export function isSubscriptionImportLink(input: string): boolean {
  return importScheme.test(input.trim())
}

export function parseSubscriptionImportUrl(input: string): ParsedSubscriptionUrl {
  const trimmed = input.trim()
  if (!trimmed) return { url: '' }

  if (isSubscriptionImportLink(trimmed)) {
    try {
      const qIndex = trimmed.indexOf('?')
      if (qIndex !== -1) {
        const queryPart = trimmed.slice(qIndex + 1).split('#')[0]
        const params = new URLSearchParams(queryPart)
        const targetUrl = params.get('url')
        const targetName = params.get('name')
        if (targetUrl?.trim()) {
          return {
            url: targetUrl.trim(),
            name: targetName?.trim() || undefined
          }
        }
      }
    } catch {
      // fallback
    }
    return { url: '' }
  }

  return { url: trimmed }
}

export function buildClashImportUrl(url: string, name?: string): string {
  const params = new URLSearchParams({ url })
  if (name && name.trim()) {
    params.set('name', name.trim())
  }
  return `clash://install-config?${params.toString()}`
}

export function buildQzyriumImportUrl(url: string, name?: string): string {
  const params = new URLSearchParams({ url })
  if (name && name.trim()) {
    params.set('name', name.trim())
  }
  return `qzyrium://install-config?${params.toString()}`
}
