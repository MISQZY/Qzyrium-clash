const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const ts = require('typescript')

const calls = [], files = new Map()
let validInstallation = true
let protectedInstallation = true
const runner = 'D:\\Custom apps\\Qzyrium & clash\\resources\\files\\qzyrium-run.exe'
const runtime = { platform: 'win32', execPath: 'D:\\Custom apps\\Qzyrium & clash\\Qzyrium-clash.exe', env: { SystemRoot: 'C:\\Windows' } }
const deps = {
  './executable-security': {
    assertTrustedInstallation() { if (!protectedInstallation) throw new Error('Unsafe executable location') },
    assertTrustedExecutable() { if (!protectedInstallation) throw new Error('Unsafe executable location') }
  },
  child_process: { execFileSync(file, args, options) {
    calls.push({ file, args })
    assert.equal(options.windowsHide, true)
    if (file === runner && !validInstallation) throw new Error('application missing or mismatched')
  } },
  fs: { existsSync: () => true, unlinkSync() {}, writeFileSync: (file, content, options) => {
    if (Buffer.isBuffer(content)) {
      assert.equal(path.dirname(file), path.dirname(runner), 'task XML is created beside the installed helper')
      assert.equal(options.flag, 'wx')
    }
    files.set(file, content)
  } },
  'node:crypto': require('node:crypto'),
  path,
  electron: { app: { isPackaged: true } },
  './paths': { getAppPaths: () => ({ tasksDir: 'tasks', runnerBinaryPath: runner }) },
  './logger': { logger: { warn() {}, info() {} } },
  './system-binaries': { getSystemBinary: (name) => path.join(runtime.env.SystemRoot || 'C:\\Windows', 'System32', name) }
}
const exportsObject = {}
const code = ts.transpileModule(fs.readFileSync('src/main/utils/elevate-task.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true }
}).outputText
new Function('exports', 'require', 'process', code)(exportsObject, name => deps[name], runtime)
assert.equal(exportsObject.createElevateTaskSync(), true)
assert.ok(calls.some(call => call.args.includes('Qzyrium-clash-run') && call.args.includes('/delete')), 'legacy privileged task is removed')
assert.deepEqual(calls.find(call => call.file === runner).args, ['--check-install', runtime.execPath])
const xml = [...files.values()].find(Buffer.isBuffer).toString('utf16le')
assert.ok(xml.includes('Qzyrium &amp; clash'), 'paths are escaped as XML')
assert.ok(xml.includes('resources\\files\\qzyrium-run.exe'), 'task runs the installed binary')
assert.ok(!xml.includes('tasks\\qzyrium-run.exe'), 'task never executes a userData binary')
validInstallation = false
calls.length = 0
assert.equal(exportsObject.createElevateTaskSync(), false)
assert.ok(!calls.some(call => call.args.includes('/create')), 'invalid installations cannot register tasks')
assert.equal(exportsObject.tryRunElevateTask(['--inspect=9229', '--admin-restart=123', 'clash-meta://install-config?url=a%20b', 'bad\nargument']), true)
assert.equal(files.get(path.join('tasks', 'param.txt')), '--admin-restart=123\nclash://install-config?url=a%20b')
protectedInstallation = false
calls.length = 0
assert.equal(exportsObject.createElevateTaskSync(), false)
assert.equal(exportsObject.tryRunElevateTask([]), false)
assert.equal(exportsObject.checkElevateTask(), false)
assert.equal(calls.length, 0, 'reject writable installations before executing even --check-install or a scheduled task')
protectedInstallation = true

const startupCode = ts.transpileModule(fs.readFileSync('src/main/index.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true }
}).outputText
const startupElevationCode = ts.transpileModule(fs.readFileSync('src/main/utils/startup-elevation.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true }
}).outputText
function runStartup(deps, runtime) {
  const testConsole = { info() {} }
  const startupElevation = {}
  const loadElevation = new Function('exports', 'require', 'process', 'console', startupElevationCode)
  loadElevation(startupElevation, name => deps[name] ?? deps[`./utils/${name.slice(2)}`], runtime, testConsole)
  const modules = {
    ...deps,
    '@shared/clash-url': require('./fixtures/typescript.cjs').loadTypeScript('src/shared/clash-url.ts'),
    './utils/boot-setup': { resolveBootUserData() {}, applyBootRenderingSwitches() {}, readBootSettings() {}, registerAppProtocolClients() {} },
    './utils/startup-elevation': startupElevation
  }
  new Function('exports', 'require', 'process', 'console', startupCode)(
    {}, name => modules[name] ?? {}, runtime, testConsole)
}
for (const elevated of [true, false]) {
  for (const restarted of [true, false]) {
    let registrations = 0, launches = 0
    const startupDeps = {
      electron: { app: {
        isPackaged: true, setName() {}, getPath: () => 'fixture',
        commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => false, quit() {}
      } },
      '@electron-toolkit/utils': { electronApp: { setAppUserModelId() {} } },
      '@shared/rendering-policy': require('./fixtures/rendering.cjs'),
      'node:fs': { existsSync: () => false, readFileSync: () => '{}' }, 'node:path': path,
      './utils/elevation': { isProcessElevated: () => elevated },
      './utils/elevation-state': { readElevationState: () => false, rememberElevation() {} },
      './utils/elevate-task': {
        createElevateTaskSync: () => { registrations++; return true },
        tryRunElevateTask: () => { launches++; return false }
      }
    }
    let lockCalls = 0
    startupDeps.electron.app.requestSingleInstanceLock = () => { lockCalls++; return true }
    // Stop immediately after initialization of the single-instance lock, before
    // any services or Electron windows are created.
    const stop = new Error('startup inspected')
    startupDeps.electron.app.requestSingleInstanceLock = () => { lockCalls++; throw stop }
    const mockProcess = { platform: 'win32', argv: restarted ? ['app', '--admin-restart=123'] : ['app'], kill() { throw new Error('old process exited') } }
    assert.throws(() => runStartup(startupDeps, mockProcess), error => error === stop)
    assert.equal(lockCalls, 1)
    assert.equal(registrations, elevated ? 1 : 0, 'admin restart must register the protected task too')
    assert.equal(launches, !elevated && !restarted ? 1 : 0, 'an unelevated admin restart must not loop through tasks')
  }
}

async function verifyRememberedElevation() {
  let stored
  const stateExports = {}
  const stateDeps = {
    electron: { app: { getPath: () => 'fixture' } },
    'node:fs': { readFileSync: () => stored, mkdirSync() {} }, 'node:path': path,
    './atomicWrite': { writeFileAtomic: (_, value) => { stored = value } },
    './logger': { logger: { warn() {} } }
  }
  const stateCode = ts.transpileModule(fs.readFileSync('src/main/utils/elevation-state.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true }
  }).outputText
  new Function('exports', 'require', stateCode)(stateExports, name => stateDeps[name])
  assert.equal(stateExports.readElevationState(), false, 'first launch does not request elevation')
  stored = '{invalid'
  assert.equal(stateExports.readElevationState(), false, 'damaged state uses normal launch')
  stored = '{"enabled":"true"}'
  assert.equal(stateExports.readElevationState(), false)
  stateExports.rememberElevation()
  assert.equal(stateExports.readElevationState(), true, 'administrator mode persists independently of restart state')

  for (const scenario of [
    { remembered: false },
    { remembered: true },
    { remembered: true, declined: true },
    { remembered: true, arg: '--noadmin' },
    { remembered: true, arg: 'noadmin' },
    { remembered: true, arg: '--no-admin-task' },
    { remembered: true, arg: '--admin-restart=123' },
    { remembered: true, packaged: false },
    { remembered: true, platform: 'linux' },
    { elevated: true }
  ]) {
    let ready, prompts = 0, remembered = 0
    const stop = new Error('startup inspected')
    const deps = {
      electron: { app: {
        isPackaged: scenario.packaged !== false, setName() {}, getPath: () => 'fixture',
        commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true,
        on() {}, whenReady: () => ({ then: callback => { ready = callback } }),
        setAsDefaultProtocolClient() {}, isDefaultProtocolClient: () => true
      } },
      '@electron-toolkit/utils': { electronApp: { setAppUserModelId() {} } },
      '@shared/rendering-policy': require('./fixtures/rendering.cjs'),
      '@shared/settings-config': { normalizeSettings: () => ({ general: {} }) },
      'node:fs': { existsSync: () => false, readFileSync: () => '{}' }, 'node:path': path,
      './utils/logger': { logger: { configureSettings() {}, initialize() {}, info() {}, warn() {} } },
      './utils/elevation-state': {
        readElevationState: () => scenario.remembered === true,
        rememberElevation: () => { remembered++ }
      },
      './utils/elevate-task': { createElevateTaskSync() {}, tryRunElevateTask: () => false },
      './utils/elevation': {
        isProcessElevated: () => scenario.elevated === true,
        restartAsAdmin: async () => { prompts++; return !scenario.declined }
      },
      './utils/restart-state': { readRestartState: () => null, clearRestartState() { throw stop } }
    }
    runStartup(deps, {
      platform: scenario.platform ?? 'win32', argv: ['app', ...(scenario.arg ? [scenario.arg] : [])],
      on() {}, kill() { throw new Error('exited') }
    })
    const shouldPrompt = scenario.remembered && !scenario.arg && scenario.packaged !== false && !scenario.platform
    if (shouldPrompt && !scenario.declined) await ready()
    else await assert.rejects(ready, error => error === stop)
    assert.equal(prompts, shouldPrompt ? 1 : 0, JSON.stringify(scenario))
    assert.equal(remembered, scenario.elevated ? 1 : 0, 'only a confirmed elevated launch saves the preference')
  }
}

async function verifyPortableUac() {
  const api = {}, invocations = []
  let exited = false
  const app = {
    isPackaged: true,
    getPath: name => name === 'temp' ? 'D:\\portable-temp' : 'D:\\portable-data',
    releaseSingleInstanceLock() {}, requestSingleInstanceLock() {},
    exit() { exited = true }
  }
  const code = ts.transpileModule(fs.readFileSync('src/main/utils/elevation.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true }
  }).outputText
  const wscriptExports = {}
  const wscriptCode = ts.transpileModule(fs.readFileSync('src/main/utils/wscript-elevation.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true }
  }).outputText
  const dependencies = {
    electron: { app }, path, os,
    fs: { writeFileSync() {}, unlinkSync() {} },
    'node:fs': { writeFileSync() {}, unlinkSync() {} },
    './logger': { logger: { warn() {}, info() {}, error() {} } },
    './elevate-task': { checkElevateTask: () => false, tryRunElevateTask: () => false },
    './system-binaries': { getSystemBinary: name => path.join('C:\\Windows\\System32', name) },
    './executable-security': { assertTrustedInstallation() { throw new Error('Writable portable installation') } },
    child_process: { execFile(_file, args, options, callback) {
      invocations.push({ args, options }); callback(null)
    } },
    'node:child_process': { execFile(_file, args, options, callback) {
      invocations.push({ args, options }); callback(null)
    } },
    './wscript-elevation': wscriptExports
  }
  const elevationRuntime = {
    platform: 'win32', execPath: 'D:\\portable\\Qzyrium-clash.exe', argv: ['app.exe'], pid: 123, env: {}
  }
  new Function('exports', 'require', 'process', wscriptCode)(wscriptExports, name => dependencies[name] ?? require(name), elevationRuntime)
  new Function('exports', 'require', 'process', code)(api, name => dependencies[name] ?? require(name), elevationRuntime)
  assert.equal(await api.restartAsAdmin(), true, 'Writable portable apps may request explicit UAC consent')
  assert.equal(invocations.length, 1)
  assert.equal(exited, true)
}

if (process.platform === 'win32') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzyrium-runner-test-'))
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const helperDirectory = path.join(root, 'resources', 'files')
  fs.mkdirSync(helperDirectory, { recursive: true })
  const binary = path.join(helperDirectory, 'tests.exe')
  execFileSync(csc, ['/nologo', '/target:exe', '/main:RunnerTests', `/out:${binary}`,
    path.resolve('scripts/runner/Program.cs'), path.resolve('scripts/runner/Tests.cs')], { windowsHide: true })
  execFileSync(binary, [root], { windowsHide: true, stdio: 'pipe' })
}
verifyRememberedElevation().then(verifyPortableUac).then(() => {
  console.log('PASS: custom installation runner, remembered administrator launches, UAC fallback/cancellation and launch overrides')
}).catch(error => { console.error(error); process.exitCode = 1 })
