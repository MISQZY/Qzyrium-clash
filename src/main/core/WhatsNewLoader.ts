import { app, net } from 'electron'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { compareVersions, isStableVersion, RELEASE_REPOSITORY, type WhatsNewEntry, type WhatsNewPayload } from '@shared/updater'
import { writeFileAtomic } from '../utils/atomicWrite'
import { logger } from '../utils/logger'
import { getAppPaths } from '../utils/paths'

interface GithubRelease { tag_name: string; draft: boolean; prerelease: boolean; body?: string }
interface GithubCompare { commits: { commit: { message: string } }[] }
const BUMP_COMMIT = /^chore(?:\(release\))?:\s*bump(?:\s+version)?\s+to\s+\d/i

export interface WhatsNewHost {
  ensureProxy: (allowIdle: boolean) => Promise<void>
  clearProxyIfIdle: () => Promise<void>
  hasProxyApplied: () => boolean
}

export class WhatsNewLoader {
  private pendingUpgrade: { fromVersion: string; toVersion: string } | null = null

  constructor(private host: WhatsNewHost) {}

  private async githubGet<T>(endpoint: string, allowIdle = false, timeoutMs = 4_000): Promise<T> {
    const { owner, repo } = RELEASE_REPOSITORY
    const url = `https://api.github.com/repos/${owner}/${repo}${endpoint}`
    try {
      const response = await net.fetch(url, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!response.ok) throw new Error(`GitHub API: ${response.status}`)
      return await response.json() as T
    } catch (directError) {
      try {
        await this.host.ensureProxy(allowIdle)
        const response = await net.fetch(url, {
          headers: { Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(10_000)
        })
        if (!response.ok) throw new Error(`GitHub API via proxy: ${response.status}`, { cause: directError })
        return await response.json() as T
      } catch (proxyError) {
        logger.warn(`GitHub API request via proxy failed: ${String(proxyError)}`)
      }
      throw directError
    }
  }

  private async fetchStableReleases(
    perPage: number,
    maxPages: number,
    allowIdle: boolean,
    timeoutMs: number,
    stopAtVersion: string,
    inclusiveStop: boolean
  ): Promise<GithubRelease[]> {
    const releases: GithubRelease[] = []
    for (let page = 1; page <= maxPages; page++) {
      const batch = await this.githubGet<GithubRelease[]>(`/releases?per_page=${perPage}&page=${page}`, allowIdle, timeoutMs)
      releases.push(...batch.filter((release) => !release.draft && !release.prerelease && isStableVersion(release.tag_name)))
      const reachedStop = releases.some((release) => {
        const cmp = compareVersions(release.tag_name, stopAtVersion)
        return inclusiveStop ? cmp <= 0 : cmp < 0
      })
      if (batch.length < perPage || reachedStop) break
    }
    releases.sort((a, b) => compareVersions(b.tag_name, a.tag_name))
    return releases
  }

  private async fetchCompareNotes(
    previousTag: string,
    releaseTag: string,
    maxPages: number,
    allowIdle: boolean,
    timeoutMs: number,
    fallbackBody?: string
  ): Promise<string[]> {
    const notes: string[] = []
    try {
      for (let page = 1; page <= maxPages; page++) {
        const comparison = await this.githubGet<GithubCompare>(
          `/compare/${encodeURIComponent(previousTag)}...${encodeURIComponent(releaseTag)}?per_page=100&page=${page}`,
          allowIdle,
          timeoutMs
        )
        notes.push(
          ...comparison.commits
            .map(({ commit }) => commit.message.split('\n')[0].trim())
            .filter((subject) => subject && !subject.startsWith('Merge ') && !BUMP_COMMIT.test(subject))
        )
        if (comparison.commits.length < 100) break
      }
      // Compare returns oldest first; reverse all pages to show the newest changes first.
      notes.reverse()
    } catch (error) {
      logger.warn(`Unable to load commit notes for ${releaseTag}: ${String(error)}`)
    }
    if (!notes.length && fallbackBody?.trim()) {
      return [fallbackBody.trim()]
    }
    return notes
  }

  async fetchCurrentNotes(): Promise<WhatsNewPayload | null> {
    const currentVersion = app.getVersion()
    const hadProxy = this.host.hasProxyApplied()
    try {
      const releases = await this.fetchStableReleases(30, 5, true, 6_000, currentVersion, false)
      const targetReleaseIndex = releases.findIndex((r) => compareVersions(r.tag_name, currentVersion) === 0)
      if (targetReleaseIndex === -1) return null
      const release = releases[targetReleaseIndex]

      const previousRelease = releases[targetReleaseIndex + 1]
      const notes = previousRelease?.tag_name
        ? await this.fetchCompareNotes(previousRelease.tag_name, release.tag_name, 1, true, 6_000, release.body)
        : (release.body?.trim() ? [release.body.trim()] : [])

      const version = release.tag_name.replace(/^v/, '')
      const fromVersion = previousRelease ? previousRelease.tag_name.replace(/^v/, '') : version

      return {
        fromVersion,
        toVersion: version,
        entries: [{ version, notes }]
      }
    } catch (error) {
      logger.error('Unable to fetch current release notes', error)
      return null
    } finally {
      if (!hadProxy && this.host.hasProxyApplied()) {
        await this.host.clearProxyIfIdle()
      }
    }
  }

  private async loadUpgradeNotes(lastVersion: string, currentVersion: string): Promise<WhatsNewPayload | null> {
    const releases = await this.fetchStableReleases(100, 10, true, 6_000, lastVersion, true)
    const entries = await Promise.all(releases.map(async (release, index): Promise<WhatsNewEntry | null> => {
      if (compareVersions(release.tag_name, lastVersion) <= 0 || compareVersions(release.tag_name, currentVersion) > 0) return null
      const previousTag = releases[index + 1]?.tag_name ?? `v${lastVersion}`
      const notes = await this.fetchCompareNotes(previousTag, release.tag_name, 10, true, 6_000, release.body)
      return { version: release.tag_name.replace(/^v/, ''), notes }
    }))
    const visible = entries.filter((entry): entry is WhatsNewEntry => entry !== null)
    return visible.length ? { fromVersion: lastVersion, toVersion: currentVersion, entries: visible } : null
  }

  async retryPendingStartupWhatsNew(): Promise<WhatsNewPayload | null> {
    if (!this.pendingUpgrade) return null
    const { fromVersion, toVersion } = this.pendingUpgrade
    const hadProxy = this.host.hasProxyApplied()
    try {
      const payload = await this.loadUpgradeNotes(fromVersion, toVersion)
      if (payload) this.pendingUpgrade = null
      return payload
    } catch (error) {
      logger.error('Unable to load release notes', error)
      return null
    } finally {
      if (!hadProxy && this.host.hasProxyApplied()) {
        await this.host.clearProxyIfIdle()
      }
    }
  }

  async loadStartupWhatsNew(): Promise<WhatsNewPayload | null> {
    if (!app.isPackaged) return null
    const hadProxy = this.host.hasProxyApplied()
    const filename = path.join(getAppPaths().userData, 'app-version.json')
    const currentVersion = app.getVersion()
    try {
      let lastVersion: unknown
      try { lastVersion = JSON.parse(readFileSync(filename, 'utf8')).lastSeenVersion } catch { /* First launch. */ }
      // Record before requesting notes, as in OBSAddon: network failures must not repeat the announcement.
      writeFileAtomic(filename, JSON.stringify({ lastSeenVersion: currentVersion }))
      if (typeof lastVersion !== 'string' || !isStableVersion(lastVersion) || !isStableVersion(currentVersion) || compareVersions(currentVersion, lastVersion) <= 0) {
        return null
      }
      this.pendingUpgrade = { fromVersion: lastVersion, toVersion: currentVersion }
      const payload = await this.loadUpgradeNotes(lastVersion, currentVersion)
      if (payload) this.pendingUpgrade = null
      return payload
    } catch (error) {
      logger.error('Unable to load release notes', error)
      return null
    } finally {
      if (!hadProxy && this.host.hasProxyApplied()) {
        await this.host.clearProxyIfIdle()
      }
    }
  }
}
