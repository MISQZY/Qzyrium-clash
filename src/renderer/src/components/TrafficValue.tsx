import { useEffect, useLayoutEffect, useRef } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useLocale } from '../i18n'
import { formatBytes } from '../lib/format'

export function TrafficValue({ value, direction, className = '', showIcon = true }: {
  value: number
  direction: 'download' | 'upload'
  className?: string
  showIcon?: boolean
}) {
  const locale = useLocale()
  const element = useRef<HTMLSpanElement>(null)
  const previous = useRef(value)
  const animation = useRef<Animation | null>(null)

  useLayoutEffect(() => {
    const lowMemory = Boolean(element.current?.closest('[data-low-memory="true"]'))
    const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    if (value > previous.current && element.current && !lowMemory && !reducedMotion) {
      animation.current?.cancel()
      const anim = element.current.animate([
        { color: 'var(--primary)', offset: 0 },
        { color: 'var(--primary)', offset: 0.35 },
        { color: 'var(--muted-foreground)', offset: 1 }
      ], { duration: 2000, easing: 'ease-out' })
      anim.onfinish = () => { anim.cancel() }
      animation.current = anim
    } else if (value < previous.current || lowMemory || reducedMotion) {
      animation.current?.cancel()
    }
    previous.current = value
  }, [value])

  useEffect(() => () => { animation.current?.cancel() }, [])

  const Icon = direction === 'download' ? ArrowDown : ArrowUp
  return (
    <span ref={element} data-traffic={direction} className={`text-muted-foreground inline-flex items-center gap-0.5 font-medium tabular-nums ${className}`}>
      {formatBytes(value, locale)}
      {showIcon && <Icon className="size-3 shrink-0" />}
    </span>
  )
}
