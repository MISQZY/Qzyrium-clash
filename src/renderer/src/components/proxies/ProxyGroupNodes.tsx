import { memo, useCallback, useMemo, type Ref } from 'react'
import { Globe } from 'lucide-react'
import { canCheckProxyServices } from '@shared/service-check'
import type { ProxyNode } from '@shared/mihomo'
import { useTranslations } from '../../i18n'
import { createProxyLatencySorter, type ProxySortMode } from '../../lib/proxies'
import { compareNames } from '../../lib/name-collator'
import { cn } from '../../lib/utils'
import { NodeIcon } from '../ProxyIcons'
import { EmojiText } from '../EmojiText'
import { DelayBadge } from '../DelayBadge'
import { VirtualList } from '../VirtualList'

const EMPTY_DELAYS: Record<string, number> = {}
const getNodeKey = (name: string) => name

export const ProxyGroupNodes = memo(function ProxyGroupNodes({ ref, groupName, nodes, activeNow, proxies, delays, trimmedQuery, sortMode,
  onlyAvailable, running, testingNodes, resultRevisions, onSelect, onCheckServices, protocolsHidden }: {
  groupName: string
  ref?: Ref<HTMLDivElement>
  nodes: string[]
  activeNow: string
  proxies: Record<string, ProxyNode>
  delays: Record<string, number>
  trimmedQuery: string
  sortMode: ProxySortMode
  onlyAvailable?: boolean
  running: boolean
  testingNodes: ReadonlySet<string>
  resultRevisions: ReadonlyMap<string, number>
  onSelect: (group: string, node: string) => void
  onCheckServices?: (node: string) => void
  protocolsHidden?: boolean
}) {
  const t = useTranslations('proxies')
  const matchingNodes = useMemo(() => {
    if (!trimmedQuery || groupName.toLowerCase().includes(trimmedQuery)) return nodes
    return nodes.filter(name => name.toLowerCase().includes(trimmedQuery))
  }, [nodes, groupName, trimmedQuery])
  const nameOrder = useMemo(
    () => sortMode === 'name' ? [...matchingNodes].sort(compareNames) : matchingNodes,
    [matchingNodes, sortMode]
  )
  const sortByLatency = useMemo(
    () => sortMode === 'latency' ? createProxyLatencySorter(matchingNodes, proxies) : undefined,
    [matchingNodes, proxies, sortMode]
  )
  const sortingDelays = sortByLatency || onlyAvailable ? delays : EMPTY_DELAYS
  const sortedNodes = useMemo(() => {
    const ordered = sortByLatency ? sortByLatency(sortingDelays) : nameOrder
    if (!onlyAvailable) return ordered
    return ordered.filter(name => {
      const delay = sortingDelays[name] ?? proxies[name]?.history?.at(-1)?.delay
      return delay !== undefined && delay > 0
    })
  }, [nameOrder, sortByLatency, onlyAvailable, proxies, sortingDelays])

  const renderItem = useCallback((nodeName: string) => {
    return <ProxyNodeCard nodeName={nodeName} nodeData={proxies[nodeName]}
      selected={activeNow === nodeName} groupName={groupName}
      delay={delays[nodeName] ?? proxies[nodeName]?.history?.[proxies[nodeName].history.length - 1]?.delay}
      loading={testingNodes.has(nodeName)} resultRevision={resultRevisions.get(nodeName)} onSelect={onSelect}
      canCheck={canCheckProxyServices(proxies[nodeName])} onCheckServices={onCheckServices}
      protocolsHidden={protocolsHidden} />
  }, [proxies, activeNow, groupName, delays, testingNodes, resultRevisions, onSelect, onCheckServices, protocolsHidden])

  return (
    <div ref={ref} className="px-4 pb-4 pt-1 border-t border-border/50 bg-background/30">
      {sortedNodes.length > 0 ? (
        <VirtualList data={sortedNodes} itemKey={getNodeKey} twoColumns className="pt-3" renderItem={renderItem} />
      ) : (
        <p className="empty-state py-6">{t(!running && nodes.length === 0 ? 'noCachedNodes' : 'noProxyNodesMatchYourSearch')}</p>
      )}
    </div>
  )
})

const ProxyNodeCard = memo(function ProxyNodeCard({ nodeName, nodeData, selected, groupName, delay, loading, resultRevision, onSelect, canCheck, onCheckServices, protocolsHidden }: {
  nodeName: string
  nodeData?: ProxyNode
  selected: boolean
  groupName: string
  delay?: number
  loading: boolean
  resultRevision?: number
  onSelect: (group: string, node: string) => void
  canCheck: boolean
  onCheckServices?: (node: string) => void
  protocolsHidden?: boolean
}) {
  const t = useTranslations('proxies')
  const nodeType = nodeData?.type || 'direct'

  return (
    <div className={cn('relative group rounded-lg border transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_54px]',
      selected ? 'border-primary bg-primary/10 shadow-xs shadow-primary/15 ring-1 ring-primary/40'
        : 'border-border/70 bg-card hover:bg-muted/60 hover:border-border')}>
    <button
      key={nodeName}
      type="button"
      role="button"
      tabIndex={0}
      aria-label={t('selectNode', { name: nodeName })}
      aria-pressed={selected}
      onClick={() => onSelect(groupName, nodeName)}
      className={cn(
        'flex w-full min-w-0 items-center justify-between gap-2.5 rounded-lg p-2.5 text-left text-xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'text-foreground font-medium' : 'text-foreground/85 hover:text-foreground'
      )}
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <NodeIcon
          icon={nodeData?.icon}
          name={nodeName}
        />
        <div className="flex flex-col min-w-0 flex-1">
          <span
            className="text-xs font-medium wrap-anywhere leading-snug"
            title={nodeName}
          >
            <EmojiText text={nodeName} />
          </span>
          {!protocolsHidden && (
            <span className="text-[11px] font-mono text-muted-foreground uppercase mt-0.5">
              {nodeType}
            </span>
          )}
        </div>
      </div>

      <div
        className={cn(
          'flex items-center justify-end shrink-0 whitespace-nowrap transition-transform duration-200 ease-out',
          onCheckServices && canCheckProxyServices(nodeData) &&
            'group-hover:-translate-x-7.5 group-focus-within:-translate-x-7.5 [@media(hover:none)]:-translate-x-7.5'
        )}
      >
        <DelayBadge delay={delay} loading={loading} resultRevision={resultRevision} />
      </div>
    </button>
    {onCheckServices && canCheckProxyServices(nodeData) && <button type="button"
      disabled={!canCheck} onClick={() => onCheckServices(nodeName)}
      className="absolute right-1.5 top-1/2 z-10 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 disabled:cursor-not-allowed opacity-0 pointer-events-none transition-all duration-200 group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto cursor-pointer"
      title={t('checkNodeServices', { name: nodeName })} aria-label={t('checkNodeServices', { name: nodeName })}>
      <Globe className="size-3.5" />
    </button>}
    </div>
  )
})
