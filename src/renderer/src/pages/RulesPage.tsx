import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select'
import { useTranslations } from '../i18n'
import React, { useMemo, useState } from 'react'
import { RefreshCw, Search, Sliders } from 'lucide-react'
import { RulesIcon } from '../lib/icons'
import type { MihomoRule } from '@shared/mihomo'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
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
  const [page, setPage] = useState(0)
  const [splitTunnelOpen, setSplitTunnelOpen] = useState(false)

  const deferredQuery = React.useDeferredValue(query)
  const types = useMemo(() => [...new Set(rules.map((rule) => rule.type))].sort(), [rules])

  // Keep indexes rather than cloning every rule for a 100-row page.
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

  const lastPage = Math.max(0, Math.ceil(filteredIndexes.length / 100) - 1)
  const currentPage = Math.min(page, lastPage)
  const visibleRules = filteredIndexes.slice(currentPage * 100, (currentPage + 1) * 100)
    .map(index => ({ ...rules[index], index }))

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
        <div className="relative min-w-0 w-full sm:flex-1 sm:max-w-72">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
          <Input
            aria-label={t('searchRules')}
            title={t('searchDomainsNetworksOrOutboundGroups')}
            placeholder={t('searchDomainsNetworksOrOutboundGroups')}
            className="pl-9 h-8 text-xs"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setPage(0)
            }}
          />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Select
            value={type}
            onValueChange={(value) => {
              setType(value)
              setPage(0)
            }}
          >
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
          <table className="data-table rules-table">
            <thead>
              <tr>
                <th>№</th>
                <th>{t('type')}</th>
                <th>{t('match')}</th>
                <th>{t('outbound')}</th>
              </tr>
            </thead>
          </table>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto [scrollbar-gutter:stable]">
          <table className="data-table rules-table [&_tbody_tr:first-child_td]:border-t-0">
            <colgroup>
              <col className="w-[88px]" />
              <col className="w-[22%]" />
              <col />
              <col className="w-[24%]" />
            </colgroup>
            <tbody>
              {visibleRules.map((rule) => (
                <tr key={rule.index}>
                  <td className="text-muted-foreground tabular-nums whitespace-nowrap">{rule.index + 1}</td>
                  <td>
                    <span className="rounded bg-muted px-2 py-1 text-[10px] font-mono">
                      {rule.type}
                    </span>
                  </td>
                  <td><CopyableCodeLine value={rule.payload || '*'} truncate={false} /></td>
                  <td className="text-primary font-medium">{rule.proxy}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {filteredIndexes.length === 0 && (
            <div className="empty-state py-10">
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

      {/* Pagination */}
      {filteredIndexes.length > 100 && (
        <div className="flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-muted-foreground">
            {t('pagination', { page: currentPage + 1, total: lastPage + 1 })}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage === 0}
              onClick={() => setPage(currentPage - 1)}
            >
              {t('previous')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage === lastPage}
              onClick={() => setPage(currentPage + 1)}
            >
              {t('next')}
            </Button>
          </div>
        </div>
      )}

      <SplitTunnelingDialog
        open={splitTunnelOpen}
        onOpenChange={setSplitTunnelOpen}
        onSaved={onRefresh}
      />
    </section>
  )
}
