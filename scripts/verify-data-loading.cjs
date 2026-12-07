const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const flush = () => new Promise(resolve => setImmediate(resolve))
function deferred() {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

// A deterministic hook host exercises the actual store with controlled IPC promises.
// It keeps React's dependency and cleanup semantics without starting Electron/Mihomo.
const slots = [], effects = [], timers = new Set(), listeners = new Map(), events = {}
let cursor = 0, view, domains, scheduled = false, renders = 0
function schedule() {
  if (scheduled) return
  scheduled = true
  queueMicrotask(() => { scheduled = false; render() })
}
const react = {
  useState(initial) {
    const i = cursor++
    slots[i] ??= { value: typeof initial === 'function' ? initial() : initial }
    slots[i].set ??= value => {
      const next = typeof value === 'function' ? value(slots[i].value) : value
      if (!Object.is(next, slots[i].value)) { slots[i].value = next; schedule() }
    }
    return [slots[i].value, slots[i].set]
  },
  useRef(value) { const i = cursor++; slots[i] ??= { current: value }; return slots[i] },
  useCallback(fn, deps) {
    const i = cursor++
    if (!slots[i] || deps.some((d, n) => !Object.is(d, slots[i].deps[n]))) slots[i] = { fn, deps }
    return slots[i].fn
  },
  useEffect(fn, deps) {
    const i = cursor++
    if (!slots[i] || deps.some((d, n) => !Object.is(d, slots[i].deps[n]))) {
      const previous = slots[i]
      slots[i] = { deps, cleanup: previous?.cleanup }
      effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn() })
    }
  },
  useMemo(fn, deps) {
    const i = cursor++
    if (!slots[i] || deps.some((d, n) => !Object.is(d, slots[i].deps[n]))) {
      slots[i] = { value: fn(), deps }
    }
    return slots[i].value
  },
  createContext(defaultValue) {
    const ctx = { _currentValue: defaultValue }
    ctx.Provider = ({ value, children }) => { ctx._currentValue = value; return children }
    return ctx
  },
  useContext(ctx) { return ctx?._currentValue },
  createElement(type, props, ...children) { return { type, props: { ...props, children } } }
}
let config = { general: { language: 'en' }, kernel: { mode: 'rule' } }
let connectionsCalls = 0, proxyCalls = 0, baseCalls = 0
const ruleScopes = []
let backendState = 'running'
let backendSessionStartedAt = 12345
const connections = deferred(), rules = deferred(), systemProxy = deferred()
const api = {
  kernel: {
    getStatus: async () => { baseCalls++; return backendState },
    getSessionStartedAt: async () => backendState === 'running' ? backendSessionStartedAt : null,
    stop: async () => { backendState = 'stopped'; events.status(backendState) },
    start: async () => { events.status('starting'); backendSessionStartedAt = 20000; backendState = 'running'; events.status(backendState) }
  },
  sysproxy: { getStatus: () => systemProxy.promise },
  profiles: { getList: async () => [], getActive: async () => null },
  settings: { get: async () => config },
  mihomo: {
    getProxies: async () => { proxyCalls++; if (proxyCalls === 1) throw Error('transient'); return { PROXY: { name: 'ready' } } },
    getRules: scope => { ruleScopes.push(scope); return rules.promise },
    getConnections: () => { connectionsCalls++; return connections.promise }
  },
  events: {
    onTraffic: fn => { events.traffic = fn; return () => {} },
    onCoreStatus: fn => { events.status = fn; return () => {} },
    onLog: fn => { events.log = fn; return () => {} },
    onLogs: fn => { events.logs = fn; events.log = entry => fn([entry]); return () => {} }
  }
}
const document = {
  visibilityState: 'visible',
  addEventListener: (name, fn) => listeners.set(name, fn),
  removeEventListener: name => listeners.delete(name)
}
function timer(fn, ms) { const item = { fn, ms }; timers.add(item); return item }
const file = path.resolve(__dirname, '../src/renderer/src/stores/useAppStore.ts')
const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
const moduleCache = new Map()
function createResolver(fromDir) {
  return function customRequire(name) {
    if (name === 'react') return react
    if (name === '@shared/app-config') return { DEFAULT_APP_CONFIG: config }
    if (name === '../i18n/catalogs' || name.endsWith('i18n/catalogs')) return { translate: () => '' }
    if (name === '@shared/custom-localization') return { selectedLocalization: () => undefined }
    if (name.startsWith('.')) {
      let resolved = path.resolve(fromDir, name)
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        resolved = path.join(resolved, 'index.ts')
      } else if (!fs.existsSync(resolved)) {
        if (fs.existsSync(resolved + '.ts')) resolved += '.ts'
        else if (fs.existsSync(resolved + '.tsx')) resolved += '.tsx'
        else if (fs.existsSync(resolved + '.js')) resolved += '.js'
        else if (fs.existsSync(path.join(resolved, 'index.ts'))) resolved = path.join(resolved, 'index.ts')
      }
      if (moduleCache.has(resolved)) return moduleCache.get(resolved)
      const code = fs.readFileSync(resolved, 'utf8')
      const js = ts.transpileModule(code, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
      }).outputText
      const subModule = { exports: {} }
      moduleCache.set(resolved, subModule.exports)
      const subContext = {
        ...context,
        exports: subModule.exports,
        module: subModule,
        require: createResolver(path.dirname(resolved))
      }
      vm.runInNewContext(js, subContext, { filename: resolved })
      moduleCache.set(resolved, subModule.exports)
      return subModule.exports
    }
    if (name.startsWith('@shared/')) return require('./fixtures/typescript.cjs').loadTypeScript(path.resolve('src/shared', name.slice(8) + '.ts'))
    return require(name)
  }
}
const context = {
  exports: {},
  require: createResolver(path.dirname(file)),
  window: { api }, document,
  setTimeout: timer, clearTimeout: item => timers.delete(item),
  setInterval: timer, clearInterval: item => timers.delete(item)
}
vm.runInNewContext(output, context, { filename: file })
function render() {
  cursor = 0
  renders++
  domains = context.exports.useAppStoreInternal()
  view = { ...domains.navigation, ...domains.kernel, ...domains.settings, ...domains.profiles,
    ...domains.proxies, ...domains.rules, ...domains.connections, ...domains.logs, ...domains.traffic,
    get logs() { return context.exports.useLogs.getState().logs },
    get traffic() { return context.exports.useTraffic.getState().traffic },
    get connections() { return context.exports.useConnections.getState().connections },
    get subscriptionTraffic() { return context.exports.useConnections.getState().subscriptionTraffic },
    refreshAll: domains.refreshAll }
  while (effects.length) effects.shift()()
}

async function run() {
  await verifyDatasetRetries()
  render()
  events.status('running')
  await flush()
  assert.equal(view.loading, false, 'slow Windows proxy synchronization does not block the workspace')
  systemProxy.resolve({ enabled: false })
  await flush()
  await flush()
  assert.equal(view.loading, false, 'base data unlocks workspace while rules/connections are pending')
  assert.equal(baseCalls, 1, 'status event shares the pending startup refresh')
  assert.equal(connectionsCalls, 1, 'one connections request on startup')
  assert.equal(view.error, null, 'transient dataset error retries silently')
  const retry = [...timers].find(t => t.ms === 1000)
  assert.ok(retry)
  timers.delete(retry)
  retry.fn()
  await flush()
  assert.equal(view.proxies.PROXY.name, 'ready', 'proxies retry independently of pending rules')

  const before = renders
  for (let i = 0; i < 350; i++) events.log({ type: 'info', payload: String(i), time: 'now' })
  await flush()
  assert.equal(renders, before, 'offscreen logs do not render the application')
  view.setActiveTab('logs')
  await flush()
  assert.equal(view.sessionStartedAt, 12345, 'navigation preserves the core session timestamp')
  assert.equal(view.logs.app.length, 300)
  assert.equal(view.logs.app[0].payload, '50', 'bounded log history preserved')
  const beforeTraffic = renders
  events.traffic({ up: 42, down: 99 })
  await flush()
  assert.equal(renders, beforeTraffic, 'traffic does not render the logs page')
  events.log({ type: 'info', payload: 'batched', time: 'now' })
  const beforeLogDomains = domains
  const logTimer = [...timers].find(t => t.ms === 250)
  logTimer.fn()
  await flush()
  assert.equal(view.logs.app.at(-1).payload, 'batched', 'visible logs publish on the batch interval')
  for (const domain of ['navigation', 'kernel', 'settings', 'traffic', 'profiles', 'proxies', 'rules', 'connections', 'logs']) {
    assert.equal(domains[domain], beforeLogDomains[domain], `${domain} context remains stable during log publication`)
  }
  view.clearLogs()
  await flush()
  logTimer.fn()
  await flush()
  assert.equal(view.logs.app.length, 0, 'clearing also empties the retained buffer')

  events.log({ type: 'error', payload: 'app diagnostic', time: 'now', source: 'app' })
  for (let i = 0; i < 350; i++) events.log({ type: 'info', payload: String(i), time: 'now', source: 'mihomo' })
  logTimer.fn()
  await flush()
  assert.equal(view.logs.app.length, 1)
  assert.equal(view.logs.mihomo.length, 300, 'each log type has its own retention limit')
  assert.equal(view.logs.app[0].payload, 'app diagnostic', 'connection logs do not evict app diagnostics')
  assert.equal(view.logs.mihomo[0].payload, '50', 'connection history is bounded independently')
  view.clearLogs('mihomo')
  await flush()
  logTimer.fn()
  await flush()
  assert.equal(view.logs.mihomo.length, 0)
  assert.equal(view.logs.app.length, 1, 'clearing connections keeps app diagnostics')
  events.log({ type: 'info', payload: 'next connection', time: 'now', source: 'mihomo' })
  view.clearLogs('app')
  await flush()
  logTimer.fn()
  await flush()
  assert.equal(view.logs.app.length, 0)
  assert.equal(view.logs.mihomo.length, 1, 'clearing app diagnostics keeps connection history')
  view.clearLogs()
  await flush()

  rules.resolve([{ type: 'MATCH', payload: '', proxy: 'PROXY' }])
  connections.resolve({ uploadTotal: 1, downloadTotal: 2, connections: [],
    subscriptionTraffic: { key: 'subscription-snapshot', runtimeDeltaBytes: 200 } })
  await flush()
  assert.equal(view.rules.length, 0, 'late rules response cannot retain data on an unrelated page')
  assert.equal(view.connections.downloadTotal, 0, 'snapshot for an old view is discarded')
  view.setActiveTab('dashboard')
  await flush()
  assert.equal(ruleScopes.at(-1), 'summary', 'dashboard requests only routing labels')
  assert.equal(view.rules.length, 1, 'dashboard summary loads independently')
  assert.equal(view.traffic.up, 42)
  assert.equal(connectionsCalls, 2)
  assert.equal(view.subscriptionTraffic.runtimeDeltaBytes, 200)
  document.visibilityState = 'hidden'
  listeners.get('visibilitychange')()
  await flush()
  assert.equal([...timers].filter(t => t.ms === 2000).length, 0, 'hidden window suspends connections polling')
  assert.equal(view.sessionStartedAt, 12345, 'hiding the application preserves session uptime')
  assert.equal(view.rules.length, 0, 'hidden window releases routing data')
  backendState = 'stopped'
  events.status(backendState)
  await flush()
  assert.equal(view.coreStatus, 'stopped')
  assert.equal(view.sessionStartedAt, null, 'stopping the core ends the session')
  assert.equal(view.connections.downloadTotal, 0)
  assert.equal(view.subscriptionTraffic.runtimeDeltaBytes, 200, 'hiding and stopping preserves subscription usage')
  const beforeStart = baseCalls, beforeProxies = proxyCalls
  assert.equal(await view.toggleKernel(), true)
  await flush()
  assert.equal(view.coreStatus, 'running')
  assert.equal(view.sessionStartedAt, 20000, 'a new core session uses its new backend timestamp')
  assert.equal(baseCalls, beforeStart + 1, 'start event and completed action produce one refresh')
  assert.equal(proxyCalls, beforeProxies, 'core actions while hidden do not load the proxy catalog')
  assert.equal(connectionsCalls, 2, 'starting while hidden does not resume polling')
  document.visibilityState = 'visible'
  listeners.get('visibilitychange')()
  await flush()
  view.setActiveTab('rules')
  await flush()
  assert.equal(ruleScopes.at(-1), undefined, 'rules page requests the complete dataset')
  assert.equal(view.rules.length, 1)
  view.setActiveTab('profiles')
  await flush()
  assert.equal(view.rules.length, 0, 'leaving the rules page releases its complete dataset')
  assert.equal(view.connections.downloadTotal, 0, 'unrelated pages release connection snapshots')
  const retained = { type: 'info', payload: 'retained history', time: 'now' }
  let logHistory = [retained]
  api.app = {
    syncLogHistory: async (source) => {
      if (source) logHistory = logHistory.filter(entry => (entry.source ?? 'app') !== source)
      events.logs(logHistory, true)
    }
  }
  events.log(retained)
  view.setActiveTab('logs')
  await flush()
  const visibleLogTimer = [...timers].find(t => t.ms === 250)
  visibleLogTimer.fn()
  await flush()
  assert.deepEqual(Array.from(view.logs.app, entry => entry.payload), ['retained history'], 'first open loads the history without duplicating live entries')
  view.setActiveTab('profiles')
  await flush()
  assert.equal(view.logs.app.length + view.logs.mihomo.length, 0, 'leaving logs releases the displayed arrays')
  const beforeIdleCatalog = proxyCalls
  await view.refreshAll()
  assert.equal(proxyCalls, beforeIdleCatalog, 'a workspace refresh on an unrelated page skips the proxy catalog')
  const releaseCatalog = view.retainCatalog()
  await flush()
  assert.equal(proxyCalls, beforeIdleCatalog + 1, 'opening a rule dialog requests the catalog on demand')
  releaseCatalog()
  await flush()
  await view.refreshAll()
  assert.equal(proxyCalls, beforeIdleCatalog + 1, 'closing the dialog stops catalog refreshes')
  logHistory.push({ type: 'info', payload: 'recorded without the renderer', time: 'now', source: 'mihomo' })
  view.setActiveTab('logs')
  await flush()
  ;[...timers].find(t => t.ms === 250).fn()
  await flush()
  assert.equal(view.logs.mihomo.at(-1).payload, 'recorded without the renderer', 'reopening restores logs missed by live delivery')
  view.clearLogs('mihomo')
  ;[...timers].find(t => t.ms === 250).fn()
  await flush()
  assert.deepEqual(Array.from(view.logs.app, entry => entry.payload), ['retained history'], 'clear updates the shared history by source')
  assert.equal(view.logs.mihomo.length, 0)
  config = { ...config, general: { ...config.general, maxLogs: 1 } }
  await view.refreshAll()
  events.log({ type: 'info', payload: 'updated limit', time: 'now' })
  ;[...timers].find(t => t.ms === 250).fn()
  await flush()
  assert.equal(view.logs.app.length, 1, 'settings propagate to domain stores without navigation')
  view.setActiveTab('dashboard')
  await flush()
  const beforeTrafficDomains = domains
  events.traffic({ up: 123, down: 456 })
  await flush()
  for (const domain of ['navigation', 'kernel', 'settings', 'profiles', 'proxies', 'rules', 'connections', 'logs', 'traffic']) {
    assert.equal(domains[domain], beforeTrafficDomains[domain], `${domain} context remains stable during traffic publication`)
  }
  assert.equal(view.traffic.up, 123)
  assert.equal(view.traffic.down, 456)
  assert.equal(view.connections.downloadTotal, 2)
  const beforeLocalRefresh = { baseCalls, proxyCalls, rules: ruleScopes.length, connectionsCalls }
  view.refreshConnections()
  await flush()
  assert.equal(connectionsCalls, beforeLocalRefresh.connectionsCalls + 1, 'local refresh immediately fetches a fresh connection snapshot')
  assert.equal(baseCalls, beforeLocalRefresh.baseCalls, 'connection refresh does not reload workspace status')
  assert.equal(proxyCalls, beforeLocalRefresh.proxyCalls, 'connection refresh does not reload proxies')
  assert.equal(ruleScopes.length, beforeLocalRefresh.rules, 'connection refresh does not reload rules')
  assert.equal([...timers].filter(t => t.ms === 2000).length, 1, 'local refresh leaves a single polling timer')
  backendState = 'error'
  events.status(backendState)
  await flush()
  assert.equal(view.coreStatus, 'error')
  assert.equal(view.traffic.down, 0, 'unexpected core exit clears traffic without navigation or refresh')
  assert.equal(view.connections.downloadTotal, 0, 'unexpected core exit releases connections')
  assert.equal(view.subscriptionTraffic.runtimeDeltaBytes, 200, 'unexpected core exit preserves subscription usage')
  assert.equal([...timers].filter(t => t.ms === 2000).length, 0, 'unexpected core exit stops polling')
  const beforeOfflineCatalog = proxyCalls
  view.setActiveTab('proxies')
  await flush()
  assert.equal(proxyCalls, beforeOfflineCatalog + 1, 'the proxies page loads its offline catalog even with the core stopped')
  console.log('PASS renderer store: progressive loading, independent retry, single snapshot owner, buffered logs, relevant traffic, visibility pause, stale result protection')
}

async function verifyDatasetRetries() {
  const { loadDataset } = createResolver(path.resolve(__dirname, '../src/renderer/src/stores/domains'))('./loadDataset')
  const statusRevision = { current: 0 }, actionInProgress = { current: false }
  const errors = [], values = []
  const coord = { statusRevision, actionInProgress, reportError: error => errors.push(error) }
  const failure = Error('dataset unavailable')
  let attempts = 0
  const stop = loadDataset(coord, async () => { attempts++; throw failure }, value => values.push(value))
  await flush()
  for (const delay of [1000, 2000]) {
    assert.equal(errors.length, 0, 'dataset errors remain silent until retries are exhausted')
    assert.equal(timers.size, 1, 'each failure schedules one retry')
    const retry = [...timers][0]
    assert.equal(retry.ms, delay, 'dataset retries use exponential backoff')
    timers.delete(retry)
    retry.fn()
    await flush()
  }
  assert.equal(attempts, 3, 'dataset requests stop after two retries')
  assert.deepEqual(errors, [failure], 'final failure is reported once')
  assert.equal(timers.size, 0, 'exhausted retries leave no timers')
  stop()

  const cancel = loadDataset(coord, async () => { throw failure }, value => values.push(value))
  await flush()
  assert.equal(timers.size, 1)
  cancel()
  assert.equal(timers.size, 0, 'cleanup cancels pending retries')

  for (const invalidate of ['cleanup', 'revision', 'action']) {
    for (const outcome of ['resolve', 'reject']) {
      const pending = deferred()
      const cleanup = loadDataset(coord, () => pending.promise, value => values.push(value))
      if (invalidate === 'cleanup') cleanup()
      if (invalidate === 'revision') statusRevision.current++
      if (invalidate === 'action') actionInProgress.current = true
      pending[outcome](outcome === 'resolve' ? 'stale' : failure)
      await flush()
      assert.equal(values.length, 0, `${invalidate} discards stale dataset results`)
      assert.equal(errors.length, 1, `${invalidate} discards stale dataset errors`)
      assert.equal(timers.size, 0, `${invalidate} prevents retries of stale requests`)
      cleanup()
      actionInProgress.current = false
    }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
