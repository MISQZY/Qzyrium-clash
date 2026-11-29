import React, { useState, useEffect } from 'react'
import { ProxiesIcon } from '../lib/icons'

export const GroupIcon: React.FC<{ icon?: string; name: string }> = ({ icon, name }) => {
  const [hasError, setHasError] = useState(false)

  useEffect(() => {
    setHasError(false)
  }, [icon])

  if (icon && !hasError) {
    return (
      <div className="flex items-center justify-center size-10 shrink-0">
        <img
          src={icon}
          alt={name}
          className="size-10 rounded-xl object-contain"
          onError={() => setHasError(true)}
          loading="lazy"
        />
      </div>
    )
  }

  return (
    <div className="flex items-center justify-center size-10 text-primary shrink-0">
      <ProxiesIcon className="size-6 shrink-0" />
    </div>
  )
}

export const NodeIcon: React.FC<{ icon?: string; name: string }> = ({
  icon,
  name
}) => {
  const [hasError, setHasError] = useState(false)

  useEffect(() => {
    setHasError(false)
  }, [icon])

  if (icon && !hasError) {
    return (
      <img
        src={icon}
        alt={name}
        className="size-3.5 object-contain shrink-0 rounded-xs"
        onError={() => setHasError(true)}
        loading="lazy"
      />
    )
  }

  return null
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

