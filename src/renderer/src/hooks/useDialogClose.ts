import { useCallback, useState } from 'react'

// Keep the caller's dialog data mounted until Radix finishes the exit animation.
export function useDialogClose(onClose: () => void, open = true) {
  const [closing, setClosing] = useState(false)
  const onOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen) setClosing(true)
  }, [])

  const onCloseAutoFocus = () => {
    if (!closing) return
    setClosing(false)
    onClose()
  }

  return { open: open && !closing, onOpenChange, onCloseAutoFocus }
}
