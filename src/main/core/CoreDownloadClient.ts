import fs from 'node:fs'
import path from 'node:path'
import axios, { type AxiosRequestConfig } from 'axios'
import { MIHOMO_REPOSITORY } from '@shared/core-version'
import { DEFAULT_GEODATA_FILES } from '@shared/geodata'
import { logger } from '../utils/logger'
import { getAppPaths } from '../utils/paths'
import type { KernelService } from '../services/KernelService'
import type { SettingService } from '../services/SettingService'
import { fetchCoreReleaseResource } from './core-release-fetch'
import { writeFileAtomicAsync } from '../utils/atomicWrite'

const MAX_CORE_ARCHIVE_BYTES = 128 * 1024 * 1024
const MAX_GEODATA_BYTES = 80 * 1024 * 1024

export class CoreDownloadClient {
  constructor(
    private settingService: Pick<SettingService, 'getSettings'>,
    private kernelService: Pick<KernelService, 'getStatus' | 'getMixedPort'>
  ) {}

  resolveUrl(rawUrl: string): string {
    const mirror = this.settingService.getSettings().kernel.coreDownloadMirror?.trim().replace(/\/+$/, '')
    if (!mirror) return rawUrl
    return `${mirror}/${rawUrl}`
  }

  private async requestWithProxyFallback<T>(url: string, options: AxiosRequestConfig = {}): Promise<T> {
    const targetUrl = this.resolveUrl(url)
    try {
      const response = await axios.get<T>(targetUrl, { ...options, proxy: false })
      return response.data
    } catch (directErr) {
      if (this.kernelService.getStatus() === 'running') {
        try {
          const port = await this.kernelService.getMixedPort()
          const response = await axios.get<T>(url, {
            ...options,
            proxy: { host: '127.0.0.1', port, protocol: 'http' }
          })
          return response.data
        } catch { /* Direct error will be rethrown below. */ }
      }
      throw directErr
    }
  }

  async fetchGithub<T>(endpoint: string): Promise<T> {
    const { owner, repo } = MIHOMO_REPOSITORY
    return this.fetchReleaseResource<T>(`https://api.github.com/repos/${owner}/${repo}${endpoint}`, 'json', 15_000)
  }

  async fetchText(url: string, timeout = 10_000): Promise<string> {
    return this.fetchReleaseResource<string>(url, 'text', timeout)
  }

  private async fetchReleaseResource<T>(url: string, responseType: 'json' | 'text', timeout: number): Promise<T> {
    let proxyPort: number | undefined
    if (this.kernelService.getStatus() === 'running') {
      try { proxyPort = await this.kernelService.getMixedPort() } catch { /* Direct access may still work. */ }
    }
    return fetchCoreReleaseResource<T>(url, { responseType, timeout, proxyPort })
  }

  async downloadBinary(
    url: string,
    timeout = 60_000,
    onDownloadProgress?: AxiosRequestConfig['onDownloadProgress'],
    maxBytes = MAX_CORE_ARCHIVE_BYTES
  ): Promise<ArrayBuffer> {
    return this.requestWithProxyFallback<ArrayBuffer>(url, {
      responseType: 'arraybuffer',
      timeout,
      maxContentLength: maxBytes,
      maxBodyLength: maxBytes,
      headers: { 'User-Agent': 'QzyriumVPN' },
      ...(onDownloadProgress ? { onDownloadProgress } : {})
    })
  }

  async updateGeoData(): Promise<{ success: boolean; updated: string[]; error?: string }> {
    const geoDir = getAppPaths().mihomoDir
    if (!fs.existsSync(geoDir)) {
      fs.mkdirSync(geoDir, { recursive: true })
    }

    const updated: string[] = []
    try {
      for (const item of DEFAULT_GEODATA_FILES) {
        const dest = path.join(geoDir, item.name)
        const buffer = await this.downloadBinary(item.url, 60_000, undefined, MAX_GEODATA_BYTES)
        if (buffer.byteLength < 65536) {
          throw new Error(`Downloaded file ${item.name} is too small (${buffer.byteLength} bytes)`)
        }
        await writeFileAtomicAsync(dest, Buffer.from(buffer))
        updated.push(item.name)
        logger.info(`Successfully updated geo database: ${item.name} (${buffer.byteLength} bytes)`)
      }
      return { success: true, updated }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.error('Failed to update geo databases', err)
      return { success: false, updated, error: message }
    }
  }
}
