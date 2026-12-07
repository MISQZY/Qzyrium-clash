const assert = require('node:assert/strict')
const { loadTypeScript } = require('./fixtures/typescript.cjs')
const { LogBuffer } = loadTypeScript('src/shared/log-buffer.ts')
const { LogBatcher } = loadTypeScript('src/main/utils/log-batcher.ts')
const record = (id, source = 'app') => ({ time: '2026-01-01T00:00:00Z', payload: String(id), source, type: 'info' })
;(async () => {
  const buffer = new LogBuffer(3)
  for (let n = 0; n < 20; n++) buffer.push(record(n, n % 2 ? 'app' : 'mihomo'))
  assert.deepEqual(buffer.snapshot().map(x => x.payload), ['14', '15', '16', '17', '18', '19'])
  const mihomo = buffer.sourceSnapshot('mihomo')
  assert.deepEqual(mihomo.map(x => x.payload), ['14', '16', '18'])
  buffer.push(record('20'))
  assert.equal(buffer.sourceSnapshot('mihomo'), mihomo, 'app entries keep the Mihomo snapshot stable')
  assert.deepEqual(buffer.sourceSnapshot('app').map(x => x.payload), ['17', '19', '20'])
  buffer.resize(2)
  assert.deepEqual(buffer.snapshot().map(x => x.payload), ['16', '18', '19', '20'])
  buffer.clear('app')
  assert.deepEqual(buffer.snapshot().map(x => x.payload), ['16', '18'])
  buffer.push(record('new'))
  assert.equal(buffer.snapshot().at(-1).payload, 'new')
  const byteBounded = new LogBuffer(4, 8)
  byteBounded.push(record('old'), 3)
  byteBounded.push(record('kept'), 4)
  byteBounded.resize(3)
  byteBounded.push(record('next'), 4)
  byteBounded.push(record('too big'), 9)
  byteBounded.push(record('other source', 'mihomo'), 8)
  assert.deepEqual(byteBounded.snapshot().map(entry => entry.payload), ['kept', 'next', 'other source'])
  let cleanCalls = 0
  const logHelpers = loadTypeScript('src/shared/logs.ts')
  const { createLogPresenter } = loadTypeScript('src/renderer/src/lib/log-presentation.ts', {
    '@shared/logs': { ...logHelpers, cleanLogMessage: message => { cleanCalls++; return logHelpers.cleanLogMessage(message) } }
  })
  const present = createLogPresenter()
  const presentationBuffer = new LogBuffer(2)
  presentationBuffer.push(record('first'))
  presentationBuffer.push(record('second'))
  const retained = presentationBuffer.snapshot().map(present)
  assert.equal(cleanCalls, retained.length)
  presentationBuffer.push(record('another'))
  const updated = presentationBuffer.snapshot().map(present)
  assert.equal(cleanCalls, retained.length + 1, 'only newly appended records are cleaned on the next snapshot')
  assert.equal(updated[0], retained[1], 'retained records preserve presentation identity after ring eviction')
  assert.equal(updated[0].id, retained[1].id, 'row keys survive ring eviction')
  const duplicate = present(record('another'))
  assert.notEqual(duplicate.id, updated.at(-1).id, 'identical log messages remain distinct rows')
  const sensitive = present({ ...record('sensitive'), payload: '\u001b[31mhttps://example.com/private?token=secret\u001b[0m' })
  assert.equal(sensitive.message.includes('secret'), false, 'cached display and search text retain redaction')
  assert.equal(sensitive.searchText, sensitive.message.toLocaleLowerCase())

  for (const [payload, expected, spacedPayload = payload] of [
    ['[TCP] 127.0.0.1:5000(Browser App, uid=42) --> example.com:443 match RuleSet(Work Sites) using VPN[ EU-2]', {
      source: '127.0.0.1:5000(Browser App, uid=42)', destination: 'example.com:443', rule: 'RuleSet(Work Sites)',
      proxy: 'VPN', node: '[ EU-2]'
    }, '[TCP] 127.0.0.1:5000(Browser App, uid=42) --> example.com:443 match RuleSet(Work Sites) using VPN [ EU-2]'],
    ['[TCP] 127.0.0.1:5000 --> example.com:443 using VPN [EU-2]', {
      source: '127.0.0.1:5000', destination: 'example.com:443', proxy: 'VPN ', node: '[EU-2]'
    }],
    ['[UDP] [::1]:5000 --> [2001:db8::1]:53 using DIRECT', {
      source: '[::1]:5000', destination: '[2001:db8::1]:53', proxy: 'DIRECT'
    }],
    ['[TCP] mihomo --> example.com:443 doesn\'t match any rule using DIRECT', {
      source: 'mihomo', destination: 'example.com:443', proxy: 'DIRECT'
    }],
    ['[TCP] dial Work Proxy (match Match/) 127.0.0.1:5000(Browser App) --> example.com:443 error: timeout', {
      source: '127.0.0.1:5000(Browser App)', destination: 'example.com:443', rule: 'Match/'
    }],
    ['[TCP] dial DIRECT [::1]:5000 --> example.com:443 error: timeout', {
      source: '[::1]:5000', destination: 'example.com:443'
    }]
  ]) {
    const item = present({ ...record('connection', 'mihomo'), payload })
    const highlighted = {}
    for (const { kind, text } of item.parts) {
      if (!kind) continue
      assert.doesNotMatch(text, /[()[\]]/, `brackets in ${kind} use the default text color`)
      highlighted[kind] = (highlighted[kind] ?? '') + text
    }
    assert.deepEqual(highlighted, Object.fromEntries(Object.entries({ ...expected, arrow: '\u2192' })
      .map(([kind, text]) => [kind, text.replace(/[()[\]]/g, '')])))
    assert.equal(item.parts.map(part => part.text).join(''), spacedPayload.replace('-->', '\u2192'))
    assert.equal(item.message, payload)
    assert.equal(item.searchText, payload.toLocaleLowerCase())
    assert.equal(present({ ...record('app'), payload }).parts, undefined)
  }
  assert.equal(present(record('[TCP] dial setup failed', 'mihomo')).parts, undefined)

  const batches = []
  const batcher = new LogBatcher(batch => batches.push(batch))
  for (let n = 0; n < 20000; n++) batcher.push(record(n))
  assert.equal(batches.length, 0, 'bursts do not send one IPC message per line')
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(batches.length, 1)
  assert.equal(batches[0].length, 500, 'queue is bounded per source')
  assert.equal(batches[0][0].payload, '19500')
  assert.equal(batches[0].at(-1).payload, '19999')
  batcher.push(record('old window'))
  batcher.clear()
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(batches.length, 1, 'disposed windows leave no delayed deliveries')
  batcher.push({ ...record('oversized'), payload: 'x'.repeat(3 * 1024 * 1024) })
  batcher.flush()
  assert.equal(batches.length, 1, 'oversized IPC records cannot grow the queue')
  batcher.push(record('next window'))
  batcher.flush()
  assert.equal(batches.at(-1)[0].payload, 'next window')
  const beforePause = batches.length
  batcher.push(record('before hide'))
  batcher.setPaused(true)
  batcher.push(record('while hidden', 'mihomo'))
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(batches.length, beforePause, 'hidden windows defer log IPC')
  batcher.setPaused(false)
  assert.deepEqual(batches.at(-1).map(entry => entry.payload), ['before hide', 'while hidden'])
  console.log('PASS: per-source ring history, resizing, chronological batches, bounded bursts and lifecycle cancellation')
})().catch(error => { console.error(error); process.exitCode = 1 })
