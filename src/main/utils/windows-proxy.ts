import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { getAppPaths } from './paths'
import { writeFileAtomicAsync } from './atomicWrite'
import { getSystemBinary } from './system-binaries'

const execute = promisify(execFile)
const registryKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
const names = ['ProxyEnable', 'ProxyServer', 'ProxyOverride', 'AutoConfigURL'] as const
type Name = typeof names[number]
type Value = { type: 'REG_SZ' | 'REG_EXPAND_SZ' | 'REG_DWORD'; data: string }
type Snapshot = Record<Name, Value | null>

export interface ProxyRegistry {
  read(): Promise<Snapshot>
  write(name: Name, value: Value | null): Promise<void>
}

export const windowsProxyRegistry: ProxyRegistry = {
  async read() {
    const { stdout } = await execute(getSystemBinary('reg.exe'), ['query', registryKey], { windowsHide: true, timeout: 5000 })
    const values = Object.fromEntries(names.map(name => [name, null])) as Snapshot
    for (const line of stdout.split(/\r?\n/)) {
      const match = /^\s+(ProxyEnable|ProxyServer|ProxyOverride|AutoConfigURL)\s+(REG_\w+)\s*(.*)$/.exec(line)
      if (!match) continue
      if (!['REG_SZ', 'REG_EXPAND_SZ', 'REG_DWORD'].includes(match[2])) throw new Error('Unsupported system proxy registry type')
      values[match[1] as Name] = { type: match[2] as Value['type'], data: match[3] }
    }
    return values
  },
  async write(name, value) {
    if (value) {
      await execute(getSystemBinary('reg.exe'), ['add', registryKey, '/v', name, '/t', value.type, '/d', value.data, '/f'], { windowsHide: true, timeout: 5000 })
    } else {
      try {
        await execute(getSystemBinary('reg.exe'), ['delete', registryKey, '/v', name, '/f'], { windowsHide: true, timeout: 5000 })
      } catch (error) {
        // reg.exe also fails for missing values. Verify absence before treating
        // a failed delete as successful so recovery can retry real failures.
        if ((await this.read())[name] !== null) throw error
      }
    }
  }
}

/** Persist original values before the first write, including absent values. */
export class WindowsProxySettings {
  constructor(private registry = windowsProxyRegistry,
    private filename = () => path.join(getAppPaths().userData, 'system-proxy-recovery.json')) {}

  private async readJournal(): Promise<{ values: Snapshot; applied?: Snapshot } | null> {
    let text: string
    try { text = await readFile(this.filename(), 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
    const parsed = JSON.parse(text)
    const isValidSnapshot = (snap: unknown): snap is Snapshot => {
      if (!snap || typeof snap !== 'object') return false
      const record = snap as Record<string, unknown>
      return !names.some(name => {
        const value = record[name] as Value | null | undefined
        return value !== null && (!value || !['REG_SZ', 'REG_EXPAND_SZ', 'REG_DWORD'].includes(value.type) || typeof value.data !== 'string')
      })
    }
    if (parsed.version !== 1 || !isValidSnapshot(parsed.values)) throw new Error('Invalid system proxy recovery file')
    const applied = parsed.applied !== undefined && isValidSnapshot(parsed.applied) ? parsed.applied : undefined
    return { values: parsed.values, applied }
  }

  private static normalizeRegValue(name: Name, value: Value | null): string {
    if (!value) return ''
    if (name === 'ProxyEnable' && value.type === 'REG_DWORD') {
      const num = Number(value.data)
      return Number.isFinite(num) ? String(num) : value.data.trim()
    }
    return value.data
  }

  private static snapshotsMatch(a: Snapshot, b: Snapshot): boolean {
    return names.every(name =>
      WindowsProxySettings.normalizeRegValue(name, a[name]) === WindowsProxySettings.normalizeRegValue(name, b[name])
    )
  }

  async capture(): Promise<void> {
    const existing = await this.readJournal()
    if (existing) {
      if (existing.applied) {
        try {
          const live = await this.registry.read()
          if (!WindowsProxySettings.snapshotsMatch(existing.applied, live)) {
            await writeFileAtomicAsync(this.filename(), JSON.stringify({ version: 1, values: live }))
          }
        } catch { /* Keep existing journal if live read fails */ }
      }
      return
    }
    const values = await this.registry.read()
    await writeFileAtomicAsync(this.filename(), JSON.stringify({ version: 1, values }))
  }

  async recordApplied(): Promise<void> {
    const existing = await this.readJournal()
    if (!existing) return
    const applied = await this.registry.read()
    await writeFileAtomicAsync(this.filename(), JSON.stringify({ version: 1, values: existing.values, applied }))
  }

  async set(name: Name, data: string, type: Value['type'] = 'REG_SZ'): Promise<void> {
    await this.registry.write(name, { type, data })
  }

  async quarantineRecoveryFile(): Promise<void> {
    const file = this.filename()
    try { await rename(file, `${file}.corrupt.${Date.now()}`) } catch { try { await unlink(file) } catch {} }
  }

  async restore(): Promise<boolean> {
    const journal = await this.readJournal()
    if (!journal) return false
    if (journal.applied) {
      try {
        const live = await this.registry.read()
        // If another application or the user changed proxy settings since we applied ours,
        // preserve their configuration instead of clobbering it.
        if (!WindowsProxySettings.snapshotsMatch(journal.applied, live)) {
          await unlink(this.filename()).catch(() => {})
          return false
        }
      } catch {
        // Proceed with restore if live read fails so we don't leave our proxy stuck on.
      }
    }
    // Enable last so an old proxy is never enabled with our server address.
    for (const name of [...names.slice(1), names[0]]) await this.registry.write(name, journal.values[name])
    await unlink(this.filename())
    return true
  }
}
