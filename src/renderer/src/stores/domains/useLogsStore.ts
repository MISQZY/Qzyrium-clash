import { useEffect, useRef, useCallback, useState } from 'react'
import { create } from 'zustand'
import type { LogEntry } from '@shared/types'
import { LogBuffer, type LogSource } from '@shared/log-buffer'
import type { StoreCoordinator } from './types'

const EMPTY_LOGS: Record<LogSource, readonly LogEntry[]> = { app: [], mihomo: [] }

export interface LogsStoreState {
  logs: Record<LogSource, readonly LogEntry[]>
  clearLogs: (source?: LogSource) => void
}

export const useLogsStore = create<LogsStoreState>((set) => ({
  logs: EMPTY_LOGS,
  clearLogs: () => set({ logs: EMPTY_LOGS })
}))

export type LogsStore = LogsStoreState

export const useLogs = useLogsStore

/**
 * Syncs Mihomo and app logs to Zustand outside the React root context lifecycle.
 * Prevents high-frequency log streams from causing cascading re-renders in useAppStoreInternal.
 */
export function useLogsSync(coord: StoreCoordinator): LogsStoreState {
  const [logBuffer] = useState(() => new LogBuffer(coord.settings.general.maxLogs ?? 300))
  const publish = useCallback(() => useLogsStore.setState({
    logs: { app: logBuffer.sourceSnapshot('app'), mihomo: logBuffer.sourceSnapshot('mihomo') }
  }), [logBuffer])
  const activeView = useRef({ activeTab: coord.activeTab, visible: coord.visible })
  activeView.current = { activeTab: coord.activeTab, visible: coord.visible }
  const maxLogsRef = useRef(coord.settings.general.maxLogs)
  maxLogsRef.current = coord.settings.general.maxLogs

  useEffect(() => {
    const limit = coord.settings.general.maxLogs ?? 300
    logBuffer.resize(limit)
    if (activeView.current.activeTab === 'logs' && activeView.current.visible) {
      publish()
    }
  }, [coord.settings.general.maxLogs, logBuffer, publish])

  useEffect(() => {
    if (!window.api?.events?.onLogs && !window.api?.events?.onLog) return
    const append = (batch: LogEntry[], replace?: boolean) => {
      logBuffer.resize(maxLogsRef.current ?? 300)
      if (replace) logBuffer.clear()
      for (const log of batch) logBuffer.push(log)
    }
    const unsub = window.api.events.onLogs
      ? window.api.events.onLogs(append)
      : window.api.events.onLog((log) => append([log]))
    return unsub
  }, [logBuffer])

  useEffect(() => {
    if (!coord.visible || coord.activeTab !== 'logs') {
      useLogsStore.setState({ logs: EMPTY_LOGS })
      return
    }
    let revision = logBuffer.revision
    const flush = () => {
      if (revision === logBuffer.revision) return
      revision = logBuffer.revision
      publish()
    }
    // Publish the accumulated buffer immediately when returning to the logs page.
    publish()
    void window.api?.app?.syncLogHistory?.().catch(coord.reportError)
    const timer = setInterval(flush, 250)
    return () => clearInterval(timer)
  }, [coord.activeTab, coord.visible, coord.reportError, coord.settings.general.maxLogs, logBuffer, publish])

  const clearLogs = useCallback((source?: LogSource) => {
    if (source && window.api?.app?.syncLogHistory) {
      void window.api.app.syncLogHistory(source).catch(coord.reportError)
      return
    }
    logBuffer.clear(source)
    publish()
  }, [coord.reportError, logBuffer, publish])

  useEffect(() => {
    useLogsStore.setState({ clearLogs })
  }, [clearLogs])

  return useLogsStore.getState()
}
