import { memo } from 'react'
import { useTranslations } from '../../i18n'
import { formatLogTime, type PresentedLog } from '../../lib/log-presentation'
import { EmojiText } from '../EmojiText'

const LEVEL_COLORS = {
  warning: 'text-warning font-semibold',
  error: 'text-destructive font-semibold',
  debug: 'text-muted-foreground',
  info: 'text-primary font-semibold'
}

const CONNECTION_COLORS = {
  source: 'text-[color:var(--info)]',
  arrow: 'text-muted-foreground',
  destination: 'text-success',
  rule: 'text-warning',
  proxy: 'text-violet-700 dark:text-violet-300',
  node: 'text-rose-700 dark:text-rose-300'
}

export const LogRow = memo(function LogRow({ item, formatter }: { item: PresentedLog; formatter: Intl.DateTimeFormat }) {
  const common = useTranslations('common')
  return <div className="grid grid-cols-[auto_6rem_minmax(0,1fr)] items-start gap-3 py-1 leading-relaxed border-b border-border/40 last:border-0 hover:bg-muted/20">
    <time className="text-muted-foreground shrink-0 tabular-nums" title={item.time}>[{formatLogTime(item.time, formatter)}]</time>
    <span className={`text-center uppercase text-[10px] pt-px ${LEVEL_COLORS[item.level]}`}>{common(item.level)}</span>
    <span className="min-w-0 text-foreground/90 whitespace-pre-wrap [overflow-wrap:anywhere]">
      {item.parts?.map(({ kind, text }, index) => kind
        ? <span key={kind} className={CONNECTION_COLORS[kind]}><EmojiText text={text} /></span>
        : <EmojiText key={index} text={text} />) ?? <EmojiText text={item.message} />}
    </span>
  </div>
})
