import { NativeSelect } from '../ui/native-select'

import { useTranslations } from '../../i18n'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Download, Upload, Trash2, Palette, Power, Gauge, Keyboard, FileText, Activity, RefreshCw } from 'lucide-react'

import type { AppConfig } from '@shared/app-config'
import { DEFAULT_APP_CONFIG } from '@shared/app-config'
import { supportsTrayHoverWindow } from '@shared/tray-popup'
import { generalFields } from '@shared/settings-fields'

import { SettingRow } from '../Page'
import { SettingSwitchRow } from '../SettingSwitchRow'

import { Button } from '../ui/button'

import { SettingsFields } from '../SettingsFields'
import { ShortcutSettings } from '../ShortcutSettings'
import { ThemeSelect } from '../ThemeSelect'
import { SettingsDisclosure } from '../SettingsDisclosure'
import { CustomLocalizationSettings } from '../CustomLocalizationSettings'
import { useCustomThemes, type ThemeImportChoice } from '../../providers/CustomThemesProvider'
import { ScrollArea } from '../ui/scroll-area'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle, AlertDialogTrigger } from '../ui/alert-dialog'

import type { SettingsDraft } from '../../hooks/useSettingsDraft'
import { SettingsGroup } from './SettingsGroup'
import { ServiceCheckSettings } from './ServiceCheckSettings'

const selectGeneralFields = (keys: readonly string[]) =>
  keys.flatMap((key) => generalFields.filter((field) => field.key === key))

const STARTUP_FIELDS = selectGeneralFields(['autoStart', 'autoStartAsAdmin'])
const SUBSCRIPTION_FIELDS = selectGeneralFields(['autoUpdateProfiles', 'profileUpdateInterval', 'updateProfilesOnStart', 'profileStartupMaxAgeHours', 'subscriptionNotifications', 'userAgent'])
const CONNECTION_FIELDS = selectGeneralFields(['onlyVpnTraffic', 'autoCloseConnection', 'reconnectAfterSleep', 'resumeDelaySeconds', 'autoRestartCore', 'coreRestartDelaySeconds', 'coreRestartMaxAttempts'])
const LATENCY_FIELDS = selectGeneralFields(['delayTestUrl', 'delayTestTimeout', 'delayTestConcurrency'])
const PERFORMANCE_FIELDS = selectGeneralFields(['lowMemoryMode', 'disableGpu', 'isolateGpu', 'liteDashboard', 'autoReleaseWindow', 'autoReleaseWindowMinutes', 'connectionInterval', 'maxLogs'])
const UPDATE_FIELDS = selectGeneralFields(['autoCheckUpdates'])
const LOG_STORAGE_FIELDS = selectGeneralFields(['appLogEnabled', 'appLogMaxSizeMb', 'appLogArchives', 'appLogRetentionDays', 'connectionLogEnabled', 'connectionLogMaxSizeMb', 'connectionLogArchives', 'connectionLogRetentionDays'])

const InterfaceSettingsSection = memo(function InterfaceSettingsSection({
  general,
  updateGeneral
}: {
  general: AppConfig['general']
  updateGeneral: SettingsDraft['updateGeneral']
}) {
  const t = useTranslations('networksettings')
  const common = useTranslations('common')
  const { customThemes, uploadTheme, deleteCustomTheme, downloadExampleTheme, loadFailed, skippedThemes } = useCustomThemes()
  const [uploadingTheme, setUploadingTheme] = useState(false)
  const [themeBusy, setThemeBusy] = useState(false)
  const [themeError, setThemeError] = useState(false)
  const [invalidFileNotice, setInvalidFileNotice] = useState<'theme' | null>(null)
  const [conflictingTheme, setConflictingTheme] = useState('')
  const [themeConflictOpen, setThemeConflictOpen] = useState(false)
  const resolveImport = useRef<((choice: ThemeImportChoice) => void) | null>(null)
  const pendingThemeDeletion = useRef<string | null>(null)
  useEffect(() => () => { resolveImport.current?.('cancel') }, [])
  const finishImportChoice = (choice: ThemeImportChoice): void => {
    resolveImport.current?.(choice)
    resolveImport.current = null
    setThemeConflictOpen(false)
  }
  const handleUploadTheme = async (): Promise<void> => {
    setUploadingTheme(true)
    setThemeBusy(true)
    setThemeError(false)
    try {
      const result = await uploadTheme(theme => new Promise<ThemeImportChoice>(resolve => {
        resolveImport.current = resolve
        setConflictingTheme(theme.name ?? theme.id)
        setThemeConflictOpen(true)
      }))
      if (result === 'invalid') setInvalidFileNotice('theme')
    } catch {
      setThemeError(true)
    } finally {
      setUploadingTheme(false)
      setThemeBusy(false)
    }
  }
  const handleDeleteTheme = async (id: string): Promise<void> => {
    setThemeBusy(true)
    setThemeError(false)
    try {
      await deleteCustomTheme(id)
      if (general.theme === id) updateGeneral({ theme: 'dark' })
    } catch { setThemeError(true) }
    finally { setThemeBusy(false) }
  }
  const handleDownloadTheme = async (): Promise<void> => {
    setThemeBusy(true)
    setThemeError(false)
    try { await downloadExampleTheme() }
    catch { setThemeError(true) }
    finally { setThemeBusy(false) }
  }

  return <>
    <SettingsGroup title={t('interfaceGroup')} description={t('interfaceDescription')} icon={<Palette />}>
      <SettingRow title={t('language')} description={t('languageHint')}>
        <NativeSelect aria-label={t('language')} value={general.customLocalization ? `custom:${general.customLocalization}` : general.language} onChange={(event) => {
          const pack = general.customLocalizations?.find(item => `custom:${item.id}` === event.target.value)
          updateGeneral(pack ? { language: pack.baseLanguage, customLocalization: pack.id } : { language: event.target.value as AppConfig['general']['language'], customLocalization: null })
        }}>
          <option value="ru">{common('languageRussian')}</option>
          <option value="en">{common('languageEnglish')}</option>
          {(general.customLocalizations ?? []).map(pack => <option key={pack.id} value={`custom:${pack.id}`}>{pack.name}</option>)}
        </NativeSelect>
      </SettingRow>
      <SettingRow title={t('appearance')} description={t('followYourSystemThemeOrChooseOneExplicitly')}>
        <ThemeSelect value={general.theme} onValueChange={(theme) => updateGeneral({ theme })} />
      </SettingRow>
      <SettingRow title={t('sidebarPosition')} description={t('sidebarPositionHint')}>
        <NativeSelect
          aria-label={t('sidebarPosition')}
          value={general.sidebarPosition ?? 'left'}
          onChange={(event) => updateGeneral({ sidebarPosition: event.target.value as AppConfig['general']['sidebarPosition'] })}
        >
          <option value="left">{t('sidebarPositionLeft')}</option>
          <option value="right">{t('sidebarPositionRight')}</option>
          <option value="top">{t('sidebarPositionTop')}</option>
          <option value="bottom">{t('sidebarPositionBottom')}</option>
        </NativeSelect>
      </SettingRow>
      {supportsTrayHoverWindow(window.api?.platform) && (
        <SettingRow title={t('trayHoverMode')} description={t('trayHoverModeDescription')} id="general-trayHoverMode">
          <NativeSelect
            id="general-trayHoverMode"
            aria-label={t('trayHoverMode')}
            value={general.trayHoverMode ?? 'window'}
            onChange={event => updateGeneral({ trayHoverMode: event.target.value as AppConfig['general']['trayHoverMode'] })}
          >
            <option value="window">{t('trayHoverWindow')}</option>
            <option value="tooltip">{t('trayHoverTooltip')}</option>
          </NativeSelect>
        </SettingRow>
      )}
      <CustomLocalizationSettings general={general} onChange={updateGeneral} />
      <SettingsDisclosure title={t('customThemesTitle')}>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleDownloadTheme()}
            disabled={themeBusy}
          >
            <Download className="size-3.5" />
            {t('downloadExample')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleUploadTheme}
            disabled={themeBusy}
          >
            <Upload className="size-3.5" />
            {uploadingTheme ? t('uploading') : t('upload')}
          </Button>
        </div>
        {themeError && <p role="alert" className="text-xs text-destructive">{t('themeFileError')}</p>}
        {loadFailed && <p role="alert" className="text-xs text-destructive">{t('themeLoadError')}</p>}
        {skippedThemes && <p role="alert" className="text-xs text-destructive">{t('themeSkippedWarning')}</p>}
        {customThemes.length > 0 && (
          <ScrollArea className="max-h-48">
            <ul className="flex flex-col gap-1.5 pr-2">
              {customThemes.map((theme) => (
                <li
                  key={theme.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border/80 bg-card px-3 py-2 text-xs"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{theme.name ?? theme.id}</span>
                  <div className="flex shrink-0 items-center gap-2">
                    <span
                      role="img"
                      aria-label={t('themePalette', { name: theme.name ?? theme.id })}
                      className="flex shrink-0 items-center gap-1"
                      style={{ ...theme.colors, colorScheme: theme.mode } as CSSProperties}
                    >
                      {([
                        ['--background', 'themeColorBackground'],
                        ['--card', 'themeColorSurface'],
                        ['--primary', 'themeColorAccent'],
                        ['--foreground', 'themeColorText']
                      ] as const).map(([key, label]) => (
                        <span
                          key={key}
                          aria-hidden="true"
                          title={`${t(label)}: ${theme.colors[key]}`}
                          className="size-3.5 shrink-0 rounded-full border border-black/20 shadow-[0_0_0_1px_#ffffff40]"
                          style={{ backgroundColor: theme.colors[key] }}
                        />
                      ))}
                    </span>
                    <span className="text-[10px] text-muted-foreground uppercase px-1.5 py-0.5 rounded bg-muted/80">
                      {theme.mode}
                    </span>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('deleteCustom')}
                          disabled={themeBusy}
                          className="text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent onCloseAutoFocus={() => {
                        if (pendingThemeDeletion.current !== theme.id) return
                        pendingThemeDeletion.current = null
                        void handleDeleteTheme(theme.id)
                      }}>
                        <AlertDialogTitle>
                          {t('deleteConfirm', { name: theme.name ?? theme.id })}
                        </AlertDialogTitle>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
                          <AlertDialogAction
                            variant="destructive"
                            disabled={themeBusy}
                            onClick={() => { pendingThemeDeletion.current = theme.id }}
                          >
                            {t('deleteCustom')}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </li>
              ))}
            </ul>
          </ScrollArea>
        )}
      </SettingsDisclosure>
    </SettingsGroup>
    <AlertDialog open={themeConflictOpen} onOpenChange={open => { if (!open) finishImportChoice('cancel') }}>
      <AlertDialogContent>
        <AlertDialogTitle>{t('themeImportConflictTitle')}</AlertDialogTitle>
        <AlertDialogDescription>{t('themeImportConflictDescription', { name: conflictingTheme })}</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => finishImportChoice('cancel')}>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="outline" onClick={() => finishImportChoice('copy')}>{t('themeImportCopy')}</AlertDialogAction>
          <AlertDialogAction onClick={() => finishImportChoice('replace')}>{t('themeImportReplace')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={invalidFileNotice !== null} onOpenChange={(open) => !open && setInvalidFileNotice(null)}>
      <AlertDialogContent>
        <AlertDialogTitle>
          {t('invalidThemeFile')}
        </AlertDialogTitle>
        <AlertDialogFooter>
          <AlertDialogAction onClick={() => setInvalidFileNotice(null)}>
            {common('close')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
})

const ShortcutsSettingsSection = memo(function ShortcutsSettingsSection({
  shortcuts,
  busy,
  updateGeneral
}: {
  shortcuts: AppConfig['general']['shortcuts']
  busy: boolean
  updateGeneral: SettingsDraft['updateGeneral']
}) {
  const t = useTranslations('networksettings')
  return (
    <SettingsGroup title={t('shortcutsGroup')} description={t('shortcutsDescription')} icon={<Keyboard />} collapsible>
      <ShortcutSettings value={shortcuts ?? {}} disabled={busy} onChange={(nextShortcuts) => updateGeneral({ shortcuts: nextShortcuts })} />
    </SettingsGroup>
  )
})

export const GeneralPreferencesPanel = memo(function GeneralPreferencesPanel({ draft, busy }: { draft: SettingsDraft; busy: boolean }) {
  const t = useTranslations('networksettings')
  const { form, dirty, updateGeneral } = draft
  const generalValue = useMemo(() => ({ ...DEFAULT_APP_CONFIG.general, ...form.general }), [form.general])
  const handleFieldsChange = useCallback(
    (values: Record<string, unknown>) => updateGeneral(values as Partial<AppConfig['general']>),
    [updateGeneral]
  )

  return <>
    <InterfaceSettingsSection general={form.general} updateGeneral={updateGeneral} />
    <SettingsGroup title={t('startupGroup')} description={t('startupDescription')} icon={<Power />}>
      <SettingsFields prefix="general" inherit={false} fields={STARTUP_FIELDS} value={generalValue} onChange={handleFieldsChange} />
      <SettingSwitchRow
        title={t('startCoreOnLaunch')}
        description={t('automaticallyStartMihomoWhenQzyriumOpens')}
        id="general-autoConnect"
        checked={form.general.autoConnect}
        onCheckedChange={(autoConnect) => updateGeneral({ autoConnect })}
      />
      <SettingRow title={t('closeAction')} description={t('closeActionDescription')} id="general-closeAction">
        <NativeSelect id="general-closeAction" aria-label={t('closeAction')} value={form.general.closeAction ?? (form.general.minimizeToTray ? 'tray' : 'quit')}
          onChange={event => updateGeneral({ closeAction: event.target.value as AppConfig['general']['closeAction'], minimizeToTray: event.target.value !== 'quit' })}>
          <option value="tray">{t('closeToTray')}</option><option value="quit">{t('closeQuit')}</option><option value="core-only">{t('closeCoreOnly')}</option>
        </NativeSelect>
      </SettingRow>
      <SettingSwitchRow
        title={t('silentStart')}
        description={t('silentStartDescription')}
        id="general-silentStart"
        checked={form.general.silentStart}
        onCheckedChange={(silentStart) => updateGeneral({ silentStart })}
      />
    </SettingsGroup>
    <SettingsGroup title={t('subscriptionsGroup')} description={t('subscriptionsDescription')} icon={<FileText />} collapsible>
      <SettingsFields prefix="general" inherit={false} fields={SUBSCRIPTION_FIELDS} value={generalValue} onChange={handleFieldsChange} />
    </SettingsGroup>
    <SettingsGroup title={t('connectionGroup')} description={t('connectionDescription')} icon={<Activity />} collapsible>
      <SettingsFields prefix="general" inherit={false} fields={CONNECTION_FIELDS} value={generalValue} onChange={handleFieldsChange} />
    </SettingsGroup>
    <SettingsGroup title={t('latencyGroup')} description={t('latencyDescription')} icon={<Gauge />} collapsible>
      <SettingsFields prefix="general" inherit={false} fields={LATENCY_FIELDS} value={generalValue} onChange={handleFieldsChange} />
    </SettingsGroup>
    <ServiceCheckSettings serviceCheckTargets={form.general.serviceCheckTargets} updateGeneral={updateGeneral} busy={busy} />
    <SettingsGroup title={t('performanceGroup')} description={t('performanceDescription')} icon={<Gauge />} collapsible>
      <SettingsFields prefix="general" inherit={false} fields={PERFORMANCE_FIELDS} value={generalValue} onChange={handleFieldsChange} />
      <SettingRow title={t('coreOnlyMode')} description={t('coreOnlyDescription')}>
        <Button type="button" variant="outline" disabled={busy || dirty} onClick={() => { void window.api.app.enterCoreOnly() }}>{t('enableCoreOnly')}</Button>
      </SettingRow>
    </SettingsGroup>
    <SettingsGroup title={t('updatesGroup')} description={t('updatesDescription')} icon={<RefreshCw />} collapsible>
      <SettingsFields prefix="general" inherit={false} fields={UPDATE_FIELDS} value={generalValue} onChange={handleFieldsChange} />
    </SettingsGroup>
    <SettingsGroup title={t('logStorageGroup')} description={t('logStorageDescription')} icon={<FileText />} collapsible>
      <SettingsFields prefix="general" inherit={false} fields={LOG_STORAGE_FIELDS} value={generalValue} onChange={handleFieldsChange} />
    </SettingsGroup>
    <ShortcutsSettingsSection shortcuts={form.general.shortcuts} busy={busy} updateGeneral={updateGeneral} />
  </>
})
