import { ConnectionToolbar } from '../components/connections/ConnectionToolbar'
import { ConnectionFilters } from '../components/connections/ConnectionFilters'
import { ConnectionEmptyState } from '../components/connections/ConnectionEmptyState'
import { ConnectionCard } from '../components/connections/ConnectionCard'
import { ProcessGroupCard } from '../components/connections/ProcessGroupCard'
import { ProcessGroupHero } from '../components/connections/ProcessGroupHero'
import { useConnectionActions } from '../hooks/useConnectionActions'
import { filterConnections, findProcessGroup, groupConnections, sortConnections, type ConnectionProtocol, type ConnectionSort } from '../lib/connection-selectors'

import { ConnectionDetailsDialog } from '../components/ConnectionDetailsDialog'
import { QuickRuleDialog } from '../components/connections/QuickRuleDialog'

import { useTranslations } from '../i18n'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react'

import type { ConnectionItem, ConnectionsSnapshot } from '@shared/mihomo'
import type { ProcessGroup } from '../lib/connections'
import { Page } from '../components/Page'
import { VirtualList } from '../components/VirtualList'

interface ConnectionsPageProps {
  connections: ConnectionsSnapshot
  onRefresh: () => void
}

const getConnectionKey = (item: ConnectionItem) => item.id
const getProcessGroupKey = (group: ProcessGroup) => group.key

export function ConnectionsPage({ connections, onRefresh }: ConnectionsPageProps) {
  const latestSnapshot = useRef(connections)
  latestSnapshot.current = connections
  const [frozenSnapshot, setFrozenSnapshot] = useState<ConnectionsSnapshot | null>(null)
  const handleTogglePause = useCallback(() => {
    setFrozenSnapshot(current => current === null ? latestSnapshot.current : null)
  }, [])

  return <ConnectionsView connections={frozenSnapshot ?? connections} onRefresh={onRefresh}
    paused={frozenSnapshot !== null} onTogglePause={handleTogglePause} />
}

const ConnectionsView = memo(function ConnectionsView({ connections, onRefresh, paused, onTogglePause }: ConnectionsPageProps & {
  paused: boolean
  onTogglePause: () => void
}) {
  const t = useTranslations('connections')

  const [viewMode, setViewMode] = useState<'process' | 'flat'>('process')
  const [selectedProcessKey, setSelectedProcessKey] = useState<string | null>(null)
  const pageRef = useRef<HTMLElement>(null)
  const processListRef = useRef<HTMLDivElement>(null)
  const processListScrollTop = useRef<number | null>(null)

  const [query, setQuery] = useState('')
  const [protocolFilter, setProtocolFilter] = useState<ConnectionProtocol>('all')
  const [sortBy, setSortBy] = useState<ConnectionSort>('traffic')
  const [ruleTargetConnection, setRuleTargetConnection] = useState<ConnectionItem | null>(null)
  const [ruleTargetGroup, setRuleTargetGroup] = useState<ProcessGroup | null>(null)
  const actions = useConnectionActions(onRefresh)

  const { selectedConnection, setSelectedConnection, closing, error, close } = actions

  const systemLabel = t('system')
  const selectedBaseGroup = useMemo(
    () => viewMode === 'process' && selectedProcessKey
      ? findProcessGroup(connections.connections, selectedProcessKey, systemLabel)
      : null,
    [viewMode, selectedProcessKey, connections.connections, systemLabel]
  )
  const showingProcess = selectedBaseGroup !== null
  const matchingConnections = useMemo(
    () => !query.trim() && protocolFilter === 'all'
      ? connections.connections
      : filterConnections(connections.connections, query, protocolFilter),
    [connections.connections, query, protocolFilter]
  )
  const processGroups = useMemo(
    () => viewMode === 'process' && !showingProcess ? groupConnections(matchingConnections, sortBy, systemLabel) : [],
    [viewMode, showingProcess, matchingConnections, sortBy, systemLabel]
  )
  const filteredAndSortedList = useMemo(
    () => viewMode === 'flat' ? sortConnections(matchingConnections, sortBy, systemLabel) : [],
    [viewMode, matchingConnections, sortBy, systemLabel]
  )

  // Automatically return to process list when all connections for the selected process close
  useEffect(() => {
    if (selectedProcessKey && !selectedBaseGroup) {
      setSelectedProcessKey(null)
    }
  }, [selectedProcessKey, selectedBaseGroup])

  // Active selected group in drilldown view with search, protocol filters, and sort applied
  const activeProcessGroup = useMemo(() => {
    if (!selectedBaseGroup) return null
    return {
      ...selectedBaseGroup,
      connections: sortConnections(
        filterConnections(selectedBaseGroup.connections, query, protocolFilter),
        sortBy,
        systemLabel
      )
    }
  }, [selectedBaseGroup, query, protocolFilter, sortBy, systemLabel])
  const activeProcessKey = activeProcessGroup?.key

  const openProcess = useCallback((key: string) => {
    processListScrollTop.current = pageRef.current?.scrollTop ?? 0
    setSelectedProcessKey(key)
  }, [])

  useLayoutEffect(() => {
    const page = pageRef.current
    if (!page) return
    if (activeProcessKey) {
      page.scrollTop = 0
      return
    }
    const scrollTop = processListScrollTop.current
    processListScrollTop.current = null
    if (viewMode !== 'process' || scrollTop === null) return

    page.scrollTop = scrollTop
    const list = processListRef.current
    if (!list || page.scrollTop >= scrollTop - 1) return

    // A virtual list can restore the offset once its measured height is available.
    const observer = new ResizeObserver(() => {
      page.scrollTop = scrollTop
      if (page.scrollTop >= scrollTop - 1) observer.disconnect()
    })
    observer.observe(list)
    const timeout = window.setTimeout(() => observer.disconnect(), 250)
    return () => {
      window.clearTimeout(timeout)
      observer.disconnect()
    }
  }, [activeProcessKey, viewMode])

  // Keep selectedConnection fresh with real-time speed/data if it updates
  const activeDetail = useMemo(() => {
    if (!selectedConnection) return null
    return connections.connections.find((c) => c.id === selectedConnection.id) || selectedConnection
  }, [selectedConnection, connections.connections])

  const connectionActions = useMemo(
    () => ({
      ...actions,
      onQuickRule: setRuleTargetConnection
    }),
    [actions, setRuleTargetConnection]
  )

  const drilldownConnectionActions = useMemo(
    () => ({
      ...actions,
      onQuickRule: undefined
    }),
    [actions]
  )

  const renderConnectionCard = useCallback(
    (item: ConnectionItem) => (
      <ConnectionCard
        key={item.id}
        item={item}
        actions={connectionActions}
      />
    ),
    [connectionActions]
  )

  const renderDrilldownConnectionCard = useCallback(
    (item: ConnectionItem) => (
      <ConnectionCard
        key={item.id}
        item={item}
        actions={drilldownConnectionActions}
      />
    ),
    [drilldownConnectionActions]
  )

  const renderProcessGroupCard = useCallback(
    (group: ProcessGroup) => (
      <ProcessGroupCard
        group={group}
        onSelect={openProcess}
        onClose={actions.closeProcessConnections}
        onQuickRule={setRuleTargetGroup}
        closing={actions.closing}
      />
    ),
    [actions.closeProcessConnections, actions.closing, openProcess]
  )

  return (
    <Page
      ref={pageRef}
      title={activeProcessGroup ? <span className="connection-process-enter">{activeProcessGroup.name}</span> : t('connections')}
      actions={
        <ConnectionToolbar
          selectedProcessKey={activeProcessGroup ? selectedProcessKey : null}
          setSelectedProcessKey={setSelectedProcessKey}
          connectionCount={connections.connections.length}
          actions={actions}
          paused={paused}
          onTogglePause={onTogglePause}
        />
      }
    >
      {/* Search & Filters Header */}
      <div data-tour="connections">
        <ConnectionFilters
          query={query}
          setQuery={setQuery}
          protocolFilter={protocolFilter}
          setProtocolFilter={setProtocolFilter}
          sortBy={sortBy}
          setSortBy={setSortBy}
          viewMode={viewMode}
          setViewMode={setViewMode}
          selectedProcessKey={activeProcessGroup ? selectedProcessKey : null}
          setSelectedProcessKey={setSelectedProcessKey}
          processCount={processGroups.length}
          connectionCount={matchingConnections.length}
          paused={paused}
        />
      </div>

      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

      {/* Main Content View */}
      {viewMode === 'process' && selectedProcessKey && activeProcessGroup ? (
        /* Level 2: Drilldown into selected process */
        <div className="flex-auto flex flex-col gap-3">
          {/* Hero Process Banner */}
          <div className="connection-process-enter">
            <ProcessGroupHero group={activeProcessGroup} actions={actions} onQuickRule={setRuleTargetGroup} />
          </div>

          {/* List of connections for this process */}
          {activeProcessGroup.connections.length > 0 ? (
            <VirtualList data={activeProcessGroup.connections} itemKey={getConnectionKey} renderItem={renderDrilldownConnectionCard} />
          ) : (
            <ConnectionEmptyState query={query} />
          )}
        </div>
      ) : viewMode === 'process' ? (
        /* Level 1: Process Cards List */
        <div ref={processListRef} className="flex-auto flex flex-col gap-2">
          {processGroups.length > 0 ? (
            <VirtualList
              data={processGroups}
              itemKey={getProcessGroupKey}
              renderItem={renderProcessGroupCard}
            />
          ) : (
            <ConnectionEmptyState query={query} />
          )}
        </div>
      ) : (
        /* Flat Connections List */
        <div className="flex-auto flex flex-col gap-2">
          {filteredAndSortedList.length > 0 ? (
            <VirtualList data={filteredAndSortedList} itemKey={getConnectionKey} renderItem={renderConnectionCard} />
          ) : (
            <ConnectionEmptyState query={query} />
          )}
        </div>
      )}

      {/* Connection Details Modal with Monospace Code Lines & Embedded Copy Buttons */}
      <ConnectionDetailsDialog
        activeDetail={activeDetail}
        setSelectedConnection={setSelectedConnection}
        closing={closing}
        close={close}
        onQuickRule={setRuleTargetConnection}
      />

      {/* Quick Rule Creator Modal */}
      <QuickRuleDialog
        connection={ruleTargetConnection}
        processGroup={ruleTargetGroup}
        open={Boolean(ruleTargetConnection || ruleTargetGroup)}
        onOpenChange={(open) => { if (!open) { setRuleTargetConnection(null); setRuleTargetGroup(null) } }}
      />
    </Page>
  )
})
