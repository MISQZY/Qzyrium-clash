import { useTranslations, useLocale } from '../i18n'
import { useCallback, useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react'
import { Trash2, Copy, Check } from 'lucide-react'
import { LogEntry } from '@shared/types'
import { normalizeLogLevel } from '@shared/logs'
import { Button } from '../components/ui/button'
import { SearchInput } from '../components/ui/search-input'
import { SelectField } from '../components/ui/select'
import { Switch } from '../components/ui/switch'
import { VirtualList } from '../components/VirtualList'
import { createLogPresenter, formatLogTime } from '../lib/log-presentation'
import { LogRow } from '../components/logs/LogRow'
import { copyToClipboard } from '../lib/clipboard'
import { cn } from '../lib/utils'
import { useLogs } from '../stores/useAppStore'

const logLevels = ['all', 'debug', 'info', 'warning', 'error'] as const

function readPreference(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

export function LogsPage() {
  const t = useTranslations('logs')
  const common = useTranslations('common')
  const locale = useLocale()
  const [source, setSource] = useState<'app' | 'mihomo'>(() => readPreference('logs_source') === 'app' ? 'app' : 'mihomo')
  const sourceLogs = useLogs(state => state.logs[source])
  const onClear = useLogs(state => state.clearLogs)

  const [levelFilter, setLevelFilter] = useState<string>(() => {
    const saved = readPreference('logs_level_filter')
    return logLevels.find((level) => level === saved) ?? 'all'
  })
  const [autoScroll, setAutoScroll] = useState(() => readPreference('logs_auto_scroll') !== 'false')
  const [search, setSearch] = useState('')
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isMountedRef = useRef(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const presentLog = useMemo(() => createLogPresenter(), [])
  const scrollPosition = useRef(0)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      if (copyTimer.current) clearTimeout(copyTimer.current)
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem('logs_level_filter', levelFilter)
      localStorage.setItem('logs_auto_scroll', String(autoScroll))
      localStorage.setItem('logs_source', source)
    } catch { /* Keep the controls usable when storage is unavailable. */ }
  }, [levelFilter, autoScroll, source])
  const timeFormatter = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }), [locale])
  const searchQuery = search.trim().toLocaleLowerCase()
  const filteredLogs = useMemo(() => {
    if (levelFilter === 'all' && !searchQuery) return sourceLogs
    return sourceLogs.filter(entry =>
      (levelFilter === 'all' || normalizeLogLevel(entry.type) === levelFilter) &&
      (!searchQuery || presentLog(entry).searchText.includes(searchQuery)))
  }, [sourceLogs, levelFilter, searchQuery, presentLog])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (!autoScroll) {
      if (scrollPosition.current) {
        el.scrollTop = scrollPosition.current
      }
      scrollPosition.current = el.scrollTop
      return
    }
    const raf = requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight
        scrollPosition.current = scrollRef.current.scrollTop
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [filteredLogs, autoScroll])

  // Observe layout for the lifetime of the scroll mode, independently of log batches.
  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content || !autoScroll) return
    let rafId: number | null = null
    const observer = new ResizeObserver(() => {
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        if (!scrollRef.current) return
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight
        scrollPosition.current = scrollRef.current.scrollTop
      })
    })
    observer.observe(el)
    observer.observe(content)
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      observer.disconnect()
    }
  }, [autoScroll])

  const handleCopy = async () => {
    if (!filteredLogs.length) return
    const text = filteredLogs
      .map(presentLog)
      .map(
        (item) =>
          `[${formatLogTime(item.time, timeFormatter)}] [${item.level.toUpperCase()}] ${item.message}`
      )
      .join('\n')
    const success = await copyToClipboard(text)
    if (success && isMountedRef.current) {
      setCopied(true)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => {
        if (isMountedRef.current) setCopied(false)
      }, 2000)
    }
  }

  const getLogKey = useCallback((entry: LogEntry) => presentLog(entry).id, [presentLog])
  const renderLogRow = useCallback((entry: LogEntry) => (
    <LogRow item={presentLog(entry)} formatter={timeFormatter} />
  ), [presentLog, timeFormatter])

  return (
    <section className="page-scroll page-scroll-cards">
      {/* Header & Global Actions */}
      <div className="page-heading shrink-0">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold tracking-tight">{t('logs')}</h1>
          <div className="flex items-center rounded-lg border border-border/80 bg-muted/40 p-0.5 text-xs" role="group" aria-label={t('logSource')}>
            {(['mihomo', 'app'] as const).map(value => (
              <button
                key={value}
                type="button"
                onClick={() => { scrollPosition.current = 0; setSource(value) }}
                aria-pressed={source === value}
                className={cn(
                  'px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer',
                  source === value ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {t(value === 'app' ? 'applicationLogs' : 'connectionLogs')}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={() => void handleCopy()}
            variant="outline"
            size="icon"
            disabled={filteredLogs.length === 0}
            title={copied ? t('copied') : t('copyLogs')}
            aria-label={copied ? t('copied') : t('copyLogs')}
          >
            {copied ? (
              <Check className="size-3.5 text-primary" />
            ) : (
              <Copy className="size-3.5 text-muted-foreground hover:text-foreground" />
            )}
          </Button>

          <Button
            onClick={() => onClear(source)}
            variant="outline"
            size="icon"
            disabled={sourceLogs.length === 0}
            title={t('clearLogs')}
            aria-label={t('clearLogs')}
          >
            <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
          </Button>
        </div>
      </div>

      {/* Search and Filters Toolbar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 shrink-0">
        <SearchInput
          value={search}
          onValueChange={setSearch}
          placeholder={t('searchLogs')}
          aria-label={t('searchLogs')}
          title={t('searchLogs')}
          className="w-full sm:flex-1 sm:max-w-72"
        />

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Level Filter Selector */}
          <SelectField
            value={levelFilter}
            onValueChange={setLevelFilter}
            className="min-w-[120px] capitalize"
            itemClassName="capitalize"
            options={logLevels.map((lvl) => ({ value: lvl, label: common(lvl) }))}
          />

          <label
            htmlFor="logs-autoscroll"
            className="inline-flex items-center gap-2 h-8 px-1 text-xs cursor-pointer select-none"
          >
            <Switch
              id="logs-autoscroll"
              checked={autoScroll}
              onCheckedChange={setAutoScroll}
              aria-label={t('autoscroll')}
            />
            <span className="text-[11px] font-medium text-foreground">{t('autoscroll')}</span>
          </label>
        </div>
      </div>

      {/* Terminal View Container */}
      <div data-log-scroller ref={scrollRef} onScroll={(event) => { scrollPosition.current = event.currentTarget.scrollTop }} className="page-scroll-fill min-w-0 rounded-xl bg-card border border-border font-mono text-xs overflow-y-auto [overflow-anchor:none] select-text shadow-inner">
        <div ref={contentRef} className={filteredLogs.length ? 'px-4 py-1' : 'h-full px-4 py-2'}>
        {filteredLogs.length > 0 ? (
          <VirtualList data={filteredLogs} itemKey={getLogKey} scrollParentSelector="[data-log-scroller]" gap={0} increaseViewportBy={640}
            renderItem={renderLogRow} />
        ) : (
          <div className="flex items-center justify-center h-full text-muted-foreground font-mono text-xs select-none">
            {t(sourceLogs.length ? 'noMatchingEntries' : 'noLogEntriesRecordedYet')}
          </div>
        )}
        </div>
      </div>
    </section>
  )
}
