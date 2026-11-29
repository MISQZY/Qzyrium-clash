import { useState, useEffect, useMemo } from 'react'
import { ShieldPlus, LoaderCircle } from 'lucide-react'
import type { ConnectionItem } from '@shared/mihomo'
import type { CustomRuleItem } from '@shared/profile'
import { createRuleId } from '@shared/rule-editor'
import { validateRulePayload } from '@shared/rule-validation'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../ui/dialog'
import { Button } from '../ui/button'
import { Textarea } from '../ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { ProcessIcon } from '../ProcessIcon'
import { useTranslations } from '../../i18n'
import { useProfiles, useProxies } from '../../stores/useAppStore'
import { getProcessDisplayName, getSubDomains, isIPv6 } from '../../lib/connections'
import type { ProcessGroup } from '../../lib/connections'

export interface QuickRuleDialogProps {
  connection?: ConnectionItem | null
  processGroup?: ProcessGroup | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated?: () => void
}

interface RuleOption {
  type: string
  payload: string
}

export function QuickRuleDialog({ connection, processGroup, open, onOpenChange, onCreated }: QuickRuleDialogProps) {
  const t = useTranslations('connections')
  const common = useTranslations('common')
  const { activeProfile } = useProfiles()
  const { proxies } = useProxies()
  const [selectedType, setSelectedType] = useState('DOMAIN-SUFFIX')
  const [payload, setPayload] = useState('')
  const [selectedAction, setSelectedAction] = useState('DIRECT')
  const [position, setPosition] = useState<'top' | 'bottom'>('top')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const availableGroups = useMemo(() => Object.entries(proxies)
    .filter(([, node]) => 'all' in node)
    .map(([name]) => name)
    .filter((name) => !['DIRECT', 'REJECT', 'GLOBAL'].includes(name)), [proxies])

  const candidateOptions = useMemo<RuleOption[]>(() => {
    if (processGroup) {
      const options: RuleOption[] = []
      if (processGroup.path || processGroup.connections.some((item) => item.metadata.process)) {
        options.push({ type: 'PROCESS-NAME', payload: processGroup.name })
      }
      if (processGroup.path) options.push({ type: 'PROCESS-PATH', payload: processGroup.path })
      return options
    }
    if (!connection) return []
    const options: RuleOption[] = []
    const metadata = connection.metadata
    const host = metadata.host || metadata.sniffHost
    const process = getProcessDisplayName(metadata.processPath, metadata.process, '')
    if (host) {
      options.push({ type: 'DOMAIN-SUFFIX', payload: getSubDomains(host)[0] || host })
      options.push({ type: 'DOMAIN', payload: host })
    }
    if (process) options.push({ type: 'PROCESS-NAME', payload: process })
    if (metadata.processPath) options.push({ type: 'PROCESS-PATH', payload: metadata.processPath })
    if (metadata.destinationIP) {
      options.push({ type: isIPv6(metadata.destinationIP) ? 'IP-CIDR6' : 'IP-CIDR',
        payload: `${metadata.destinationIP}${isIPv6(metadata.destinationIP) ? '/128' : '/32'}` })
    }
    return options
  }, [connection, processGroup])

  useEffect(() => {
    if (!open) return
    setSelectedType(candidateOptions[0]?.type || 'DOMAIN-SUFFIX')
    setPayload(candidateOptions[0]?.payload || '')
    setSelectedAction('DIRECT')
    setPosition('top')
    setError(null)
  }, [open, candidateOptions])

  const valid = !!payload.trim() && !/[,\r\n]/.test(payload) && validateRulePayload(selectedType, payload)
  const handleSave = async () => {
    if (!window.api || !activeProfile || !valid || saving) return
    setSaving(true)
    setError(null)
    try {
      const existing = await window.api.profiles.getCustomRules(activeProfile.id)
      const newRule: CustomRuleItem = {
        id: createRuleId(), type: selectedType, payload: payload.trim(), proxy: selectedAction, position, offset: 0
      }
      const updatedExisting = existing.map((rule) => {
        if (position === 'bottom') {
          return rule.position === 'bottom' && typeof rule.offset === 'number'
            ? { ...rule, offset: rule.offset + 1 }
            : rule
        }
        return rule.position !== 'bottom' && typeof rule.offset === 'number'
          ? { ...rule, offset: rule.offset + 1 }
          : rule
      })
      await window.api.profiles.saveCustomRules(activeProfile.id,
        position === 'bottom' ? [...updatedExisting, newRule] : [newRule, ...updatedExisting])
      onCreated?.()
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  if (!connection && !processGroup) return null
  const processPath = processGroup?.path || connection?.metadata.processPath
  const processName = processGroup?.name || getProcessDisplayName(processPath, connection?.metadata.process, '')
  const optionLabel = (type: string) => {
    if (type === 'DOMAIN-SUFFIX') return t('domainSuffixMatch')
    if (type === 'DOMAIN') return t('exactDomainMatch')
    if (type === 'PROCESS-NAME') return t('processName')
    if (type === 'PROCESS-PATH') return t('processPathMatch')
    return t('destinationIP')
  }

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!saving) onOpenChange(value) }}>
      <DialogContent className="max-w-lg p-0 gap-0 flex flex-col max-h-[85dvh] overflow-hidden">
        <DialogHeader className="px-5 py-3.5 pr-12 border-b border-border/60 bg-muted/15 shrink-0 text-left">
          <div className="flex items-center gap-2.5 min-w-0">
            {processName ? (
              <div className="size-9 text-primary flex items-center justify-center shrink-0">
                <ProcessIcon processPath={processPath} processName={processName} className="size-7" fallbackClassName="size-5.5" />
              </div>
            ) : (
              <div className="size-9 rounded-lg bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
                <ShieldPlus className="size-5" />
              </div>
            )}
            <div className="min-w-0">
              <DialogTitle className="text-base leading-snug [overflow-wrap:anywhere]">{t('quickRule')}</DialogTitle>
              {processName && <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{processName}</p>}
            </div>
          </div>
          <DialogDescription className="sr-only">{t('quickRuleDescription')}</DialogDescription>
        </DialogHeader>

        <div inert={saving} aria-busy={saving} className="p-4 space-y-4 overflow-y-auto min-h-0 min-w-0 [overflow-wrap:anywhere]">
          <div className="space-y-1.5">
            <span className="block text-xs text-muted-foreground">{t('ruleType')}</span>
            <Select
              value={selectedType}
              onValueChange={(value) => {
                const option = candidateOptions.find((item) => item.type === value)
                if (option) { setSelectedType(option.type); setPayload(option.payload) }
              }}
            >
              <SelectTrigger aria-label={t('ruleType')} className="w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {candidateOptions.map((option) => (
                  <SelectItem key={option.type} value={option.type} className="text-xs">
                    {optionLabel(option.type)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">{t('rulePayload')}</span>
            <Textarea aria-label={t('rulePayload')} value={payload} onChange={(event) => setPayload(event.target.value)}
              rows={3} className="min-h-20 resize-y text-xs whitespace-pre-wrap [overflow-wrap:anywhere]" />
          </label>

          <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-3">
            <div className="min-w-0 space-y-1.5">
              <span className="block text-xs text-muted-foreground">{t('ruleAction')}</span>
              <Select value={selectedAction} onValueChange={setSelectedAction}>
                <SelectTrigger aria-label={t('ruleAction')} className="w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="DIRECT" className="text-xs">{t('directDescription')}</SelectItem>
                  {availableGroups.map((name) => (
                    <SelectItem key={name} value={name} className="text-xs">{name}</SelectItem>
                  ))}
                  <SelectItem value="GLOBAL" className="text-xs">{'GLOBAL'}</SelectItem>
                  <SelectItem value="REJECT" className="text-xs">{t('rejectDescription')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0 space-y-1.5">
              <span className="block text-xs text-muted-foreground">{t('position')}</span>
              <Select value={position} onValueChange={(value) => setPosition(value as 'top' | 'bottom')}>
                <SelectTrigger aria-label={t('position')} className="w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="top" className="text-xs">{t('positionTop')}</SelectItem>
                  <SelectItem value="bottom" className="text-xs">{t('positionBottom')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {!activeProfile && <p role="alert" className="text-xs text-destructive">{t('noActiveProfile')}</p>}
          {error && <p role="alert" className="text-xs text-destructive bg-destructive/10 p-2 rounded-md">{error}</p>}
        </div>

        <DialogFooter className="p-4 border-t border-border/60 bg-muted/15 flex-row justify-between sm:justify-between shrink-0">
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={saving}>{common('close')}</Button>
          <Button type="button" size="sm" onClick={handleSave} disabled={saving || !activeProfile || !valid} className="gap-1.5">
            {saving && <LoaderCircle className="size-3.5 animate-spin" />}{t('createRule')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
