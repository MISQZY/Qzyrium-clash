const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { checks, getChecks } = require('./test-registry.cjs')
const { runChecks, selectShard, filterChecks, parseCliArgs } = require('./test-runner.cjs')

async function verify() {
  assert.equal(new Set(checks.map(check => check.id)).size, checks.length, 'check IDs are unique')
  for (const check of checks) {
    assert.ok(fs.existsSync(check.file), `missing test: ${check.id}`)
    assert.ok(['node', 'electron'].includes(check.runtime))
    assert.ok(check.timeoutMs > 0)
  }
  const aggregators = new Set(['verify-functional.cjs', 'verify-ui-suite.cjs'])
  const registered = new Set(checks.map(check => path.basename(check.file)))
  for (const file of fs.readdirSync(__dirname).filter(file => /^verify-.*\.cjs$/.test(file))) {
    assert.ok(registered.has(file) || aggregators.has(file), `${file} must belong to a suite`)
  }
  assert.throws(() => getChecks('unknown'), /Unknown test suite/)
  assert.equal(getChecks('ui').filter(check => check.runtime !== 'electron').length, 0)
  const output = path.resolve(__dirname, '../artifacts/test-runner-check')
  fs.mkdirSync(output, { recursive: true })
  const directory = fs.mkdtempSync(path.join(output, 'run-'))
  const marker = path.join(directory, 'continued.txt')
  const fixture = (id, source, timeoutMs = 10_000) => {
    const file = path.join(directory, `${id}.cjs`)
    fs.writeFileSync(file, source)
    return { id, file, runtime: 'node', args: [], timeoutMs, requireSuccessMessage: true }
  }
  const cases = [
    fixture('pass', "console.log('PASS fixture: first passed')"),
    fixture('incomplete', 'async function check() { await new Promise(() => {}); console.log("PASS: unreachable") } check()'),
    fixture('fail', "console.error('intentional failure'); process.exit(23)"),
    fixture('timeout', 'setInterval(() => {}, 1000)', 500),
    { id: 'missing', file: path.join(directory, 'missing.cjs'), runtime: 'node',
      executable: path.join(directory, 'missing-runtime.exe'), args: [], timeoutMs: 1000 },
    fixture('after-failure', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'continued'); console.log('PASS: continued')`)
  ]
  const report = await runChecks('fixture', cases, { outputDir: directory, liveOutput: false })
  assert.deepEqual(report.results.map(result => result.status), ['passed', 'error', 'failed', 'timeout', 'error', 'passed'])
  assert.match(report.results[1].error, /without reporting successful completion/)
  assert.equal(report.results[2].exitCode, 23)
  assert.equal(report.passed, 2)
  assert.equal(report.failed, 4)
  assert.equal(fs.readFileSync(marker, 'utf8'), 'continued', 'execution continues after all kinds of failure')
  assert.ok(fs.readFileSync(report.results[2].logPath, 'utf8').includes('intentional failure'))
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'report.json'), 'utf8')), report)

  // Verify concurrent execution preserves deterministic result order and sharding partitions every check once
  const parallelDir = fs.mkdtempSync(path.join(output, 'parallel-'))
  const parallelCases = [
    fixture('p1', "setTimeout(() => console.log('PASS: p1'), 60)"),
    fixture('p2', "console.log('PASS: p2')"),
    fixture('p3', "setTimeout(() => console.log('PASS: p3'), 30)")
  ]
  const parallelReport = await runChecks('parallel', parallelCases, { outputDir: parallelDir, liveOutput: false, concurrency: 3 })
  assert.deepEqual(parallelReport.results.map(r => r.id), ['p1', 'p2', 'p3'], 'concurrent runs preserve check ordering')
  assert.equal(parallelReport.passed, 3)

  const uiChecks = getChecks('ui')
  const shardedIds = [1, 2, 3].flatMap(index => selectShard(uiChecks, `${index}/3`).map(c => c.id))
  assert.equal(shardedIds.length, uiChecks.length, 'shards cover every check')
  assert.equal(new Set(shardedIds).size, uiChecks.length, 'shards never duplicate a check')
  assert.equal(filterChecks(uiChecks, { skip: ['native-window-ui'] }).some(c => c.id === 'native-window-ui'), false)
  assert.deepEqual(parseCliArgs(['ui', '--concurrency=4', '--shard=2/3', '--skip=a,b']), {
    suites: ['ui'], concurrency: 4, shard: '2/3', skip: ['a', 'b']
  })
  assert.throws(() => selectShard(uiChecks, '0/3'), /Invalid shard/)
  assert.throws(() => selectShard(uiChecks, '4/3'), /Invalid shard/)
  assert.throws(() => parseCliArgs(['--concurrency=0']), /Invalid concurrency/)

  console.log('PASS: registry covers every test; runner handles concurrency, sharding, skip filters, failure/timeout/launch errors and persists complete results/logs')
}

verify().catch(error => { console.error(error); process.exitCode = 1 })
