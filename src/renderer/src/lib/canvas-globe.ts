import landMask from '../assets/globe-land.png'

interface GlobeOptions {
  width: number; height: number; phi: number; theta: number; scale: number
  offset: [number, number]; baseColor: [number, number, number]; mapBrightness: number; dark: number
}

// The tiny land mask is from COBE (MIT); see assets/globe-land.LICENSE.
// Keep the same spherical camera, but draw only when it changes, without a WebGL context.
let points: Promise<Float32Array> | undefined
export function landPoints(): Promise<Float32Array> {
  return points ??= new Promise((resolve, reject) => {
    const image = new Image()
    image.onerror = () => {
      points = undefined
      reject(new Error('Globe map unavailable'))
    }
    image.onload = () => {
      const map = document.createElement('canvas')
      map.width = image.width; map.height = image.height
      const context = map.getContext('2d', { willReadFrequently: true })!
      context.drawImage(image, 0, 0)
      const pixels = context.getImageData(0, 0, map.width, map.height).data
      const samples: number[] = []
      const count = 8000, goldenAngle = Math.PI * (3 - Math.sqrt(5))
      for (let i = 0; i < count; i++) {
        const y = 1 - 2 * (i + 0.5) / count
        const latitude = Math.asin(y), longitude = i * goldenAngle % (Math.PI * 2)
        const u = Math.floor(longitude / (Math.PI * 2) * map.width)
        const v = Math.min(map.height - 1, Math.floor((0.5 - latitude / Math.PI) * map.height))
        if (pixels[(v * map.width + u) * 4] < 128) continue
        const ring = Math.sqrt(1 - y * y)
        samples.push(-Math.cos(longitude) * ring, y, Math.sin(longitude) * ring)
      }
      resolve(new Float32Array(samples))
      map.width = map.height = 0
    }
    image.src = landMask
  })
}

export interface Globe { update: (patch: Partial<GlobeOptions>) => void; destroy: () => void }

export default function createGlobe(canvas: HTMLCanvasElement, initial: GlobeOptions): Globe {
  // This canvas only draws. CPU readback backing would require uploading a new
  // large bitmap during every resize frame, instead of keeping drawing on GPU.
  const context = canvas.getContext('2d', { alpha: true })
  if (!context) throw new Error('Canvas unavailable')
  let options = initial, data: Float32Array | undefined, disposed = false
  let lastLeft = NaN, lastTop = NaN, lastCropSize = -1, lastClipPath = ''
  let lastR = -1, lastG = -1, lastB = -1, cachedRgb = '0,0,0'
  canvas.style.position = 'absolute'
  const draw = () => {
    if (disposed) return
    const { width, height, phi, theta, scale, offset, baseColor, mapBrightness } = options
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const radius = height * 0.4 * scale
    const cx = width / 2 + offset[0] * scale / 2, cy = height / 2 + offset[1] * scale / 2
    // Allocate only the visible disk, not a viewport-sized transparent texture.
    // Keep projection coordinates unchanged so routes and hit testing still align.
    const cropSize = Math.max(1, Math.ceil(radius * 2 + 2))
    const left = Math.floor(cx - radius - 1)
    const top = Math.floor(cy - radius - 1)
    const cropWidth = cropSize
    const cropHeight = cropSize
    // Reuse nearby backing sizes while the border is dragged. Exact pixel-sized
    // buffers otherwise churn large CPU bitmaps and uploaded textures per event.
    const bufferSize = Math.max(64, Math.ceil(cropSize * dpr / 64) * 64)
    const bufferWidth = bufferSize
    const bufferHeight = bufferSize
    if (canvas.width !== bufferWidth) canvas.width = bufferWidth
    if (canvas.height !== bufferHeight) canvas.height = bufferHeight
    if (lastLeft !== left) { lastLeft = left; canvas.style.left = `${left}px` }
    if (lastTop !== top) { lastTop = top; canvas.style.top = `${top}px` }
    if (lastCropSize !== cropSize) {
      lastCropSize = cropSize
      canvas.style.width = `${cropWidth}px`
      canvas.style.height = `${cropHeight}px`
    }
    const clipPath = `circle(${radius}px at ${cx - left}px ${cy - top}px)`
    if (lastClipPath !== clipPath) { lastClipPath = clipPath; canvas.style.clipPath = clipPath }
    // The CSS box retains the exact crop and spherical projection coordinates.
    const scaleFactor = bufferSize / cropSize
    context.setTransform(scaleFactor, 0, 0, scaleFactor, -left * scaleFactor, -top * scaleFactor)
    context.clearRect(left, top, cropWidth, cropHeight)
    const r = Math.round(baseColor[0] * 255)
    const g = Math.round(baseColor[1] * 255)
    const b = Math.round(baseColor[2] * 255)
    if (r !== lastR || g !== lastG || b !== lastB) {
      lastR = r; lastG = g; lastB = b
      cachedRgb = `${r},${g},${b}`
    }
    // Keep the oceans transparent over the uniform CSS surface.
    if (!data) return
    const sp = Math.sin(phi), cp = Math.cos(phi)
    const st = Math.sin(theta), ct = Math.cos(theta)
    const spst = sp * st, cpst = cp * st
    const spct = sp * ct, cpct = cp * ct
    const twoPi = Math.PI * 2
    const dot = Math.max(0.65, radius / 160)
    // Uniform opacity avoids concentric dark bands across the visible hemisphere.
    context.beginPath()
    context.fillStyle = `rgba(${cachedRgb},${Math.min(1, 0.58 * mapBrightness / 1.8)})`
    for (let i = 0; i < data.length; i += 3) {
      const x = data[i], y = data[i + 1], z = data[i + 2]
      const depth = -spct * x + st * y + cpct * z
      if (depth < 0) continue
      const px = cx + (cp * x + sp * z) * radius
      const py = cy - (spst * x + ct * y - cpst * z) * radius
      context.moveTo(px + dot, py)
      context.arc(px, py, dot, 0, twoPi)
    }
    context.fill()
  }
  void landPoints().then(value => { if (!disposed) { data = value; draw() } }).catch(() => {})
  return {
    update(patch) { options = { ...options, ...patch }; draw() },
    destroy() { disposed = true; data = undefined; canvas.width = canvas.height = 0 }
  }
}
