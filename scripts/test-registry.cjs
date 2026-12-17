const path = require('node:path')

const functional = ['test-runner', 'release-config', 'profile-activation', 'subscription-traffic', 'ipc', 'subscriptions', 'subscription-converter', 'remnawave', 'updates', 'startup', 'elevation', 'executable-security', 'i18n',
  'kernel-lifecycle', 'kernel-failures', 'core-management', 'core-release-fetch', 'providers', 'core-inheritance', 'linux-routing', 'linux-proxy', 'profile-loading', 'profile-import', 'data-loading', 'connections', 'copy-feedback', 'process-icons', 'offline-proxies', 'proxy-latency', 'settings', 'themes',
  'globe', 'globe-layout', 'globe-projection', 'recovery', 'system-proxy', 'network-watchdog', 'linux-proxy-watchdog', 'resources', 'traffic', 'diff-editor', 'rule-recovery', 'logs', 'log-batching', 'window-behavior', 'backup', 'diagnostics', 'service-checks', 'display-mode']
const ui = ['ipc-ui', 'subscriptions-ui', 'subscription-traffic-ui', 'core-management-ui', 'config-preview-ui', 'ui', 'virtual-lists-ui', 'rules-ui', 'display-ui', 'globe-ui', 'theme-contrast-ui',
  'editors-ui', 'rule-editor-isolation-ui', 'stream-isolation-ui', 'profile-info-ui', 'shortcuts-ui', 'startup-theme-ui', 'offline-proxies-ui', 'proxy-order-ui',
  'localization-ui', 'updater-ui', 'tray', 'rule-recovery-ui', 'admin-ui', 'workspace-ui', 'globe-glow-ui', 'onboarding-ui', 'process-model', 'native-window-ui', 'service-checks-ui']

const checkWeights = Object.freeze({
  ui: 50,
  'native-window-ui': 22,
  'display-ui': 20,
  'theme-contrast-ui': 20,
  'config-preview-ui': 15,
  'linux-proxy-watchdog': 14,
  'onboarding-ui': 13,
  'localization-ui': 12,
  'virtual-lists-ui': 11,
  updates: 10,
  'profile-info-ui': 9,
  'kernel-failures': 8,
  recovery: 7,
  'rule-recovery-ui': 7,
  'service-checks-ui': 7,
  'rule-recovery': 6,
  'rules-ui': 6
})

const check = (id, suite, runtime, args = []) => Object.freeze({
  id, suite, runtime, file: path.join(__dirname, `verify-${id}.cjs`), args: Object.freeze(args),
  weight: checkWeights[id] ?? 3,
  requireSuccessMessage: runtime === 'node' && ['functional', 'build'].includes(suite),
  timeoutMs: runtime === 'electron' ? 300_000 : 90_000
})
const checks = Object.freeze([
  ...functional.map(id => check(id, 'functional', 'node')),
  ...ui.map(id => check(id, 'ui', 'electron')),
  Object.freeze({ ...check('process-model', 'ui', 'electron', ['--low-memory']), id: 'process-model-low-memory' }),
  Object.freeze({ ...check('process-model', 'ui', 'electron', ['--isolate-gpu']), id: 'process-model-isolated-gpu' }),
  Object.freeze({ ...check('process-model', 'ui', 'electron', ['--isolate-gpu', '--low-memory']), id: 'process-model-isolated-gpu-low-memory' }),
  ...[[], ['--silent']].map(args => Object.freeze({
    id: args.length ? 'packaged-silent' : 'packaged-normal', suite: 'packaged-ui', runtime: 'node',
    file: path.join(__dirname, 'check-packaged-ui.cjs'), args: Object.freeze(args), timeoutMs: 180_000
  })),
  ...[[], ['--silent'], ['--portable'], ['--portable', '--silent'], ['--installer-payload']].map(args => Object.freeze({
    id: `runtime-${args.includes('--portable') ? 'portable' : args.includes('--installer-payload') ? 'installer' : 'unpacked'}-${args.includes('--silent') ? 'silent' : 'normal'}`,
    suite: 'packaged-runtime', runtime: 'node', file: path.join(__dirname, 'check-packaged-ui.cjs'),
    args: Object.freeze(['--lifecycle-only', ...args]), timeoutMs: 180_000
  })),
  Object.freeze({ id: 'resize-stress', suite: 'resize-ui', runtime: 'node',
    file: path.join(__dirname, 'check-packaged-ui.cjs'), args: Object.freeze(['--resize-stress', '--stress-ms=120000']), timeoutMs: 300_000 }),
  check('bundle', 'build', 'node'),
  ...['version', 'resources', 'assets'].map(stage => Object.freeze({
    ...check('release', 'release', 'node', [stage]), id: `release-${stage}`
  }))
])

function getChecks(suite) {
  const selected = checks.filter(check => check.suite === suite)
  if (!selected.length) throw new Error(`Unknown test suite: ${suite}`)
  return selected
}

module.exports = { checks, getChecks }
