const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { getChecks } = require('./test-registry.cjs')

const root = path.resolve(__dirname, '..')

function stopProcessTree(child) {
  if (!child.pid) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    killer.once('error', () => child.kill())
    killer.once('exit', code => { if (code !== 0) child.kill() })
  } else {
    try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
  }
}

function executeCheck(check, directory, { liveOutput = true, bufferOutput = false } = {}) {
  if (!['node', 'electron'].includes(check.runtime)) throw new Error(`Unknown test runtime: ${check.runtime}`)
  const executable = check.executable ?? (check.runtime === 'node' ? process.execPath : require('electron'))
  return new Promise(resolve => {
    const started = Date.now()
    const logPath = path.join(directory, `${check.id}.log`)
    const log = fs.createWriteStream(logPath)
    const child = spawn(executable, [check.file, ...check.args], {
      cwd: root, windowsHide: check.runtime !== 'electron', detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe']
    })
    let timedOut = false, settled = false, successMessage = false, outputTail = ''
    const buffered = []
    const timer = setTimeout(() => { timedOut = true; stopProcessTree(child) }, check.timeoutMs)
    const finish = (exitCode, signal, error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!error && exitCode === 0 && check.requireSuccessMessage && !successMessage) {
        error = new Error('Check exited without reporting successful completion')
      }
      const result = {
        id: check.id, status: timedOut ? 'timeout' : error ? 'error' : exitCode === 0 ? 'passed' : 'failed',
        exitCode, signal, durationMs: Date.now() - started, logPath,
        ...(error ? { error: error.message } : {})
      }
      log.end(() => {
        if (liveOutput && bufferOutput && buffered.length) {
          for (const [stream, chunk] of buffered) stream.write(chunk)
        }
        resolve(result)
      })
    }
    for (const [stream, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      stream.on('data', data => {
        log.write(data)
        if (stream === child.stdout) {
          const chunk = outputTail + data.toString()
          successMessage ||= /^(?:PASS(?: [^:\r\n]+)?:|SKIP:|Rule recovery verified)/m.test(chunk)
          outputTail = chunk.slice(-256)
        }
        if (liveOutput) {
          if (bufferOutput) buffered.push([output, data])
          else output.write(data)
        }
      })
    }
    child.once('error', error => finish(null, null, error))
    child.once('close', (code, signal) => finish(code, signal))
  })
}

function selectShard(checks, shard) {
  if (!shard) return checks
  const match = /^(\d+)\/(\d+)$/.exec(shard)
  if (!match) throw new Error(`Invalid shard specification: ${shard} (expected I/N)`)
  const index = Number(match[1])
  const total = Number(match[2])
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`Invalid shard range: ${shard}`)
  }
  const loads = Array(total).fill(0)
  const buckets = Array.from({ length: total }, () => [])
  const ranked = checks.map((item, order) => ({ item, order, weight: item.weight ?? 1 }))
    .sort((a, b) => b.weight - a.weight || a.order - b.order)
  for (const entry of ranked) {
    let target = 0
    for (let i = 1; i < total; i++) {
      if (loads[i] < loads[target]) target = i
    }
    buckets[target].push(entry)
    loads[target] += entry.weight
  }
  return buckets[index - 1].sort((a, b) => a.order - b.order).map(entry => entry.item)
}

function filterChecks(checks, { shard, skip = [] } = {}) {
  const skipped = new Set(skip)
  const active = skipped.size ? checks.filter(item => !skipped.has(item.id)) : checks
  return selectShard(active, shard)
}

async function runChecks(suite, checks, options = {}) {
  const concurrency = Math.max(1, Math.min(checks.length || 1, Number(options.concurrency) || 1))
  const directory = path.resolve(options.outputDir ?? path.join(root, 'artifacts/test-results', suite))
  fs.mkdirSync(directory, { recursive: true })
  const reportPath = path.join(directory, 'report.json')
  const slots = new Array(checks.length)
  const report = { suite, startedAt: new Date().toISOString(), total: checks.length, passed: 0, failed: 0, results: [] }
  const save = () => {
    report.results = slots.filter(Boolean)
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
  }
  save()
  const order = checks.map((check, index) => ({ check, index }))
  if (concurrency > 1) {
    order.sort((a, b) => (b.check.weight ?? 1) - (a.check.weight ?? 1) || a.index - b.index)
  }
  let nextCursor = 0
  let completed = 0
  const runOne = async () => {
    while (nextCursor < order.length) {
      const { check, index } = order[nextCursor++]
      if (options.liveOutput !== false && concurrency === 1) {
        console.log(`\n[${index + 1}/${checks.length}] ${check.id}`)
      }
      let result
      try {
        result = await executeCheck(check, directory, { ...options, bufferOutput: concurrency > 1 })
      } catch (error) {
        result = { id: check.id, status: 'error', exitCode: null, error: error.message }
      }
      slots[index] = result
      completed++
      if (result.status === 'passed') report.passed++
      else report.failed++
      save()
      if (options.liveOutput !== false) {
        const prefix = concurrency > 1 ? `[${completed}/${checks.length}] ` : ''
        console.log(`${prefix}${result.status.toUpperCase()}: ${check.id} (${(result.durationMs / 1000).toFixed(1)}s)`)
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, runOne))
  report.finishedAt = new Date().toISOString()
  save()
  if (options.liveOutput !== false) console.log(`\n${suite}: ${report.passed}/${report.total} passed, ${report.failed} failed. Report: ${reportPath}`)
  return report
}

function parseCliArgs(argv) {
  const suites = []
  let concurrency = 1
  let shard = null
  const skip = []
  for (const arg of argv) {
    if (arg.startsWith('--concurrency=')) {
      const value = Number(arg.slice('--concurrency='.length))
      if (!Number.isInteger(value) || value < 1 || value > 16) throw new Error(`Invalid concurrency: ${arg}`)
      concurrency = value
    } else if (arg.startsWith('--shard=')) {
      shard = arg.slice('--shard='.length)
    } else if (arg.startsWith('--skip=')) {
      for (const id of arg.slice('--skip='.length).split(',').map(s => s.trim()).filter(Boolean)) skip.push(id)
    } else {
      suites.push(arg)
    }
  }
  return { suites, concurrency, shard, skip }
}

function runSuite(suite, options = {}) {
  const selected = filterChecks(getChecks(suite), options)
  return runChecks(suite, selected, options)
}

module.exports = { runChecks, runSuite, selectShard, filterChecks, parseCliArgs }

if (require.main === module) {
  const { suites, concurrency, shard, skip } = parseCliArgs(process.argv.slice(2))
  ;(async () => {
    let failed = false
    for (const suite of suites.length ? suites : ['functional', 'build', 'ui']) {
      const outputDir = shard ? path.join(root, 'artifacts/test-results', `${suite}-shard-${shard.replace('/', 'of')}`) : undefined
      if ((await runSuite(suite, { concurrency, shard, skip, outputDir })).failed) failed = true
    }
    process.exitCode = failed ? 1 : 0
  })().catch(error => { console.error(error); process.exitCode = 1 })
}
