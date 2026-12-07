const assert = require('node:assert/strict')
const { loadTypeScript } = require('./fixtures/typescript.cjs')
const { filterConnections, findProcessGroup, groupConnections, sortConnections } =
  loadTypeScript('src/renderer/src/lib/connection-selectors.ts')

const connection = (id, path, upload, download, second, metadata = {}) => Object.freeze({
  id, metadata: Object.freeze({ network: 'tcp', processPath: path, process: '', host: 'service.example',
    sourceIP: '192.168.1.2', destinationIP: '203.0.113.1', ...metadata }),
  upload, download, start: `2026-11-12T00:00:0${second}Z`, chains: Object.freeze(['Node', 'PROXY']), rule: 'DomainSuffix'
})
const a = connection('a', 'C:\\Apps\\browser.exe', 10, 20, 1)
const b = connection('b', 'C:\\Apps\\browser.exe', 30, 40, 3, { network: 'UDP' })
const c = connection('c', '/usr/bin/agent', 100, 200, 2)
const d = connection('d', '', 0, 0, 0, { process: 'worker' })
const e = connection('e', '', 0, 0, 4, { sourceIP: '192.168.1.3' })
const f = connection('f', '', 0, 0, 5, { sourceIP: '' })
const items = Object.freeze([a, b, c, d, e, f])
const before = JSON.stringify(items)
assert.deepEqual(filterConnections(items, '  BROWSER.EXE  ', 'all'), [a, b])
assert.deepEqual(filterConnections(items, 'browser', 'tcp'), [a])
assert.deepEqual(filterConnections(items, '', 'udp'), [b])
for (const query of ['service.example', '203.0.113.1', 'domainsuffix', 'proxy', 'NODE']) {
  assert.deepEqual(filterConnections(items, query, 'all'), [...items], `searches ${query}`)
}
assert.deepEqual(filterConnections(items, 'missing', 'all'), [])
const groups = groupConnections(items, 'traffic', 'System')
assert.deepEqual(groups.map(group => group.name), ['agent', 'browser.exe', 'worker', 'IP: 192.168.1.3', 'System'])
const browser = groups[1]
assert.deepEqual(browser.connections, [a, b], 'group members retain stream order')
assert.equal(browser.activeCount, 2)
assert.equal(browser.totalUpload, 40)
assert.equal(browser.totalDownload, 60)
assert.equal(browser.latestStart, Date.parse(b.start))
assert.equal(groupConnections(filterConnections(items, '', 'tcp'), 'traffic', 'System')
  .find(group => group.name === 'browser.exe').totalDownload, 20, 'filters apply before totals')
assert.deepEqual(sortConnections(items, 'traffic', 'System').map(item => item.id), ['c', 'b', 'a', 'd', 'e', 'f'])
assert.deepEqual(sortConnections(items, 'time', 'System').map(item => item.id), ['f', 'e', 'b', 'c', 'a', 'd'])
assert.deepEqual(groupConnections(items, 'time', 'System').map(group => group.connections[0].id), ['f', 'e', 'a', 'c', 'd'])
assert.equal(sortConnections([a, b], 'process', 'System')[0], a, 'equal names keep input order')
const override = connection('override', '/usr/bin/filename', 1, 1, 0, { process: 'reported-process' })
assert.equal(groupConnections([override], 'process', 'System')[0].name, 'reported-process')
assert.deepEqual(filterConnections([override], 'filename', 'all'), [override], 'search keeps path-derived process identity')
assert.equal(groupConnections([f], 'process', 'Localized system')[0].name, 'Localized system')
assert.deepEqual(groupConnections([], 'traffic', 'System'), [])
const winMixed = [
  connection('w1', '', 5, 5, 1, { process: 'browser.exe' }),
  connection('w2', 'C:\\Apps\\Browser.exe', 10, 20, 2),
  connection('w3', 'c:/apps/browser.exe', 15, 25, 3)
]
const mergedWin = groupConnections(winMixed, 'traffic', 'System')
assert.equal(mergedWin.length, 1, 'normalizes Windows path case/slashes and merges processPath-less entries')
assert.equal(mergedWin[0].path, 'C:\\Apps\\Browser.exe')
assert.equal(mergedWin[0].activeCount, 3)
assert.deepEqual(findProcessGroup(winMixed, mergedWin[0].key, 'System'), mergedWin[0], 'drilldown keeps entries merged by process identity')
assert.equal(findProcessGroup([c], mergedWin[0].key, 'System'), null, 'drilldown detects a process that disappeared')
assert.equal(JSON.stringify(items), before, 'selectors never mutate input arrays, metadata or connections')
console.log('PASS: connection search/protocol, process identity/group totals/order, stable sorting and immutable stream snapshots')

async function verifyPolling() {
  const effects = []
  const { useConnectionsSync, useConnectionsStore } = loadTypeScript('src/renderer/src/stores/domains/useConnectionsStore.ts', {
    react: { useEffect: effect => effects.push(effect), useCallback: callback => callback, useRef: current => ({ current }) }
  })
  const requests = []
  const scopes = []
  const snapshot = { connections: [], uploadTotal: 0, downloadTotal: 0 }
  global.window = { api: { mihomo: { getConnections: scope => new Promise(resolve => {
    scopes.push(scope)
    requests.push(resolve)
  }) } } }
  const timers = new Set()
  const { setTimeout, clearTimeout } = global
  global.setTimeout = callback => { timers.add(callback); return callback }
  global.clearTimeout = callback => { timers.delete(callback) }
  const settle = () => new Promise(resolve => setImmediate(resolve))
  try {
    useConnectionsSync({
      coreStatus: 'running', visible: true, activeTab: 'connections', dataRevision: 0,
      statusRevision: { current: 0 }, actionInProgress: { current: false },
      settings: { general: { connectionInterval: 2000 } }
    }, false, false, false)
    const cleanup = effects.map(effect => effect()).filter(Boolean)
    const { refreshConnections } = useConnectionsStore.getState()
    assert.equal(requests.length, 1)
    refreshConnections()
    refreshConnections()
    assert.equal(requests.length, 1, 'manual refresh waits for the active request')
    requests[0](snapshot)
    await settle()
    assert.equal(requests.length, 2, 'manual refreshes coalesce into one follow-up')
    assert.equal(timers.size, 0, 'the follow-up owns the next scheduled poll')
    requests[1](snapshot)
    await settle()
    assert.equal(timers.size, 1)
    cleanup.forEach(dispose => dispose())
    assert.equal(timers.size, 0, 'leaving the page cancels the only poll timer')
    assert.deepEqual(scopes, [undefined, undefined], 'connection list always requests full data')
    effects.length = 0
    useConnectionsSync({
      coreStatus: 'running', visible: true, activeTab: 'dashboard', dataRevision: 0,
      statusRevision: { current: 0 }, actionInProgress: { current: false },
      settings: { general: { liteDashboard: true }, kernel: { mode: 'rule' } }
    }, false, false, false)
    const disposeDashboard = effects.map(effect => effect()).filter(Boolean)
    assert.equal(scopes.at(-1), 'summary', 'lite dashboard requests only the accounting summary')
    requests.at(-1)(snapshot)
    await settle()
    disposeDashboard.forEach(dispose => dispose())
  } finally {
    Object.assign(global, { setTimeout, clearTimeout })
    delete global.window
  }
  console.log('PASS: manual connection refreshes coalesce with the active polling loop')
}

verifyPolling().catch(error => { console.error(error); process.exitCode = 1 })
