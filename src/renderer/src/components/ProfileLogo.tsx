import type { ReactNode } from 'react'
import { AsyncIcon } from './AsyncIcon'

interface ProfileLogoProps {
  url?: string
  className?: string
  fallback: ReactNode
}

export function ProfileLogo({ url, className, fallback }: ProfileLogoProps) {
  if (!url || !(url.startsWith('https://') || url.startsWith('data:image/'))) return <>{fallback}</>
  return <AsyncIcon src={url} className={className} fallback={fallback} timeoutMs={10_000} />
}
