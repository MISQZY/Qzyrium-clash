const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const { execFileSync } = require('node:child_process')
const ts = require('typescript')
const yaml = require('yaml')

function load(file, dependencies = {}, overrides = {}) {
  const exports = {}
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
  const requireModule = name => {
    if (dependencies[name]) return dependencies[name]
    if (name === '../utils/atomicWrite' && dependencies.fs) return { writeFileAtomicAsync: (...args) => dependencies.fs.promises.writeFile(...args) }
    if (/\.(json|cjs)$/.test(name) && name.startsWith('.')) return require(path.resolve(path.dirname(file), name))
    const target = name.startsWith('@shared/') ? path.resolve('src/shared', name.slice(8) + '.ts') : name.startsWith('.') ? path.resolve(path.dirname(file), name + '.ts') : null
    return target && fs.existsSync(target) ? load(target) : require(name)
  }
  vm.runInThisContext(`(function(exports, require, setTimeout, clearTimeout, process, Date) {\n${code}\n})`, { filename: file })(exports, requireModule, overrides.setTimeout ?? setTimeout, overrides.clearTimeout ?? clearTimeout, overrides.process ?? process, overrides.Date ?? Date)
  return exports
}
const logger = { info() {}, warn() {}, error() {}, debug() {}, configureSettings() {} }
const { DEFAULT_APP_CONFIG } = load('src/shared/app-config.ts')
const { validateAppConfig } = load('src/shared/settings-validation.ts')
const { normalizeSettings } = load('src/shared/settings-config.ts')
const { MihomoConfigFactory } = load('src/main/core/MihomoConfigFactory.ts', { '../utils/logger': { logger } })
const fresh = () => structuredClone(DEFAULT_APP_CONFIG)
const flush = () => new Promise(resolve => setImmediate(resolve))

// Exercise the real pre-ready startup block without starting desktop services.
const startup = fs.readFileSync('src/main/index.ts', 'utf8')
assert.ok(!/appendSwitch\(['"]disable-gpu-compositing['"]/.test(startup),
  'normal startup must not disable GPU compositing: it breaks interactive Windows resizing')
const { renderingSwitches, usesSoftwareRendering } = load('src/shared/rendering-policy.ts')
assert.ok([false, true].every(lowMemory => renderingSwitches('win32', lowMemory).every(([name]) =>
  !['disable-gpu-compositing', 'disable-gpu'].includes(name))),
  'the shared rendering policy must preserve hardware composition in normal mode')
for (const lowMemory of [false, true]) {
  assert.ok(renderingSwitches('win32', lowMemory).some(([name]) => name === 'in-process-gpu'),
    'Windows must not launch a GPU process that creates a second Task Manager group')
  assert.ok(renderingSwitches('win32', lowMemory).some(([name]) => name === 'disable-direct-composition'),
    'in-process GPU needs native presentation without DirectComposition to avoid a gray window')
  for (const platform of ['linux', 'darwin']) {
    assert.ok(!renderingSwitches(platform, lowMemory).some(([name]) => name === 'in-process-gpu'),
      'Windows process grouping must not change other platforms')
  }
}
assert.ok(!renderingSwitches('win32', false, true).some(([name]) => name === 'in-process-gpu'),
  'isolated GPU mode must omit in-process-gpu on Windows')
assert.ok(!renderingSwitches('win32', false, true).some(([name]) => name === 'disable-direct-composition'),
  'isolated GPU mode preserves direct composition on Windows')
const startupAst = ts.createSourceFile('index.ts', startup, ts.ScriptTarget.Latest, true)
const { renderingSwitches: fixtureSwitches, usesSoftwareRendering: fixtureSoftwareRendering } = require('./fixtures/rendering.cjs')
for (const platform of ['win32', 'linux', 'darwin']) {
  for (const compact of [false, true]) {
    assert.equal(fixtureSoftwareRendering(platform, compact), usesSoftwareRendering(platform, compact))
    for (const isolated of [false, true]) {
      assert.deepEqual(fixtureSwitches(platform, compact, isolated, ''), renderingSwitches(platform, compact, isolated),
        'Electron fixtures must match the production GPU policy')
    }
  }
}
// Exercise the actual listener before ready, including early launch failures.
let monitor
function findMonitor(node) {
  if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) &&
    node.expression.expression.getText(startupAst) === 'app.on' &&
    node.expression.arguments[0]?.text === 'child-process-gone') monitor = node
  ts.forEachChild(node, findMonitor)
}
findMonitor(startupAst)
assert.ok(monitor && monitor.getStart(startupAst) < startup.indexOf('app.whenReady()'), 'GPU monitoring must be registered before ready')
const monitorApp = new EventEmitter(), warnings = []
vm.runInNewContext(monitor.getText(startupAst), { app: monitorApp, logger: { warn: message => warnings.push(message) } })
monitorApp.emit('child-process-gone', {}, { type: 'GPU', reason: 'launch-failed', exitCode: 7 })
monitorApp.emit('child-process-gone', {}, { type: 'Utility', reason: 'crashed', exitCode: 1 })
assert.equal(warnings.length, 1)
assert.match(warnings[0], /launch-failed.*7/)
const graphicsBoot = startup.indexOf('applyBootRenderingSwitches()')
assert.ok(graphicsBoot >= 0 && graphicsBoot < startup.indexOf('app.whenReady()'), 'startup configures graphics before app.ready')
function runGraphicsBoot(app, readFileSync, argv = []) {
  const { applyBootRenderingSwitches } = load('src/main/utils/boot-setup.ts', {
    electron: { app },
    'node:fs': { readFileSync },
    '@shared/settings-config': { normalizeSettings },
    '@shared/rendering-policy': { renderingSwitches, usesSoftwareRendering }
  }, { process: { platform: 'win32', argv } })
  applyBootRenderingSwitches()
}
for (const [saved, expected] of [
  [null, false], ['{invalid', false], ['{}', false],
  ['null', false],
  [JSON.stringify({ general: { lowMemoryMode: true } }), true],
  [JSON.stringify({ general: { lowMemoryMode: false } }), false],
  [JSON.stringify({ general: { lowMemoryMode: true, disableGpu: false } }), true],
  [JSON.stringify({ general: { lowMemoryMode: false, disableGpu: true } }), true]
]) {
  let disabled = false
  runGraphicsBoot({ getPath: () => 'test', disableHardwareAcceleration: () => { disabled = true }, commandLine: { appendSwitch() {} } },
    () => { if (saved === null) throw new Error('ENOENT'); return saved })
  assert.equal(disabled, expected, `GPU startup policy for ${saved}`)
}
for (const [saved, argv, expected] of [
  [JSON.stringify({ general: { isolateGpu: true } }), [], true],
  [JSON.stringify({ general: { isolateGpu: false } }), [], false],
  ['{}', ['--isolate-gpu'], true],
  ['{invalid', ['--isolate-gpu'], true],
  [null, ['--isolate-gpu'], true],
  [null, [], false]
]) {
  const switches = []
  runGraphicsBoot({ getPath: () => 'test', commandLine: { appendSwitch: name => switches.push(name) } },
    () => { if (saved === null) throw new Error('ENOENT'); return saved }, argv)
  assert.equal(!switches.includes('in-process-gpu'), expected, 'saved GPU isolation and CLI override must apply before ready')
}
const recoveredGraphics = JSON.stringify({ general: { isolateGpu: true, lowMemoryMode: true, disableGpu: true } })
for (const [primary, backup, recovered] of [
  ['{invalid', recoveredGraphics, true],
  [null, recoveredGraphics, true],
  [JSON.stringify({ general: { isolateGpu: 'yes' } }), recoveredGraphics, true],
  [JSON.stringify({ kernel: { mixedPort: -1 } }), recoveredGraphics, true],
  ['{}', recoveredGraphics, false],
  ['{invalid', '{invalid', false],
  [null, null, false]
]) {
  let disabled = false
  const reads = []
  const switches = []
  runGraphicsBoot({
    getPath: () => 'test', disableHardwareAcceleration: () => { disabled = true },
    commandLine: { appendSwitch: (name, value) => switches.push([name, value]) }
  }, filename => {
      reads.push(path.basename(filename))
      const saved = filename.endsWith('.bak') ? backup : primary
      if (saved === null) throw new Error('ENOENT')
      return saved
  })
  assert.deepEqual(switches.slice(0, -1), renderingSwitches('win32', recovered, recovered),
    'graphics switches must match the valid settings selected by recovery')
  assert.equal(disabled, recovered, 'hardware acceleration policy must recover with the other graphics preferences')
  if (primary === '{}') assert.deepEqual(reads, ['settings.json'], 'valid primary settings take precedence over backup')
}

function verifyConfiguration() {
  const { resetSettingsSection, mergeSettings, createSettingsSectionPatch } = load('src/shared/settings-config.ts')
  const { createInitialSettings, restoreSettings } = load('src/main/core/SettingsFactory.ts')
  const initial = createInitialSettings(() => 'fixture-unique-secret')
  assert.equal(restoreSettings({ general: { minimizeToTray: false } }, initial).general.closeAction, 'quit', 'legacy close preference is preserved')
  assert.equal(restoreSettings({ general: { minimizeToTray: true } }, initial).general.closeAction, 'tray')
  assert.equal(mergeSettings(initial, { general: { closeAction: 'core-only' } }).general.closeAction, 'core-only')
  assert.throws(() => mergeSettings(initial, { general: { closeAction: 'invalid' } }))
  assert.equal(resetSettingsSection(initial, 'mihomo').kernel.controllerSecret, 'fixture-unique-secret', 'reset preserves authentication identity')
  assert.equal(restoreSettings({}, initial).kernel.controllerSecret, 'fixture-unique-secret', 'legacy settings without secret receive the generated secret')
  assert.equal(restoreSettings({ kernel: { controllerSecret: DEFAULT_APP_CONFIG.kernel.controllerSecret } }, initial).kernel.controllerSecret, 'fixture-unique-secret', 'shared legacy secret is migrated')
  assert.equal(restoreSettings({ kernel: { controllerSecret: 'custom' } }, initial).kernel.controllerSecret, 'custom')
  assert.equal(mergeSettings(initial, { kernel: { tun: { enable: true } } }).kernel.tun.stack, initial.kernel.tun.stack, 'nested patches retain TUN preferences')
  const draft = { form: structuredClone(initial), bypass: ' localhost \r\n\n 10.* ', dnsHijack: ' any:53\n tcp://any:53 ', fallbackDns: ' 77.88.8.8\n 1.1.1.1 ' }
  draft.form.kernel.mixedPort = 1234
  draft.form.kernel.tun.enable = true
  draft.form.sysProxy.enable = true
  const tunPatch = createSettingsSectionPatch('tun', draft, initial)
  assert.equal(tunPatch.kernel.mixedPort, initial.kernel.mixedPort, 'TUN save preserves saved ports')
  assert.deepEqual(tunPatch.kernel.tun.dnsHijack, ['any:53', 'tcp://any:53'])
  assert.deepEqual(tunPatch.kernel.tun.fallbackDns, ['77.88.8.8', '1.1.1.1'])
  assert.equal(DEFAULT_APP_CONFIG.kernel.tun.resilientDns, false, 'fallback DNS is disabled by default')
  assert.deepEqual(DEFAULT_APP_CONFIG.kernel.tun.fallbackDns, ['77.88.8.8'], 'fallback DNS default addresses configured')
  const corePatch = createSettingsSectionPatch('mihomo', draft, initial)
  assert.equal(corePatch.kernel.tun.enable, false, 'core save preserves saved capture preference')
  const proxyPatch = createSettingsSectionPatch('sysproxy', draft, initial)
  assert.equal(proxyPatch.sysProxy.enable, false)
  assert.deepEqual(proxyPatch.sysProxy.bypass, ['localhost', '10.*'])
  const config = fresh()
  config.kernel.options = { ipv6: false, 'tcp-concurrent': true, 'unified-delay': true, 'socks-port': 0, 'find-process-mode': 'strict' }
  config.kernel.dns = { enable: true, nameserver: ['1.1.1.1'], 'enhanced-mode': 'fake-ip', 'nameserver-policy': { '+.example.com': '8.8.8.8' } }
  config.kernel.sniffer = { enable: true, sniff: { HTTP: { ports: [80] }, TLS: { ports: [443] } } }
  config.kernel.resources = { profile: { 'store-selected': true }, 'geo-auto-update': false, hosts: { 'test.example': '127.0.0.1' } }
  config.kernel.tun.options = { mtu: 1400, 'auto-detect-interface': true, 'route-exclude-address': ['192.168.0.0/16'] }
  validateAppConfig(config)
  const profile = 'dns:\n  ipv6: true\n  nameserver: [8.8.8.8]\nsniffer:\n  force-domain: [example.com]\nprofile:\n  store-fake-ip: true\nproxies: []\nproxy-groups: []\nrules:\n  - MATCH,DIRECT\n'
  const rendered = yaml.parse(MihomoConfigFactory.synthesize(profile, config))
  assert.equal(rendered.ipv6, false)
  assert.equal(rendered['tcp-concurrent'], true)
  assert.deepEqual(rendered.dns.nameserver, ['1.1.1.1'])
  assert.equal(rendered.dns.ipv6, true, 'unspecified DNS keys inherit subscription values')
  assert.deepEqual(rendered.sniffer['force-domain'], ['example.com'])
  assert.equal(rendered.profile['store-selected'], true)
  assert.equal(rendered.profile['store-fake-ip'], true)
  const logicalPayload = '((DOMAIN,example.com),(NETWORK,tcp))'
  const logical = yaml.parse(MihomoConfigFactory.synthesize(`rules:\n  - AND,${logicalPayload},DIRECT\n  - MATCH,DIRECT\n`, config, [{ type: 'AND', payload: logicalPayload, proxy: 'DIRECT', isDeleted: true }]))
  assert.deepEqual(logical.rules, ['MATCH,DIRECT'], 'logical rule deletion preserves nested comma boundaries')
  config.kernel.dns = null
  assert.deepEqual(yaml.parse(MihomoConfigFactory.synthesize(profile, config)).dns.nameserver, ['8.8.8.8'], 'disabling override restores subscription')
  config.kernel.tun.enable = true
  assert.equal(yaml.parse(MihomoConfigFactory.synthesize(profile, config)).tun.mtu, 1400)
  config.kernel.tun.options['auto-detect-interface'] = false
  assert.equal(yaml.parse(MihomoConfigFactory.synthesize(profile, config)).tun['auto-detect-interface'], false, 'explicit false survives TUN synthesis')

  // Synthetic DNS when subscription DNS is absent
  const cleanProfile = 'proxies: []\nproxy-groups: []\nrules: [MATCH,DIRECT]\n'
  const defaultSynthDns = yaml.parse(MihomoConfigFactory.synthesize(cleanProfile, config)).dns
  assert.ok(!defaultSynthDns['default-nameserver'].includes('77.88.8.8'), 'disabled fallback DNS omits fallback addresses')

  config.kernel.tun.resilientDns = true
  config.kernel.tun.fallbackDns = ['1.2.3.4']
  const customSynthDns = yaml.parse(MihomoConfigFactory.synthesize(cleanProfile, config)).dns
  assert.ok(customSynthDns['default-nameserver'].includes('1.2.3.4'), 'enabled fallback DNS includes configured servers')
  assert.ok(customSynthDns.nameserver.includes('1.2.3.4'))
  config.kernel.tun.resilientDns = false

  // Profile with existing DNS and TUN enabled
  const existingDnsProfile = 'dns:\n  enable: true\n  nameserver:\n    - 8.8.8.8\n  fake-ip-filter:\n    - custom.local\nproxies: []\nproxy-groups: []\nrules: [MATCH,DIRECT]\n'
  const tunDnsSynth = yaml.parse(MihomoConfigFactory.synthesize(existingDnsProfile, config))
  assert.equal(tunDnsSynth.dns['enhanced-mode'], 'fake-ip', 'TUN mode enforces fake-ip even when profile had custom DNS')
  assert.deepEqual(tunDnsSynth.dns.nameserver, ['8.8.8.8'])
  assert.ok(tunDnsSynth.dns['fake-ip-filter'].includes('custom.local'))
  assert.ok(tunDnsSynth.dns['fake-ip-filter'].includes('*.msftncsi.com'), 'essential NCSI filters are merged into profile filters')
  assert.ok(Array.isArray(tunDnsSynth.dns['default-nameserver']) && tunDnsSynth.dns['default-nameserver'].length > 0)
  assert.equal(tunDnsSynth['find-process-mode'], 'strict', 'TUN mode defaults find-process-mode to strict')

  const base64Sample = 'aHlzdGVyaWEyOi8vbm9kZTE='
  assert.throws(() => MihomoConfigFactory.synthesize(base64Sample, config), /Profile must contain/, 'invalid profiles must never silently enable direct routing')
  const invalid = fresh()
  invalid.kernel.options = { 'socks-port': 70000 }
  assert.throws(() => validateAppConfig(invalid), /invalid value/)
  invalid.kernel.options = { 'external-controller': '0.0.0.0:8080' }
  assert.throws(() => validateAppConfig(invalid), /unsupported setting/)
  invalid.kernel.options = { port: invalid.kernel.mixedPort }
  assert.throws(() => validateAppConfig(invalid), /unique/)
  invalid.kernel.options = {}
  invalid.kernel.controllerSecret = 'invalid\nsecret'
  assert.throws(() => validateAppConfig(invalid), /newlines/)
  invalid.kernel.controllerSecret = 'a'.repeat(257)
  assert.throws(() => validateAppConfig(invalid), /at most 256/)
  invalid.kernel.controllerSecret = fresh().kernel.controllerSecret
  invalid.kernel.coreDownloadMirror = 'invalid-mirror-url'
  assert.throws(() => validateAppConfig(invalid), /HTTP or HTTPS/)
  invalid.kernel.coreDownloadMirror = 'https://ghfast.top'
  assert.doesNotThrow(() => validateAppConfig(invalid))
  invalid.kernel.coreDownloadMirror = fresh().kernel.coreDownloadMirror
  invalid.general.shortcuts = { showWindow: 'Ctrl+Q', tun: 'ctrl+q' }
  assert.throws(() => validateAppConfig(invalid), /unique/)
  invalid.general.shortcuts = { showWindow: 'Control+Shift+Q', tun: 'Shift+Ctrl+q' }
  assert.throws(() => validateAppConfig(invalid), /unique/, 'modifier aliases and order cannot hide duplicates')
  const dir = path.resolve('artifacts/settings-check')
  fs.mkdirSync(dir, { recursive: true })
  const filename = path.join(dir, 'config.yaml')
  config.kernel.tun.enable = false
  fs.writeFileSync(filename, MihomoConfigFactory.synthesize(profile, config))
  execFileSync(path.resolve('extra/sidecar/mihomo.exe'), ['-t', '-d', dir, '-f', filename], { windowsHide: true, timeout: 15000, stdio: 'pipe' })
  const profileTun = { enable: true, stack: 'mixed', mtu: 1350, 'auto-route': true,
    'dns-hijack': ['any:53'], 'route-exclude-address': ['192.168.0.0/16'] }
  for (const enable of [true, false, undefined]) {
    const tun = { ...profileTun, enable }
    if (enable === undefined) delete tun.enable
    const withTun = { ...yaml.parse(profile), tun }
    const result = yaml.parse(MihomoConfigFactory.synthesize(yaml.stringify(withTun), config))
    assert.deepEqual(result.tun, { ...tun, enable: false }, 'disabled TUN retains profile parameters without applying active-mode overrides')
    assert.deepEqual(withTun.tun, tun, 'synthesis must not modify the source profile')
  }
  assert.equal(yaml.parse(MihomoConfigFactory.synthesize(profile, config)).tun, undefined, 'profiles without TUN do not gain a synthetic block')
  fs.writeFileSync(filename, MihomoConfigFactory.synthesize(yaml.stringify({ ...yaml.parse(profile), tun: profileTun }), config))
  execFileSync(path.resolve('extra/sidecar/mihomo.exe'), ['-t', '-d', dir, '-f', filename], { windowsHide: true, timeout: 15000, stdio: 'pipe' })
}

async function verifyPac() {
  const config = fresh(), commands = []
  config.sysProxy.mode = 'pac'
  const { SysProxyService } = load('src/main/services/SysProxyService.ts', {
    '../utils/windows-proxy': { WindowsProxySettings: class {
      async capture() {}
      async restore() {}
      async set(...args) { commands.push(args) }
    } },
    '../utils/logger': { logger }
  }, { process: { platform: 'win32' } })
  const service = new SysProxyService({ getSettings: () => config, updateSettings: async patch => Object.assign(config, patch) })
  await service.setCoreRunning(true)
  try {
    await service.setSysProxy(true)
    const url = commands.find(args => args[0] === 'AutoConfigURL')[1]
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/proxy\.pac$/)
    const response = await fetch(url)
    assert.equal(response.status, 200)
    const script = await response.text()
    const context = { isPlainHostName: host => !host.includes('.'), shExpMatch: (host, pattern) => pattern === '127.*' && host.startsWith('127.') }
    vm.runInNewContext(script + ';this.find = FindProxyForURL', context)
    assert.equal(context.find('http://printer', 'printer'), 'DIRECT')
    assert.equal(context.find('http://127.0.0.1', '127.0.0.1'), 'DIRECT')
    assert.match(context.find('https://example.com', 'example.com'), /PROXY 127.0.0.1:7895/)
    config.sysProxy.pacScript = 'invalid {'
    const count = commands.length
    await assert.rejects(service.setSysProxy(true))
    assert.equal(commands.length, count, 'bad PAC scripts cannot change OS settings')
    config.sysProxy.pacScript = ''
    await service.dispose()
    assert.equal(config.sysProxy.enable, true, 'shutdown restores OS state without erasing the user preference')
    assert.equal(service.getStatus().enabled, false)
  } finally { await service.dispose() }
}

async function verifyDesktop() {
  const config = fresh(), bindings = new Map(), timers = new Set(), login = [], calls = []
  config.general.autoStart = true
  config.general.autoUpdateProfiles = true
  config.general.shortcuts = { showWindow: 'Ctrl+Alt+Q', globalMode: 'Ctrl+Alt+G' }
  const { DesktopService } = load('src/main/services/DesktopService.ts', {
    electron: { app: { isPackaged: true, setLoginItemSettings: options => login.push(options.openAtLogin) }, globalShortcut: { register: (key, fn) => { if (key === 'Taken') return false; bindings.set(key, fn); return true }, unregister: key => bindings.delete(key) } },
    '../utils/logger': { logger },
    '../utils/elevation': { isProcessElevated: () => true },
    '../utils/windows-startup': { applyWindowsStartup: async general => login.push(general.autoStart) }
  }, { process: { platform: 'win32' }, setTimeout: (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.add(timer); return timer }, clearTimeout: timer => timers.delete(timer) })
  const { NetworkModeController } = load('src/main/services/NetworkModeController.ts', { '../utils/elevation': { isProcessElevated: () => true }, '../utils/logger': { logger } })
  const desktopArgs = [
    { getSettings: () => structuredClone(config), updateSettings: async patch => { Object.assign(config, patch); calls.push('save'); return structuredClone(config) } },
    { getProfiles: () => [{ id: 'active', type: 'remote' }, { id: 'other', type: 'remote' }, { id: 'local', type: 'local' }, { id: 'disabled', type: 'remote', autoUpdate: false }, { id: 'recent', type: 'remote', interval: 15, updatedAt: Date.now() }], getActiveProfile: () => ({ id: 'active' }), updateProfile: async id => { calls.push('update:' + id); return true } },
    { getStatus: () => 'running', restart: async () => calls.push('restart'), reloadConfig: async () => calls.push('reload'), patchConfigs: async patch => calls.push('mode:' + patch.mode) },
    { getStatus: () => ({ enabled: config.sysProxy.enable }), async setCoreRunning() {}, setSysProxy: async enable => { config.sysProxy.enable = enable; calls.push('proxy:' + enable) } }, { show: () => calls.push('show') }, () => calls.push('notify')]
  const desktop = new DesktopService(...desktopArgs, new NetworkModeController(desktopArgs[0], desktopArgs[2], desktopArgs[3], async () => {}, () => {}, () => true))
  await desktop.initialize()
  assert.deepEqual(login, [true])
  const previousShow = bindings.get('Ctrl+Alt+Q')
  desktop.setShortcutRecording(true)
  assert.equal(desktop.isShortcutRecording(), true)
  assert.equal(bindings.size, 0, 'global combinations reach the recorder while editing')
  previousShow()
  assert.equal(calls.length, 0, 'stale callbacks cannot execute during recording')
  desktop.setShortcutRecording(false)
  assert.equal(desktop.isShortcutRecording(), false)
  assert.equal(bindings.size, 2, 'recording completion restores registered actions')
  bindings.get('Ctrl+Alt+Q')()
  assert.equal(calls.at(-1), 'show')
  bindings.get('Ctrl+Alt+G')()
  await flush()
  assert.deepEqual(calls.slice(-3), ['mode:global', 'save', 'notify'])
  const invalid = fresh()
  invalid.general.shortcuts = { showWindow: 'Taken' }
  await assert.rejects(() => desktop.applySettings(invalid), /unavailable/)
  assert.equal(bindings.has('Ctrl+Alt+Q'), true, 'failed registration restores existing shortcuts')
  const scheduled = [...timers][0]
  assert.equal(scheduled.ms, 15 * 60_000, 'scheduler wakes for the shortest per-profile interval')
  scheduled.fn()
  await flush()
  assert.equal(calls.filter(call => call === 'reload').length, 1, 'all background profile updates apply through one hot reload')
  assert.equal(calls.filter(call => call === 'restart').length, 0, 'background updates preserve the running process')
  assert.ok(!calls.includes('update:local'))
  assert.ok(!calls.includes('update:disabled'), 'disabled subscriptions are skipped')
  assert.ok(!calls.includes('update:recent'), 'subscriptions are not fetched before their interval elapses')
  await desktop.dispose()
  assert.equal(bindings.size, 0)
  assert.equal(timers.size, 0)
  await desktop.initialize()
  assert.equal(bindings.size, 2, 'resuming after cancelled elevation restores shortcuts')
  assert.equal(timers.size, 1, 'resuming after cancelled elevation restores profile updates')
  config.general.shortcuts = { showWindow: 'Ctrl+Alt+Q', sysProxy: 'Ctrl+Alt+P', tun: 'Ctrl+Alt+T', ruleMode: 'Ctrl+Alt+R', globalMode: 'Ctrl+Alt+G', directMode: 'Ctrl+Alt+D' }
  await desktop.applySettings(config)
  assert.equal(bindings.size, 6, 'every recorder action has a global registration')
  for (const [key, mode] of [['Ctrl+Alt+R', 'rule'], ['Ctrl+Alt+D', 'direct']]) {
    bindings.get(key)()
    await flush()
    assert.equal(config.kernel.mode, mode)
    assert.ok(calls.includes('mode:' + mode))
  }
  bindings.get('Ctrl+Alt+P')()
  await flush()
  assert.equal(config.sysProxy.enable, true)
  bindings.get('Ctrl+Alt+T')()
  await flush()
  assert.equal(config.kernel.tun.enable, true)
  assert.equal(config.sysProxy.enable, false, 'TUN shortcut disables the conflicting system proxy')
  await desktop.dispose()
  config.general.autoUpdateProfiles = false
  config.general.updateProfilesOnStart = true
  config.general.profileStartupMaxAgeHours = 24
  calls.length = 0
  const startupDesktop = new DesktopService(...desktopArgs, {})
  await startupDesktop.initialize()
  await flush()
  assert.ok(calls.includes('update:active'), 'stale subscriptions update at startup even when periodic updates are off')
  assert.ok(!calls.includes('update:recent'), 'fresh subscriptions are skipped at startup')
  assert.ok(!calls.includes('update:disabled'))
  assert.equal(calls.filter(call => call === 'reload').length, 1, 'startup updates apply to the active core once')
  await startupDesktop.dispose()
  assert.equal(timers.size, 0)

  // Latency checks leave an idle diagnostics process behind with VPN status stopped.
  // Updated subscriptions must reach that process too, without starting a VPN.
  for (const processRunning of [true, false]) {
    calls.length = 0
    const args = [...desktopArgs]
    args[2] = {
      getStatus: () => 'stopped',
      isProcessRunning: () => processRunning,
      reloadConfig: async () => calls.push('reload'),
      start: async () => { throw new Error('Background updates must not start the VPN') }
    }
    const idleDesktop = new DesktopService(...args, {})
    await idleDesktop.updateSubscriptions(true)
    assert.ok(calls.includes('update:active'))
    assert.equal(calls.filter(call => call === 'reload').length, processRunning ? 1 : 0,
      'Refresh an existing idle process; leave a fully stopped core stopped')
    await idleDesktop.dispose()
  }
  assert.equal(timers.size, 0)
}

function verifySession() {
  let time = 10000
  const manager = new EventEmitter()
  const api = new EventEmitter()
  Object.assign(api, { startTrafficStream() {}, startLogStream() {}, stopAllStreams() {} })
  const { KernelService } = load('src/main/services/KernelService.ts', {
    '../utils/elevation': { isProcessElevated: () => false },
    '../utils/logger': { logger }
  }, { Date: class extends Date { static now() { return time } } })
  const kernel = new KernelService({ getSettings: fresh }, {}, {
    processManager: manager, apiClient: api, geoIp: {}, configBuilder: {}, trafficAccounting: {}
  })
  const messages = []
  kernel.setBroadcaster((channel, data) => messages.push({ channel, data }))
  const entry = { type: 'info', payload: 'Ready', time: '12:00:00' }
  manager.emit('log', entry)
  api.emit('log', entry)
  assert.deepEqual(messages.map(message => message.channel), ['event:log'], 'process logs use the preload channel without duplicating API logs')
  assert.equal(kernel.getSessionStartedAt(), null)
  manager.emit('state-change', 'running')
  assert.equal(kernel.getSessionStartedAt(), 10000)
  manager.emit('state-change', 'stopped')
  assert.equal(kernel.getSessionStartedAt(), null)
  time = 20000
  manager.emit('state-change', 'running')
  assert.equal(kernel.getSessionStartedAt(), 20000)
  const { formatDuration } = load('src/renderer/src/lib/format.ts')
  assert.equal(formatDuration(3661000), '01:01:01')
  assert.equal(formatDuration(25 * 3600000), '25:00:00')
  assert.equal(formatDuration(-100), '00:00:00')
}

async function verifyMigration() {
  const { SettingService } = load('src/main/services/SettingService.ts', {
    fs: { promises: { readFile: async () => JSON.stringify({ general: { language: 'en' }, kernel: { tun: { enable: true, stack: 'mixed' } } }), writeFile: async () => {} } },
    '../utils/paths': { getAppPaths: () => ({ settingsFilePath: 'fixture-settings.json' }) }, '../utils/logger': { logger }
  })
  const settings = new SettingService()
  await settings.initialize()
  assert.equal(settings.getSettings().general.language, 'en')
  assert.equal(settings.getSettings().general.connectionInterval, 2000)
  assert.equal(settings.getSettings().kernel.tun.enable, true)
  assert.deepEqual(settings.getSettings().kernel.tun.dnsHijack, ['any:53'])
  await settings.updateSettings({ kernel: { tun: { options: { mtu: 1450 } } } })
  assert.equal(settings.getSettings().kernel.tun.stack, 'mixed', 'partial TUN updates preserve existing fields')
  assert.equal(settings.getSettings().kernel.tun.options.mtu, 1450)
  await assert.rejects(settings.updateSettings({ kernel: { options: { port: 99999 } } }))
  assert.equal(settings.getSettings().kernel.tun.options.mtu, 1450, 'rejected settings do not replace the valid config')
  const snapshot = settings.getSettings()
  snapshot.kernel.tun.stack = 'system'
  assert.equal(settings.getSettings().kernel.tun.stack, 'mixed', 'callers cannot mutate saved settings through a returned snapshot')
  const pack = { id: 'custom', name: 'Custom', locale: 'de', baseLanguage: 'en', messages: { native: { quit: 'Beenden' } } }
  await settings.updateSettings({ general: { customLocalizations: [pack], customLocalization: pack.id } })
  assert.deepEqual(settings.getSettings().general.customLocalizations, [pack])
  assert.equal(settings.getSettings().general.customLocalization, pack.id)
  const { nativeMessages } = load('src/shared/localization.ts')
  assert.equal(nativeMessages(settings.getSettings().general).quit, 'Beenden')
  assert.equal(nativeMessages(settings.getSettings().general).open, 'Open home')
  await assert.rejects(settings.updateSettings({ general: { customLocalizations: [pack, pack] } }))
  await assert.rejects(settings.updateSettings({ general: { customLocalization: 'missing' } }))
  await assert.rejects(settings.updateSettings({ general: { customLocalizations: [{ ...pack, locale: '!bad' }] } }))
  assert.equal(settings.getSettings().general.autoReleaseWindow, false, 'automatic release is opt-in after migration')
  await settings.updateSettings({ general: { autoReleaseWindow: true, autoReleaseWindowMinutes: 7 } })
  assert.equal(settings.getSettings().general.autoReleaseWindowMinutes, 7)
  for (const minutes of [0, -1, 1441, 1.5, NaN]) {
    await assert.rejects(settings.updateSettings({ general: { autoReleaseWindowMinutes: minutes } }))
  }
}

function verifyWindowKeys() {
  for (const dev of [false, true]) {
    const { watchWindowShortcuts } = load('src/main/utils/window-shortcuts.ts', { '@electron-toolkit/utils': { is: { dev } } })
    let recording = false, opened = false
    const webContents = Object.assign(new EventEmitter(), {
      setIgnoreMenuShortcuts: () => {},
      isDevToolsOpened: () => opened, openDevTools: () => { opened = true }, closeDevTools: () => { opened = false }
    })
    watchWindowShortcuts({ webContents }, () => recording)
    const press = code => {
      let prevented = false
      webContents.emit('before-input-event', { preventDefault: () => { prevented = true } }, { type: 'keyDown', code, control: true, shift: true })
      return prevented
    }
    assert.equal(press('KeyR'), !dev, 'production reload guard stays active outside recording')
    assert.equal(press('Minus'), true)
    recording = true
    for (const code of ['KeyR', 'KeyI', 'Minus', 'Equal', 'F12']) assert.equal(press(code), false, 'recording receives native key combinations')
    assert.equal(opened, false, 'recording F12 does not open devtools')
  }
}

Promise.resolve().then(verifyConfiguration).then(verifyPac).then(verifyDesktop).then(verifyWindowKeys).then(verifySession).then(verifyMigration).then(() => console.log('PASS: settings validation/migration/inheritance, real Mihomo config, PAC server, startup/shortcuts/update scheduling, native key recording, session clock')).catch(err => { console.error(err); process.exitCode = 1 })
