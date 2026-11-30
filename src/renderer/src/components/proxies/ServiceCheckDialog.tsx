import { useEffect, useRef, useState } from 'react'
import { CircleHelp, Globe, Loader2, ShieldCheck } from 'lucide-react'
import { Tooltip } from 'radix-ui'
import {
  type ServiceCheckTarget,
  type ServiceCheckResult,
  REMNAWAVE_GEOCHECK_TARGETS
} from '@shared/service-check'
import { useTranslations } from '../../i18n'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog'
import { cn } from '../../lib/utils'
import { EmojiText } from '../EmojiText'
import { countryFlag } from '../../lib/emoji'
import { ScrollArea } from '../ui/scroll-area'
import { ServiceCheckRow } from './ServiceCheckRow'
import { useDialogClose } from '../../hooks/useDialogClose'

export function ServiceCheckDialog({
  nodeName,
  targets,
  onClose
}: {
  nodeName: string
  targets: ServiceCheckTarget[]
  onClose: () => void
}) {
  const t = useTranslations('proxies')
  const dialog = useDialogClose(onClose)
  const [testing, setTesting] = useState(false)
  const [results, setResults] = useState<ServiceCheckResult[]>([])
  const [error, setError] = useState(false)
  const [activeTab, setActiveTab] = useState<'geocheck' | 'endpoints'>('geocheck')
  const inFlight = useRef(false)
  const isMounted = useRef(true)
  const titleRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    isMounted.current = true
    return () => {
      isMounted.current = false
    }
  }, [])

  const check = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setTesting(true)
    setResults([])
    setError(false)
    try {
      const combinedTargets = [
        ...REMNAWAVE_GEOCHECK_TARGETS,
        ...targets.filter(t => !REMNAWAVE_GEOCHECK_TARGETS.some(g => g.id === t.id))
      ]
      const data = await window.api.mihomo.checkServices(nodeName, combinedTargets)
      if (isMounted.current) setResults(data)
    } catch {
      if (isMounted.current) setError(true)
    } finally {
      inFlight.current = false
      if (isMounted.current) setTesting(false)
    }
  }

  const ipInfo = results.find(r => r.ipInfo)?.ipInfo

  const renderRow = (target: ServiceCheckTarget, isConfiguredTarget: boolean) => (
    <ServiceCheckRow
      key={target.id}
      target={target}
      result={results.find(item => item.id === target.id)}
      testing={testing}
      isConfiguredTarget={isConfiguredTarget}
    />
  )

  return (
    <Dialog open={dialog.open} onOpenChange={dialog.onOpenChange}>
      <DialogContent
        className="max-w-lg flex flex-col max-h-[var(--dialog-available-height)] p-5 gap-3 overflow-hidden"
        onOpenAutoFocus={event => { event.preventDefault(); titleRef.current?.focus() }}
        onCloseAutoFocus={dialog.onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0">
          <div className="flex items-center gap-2 pr-6">
            <DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">
              {t('geocheckTitle')}
            </DialogTitle>
            <Tooltip.Provider delayDuration={150}>
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    aria-label={t('serviceCheckHelp')}
                    className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                  >
                    <CircleHelp className="size-3.5" />
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    side="bottom"
                    sideOffset={6}
                    className="sidebar-tooltip z-[60] max-w-64 text-xs leading-normal"
                  >
                    {t('serviceCheckHint')}
                    <Tooltip.Arrow className="fill-popover" />
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </Tooltip.Provider>
          </div>
          <DialogDescription className="wrap-anywhere leading-relaxed">
            <EmojiText text={nodeName} />
          </DialogDescription>
        </DialogHeader>

        {/* Tab switcher: GeoCheck vs Configured Endpoints */}
        <div className="flex items-center gap-1 border-b border-border/40 pb-2 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('geocheck')}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer',
              activeTab === 'geocheck'
                ? 'bg-primary/10 text-primary border border-primary/20 shadow-xs'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
            )}
          >
            <ShieldCheck className="size-3.5" />
            <span>{t('geocheckTab')}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('endpoints')}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer',
              activeTab === 'endpoints'
                ? 'bg-primary/10 text-primary border border-primary/20 shadow-xs'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
            )}
          >
            <Globe className="size-3.5" />
            <span>{t('customEndpointsTab')}</span>
            <span className="ml-0.5 rounded-full bg-muted/80 px-1.5 py-0.2 text-[10px] text-muted-foreground font-mono">
              {targets.length}
            </span>
          </button>
        </div>

        {/* Services List ScrollArea */}
        <ScrollArea
          className="h-[280px] sm:h-[300px] shrink-0 pr-3"
          style={{ height: 280 }}
          data-service-check-list
        >
          {activeTab === 'geocheck' ? (
            <div
              className="flex flex-col gap-2"
              aria-live="polite"
              aria-busy={testing}
            >
              {REMNAWAVE_GEOCHECK_TARGETS.map(target => renderRow(target, false))}
            </div>
          ) : (
            <div
              className="flex flex-col gap-2"
              aria-live="polite"
              aria-busy={testing}
            >
              {targets.length === 0 && (
                <p className="py-3 text-xs text-muted-foreground">{t('noServiceCheckTargets')}</p>
              )}
              {targets.map(target => renderRow(target, true))}
            </div>
          )}
        </ScrollArea>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-border/50 pt-2.5 shrink-0 mt-auto">
          <div className="min-w-0 flex-1 pr-2">
            {error && <p role="alert" className="text-xs text-destructive truncate">{t('serviceCheckFailed')}</p>}
          </div>
          <Button size="sm" disabled={testing} onClick={check} className="cursor-pointer shrink-0">
            {testing ? (
              <>
                <Loader2 className="size-3.5 animate-spin mr-1.5" />
                {t('testing')}
              </>
            ) : (
              t('checkServices')
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
