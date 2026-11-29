import {
  Bot,
  CircleCheck,
  CircleHelp,
  CircleX,
  Film,
  Globe,
  Loader2,
  MessageSquare,
  Music,
  Search,
  ShieldAlert,
  Sparkles,
  Youtube
} from 'lucide-react'
import type { ServiceCheckResult, ServiceCheckTarget } from '@shared/service-check'
import { useTranslations } from '../../i18n'
import { countryFlag } from '../../lib/emoji'
import { cn } from '../../lib/utils'
import { EmojiText } from '../EmojiText'

type BadgeTone = 'success' | 'warning' | 'destructive' | 'muted'

const BADGE_STYLES: Record<BadgeTone, string> = {
  success: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-500',
  warning: 'border-amber-500/25 bg-amber-500/10 text-amber-500',
  destructive: 'border-destructive/25 bg-destructive/10 text-destructive',
  muted: 'border-border/60 bg-muted/40 text-muted-foreground'
}

const BADGE_ICONS: Record<BadgeTone, typeof CircleCheck> = {
  success: CircleCheck,
  warning: ShieldAlert,
  destructive: CircleX,
  muted: CircleHelp
}

function getServiceIcon(preset?: string, id?: string) {
  const key = (preset || id || '').toLowerCase()
  if (key.includes('netflix')) return <Film className="size-4 text-red-500" />
  if (key.includes('youtube')) return <Youtube className="size-4 text-red-500" />
  if (key.includes('chatgpt')) return <Bot className="size-4 text-emerald-500" />
  if (key.includes('gemini')) return <Sparkles className="size-4 text-blue-400" />
  if (key.includes('claude')) return <Bot className="size-4 text-amber-500" />
  if (key.includes('google-search') || key === 'google') return <Search className="size-4 text-primary" />
  if (key.includes('tiktok') || key.includes('spotify')) return <Music className="size-4 text-pink-500" />
  if (key.includes('disney')) return <Film className="size-4 text-blue-500" />
  if (key.includes('telegram')) return <MessageSquare className="size-4 text-sky-400" />
  return <Globe className="size-4 text-muted-foreground" />
}

function resolveBadgeSpec(
  target: ServiceCheckTarget,
  result: ServiceCheckResult,
  t: ReturnType<typeof useTranslations<'proxies'>>
): { tone: BadgeTone; label: string } {
  if (target.preset === 'netflix') {
    if (result.details === 'full' || (result.status === 'available' && !result.details)) {
      return { tone: 'success', label: t('geocheckNetflixFull') }
    }
    if (result.status === 'restricted' || result.details === 'originals') {
      return { tone: 'warning', label: t('geocheckNetflixOriginals') }
    }
    if (result.status === 'blocked') {
      return { tone: 'destructive', label: t('serviceStatus_blocked') }
    }
  }

  if (target.preset === 'google-search') {
    if (result.details === 'clean' || (result.status === 'available' && !result.details)) {
      return { tone: 'success', label: t('geocheckGoogleClean') }
    }
    if (result.status === 'challenged' || result.details === 'captcha') {
      return { tone: 'warning', label: t('geocheckGoogleCaptcha') }
    }
  }

  if (target.preset === 'chatgpt') {
    if (result.status === 'available') return { tone: 'success', label: t('geocheckChatGptAvailable') }
    if (result.status === 'challenged') return { tone: 'warning', label: t('serviceStatus_challenged') }
    if (result.status === 'blocked') return { tone: 'destructive', label: t('serviceStatus_blocked') }
  }

  const label =
    result.status === 'available' && target.kind !== 'http' && target.kind
      ? t('serviceAvailable')
      : t(`serviceStatus_${result.status}`)

  const tone: BadgeTone =
    result.status === 'available'
      ? 'success'
      : ['rejected', 'challenged', 'restricted'].includes(result.status)
        ? 'warning'
        : ['unreachable', 'blocked'].includes(result.status)
          ? 'destructive'
          : 'muted'

  return { tone, label }
}

export function ServiceCheckRow({
  target,
  result,
  testing,
  isConfiguredTarget
}: {
  target: ServiceCheckTarget
  result?: ServiceCheckResult
  testing: boolean
  isConfiguredTarget: boolean
}) {
  const t = useTranslations('proxies')

  const renderStatus = () => {
    if (testing) {
      return (
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Loader2 className="size-3 shrink-0 animate-spin" />
          {t('testing')}
        </span>
      )
    }
    if (!result) return <span className="text-xs text-muted-foreground">—</span>

    const { tone, label } = resolveBadgeSpec(target, result, t)
    const Icon = BADGE_ICONS[tone]
    return (
      <span className={cn('inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium', BADGE_STYLES[tone])}>
        <Icon className="size-3 shrink-0" />
        {label}
      </span>
    )
  }

  return (
    <div
      {...(isConfiguredTarget ? { 'data-service-check-row': true } : { 'data-geocheck-row': true })}
      className="flex items-center gap-3 rounded-lg border border-border/70 bg-background/50 p-3 text-xs transition-colors hover:bg-muted/30"
    >
      <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted/60 text-muted-foreground">
        {getServiceIcon(target.preset, target.id)}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-medium wrap-anywhere">
          <EmojiText text={target.name} />
        </span>
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span>
            {t(
              target.kind === 'regional'
                ? 'serviceKindRegional'
                : target.kind === 'content'
                  ? 'serviceKindContent'
                  : 'serviceKindHttp'
            )}
          </span>
          {result?.region && (
            <span className="flex items-center gap-1 font-medium text-foreground/80">
              <EmojiText text={countryFlag(result.region)} />
              {result.region}
            </span>
          )}
        </div>
      </div>
      <div className="flex max-w-[50%] shrink-0 flex-col items-end gap-1 text-right">
        {renderStatus()}
        {result && (
          <span className="flex flex-wrap justify-end gap-x-2 font-mono text-[11px] text-muted-foreground">
            {result.httpStatus !== undefined && (
              <span>{t('serviceHttpStatus', { status: result.httpStatus })}</span>
            )}
            {result.delay !== undefined && <span>{t('latency', { delay: result.delay })}</span>}
          </span>
        )}
      </div>
    </div>
  )
}
