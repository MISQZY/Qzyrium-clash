import fs from 'fs'
import path from 'path'
import type { AppPaths } from '../utils/paths'
import { logger } from '../utils/logger'

async function copyFileAtomic(src: string, dst: string): Promise<void> {
  const tempPath = `${dst}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    await fs.promises.copyFile(src, tempPath)
    await fs.promises.rename(tempPath, dst)
  } finally {
    await fs.promises.unlink(tempPath).catch(() => {})
  }
}

export async function installGeoResources(paths: Pick<AppPaths, 'geoFilesDir' | 'mihomoDir'>): Promise<void> {
  if (!paths?.geoFilesDir || !paths?.mihomoDir) return
  await fs.promises.mkdir(paths.mihomoDir, { recursive: true }).catch(() => {})
  // Ensure geo database files are present in mihomoDir and up to date with bundled assets.
  // On case-sensitive filesystems (Linux/macOS), Mihomo may look for Country.mmdb or country.mmdb.
  const geoTargets: Array<{ srcName: string; dstName: string }> = [
    { srcName: 'country.mmdb', dstName: 'country.mmdb' },
    ...(process.platform !== 'win32' ? [{ srcName: 'country.mmdb', dstName: 'Country.mmdb' }] : []),
    { srcName: 'geosite.dat', dstName: 'geosite.dat' },
    { srcName: 'geoip.dat', dstName: 'geoip.dat' }
  ]
  await Promise.all(geoTargets.map(async ({ srcName, dstName }) => {
    const src = path.join(paths.geoFilesDir, srcName)
    const dst = path.join(paths.mihomoDir, dstName)
    try {
      if (fs.existsSync(src)) {
        let shouldCopy = !fs.existsSync(dst)
        if (!shouldCopy) {
          const srcStat = await fs.promises.stat(src)
          const dstStat = await fs.promises.stat(dst)
          // Recover 0-byte truncated files and update stale bundled copies while preserving newer remote downloads.
          if (dstStat.size === 0 || srcStat.mtimeMs > dstStat.mtimeMs) {
            shouldCopy = true
          }
        }
        if (shouldCopy) {
          await copyFileAtomic(src, dst)
          logger.info(`Updated geo resource ${dstName} in ${dst}`)
        }
      }
    } catch {
      // Existing resources and absent optional databases need no copy.
    }
  }))
}
