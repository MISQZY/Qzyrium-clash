import { useLayoutEffect, useRef } from 'react'
import { useTranslations } from '../i18n'
import { cn } from '../lib/utils'

export function DelayBadge({
  delay,
  loading = false,
  resultRevision,
  className
}: {
  delay?: number
  loading?: boolean
  resultRevision?: number
  className?: string
}) {
  const t = useTranslations('proxies')
  const result = useRef<HTMLSpanElement>(null)
  const previousRevision = useRef(resultRevision)
  useLayoutEffect(() => {
    if (loading) return
    const changed = previousRevision.current !== resultRevision
    previousRevision.current = resultRevision
    if (!changed || resultRevision === undefined || !result.current || !matchMedia('(prefers-reduced-motion: no-preference)').matches) return
    const animation = result.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' })
    return () => animation.cancel()
  }, [loading, resultRevision])

  if (loading) {
    return (
      <span
        className={cn('inline-flex items-center justify-center', className)}
        role="status"
        aria-label={t('testing')}
      >
        <span className="latency-loader" aria-hidden="true" />
      </span>
    )
  }

  if (delay === undefined) return null

  return (
    <span
      ref={result}
      className={cn(
        'text-[11px] font-mono font-semibold select-none',
        delay <= 0 ? 'text-muted-foreground' : delay < 200 ? 'text-success' : delay < 500 ? 'text-warning' : 'text-destructive',
        className
      )}
    >
      {delay <= 0 ? t('timeout') : t('latency', { delay })}
    </span>
  )
}

export const DelayText = DelayBadge

