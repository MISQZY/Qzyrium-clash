import { ProxyGroupCard } from '../components/ProxyGroupCard'
import { ServiceCheckDialog } from '../components/proxies/ServiceCheckDialog'
import { DEFAULT_SERVICE_CHECK_TARGETS, type ServiceCheckTarget } from '@shared/service-check'
import { useProxyLatency } from '../hooks/useProxyLatency'
import { useTranslations } from '../i18n'
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { AlertCircle, ArrowUpDown, ChevronsUpDown } from 'lucide-react'
import { InfoTooltip } from '../components/ui/info-tooltip'
import { LatencyIcon, ProxiesIcon } from '../lib/icons'
import { isProxyGroup, type ProxyGroup, type ProxyNode, type MihomoRule } from '@shared/mihomo'
import type { TunnelMode } from '@shared/types'
import { Button } from '../components/ui/button'
import { SelectField } from '../components/ui/select'
import { Switch } from '../components/ui/switch'

import { Card } from '../components/ui/card'
import { SearchInput } from '../components/ui/search-input'
import { VirtualList } from '../components/VirtualList'
import { ProvidersDialog } from '../components/ProvidersDialog'
import { cn } from '../lib/utils'

const getGroupKey = (name: string) => name

import { visibleProxyGroups, type ProxySortMode } from '../lib/proxies'
export type { ProxySortMode } from '../lib/proxies'

interface ProxiesPageProps {
  running: boolean
  proxies: Record<string, ProxyNode>
  rules?: MihomoRule[]
  mode?: TunnelMode
  delays?: Record<string, number>
  onUpdateDelays?: (delays: Record<string, number>) => void
  onSelectNode: (group: string, node: string) => void
  testConcurrency?: number
  onRefresh?: () => Promise<unknown>
  profileId?: string
  serviceCheckTargets?: ServiceCheckTarget[]
  displayMode?: 'single' | 'full'
  protocolsHidden?: boolean
}

export const ProxiesPage: React.FC<ProxiesPageProps> = ({
  running,
  proxies,
  rules,
  mode = 'rule',
  delays: externalDelays,
  onUpdateDelays,
  onSelectNode,
  testConcurrency = 6,
  onRefresh,
  profileId,
  serviceCheckTargets = DEFAULT_SERVICE_CHECK_TARGETS,
  displayMode = 'full',
  protocolsHidden = false
}) => {
  const t = useTranslations('proxies')

  const { delays, testingGroups, testingAll, testingNodes, resultRevisions, testGroup, testAll } = useProxyLatency({
    running, profileId, proxies, delays: externalDelays, onUpdateDelays, concurrency: testConcurrency
  })

  // Filter & collect proxy groups:
  // 1. In 'rule' mode, gather only selectors/groups actively referenced in rules (and their sub-groups).
  // 2. Filter out groups marked with `hidden: true`.
  // 3. Filter out Mihomo's synthetic 'GLOBAL' unless mode is 'global'.
  // 4. Filter out built-in non-proxy targets (Direct, Reject, Pass, Compatible).
  const groupNames = useMemo(() => visibleProxyGroups(proxies, rules, mode, displayMode), [proxies, rules, mode, displayMode])

  const getDisplayGroup = useCallback((name: string): ProxyGroup => {
    return proxies[name] as ProxyGroup
  }, [proxies])

  // By default, expand only the first group to avoid cognitive overload with 100+ nodes
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => {
    return groupNames.length > 0 ? new Set([groupNames[0]]) : new Set()
  })
  const initializedProfileRef = useRef<string | undefined>(groupNames.length > 0 ? profileId : undefined)

  // Synchronize once per profile when groups first load without undoing manual "Collapse All"
  useEffect(() => {
    if (groupNames.length === 0) {
      initializedProfileRef.current = undefined
      return
    }
    if (initializedProfileRef.current !== profileId) {
      initializedProfileRef.current = profileId
      setExpandedGroups((prev) => prev.size === 0 ? new Set([groupNames[0]]) : prev)
    }
  }, [groupNames, profileId])

  const [query, setQuery] = useState('')
  const [sortMode, setSortMode] = useState<ProxySortMode>('default')
  const [onlyAvailable, setOnlyAvailable] = useState(false)
  const [serviceCheckNode, setServiceCheckNode] = useState<{ name: string; profileId?: string } | null>(null)
  useEffect(() => { setServiceCheckNode(null) }, [profileId, serviceCheckTargets])
  const handleCheckServices = useCallback(
    (name: string) => setServiceCheckNode({ name, profileId }),
    [profileId]
  )

  // Collect all unique nodes across eligible groups
  const allNodes = useMemo(() => {
    const set = new Set<string>()
    for (const name of groupNames) {
      const group = getDisplayGroup(name)
      if (isProxyGroup(group)) {
        for (const node of group.all || []) {
          set.add(node)
        }
      }
    }
    return Array.from(set)
  }, [groupNames, getDisplayGroup])

  const toggleGroup = useCallback((name: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(name)) {
        next.delete(name)
      } else {
        next.add(name)
      }
      return next
    })
  }, [])

  const allExpanded = groupNames.length > 0 && groupNames.every((g) => expandedGroups.has(g))

  const toggleExpandAll = useCallback(() => {
    setExpandedGroups((prev) => {
      const currentlyAllExpanded = groupNames.length > 0 && groupNames.every((g) => prev.has(g))
      return currentlyAllExpanded ? new Set() : new Set(groupNames)
    })
  }, [groupNames])

  const trimmedQuery = query.trim().toLowerCase()
  const filterDelays = onlyAvailable ? delays : null

  // Filter groups: show group if its name matches OR if any of its nodes match
  const filteredGroups = useMemo(() => {
    const isNodeAvailable = (nodeName: string) => {
      const nodeData = proxies[nodeName]
      const delay = filterDelays?.[nodeName] ?? nodeData?.history?.[nodeData?.history?.length - 1]?.delay
      return delay !== undefined && delay > 0
    }

    return groupNames.filter((name) => {
      const group = getDisplayGroup(name)
      const groupNodes = isProxyGroup(group) ? group.all : []

      if (trimmedQuery) {
        const matchesQuery =
          name.toLowerCase().includes(trimmedQuery) ||
          groupNodes.some((node) => node.toLowerCase().includes(trimmedQuery))
        if (!matchesQuery) return false
      }

      if (onlyAvailable) {
        return groupNodes.some(isNodeAvailable)
      }

      return true
    })
  }, [groupNames, getDisplayGroup, proxies, trimmedQuery, onlyAvailable, filterDelays])

  const renderGroupCard = useCallback((groupName: string) => (
    <ProxyGroupCard
      groupName={groupName}
      group={getDisplayGroup(groupName)}
      proxies={proxies}
      delays={delays}
      isExpanded={!!trimmedQuery || expandedGroups.has(groupName)}
      trimmedQuery={trimmedQuery}
      sortMode={sortMode}
      onlyAvailable={onlyAvailable}
      running={running}
      testingGroups={testingGroups}
      testingAll={testingAll}
      testingNodes={testingNodes}
      resultRevisions={resultRevisions}
      onToggle={toggleGroup}
      onTest={testGroup}
      onSelect={onSelectNode}
      onCheckServices={handleCheckServices}
      protocolsHidden={protocolsHidden}
    />
  ), [
    getDisplayGroup,
    proxies,
    delays,
    trimmedQuery,
    expandedGroups,
    sortMode,
    onlyAvailable,
    running,
    testingGroups,
    testingAll,
    testingNodes,
    resultRevisions,
    toggleGroup,
    testGroup,
    onSelectNode,
    handleCheckServices,
    protocolsHidden
  ])

  return (
    <div className="page-scroll">
      {serviceCheckNode && serviceCheckNode.profileId === profileId && proxies[serviceCheckNode.name] &&
        <ServiceCheckDialog key={`${profileId}:${serviceCheckNode.name}`} nodeName={serviceCheckNode.name} targets={serviceCheckTargets}
          onClose={() => setServiceCheckNode(null)} />}
      {/* Top Header */}
      <div data-tour="proxies" className="page-heading">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight">{t('proxies')}</h1>
          {!running && (
            <InfoTooltip
              side="bottom"
              contentClassName="max-w-64"
              content={<p className="text-[11px] leading-snug">{t('offlineSelectionHint')}</p>}
            >
              <button
                type="button"
                className="inline-flex items-center justify-center text-warning hover:text-warning/80 transition-colors cursor-help rounded-full"
                aria-label={t('offlineSelectionHint')}
              >
                <AlertCircle className="size-4 shrink-0" />
              </button>
            </InfoTooltip>
          )}
        </div>

        <div className="flex items-center gap-2">
          <ProvidersDialog
            key={profileId}
            kind="proxies"
            running={running}
            onUpdated={onRefresh}
          />

          <Button
            onClick={() => testAll(allNodes)}
            disabled={testingAll || testingGroups.size > 0 || allNodes.length === 0}
            variant="outline"
            size="sm"
            className={cn('gap-2', testingAll && 'latency-testing-button')}
            aria-busy={testingAll}
          >
            <LatencyIcon
              className="size-4 text-muted-foreground"
            />
            <span className="grid whitespace-nowrap">
              <span className={cn('col-start-1 row-start-1', testingAll && 'invisible')} aria-hidden={testingAll}>
                {t('testLatency')}
              </span>
              <span className={cn('col-start-1 row-start-1', !testingAll && 'invisible')} aria-hidden={!testingAll}>
                {t('testing')}
              </span>
            </span>
          </Button>
        </div>
      </div>

      {/* Search and Filters Toolbar */}
      {groupNames.length > 0 && (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
          {/* Search Input with Clear Button */}
          <SearchInput
            aria-label={t('searchProxyNodes')}
            title={t('searchProxyNodes')}
            placeholder={t('searchProxyNodes')}
            value={query}
            onValueChange={setQuery}
            clearLabel={t('clearSearch')}
            className="w-full sm:flex-1 sm:max-w-72"
          />

          {/* Filters & Sorting Controls */}
          <div className="flex items-center gap-2 shrink-0">
            {/* Expand / Collapse All */}
            <Button
              variant="outline"
              size="sm"
              onClick={toggleExpandAll}
              className="text-xs h-8 gap-1.5 shrink-0"
              title={allExpanded ? t('collapseAll') : t('expandAll')}
            >
              <ChevronsUpDown className="size-3.5 text-muted-foreground" />
              <span>{allExpanded ? t('collapseAll') : t('expandAll')}</span>
            </Button>

            {/* Node Sorting Control */}
            <SelectField
              value={sortMode}
              onValueChange={(value) => setSortMode(value as ProxySortMode)}
              aria-label={t('sort')}
              className="min-w-[130px]"
              options={[
                { value: 'default', label: t('sortDefault') },
                { value: 'latency', label: t('sortLatency') },
                { value: 'name', label: t('sortName') }
              ]}
            />

            {/* Available Only Toggle */}
            <label
              htmlFor="proxies-only-available"
              className="inline-flex items-center gap-2 h-8 px-1 text-xs cursor-pointer select-none shrink-0"
              title={t('onlyAvailable')}
            >
              <Switch
                id="proxies-only-available"
                checked={onlyAvailable}
                onCheckedChange={setOnlyAvailable}
                aria-label={t('onlyAvailable')}
              />
              <span className="text-[11px] font-medium text-foreground">{t('onlyAvailable')}</span>
            </label>
          </div>
        </div>
      )}

      {/* List of Expandable Group Cards */}
      {filteredGroups.length > 0 ? (
        <VirtualList data={filteredGroups} itemKey={getGroupKey} gap={12} renderItem={renderGroupCard} />
      ) : groupNames.length > 0 ? (
        <Card className="page-scroll-fill min-h-40 p-8 text-center flex flex-col items-center justify-center gap-3 border-dashed">
          <div className="size-12 rounded-full bg-muted/60 flex items-center justify-center text-muted-foreground">
            <ProxiesIcon className="size-6" />
          </div>
          <p className="text-xs text-muted-foreground">{t('noProxyNodesMatchYourSearch')}</p>
        </Card>
      ) : (
        <Card className="page-scroll-fill min-h-40 p-8 text-center flex flex-col items-center justify-center gap-3 border-dashed">
          <div className="size-12 rounded-full bg-muted/60 flex items-center justify-center text-muted-foreground">
            <ProxiesIcon className="size-6" />
          </div>
          <span className="text-sm font-medium text-foreground">
            {t('noProxyNodesAvailable')}
          </span>
          <span className="text-xs text-muted-foreground">
            {t('importASubscriptionInTheProfilesTabToPopulateProxyNodes')}
          </span>
        </Card>
      )}
    </div>
  )
}
