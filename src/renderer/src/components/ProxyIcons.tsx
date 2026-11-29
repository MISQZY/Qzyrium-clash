import { ProxiesIcon } from '../lib/icons'
import { AsyncIcon } from './AsyncIcon'

export function GroupIcon({ icon, name }: { icon?: string; name: string }) {
  return <AsyncIcon src={icon} alt={name} lazy className="size-10 rounded-xl text-primary"
    fallback={<ProxiesIcon className="size-6 shrink-0" />} />
}

export function NodeIcon({ icon, name }: { icon?: string; name: string }) {
  if (!icon) return null
  return <AsyncIcon src={icon} alt={name} lazy className="size-3.5 rounded-xs text-muted-foreground"
    fallback={<ProxiesIcon className="size-3.5" />} />
}

export const getGroupTypeStyle = (type?: string): { label: string; className: string } => {
  const raw = (type || '').toLowerCase().replace(/[-_]/g, '')
  if (raw === 'urltest') {
    return {
      label: 'AUTO',
      className: 'text-muted-foreground'
    }
  }
  if (raw === 'selector' || raw === 'select') {
    return {
      label: 'SELECTOR',
      className: 'text-muted-foreground'
    }
  }
  if (raw === 'fallback') {
    return {
      label: 'FALLBACK',
      className: 'text-muted-foreground'
    }
  }
  if (raw === 'loadbalance') {
    return {
      label: 'LOAD-BALANCE',
      className: 'text-muted-foreground'
    }
  }
  if (raw === 'relay') {
    return {
      label: 'RELAY',
      className: 'text-muted-foreground'
    }
  }
  return {
    label: (type || 'GROUP').toUpperCase(),
    className: 'text-muted-foreground'
  }
}

