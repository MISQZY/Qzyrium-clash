import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select'
import { useTranslations } from '../i18n'
import React, { useMemo, useState } from 'react'
import { RefreshCw, Sliders } from 'lucide-react'
import { RulesIcon } from '../lib/icons'
import type { MihomoRule } from '@shared/mihomo'
import { Button } from '../components/ui/button'
import { SearchInput } from '../components/ui/search-input'
import { VirtualList } from '../components/VirtualList'
import { ProvidersDialog } from '../components/ProvidersDialog'
import { CopyableCodeLine } from '../components/CopyableCodeLine'
import { SplitTunnelingDialog } from '../components/rules/SplitTunnelingDialog'

export interface RulesPageProps {
  rules: MihomoRule[]
  running: boolean
  busy: boolean
  onRefresh: () => void
  profileId?: string
}

export function RulesPage({
  rules,
  running,
  busy,
  onRefresh,
  profileId
}: RulesPageProps) {
  const t = useTranslations('rules')

  const [query, setQuery] = useState('')
  const [type, setType] = useState('all')
  const [splitTunnelOpen, setSplitTunnelOpen] = useState(false)

  const deferredQuery = React.useDeferredValue(query)
  const types = useMemo(() => [...new Set(rules.map((rule) => rule.type))].sort(), [rules])

  // Keep indexes rather than cloning every rule for virtualized rows.
  const filteredIndexes = useMemo(() => {
    const search = deferredQuery.trim().toLowerCase()
    const indexes: number[] = []
    for (let index = 0; index < rules.length; index++) {
      const rule = rules[index]
      if (type !== 'all' && rule.type !== type) continue
      if (search && !`${rule.type} ${rule.payload} ${rule.proxy}`.toLowerCase().includes(search)) continue
      indexes.push(index)
    }
    return indexes
  }, [rules, deferredQuery, type])

  return (
    <section className="page-scroll page-scroll-cards">
      <header className="page-heading shrink-0">
        <div className="min-w-0"><h1 className="text-xl font-semibold tracking-tight">{t('rules')}</h1></div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setSplitTunnelOpen(true)}
            className="gap-1.5"
          >
            <Sliders className="size-3.5" />
            <span>{t('splitTunneling')}</span>
          </Button>
          <ProvidersDialog
            key={profileId}
            kind="rules"
            running={running}
            onUpdated={onRefresh}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            disabled={busy}
            className="gap-1.5"
          >
            <RefreshCw className="size-3.5" />
            <span>{t('refresh')}</span>
          </Button>
        </div>
      </header>

      {/* Search and Type Filter */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 shrink-0">
        <SearchInput
          aria-label={t('searchRules')}
          title={t('searchDomainsNetworksOrOutboundGroups')}
          placeholder={t('searchDomainsNetworksOrOutboundGroups')}
          value={query}
          onValueChange={setQuery}
          className="w-full sm:flex-1 sm:max-w-72"
        />

        <div className="flex items-center gap-2 shrink-0">
          <Select value={type} onValueChange={setType}>
            <SelectTrigger aria-label={t('ruleType')} className="h-8 min-w-[130px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" className="text-xs">{t('allTypes')}</SelectItem>
              {types.map((item) => (
                <SelectItem key={item} value={item} className="text-xs">
                  {item}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Applied Rules Scrollable Container */}
      <div className="page-scroll-fill min-w-0 rounded-xl bg-card border border-border overflow-hidden flex flex-col shadow-inner">
        <div className="shrink-0 bg-muted border-b border-border pr-[5px]">
          <div className="grid grid-cols-[88px_22%_minmax(0,1fr)_24%] text-left text-[11px] font-medium text-muted-foreground">
            <div className="px-4 py-3">{'№'}</div>
            <div className="px-4 py-3">{t('type')}</div>
            <div className="px-4 py-3">{t('match')}</div>
            <div className="px-4 py-3">{t('outbound')}</div>
          </div>
        </div>

        <div data-rules-scroller className="flex-1 min-h-0 overflow-y-auto overflow-x-auto [scrollbar-gutter:stable]">
          {filteredIndexes.length > 0 ? (
            <VirtualList
              data={filteredIndexes}
              itemKey={(index) => String(index)}
              scrollParentSelector="[data-rules-scroller]"
              gap={0}
              renderItem={(index) => {
                const rule = rules[index]
                return (
                  <div
                    data-rule-row
                    className="grid grid-cols-[88px_22%_minmax(0,1fr)_24%] items-center text-xs border-t border-border first:border-t-0 hover:bg-muted/30"
                  >
                    <div className="px-4 py-3 text-muted-foreground tabular-nums whitespace-nowrap">{index + 1}</div>
                    <div className="px-4 py-3">
                      <span className="rounded bg-muted px-2 py-1 text-[10px] font-mono">
                        {rule.type}
                      </span>
                    </div>
                    <div className="px-4 py-3 min-w-0 [overflow-wrap:anywhere]">
                      <CopyableCodeLine value={rule.payload || '*'} truncate={false} />
                    </div>
                    <div className="px-4 py-3 text-primary font-medium [overflow-wrap:anywhere]">{rule.proxy}</div>
                  </div>
                )
              }}
            />
          ) : (
            <div className="empty-state py-10 h-full">
              <RulesIcon className="size-7 text-muted-foreground" />
              <p>
                {!running && !profileId
                  ? t('startMihomoToLoadTheActiveRules')
                  : query || type !== 'all'
                  ? t('noRulesMatchYourFilters')
                  : t('noRoutingRulesReturnedByTheCore')}
              </p>
            </div>
          )}
        </div>
      </div>

      <SplitTunnelingDialog
        open={splitTunnelOpen}
        onOpenChange={setSplitTunnelOpen}
        onSaved={onRefresh}
      />
    </section>
  )
}
