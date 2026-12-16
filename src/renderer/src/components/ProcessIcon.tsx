import { useState, useEffect } from 'react'
import { Globe, Terminal, Share2, AppWindow, Settings } from 'lucide-react'
import druseSvg from '../assets/brand/druse.svg'
import { extractProcessName } from '../lib/connections'
import { AsyncIcon } from './AsyncIcon'

export function getAppCategoryIcon(processName: string) {
  const lower = processName.toLowerCase()
  if (
    lower.includes('chrome') ||
    lower.includes('msedge') ||
    lower.includes('edge') ||
    lower.includes('firefox') ||
    lower.includes('brave') ||
    lower.includes('opera') ||
    lower.includes('safari') ||
    lower.includes('vivaldi') ||
    lower.includes('yandex')
  ) {
    return Globe
  }
  if (
    lower.includes('terminal') ||
    lower.includes('cmd') ||
    lower.includes('powershell') ||
    lower.includes('pwsh') ||
    lower.includes('bash') ||
    lower.includes('node') ||
    lower.includes('git') ||
    lower.includes('curl') ||
    lower.includes('python') ||
    lower.includes('code')
  ) {
    return Terminal
  }
  if (
    lower.includes('telegram') ||
    lower.includes('discord') ||
    lower.includes('slack') ||
    lower.includes('whatsapp') ||
    lower.includes('signal')
  ) {
    return Share2
  }
  if (lower === 'system' || lower === 'системное') {
    return Settings
  }
  return AppWindow
}

const MAX_CLIENT_ICON_CACHE = 80
const clientIconCache = new Map<string, string>()
const inFlightIcons = new Map<string, Promise<string>>()

function setClientIcon(path: string, url: string): void {
  if (clientIconCache.size >= MAX_CLIENT_ICON_CACHE) {
    const oldest = clientIconCache.keys().next().value
    if (oldest !== undefined) clientIconCache.delete(oldest)
  }
  clientIconCache.set(path, url)
}

function fetchProcessIconCached(processPath: string): Promise<string> {
  if (clientIconCache.has(processPath)) {
    return Promise.resolve(clientIconCache.get(processPath) ?? '')
  }
  const existing = inFlightIcons.get(processPath)
  if (existing) return existing
  const request = window.api.app.getProcessIcon(processPath)
    .then((url) => {
      const value = url ?? ''
      setClientIcon(processPath, value)
      return value
    })
    .catch(() => {
      setClientIcon(processPath, '')
      return ''
    })
    .finally(() => {
      inFlightIcons.delete(processPath)
    })
  inFlightIcons.set(processPath, request)
  return request
}

export function ProcessIcon({
  processPath,
  processName,
  className = 'size-4.5',
  fallbackClassName = className
}: {
  processPath?: string
  processName?: string
  className?: string
  fallbackClassName?: string
}) {
  const name = processName || extractProcessName(processPath) || ''
  const lowerName = name.toLowerCase()
  const lowerPath = (processPath || '').toLowerCase()
  const isQzyrium =
    lowerName.includes('qzyrium') ||
    lowerName === 'qzyrium-clash' ||
    lowerName === 'qzyrium-clash.exe' ||
    lowerPath.includes('qzyrium')

  if (isQzyrium) {
    return (
      <img
        src={druseSvg}
        alt={name || 'Qzyrium-clash'}
        className={`${className} object-contain rounded-xs select-none`}
      />
    )
  }

  if (!processPath && (lowerName === 'system' || lowerName === 'системное')) {
    return <Settings className={fallbackClassName} />
  }

  return <FileProcessIcon processPath={processPath || name} name={name} className={className} fallbackClassName={fallbackClassName} />
}

function FileProcessIcon({ processPath, name, className, fallbackClassName }: {
  processPath?: string; name: string; className: string; fallbackClassName: string
}) {
  const [loadedIcon, setLoadedIcon] = useState<{ path: string; url: string } | null>(null)
  const hasCached = Boolean(processPath && clientIconCache.has(processPath))
  const iconUrl = processPath
    ? hasCached ? (clientIconCache.get(processPath) || null)
      : loadedIcon?.path === processPath ? (loadedIcon.url || null) : null
    : null
  const pending = Boolean(processPath && !hasCached && loadedIcon?.path !== processPath && window.api?.app?.getProcessIcon)

  useEffect(() => {
    if (!processPath || !window.api?.app?.getProcessIcon || clientIconCache.has(processPath)) return
    let active = true
    void fetchProcessIconCached(processPath).then((url) => {
      if (active) setLoadedIcon({ path: processPath, url })
    })
    return () => {
      active = false
    }
  }, [processPath])

  const FallbackIcon = getAppCategoryIcon(name)

  return <AsyncIcon src={iconUrl || undefined} alt={name} pending={pending}
    className={`${className} rounded-xs select-none`} fallback={<FallbackIcon className={fallbackClassName} />}
    onError={() => {
      clientIconCache.delete(processPath || '')
      setLoadedIcon({ path: processPath || '', url: '' })
    }} />
}
