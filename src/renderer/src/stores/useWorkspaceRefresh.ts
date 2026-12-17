import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react'
import type { NavigationStore, SettingsStore, ProfilesStore, KernelStore } from './domains'
import { kernelFailureMessage } from '@shared/kernel-failure'

export function useWorkspaceRefresh(nav: NavigationStore, settings: SettingsStore, profiles: ProfilesStore,
  kernel: KernelStore, setRefreshing: Dispatch<SetStateAction<boolean>>) {
  const { setLoading, setDataRevision, pendingRefresh, refreshSequence, statusRevision, mounted, reportError } = nav
  const { setSettings, setSysProxy } = settings
  const { setProfiles, setActiveProfile } = profiles
  const { setCoreStatus, setSessionStartedAt } = kernel
  const rerunRequested = useRef(false)
  const refreshAll = useCallback((followUp = false): Promise<void> => {
    if (!window.api) {
      setLoading(false)
      return Promise.resolve()
    }
    if (pendingRefresh.current) {
      if (followUp) rerunRequested.current = true
      return pendingRefresh.current
    }
    setRefreshing(true)

    const request = (async () => {
      do {
        rerunRequested.current = false
        const sequence = ++refreshSequence.current
        const revision = statusRevision.current
        const current = () => mounted.current && sequence === refreshSequence.current
        const apply = async <T,>(req: Promise<T>, update: (value: T) => void) => {
          const value = await req
          if (current()) update(value)
        }

        if (window.api?.app?.getBootSnapshot) {
          try {
            const boot = await window.api.app.getBootSnapshot()
            if (!current()) break
            setSettings(boot.settings)
            setProfiles(boot.profiles)
            setActiveProfile(boot.activeProfile)
            if (revision === statusRevision.current) {
              setCoreStatus(boot.coreStatus)
              setSessionStartedAt(boot.sessionStartedAt)
            }
            setSysProxy(boot.sysProxy)
            if (boot.coreFailure && revision === statusRevision.current) reportError(kernelFailureMessage(boot.coreFailure, boot.settings.general))
            setLoading(false)
            setDataRevision((value) => value + 1)
            continue
          } catch {
            // Fall back to individual requests if batched snapshot fails
          }
        }

        const proxyResult = Promise.allSettled([
          apply(window.api.sysproxy.getStatus(), setSysProxy)
        ])
        const results = await Promise.allSettled([
          apply(window.api.kernel.getStatus(), (status) => {
            if (revision !== statusRevision.current) return
            setCoreStatus(status)
          }),
          apply(
            window.api.kernel.getSessionStartedAt?.() ?? Promise.resolve(null),
            (startedAt) => {
              if (revision === statusRevision.current) setSessionStartedAt(startedAt)
            }
          ),
          apply(window.api.profiles.getList(), setProfiles),
          apply(window.api.profiles.getActive(), setActiveProfile),
          apply(window.api.settings.get(), setSettings)
        ])
        if (!current()) break
        setLoading(false)
        results.push(...(await proxyResult))
        if (!current()) break
        setDataRevision((value) => value + 1)
        const failure = results.find((result) => result.status === 'rejected')
        if (failure?.status === 'rejected') throw failure.reason
      } while (rerunRequested.current && mounted.current)
    })()

    pendingRefresh.current = request
    const clear = () => {
      if (pendingRefresh.current === request) {
        pendingRefresh.current = null
        rerunRequested.current = false
        if (mounted.current) setRefreshing(false)
      }
    }
    void request.then(clear, clear)
    return request
  }, [mounted, pendingRefresh, refreshSequence, statusRevision, setLoading, setDataRevision,
    setProfiles, setActiveProfile, setCoreStatus, setSessionStartedAt, setSettings, setSysProxy, setRefreshing, reportError])
  return refreshAll
}
