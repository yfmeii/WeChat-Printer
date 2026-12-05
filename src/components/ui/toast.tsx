import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { Toast } from 'radix-ui';
import { Button } from './button';

type ToastKind = 'success' | 'error';
type ToastOptions = { kind?: ToastKind; detail?: ReactNode };
type ShowToast = (message: string, options?: ToastOptions) => void;
type ToastEntry = ToastOptions & { id: number; message: string };

const ToastContext = createContext<ShowToast | null>(null);

export function useToast() {
  const showToast = useContext(ToastContext);
  if (!showToast) throw new Error('ToastProvider is required.');
  return showToast;
}

export function ToastMessage({ message, kind = 'error' }: { message?: string; kind?: ToastKind }) {
  const showToast = useToast();
  useEffect(() => {
    if (message) showToast(message, { kind });
  }, [message, kind, showToast]);
  return null;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const nextId = useRef(0);
  const [entries, setEntries] = useState<ToastEntry[]>([]);
  const [announcerContainer, setAnnouncerContainer] = useState<Element>();
  useLayoutEffect(() => {
    const dialogs = document.querySelectorAll('[data-slot="dialog-content"][data-state="open"]');
    setAnnouncerContainer(dialogs[dialogs.length - 1]);
  }, [entries]);

  const showToast = useCallback<ShowToast>((message, options) => {
    if (!message) return;
    const entry = { ...options, id: ++nextId.current, message };
    setEntries(previous => [...previous.filter(item => item.message !== message || item.detail || entry.detail), entry].slice(-3));
  }, []);

  return <ToastContext.Provider value={showToast}>
    <Toast.Provider label="通知" announcerContainer={announcerContainer}>
      {children}
      {entries.map(({ id, message, kind, detail }) => <Toast.Root key={id} data-slot="toast" duration={kind === 'error' || detail ? 12000 : 5000}
        onOpenChange={open => { if (!open) setEntries(previous => previous.filter(item => item.id !== id)); }}
        className="pointer-events-auto grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 rounded-lg border border-input bg-popover p-3 text-popover-foreground shadow-lg">
        <div className="grid min-w-0 gap-1.5 text-sm">
          <Toast.Title className="flex items-start gap-2 wrap-anywhere font-medium">
            {kind === 'error' && <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />}
            {kind === 'success' && <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />}
            <span>{message}</span>
          </Toast.Title>
          {detail && <Toast.Description asChild><div className="space-y-1 wrap-anywhere text-muted-foreground">{detail}</div></Toast.Description>}
        </div>
        <Toast.Close asChild><Button type="button" size="icon-sm" variant="ghost" aria-label="关闭通知"><X aria-hidden="true" /></Button></Toast.Close>
      </Toast.Root>)}
      <Toast.Viewport data-slot="toast-viewport" label="通知（{hotkey}）" className="pointer-events-none fixed end-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-[60] flex w-[calc(100%-1.5rem)] max-w-sm flex-col gap-2" />
    </Toast.Provider>
  </ToastContext.Provider>;
}
