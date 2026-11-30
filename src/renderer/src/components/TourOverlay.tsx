import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { ArrowLeft, ArrowRight, X } from 'lucide-react'
import { TOUR_STEPS, useTour } from '../providers/TourProvider'
import { useNavigation } from '../stores/useAppStore'
import { useTranslations } from '../i18n'
import { Button } from './ui/button'
import { TourMascot, type MascotPose } from './TourMascot'
import { revealDisclosureContents } from '../lib/disclosure'

const STEP_POSES: Record<typeof TOUR_STEPS[number]['id'], MascotPose> = {
  welcome: 'smirk', navigation: 'navigate', profiles: 'file', proxies: 'cool',
  capture: 'guard', connect: 'power', routing: 'confused', connections: 'navigate', finish: 'peace'
}
import { placeTourMascot, overlaps, type TourBox } from '../lib/tour-layout'

const clamp = (value: number, max: number) => Math.max(12, Math.min(value, max))

export function TourOverlay() {
  const { index, next, back, stop } = useTour()
  return index === null ? null : <TourStep index={index} next={next} back={back} stop={stop} />
}

function TourStep({ index, next, back, stop }: { index: number; next: () => void; back: () => void; stop: () => void }) {
  const step = TOUR_STEPS[index]
  const target = 'target' in step ? step.target : undefined
  const { activeTab } = useNavigation()
  const t = useTranslations('app')
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const [measurement, setMeasurement] = useState<{ index: number; rect: DOMRect | null } | null>(null)
  const ready = measurement?.index === index
  const rect = ready ? measurement.rect : null
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const [positioned, setPositioned] = useState(false)
  const [exitingSpotlight, setExitingSpotlight] = useState<DOMRect | null>(null)
  const prevRectRef = useRef<DOMRect | null>(null)
  const [mascot, setMascot] = useState<TourBox | null>(null)
  const [titlebarBottom, setTitlebarBottom] = useState(37)
  const lastPlacement = useRef<{ index: number; w: number; h: number; left: number; top: number; mascot: TourBox | null } | null>(null)

  useLayoutEffect(() => {
    const titlebar = document.querySelector('.app-titlebar')
    if (!titlebar) return
    const measure = () => setTitlebarBottom(titlebar.getBoundingClientRect().bottom)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(titlebar)
    window.addEventListener('resize', measure)
    return () => { observer.disconnect(); window.removeEventListener('resize', measure) }
  }, [])

  useEffect(() => {
    if (!target) { setMeasurement({ index, rect: null }); return }
    let found: HTMLElement | null = null
    let candidate: DOMRect | null = null
    let published: DOMRect | null = null
    let stableSince = performance.now()
    const started = stableSince
    let fallback = false
    let timer: number | null = null
    let rafId: number | null = null
    const observer = new ResizeObserver(() => wake())
    const same = (a: DOMRect | null, b: DOMRect | null) => !!a && !!b && (['left', 'top', 'width', 'height'] as const).every(key => Math.abs(a[key] - b[key]) < .5)
    const track = () => {
      const element = activeTab === step.page ? document.querySelector<HTMLElement>(`[data-tour="${target}"]`) : null
      if (element && element !== found) {
        found = element
        observer.disconnect()
        observer.observe(element)
        revealDisclosureContents(element)
        element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
        const initial = element.getBoundingClientRect()
        const minSide = 380
        const minVertical = 310
        if (
          initial.left < minSide &&
          window.innerWidth - initial.right < minSide &&
          initial.top - titlebarBottom < minVertical &&
          window.innerHeight - initial.bottom < minVertical
        ) {
          element.scrollIntoView({ block: 'end', inline: 'nearest', behavior: 'instant' })
        }
      }
      const bounds = element?.getBoundingClientRect()
      const valid = bounds && bounds.width > 0 && bounds.height > 0 ? bounds : null
      const now = performance.now()
      if (!valid) {
        candidate = null
        stableSince = now
        // Keep the card in place while a lazy page loads; missing targets still get a usable fallback.
        if (now - started >= 2000) {
          if (!published && !fallback) {
            fallback = true
            setMeasurement({ index, rect: null })
          }
          if (timer !== null) {
            window.clearInterval(timer)
            timer = null
          }
        }
        return
      }
      if (!same(candidate, valid)) { candidate = valid; stableSince = now }
      if (now - stableSince >= 160) {
        if (!same(published, valid)) {
          published = valid
          setMeasurement({ index, rect: valid })
        }
        if (timer !== null) {
          window.clearInterval(timer)
          timer = null
        }
      }
    }
    const wake = () => {
      if (timer === null) timer = window.setInterval(track, 50)
      if (rafId === null) {
        rafId = requestAnimationFrame(() => {
          rafId = null
          track()
        })
      }
    }
    const mutations = new MutationObserver(wake)
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'open'] })
    wake()
    // Publish only settled geometry, rather than every intermediate loading frame.
    window.addEventListener('resize', wake)
    document.addEventListener('scroll', wake, true)
    return () => {
      if (timer !== null) window.clearInterval(timer)
      if (rafId !== null) cancelAnimationFrame(rafId)
      observer.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', wake)
      document.removeEventListener('scroll', wake, true)
    }
  }, [target, activeTab, step.page, index, titlebarBottom])

  useLayoutEffect(() => {
    const element = card
    if (!element || !ready) return
    const positionCard = () => {
      const { width, height } = element.getBoundingClientRect()
      const w = window.innerWidth, h = window.innerHeight
      const minTop = titlebarBottom + 12
      const clampTop = (value: number) => Math.max(minTop, Math.min(value, h - height - 12))
      let left = (w - width) / 2, top = titlebarBottom + (h - titlebarBottom - height) / 2
      if (rect) {
        const candidates = [
          { left: rect.right + 18, top: rect.top + (rect.height - height) / 2 },
          { left: rect.left - width - 18, top: rect.top + (rect.height - height) / 2 },
          { left: rect.left + (rect.width - width) / 2, top: rect.bottom + 18 },
          { left: rect.left + (rect.width - width) / 2, top: rect.top - height - 18 }
        ].map(p => ({ left: clamp(p.left, w - width - 12), top: clampTop(p.top) }))
        // Prefer a placement that does not cover the highlighted control (or its 5px spotlight).
        const hasClearance = (gap: number) => (p: { left: number; top: number }) =>
          p.left >= rect.right + gap || p.left + width <= rect.left - gap || p.top >= rect.bottom + gap || p.top + height <= rect.top - gap
        const overlapArea = (p: { left: number; top: number }) => {
          const x = Math.max(0, Math.min(p.left + width, rect.right + 5) - Math.max(p.left, rect.left - 5))
          const y = Math.max(0, Math.min(p.top + height, rect.bottom + 5) - Math.max(p.top, rect.top - 5))
          return x * y
        }
        const best = candidates.find(hasClearance(10))
          ?? candidates.find(hasClearance(5))
          ?? candidates.reduce((a, b) => (overlapArea(b) < overlapArea(a) ? b : a))
        left = best.left; top = best.top
      }
      const previous = lastPlacement.current
      // Once placed for this step, retain the anchor through harmless layout shifts.
      if (previous?.index === index && previous.w === w && previous.h === h) {
        const oldBox = { left: previous.left, top: previous.top, width, height }
        if (oldBox.top >= minTop && oldBox.top + height <= h - 12 && (!rect || !overlaps(oldBox, rect, 10))) {
          left = previous.left
          top = previous.top
        }
      }
      const placed = { left: clamp(left, w - width - 12), top: clampTop(top) }
      setPosition(placed)
      let nextMascot = placeTourMascot(
        { left: 16, top: titlebarBottom + 16, width: w - 32, height: h - titlebarBottom - 32 },
        { ...placed, width, height },
        rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
      )
      const oldMascot = previous?.mascot
      if (previous?.index === index && previous.w === w && previous.h === h && oldMascot && !overlaps(oldMascot, { ...placed, width, height }, 10) && (!rect || !overlaps(oldMascot, rect, 10))) nextMascot = oldMascot
      setMascot(nextMascot)
      lastPlacement.current = { index, w, h, ...placed, mascot: nextMascot }
    }
    positionCard()
    const observer = new ResizeObserver(positionCard)
    observer.observe(element)
    window.addEventListener('resize', positionCard)
    return () => { observer.disconnect(); window.removeEventListener('resize', positionCard) }
  }, [rect, card, titlebarBottom, ready, index])

  useEffect(() => {
    if (!position || positioned) return
    const frame = requestAnimationFrame(() => setPositioned(true))
    return () => cancelAnimationFrame(frame)
  }, [position, positioned])

  const hadSpotlight = prevRectRef.current !== null

  useEffect(() => {
    const prev = prevRectRef.current
    prevRectRef.current = rect
    if (rect) {
      setExitingSpotlight(null)
      return
    }
    if (!prev) return
    setExitingSpotlight(prev)
    const timer = window.setTimeout(() => setExitingSpotlight(null), 150)
    return () => window.clearTimeout(timer)
  }, [rect])

  return <Dialog.Root open onOpenChange={open => { if (!open) stop() }}>
    <Dialog.Portal>
      <div className="tour-layer" style={{ top: titlebarBottom }}>
      <Dialog.Overlay className="tour-overlay">
        <div className="tour-dimmer" style={{ opacity: rect ? 0 : 1 }} />
        {!rect && exitingSpotlight && (
          <div
            className="tour-spotlight-exit"
            style={{
              top: exitingSpotlight.top - 5,
              left: exitingSpotlight.left - 5,
              width: exitingSpotlight.width + 10,
              height: exitingSpotlight.height + 10
            }}
          />
        )}
        {rect && (
          <div
            className="tour-spotlight"
            data-spotlight-move={hadSpotlight || undefined}
            style={{
              top: rect.top - 5,
              left: rect.left - 5,
              width: rect.width + 10,
              height: rect.height + 10
            }}
          />
        )}
      </Dialog.Overlay>
      {mascot && <div className="tour-free-mascot" data-positioned={positioned || undefined} style={mascot} aria-hidden="true"><TourMascot pose={STEP_POSES[step.id]} /></div>}
      <Dialog.Content ref={setCard} className="tour-card" data-positioned={positioned || undefined} style={{ ...position, opacity: position ? 1 : 0, maxHeight: `calc(100dvh - ${titlebarBottom + 24}px)` }}
        onPointerDownOutside={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}
        onCloseAutoFocus={event => {
          event.preventDefault()
          document.querySelector<HTMLElement>('[data-tour="restart-tour"]')?.focus({ preventScroll: true })
        }}>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[11px] font-medium text-muted-foreground">{t('tourCounter', { current: index + 1, total: TOUR_STEPS.length })}</span>
          <Dialog.Close className="tour-close" aria-label={t('tourClose')}><X className="size-4" /></Dialog.Close>
        </div>
        <div aria-live="polite">
          <Dialog.Title className="text-base font-semibold tracking-tight">{t(`tour_${step.id}_title`)}</Dialog.Title>
          <Dialog.Description className="tour-description mt-2 text-xs leading-relaxed text-muted-foreground">{t(`tour_${step.id}_description`, { name: t('tourMascotName') })}</Dialog.Description>
        </div>
        <div className="tour-progress" aria-hidden="true">{TOUR_STEPS.map((item, i) => <span key={item.id} data-complete={i <= index} />)}</div>
        <div className="flex items-center justify-between gap-2">
          {index > 0 ? <Button size="sm" variant="outline" onClick={back}><ArrowLeft className="size-3.5" />{t('tourBack')}</Button> : <Button size="sm" variant="ghost" onClick={stop}>{t('tourSkip')}</Button>}
          <Button size="sm" onClick={next}>{t(index === TOUR_STEPS.length - 1 ? 'tourFinish' : 'tourNext')}<ArrowRight className="size-3.5" /></Button>
        </div>
      </Dialog.Content>
      </div>
    </Dialog.Portal>
  </Dialog.Root>
}
