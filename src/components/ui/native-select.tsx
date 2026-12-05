import type { ComponentProps } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from 'cn'

export function NativeSelect({ className, ...props }: ComponentProps<'select'>) {
  return (
    <span className="relative inline-grid min-w-0 max-w-full">
      <select
        className={cn(
          'peer h-9 w-full min-w-0 appearance-none truncate rounded-md border border-input bg-background ps-3 pe-9 text-sm text-foreground disabled:opacity-60 forced-colors:appearance-auto forced-colors:pe-2',
          className,
        )}
        {...props}
      />
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 end-3 my-auto size-4 text-current opacity-70 peer-disabled:opacity-40 forced-colors:hidden"
      />
    </span>
  )
}
