export type LocalizedMessage = string | Partial<Record<Intl.LDMLPluralRule, string>>

export interface CustomLocalizationPack {
  id: string
  name: string
  locale: string
  baseLanguage: 'en' | 'ru'
  messages: Record<string, Record<string, LocalizedMessage>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_LOCALIZATION_JSON_CHARS = 512 * 1024

export function validateLocalizationPack(value: unknown): asserts value is CustomLocalizationPack {
  if (!isRecord(value) || typeof value.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value.id)
    || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 120
    || typeof value.locale !== 'string' || !['en', 'ru'].includes(String(value.baseLanguage))
    || !isRecord(value.messages) || !Object.keys(value.messages).length) throw new Error('Invalid localization pack')
  if (JSON.stringify(value).length > MAX_LOCALIZATION_JSON_CHARS) throw new Error('Localization pack exceeds size limit')
  new Intl.PluralRules(value.locale)
  const validText = (text: unknown) => typeof text === 'string' && text.trim().length > 0
  for (const [namespace, messages] of Object.entries(value.messages)) {
    if (UNSAFE_KEYS.has(namespace) || !isRecord(messages)) throw new Error('Invalid localization namespace')
    for (const [key, message] of Object.entries(messages)) {
      if (UNSAFE_KEYS.has(key)) throw new Error('Invalid localization message key')
      if (validText(message)) continue
      if (!isRecord(message) || !validText(message.other)
        || Object.entries(message).some(([pluralKey, text]) => UNSAFE_KEYS.has(pluralKey) || !['zero', 'one', 'two', 'few', 'many', 'other'].includes(pluralKey) || !validText(text))) {
        throw new Error('Invalid localization message')
      }
    }
  }
}

export function selectedLocalization(general: { customLocalizations?: CustomLocalizationPack[]; customLocalization?: string | null }): CustomLocalizationPack | undefined {
  return general.customLocalizations?.find(pack => pack.id === general.customLocalization)
}
