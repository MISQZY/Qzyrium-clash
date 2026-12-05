import { DEFAULT_APP_CONFIG } from '@shared/app-config'
import { validateServiceCheckTargets, type ServiceCheckTarget, type ServiceCheckResult } from '@shared/service-check'
import type { AxiosInstance } from 'axios'
import { checkServiceResponse, fetchIpIntelligence, type ServiceRequest } from './service-response'

export async function checkProxyServices(
  client: AxiosInstance | null,
  name: string,
  targets: ServiceCheckTarget[],
  request?: ServiceRequest,
  concurrency = DEFAULT_APP_CONFIG.general.delayTestConcurrency ?? 6
): Promise<ServiceCheckResult[]> {
  validateServiceCheckTargets(targets)
  if (!targets.length) return []
  const endpoint = `/proxies/${encodeURIComponent(name)}`
  const results: ServiceCheckResult[] = new Array(targets.length)

  const ipLookup = request ? fetchIpIntelligence(request).catch(() => null) : null
  const workerCount = Number.isFinite(concurrency)
    ? Math.max(1, Math.min(Math.floor(concurrency), targets.length))
    : 1
  let cursor = 0
  const checks = Promise.all(Array.from({ length: workerCount }, async () => {
    while (cursor < targets.length) {
      const index = cursor++
      const target = targets[index]
      try {
        if (request) {
          results[index] = await checkServiceResponse(target, request)
          continue
        }
        if (!client || (target.kind && target.kind !== 'http')) throw new Error('A response transport is required')
        const { data } = await client.get<{ delay: number }>(`${endpoint}/delay`, {
          params: { url: target.url, expected: target.expected, timeout: 7000 }, timeout: 8000
        })
        // Mihomo returns a delay even for unexpected HTTP status codes. The actual
        // status verdict is stored in extra[url].alive, not in the /delay response.
        results[index] = { id: target.id, status: 'unknown', delay: data.delay }
      } catch {
        results[index] = { id: target.id, status: 'unreachable' }
      }
    }
  }))
  const [, ipInfo] = await Promise.all([checks, ipLookup])
  if (request) return ipInfo ? results.map(result => ({ ...result, ipInfo })) : results
  if (!client) throw new Error('Missing service check transport')
  const { data } = await client.get<{ extra?: Record<string, { alive?: boolean }> }>(endpoint)
  return results.map((result, index) => {
    if (result.status === 'unreachable') return result
    const alive = data.extra?.[targets[index].url]?.alive
    return { ...result, status: alive === true ? 'available' : alive === false ? 'rejected' : 'unknown' }
  })
}
