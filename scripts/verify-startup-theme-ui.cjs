// Real sandboxed preload, with renderer JS/CSS blocked and settings IPC delayed.
// Does not load the application main process or change user settings/proxy.
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const output = path.resolve(__dirname, '../artifacts/startup-theme-ui-check')
fs.mkdirSync(output, { recursive: true })
app.setPath('userData', path.join(output, 'user-data'))
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const pending = () => new Promise(() => {})
  let traySnapshot = pending
  let trayReady
  let rendererReadyCalls = 0
  const routingCommands = []
  const proxyCommands = []
  let selectedNode = 'Server A'
  const proxies = () => ({
    Secondary: { type: 'Selector', now: 'Backup', all: ['Backup'] },
    Primary: { type: 'Selector', now: selectedNode, all: ['Server A', 'Server B'] },
    GLOBAL: { type: 'Selector', now: 'Primary', all: ['Primary', 'Secondary'] }
  })
  for (const [channel, handler] of Object.entries({
    'app:get-boot-snapshot': event => event.senderFrame.url.includes('?window=tray') ? traySnapshot() : pending(),
    'app:get-settings': pending, 'theme:get-custom-themes': pending,
    'kernel:get-status': () => 'stopped', 'kernel:get-session-started-at': () => null,
    'kernel:get-rule-warning': () => null,
    'sysproxy:get-status': () => ({ enabled: false, mode: 'manual', port: 7895 }),
    'profile:get-list': () => [], 'profile:get-active': () => null,
    'app:get-updater-status': () => ({ state: 'unsupported' }), 'app:get-whats-new': () => null,
    'window:set-titlebar-overlay': () => {}, 'app:get-app-version': () => 'test',
    'app:import-renderer-ready': () => { rendererReadyCalls++ },
    'app:tray-renderer-ready': () => trayReady(),
    'mihomo:get-proxies': proxies,
    'mihomo:select-proxy': (_, group, node) => { proxyCommands.push([group, node]); selectedNode = node },
    'app:tray-set-routing-type': (_, type) => { routingCommands.push(type) },
    'app:tray-set-routing-mode': (_, mode) => { routingCommands.push(mode) }
  })) ipcMain.handle(channel, handler)
  const errors = []
  for (const [mode, background, expected] of [['dark', '#282638', 'rgb(40, 38, 56)'], ['light', '#eef3fa', 'rgb(238, 243, 250)']]) {
    const theme = { id: `custom-${mode}`, name: 'Startup test', mode, colors: { '--background': background, '--foreground': mode === 'dark' ? '#eeeeee' : '#111111' }, titleBarOverlay: { color: '#00000000', symbolColor: '#888888' } }
    const boot = { preference: theme.id, language: 'ru', theme, backgroundColor: background }
    const webPreferences = {
      preload: path.resolve(__dirname, '../out/preload/index.js'), sandbox: true, contextIsolation: true,
      additionalArguments: [`--qzyrium-appearance=${encodeURIComponent(JSON.stringify(boot))}`]
    }
    const win = new BrowserWindow({ show: false, backgroundColor: background, webPreferences })
    win.webContents.on('preload-error', (_, file, error) => errors.push(`${file}: ${error.message}`))
    const evaluate = code => win.webContents.executeJavaScript(code)
    try {
      const url = path.resolve(__dirname, '../out/renderer/index.html')
      win.webContents.session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (details, callback) => callback({ cancel: /\.(js|css)(?:\?|$)/.test(details.url) }))
      await win.loadFile(url)
      assert.equal(await evaluate(`getComputedStyle(document.documentElement).backgroundColor`), expected, 'saved background paints without renderer scripts or stylesheets')
      assert.equal(await evaluate(`document.documentElement.dataset.theme`), theme.id)
      assert.equal(await evaluate(`document.documentElement.lang`), 'ru')
      assert.equal(await evaluate(`!!window.api.bootAppearance`), true, 'actual sandboxed preload exposes the boot theme')
      win.webContents.session.webRequest.onBeforeRequest(null)
      await win.loadFile(url)
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await evaluate(`!!document.querySelector('.app-shell')`)) break
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.equal(await evaluate(`!!document.querySelector('.app-shell')`), true)
      await new Promise(resolve => setTimeout(resolve, 300))
      assert.equal(await evaluate(`document.documentElement.dataset.theme`), theme.id, 'first React render preserves saved custom theme while settings/themes IPC are pending')
      assert.equal(await evaluate(`getComputedStyle(document.documentElement).backgroundColor`), expected)
    } finally { win.webContents.session.webRequest.onBeforeRequest(null); win.destroy() }

    let resolveSnapshot
    traySnapshot = () => new Promise(resolve => { resolveSnapshot = resolve })
    let ready = false
    trayReady = () => { ready = true }
    const transparent = process.platform !== 'win32'
    const tray = new BrowserWindow({ show: false, frame: false, thickFrame: false, transparent, resizable: false, width: 304, height: 256,
      backgroundColor: transparent ? undefined : background,
      webPreferences: { ...webPreferences, backgroundThrottling: false } })
    const trayEval = code => tray.webContents.executeJavaScript(code)
    try {
      await tray.loadFile(path.resolve(__dirname, '../out/renderer/index.html'), { query: { window: 'tray' } })
      for (let attempt = 0; !resolveSnapshot && attempt < 100; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.equal(typeof resolveSnapshot, 'function')
      assert.equal(ready, false, 'tray must wait for the initial VPN state')
      assert.equal(await trayEval('getComputedStyle(document.documentElement).backgroundColor'), 'rgba(0, 0, 0, 0)')
      const snapshot = {
        settings: { general: { theme: theme.id, language: mode === 'dark' ? 'ru' : 'en' }, kernel: { mode: mode === 'dark' ? 'global' : 'rule', tun: { enable: true } } },
        coreStatus: mode === 'dark' ? 'running' : 'stopped',
        sysProxy: { enabled: false, mode: 'manual', port: 7895 },
        activeProfile: { name: 'A long profile name for checking tray layout '.repeat(3) }
      }
      traySnapshot = () => snapshot
      resolveSnapshot(snapshot)
      for (let attempt = 0; !ready && attempt < 100; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.equal(ready, true, 'the hidden renderer signals after mounting the themed tray')
      await trayEval('document.fonts.ready.then(() => true)')
      assert.equal(await trayEval('getComputedStyle(document.querySelector("main")).backgroundColor'), expected)
      const layout = await trayEval(`(() => {
        const main = document.querySelector('main')
        const power = main.querySelector('header button')
        return {
          powerText: power.textContent.trim(),
          powerLabel: power.ariaLabel,
          hasIcon: !!power.querySelector('svg'),
          hasOverflow: main.scrollHeight > main.clientHeight || main.scrollWidth > main.clientWidth,
          fitsLabels: [...main.querySelectorAll('button span')].every(label => label.scrollWidth <= label.clientWidth),
          fitsStatus: [...main.querySelectorAll('header .truncate')].slice(1).every(label => label.scrollWidth <= label.clientWidth),
          selected: [...main.querySelectorAll('button[aria-pressed="true"]')].map(button => button.textContent.trim())
        }
      })()`)
      assert.deepEqual(layout, {
        powerText: '', powerLabel: mode === 'dark' ? 'Остановить ядро' : 'Start core', hasIcon: true,
        hasOverflow: false, fitsLabels: true, fitsStatus: true, selected: ['TUN', mode === 'dark' ? 'Глобальный' : 'Rules']
      })
      const rippleAnimation = await trayEval(`getComputedStyle(document.querySelector('.sidebar-vpn-dot'), '::after').animationName`)
      const reduceMotion = await trayEval(`matchMedia('(prefers-reduced-motion: reduce)').matches`)
      assert.equal(rippleAnimation, mode === 'dark' && !reduceMotion ? 'vpn-ripple' : 'none')
      const screenshot = await tray.webContents.capturePage()
      assert.equal(await trayEval('getComputedStyle(document.querySelector("main")).borderTopLeftRadius'), '10px')
      if (transparent) assert.equal(screenshot.toBitmap()[3], 0, 'the first corner pixel must be transparent')
      fs.writeFileSync(path.join(output, `tray-${mode}.png`), screenshot.toPNG())
      const choices = 'document.querySelectorAll("fieldset button")'
      await trayEval(`${choices}[1].click()`)
      for (let attempt = 0; await trayEval(`${choices}[3].matches(":disabled")`) && attempt < 100; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      await trayEval(`${choices}[${mode === 'dark' ? 3 : 4}].click()`)
      for (let attempt = 0; routingCommands.length < 2 && attempt < 100; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.deepEqual(routingCommands.splice(0), ['sysproxy', mode === 'dark' ? 'rule' : 'global'], 'the tray sends routing commands through the shared handlers')
      const proxy = 'document.querySelector("#tray-proxy")'
      for (let attempt = 0; await trayEval(`${proxy}.disabled`) && attempt < 100; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.equal(await trayEval(`document.querySelector('label[for="tray-proxy"]').textContent`), mode === 'dark' ? 'GLOBAL' : 'Primary')
      assert.equal(await trayEval(`${proxy}.textContent`), mode === 'dark' ? 'Primary' : 'Server A')
      if (mode === 'light') {
        const enter = 'new KeyboardEvent("keydown", { key: "Enter", bubbles: true })'
        await trayEval(`${proxy}.dispatchEvent(${enter})`)
        await trayEval(`Array.from(document.querySelectorAll('[role="option"]')).find(el => el.textContent === 'Server B').dispatchEvent(${enter})`)
        for (let attempt = 0; await trayEval(`${proxy}.textContent !== 'Server B'`) && attempt < 100; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 50))
        }
        assert.deepEqual(proxyCommands, [['Primary', 'Server B']])
        assert.equal(await trayEval(`${proxy}.textContent`), 'Server B')
      }
    } finally { tray.destroy() }
  }
  assert.deepEqual(errors, [])
  assert.ok(rendererReadyCalls >= 2, 'both rendered themes register the import listener through the real preload')
  console.log('PASS: saved light/dark palettes paint before CSS/JS, and the tray renders the initial VPN state and icon-only power control before signaling readiness')
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })
