import { useMemo } from 'react'
import { Sliders, Plus, Trash2, LoaderCircle, AppWindow, Activity, HelpCircle } from 'lucide-react'
import { InfoTooltip } from '../ui/info-tooltip'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../ui/dialog'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { SearchInput } from '../ui/search-input'
import { SelectField } from '../ui/select'
import { ScrollArea } from '../ui/scroll-area'
import { ProcessIcon } from '../ProcessIcon'
import { useTranslations } from '../../i18n'
import { getProcessDisplayName } from '../../lib/connections'
import { useSplitTunneling } from '../../hooks/useSplitTunneling'

export interface SplitTunnelingDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: () => void
}

export function SplitTunnelingDialog({ open, onOpenChange, onSaved }: SplitTunnelingDialogProps) {
  const t = useTranslations('rules')
  const common = useTranslations('common')
  const {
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
  } = useSplitTunneling({ open, onOpenChange, onSaved })

  const processPathByName = useMemo(() => {
    const map = new Map<string, string | undefined>()
    for (const process of activeProcesses) {
      map.set(process.name.toLowerCase(), process.path)
    }
    return map
  }, [activeProcesses])

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!saving) onOpenChange(value) }}>
      <DialogContent className="max-w-2xl p-0 gap-0 overflow-hidden flex flex-col max-h-[88dvh]">
        <DialogHeader className="px-5 py-3.5 pr-12 border-b border-border/60 bg-muted/15 shrink-0 text-left">
          <div className="flex items-center gap-2.5">
            <div className="size-9 rounded-lg bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
              <Sliders className="size-4.5" />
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
              if (!unavailable && validInput && !isDuplicate(input.type, input.payload)) addProcess(customApp)
            }}>
              <div className="relative flex-1 min-w-0">
                <Input aria-label={t('addCustomApp')} value={customApp} onChange={(event) => setCustomApp(event.target.value)}
                  placeholder={t('appNamePlaceholder')} className="font-mono placeholder:font-sans text-xs h-8 pr-8" />
                <InfoTooltip
                  side="bottom"
                  contentClassName="max-w-64"
                  content={<p className="text-[11px] leading-snug">{t('appInputHint')}</p>}
                >
                  <button
                    type="button"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center text-muted-foreground/60 hover:text-foreground transition-colors cursor-help rounded-full"
                    aria-label={t('appInputHint')}
                  >
                    <HelpCircle className="size-3.5 shrink-0" />
                  </button>
                </InfoTooltip>
              </div>
              <SelectField
                value={route}
                onValueChange={setRoute}
                disabled={unavailable}
                aria-label={t('newAppRoute')}
                className="w-36 sm:w-44 min-w-0 shrink-0"
                options={baseRouteOptions}
              />
              <Button type="submit" size="sm" variant="outline" className="h-8 gap-1.5 shrink-0"
                disabled={unavailable || !validInput || isDuplicate(input.type, input.payload)}>
                <Plus className="size-3.5" />{t('add')}
              </Button>
            </form>
          </fieldset>

          <div className="flex flex-col flex-1 min-h-0 gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
              <h3 className="text-xs font-semibold">{t('configuredApps')} <span className="ml-1 text-muted-foreground tabular-nums">{appRules.length}</span></h3>
              <SearchInput
                aria-label={t('searchApps')}
                placeholder={t('searchApps')}
                value={query}
                onValueChange={setQuery}
                className="w-48"
              />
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
                      : processPathByName.get(rule.payload.toLowerCase())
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
                        <SelectField
                          value={rule.proxy}
                          onValueChange={(value) => updateRuleProxy(rule.id, value)}
                          disabled={unavailable}
                          aria-label={t('appRoute', { app: rule.payload })}
                          className="w-36 sm:w-44 min-w-0"
                          options={[
                            ...baseRouteOptions,
                            ...(!['DIRECT', 'REJECT', ...availableGroups].includes(rule.proxy)
                              ? [{ value: rule.proxy, label: rule.proxy }]
                              : [])
                          ]}
                        />
                        <Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground hover:text-destructive"
                          aria-label={t('removeApp', { app: rule.payload })} disabled={unavailable}
                          onClick={() => removeRule(rule.id)}>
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
                const added = isDuplicate('PROCESS-NAME', process.name) || (!!process.path && isDuplicate('PROCESS-PATH', process.path))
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
