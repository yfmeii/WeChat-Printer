import { useId, type ReactNode } from 'react';

interface RadioOptionsProps<Value extends string | number> {
  label: string;
  value: Value;
  options: readonly { value: Value; label: ReactNode }[];
  onChange: (value: Value) => void;
}

export function RadioOptions<Value extends string | number>({ label, value, options, onChange }: RadioOptionsProps<Value>) {
  const groupName = useId();

  return <fieldset className="min-w-0 max-w-full">
    <legend className="mb-2 text-sm font-medium">{label}</legend>
    <div className="flex flex-wrap gap-1.5">
      {options.map(option => <label key={option.value} className="group inline-flex min-h-10 max-w-full cursor-pointer items-center gap-2 rounded-md border border-input bg-card px-3 py-1.5 text-sm leading-snug text-foreground transition-colors not-has-disabled:hover:border-primary/50 not-has-disabled:hover:bg-muted has-checked:border-primary has-checked:bg-accent has-checked:text-accent-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring has-disabled:cursor-default has-disabled:opacity-60">
        <input type="radio" name={groupName} value={option.value} checked={value === option.value} className="sr-only" onChange={() => onChange(option.value)} />
        <span aria-hidden="true" className="grid size-3.5 shrink-0 place-items-center rounded-full border border-muted-foreground group-has-checked:border-primary group-has-checked:text-primary">
          <span className="hidden size-1.5 rounded-full border-[3px] border-current group-has-checked:block" />
        </span>
        <span>{option.label}</span>
      </label>)}
    </div>
  </fieldset>;
}
