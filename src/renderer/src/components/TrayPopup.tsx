import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
  const [initialized, setInitialized] = useState(false)
  const refreshSeqRef = useRef(0)
  const statusRevRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const refreshState = useCallback(async () => {
    const seq = ++refreshSeqRef.current
    const statusRev = statusRevRef.current
    try {
      if (window.api?.app?.getBootSnapshot) {
        const snapshot = await window.api.app.getBootSnapshot()
        if (!mountedRef.current || seq !== refreshSeqRef.current) return
        setSettings(snapshot.settings)
        if (statusRev === statusRevRef.current) setCoreStatus(snapshot.coreStatus)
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
      if (!mountedRef.current || seq !== refreshSeqRef.current) return
      setSettings(nextSettings)
      if (statusRev === statusRevRef.current) setCoreStatus(nextStatus)
      setSysProxy(nextSysProxy)
      setActiveProfile(nextProfile)
    } catch (err) {
      console.error('Failed to refresh tray popup state:', err)
    } finally {
      if (mountedRef.current) setInitialized(true)
    }
  }, [])

  useEffect(() => {
    void refreshState()
    const offStatus = window.api.events.onCoreStatus((status) => {
      statusRevRef.current++
      setCoreStatus(status)
    })
    const offSettings = window.api.events.onSettingsChanged(() => {
      void refreshState()
    })
    const onVisibilityChange = () => {
      if (!document.hidden) void refreshState()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      offStatus()
      offSettings()
      document.removeEventListener('visibilitychange', onVisibilityChange)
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
            onRefresh={refreshState}
          />
        )}
      </CustomThemesProvider>
    </I18nProvider>
  )
}

const TrayTrafficRow = memo(function TrayTrafficRow({ isRunning }: { isRunning: boolean }) {
  const dash = useTranslations('dashboard')
  const locale = useLocale()
  const [traffic, setTraffic] = useState<TrafficStats>({ up: 0, down: 0 })
  const latestRef = useRef<TrafficStats>({ up: 0, down: 0 })

  useEffect(() => {
    if (!isRunning) {
      const zero = { up: 0, down: 0 }
      latestRef.current = zero
      setTraffic(zero)
    }
  }, [isRunning])

  useEffect(() => {
    const offTraffic = window.api.events.onTraffic((stats) => {
      latestRef.current = stats
      if (!document.hidden) setTraffic(stats)
    })
    const onVisibilityChange = () => {
      if (!document.hidden) setTraffic(latestRef.current)
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      offTraffic()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  return (
    <dl className="grid min-w-0 grid-cols-2 divide-x divide-border/70 rounded-md border border-border/70 bg-muted/40 text-[11px] leading-4">
      {([
        [ArrowDown, 'download', traffic.down],
        [ArrowUp, 'upload', traffic.up]
      ] as const).map(([Icon, label, value]) => {
        const rate = dash('rate', { value: formatBytes(isRunning ? value : 0, locale) })
        return (
          <div key={label} className="flex min-w-0 items-center justify-between gap-1 px-1.5 py-0.5" title={`${dash(label)} ${rate}`}>
            <dt className="flex min-w-0 items-center gap-1 text-muted-foreground">
              <Icon aria-hidden="true" className="size-3 shrink-0" />
              <span className="truncate">{dash(label)}</span>
            </dt>
            <dd className="max-w-[65%] shrink-0 truncate font-medium tabular-nums">{rate}</dd>
          </div>
        )
      })}
    </dl>
  )
})

function TrayPopupContent({
  settings,
  coreStatus,
  sysProxy,
  activeProfile,
  onRefresh
}: {
  settings: AppConfig
  coreStatus: CoreState
  sysProxy: SysProxyStatus
  activeProfile: ProfileItem | null
  onRefresh: () => Promise<void>
}) {
  const common = useTranslations('common')
  const net = useTranslations('networksettings')
  const dash = useTranslations('dashboard')
  const { customThemes } = useCustomThemes()
  const locale = useLocale()
  const customLocalization = useCustomLocalization()
  const [pendingCommand, setPendingCommand] = useState<'power' | 'other' | null>(null)
  const busy = pendingCommand !== null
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
  const powerPending = isStarting || pendingCommand === 'power'
  const powerState = powerPending ? 'pending' : coreStatus === 'error' ? 'error' : isRunning ? 'running' : 'stopped'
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

  const runCommand = async (command: () => Promise<unknown>, kind: 'power' | 'other' = 'other') => {
    if (busy) return
    setPendingCommand(kind)
    try {
      await command()
    } catch (error) {
      console.error('Tray command failed:', error)
    } finally {
      await onRefresh()
      setPendingCommand(null)
    }
  }

  const profileLabel = activeProfile ? profileName(activeProfile, locale, customLocalization) : dash('noProfileSelected')
  const powerLabel = isStarting ? common('vpnStarting') : dash(isRunning ? 'stopCore' : 'startCore')

  return (
    <main
      data-low-memory={settings.general.lowMemoryMode || undefined}
      className="flex h-dvh flex-col gap-1 overflow-y-auto border border-border bg-background px-2 py-1.5 font-[family-name:system-ui] text-foreground"
      style={{ borderRadius: TRAY_POPUP_RADIUS }}
    >
      <header className="grid min-w-0 shrink-0 gap-1">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm leading-5 font-semibold" title={profileLabel}>
              <EmojiText text={profileLabel} />
            </p>
            <p role="status" title={statusText} className="flex min-w-0 items-center gap-1 text-[11px] leading-4 text-muted-foreground [&_.sidebar-vpn-dot-wrapper]:w-3">
              <VpnStatusDot status={vpnStatus} mode={activeRouting} />
              <span className="truncate">{statusText}</span>
            </p>
          </div>
          <button
            type="button"
            disabled={busy || isStarting}
            onClick={() => void runCommand(isRunning ? window.api.kernel.stop : window.api.kernel.start, 'power')}
            className="tray-power core-power-button"
            data-power-state={powerState}
            aria-label={powerLabel}
            aria-pressed={isRunning}
            aria-busy={powerPending}
            title={powerLabel}
          >
            <CorePowerIcon pending={powerPending} className="size-4" />
          </button>
        </div>
        <TrayTrafficRow isRunning={isRunning} />
      </header>

      <div className="grid shrink-0 gap-1">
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
          <label htmlFor="tray-proxy" title={proxyGroup?.[0]} className="truncate text-xs leading-3.5 text-muted-foreground">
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

      <footer className="mt-auto flex shrink-0 items-center gap-1 border-t border-border/60 pt-1">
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
      <legend className="mb-0.5 text-xs leading-3.5 text-muted-foreground">{label}</legend>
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
