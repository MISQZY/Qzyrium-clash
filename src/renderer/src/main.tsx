import React, { Suspense, lazy } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import './index.css'

const TrayPopup = lazy(() => import('./components/TrayPopup').then(module => ({ default: module.TrayPopup })))
const isTrayPopup = new URLSearchParams(window.location.search).get('window') === 'tray'

const KEYBOARD_NAV_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

function setKeyboardNav(active: boolean): void {
  if (active) {
    document.documentElement.dataset.keyboardNav = 'true'
  } else {
    delete document.documentElement.dataset.keyboardNav
  }
}

window.addEventListener('keydown', (event) => {
  if (KEYBOARD_NAV_KEYS.has(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
    setKeyboardNav(true)
  }
}, true)
window.addEventListener('pointerdown', () => setKeyboardNav(false), true)
window.addEventListener('blur', () => setKeyboardNav(false))

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary name="Root">
      {isTrayPopup ? (
        <Suspense fallback={null}>
          <TrayPopup />
        </Suspense>
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </React.StrictMode>
)
