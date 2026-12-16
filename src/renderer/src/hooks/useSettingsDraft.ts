import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { AppConfig } from '@shared/app-config'
import { createSettingsSectionPatch, resetSettingsSection, type SettingsSection } from '@shared/settings-config'
import type { MessageKey } from '../i18n/catalogs'

function isDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!isDeepEqual(a[i], b[i])) return false
    }
    return true
  }
  const objA = a as Record<string, unknown>
  const objB = b as Record<string, unknown>
  const keysA = Object.keys(objA)
  if (keysA.length !== Object.keys(objB).length) return false
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key) || !isDeepEqual(objA[key], objB[key])) return false
  }
  return true
}

export function useSettingsDraft(section: SettingsSection, settings: AppConfig,
  onSave: (patch: Partial<AppConfig>) => Promise<void>) {
  const [form, setForm] = useState(settings)
  const [bypass, setBypass] = useState(settings.sysProxy.bypass.join('\n'))
  const [dnsHijack, setDnsHijack] = useState(settings.kernel.tun.dnsHijack.join('\n'))
  const [fallbackDns, setFallbackDns] = useState((settings.kernel.tun.fallbackDns ?? ['77.88.8.8']).join('\n'))
  const [hasEdits, setHasEdits] = useState(false)
  const [message, setMessage] = useState<MessageKey<'networksettings'> | ''>('')
  const prevSettingsRef = useRef(settings)

  const dirty = useMemo(() => {
    if (!hasEdits) return false
    const formChanged = !isDeepEqual(form, settings) ||
      bypass !== settings.sysProxy.bypass.join('\n') ||
      dnsHijack !== settings.kernel.tun.dnsHijack.join('\n') ||
      fallbackDns !== (settings.kernel.tun.fallbackDns ?? ['77.88.8.8']).join('\n')
    return formChanged
  }, [hasEdits, form, settings, bypass, dnsHijack, fallbackDns])

  useEffect(() => {
    setForm(previous => {
      if (
        previous.general.language === settings.general.language &&
        previous.general.theme === settings.general.theme &&
        previous.general.customLocalization === settings.general.customLocalization
      ) {
        return previous
      }
      return {
        ...previous,
        general: {
          ...previous.general,
          language: settings.general.language,
          theme: settings.general.theme,
          customLocalization: settings.general.customLocalization
        }
      }
    })
  }, [settings.general.language, settings.general.theme, settings.general.customLocalization])

  useEffect(() => {
    // General preferences expose capture as an immediate action, outside this draft.
    // Follow saved TUN state without discarding pending preference/override edits.
    if (section === 'settings') {
      setForm(previous => (previous.kernel.tun === settings.kernel.tun
        ? previous
        : { ...previous, kernel: { ...previous.kernel, tun: settings.kernel.tun } }))
    }
  }, [section, settings.kernel.tun])

  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  useEffect(() => {
    if (prevSettingsRef.current !== settings) {
      prevSettingsRef.current = settings
      if (!dirtyRef.current) {
        setForm(settings)
        setBypass(settings.sysProxy.bypass.join('\n'))
        setDnsHijack(settings.kernel.tun.dnsHijack.join('\n'))
        setFallbackDns((settings.kernel.tun.fallbackDns ?? ['77.88.8.8']).join('\n'))
        setHasEdits(false)
      }
    }
  }, [settings])

  const setDirty = useCallback((val: boolean) => {
    setHasEdits(val)
  }, [])

  const updateKernel = useCallback((patch: Partial<AppConfig['kernel']>) => {
    setHasEdits(true); setMessage('')
    setForm(previous => ({ ...previous, kernel: { ...previous.kernel, ...patch } }))
  }, [])
  const updateTun = useCallback((patch: Partial<AppConfig['kernel']['tun']>) => {
    setHasEdits(true); setMessage('')
    setForm(previous => ({ ...previous, kernel: { ...previous.kernel, tun: { ...previous.kernel.tun, ...patch } } }))
  }, [])
  const updateGeneral = useCallback((patch: Partial<AppConfig['general']>) => {
    setHasEdits(true); setMessage('')
    setForm(previous => ({ ...previous, general: { ...previous.general, ...patch } }))
  }, [])
  const updateSysProxy = useCallback((patch: Partial<AppConfig['sysProxy']>) => {
    setHasEdits(true); setMessage('')
    setForm(previous => ({ ...previous, sysProxy: { ...previous.sysProxy, ...patch } }))
  }, [])
  const discard = useCallback(() => {
    setForm(settings); setBypass(settings.sysProxy.bypass.join('\n'))
    setDnsHijack(settings.kernel.tun.dnsHijack.join('\n'))
    setFallbackDns((settings.kernel.tun.fallbackDns ?? ['77.88.8.8']).join('\n'))
    setHasEdits(false); setMessage('')
  }, [settings])
  const resetToDefaults = useCallback(() => {
    const reset = resetSettingsSection(form, section)
    setForm(reset)
    setBypass(reset.sysProxy.bypass.join('\n'))
    setDnsHijack(reset.kernel.tun.dnsHijack.join('\n'))
    setFallbackDns((reset.kernel.tun.fallbackDns ?? ['77.88.8.8']).join('\n'))
    setHasEdits(true)
    setMessage('')
  }, [form, section])
  const save = useCallback(async (event: FormEvent) => {
    event.preventDefault(); setMessage('')
    if (section === 'mihomo' && !form.kernel.inheritMixedPort && form.kernel.mixedPort === form.kernel.controllerPort) {
      setMessage('mixedAndControllerPortsMustBeDifferent'); return
    }
    try {
      await onSave(createSettingsSectionPatch(section, { form, bypass, dnsHijack, fallbackDns }, settings))
      setHasEdits(false); setMessage('changesSaved')
    } catch { setMessage('changesCouldNotBeAppliedCheckTheErrorAbove') }
  }, [section, form, bypass, dnsHijack, fallbackDns, settings, onSave])

  const latestRef = useRef({ section, form, bypass, dnsHijack, fallbackDns, settings, dirty, onSave })
  latestRef.current = { section, form, bypass, dnsHijack, fallbackDns, settings, dirty, onSave }

  const saveIfDirty = useCallback(async () => {
    const current = latestRef.current
    if (!current.dirty) return true
    try {
      await current.onSave(createSettingsSectionPatch(current.section, {
        form: current.form,
        bypass: current.bypass,
        dnsHijack: current.dnsHijack,
        fallbackDns: current.fallbackDns
      }, current.settings))
      setHasEdits(false)
      return true
    } catch {
      setMessage('changesCouldNotBeAppliedCheckTheErrorAbove')
      return false
    }
  }, [])

  return useMemo(() => ({
    form, setForm, bypass, setBypass, dnsHijack, setDnsHijack, fallbackDns, setFallbackDns, dirty, setDirty, message, setMessage,
    updateKernel, updateTun, updateGeneral, updateSysProxy, discard, resetToDefaults, save, saveIfDirty
  }), [form, bypass, dnsHijack, fallbackDns, dirty, setDirty, message, updateKernel, updateTun, updateGeneral, updateSysProxy, discard, resetToDefaults, save, saveIfDirty])
}

export type SettingsDraft = ReturnType<typeof useSettingsDraft>
