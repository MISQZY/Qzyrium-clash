import type { ThemeDefinition } from '@shared/theme'

export function parseThemeFile(content: string): unknown {
  // Keep quoted strings and incomplete tokens intact for JSON.parse to validate.
  const json = content.replace(/"(?:[^"\\]|\\[\s\S])*(?:"|\\?$)|(\/\/[^\r\n]*)|\/\*[\s\S]*?(\*\/|$)/g,
    (match, lineComment, blockEnd) => lineComment || blockEnd ? ' ' : match)
  return JSON.parse(json)
}

export function formatThemeTemplate(theme: ThemeDefinition, name: string): string {
  const colorLine = ([key, value]: [string, string]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`
  const isGlobeColor = (key: string) => key.startsWith('--globe-')
  const isLogColor = (key: string) => key.startsWith('--log-')
  const entries = Object.entries(theme.colors)
  const globeColors = entries.filter(([key]) => isGlobeColor(key))
  const logColors = entries.filter(([key]) => isLogColor(key))
  const baseColors = entries.filter(([key]) => !isGlobeColor(key) && !isLogColor(key))

  return [
    '{',
    '  "id": "example-theme",',
    `  "name": ${JSON.stringify(name)},`,
    '  // Optional fallback colors for the title bar background and window controls.',
    `  // "titleBarOverlay": ${JSON.stringify(theme.titleBarOverlay)},`,
    `  "mode": ${JSON.stringify(theme.mode)},`,
    '  "colors": {',
    '    // Optional overrides. Remove // from any property to enable it.',
    '    // Omitted colors inherit their defaults from the selected mode.',
    '',
    '    // Globe colors for active connections, idle state, and the sphere surface.',
    ...globeColors.map(entry => `    // ${colorLine(entry)},`),
    '',
    '    // Log colors for severity levels and highlighted parts of connection messages.',
    ...logColors.map(entry => `    // ${colorLine(entry)},`),
    '',
    baseColors.map(entry => `    ${colorLine(entry)}`).join(',\n'),
    '  }',
    '}',
    ''
  ].join('\n')
}
