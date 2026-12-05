import { memo } from 'react'
import { useTranslations } from '../../i18n'
import { formatLogTime, type PresentedLog } from '../../lib/log-presentation'
import { EmojiText } from '../EmojiText'

const LEVEL_COLORS = {
  warning: 'text-[color:var(--log-warning)] font-semibold',
  error: 'text-[color:var(--log-error)] font-semibold',
  debug: 'text-[color:var(--log-debug)]',
  info: 'text-[color:var(--log-info)] font-semibold'
}

const CONNECTION_COLORS = {
  source: 'text-[color:var(--log-source)]',
  arrow: 'text-[color:var(--log-arrow)]',
  destination: 'text-[color:var(--log-destination)]',
  rule: 'text-[color:var(--log-rule)]',
  proxy: 'text-[color:var(--log-proxy)]',
  node: 'text-[color:var(--log-node)]'
}

export const LogRow = memo(function LogRow({ item, formatter }: { item: PresentedLog; formatter: Intl.DateTimeFormat }) {
  const common = useTranslations('common')
  return <div className="grid grid-cols-[auto_6rem_minmax(0,1fr)] items-start gap-3 py-1 leading-relaxed border-b border-border/40 last:border-0 hover:bg-muted/20">
    <time className="text-foreground/90 shrink-0 tabular-nums" title={item.time}>
      [<span className="text-muted-foreground">{formatLogTime(item.time, formatter)}</span>]
    </time>
    <span className={`text-center uppercase text-[10px] pt-px ${LEVEL_COLORS[item.level]}`}>{common(item.level)}</span>
    <span className="min-w-0 text-foreground/90 whitespace-pre-wrap [overflow-wrap:anywhere]">
      {item.parts?.map(({ kind, text }, index) => kind
        ? <span key={index} className={CONNECTION_COLORS[kind]}><EmojiText text={text} /></span>
        : <EmojiText key={index} text={text} />) ?? <EmojiText text={item.message} />}
    </span>
  </div>
})
