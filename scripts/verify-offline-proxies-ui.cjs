const { app, BrowserWindow, contextBridge } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
if (process.type === 'renderer') {
  const expose = contextBridge.exposeInMainWorld.bind(contextBridge)
  contextBridge.exposeInMainWorld = (name, api) => {
    let starts = 0, reads = 0, latencyRequests = 0
    let liveCatalog = false, releaseLatency
    const latency = new Promise(resolve => { releaseLatency = resolve })
    api.kernel.getStatus = async () => 'stopped'
    api.kernel.getSessionStartedAt = async () => null
    api.kernel.start = async () => { starts++ }
    api.mihomo.getRules = async () => []
    const getProxies = api.mihomo.getProxies
    api.mihomo.getProxies = async () => {
      reads++
      const proxies = await getProxies()
      if (!liveCatalog) return proxies
      const name = 'Live catalog node'
      return {
        ...proxies,
        [name]: { name, type: 'HTTP', history: [] },
        PROXY: { ...proxies.PROXY, all: [...proxies.PROXY.all, name] }
      }
    }
    api.mihomo.testDelay = () => {
      if (latencyRequests++ === 0) {
        liveCatalog = true
        api.uiTest.emitSettingsChanged()
      }
      return latency
    }
    expose('offlineTest', { stats: () => ({ starts, reads, latencyRequests }), releaseLatency: () => releaseLatency(42) })
    expose(name, api)
  }
  require('./verify-ui.cjs')
} else {
  const assert = require('node:assert/strict')
  const output = path.resolve(__dirname, '../artifacts/offline-proxies-ui-check')
  fs.mkdirSync(output, { recursive: true })
  app.setPath('userData', path.join(output, 'user-data'))
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1040, height: 720, webPreferences: { preload: __filename, sandbox: false, contextIsolation: true, backgroundThrottling: false } })
    const evaluate = async code => {
      try { return await win.webContents.executeJavaScript(code) }
      catch (error) { throw new Error(`Failed: ${code}`, { cause: error }) }
    }
    const waitFor = async code => {
      for (let i = 0; i < 100; i++) {
        if (await evaluate(`Boolean(${code})`)) return
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      throw new Error(`Timed out: ${code}`)
    }
    try {
      await win.webContents.session.clearStorageData()
      await win.loadFile(path.resolve(__dirname, '../out/renderer/index.html'))
      await waitFor(`document.querySelector('[aria-label="Proxy groups"]')`)
      await evaluate(`document.querySelector('[aria-label="Proxy groups"]').click()`)
      await waitFor(`document.querySelectorAll('button[aria-label^="Select Node"]').length > 1`)
      assert.ok(await evaluate(`Boolean(document.querySelector('.page-viewport button[aria-label*="VPN is off"]'))`))
      const testLatency = `Array.from(document.querySelectorAll('.page-viewport button')).find(button => Array.from(button.querySelectorAll('span')).some(label => label.textContent.trim() === 'Test Latency'))`
      assert.equal(await evaluate(`${testLatency}.disabled`), false)
      await evaluate(`${testLatency}.click()`)
      await waitFor(`document.querySelector('[aria-label="Select Live catalog node"]')`)
      assert.equal(await evaluate(`${testLatency}.getAttribute('aria-busy')`), 'true', 'live catalog refresh must keep the first probe active')
      await evaluate(`window.offlineTest.releaseLatency()`)
      await waitFor(`document.querySelector('button[aria-label^="Select Node"]').textContent.includes('42 ms')`)
      assert.ok((await evaluate(`window.offlineTest.stats()`)).latencyRequests > 0)
      assert.equal(await evaluate(`window.api.kernel.getStatus()`), 'stopped')
      const target = await evaluate(`document.querySelectorAll('button[aria-label^="Select Node"]')[1].getAttribute('aria-label')`)
      await evaluate(`document.querySelectorAll('button[aria-label^="Select Node"]')[1].click()`)
      await waitFor(`Array.from(document.querySelectorAll('button[aria-label^="Select Node"]')).find(button => button.getAttribute('aria-label') === ${JSON.stringify(target)})?.getAttribute('aria-pressed') === 'true'`)
      assert.ok((await evaluate(`window.offlineTest.stats()`)).reads > 0)
      assert.equal((await evaluate(`window.offlineTest.stats()`)).starts, 0)
      assert.equal(await evaluate(`document.querySelector('[role="alert"]') !== null`), false)
      console.log('PASS: first offline latency test survives the live catalog refresh, displays the result and keeps VPN off')
    } finally { win.destroy(); app.quit() }
  }).catch(error => { console.error(error); app.exit(1) })
}
