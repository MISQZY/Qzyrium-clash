import type { Rectangle } from 'electron'
import { TRAY_POPUP_RADIUS, TRAY_POPUP_SIZE } from '@shared/tray-popup'

export interface PopupSize {
  width: number
  height: number
}

const POPUP_MARGIN = 8

export function getTrayPopupBounds(trayBounds: Rectangle, workArea: Rectangle): Rectangle {
  const margin = Math.max(0, Math.min(POPUP_MARGIN, Math.floor((Math.min(workArea.width, workArea.height) - 1) / 2)))
  const size = {
    width: Math.min(TRAY_POPUP_SIZE.width, workArea.width - margin * 2),
    height: Math.min(TRAY_POPUP_SIZE.height, workArea.height - margin * 2)
  }
  return { ...computeTrayPopupPosition(trayBounds, size, workArea, margin), ...size }
}

export function trayPopupShape({ width, height }: PopupSize): Rectangle[] {
  const radius = Math.min(TRAY_POPUP_RADIUS, Math.floor((Math.min(width, height) - 1) / 2))
  const shape = [{ x: 0, y: radius, width, height: height - radius * 2 }]
  for (let y = 0; y < radius; y++) {
    const dy = radius - y - 0.5
    const inset = Math.round(radius - Math.sqrt(radius * radius - dy * dy))
    const row = { x: inset, y, width: width - 2 * inset, height: 1 }
    shape.push(row, { ...row, y: height - y - 1 })
  }
  return shape
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, value))
}

/**
 * Computes screen coordinates for the tray hover popup window, keeping it
 * adjacent to the taskbar edge and clamped within the target display work area.
 */
export function computeTrayPopupPosition(
  trayBounds: Rectangle,
  popupSize: PopupSize,
  workArea: Rectangle,
  margin = POPUP_MARGIN
): { x: number; y: number } {
  const { width, height } = popupSize

  if (trayBounds.width <= 0 || trayBounds.height <= 0) {
    return {
      x: workArea.x + workArea.width - width - margin,
      y: workArea.y + workArea.height - height - margin
    }
  }

  const centeredX = Math.round(trayBounds.x + trayBounds.width / 2 - width / 2)
  const centeredY = Math.round(trayBounds.y + trayBounds.height / 2 - height / 2)
  const minX = workArea.x + margin
  const maxX = workArea.x + workArea.width - width - margin
  const minY = workArea.y + margin
  const maxY = workArea.y + workArea.height - height - margin

  // Taskbar at bottom
  if (trayBounds.y >= workArea.y + workArea.height) {
    return { x: clamp(centeredX, minX, maxX), y: maxY }
  }
  // Taskbar at top
  if (trayBounds.y + trayBounds.height <= workArea.y) {
    return { x: clamp(centeredX, minX, maxX), y: minY }
  }
  // Taskbar at left
  if (trayBounds.x + trayBounds.width <= workArea.x) {
    return { x: minX, y: clamp(centeredY, minY, maxY) }
  }
  if (trayBounds.x >= workArea.x + workArea.width) {
    return { x: maxX, y: clamp(centeredY, minY, maxY) }
  }

  // Icons in the notification overflow flyout are inside the work area.
  // Keep the popup clear of the hovered icon so it cannot intercept the pointer.
  const above = trayBounds.y - height - margin
  const below = trayBounds.y + trayBounds.height + margin
  const left = trayBounds.x - width - margin
  const right = trayBounds.x + trayBounds.width + margin
  if (above >= minY) return { x: clamp(centeredX, minX, maxX), y: above }
  if (below <= maxY) return { x: clamp(centeredX, minX, maxX), y: below }
  if (left >= minX) return { x: left, y: clamp(centeredY, minY, maxY) }
  if (right <= maxX) return { x: right, y: clamp(centeredY, minY, maxY) }
  return { x: clamp(centeredX, minX, maxX), y: clamp(above, minY, maxY) }
}
