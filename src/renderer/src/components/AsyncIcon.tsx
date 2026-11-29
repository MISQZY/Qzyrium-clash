import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '../lib/utils'

interface AsyncIconProps {
  src?: string
  alt?: string
  className?: string
  fallback: ReactNode
  pending?: boolean
  lazy?: boolean
  timeoutMs?: number
  onError?: () => void
}

export function AsyncIcon(props: AsyncIconProps) {
  return <IconImage key={props.src} {...props} />
}

function IconImage({ src, alt = '', className, fallback, pending, lazy, timeoutMs, onError }: AsyncIconProps) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const imageRef = useRef<HTMLImageElement>(null)
  const errorCallback = useRef(onError)
  errorCallback.current = onError

  useLayoutEffect(() => {
    const image = imageRef.current
    if (image?.complete && image.naturalWidth > 0) setStatus('ready')
  }, [])

  useEffect(() => {
    if (!src || !timeoutMs || status !== 'loading') return
    const timeout = window.setTimeout(() => {
      setStatus('failed')
      errorCallback.current?.()
    }, timeoutMs)
    return () => window.clearTimeout(timeout)
  }, [src, status, timeoutMs])

  const state = src ? status : pending ? 'loading' : 'failed'
  return <span className={cn('async-icon', className)} data-state={state}>
    <span className="async-icon-fallback" aria-hidden="true">{fallback}</span>
    {src && status !== 'failed' && <img
      ref={imageRef}
      src={src}
      alt={alt}
      className="async-icon-image"
      loading={lazy ? 'lazy' : undefined}
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={() => setStatus('ready')}
      onError={() => { setStatus('failed'); onError?.() }}
    />}
  </span>
}
