import { useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Copy, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';

export const fieldClassName = 'grid min-w-0 gap-2';
export const tableCellClassName = 'px-4 py-3 align-top';

const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

export function formatDateTime(value: string | null | undefined) {
  const time = Date.parse(value ?? '');
  return Number.isNaN(time) ? '—' : dateFormatter.format(time);
}

interface PageHeadingProps {
  title: string;
  icon: LucideIcon;
  description?: ReactNode;
  children?: ReactNode;
}

export function PageHeading({ title, icon: Icon, description, children }: PageHeadingProps) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-3.5">
        <span className="grid size-12 shrink-0 place-items-center rounded-xl border bg-accent text-accent-foreground sm:size-14"><Icon aria-hidden="true" className="size-6 sm:size-7" /></span>
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
          {description && <p className="wrap-break-word text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      {children}
    </header>
  );
}

interface DataTableProps {
  label: string;
  headings: readonly string[];
  children: ReactNode;
  centerLastColumn?: boolean;
}

export function DataTable({ label, headings, children, centerLastColumn = false }: DataTableProps) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className={`w-full text-left text-sm${centerLastColumn ? ' [&_tr>*:last-child]:text-center' : ''}`}>
        <thead className="border-b bg-muted/40 text-muted-foreground">
          <tr>{headings.map((heading) => <th scope="col" key={heading} className="whitespace-nowrap px-4 py-3 font-medium">{heading}</th>)}</tr>
        </thead>
        <tbody className="divide-y">{children}</tbody>
      </table>
    </div>
  );
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const activeElement = document.activeElement;
    const selection = document.createElement('textarea');
    selection.value = text;
    selection.readOnly = true;
    selection.className = 'sr-only';
    (activeElement?.closest('[role="dialog"]') || document.body).append(selection);
    try {
      selection.select();
      if (!document.execCommand('copy')) throw new Error('无法复制');
    } finally {
      selection.remove();
      if (activeElement && 'focus' in activeElement && typeof activeElement.focus === 'function') activeElement.focus();
    }
  }
}

interface CopyButtonProps {
  text: string | (() => string);
  label?: string;
  compact?: boolean;
}

export function CopyButton({ text, label = '复制', compact = false }: CopyButtonProps) {
  const showToast = useToast();
  const [copiedSource, setCopiedSource] = useState<CopyButtonProps['text'] | null>(null);
  const copied = copiedSource === text;
  const Icon = copied ? Check : Copy;

  async function handleCopy() {
    try {
      await copyText(typeof text === 'function' ? text() : text);
      setCopiedSource(text);
      showToast('已复制。', { kind: 'success' });
    } catch {
      setCopiedSource(null);
      showToast('复制失败，请手动复制。', { kind: 'error' });
    }
  }

  return (
    <div className="inline-flex min-w-0 flex-wrap items-center gap-2">
      <Button type="button" variant={compact ? 'ghost' : 'outline'} size={compact ? 'icon' : 'sm'} aria-label={label} title={compact ? label : undefined} onClick={handleCopy}>
        <Icon aria-hidden="true" />
        {!compact && label}
      </Button>
    </div>
  );
}
