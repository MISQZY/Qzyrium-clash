const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
function load(file, deps, runtime = process) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
  const exports = {}
  new Function('exports', 'require', 'process', code)(exports, name => name in deps ? deps[name] : require(name), runtime)
  return exports
}

async function verify() {
  let stored, deleted = 0
  const state = load('src/main/utils/restart-state.ts', {
    electron: { app: { getPath: () => 'fixture' } },
    'node:fs': { readFileSync: () => stored, unlinkSync: () => { stored = undefined; deleted++ } },
    './atomicWrite': { writeFileAtomic: (_, data) => { stored = data } }
  })
  const running = { running: true, visible: true, elevated: true }
  state.saveRestartState(running)
  assert.deepEqual(state.readRestartState(), running, 'update/admin restart restores the active session and window')
  stored = JSON.stringify({ ...running, verifiedCoreDigests: ['a'.repeat(64)], createdAt: Date.now() })
  assert.deepEqual(state.readRestartState(), running, 'legacy restart state restores only session preferences')
  state.clearRestartState()
  assert.equal(state.readRestartState(), null, 'restart state is consumed once')
  stored = JSON.stringify({ ...running, createdAt: Date.now() - 11 * 60_000 })
  assert.equal(state.readRestartState(), null, 'old state must not start a VPN on a later normal launch')
  assert.ok(deleted > 0)

  const deletedTasks = [], createdTasks = [], login = [], warnings = [], tempFiles = new Map()
  const legacyTask = '\\Qzyrium-clash-Startup-S-1-5-21-123-456-789-1000'
  const otherLegacyTask = '\\qzyrium-clash-startup-S-1-5-21-123-456-789-1001'
  let queryFails = false, deletionFails = false, registrationFails = false, queries = 0
  let elevated = true, autostartTaskExists = false
  const deps = {
    electron: { app: {
      getPath: () => 'fixture-temp',
      setLoginItemSettings: options => {
        if (registrationFails) throw new Error('registration failed')
        login.push(options.openAtLogin)
      }
    } },
    'node:fs': {
      writeFileSync: (file, content, options) => {
        assert.equal(options.flag, 'wx')
        tempFiles.set(file, content)
      },
      unlinkSync: (file) => { tempFiles.delete(file) }
    },
    './elevation': { isProcessElevated: () => elevated },
    './elevation-state': { rememberElevation() {}, clearElevationState() {} },
    './logger': { logger: { info() {}, warn(message) { warnings.push(message) } } },
    './system-binaries': { getSystemBinary: (name) => path.join(runtime.env.SystemRoot || 'C:\\Windows', 'System32', name) },
    'node:child_process': { execFile: (file, args, options, callback) => {
      assert.equal(options.windowsHide, true)
      assert.ok(options.timeout > 0, 'cleanup cannot hang startup indefinitely')
      if (require('node:path').basename(file) === 'wscript.exe') {
        assert.equal(elevated, false)
        const vbs = tempFiles.get(args[1]).toString('utf16le')
        assert.equal(vbs.charCodeAt(0), 0xfeff)
        assert.ok(vbs.includes('"runas"'))
        if (vbs.includes('/create')) {
          if (registrationFails) return callback(new Error('registration failed'), '', '')
          createdTasks.push('elevated-wscript')
          autostartTaskExists = true
        } else if (vbs.includes('/delete')) {
          deletedTasks.push('Qzyrium-clash-autostart')
          autostartTaskExists = false
        }
        return callback(null, '', '')
      }
      assert.equal(require('node:path').basename(file), 'schtasks.exe', 'only native Task Scheduler is invoked')
      if (args.includes('/query') && args.includes('/tn')) {
        return callback(autostartTaskExists ? null : new Error('not found'), '', '')
      }
      if (args.includes('/query')) {
        queries++
        const names = [legacyTask, otherLegacyTask, '\\OtherTask', '\\Qzyrium-clash-run',
          '\\Qzyrium-clash-Startup-backup', `${legacyTask}-backup`, `\\Folder${legacyTask}`]
        callback(queryFails ? new Error('query failed') : null, names.map(name => `"${name}","N/A","Готово"`).join('\r\n'), '')
      } else if (args[0] === '/create') {
        if (registrationFails) return callback(new Error('registration failed'), '', '')
        const xmlPath = args[args.indexOf('/xml') + 1]
        const xml = tempFiles.get(xmlPath).toString('utf16le')
        assert.ok(xml.includes('<RunLevel>HighestAvailable</RunLevel>'))
        assert.ok(xml.includes('<Delay>PT3S</Delay>'))
        assert.ok(xml.includes(runtime.execPath))
        createdTasks.push(args[args.indexOf('/tn') + 1])
        autostartTaskExists = true
        callback(null, '', '')
      } else {
        assert.equal(args[0], '/delete')
        deletedTasks.push(args[args.indexOf('/tn') + 1])
        if (args[args.indexOf('/tn') + 1] === 'Qzyrium-clash-autostart') autostartTaskExists = false
        callback(deletionFails ? new Error('access denied') : null, '', '')
      }
    } }
  }
  const runtime = { platform: 'win32', execPath: 'D:\\Programm\\Tools\\Qzyrium-clash\\Qzyrium-clash.exe', env: { SystemRoot: 'C:\\Windows' }, pid: 123 }
  deps['./wscript-elevation'] = load('src/main/utils/wscript-elevation.ts', deps, runtime)
  const { applyWindowsStartup, removeLegacyStartupTasks } = load('src/main/utils/windows-startup.ts', deps, runtime)
  deletedTasks.length = 0
  await applyWindowsStartup({ autoStart: true, autoStartAsAdmin: true })
  assert.equal(login.at(-1), false, 'admin autostart disables HKCU Run to avoid unelevated duplicate launch')
  assert.deepEqual(createdTasks, ['Qzyrium-clash-autostart'], 'admin autostart creates Task Scheduler logon task')
  assert.equal(tempFiles.size, 0, 'temporary task XML is cleaned up')
  assert.deepEqual(deletedTasks, [legacyTask, otherLegacyTask], 'only exact old root tasks are removed')

  deletedTasks.length = 0
  await applyWindowsStartup({ autoStart: true, autoStartAsAdmin: false })
  assert.equal(login.at(-1), true, 'non-admin autostart uses native login registration')
  assert.deepEqual(deletedTasks, ['Qzyrium-clash-autostart', legacyTask, otherLegacyTask], 'switching to non-admin removes elevated autostart task')

  elevated = false
  createdTasks.length = 0
  await applyWindowsStartup({ autoStart: true, autoStartAsAdmin: true })
  assert.deepEqual(createdTasks, ['elevated-wscript'], 'unelevated admin autostart setup elevates schtasks once')
  elevated = true

  deletionFails = true
  autostartTaskExists = false
  await applyWindowsStartup({ autoStart: false, autoStartAsAdmin: true })
  assert.equal(login.at(-1), false, 'access denied during cleanup does not block disabling startup')
  assert.ok(warnings.some(message => message.includes('access denied')))
  deletionFails = false
  deletedTasks.length = 0
  await removeLegacyStartupTasks()
  assert.deepEqual(deletedTasks, [legacyTask, otherLegacyTask], 'cleanup retries after an elevated restart')
  queryFails = true
  await applyWindowsStartup({ autoStart: true })
  assert.equal(login.at(-1), true, 'query failure does not block login registration')
  registrationFails = true
  const previousQueries = queries
  await assert.rejects(() => applyWindowsStartup({ autoStart: false }), /registration failed/)
  assert.equal(queries, previousQueries, 'failed replacement leaves legacy startup intact')
  const unsupported = load('src/main/utils/windows-startup.ts', deps, { platform: 'linux', env: {} })
  await unsupported.applyWindowsStartup({ autoStart: true })
  await unsupported.removeLegacyStartupTasks()
  assert.equal(queries, previousQueries, 'Windows migration is skipped on other platforms')

  const { WindowService } = load('src/main/services/WindowService.ts', {
    electron: {}, child_process: {}, '../utils/paths': {}, '../utils/logger': {},
    '@shared/ipc': {}, '@shared/appearance': {}, '../utils/window-scale': {},
    '@shared/tray-popup': require('./fixtures/typescript.cjs').loadTypeScript('src/shared/tray-popup.ts'),
    '../utils/tray-popup-position': require('./fixtures/typescript.cjs').loadTypeScript('src/main/utils/tray-popup-position.ts', {
      '@shared/tray-popup': require('./fixtures/typescript.cjs').loadTypeScript('src/shared/tray-popup.ts')
    }),
    '../utils/memory': { trimProcessMemory: async () => {} },
    '../utils/profile-import-queue': require('./fixtures/typescript.cjs').loadTypeScript('src/main/utils/profile-import-queue.ts'),
    '../utils/log-batcher': require('./fixtures/typescript.cjs').loadTypeScript('src/main/utils/log-batcher.ts'),
    '../utils/window-auto-release': require('./fixtures/typescript.cjs').loadTypeScript('src/main/utils/window-auto-release.ts'),
    '../utils/window-security': { attachWindowSecurityGuards() {} }
  })
  const window = new WindowService({})
  let destroyed = 0, created = 0, changes = 0
  const visible = []
  window.mainWindow = { destroy: () => destroyed++ }
  window.setVisibilityHandler(value => visible.push(value))
  window.setModeChangedHandler(() => changes++)
  window.createWindow = async () => { created++; return {} }
  window.setCoreOnlyMode(true)
  assert.equal(destroyed, 1, 'core-only destroys the renderer instead of hiding it')
  assert.equal(window.getMainWindow(), null)
  assert.equal(window.isCoreOnlyMode(), true)
  assert.deepEqual(visible, [false], 'renderer streams are paused')
  window.setCoreOnlyMode(true)
  assert.equal(destroyed, 1)
  window.setCoreOnlyMode(false)
  assert.equal(created, 1)
  assert.equal(window.isCoreOnlyMode(), false)
  assert.equal(changes, 2, 'tray refreshes on entry and exit')
  window.setCoreOnlyMode(true)
  window.show()
  assert.equal(window.isCoreOnlyMode(), false, 'opening the app leaves core-only mode')
  console.log('PASS: one-shot restart state, expiry, native startup migration, exact legacy task cleanup/retry/failures, renderer destruction and recreation')
}
verify().catch(error => { console.error(error); process.exitCode = 1 })
