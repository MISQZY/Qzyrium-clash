const assert = require('node:assert/strict')
const { loadTypeScript } = require('./fixtures/typescript.cjs')
const geometry = loadTypeScript('src/renderer/src/lib/cobe-globe.ts')

const slots = [], effects = []
let cursor = 0, dirty = false, projections = 0, preparations = 0, surface
let now = 0, nextFrame, canvasOptions
global.performance = { now: () => now }
global.requestAnimationFrame = callback => { nextFrame = callback; return 1 }
global.cancelAnimationFrame = () => { nextFrame = undefined }
global.ResizeObserver = class { observe() {} disconnect() {} }
global.MutationObserver = global.ResizeObserver
global.getComputedStyle = () => ({ getPropertyValue: () => '' })
global.document = {
  createElement: () => ({ dataset: {}, setAttribute() {} }),
  documentElement: { classList: { contains: () => false } },
  fonts: { ready: new Promise(() => {}) },
  addEventListener() {},
  removeEventListener() {}
}
global.window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} }
const host = { append() {}, replaceChildren() {} }
const scene = { clientWidth: 800, clientHeight: 600, style: { setProperty() {} } }

function frame() {
  now += 16
  const callback = nextFrame
  nextFrame = undefined
  callback?.()
}

const react = {
  useRef(initial) {
    const index = cursor++
    if (!slots[index]) {
      slots[index] = { current: initial }
      if (initial === undefined) surface = slots[index]
    }
    return slots[index]
  },
  useState(initial) {
    const index = cursor++
    slots[index] ??= { value: initial }
    return [slots[index].value, value => {
      if (typeof value === 'function') value = value(slots[index].value)
      if (!Object.is(slots[index].value, value)) { slots[index].value = value; dirty = true }
    }]
  },
  useMemo(fn, deps) {
    const index = cursor++
    if (!slots[index] || deps.some((value, i) => !Object.is(value, slots[index].deps[i]))) slots[index] = { value: fn(), deps }
    return slots[index].value
  },
  useEffect(fn, deps) {
    const index = cursor++
    if (!slots[index] || deps.some((value, i) => !Object.is(value, slots[index].deps[i]))) {
      const previous = slots[index]
      slots[index] = { deps }
      effects.push(() => { previous?.cleanup?.(); slots[index].cleanup = fn() })
    }
  }
}
const { useGlobeRenderer } = loadTypeScript('src/renderer/src/hooks/useGlobeRenderer.ts', {
  react,
  '../lib/canvas-globe': {
    __esModule: true,
    default: () => ({ update: options => { canvasOptions = options }, destroy() {} }),
    landPoints: () => new Promise(() => {})
  },
  '../lib/globe-palette': { readGlobeColor: () => [0, 0, 0] },
  '../lib/cobe-globe': {
    ...geometry,
    prepareRouteProjection: (...args) => {
      preparations++
      const project = geometry.prepareRouteProjection(...args)
      return (...args) => { projections++; return project(...args) }
    }
  }
})
function render(routes, advance = true) {
  for (let attempt = 0; attempt < 5; attempt++) {
    cursor = 0; dirty = false
    const view = useGlobeRenderer(true, routes)
    surface.current ??= new Float32Array()
    view.hostRef.current = host
    view.sceneRef.current = scene
    while (effects.length) effects.shift()()
    if (advance && attempt === 0) frame()
    if (!dirty) return view
  }
  throw Error('Unbounded hook renders')
}
const route = { id: 'node', from: [37.62, 55.75], to: [4.9, 52.37], node: 'Proxy', color: '#00ff00', country: 'NL', connecting: true }
const first = render([route])
assert.equal(projections, 1)
const statistics = render([{ ...route, delay: 42, connectionCount: 100 }])
assert.equal(projections, 1, 'latency and counters do not reproject the sphere')
assert.equal(statistics.projected[0].endpoint, first.projected[0].endpoint, 'projected coordinates are reused')
const metadata = render([{ ...route, color: '#ff0000', country: 'Netherlands', connecting: false }])
assert.equal(projections, 1, 'route styling and labels do not reproject geometry')
assert.equal(metadata.projected[0].color, '#ff0000')
assert.equal(metadata.projected[0].country, 'Netherlands')
assert.equal(metadata.projected[0].connecting, false)
assert.equal(metadata.projected[0].path, first.projected[0].path)

for (let i = 0; i < 3; i++) {
  metadata.invalidate.current()
  frame()
}
let painted = 0
metadata.routeFrame.current.paint = routes => {
  if (!routes.length) return
  const expected = geometry.projectRoutes([route], canvasOptions, metadata.viewport.current, surface.current)[0]
  assert.equal(routes[0].path, expected.path, 'SVG path uses the same camera as the canvas in this frame')
  assert.deepEqual(routes[0].endpoint, expected.endpoint)
  painted++
}
metadata.camera.current.phi += 0.6
metadata.invalidate.current()
frame()
const rotating = render([route], false)
const snapshot = rotating.projected[0].path
frame()
const next = render([route], false)
assert.equal(painted, 2, 'SVG geometry is painted on every moving canvas frame')
assert.equal(preparations, 1, 'rotation reuses the prepared geographic groups')
assert.equal(next.projected[0].path, snapshot, 'React keeps the throttled snapshot between commits')
assert.notEqual(next.routeFrame.current.routes[0].path, snapshot, 'the current SVG path advances between React commits')
for (let i = 0; i < 60 && nextFrame; i++) frame()
const settled = render([route], false)
assert.equal(settled.projected[0].path, settled.routeFrame.current.routes[0].path, 'the final snapshot catches up after rotation')
assert.equal(nextFrame, undefined, 'settled rotation stops requesting frames')
settled.routeFrame.current.paint = undefined

const beforeChange = projections
render([{ ...route, to: [13.4, 52.5] }])
assert.equal(projections, beforeChange + 1, 'changed coordinates invalidate the projection')
const removed = render([])
assert.equal(projections, beforeChange + 1, 'removing all routes clears the overlay without projecting an empty list')
assert.deepEqual(removed.projected, [])
for (const slot of slots) slot.cleanup?.()
console.log('PASS: same-frame SVG projection, throttled React snapshots, idle rendering, and geometry invalidation')
