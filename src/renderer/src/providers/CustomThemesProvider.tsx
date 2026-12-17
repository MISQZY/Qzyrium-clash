import { useTranslations } from '../i18n'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BUILTIN_THEMES,
  packToThemeDefinition,
  normalizeThemePack,
  deepMerge,
  type ThemeDefinition,
  type CustomThemePack
} from '../lib/theme'
import { deriveTitleBarOverlay } from '../lib/color'
import { formatThemeTemplate, parseThemeFile } from '../lib/theme-template'
import { MAX_THEME_BYTES, uniqueThemeId, validateThemeInput, validateThemePack } from '@shared/theme-validation'

const THEME_CACHE_KEY = 'qzyrium:customThemeCache'

const supportsCache = new Map<string, boolean>()
const MAX_SUPPORTS_CACHE = 512
let lastWrittenCache: string | null = null

function supportsCssToken(key: string, value: string): boolean {
  const prop = key === '--radius' ? 'border-radius' : 'color'
  const cacheKey = `${prop}\0${value}`
  let supported = supportsCache.get(cacheKey)
  if (supported === undefined) {
    supported = CSS.supports(prop, value)
    if (supportsCache.size >= MAX_SUPPORTS_CACHE) {
      supportsCache.delete(supportsCache.keys().next().value!)
    }
    supportsCache.set(cacheKey, supported)
  }
  return supported
}

function readCache(): CustomThemePack[] {
  try {
    const raw = localStorage.getItem(THEME_CACHE_KEY)
    if (!raw) return []
    lastWrittenCache = raw
    return validPacks(JSON.parse(raw))
  } catch {
    return []
  }
}

function validPacks(value: unknown): CustomThemePack[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.filter((pack): pack is CustomThemePack => {
    try {
      validateThemePack(pack)
      if (Object.entries(pack.colors).some(([key, value]) => !supportsCssToken(key, value))) return false
      const id = pack.id.toLowerCase()
      if (seen.has(id)) return false
      seen.add(id)
      return true
    } catch { return false }
  })
}

function writeCache(value: CustomThemePack[]): void {
  try {
    const serialized = JSON.stringify(value)
    if (serialized === lastWrittenCache) return
    lastWrittenCache = serialized
    localStorage.setItem(THEME_CACHE_KEY, serialized)
  } catch {
    // Cache write failed
  }
}

export type UploadOutcome = 'ok' | 'invalid' | 'cancelled'
export type ThemeImportChoice = 'replace' | 'copy' | 'cancel'
export type ResolveThemeConflict = (theme: ThemeDefinition) => Promise<ThemeImportChoice>

interface CustomThemesContextValue {
  customThemes: ThemeDefinition[]
  uploadTheme: (resolveConflict?: ResolveThemeConflict) => Promise<UploadOutcome>
  deleteCustomTheme: (id: string) => Promise<void>
  downloadExampleTheme: () => Promise<boolean>
  loaded: boolean
  loadFailed: boolean
  skippedThemes: boolean
}

const CustomThemesContext = createContext<CustomThemesContextValue | null>(null)

export function CustomThemesProvider({ children }: { children: ReactNode }) {
  const t = useTranslations('networksettings')
  const [loaded, setLoaded] = useState(() => !window.api?.theme?.getCustomThemes)
  const [loadFailed, setLoadFailed] = useState(false)
  const [skippedThemes, setSkippedThemes] = useState(false)
  const [customThemes, setCustomThemes] = useState<ThemeDefinition[]>(() => {
    const cached = readCache().map(packToThemeDefinition)
    const boot = window.api?.bootAppearance?.theme
    return boot && !BUILTIN_THEMES.some(theme => theme.id === boot.id)
      ? [...cached.filter(theme => theme.id !== boot.id), boot] : cached
  })

  const lastSignatureRef = useRef<string | null>(null)
  const requestSeqRef = useRef(0)

  const cacheThemePacks = useCallback((packs: CustomThemePack[]): CustomThemePack[] => {
    const normalized = validPacks(packs).map(normalizeThemePack)
    writeCache(normalized)
    return normalized
  }, [])

  const applyThemePacks = useCallback((packs: CustomThemePack[]) => {
    const valid = cacheThemePacks(packs)
    const signature = JSON.stringify(valid)
    if (signature !== lastSignatureRef.current) {
      lastSignatureRef.current = signature
      setCustomThemes(valid.map(packToThemeDefinition))
    }
    return valid
  }, [cacheThemePacks])

  useEffect(() => {
    let cancelled = false
    const loadThemes = () => {
      if (!window.api?.theme?.getCustomThemes) {
        setLoaded(true)
        return
      }
      const seq = ++requestSeqRef.current
      window.api.theme
        .getCustomThemes()
        .then((result) => {
          if (cancelled || seq !== requestSeqRef.current) return
          const packs = result.themes
          const valid = applyThemePacks(packs)
          setLoadFailed(false)
          setSkippedThemes(valid.length !== packs.length || result.skippedFiles.length > 0)
          setLoaded(true)
        })
        .catch(() => {
          if (!cancelled && seq === requestSeqRef.current) {
            setLoadFailed(true)
            setLoaded(true)
          }
        })
    }
    loadThemes()
    const offSettings = window.api?.events?.onSettingsChanged?.(() => {
      loadThemes()
    })
    const onVisibilityChange = () => {
      if (!document.hidden) loadThemes()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      cancelled = true
      offSettings?.()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [applyThemePacks])

  const deleteCustomTheme = useCallback(
    async (id: string): Promise<void> => {
      if (!window.api?.theme?.deleteCustomTheme) {
        const updated = customThemes.filter((t) => t.id !== id)
        const packs = updated.map((t) => ({ id: t.id, name: t.name ?? t.id, mode: t.mode, colors: t.colors, titleBarOverlay: t.titleBarOverlay }))
        writeCache(packs)
        lastSignatureRef.current = JSON.stringify(packs)
        setCustomThemes(updated)
        return
      }
      const packs = await window.api.theme.deleteCustomTheme(id)
      applyThemePacks(packs)
    },
    [applyThemePacks, customThemes]
  )

  const uploadTheme = useCallback(async (resolveConflict?: ResolveThemeConflict): Promise<UploadOutcome> => {
    if (!window.api?.theme?.openConfigFile) return 'cancelled'
    const file = await window.api.theme.openConfigFile()
    if (!file) return 'cancelled'

    let parsed: unknown
    try {
      if (new TextEncoder().encode(file.content).length > MAX_THEME_BYTES) return 'invalid'
      parsed = parseThemeFile(file.content)
      validateThemeInput(parsed)
      for (const [key, value] of Object.entries(parsed.colors ?? {})) {
        if (!CSS.supports(key === '--radius' ? 'border-radius' : 'color', value)) return 'invalid'
      }
    } catch {
      return 'invalid'
    }
    if (!parsed || typeof parsed !== 'object') return 'invalid'
    const payload = parsed as Partial<CustomThemePack>
    if (payload.mode === undefined && payload.colors === undefined) return 'invalid'

    const mode = payload.mode === 'light' ? 'light' : 'dark'
    let name = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : t('customThemeDefaultName')
    const existingIds = [...BUILTIN_THEMES.map((t) => t.id), ...customThemes.map((t) => t.id)]
    const sourceId = payload.id || name
    const candidateId = uniqueThemeId(sourceId, [])
    const existing = customThemes.find(theme => theme.id.toLowerCase() === sourceId.toLowerCase())
      ?? customThemes.find(theme => theme.id.toLowerCase() === candidateId)
    const choice = existing ? await resolveConflict?.(existing) ?? 'cancel' : 'copy'
    if (choice === 'cancel') return 'cancelled'
    const id = choice === 'replace' && existing ? existing.id : uniqueThemeId(sourceId, existingIds)
    if (choice === 'copy' && existing) name = t('themeCopyName', { name: name.slice(0, 100) })
    const base = BUILTIN_THEMES.find((t) => t.mode === mode) ?? BUILTIN_THEMES[0]
    const colors = deepMerge(base.colors, (payload.colors as Record<string, string>) ?? {})
    const pack: CustomThemePack = {
      id,
      name,
      mode,
      colors,
      titleBarOverlay: deriveTitleBarOverlay(colors, payload.titleBarOverlay ?? base.titleBarOverlay)
    }
    const packs = await window.api.theme.saveCustomTheme(pack)
    applyThemePacks(packs)
    return 'ok'
  }, [customThemes, applyThemePacks, t])

  const downloadExampleTheme = useCallback(async (): Promise<boolean> => {
    if (!window.api?.theme?.saveConfigFile) return false
    const darkTheme = BUILTIN_THEMES.find((t) => t.id === 'dark') ?? BUILTIN_THEMES[0]
    return window.api.theme.saveConfigFile('example-theme.jsonc', formatThemeTemplate(darkTheme, t('exampleThemeName')))
  }, [t])

  const value = useMemo<CustomThemesContextValue>(
    () => ({
      customThemes,
      uploadTheme,
      deleteCustomTheme,
      downloadExampleTheme,
      loaded,
      loadFailed,
      skippedThemes
    }),
    [customThemes, uploadTheme, deleteCustomTheme, downloadExampleTheme, loaded, loadFailed, skippedThemes]
  )

  return <CustomThemesContext.Provider value={value}>{children}</CustomThemesContext.Provider>
}

export function useCustomThemes(): CustomThemesContextValue {
  const ctx = useContext(CustomThemesContext)
  if (!ctx) throw new Error('useCustomThemes must be used within a CustomThemesProvider')
  return ctx
}
