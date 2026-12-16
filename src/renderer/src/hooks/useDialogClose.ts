import { useCallback, useEffect, useRef, useState } from 'react'

// Keep the caller's dialog data mounted until Radix finishes the exit animation.
export function useDialogClose(onClose: () => void, open = true) {
  const [closing, setClosing] = useState(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open && closing) setClosing(false)
  }, [open, closing])

  // Fallback in case Radix does not emit onCloseAutoFocus (e.g., window lost focus mid-close).
  useEffect(() => {
    if (!closing) return
    const timer = window.setTimeout(() => {
      setClosing(false)
      onCloseRef.current()
    }, 500)
    return () => window.clearTimeout(timer)
  }, [closing])

  const onOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen) setClosing(true)
  }, [])

  const onCloseAutoFocus = useCallback(() => {
    setClosing((wasClosing) => {
      if (!wasClosing) return false
      onCloseRef.current()
      return false
    })
  }, [])

  return { open: open && !closing, onOpenChange, onCloseAutoFocus }
}
