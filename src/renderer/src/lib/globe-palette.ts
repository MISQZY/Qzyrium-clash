let cachedCanvas: HTMLCanvasElement | null = null
let cachedCtx: CanvasRenderingContext2D | null = null
const colorCache = new Map<string, [number, number, number]>()

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (cachedCtx) return cachedCtx
  if (typeof document === 'undefined') return null
  cachedCanvas = document.createElement('canvas')
  cachedCanvas.width = 1
  cachedCanvas.height = 1
  cachedCtx = cachedCanvas.getContext('2d', { willReadFrequently: true })
  return cachedCtx
}

export function readGlobeColor(cssVar: string, fallback: [number, number, number]): [number, number, number] {
  if (typeof document === 'undefined') return fallback
  try {
    const val = getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim()
    if (!val) return fallback
    const cacheKey = `${cssVar}:${val}`
    const hit = colorCache.get(cacheKey)
    if (hit) return hit

    const directMatch = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(val)
    if (directMatch) {
      const res: [number, number, number] = [
        Number((parseInt(directMatch[1], 10) / 255).toFixed(3)),
        Number((parseInt(directMatch[2], 10) / 255).toFixed(3)),
        Number((parseInt(directMatch[3], 10) / 255).toFixed(3))
      ]
      colorCache.set(cacheKey, res)
      return res
    }

    const probe = document.createElement('span')
    probe.style.color = `var(${cssVar})`
    probe.style.display = 'none'
    document.documentElement.append(probe)
    const resolved = getComputedStyle(probe).color
    probe.remove()
    const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(resolved)
    if (match) {
      const res: [number, number, number] = [
        Number((parseInt(match[1], 10) / 255).toFixed(3)),
        Number((parseInt(match[2], 10) / 255).toFixed(3)),
        Number((parseInt(match[3], 10) / 255).toFixed(3))
      ]
      colorCache.set(cacheKey, res)
      return res
    }
    const ctx = getMeasureContext()
    if (!ctx) return fallback
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#000000'
    ctx.fillStyle = resolved
    ctx.fillRect(0, 0, 1, 1)
    const data = ctx.getImageData(0, 0, 1, 1).data
    const res: [number, number, number] = [
      Number((data[0] / 255).toFixed(3)),
      Number((data[1] / 255).toFixed(3)),
      Number((data[2] / 255).toFixed(3))
    ]
    colorCache.set(cacheKey, res)
    return res
  } catch {
    return fallback
  }
}

export const DORMANT_COLOR_DARK: [number, number, number] = [0.72, 0.74, 0.78]
export const DORMANT_COLOR_LIGHT: [number, number, number] = [0.30, 0.34, 0.37]
const labelWidthCache = new Map<string, number>()

export function measureGlobeLabel(text: string, family: string): number {
  const ctx = getMeasureContext()
  if (!ctx) return text.length * 9
  const key = `${family}\0${text}`
  const cached = labelWidthCache.get(key)
  if (cached !== undefined) return cached
  ctx.font = `700 10px ${family}`
  const width = ctx.measureText(text).width + text.length * 0.2
  if (labelWidthCache.size >= 500) labelWidthCache.clear()
  labelWidthCache.set(key, width)
  return width
}
