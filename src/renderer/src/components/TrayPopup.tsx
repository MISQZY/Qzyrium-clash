import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, LogOut, RotateCw } from 'lucide-react'
import { DEFAULT_APP_CONFIG, type AppConfig } from '@shared/app-config'
import { formatBytes } from '@shared/format'
import type { SysProxyStatus } from '@shared/ipc'
import { getSelectableProxyGroups, type ProxyNode } from '@shared/mihomo'
import type { ProfileItem } from '@shared/profile'
import type { CoreState, TrafficStats } from '@shared/types'
import { getRoutingType, getVpnStatus } from '@shared/vpn-status'
import { selectedLocalization } from '@shared/custom-localization'
import { TRAY_POPUP_RADIUS } from '@shared/tray-popup'
import { I18nProvider, useCustomLocalization, useLocale, useTranslations } from '../i18n'
import { useDocumentTheme } from '../lib/theme'
import { profileName } from '../lib/profile-name'
import { CustomThemesProvider, useCustomThemes } from '../providers/CustomThemesProvider'
import { CorePowerIcon } from './CorePowerIcon'
import { EmojiText } from './EmojiText'
import { VpnStatusDot } from './VpnStatusDot'
import { Button } from './ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

export function TrayPopup() {
  const [settings, setSettings] = useState<AppConfig>(() => {
    const boot = window.api?.bootAppearance
    return boot
      ? {
          ...DEFAULT_APP_CONFIG,
          general: {
            ...DEFAULT_APP_CONFIG.general,
            theme: boot.preference,
            language: boot.language
          }
        }
      : DEFAULT_APP_CONFIG
  })
  const [coreStatus, setCoreStatus] = useState<CoreState>('stopped')
  const [sysProxy, setSysProxy] = useState<SysProxyStatus>({ enabled: false, mode: 'manual', port: 7895 })
  const [activeProfile, setActiveProfile] = useState<ProfileItem | null>(null)
  const [traffic, setTraffic] = useState<TrafficStats>({ up: 0, down: 0 })
  const [initialized, setInitialized] = useState(false)

  const refreshState = useCallback(async () => {
    try {
      if (window.api?.app?.getBootSnapshot) {
        const snapshot = await window.api.app.getBootSnapshot()
        setSettings(snapshot.settings)
        setCoreStatus(snapshot.coreStatus)
        setSysProxy(snapshot.sysProxy)
        setActiveProfile(snapshot.activeProfile)
        return
      }
      const [nextSettings, nextStatus, nextSysProxy, nextProfile] = await Promise.all([
        window.api.settings.get(),
        window.api.kernel.getStatus(),
        window.api.sysproxy.getStatus(),
        window.api.profiles.getActive()
      ])
      setSettings(nextSettings)
      setCoreStatus(nextStatus)
      setSysProxy(nextSysProxy)
      setActiveProfile(nextProfile)
    } catch (err) {
      console.error('Failed to refresh tray popup state:', err)
    } finally {
      setInitialized(true)
    }
  }, [])

  useEffect(() => {
    void refreshState()
    const offStatus = window.api.events.onCoreStatus((status) => {
      setCoreStatus(status)
      if (status !== 'running') {
        setTraffic({ up: 0, down: 0 })
      }
    })
    const offTraffic = window.api.events.onTraffic(setTraffic)
    const offSettings = window.api.events.onSettingsChanged(() => {
      void refreshState()
    })
    return () => {
      offStatus()
      offTraffic()
      offSettings()
    }
  }, [refreshState])

  return (
    <I18nProvider locale={settings.general.language} custom={selectedLocalization(settings.general)}>
      <CustomThemesProvider>
        {initialized && (
          <TrayPopupContent
            settings={settings}
            coreStatus={coreStatus}
            sysProxy={sysProxy}
            activeProfile={activeProfile}
            traffic={traffic}
            onRefresh={refreshState}
          />
        )}
      </CustomThemesProvider>
    </I18nProvider>
  )
}

function TrayPopupContent({
  settings,
  coreStatus,
  sysProxy,
  activeProfile,
  traffic,
  onRefresh
}: {
  settings: AppConfig
  coreStatus: CoreState
  sysProxy: SysProxyStatus
  activeProfile: ProfileItem | null
  traffic: TrafficStats
  onRefresh: () => Promise<void>
}) {
  const common = useTranslations('common')
  const net = useTranslations('networksettings')
  const dash = useTranslations('dashboard')
  const { customThemes } = useCustomThemes()
  const locale = useLocale()
  const customLocalization = useCustomLocalization()
  const [busy, setBusy] = useState(false)
  const [proxies, setProxies] = useState<Record<string, ProxyNode>>({})
  useDocumentTheme(settings.general.theme, customThemes, false)

  useEffect(() => {
    let revision = 0
    const refreshProxies = async () => {
      const request = ++revision
      try {
        const next = await window.api.mihomo.getProxies()
        if (request === revision) setProxies(next)
      } catch (error) {
        if (request === revision) {
          setProxies({})
          console.error('Failed to load tray proxy groups:', error)
        }
      }
    }
    const onVisibilityChange = () => {
      if (!document.hidden) void refreshProxies()
    }
    void refreshProxies()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      revision++
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [settings, coreStatus, activeProfile])

  useLayoutEffect(() => {
    // Let Chromium paint the themed UI while the native window is still hidden.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void window.api.app.trayRendererReady?.().catch(console.error)
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  const isRunning = coreStatus === 'running'
  const isStarting = coreStatus === 'starting'
  const routingType = getRoutingType(Boolean(settings.kernel?.tun?.enable), Boolean(sysProxy.enabled || settings.sysProxy?.enable))
  const mode = settings.kernel?.mode ?? 'rule'
  const activeRouting = getRoutingType(Boolean(settings.kernel?.tun?.enable), sysProxy.enabled)
  const vpnStatus = getVpnStatus(coreStatus, activeRouting, mode)
  const [proxyGroup] = useMemo(() => getSelectableProxyGroups(proxies, mode), [proxies, mode])

  const statusText =
    vpnStatus === 'on'
      ? common('vpnOn')
      : vpnStatus === 'starting'
        ? common('vpnStarting')
        : vpnStatus === 'error'
          ? common('vpnError')
          : common('vpnOff')

  const runCommand = async (command: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try {
      await command()
    } catch (error) {
      console.error('Tray command failed:', error)
    } finally {
      await onRefresh()
      setBusy(false)
    }
  }

  const profileLabel = activeProfile ? profileName(activeProfile, locale, customLocalization) : dash('noProfileSelected')
  const powerLabel = isStarting ? common('vpnStarting') : dash(isRunning ? 'stopCore' : 'startCore')

  return (
    <main
      data-low-memory={settings.general.lowMemoryMode || undefined}
      className="flex h-dvh flex-col gap-2 overflow-y-auto border border-border bg-background p-2 font-[family-name:system-ui] text-foreground"
      style={{ borderRadius: TRAY_POPUP_RADIUS }}
    >
      <header className="flex min-w-0 shrink-0 items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm leading-5 font-medium" title={profileLabel}>
            <EmojiText text={profileLabel} />
          </p>
          <div className="flex items-center gap-x-1 text-muted-foreground max-[292px]:flex-wrap">
            <p role="status" title={statusText} className="flex min-w-0 items-center gap-1 text-[11px] leading-4 [&_.sidebar-vpn-dot-wrapper]:w-3">
              <VpnStatusDot status={vpnStatus} mode={activeRouting} />
              <span className="truncate">{statusText}</span>
            </p>
            <div className="grid min-w-0 max-w-full shrink-0 grid-cols-[repeat(2,minmax(0,4rem))] gap-1 border-l border-border/60 pl-1 text-[11px] leading-4 tabular-nums max-[292px]:border-0 max-[292px]:pl-0">
              {([
                [ArrowDown, 'download', traffic.down],
                [ArrowUp, 'upload', traffic.up]
              ] as const).map(([Icon, label, value]) => {
                const rate = dash('rate', { value: formatBytes(isRunning ? value : 0, locale) })
                return (
                  <span key={label} className="flex min-w-0 items-center gap-0.5" title={`${dash(label)} ${rate}`}>
                    <Icon aria-hidden="true" className="size-3 shrink-0" />
                    <span className="sr-only">{dash(label)}</span>
                    <span className="truncate">{rate}</span>
                  </span>
                )
              })}
            </div>
          </div>
        </div>
        <Button
          type="button"
          size="icon"
          variant={isRunning ? 'default' : 'secondary'}
          disabled={busy || isStarting}
          onClick={() => void runCommand(isRunning ? window.api.kernel.stop : window.api.kernel.start)}
          className="size-9"
          aria-label={powerLabel}
          aria-busy={isStarting}
          title={powerLabel}
        >
          <CorePowerIcon pending={isStarting} className="size-4" />
        </Button>
      </header>

      <div className="grid shrink-0 gap-2">
        <TraySwitch
          label={common('trayRoutingType')}
          value={routingType}
          options={[
            { id: 'off', label: common('trayRoutingOff') },
            { id: 'sysproxy', label: common('trayRoutingProxy') },
            { id: 'tun', label: 'TUN' }
          ]}
          disabled={busy}
          onChange={next => runCommand(() => window.api.app.traySetRoutingType(next))}
        />
        <TraySwitch
          label={common('routingMode')}
          value={mode}
          options={[
            { id: 'rule', label: common('rulesMode') },
            { id: 'global', label: common('globalMode') },
            { id: 'direct', label: dash('direct') }
          ]}
          disabled={busy}
          onChange={next => runCommand(() => window.api.app.traySetRoutingMode(next))}
        />
        <div className="grid min-w-0 gap-0.5">
          <label htmlFor="tray-proxy" title={proxyGroup?.[0]} className="truncate text-xs leading-4 text-muted-foreground">
            {proxyGroup ? <EmojiText text={proxyGroup[0]} /> : dash('proxyGroup')}
          </label>
          <Select
            value={proxyGroup?.[1].now || ''}
            disabled={busy || isStarting || !proxyGroup}
            onValueChange={(node) => {
              if (!proxyGroup) return
              const [name, group] = proxyGroup
              void runCommand(async () => {
                await window.api.mihomo.selectProxy(name, node)
                setProxies(current => current[name] === group
                  ? { ...current, [name]: { ...group, now: node } }
                  : current)
              })
            }}
          >
            <SelectTrigger id="tray-proxy" className="h-7 w-full min-w-0 px-2 font-[family-name:system-ui]">
              <SelectValue placeholder={proxyGroup ? dash('proxyGroup') : dash('noProxies')} />
            </SelectTrigger>
            <SelectContent align="start" side="top" className="max-h-(--radix-select-content-available-height) w-(--radix-select-trigger-width) min-w-0 font-[family-name:system-ui]">
              {proxyGroup?.[1].all.map(node => (
                <SelectItem key={node} value={node}>
                  <span className="block truncate" title={node}><EmojiText text={node} /></span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <footer className="mt-auto flex shrink-0 items-center gap-1 border-t border-border/60 pt-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void window.api.app.showMainWindow?.()}
          className="mr-auto h-7 min-w-0 justify-start px-2 text-foreground"
        >
          <span className="truncate">{common('trayOpenApp')}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={busy || isStarting}
          onClick={() => void runCommand(window.api.kernel.restart)}
          aria-label={dash('restartCore')}
          title={dash('restartCore')}
        >
          <RotateCw aria-hidden="true" className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => void window.api.app.quit?.()}
          className="hover:text-destructive"
          aria-label={net('closeQuit')}
          title={net('closeQuit')}
        >
          <LogOut aria-hidden="true" className="size-4" />
        </Button>
      </footer>
    </main>
  )
}

function TraySwitch<T extends string>({ label, value, options, disabled, onChange }: {
  label: string
  value: T
  options: { id: T; label: string }[]
  disabled: boolean
  onChange: (next: T) => Promise<void>
}) {
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-0.5 text-xs leading-4 text-muted-foreground">{label}</legend>
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-0.5">
        {options.map((option) => (
          <Button
            key={option.id}
            type="button"
            size="sm"
            variant="ghost"
            aria-pressed={value === option.id}
            onClick={() => { if (value !== option.id) void onChange(option.id) }}
            className="h-5 min-w-0 rounded-md px-1 aria-pressed:bg-background aria-pressed:text-foreground"
          >
            <span className="truncate" title={option.label}>{option.label}</span>
          </Button>
        ))}
      </div>
    </fieldset>
  )
}
