import { type AddProfileDto, IPC_CHANNELS } from '@shared/ipc'
import type { CustomRuleItem, ProfileInfoPatch } from '@shared/profile'
import type { ServiceManager } from '../services/ServiceManager'
import type { TrustedRegistrar } from './trusted-handler'
import { activateProfile } from '../utils/activate-profile'

export function registerProfileHandlers(
  handle: TrustedRegistrar,
  services: Pick<ServiceManager, 'kernelService' | 'profileService'>
): void {
  const profileUpdates = new Map<string, Promise<void>>()

  const applyActiveProfile = async (id: string, changed = true): Promise<void> => {
    const isRunning = services.kernelService.isProcessRunning?.() || ['running', 'starting'].includes(services.kernelService.getStatus())
    if (isRunning && services.profileService.getActiveProfile()?.id === id &&
      (changed || services.kernelService.hasPendingConfigReload?.())) {
      await services.kernelService.reloadConfig()
    }
  }

  handle(IPC_CHANNELS.PROFILE_GET_LIST, () => {
    return services.profileService.getProfiles()
  })

  handle(IPC_CHANNELS.PROFILE_GET_ACTIVE, () => {
    return services.profileService.getActiveProfile()
  })

  handle(IPC_CHANNELS.PROFILE_SET_ACTIVE, async (_, id: string) => {
    await activateProfile(services.profileService, services.kernelService, id)
  })

  handle(IPC_CHANNELS.PROFILE_ADD, async (_, dto: AddProfileDto) => {
    const item = await services.profileService.addProfile(dto)
    await applyActiveProfile(item.id)
    return item
  })

  handle(IPC_CHANNELS.PROFILE_DELETE, async (_, id: string) => {
    const active = services.profileService.getActiveProfile()?.id === id
    await services.profileService.deleteProfile(id)
    // Removing the final active profile also requires a default kernel configuration.
    const isRunning = services.kernelService.isProcessRunning?.() || ['running', 'starting'].includes(services.kernelService.getStatus())
    if (active && isRunning) {
      await services.kernelService.reloadConfig()
    }
  })

  handle(IPC_CHANNELS.PROFILE_GET_CUSTOM_RULES, (_, id: string) => {
    return services.profileService.getCustomRules(id)
  })

  handle(IPC_CHANNELS.PROFILE_VALIDATE_CUSTOM_RULES, (_, id: string, rules: CustomRuleItem[]) => {
    return services.profileService.validateCustomRules(id, rules)
  })

  handle(
    IPC_CHANNELS.PROFILE_SAVE_CUSTOM_RULES,
    async (_, id: string, rules: CustomRuleItem[]) => {
      await applyActiveProfile(id, await services.profileService.saveCustomRules(id, rules))
    }
  )

  handle(IPC_CHANNELS.PROFILE_GET_RAW_CONFIG, (_, id: string) => {
    return services.profileService.getProfileContent(id)
  })

  handle(IPC_CHANNELS.PROFILE_SAVE_RAW_CONFIG, async (_, id: string, content: string) => {
    await applyActiveProfile(id, await services.profileService.saveProfileContent(id, content))
  })

  handle(IPC_CHANNELS.PROFILE_UPDATE_INFO, async (_, id: string, patch: ProfileInfoPatch) => {
    return services.profileService.updateProfileInfo(id, patch)
  })

  handle(IPC_CHANNELS.PROFILE_UPDATE, (_, id: string) => {
    const pending = profileUpdates.get(id)
    if (pending) return pending
    const update = (async () => {
      await applyActiveProfile(id, await services.profileService.updateProfile(id))
    })().finally(() => profileUpdates.delete(id))
    profileUpdates.set(id, update)
    return update
  })
}
