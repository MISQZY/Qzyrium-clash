import { useTranslations } from '../../i18n'
import { ArrowLeft } from 'lucide-react'
import { DisconnectIcon } from '../../lib/icons'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { Switch } from '../ui/switch'
import type { ConnectionActions } from '../../hooks/useConnectionActions'

interface ConnectionToolbarProps {
  selectedProcessKey: string | null
  setSelectedProcessKey: (key: string | null) => void
  connectionCount: number
  actions: Pick<ConnectionActions, 'closing' | 'close'>
  paused?: boolean
  onTogglePause?: () => void
}

export function ConnectionToolbar({
  selectedProcessKey,
  setSelectedProcessKey,
  connectionCount,
  actions,
  paused,
  onTogglePause
}: ConnectionToolbarProps) {
  const t = useTranslations('connections')
  const { closing, close } = actions

  return (
    <div className="flex items-center gap-2">
      {selectedProcessKey && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setSelectedProcessKey(null)}
          className="gap-1.5 text-xs"
        >
          <ArrowLeft className="size-3.5" />
          <span>{t('backToProcesses')}</span>
        </Button>
      )}

      {onTogglePause && (
        <label
          htmlFor="connections-pause"
          className="inline-flex items-center gap-2 h-8 px-1 text-xs cursor-pointer select-none shrink-0"
          title={paused ? t('resumeLiveUpdates') : t('pauseLiveUpdates')}
        >
          <Switch
            id="connections-pause"
            checked={Boolean(paused)}
            onCheckedChange={(checked) => {
              if (checked !== Boolean(paused)) onTogglePause()
            }}
            aria-label={t('pauseLiveUpdates')}
          />
          <span className={cn('text-[11px] font-medium', paused ? 'text-amber-600 dark:text-amber-400' : 'text-foreground')}>
            {t('pause')}
          </span>
        </label>
      )}

      <Button
        onClick={() => close()}
        variant="destructive"
        size="sm"
        disabled={closing || !connectionCount}
        className="gap-1.5 text-xs"
      >
        <DisconnectIcon className="size-3.5" />
        <span>{t('closeAll')}</span>
      </Button>
    </div>
  )
}
