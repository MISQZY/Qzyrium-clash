const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { loadTypeScript: load } = require('./fixtures/typescript.cjs')

async function verify() {
  const requests = []
  const { MihomoApiClient } = load('src/main/core/MihomoApiClient.ts', {
    axios: { isAxiosError: error => Boolean(error.response), create: () => ({
      get: async (url, config) => {
        requests.push([url, config])
        if (url === '/proxies/DIRECT/delay') return { data: { delay: 25 } }
        if (url.startsWith('/proxies/')) {
          throw Object.assign(new Error('Proxy delay failed'), { response: { status: url.includes('timeout') ? 503 : 404 } })
        }
        if (url.endsWith('/healthcheck')) return { data: { delay: 42 } }
        return { data: { providers: url.endsWith('rules')
          ? { rules: { vehicleType: 'HTTP', ruleCount: 42, payload: 'private rules' } }
          : { 'Source / #1?': { vehicleType: 'HTTP', updatedAt: '2026-11-14T12:00:00Z', proxies: [{ name: 'Private / #2?', password: 'secret' }], url: 'https://private.invalid/token' } } } }
      },
      put: async (...args) => { requests.push(args) }
    }) }
  })
  const api = new MihomoApiClient()
  assert.deepEqual(await api.getProviders('proxies'), [{ name: 'Source / #1?', vehicleType: 'HTTP', updatedAt: '2026-11-14T12:00:00Z', itemCount: 1 }])
  assert.equal((await api.getProviders('rules'))[0].itemCount, 42)
  const { signal } = new AbortController()
  await api.getProviders('rules', signal)
  assert.deepEqual(requests.at(-1), ['/providers/rules', { signal }])
  await api.updateProvider('rules', 'Source / #1?', signal)
  assert.deepEqual(requests.at(-1), ['/providers/rules/Source%20%2F%20%231%3F', undefined, { timeout: 60_000, signal }])
  await api.reloadConfig('/work/config.yaml')
  assert.deepEqual(requests.at(-1), ['/configs?force=true', { path: '/work/config.yaml' }])

  const beforeDelayTests = requests.length
  assert.equal(await api.testProxyDelay('DIRECT'), 25)
  await assert.rejects(api.testProxyDelay('timeout'), error => error.response.status === 503)
  assert.equal(requests.length - beforeDelayTests, 2, 'only not-found errors look up a provider')
  const url = 'https://example.test/ping'
  assert.deepEqual(await Promise.all([
    api.testProxyDelay('Private / #2?', url, 1500),
    api.testProxyDelay('Private / #2?', url, 1500)
  ]), [42, 42])
  const delayRequests = requests.slice(beforeDelayTests)
  assert.equal(delayRequests.filter(([route]) => route === '/providers/proxies').length, 1, 'concurrent tests share the provider lookup')
  assert.deepEqual(delayRequests.at(-1), ['/providers/proxies/Source%20%2F%20%231%3F/Private%20%2F%20%232%3F/healthcheck',
    { params: { url, timeout: 1500 }, timeout: 2500 }])
  await assert.rejects(api.testProxyDelay('missing'), error => error.response.status === 404)

  const { KernelService } = load('src/main/services/KernelService.ts', { electron: { powerMonitor: new EventEmitter() } })
  let state = 'stopped', updates = 0
  const kernel = new KernelService({}, {}, {
    processManager: Object.assign(new EventEmitter(), { getState: () => state }),
    apiClient: Object.assign(new EventEmitter(), {
      getProviders: async () => [{ name: 'remote', vehicleType: 'HTTP' }, { name: 'local', vehicleType: 'File' }],
      updateProvider: async () => { updates++ }
    })
  })
  assert.deepEqual(await kernel.getProviders('proxies'), [])
  const deadline = setTimeout(() => { console.error('Provider lifecycle did not settle'); process.exit(1) }, 5000)
  try {
    await assert.rejects(kernel.updateProvider('rules', 'remote'), /Start the VPN core/)
    let continued = false
    await kernel.enqueueLifecycle(async () => { continued = true })
    assert.equal(continued, true, 'rejected offline update must not block subsequent lifecycle operations')
  } finally { clearTimeout(deadline) }
  state = 'running'
  for (const name of ['missing', 'local']) await assert.rejects(kernel.updateProvider('rules', name), /cannot be updated/)
  await kernel.updateProvider('rules', 'remote')
  assert.equal(updates, 1)
  const bounded = setTimeout(() => { console.error('Stopping the core waited for a provider request'); process.exit(1) }, 5000)
  try {
    const originalGet = kernel.apiClient.getProviders
    const originalUpdate = kernel.apiClient.updateProvider
    kernel.stopCore = async () => { state = 'stopped' }
    kernel.startCore = async () => { state = 'running' }
    for (const [method, action] of [['getProviders', 'stop'], ['updateProvider', 'restart']]) {
      state = 'running'
      let entered
      const begun = new Promise(resolve => { entered = resolve })
      kernel.apiClient[method] = (...args) => new Promise((_, reject) => {
        const signal = args.at(-1)
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        entered()
      })
      const active = assert.rejects(kernel.updateProvider('rules', 'remote'), /Provider update cancelled/)
      const queued = assert.rejects(kernel.updateProvider('rules', 'remote'), /Provider update cancelled/)
      await begun
      await kernel[action]()
      await Promise.all([active, queued])
      assert.equal(state, action === 'restart' ? 'running' : 'stopped')
      kernel.apiClient.getProviders = originalGet
      kernel.apiClient.updateProvider = originalUpdate
    }
    await kernel.updateProvider('rules', 'remote')
    assert.equal(updates, 2, 'updates work again after restart')
  } finally { clearTimeout(bounded) }
  console.log('PASS: provider metadata isolation, encoded names, API contracts and guarded updates without implicit core startup')
}
verify().catch(error => { console.error(error); process.exitCode = 1 })
