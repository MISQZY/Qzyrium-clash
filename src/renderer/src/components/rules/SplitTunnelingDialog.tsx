import { useState, useMemo, useEffect } from 'react'
import { Sliders, Plus, Trash2, LoaderCircle, AppWindow, Search, Activity, HelpCircle } from 'lucide-react'
import { Tooltip } from 'radix-ui'
import type { CustomRuleItem } from '@shared/profile'
import type { ConnectionItem } from '@shared/mihomo'
import { createRuleId } from '@shared/rule-editor'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../ui/dialog'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { ScrollArea } from '../ui/scroll-area'
import { ProcessIcon } from '../ProcessIcon'
import { useTranslations } from '../../i18n'
import { useProfiles, useProxies } from '../../stores/useAppStore'
import { getProcessDisplayName } from '../../lib/connections'

export interface SplitTunnelingDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: () => void
}

// Subscription overrides belong to the full editor; removing one may restore a source rule.
const isAppRule = (rule: CustomRuleItem) =>
  (rule.type === 'PROCESS-NAME' || rule.type === 'PROCESS-PATH') &&
  rule.sourceRule === undefined && !rule.isDeleted

function normalizeApp(value: string) {
  const payload = value.trim().replace(/^"(.*)"$/, '$1').trim()
  return { payload, type: /[/\\]/.test(payload) ? 'PROCESS-PATH' : 'PROCESS-NAME' }
}

export function SplitTunnelingDialog({ open, onOpenChange, onSaved }: SplitTunnelingDialogProps) {
  const t = useTranslations('rules')
  const common = useTranslations('common')
  const { activeProfile } = useProfiles()
  const { proxies } = useProxies()
  const availableGroups = useMemo(() => Object.entries(proxies)
    .filter(([, node]) => 'all' in node)
    .map(([name]) => name)
    .filter((name) => !['DIRECT', 'GLOBAL', 'REJECT'].includes(name)), [proxies])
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
  const input = normalizeApp(customApp)
  const duplicate = (type: string, payload: string) => appRules.some(
    (rule) => rule.type === type && rule.payload.toLowerCase() === payload.toLowerCase()
  )
  const validInput = !!input.payload && !/[,\r\n]/.test(input.payload)

  const addProcess = (value: string) => {
    const { payload, type } = normalizeApp(value)
    if (!payload || /[,\r\n]/.test(payload)) return
    setAppRules((rules) => rules.some((rule) => rule.type === type && rule.payload.toLowerCase() === payload.toLowerCase())
      ? rules
      : [...rules, { id: createRuleId(), type, payload, proxy: route, position: 'top' }])
    setCustomApp('')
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

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!saving) onOpenChange(value) }}>
      <DialogContent className="max-w-2xl p-0 gap-0 overflow-hidden flex flex-col max-h-[88dvh]">
        <DialogHeader className="px-4 py-3 pr-12 border-b border-border/60 shrink-0 text-left">
          <div className="flex items-center gap-2.5">
            <div className="size-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Sliders className="size-4" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-sm font-semibold leading-snug [overflow-wrap:anywhere]">{t('splitTunnelingTitle')}</DialogTitle>
              <DialogDescription className="sr-only">{t('splitTunnelingDescription')}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="p-4 flex flex-col flex-1 min-h-0 overflow-hidden gap-3 [overflow-wrap:anywhere]">
          {!profileId && <p role="status" className="text-xs text-muted-foreground shrink-0">{t('selectProfileForApps')}</p>}
          {error && <p role="alert" className="text-xs text-destructive bg-destructive/10 px-3 py-2 rounded-lg shrink-0">{error}</p>}

          <fieldset disabled={unavailable} className="min-w-0 shrink-0">
            <form className="flex items-center gap-2" onSubmit={(event) => {
              event.preventDefault()
              if (!unavailable && validInput && !duplicate(input.type, input.payload)) addProcess(customApp)
            }}>
              <div className="relative flex-1 min-w-0">
                <Input aria-label={t('addCustomApp')} value={customApp} onChange={(event) => setCustomApp(event.target.value)}
                  placeholder={t('appNamePlaceholder')} className="font-mono placeholder:font-sans text-xs h-8 pr-8" />
                <Tooltip.Provider delayDuration={150}>
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <button
                        type="button"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center text-muted-foreground/60 hover:text-foreground transition-colors cursor-help rounded-full"
                        aria-label={t('appInputHint')}
                      >
                        <HelpCircle className="size-3.5 shrink-0" />
                      </button>
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Content side="bottom" sideOffset={6} className="sidebar-tooltip max-w-64">
                        <p className="text-[11px] leading-snug">{t('appInputHint')}</p>
                        <Tooltip.Arrow className="fill-popover" />
                      </Tooltip.Content>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                </Tooltip.Provider>
              </div>
              <Select value={route} onValueChange={setRoute} disabled={unavailable}>
                <SelectTrigger aria-label={t('newAppRoute')} className="h-8 text-xs w-36 sm:w-44 min-w-0 shrink-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="DIRECT" className="text-xs">{t('routeDirect')}</SelectItem>
                  {availableGroups.map((name) => (
                    <SelectItem key={name} value={name} className="text-xs">{name}</SelectItem>
                  ))}
                  <SelectItem value="REJECT" className="text-xs">{'REJECT'}</SelectItem>
                </SelectContent>
              </Select>
              <Button type="submit" size="sm" variant="outline" className="h-8 gap-1.5 shrink-0"
                disabled={unavailable || !validInput || duplicate(input.type, input.payload)}>
                <Plus className="size-3.5" />{t('add')}
              </Button>
            </form>
          </fieldset>

          <div className="flex flex-col flex-1 min-h-0 gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
              <h3 className="text-xs font-semibold">{t('configuredApps')} <span className="ml-1 text-muted-foreground tabular-nums">{appRules.length}</span></h3>
              <div className="relative w-48">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
                <Input aria-label={t('searchApps')} placeholder={t('searchApps')} value={query}
                  onChange={(event) => setQuery(event.target.value)} className="h-8 pl-8 text-xs" />
              </div>
            </div>
            <ScrollArea className="flex-1 min-h-32 h-[240px] rounded-xl border border-border/70">
              {loading ? (
                <div role="status" className="flex h-full min-h-32 items-center justify-center p-4">
                  <LoaderCircle aria-label={t('configuredApps')} className="size-5 animate-spin text-muted-foreground" />
                </div>
              ) : visibleRules.length === 0 ? (
                <div className="flex h-full min-h-32 flex-col items-center justify-center p-4 text-center text-xs text-muted-foreground">
                  <AppWindow className="size-6 mb-1.5 opacity-50" />
                  <p>{search ? t('noMatchingApps') : t('noConfiguredApps')}</p>
                </div>
              ) : (
                <div className="divide-y divide-border/60">
                  {visibleRules.map((rule) => {
                    const processPath = rule.type === 'PROCESS-PATH' ? rule.payload
                      : activeProcesses.find((process) => process.name.toLowerCase() === rule.payload.toLowerCase())?.path
                    return (
                    <div key={rule.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1 basis-40">
                        <ProcessIcon processName={getProcessDisplayName(processPath, rule.payload)}
                          processPath={processPath || rule.payload} className="size-5 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <p className="font-mono text-xs whitespace-normal [overflow-wrap:anywhere]" title={rule.payload}>{rule.payload}</p>
                          {rule.enabled === false && <span className="text-[10px] text-muted-foreground">{t('appRuleDisabled')}</span>}
                        </div>
                      </div>
                      <Select
                        value={rule.proxy}
                        onValueChange={(value) => setAppRules((rules) => rules.map((item) => item.id === rule.id ? { ...item, proxy: value } : item))}
                        disabled={unavailable}
                      >
                        <SelectTrigger aria-label={t('appRoute', { app: rule.payload })} className="text-xs h-8 w-36 sm:w-44 min-w-0">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="DIRECT" className="text-xs">{t('routeDirect')}</SelectItem>
                          {availableGroups.map((name) => (
                            <SelectItem key={name} value={name} className="text-xs">{name}</SelectItem>
                          ))}
                          <SelectItem value="REJECT" className="text-xs">{'REJECT'}</SelectItem>
                          {!['DIRECT', 'REJECT', ...availableGroups].includes(rule.proxy) && (
                            <SelectItem value={rule.proxy} className="text-xs">{rule.proxy}</SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                      <Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground hover:text-destructive"
                        aria-label={t('removeApp', { app: rule.payload })} disabled={unavailable}
                        onClick={() => setAppRules((rules) => rules.filter((item) => item.id !== rule.id))}>
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                    )
                  })}
                </div>
              )}
            </ScrollArea>
          </div>

          <div className="space-y-1.5 shrink-0">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold"><Activity className="size-3.5 text-primary" />{t('activeProcesses')}</h3>
            <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">
              {visibleProcesses.map((process) => {
                const added = duplicate('PROCESS-NAME', process.name) || (!!process.path && duplicate('PROCESS-PATH', process.path))
                return (
                  <Button key={process.name} type="button" variant="outline" size="sm" className="gap-1.5 h-auto min-h-7 py-1 text-xs max-w-full min-w-0 whitespace-normal text-left"
                    disabled={unavailable || added} onClick={() => addProcess(process.name)}>
                    <ProcessIcon processName={process.name} processPath={process.path} className="size-3.5 shrink-0" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{process.name}</span>
                    {!added && <Plus className="size-3 shrink-0" />}
                  </Button>
                )
              })}
              {visibleProcesses.length === 0 && <p className="text-xs text-muted-foreground py-1">{search ? t('noMatchingApps') : t('noActiveProcesses')}</p>}
            </div>
          </div>
        </div>

        <DialogFooter className="px-4 py-3 border-t border-border/60 bg-muted/15 flex-row justify-between sm:justify-between shrink-0">
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={saving}>{t('cancel')}</Button>
          <Button type="button" size="sm" onClick={save} disabled={unavailable || !changed} className="gap-1.5">
            {saving && <LoaderCircle className="size-3.5 animate-spin" />}{common('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
