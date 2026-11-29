import * as React from 'react'
import { Tooltip } from 'radix-ui'
import { cn } from '@renderer/lib/utils'

export interface InfoTooltipProps {
  content: React.ReactNode
  children: React.ReactElement
  side?: 'top' | 'bottom' | 'left' | 'right'
  sideOffset?: number
  delayDuration?: number
  contentClassName?: string
}

export function InfoTooltip({
  content,
  children,
  side = 'top',
  sideOffset = 6,
  delayDuration = 150,
  contentClassName
}: InfoTooltipProps) {
  return (
    <Tooltip.Provider delayDuration={delayDuration}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side={side}
            sideOffset={sideOffset}
            className={cn('sidebar-tooltip', contentClassName)}
          >
            {content}
            <Tooltip.Arrow className="fill-popover" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}
