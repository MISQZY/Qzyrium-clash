import { useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { WhatsNewPayload } from '@shared/updater'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui'
import { useTranslations } from '../i18n'
import { useTour } from '../providers/TourProvider'

export function WhatsNewDialog() {
  const { index: tourIndex } = useTour()
  const [payload, setPayload] = useState<WhatsNewPayload | null>(null)
  const [open, setOpen] = useState(false)
  const openedManually = useRef(false)
  const t = useTranslations('app')

  useEffect(() => {
    if (tourIndex !== null || openedManually.current) return

    let active = true
    void window.api?.app?.getWhatsNew?.().then((next) => {
      if (active && next && !openedManually.current) {
        setPayload(next)
        setOpen(true)
      }
    }).catch(() => {})
    return () => { active = false }
  }, [tourIndex])

  useEffect(() => {
    let active = true
    let pending = false

    const handleOpen = async () => {
      openedManually.current = true
      setOpen(true)
      if (pending) return

      pending = true
      setPayload(null)
      let data = await window.api?.app?.getWhatsNew?.(true).catch(() => null)
      if (!data && window.api?.app?.getWhatsNew) {
        try {
          data = await window.api.app.getWhatsNew()
        } catch {}
      }
      if (!data) {
        const ver = (await window.api?.app?.getVersion?.().catch(() => '')) ?? ''
        data = { fromVersion: ver, toVersion: ver, entries: [] }
      }
      pending = false
      if (active) setPayload(data)
    }

    window.addEventListener('qzyrium:open-whats-new', handleOpen)
    return () => {
      active = false
      window.removeEventListener('qzyrium:open-whats-new', handleOpen)
    }
  }, [])

  if (tourIndex !== null) return null

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('whatsNewTitle')}</DialogTitle>
          <DialogDescription>
            {payload && (payload.fromVersion === payload.toVersion
              ? (payload.toVersion ? `v${payload.toVersion}` : '')
              : t('whatsNewDescription', { from: payload.fromVersion, to: payload.toVersion }))}
          </DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[55vh] flex-col gap-4 overflow-y-auto pr-3 select-text">
          {!payload ? (
            <div className="flex min-h-24 items-center justify-center" role="status">
              <LoaderCircle aria-hidden="true" className="size-7 animate-spin text-primary" />
              <span className="sr-only">{t('whatsNewLoading')}</span>
            </div>
          ) : payload.entries.length ? payload.entries.map((entry) => <section key={entry.version} className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">v{entry.version}</h3>
            {entry.notes.length ? <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">{entry.notes.map((note, index) => <li key={index} className="whitespace-pre-wrap break-words">{note}</li>)}</ul>
              : <p className="text-sm text-muted-foreground">{t('whatsNewEmpty')}</p>}
          </section>) : <p className="text-sm text-muted-foreground py-2">{t('whatsNewEmpty')}</p>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
