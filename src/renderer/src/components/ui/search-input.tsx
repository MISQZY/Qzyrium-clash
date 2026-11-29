import * as React from 'react'
import { Search, X } from 'lucide-react'
import { cn } from '@renderer/lib/utils'
import { useTranslations } from '../../i18n'
import { Input, type InputProps } from './input'

export interface SearchInputProps extends Omit<InputProps, 'value' | 'onChange'> {
  value: string
  onValueChange: (value: string) => void
  inputClassName?: string
  clearLabel?: string
}

const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(
  ({ value, onValueChange, className, inputClassName, clearLabel, type = 'text', ...props }, ref) => {
    const common = useTranslations('common')
    const resolvedClearLabel = clearLabel ?? common('clear')

    return (
      <div className={cn('relative min-w-0', className)}>
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
        <Input
          ref={ref}
          type={type}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          className={cn('pl-9 pr-8 h-8 text-xs', inputClassName)}
          {...props}
        />
        {value && (
          <button
            type="button"
            onClick={() => onValueChange('')}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5 rounded transition-colors cursor-pointer"
            aria-label={resolvedClearLabel}
            title={resolvedClearLabel}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    )
  }
)
SearchInput.displayName = 'SearchInput'

export { SearchInput }
