import { useEffect, useState } from 'react'
import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'

const THEME_STORAGE_KEY = 'wechat-printer.theme'
type Theme = 'system' | 'light' | 'dark'

const themeOptions = [
  { value: 'system', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
] as const

function parseTheme(value: string | null | undefined): Theme {
  return value === 'light' || value === 'dark' ? value : 'system'
}

function applyTheme(theme: Theme) {
  const { dataset } = document.documentElement
  if (theme === 'system') delete dataset.theme
  else dataset.theme = theme
}

export default function ThemeControl() {
  const [theme, setTheme] = useState(() => parseTheme(document.documentElement.dataset.theme))
  const selected = themeOptions.find(option => option.value === theme) ?? themeOptions[0]
  const SelectedIcon = selected.icon

  useEffect(() => {
    function syncTheme(event: StorageEvent) {
      if (event.storageArea !== localStorage || (event.key !== null && event.key !== THEME_STORAGE_KEY)) return
      const nextTheme = parseTheme(event.newValue)
      applyTheme(nextTheme)
      setTheme(nextTheme)
    }

    window.addEventListener('storage', syncTheme)
    return () => window.removeEventListener('storage', syncTheme)
  }, [])

  function changeTheme(value: string) {
    const nextTheme = parseTheme(value)
    applyTheme(nextTheme)
    setTheme(nextTheme)
    try {
      if (nextTheme === 'system') localStorage.removeItem(THEME_STORAGE_KEY)
      else localStorage.setItem(THEME_STORAGE_KEY, nextTheme)
    } catch {
      // The selected theme still applies to this page when storage is unavailable.
    }
  }

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="masthead-button" aria-label={`外观：${selected.label}`} title={`外观：${selected.label}`}>
        <SelectedIcon aria-hidden="true" className="size-5" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={8} collisionPadding={12} aria-label="外观" className="z-50 min-w-36 rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg">
          <DropdownMenu.RadioGroup value={theme} onValueChange={changeTheme}>
            {themeOptions.map(({ value, label, icon: Icon }) => (
              <DropdownMenu.RadioItem key={value} value={value} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground">
                <Icon aria-hidden="true" className="size-4 text-primary" />
                <span className="flex-1">{label}</span>
                <DropdownMenu.ItemIndicator><Check aria-hidden="true" className="size-4" /></DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
