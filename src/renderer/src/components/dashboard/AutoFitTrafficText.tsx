import { memo, useCallback, useLayoutEffect, useMemo, useRef } from 'react'

export interface AutoFitTrafficTextProps {
  text: string
}

export const AutoFitTrafficText = memo(function AutoFitTrafficText({ text }: AutoFitTrafficTextProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const lastTransformRef = useRef('')

  const fontSize = useMemo(() => {
    if (text.length <= 5) return 19
    if (text.length <= 7) return 17
    if (text.length <= 8) return 15
    if (text.length <= 10) return 13.5
    if (text.length <= 12) return 12
    return 11
  }, [text])

  const updateScale = useCallback(() => {
    const container = containerRef.current
    const textEl = textRef.current
    if (!container || !textEl) return
    const containerWidth = container.clientWidth
    const textWidth = textEl.scrollWidth
    const nextTransform =
      containerWidth > 0 && textWidth > 0 && textWidth > containerWidth
        ? `scale(${Math.max(0.65, (containerWidth - 1) / textWidth)})`
        : ''
    if (lastTransformRef.current !== nextTransform) {
      lastTransformRef.current = nextTransform
      textEl.style.transform = nextTransform
    }
  }, [])

  useLayoutEffect(() => {
    updateScale()
  }, [text, fontSize, updateScale])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    let rafId: number | null = null
    const observer = new ResizeObserver(() => {
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        updateScale()
      })
    })
    observer.observe(container)
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      observer.disconnect()
    }
  }, [updateScale])

  return (
    <div
      ref={containerRef}
      className="mt-1.5 w-full flex items-center justify-center overflow-visible"
      style={{ minHeight: '1.65rem', height: '1.65rem' }}
    >
      <span
        ref={textRef}
        className="overview-traffic-value font-medium tabular-nums text-center whitespace-nowrap select-text inline-block will-change-transform"
        style={{
          fontSize: `${fontSize}px`,
          lineHeight: '1.65rem',
          transformOrigin: 'center center'
        }}
      >
        {text}
      </span>
    </div>
  )
})
