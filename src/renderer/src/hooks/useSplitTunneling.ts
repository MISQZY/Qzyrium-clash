import { useEffect, useMemo, useState } from 'react'
import type { ConnectionItem } from '@shared/mihomo'
import type { CustomRuleItem } from '@shared/profile'
import { createRuleId } from '@shared/rule-editor'
import { useTranslations } from '../i18n'
import { getProcessDisplayName } from '../lib/connections'
import { useProfiles, useProxies } from '../stores/useAppStore'

// Subscription overrides belong to the full editor; removing one may restore a source rule.
const isAppRule = (rule: CustomRuleItem) =>
  (rule.type === 'PROCESS-NAME' || rule.type === 'PROCESS-PATH') &&
  rule.sourceRule === undefined && !rule.isDeleted

export function normalizeAppRuleInput(value: string) {
  const payload = value.trim().replace(/^"(.*)"$/, '$1').trim()
  return { payload, type: /[/\\]/.test(payload) ? 'PROCESS-PATH' : 'PROCESS-NAME' }
}

export function useSplitTunneling({
  open,
  onOpenChange,
  onSaved
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: () => void
}) {
  const t = useTranslations('rules')
  const { activeProfile } = useProfiles()
  const { proxies } = useProxies(open)
  const availableGroups = useMemo(() => Object.entries(proxies)
    .filter(([, node]) => 'all' in node)
    .map(([name]) => name)
    .filter((name) => !['DIRECT', 'GLOBAL', 'REJECT'].includes(name)), [proxies])

  const baseRouteOptions = useMemo(() => [
    { value: 'DIRECT', label: t('routeDirect') },
    ...availableGroups.map((name) => ({ value: name, label: name })),
    { value: 'REJECT', label: 'REJECT' }
  ], [availableGroups, t])

  const [connections, setConnections] = useState<ConnectionItem[]>([])
  const profileId = activeProfile?.id
  const [customApp, setCustomApp] = useState('')
  const [route, setRoute] = useState('DIRECT')
  const [query, setQuery] = useState('')
  const [appRules, setAppRules] = useState<CustomRuleItem[]>([])
  const [initialRules, setInitialRules] = useState<CustomRuleItem[]>([])
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !window.api) return
    let cancelled = false
    setConnections([])
    // The shared connection store is intentionally cleared on the Rules page.
    void window.api.mihomo.getConnections().then((snapshot) => {
      if (!cancelled) setConnections(snapshot.connections)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [open])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setReady(false)
    setError(null)
    setCustomApp('')
    setQuery('')
    setRoute('DIRECT')
    setAppRules([])
    setInitialRules([])
    if (!profileId || !window.api) {
      setLoading(false)
      return
    }
    void window.api.profiles.getCustomRules(profileId).then((rules) => {
      if (cancelled) return
      const apps = rules.filter(isAppRule)
      setAppRules(apps)
      setInitialRules(apps)
      setReady(true)
      setLoading(false)
    }).catch((err: unknown) => {
      if (cancelled) return
      setError(err instanceof Error ? err.message : String(err))
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [open, profileId])

  const activeProcesses = useMemo(() => {
    const processes = new Map<string, { name: string; path?: string }>()
    for (const connection of connections) {
      const { processPath, process } = connection.metadata
      const name = getProcessDisplayName(processPath, process, '')
      if (name && name.toLowerCase() !== 'system' && (!processes.has(name.toLowerCase()) || processPath)) {
        processes.set(name.toLowerCase(), { name, path: processPath })
      }
    }
    return [...processes.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  }, [connections])

  const changed = JSON.stringify(appRules) !== JSON.stringify(initialRules)
  const unavailable = loading || saving || !profileId || !ready
  const search = query.trim().toLowerCase()
  const visibleRules = appRules.filter((rule) => rule.payload.toLowerCase().includes(search))
  const visibleProcesses = activeProcesses.filter((process) => process.name.toLowerCase().includes(search))
  const input = normalizeAppRuleInput(customApp)
  const isDuplicate = (type: string, payload: string) => appRules.some(
    (rule) => rule.type === type && rule.payload.toLowerCase() === payload.toLowerCase()
  )
  const validInput = !!input.payload && !/[,\r\n]/.test(input.payload)

  const addProcess = (value: string) => {
    const { payload, type } = normalizeAppRuleInput(value)
    if (!payload || /[,\r\n]/.test(payload)) return
    setAppRules((rules) => rules.some((rule) => rule.type === type && rule.payload.toLowerCase() === payload.toLowerCase())
      ? rules
      : [...rules, { id: createRuleId(), type, payload, proxy: route, position: 'top' }])
    setCustomApp('')
  }

  const updateRuleProxy = (id: string, proxy: string) => {
    setAppRules((rules) => rules.map((item) => item.id === id ? { ...item, proxy } : item))
  }

  const removeRule = (id: string) => {
    setAppRules((rules) => rules.filter((item) => item.id !== id))
  }

  const save = async () => {
    if (!window.api || !profileId || unavailable || !changed) return
    setSaving(true)
    setError(null)
    try {
      const allRules = await window.api.profiles.getCustomRules(profileId)
      if (JSON.stringify(allRules.filter(isAppRule)) !== JSON.stringify(initialRules)) {
        throw new Error(t('appsChangedElsewhere'))
      }
      // Preserve other rules and the positions of existing application rules.
      const replacements = new Map(appRules.map((rule) => [rule.id, rule]))
      const existingIds = new Set(initialRules.map((rule) => rule.id))
      const merged = allRules.flatMap((rule) => {
        if (!isAppRule(rule)) return [rule]
        const replacement = replacements.get(rule.id)
        return replacement ? [replacement] : []
      })
      const added = appRules
        .filter((rule) => !existingIds.has(rule.id))
        .map((rule, index) => ({ ...rule, position: 'top' as const, offset: index }))
      const updatedMerged = added.length > 0
        ? merged.map((rule) => rule.position !== 'bottom' && typeof rule.offset === 'number'
            ? { ...rule, offset: rule.offset + added.length }
            : rule)
        : merged
      await window.api.profiles.saveCustomRules(profileId, [...added, ...updatedMerged])
      onSaved?.()
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return {
    profileId,
    availableGroups,
    baseRouteOptions,
    customApp,
    setCustomApp,
    route,
    setRoute,
    query,
    setQuery,
    appRules,
    loading,
    saving,
    error,
    changed,
    unavailable,
    search,
    visibleRules,
    visibleProcesses,
    activeProcesses,
    input,
    isDuplicate,
    validInput,
    addProcess,
    updateRuleProxy,
    removeRule,
    save
  }
}
