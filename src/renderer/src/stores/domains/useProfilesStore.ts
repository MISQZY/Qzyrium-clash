import { useMemo, useState, useCallback } from 'react'
import type { ProfileItem, CustomRuleItem } from '@shared/profile'
import type { StoreCoordinator } from './types'

export interface ProfilesStore {
  profiles: ProfileItem[]
  setProfiles: React.Dispatch<React.SetStateAction<ProfileItem[]>>
  activeProfile: ProfileItem | null
  setActiveProfile: React.Dispatch<React.SetStateAction<ProfileItem | null>>
  switchActiveProfile: (id: string) => Promise<boolean>
  updateActiveProfile: () => Promise<boolean>
  saveCustomRules: (rules: CustomRuleItem[]) => Promise<boolean>
  saveRawConfig: (content: string) => Promise<boolean>
}

export function useProfilesStore(coord: StoreCoordinator): ProfilesStore {
  const { perform } = coord
  const [profiles, setProfiles] = useState<ProfileItem[]>([])
  const [activeProfile, setActiveProfile] = useState<ProfileItem | null>(null)

  const switchActiveProfile = useCallback(
    (id: string) => {
      return perform(async () => {
        const previous = activeProfile
        const target = profiles.find((p) => p.id === id)
        if (target) setActiveProfile(target)
        try {
          await window.api.profiles.setActive(id)
        } catch (error) {
          setActiveProfile(previous)
          throw error
        }
      })
    },
    [perform, profiles, activeProfile]
  )

  const updateActiveProfile = useCallback(() => {
    return perform(async () => {
      if (activeProfile?.url) {
        await window.api.profiles.update(activeProfile.id)
      }
    })
  }, [activeProfile, perform])

  const saveCustomRules = useCallback(
    (rules: CustomRuleItem[]) => {
      return perform(async () => {
        if (!activeProfile) return
        await window.api.profiles.saveCustomRules(activeProfile.id, rules)
      })
    },
    [activeProfile, perform]
  )

  const saveRawConfig = useCallback(
    (content: string) => {
      return perform(async () => {
        if (!activeProfile) return
        await window.api.profiles.saveRawConfig(activeProfile.id, content)
      })
    },
    [activeProfile, perform]
  )

  return useMemo(() => ({
    profiles,
    setProfiles,
    activeProfile,
    setActiveProfile,
    switchActiveProfile,
    updateActiveProfile,
    saveCustomRules,
    saveRawConfig
  }), [profiles, setProfiles, activeProfile, setActiveProfile, switchActiveProfile, updateActiveProfile, saveCustomRules, saveRawConfig])
}
