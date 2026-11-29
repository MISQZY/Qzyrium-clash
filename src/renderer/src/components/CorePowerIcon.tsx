import { LoaderCircle, Power } from 'lucide-react'

export function CorePowerIcon({ pending, className }: { pending: boolean; className: string }) {
  return pending
    ? <LoaderCircle aria-hidden="true" className={`${className} motion-safe:animate-spin`} />
    : <Power aria-hidden="true" className={className} strokeWidth={1.8} />
}
