import { useCallback, useEffect, useRef, useState } from 'react'

// Keep the caller's dialog data mounted until Radix finishes the exit animation.
export function useDialogClose(onClose: () => void, open = true) {
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open && closing) {
      closingRef.current = false
      setClosing(false)
    }
  }, [open, closing])

  // Fallback in case Radix does not emit onCloseAutoFocus (e.g., window lost focus mid-close).
  useEffect(() => {
    if (!closing) return
    const timer = window.setTimeout(() => {
      if (!closingRef.current) return
      closingRef.current = false
      setClosing(false)
      onCloseRef.current()
    }, 500)
    return () => window.clearTimeout(timer)
  }, [closing])

  const onOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen) {
      closingRef.current = true
      setClosing(true)
    }
  }, [])

  const onCloseAutoFocus = useCallback(() => {
    if (!closingRef.current) return
    closingRef.current = false
    setClosing(false)
    onCloseRef.current()
  }, [])

  return { open: open && !closing, onOpenChange, onCloseAutoFocus }
}
