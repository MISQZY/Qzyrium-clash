import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from './components/ErrorBoundary'
import './index.css'

const KEYBOARD_NAV_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

function setKeyboardNav(active: boolean): void {
  if (active) {
    document.documentElement.dataset.keyboardNav = 'true'
  } else {
    delete document.documentElement.dataset.keyboardNav
  }
}

export function renderRoot(content: ReactNode): void {
  window.addEventListener('keydown', (event) => {
    if (KEYBOARD_NAV_KEYS.has(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
      setKeyboardNav(true)
    }
  }, true)
  window.addEventListener('pointerdown', () => setKeyboardNav(false), true)
  window.addEventListener('blur', () => setKeyboardNav(false))

  createRoot(document.getElementById('root') as HTMLElement).render(
    <StrictMode>
      <ErrorBoundary name="Root">{content}</ErrorBoundary>
    </StrictMode>
  )
}
