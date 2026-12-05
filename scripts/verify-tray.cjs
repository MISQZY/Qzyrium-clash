const { app, nativeImage } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const ts = require('typescript')

const output = path.resolve(__dirname, '../artifacts/tray-check')
fs.mkdirSync(output, { recursive: true })
app.setPath('userData', path.join(output, 'user-data'))
app.commandLine.appendSwitch('disable-features', 'WinUseBrowserSpellChecker')
app.commandLine.appendSwitch('disable-spellcheck')
app.disableHardwareAcceleration()

function load(file, dependencies = {}) {
  const exports = {}
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
  vm.runInThisContext(`(function(exports, require, __dirname) {\n${code}\n})`, { filename: file })(exports, name => {
    if (dependencies[name]) return dependencies[name]
    const target = name.startsWith('@shared/') ? path.resolve('src/shared', name.slice(8))
      : name.startsWith('.') ? path.resolve(path.dirname(file), name) : null
    if (target && /\.(json|cjs)$/.test(target)) return require(target)
    return target && fs.existsSync(target + '.ts') ? load(target + '.ts') : require(name)
  }, path.resolve(path.dirname(file)))
  return exports
}

app.whenReady().then(async () => {
  const { getVpnStatus, getRoutingType } = load('src/shared/vpn-status.ts')
  assert.equal(getVpnStatus('running', 'tun', 'rule'), 'on')
  assert.equal(getVpnStatus('running', 'off', 'rule'), 'off')
  assert.equal(getVpnStatus('running', 'sysproxy', 'direct'), 'off')
  assert.equal(getVpnStatus('stopped', 'tun', 'rule'), 'off')
  assert.equal(getVpnStatus('starting', 'tun', 'rule'), 'starting')
  assert.equal(getVpnStatus('error', 'tun', 'rule'), 'error')
  const { createTrayIcon } = load('src/main/utils/tray-icon.ts')
  const logo = nativeImage.createFromPath(path.resolve('resources/icon.png'))
  const backgrounds = new Set()
  for (const status of ['on', 'off', 'starting', 'error']) {
    const icon = createTrayIcon(logo, status)
    assert.equal(icon.isEmpty(), false)
    assert.deepEqual(icon.getSize(), { width: 16, height: 16 })
    assert.deepEqual(icon.getScaleFactors(), [1, 2, 3, 4])
    const bitmap = icon.toBitmap({ scaleFactor: 4 })
    assert.equal(bitmap[3], 0, 'rounded corners must remain transparent')
    assert.equal(bitmap[(32 * 64 + 32) * 4 + 3], 255, 'icon center must be opaque')
    backgrounds.add(bitmap.subarray((2 * 64 + 32) * 4, (2 * 64 + 32) * 4 + 3).toString('hex'))
    fs.writeFileSync(path.join(output, `${status}.png`), icon.toPNG({ scaleFactor: 4 }))
  }
  assert.equal(backgrounds.size, 4, 'all four states need different backgrounds')
  assert.equal(createTrayIcon(nativeImage.createEmpty(), 'off').isEmpty(), false)

  let currentTray, core = 'stopped', proxy = false
  let cursor = { x: 1712, y: 1060 }
  const trayProcess = { platform: 'win32' }
  const settings = { general: { language: 'en' }, kernel: { mode: 'rule', tun: { enable: false } } }
  class FixtureTray {
    constructor(image) { this.image = image; currentTray = this }
    setImage(image) { this.image = image }
    setToolTip(text) { this.tooltip = text }
    setContextMenu(menu) { this.menu = menu }
    on(event, handler) { this.listeners = this.listeners || new Map(); this.listeners.set(event, handler) }
    destroy() { this.destroyed = true }
  }
  const { TrayService } = load('src/main/services/TrayService.ts', {
    'node:process': trayProcess,
    electron: { app: { getAppPath: () => process.cwd() }, nativeImage, Tray: FixtureTray,
      screen: { getCursorScreenPoint: () => cursor }, Menu: { buildFromTemplate: menu => menu } },
    '@shared/vpn-status': { getVpnStatus, getRoutingType }, '../utils/tray-icon': { createTrayIcon },
    '@shared/locales/en.json': require('../src/shared/locales/en.json'), '@shared/locales/ru.json': require('../src/shared/locales/ru.json')
  })
  let coreOnly = false
  const windowService = { isCoreOnlyMode: () => coreOnly, setCoreOnlyMode: value => { coreOnly = value; service.updateContextMenu() }, show: () => { coreOnly = false; service.updateContextMenu() } }
  const service = new TrayService(windowService, { getStatus: () => core }, { getStatus: () => ({ enabled: proxy }), setSysProxy: async enabled => { proxy = enabled } }, { getSettings: () => settings }, { setSystemProxy: async enabled => { proxy = enabled }, setTunEnabled: async enabled => { settings.kernel.tun.enable = enabled } })
  await service.initialize()
  assert.ok(currentTray.listeners?.has('click'), 'Tray click listener must be registered')
  assert.ok(currentTray.listeners?.has('double-click'), 'Tray double-click listener must be registered')
  assert.match(currentTray.tooltip, /VPN off \(stopped\)/i)
  currentTray.menu.find(item => item.label === 'Core only').click()
  assert.equal(currentTray.menu.find(item => item.label === 'Core only').checked, true)
  currentTray.menu.find(item => item.label === 'Core only').click()
  assert.equal(currentTray.menu.find(item => item.label === 'Core only').checked, false)
  assert.match(currentTray.tooltip, /VPN off/)
  const off = currentTray.image
  core = 'running'
  service.updateContextMenu()
  assert.equal(currentTray.image, off, 'running core without capture must show VPN off')
  const routingTypeMenu = currentTray.menu.find(item => item.label?.startsWith('Routing type'))
  assert.ok(routingTypeMenu, 'Routing type menu item must exist')
  assert.equal(routingTypeMenu.submenu.length, 3, 'Must have 3 routing type options')
  await routingTypeMenu.submenu.find(item => item.label?.startsWith('System proxy')).click()
  service.updateTraffic({ up: 1024, down: 2048 })
  assert.match(currentTray.tooltip, /VPN on \(running\)/i)
  assert.match(currentTray.tooltip, /↓ 2.0 KB \(2.0 KB\/s\) {3}↑ 1.0 KB \(1.0 KB\/s\)/)
  assert.notEqual(currentTray.image, off)
  // Verify switching to TUN via tray routing type menu
  await routingTypeMenu.submenu.find(item => item.label === 'TUN').click()
  assert.equal(settings.kernel.tun.enable, true, 'TUN must be enabled')
  // Verify switching to Disabled via tray routing type menu
  await routingTypeMenu.submenu.find(item => item.label === 'Disabled').click()
  assert.equal(settings.kernel.tun.enable, false, 'TUN must be disabled')
  assert.equal(proxy, false, 'Proxy must be disabled')
  // Re-enable proxy for remaining assertions
  await routingTypeMenu.submenu.find(item => item.label?.startsWith('System proxy')).click()
  settings.kernel.mode = 'direct'
  service.updateContextMenu()
  assert.equal(currentTray.image, off, 'direct mode must show VPN off')
  settings.kernel.mode = 'global'
  proxy = false
  settings.kernel.tun.enable = true
  service.updateContextMenu()
  assert.match(currentTray.tooltip, /VPN on/)
  core = 'stopped'
  service.updateContextMenu()
  assert.equal(currentTray.image, off)
  core = 'error'
  service.updateContextMenu()
  assert.match(currentTray.tooltip, /Error/)
  await service.dispose()
  assert.equal(currentTray.destroyed, true)

  // Verify Routing Mode and Selectors in tray context menu
  let selectedProxy = { group: '', proxy: '' }
  const proxiesData = {
    Alpha: { name: 'Alpha', type: 'Selector', now: 'Node 1', all: ['Node 1'] },
    PROXY: { name: 'PROXY', type: 'Selector', now: 'Node 1', all: ['Node 1', 'Node 2'] },
    Zulu: { name: 'Zulu', type: 'Selector', now: 'Node 1', all: ['Node 1'] },
    Extra: { name: 'Extra', type: 'Selector', now: 'Node 1', all: ['Node 1'] },
    Hidden: { name: 'Hidden', type: 'Selector', hidden: true, all: ['Node 1'] },
    GLOBAL: { name: 'GLOBAL', type: 'Selector', now: 'PROXY', all: ['PROXY', 'Zulu', 'Hidden', 'Alpha', 'DIRECT'] }
  }
  const testKernel = {
    getStatus: () => core,
    getProxies: async () => proxiesData,
    selectProxy: async (g, p) => { selectedProxy = { group: g, proxy: p }; proxiesData[g].now = p },
    patchConfigs: async () => {},
    reloadConfig: async () => {}
  }
  const testSettings = {
    general: { language: 'ru' },
    kernel: { mode: 'rule', tun: { enable: false } }
  }
  const testSettingService = {
    getSettings: () => testSettings,
    updateSettings: async (patch) => {
      if (patch.kernel) testSettings.kernel = { ...testSettings.kernel, ...patch.kernel }
      return testSettings
    }
  }
  const testWinService = {
    isCoreOnlyMode: () => false,
    setCoreOnlyMode: () => {},
    broadcast: () => {},
    show: () => {},
    setQuitting: () => {}
  }
  const fullService = new TrayService(testWinService, testKernel, { getStatus: () => ({ enabled: false }), setSysProxy: async () => {} }, testSettingService, { setRoutingMode: async mode => { await testKernel.patchConfigs({ mode }); await testSettingService.updateSettings({ kernel: { ...testSettingService.getSettings().kernel, mode } }) } })
  await fullService.initialize()

  // When stopped: no selectors or proxy groups in tray menu
  core = 'stopped'
  fullService.updateContextMenu()
  assert.equal(currentTray.menu.some(item => item.label === 'Селекторы'), false, 'Selectors item must not exist')
  assert.equal(currentTray.menu.some(item => item.label?.startsWith('PROXY')), false, 'Proxy groups must not exist when stopped')

  // When running:
  core = 'running'
  await fullService.refreshProxies()
  fullService.updateContextMenu()
  const trayGroupNames = () => currentTray.menu
    .filter(item => item.submenu && Object.keys(proxiesData).some(name => item.label?.startsWith(`${name}:`)))
    .map(item => item.label.split(':')[0])
  assert.deepEqual(trayGroupNames(), ['PROXY', 'Zulu', 'Alpha', 'Extra'], 'Tray must follow provider order, hide hidden groups and append groups missing from GLOBAL in API order')

  const providerOrder = proxiesData.GLOBAL.all
  proxiesData.GLOBAL.all = []
  fullService.updateContextMenu()
  assert.deepEqual(trayGroupNames(), ['Alpha', 'PROXY', 'Zulu', 'Extra'], 'Tray must fall back to API order without configured group order')
  proxiesData.GLOBAL.all = providerOrder
  fullService.updateContextMenu()

  // Verify Routing mode menu
  const modeItem = currentTray.menu.find(item => item.label?.startsWith('Режим маршрутизации'))
  assert.ok(modeItem, 'Routing mode menu item must exist')
  assert.equal(modeItem.submenu.length, 3, 'Must have 3 mode options')
  const ruleOption = modeItem.submenu.find(i => i.label === 'По правилам')
  assert.equal(ruleOption.checked, true, 'Rule mode must be checked')

  // Verify no "Селекторы" item exists
  assert.equal(currentTray.menu.some(item => item.label === 'Селекторы'), false, 'Selectors item must not exist')

  // Verify proxy groups appear directly in tray context menu as subgroups
  const proxyGroup = currentTray.menu.find(item => item.label?.startsWith('PROXY'))
  assert.ok(proxyGroup, 'PROXY group must be present directly in tray menu')
  assert.ok(Array.isArray(proxyGroup.submenu), 'PROXY group must have submenu')
  const node2Option = proxyGroup.submenu.find(item => item.label === 'Node 2')
  assert.ok(node2Option, 'Node 2 option must exist in PROXY group')
  assert.equal(node2Option.checked, false, 'Node 2 must initially not be checked')
  await node2Option.click()
  assert.deepEqual(selectedProxy, { group: 'PROXY', proxy: 'Node 2' }, 'Proxy node selection must be sent to kernel')

  fullService.updateContextMenu()
  const updatedGroup = currentTray.menu.find(item => item.label?.startsWith('PROXY'))
  assert.equal(updatedGroup.submenu.find(item => item.label === 'Node 2').checked, true, 'Node 2 must now be checked')

  // Click Global mode and verify inner group selection in GLOBAL group
  const globalOption = modeItem.submenu.find(i => i.label === 'Глобальный')
  await globalOption.click()
  assert.equal(testSettings.kernel.mode, 'global', 'Mode must switch to global')
  fullService.updateContextMenu()
  assert.deepEqual(trayGroupNames(), ['GLOBAL', 'PROXY', 'Zulu', 'Alpha', 'Extra'], 'Global mode must keep GLOBAL first and retain provider order')
  const globalGroup = currentTray.menu.find(item => item.label?.startsWith('GLOBAL'))
  assert.ok(globalGroup, 'GLOBAL group must be present in global mode')
  const innerProxyOption = globalGroup.submenu.find(item => item.label === 'PROXY')
  assert.ok(innerProxyOption, 'Inner group PROXY must exist in GLOBAL group')
  assert.equal(innerProxyOption.checked, true, 'Inner group PROXY must be checked')
  await fullService.dispose()

  // Verify Profiles menu when ProfileService is provided
  const testProfiles = [
    { id: 'sub-1', name: 'Profile One' },
    { id: 'sub-2', name: 'Profile Two' }
  ]
  let activeProfileId = 'sub-1'
  const mockProfileService = {
    getProfiles: () => testProfiles,
    getActiveProfile: () => testProfiles.find(p => p.id === activeProfileId),
    setActiveProfile: async id => { activeProfileId = id }
  }
  const profileTrayService = new TrayService(
    testWinService,
    testKernel,
    { getStatus: () => ({ enabled: false }), setSysProxy: async () => {} },
    testSettingService,
    { setRoutingMode: async () => {} },
    mockProfileService
  )
  await profileTrayService.initialize()
  profileTrayService.updateContextMenu()
  const profilesMenu = currentTray.menu.find(item => item.label?.startsWith('Профили'))
  assert.ok(profilesMenu, 'Profiles menu item must exist')
  assert.equal(profilesMenu.submenu.length, 2, 'Must have 2 profile options')
  assert.equal(profilesMenu.submenu.find(i => i.label === 'Profile One').checked, true)
  assert.equal(profilesMenu.submenu.find(i => i.label === 'Profile Two').checked, false)
  await profilesMenu.submenu.find(i => i.label === 'Profile Two').click()
  assert.equal(activeProfileId, 'sub-2', 'Selecting profile in tray must update active profile')
  profileTrayService.updateContextMenu()
  const updatedProfilesMenu = currentTray.menu.find(item => item.label?.startsWith('Профили'))
  assert.equal(updatedProfilesMenu.submenu.find(i => i.label === 'Profile Two').checked, true)
  profileTrayService.updateTraffic({ up: 512, down: 1024 })
  assert.match(currentTray.tooltip, /↓ 1,0 КБ \(1,0 КБ\/с\) {3}↑ 512 Б \(512 Б\/с\)/)
  // Verify menu structure order
  assert.equal(currentTray.menu[0].label, 'Открыть приложение', 'First item must be Open window')
  assert.equal(currentTray.menu[1].label, 'Отключить', 'Second item must be Connect/Disconnect')
  assert.equal(currentTray.menu[2].type, 'separator', 'Separator before profiles')
  assert.ok(currentTray.menu[3].label?.startsWith('Профили'), 'Profiles section')
  assert.equal(currentTray.menu[4].type, 'separator', 'Separator before routing type')
  assert.ok(currentTray.menu[5].label?.startsWith('Тип маршрутизации'), 'Routing type above routing mode and selectors')
  assert.equal(currentTray.menu[6].type, 'separator', 'Separator before routing mode')
  assert.ok(currentTray.menu[7].label?.startsWith('Режим маршрутизации'), 'Routing mode above selectors')
  assert.equal(currentTray.menu[8].type, 'separator', 'Separator before selectors')
  assert.ok(currentTray.menu[9].label?.startsWith('GLOBAL'), 'Selectors section starts below routing mode')
  const coreOnlyIdx = currentTray.menu.findIndex(i => i.label === 'Только ядро')
  const restartIdx = currentTray.menu.findIndex(i => i.label === 'Перезапустить ядро')
  const quitIdx = currentTray.menu.findIndex(i => i.label === 'Выйти')
  assert.ok(coreOnlyIdx > 9, 'Core only comes after selectors')
  assert.equal(currentTray.menu[coreOnlyIdx - 1].type, 'separator', 'Separator before Core only & restart')
  assert.equal(restartIdx, coreOnlyIdx + 1, 'Core only and restart kernel in the same section')
  assert.equal(currentTray.menu[restartIdx + 1].type, 'separator', 'Separator before quit')
  assert.equal(quitIdx, restartIdx + 2, 'Quit in its own section at bottom')

  await profileTrayService.dispose()

  // Verify tray hover popup positioning and trayHoverMode switching
  const { computeTrayPopupPosition } = load('src/main/utils/tray-popup-position.ts')
  const workArea = { x: 0, y: 0, width: 1920, height: 1032 }
  const popupSize = { width: 300, height: 288 }
  assert.deepEqual(
    computeTrayPopupPosition({ x: 1700, y: 1040, width: 24, height: 40 }, popupSize, workArea),
    { x: 1562, y: 736 },
    'Bottom taskbar places popup above tray icon'
  )
  assert.deepEqual(
    computeTrayPopupPosition({ x: 1900, y: 1040, width: 24, height: 40 }, popupSize, workArea),
    { x: 1612, y: 736 },
    'Popup clamps within right edge of workArea'
  )
  assert.deepEqual(
    computeTrayPopupPosition({ x: 1700, y: 0, width: 24, height: 40 }, popupSize, { x: 0, y: 48, width: 1920, height: 1032 }),
    { x: 1562, y: 56 },
    'Top taskbar places popup below top workArea edge'
  )
  const overflowIcon = { x: 1870, y: 990, width: 24, height: 24 }
  const overflowPopup = computeTrayPopupPosition(overflowIcon, popupSize, workArea)
  assert.ok(overflowPopup.y + popupSize.height < overflowIcon.y, 'the popup must not cover an icon inside the notification overflow')

  let hoverShownBounds = null
  let hoverShowCount = 0
  let hoverHiddenCount = 0
  const hoverSettings = { general: { language: 'en', trayHoverMode: 'window' }, kernel: { mode: 'rule', tun: { enable: false } } }
  const hoverWindowService = {
    isCoreOnlyMode: () => false,
    setCoreOnlyMode: () => {},
    show: () => {},
    showTrayWindow: (bounds) => { hoverShownBounds = bounds; hoverShowCount++ },
    hideTrayWindow: () => { hoverHiddenCount += 1 },
    getTrayWindow: () => ({ isDestroyed: () => false, isVisible: () => false })
  }
  const hoverTrayService = new TrayService(
    hoverWindowService,
    { getStatus: () => 'running' },
    { getStatus: () => ({ enabled: false }) },
    { getSettings: () => hoverSettings },
    { setRoutingMode: async () => {} }
  )
  await hoverTrayService.initialize()
  currentTray.getBounds = () => ({ x: 1700, y: 1040, width: 24, height: 40 })
  assert.equal(currentTray.tooltip, '', 'Tooltip must be empty when trayHoverMode is window')
  assert.ok(currentTray.listeners?.has('mouse-enter'), 'Tray mouse-enter listener must be registered')
  currentTray.listeners.get('mouse-enter')()
  assert.deepEqual(hoverShownBounds, { x: 1700, y: 1040, width: 24, height: 40 })
  currentTray.listeners.get('mouse-enter')()
  assert.equal(hoverShowCount, 1, 'repeat enter notifications must not open another popup')
  currentTray.listeners.get('right-click')()
  currentTray.listeners.get('mouse-enter')()
  assert.equal(hoverShowCount, 1, 'dismissed popup must stay closed until the pointer leaves')
  cursor = { x: 1500, y: 950 }
  await new Promise(resolve => setTimeout(resolve, 230))
  currentTray.listeners.get('mouse-enter')()
  assert.equal(hoverShowCount, 1, 'a late enter notification outside the tray icon must be ignored')
  cursor = { x: 1712, y: 1060 }
  currentTray.listeners.get('mouse-enter')()
  assert.equal(hoverShowCount, 2, 'a new hover can open the popup')
  const hideCount = hoverHiddenCount
  hoverSettings.general.trayHoverMode = 'tooltip'
  hoverTrayService.updateContextMenu()
  assert.ok(hoverHiddenCount > hideCount, 'Switching to tooltip mode must hide tray popup window')
  assert.match(currentTray.tooltip, /VPN off \(running\)/i, 'Switching to tooltip mode must restore tooltip text')
  await hoverTrayService.dispose()

  trayProcess.platform = 'linux'
  hoverSettings.general.trayHoverMode = 'window'
  await hoverTrayService.initialize()
  assert.match(currentTray.tooltip, /VPN off \(running\)/i, 'Linux keeps tooltip text even with a saved window preference')
  currentTray.listeners.get('mouse-enter')()
  assert.equal(hoverShowCount, 2, 'Linux never requests a hover window')
  await hoverTrayService.dispose()

  class FixtureWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      const { x, y, width, height } = options
      this.bounds = { x, y, width, height }
      this.webContents = {
        setWindowOpenHandler() {},
        setBackgroundThrottling: value => { this.backgroundThrottling = value }
      }
      this.visible = false
      this.showCount = 0
    }
    getBounds() { return this.bounds }
    isDestroyed() { return false }
    isVisible() { return this.visible }
    setBounds(bounds) { this.bounds = bounds; this.emit('resize') }
    setAlwaysOnTop(flag, level) { this.topmost = flag && level }
    moveTop() { this.raiseCount = (this.raiseCount ?? 0) + 1 }
    setShape(shape) { this.shape = shape }
    showInactive() { this.visible = true; this.showCount++ }
    hide() { this.visible = false }
    destroy() { this.emit('closed') }
    async loadFile() {}
  }
  const smallWorkArea = { x: -250, y: 0, width: 250, height: 210 }
  const { WindowService } = load('src/main/services/WindowService.ts', {
    electron: { app: { isPackaged: true }, BrowserWindow: FixtureWindow, nativeTheme: { shouldUseDarkColors: true },
      screen: { getDisplayMatching: bounds => ({ workArea: bounds.x < 0 ? smallWorkArea : workArea }) } },
    '../utils/window-scale': { watchWindowScale() {} },
    '../utils/window-security': { attachWindowSecurityGuards() {} }
  })
  const windowHost = new WindowService({ getSettings: () => ({ general: { theme: 'dark', language: 'en' } }) })
  await windowHost.showTrayWindow(hoverShownBounds)
  const popup = windowHost.getTrayWindow()
  assert.equal(popup.options.thickFrame, false, 'Windows must display the fixed-size panel without a frame animation')
  assert.equal(popup.options.transparent, process.platform !== 'win32', 'Windows uses a shaped opaque surface')
  if (process.platform === 'win32' || process.platform === 'linux') {
    const { width, height } = popup.bounds
    const inside = (x, y) => popup.shape.some(rect => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height)
    for (const [x, y] of [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]]) {
      assert.equal(inside(x, y), false, 'all four corners are excluded from the native shape before show')
    }
    assert.equal(inside(width / 2, 0), true, 'the top edge keeps its border')
    assert.equal(inside(0, height / 2), true, 'the side edge keeps its border')
  }
  assert.ok(Number.isInteger(popup.options.x) && Number.isInteger(popup.options.y), 'Set the location before creating the native surface')
  popup.emit('ready-to-show')
  assert.equal(popup.isVisible(), false, 'The native readiness event can precede themed content')
  windowHost.hideTrayWindow()
  windowHost.trayRendererReady(popup.webContents)
  assert.equal(popup.isVisible(), false, 'A cancelled hover cannot show a late frame')
  assert.equal(popup.backgroundThrottling, true, 'the hidden popup is throttled')
  await windowHost.showTrayWindow(hoverShownBounds)
  assert.equal(popup.isVisible(), true)
  assert.equal(popup.topmost, 'pop-up-menu', 'the popup uses the popup-menu level on reveal')
  assert.equal(popup.backgroundThrottling, false, 'the visible popup paints without throttling')
  windowHost.trayRendererReady(popup.webContents)
  await windowHost.showTrayWindow(hoverShownBounds)
  assert.equal(popup.showCount, 1, 'repeat renderer and hover notifications do not repeat the native show')
  assert.equal(popup.raiseCount, 2, 'show requests raise the existing popup')
  popup.emit('blur')
  assert.equal(popup.isVisible(), true, 'A delayed native blur must not close a new hover')
  const originalBounds = popup.getBounds()
  windowHost.hideTrayWindow()
  await windowHost.showTrayWindow({ x: -24, y: 210, width: 24, height: 24 })
  assert.deepEqual(popup.getBounds(), { x: -242, y: 8, width: 234, height: 194 })
  if (popup.shape) assert.equal(Math.max(...popup.shape.map(row => row.y + row.height)), 194)
  windowHost.hideTrayWindow()
  await windowHost.showTrayWindow(hoverShownBounds)
  assert.deepEqual(popup.getBounds(), originalBounds, 'reopening restores the size for the target monitor')
  windowHost.destroyTrayWindow()

  console.log('PASS: VPN state, rounded transparent corners, four colors, DPI scales and live tray updates')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
