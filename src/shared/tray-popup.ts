export const TRAY_POPUP_SIZE = { width: 304, height: 276 }
export const TRAY_POPUP_RADIUS = 10

export function supportsTrayHoverWindow(platform?: string): boolean {
  return platform === 'win32' || platform === 'darwin'
}
