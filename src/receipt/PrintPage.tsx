import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Download, Eraser, Eye, FilePlus2, LayoutTemplate, LoaderCircle, Printer, ReceiptText, Ruler, Tag } from 'lucide-react';
import { ToastMessage, useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioOptions } from '@/components/ui/radio-options';
import { PageHeading } from '@/console/page-ui';
import { getApiError } from '../lib/api.ts';
import type { ApiClient, PageProps } from '../lib/contracts';
import { BITMAP_FONTS, hasBitmapContent, renderReceiptBitmap, type BitmapFont } from './bitmap.ts';
import BlockEditor, { BLOCKS, BLOCK_TYPES } from './BlockEditor';
import CropDialog from './CropDialog';
import ReceiptPreview from './ReceiptPreview';
import { createItem, RECEIPT_PRESETS, type ReceiptItem } from './model.ts';
import { draftFor, emptyDraft, sendBitmapReceipt, sendReceipt, type DraftStore, type PrintResult as Result } from './session.ts';

type PrintPageProps = Pick<PageProps, 'api' | 'device' | 'isAdmin' | 'onNavigate'>;

interface DevicePrintPageProps extends PrintPageProps {
  store: DraftStore;
}

interface CropRequest {
  item: ReceiptItem<'image'>;
  file: File | null;
}

function useBitmapPreview(items: ReceiptItem[], font: BitmapFont, enabled: boolean, api: ApiClient) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ items: ReceiptItem[]; font: BitmapFont; attempt: number; dataUrl?: string; error?: string } | null>(null);
  const shouldRender = enabled && hasBitmapContent(items);
  useEffect(() => {
    if (!shouldRender) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const dataUrl = await renderReceiptBitmap(items, font, api, controller.signal);
        if (!controller.signal.aborted) setResult({ items, font, attempt, dataUrl });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ items, font, attempt, error: getApiError(error).message || '无法生成票面图片。' });
      }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, items, font, shouldRender, attempt]);

  const current = shouldRender && result?.items === items && result.font === font && result.attempt === attempt ? result : null;
  return { dataUrl: current?.dataUrl, error: current?.error, pending: shouldRender && !current, retry: () => setAttempt(value => value + 1) };
}

function ReceiptPresetPicker({ disabled, replacesContent, onApply }: {
  disabled: boolean;
  replacesContent: boolean;
  onApply: (items: ReceiptItem[]) => void;
}) {
  const [selectedPreset, setSelectedPreset] = useState<typeof RECEIPT_PRESETS[number]>(RECEIPT_PRESETS[0]);

  return <Dialog>
    <DialogTrigger asChild>
      <Button type="button" size="sm" variant="outline" disabled={disabled}>
        <LayoutTemplate aria-hidden="true" />预设模板
      </Button>
    </DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>选择小票模板</DialogTitle>
        <DialogDescription>
          {replacesContent ? '替换后无法恢复原票面，打印备注会保留。' : '模板包含可编辑的示例内容。'}
        </DialogDescription>
      </DialogHeader>
      <fieldset className="grid min-w-0 gap-2" aria-label="小票模板">
        {RECEIPT_PRESETS.map(preset => <label key={preset.id} className="flex cursor-pointer items-start gap-3 rounded-md border p-3 text-foreground not-has-checked:hover:bg-muted has-checked:border-primary has-checked:bg-accent">
          <input type="radio" className="mt-0.5 size-4 shrink-0 accent-primary" name="receipt-preset" value={preset.id} checked={selectedPreset.id === preset.id} onChange={() => setSelectedPreset(preset)} />
          <span className="grid min-w-0 gap-1 text-sm">
            <span className="font-medium">{preset.name}</span>
            <span className="text-xs text-muted-foreground">{preset.fields}</span>
          </span>
        </label>)}
      </fieldset>
      <DialogFooter>
        <DialogClose asChild><Button type="button" variant="outline">取消</Button></DialogClose>
        <DialogClose asChild>
          <Button type="button" variant={replacesContent ? 'destructive' : 'default'} disabled={disabled} onClick={() => onApply(selectedPreset.createItems())}>
            {replacesContent ? '替换票面' : '使用模板'}
          </Button>
        </DialogClose>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function ReceiptEmptyState() {
  return <div className="grid min-h-64 place-content-center justify-items-center gap-2 rounded-lg border border-dashed bg-muted/40 p-6 text-center">
    <ReceiptText aria-hidden="true" className="size-8 text-muted-foreground" />
    <p className="font-medium">票面没有内容</p>
    <p className="text-sm text-muted-foreground">添加内容后在这里预览打印效果。</p>
  </div>;
}

function usePrintResultToast(result: Result | null, isAdmin: boolean) {
  const showToast = useToast();
  const lastResult = useRef(result);
  useEffect(() => {
    if (lastResult.current === result) return;
    lastResult.current = result;
    if (!result) return;

    const expired = result.code === 'sid_expired';
    const message = expired ? (isAdmin ? '更新设备凭据后重新打印。' : '请联系设备管理员更新设备凭据。') : result.message;
    const recoveryLink = expired && isAdmin ? { href: '#/device', label: '更新凭据' } : null;
    showToast(result.title, {
      kind: result.error ? 'error' : 'success',
      detail: (message || result.logId || recoveryLink) ? <>
        {message && <p>{message}</p>}
        {result.logId && <p className="text-xs">日志编号：<a className="font-mono text-primary underline underline-offset-2" href={`#/logs?log_id=${encodeURIComponent(result.logId)}`}>{result.logId}</a></p>}
        {recoveryLink && <Button asChild size="sm" variant="outline" className="mt-1"><a href={recoveryLink.href}>{recoveryLink.label}</a></Button>}
      </> : undefined,
    });
  }, [result, isAdmin, showToast]);
}

function DevicePrintPage({ store, api, device, isAdmin }: DevicePrintPageProps) {
  const draft = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  usePrintResultToast(draft.result, isAdmin);
  const [cropRequest, setCropRequest] = useState<CropRequest | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [bitmapPrintDataUrl, setBitmapPrintDataUrl] = useState<string | null>(null);
  const bitmap = useBitmapPreview(draft.items, draft.bitmapFont, draft.bitmapMode, api);
  const activeStore = useRef<DraftStore | null>(null);
  useLayoutEffect(() => {
    activeStore.current = store;
    return () => { activeStore.current = null; };
  }, [store]);

  function changeItems(transform: (items: ReceiptItem[]) => ReceiptItem[]) {
    const current = store.getSnapshot();
    if (!current.busy) store.patch({ items: transform(current.items), result: null });
  }
  function changeItem(id: ReceiptItem['id'], update: (current: ReceiptItem) => ReceiptItem) {
    changeItems(items => items.map(item => item.id === id ? update(item) : item));
  }
  const onlyItem = draft.items.length === 1 ? draft.items[0] : null;
  const hasBlankTextBlock = onlyItem?.type === 'text' && onlyItem.columns.length === 1 && onlyItem.columns[0] === '';
  const hasExistingContent = draft.items.length > 0 && !hasBlankTextBlock;
  // Blank lines alone print nothing visible, so they count as an empty receipt in both print modes.
  const isReceiptBlank = !hasBitmapContent(draft.items);

  function handlePrint() {
    if (draft.bitmapMode) {
      if (bitmap.dataUrl) setBitmapPrintDataUrl(bitmap.dataUrl);
    } else {
      void sendReceipt(store, api, () => activeStore.current === store);
    }
  }

  return <section className="grid min-w-0 gap-6">
    <PageHeading title="打印" icon={Printer} description={<>{device.name}（<span className="font-mono text-xs">{device.id}</span>）</>} />
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(19rem,0.62fr)]">
      <Card className="min-w-0 gap-4 py-5">
        <CardHeader className="flex min-h-8 flex-row flex-wrap items-center justify-between gap-2"><CardTitle><h2 className="flex items-center gap-2"><ReceiptText aria-hidden="true" className="size-5 text-primary" />票面内容</h2></CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <ReceiptPresetPicker disabled={!!draft.busy} replacesContent={hasExistingContent} onApply={items => changeItems(() => items)} />
            <Button type="button" size="sm" variant="destructive-ghost" disabled={!!draft.busy || (!draft.reference && !hasExistingContent)} onClick={() => setConfirmClear(true)}><Eraser />清空</Button>
          </div>
        </CardHeader>
        <CardContent>
          <fieldset disabled={!!draft.busy} aria-label="票面内容编辑" className="grid min-w-0 gap-4">
            <div className="flex flex-wrap gap-3">
              <RadioOptions label="打印方式" value={draft.bitmapMode ? 'bitmap' : 'native'}
                options={[{ value: 'native', label: '原生打印' }, { value: 'bitmap', label: '图片打印（实验性）' }]}
                onChange={mode => store.patch({ bitmapMode: mode === 'bitmap', result: null })} />
              {draft.bitmapMode && <RadioOptions label="票面字体" value={draft.bitmapFont}
                options={(Object.keys(BITMAP_FONTS) as BitmapFont[]).map(value => ({ value, label: BITMAP_FONTS[value] }))}
                onChange={bitmapFont => store.patch({ bitmapFont, result: null })} />}
            </div>
            <div className="grid grid-cols-3 gap-2 rounded-xl bg-muted/65 p-2 sm:grid-cols-6" role="group" aria-label="添加内容">
              {BLOCK_TYPES.map(type => {
                const { label, icon: Icon } = BLOCKS[type];
                return <Button key={type} type="button" variant="ghost" className="h-auto min-h-16 min-w-0 flex-col gap-1.5 border bg-card px-1 py-2 text-xs has-[>svg]:px-1" onClick={() => changeItems(items => [...items, createItem(type)])}><Icon aria-hidden="true" className="size-5 text-primary" />{label}</Button>;
              })}
            </div>
            <div className="grid min-w-0 gap-3">
              {draft.items.map((item, index) => <BlockEditor key={item.id} item={item} index={index} bitmapMode={draft.bitmapMode} onChange={update => changeItem(item.id, update)}
                onDelete={() => changeItems(items => items.filter(other => other.id !== item.id))} onCrop={(image, file) => setCropRequest({ item: image, file })} />)}
              {!draft.items.length && <p className="grid justify-items-center gap-2 rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground"><FilePlus2 aria-hidden="true" className="size-7" />尚未添加票面内容</p>}
            </div>
          </fieldset>
        </CardContent>
      </Card>
      <aside className="grid min-w-0 gap-3 lg:sticky lg:top-[calc(var(--workspace-header-height,0px)+1.25rem)]">
        <Card className="min-w-0 gap-4 py-5">
          <CardHeader className="flex min-h-8 flex-row items-center justify-between gap-2"><CardTitle><h2 className="flex items-center gap-2"><Eye aria-hidden="true" className="size-5 text-primary" />预览</h2></CardTitle><span className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground"><Ruler aria-hidden="true" className="size-4" />58 mm</span></CardHeader>
          <CardContent className="grid min-w-0 gap-4">
            {isReceiptBlank ? <ReceiptEmptyState /> : draft.bitmapMode ? <>
              <div aria-busy={bitmap.pending} className="grid max-h-[60dvh] min-h-64 place-items-start justify-items-center overflow-auto rounded-lg border bg-muted px-3 py-5 sm:px-5">
                {bitmap.dataUrl ? <img src={bitmap.dataUrl} alt="58 毫米票面图片预览" className="w-full max-w-[17rem] shadow-md [image-rendering:pixelated]" />
                  : <div className="self-center text-center text-sm text-muted-foreground">
                    <ToastMessage message={bitmap.error} />
                    {bitmap.error ? <Button type="button" size="sm" variant="outline" onClick={bitmap.retry}>重新生成</Button>
                      : <p role="status">正在生成票面图片…</p>}
                  </div>}
              </div>
              {bitmap.dataUrl && <Button asChild type="button" variant="outline"><a href={bitmap.dataUrl} download="receipt.png"><Download aria-hidden="true" />下载 PNG</a></Button>}
            </> : <ReceiptPreview items={draft.items} api={api} />}
            <div className="grid gap-2">
              <Label htmlFor="receipt-reference"><Tag aria-hidden="true" className="size-4 text-muted-foreground" />备注</Label>
              <Input id="receipt-reference" maxLength={64} value={draft.reference} disabled={!!draft.busy} placeholder="写入日志，便于查找" autoComplete="off" onChange={event => store.patch({ reference: event.target.value, result: null })} />
            </div>
            <Button type="button" size="lg" className="w-full font-semibold" disabled={!!draft.busy || isReceiptBlank || (draft.bitmapMode && !bitmap.dataUrl)} onClick={handlePrint}>
              {draft.busy ? <LoaderCircle aria-hidden="true" className="size-5 motion-safe:animate-spin" /> : <Printer aria-hidden="true" className="size-5" />}{draft.busy || (draft.bitmapMode ? '打印图片' : '打印')}
            </Button>
          </CardContent>
        </Card>
      </aside>
    </div>
    {cropRequest && <CropDialog api={api} item={cropRequest.item} file={cropRequest.file} onClose={() => setCropRequest(null)} onApply={changes => {
      changeItem(cropRequest.item.id, current => current.type === 'image' ? { ...current, ...changes } : current);
      setCropRequest(null);
    }} />}
    <Dialog open={!!bitmapPrintDataUrl} onOpenChange={open => { if (!open) setBitmapPrintDataUrl(null); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>上传票面并打印？</DialogTitle><DialogDescription>整张票面（含文字）会上传到图床，持有图片链接的人可能查看票面。</DialogDescription></DialogHeader>
        <DialogFooter>
          <DialogClose asChild><Button type="button" variant="outline">取消</Button></DialogClose>
          <Button type="button" disabled={!!draft.busy || !bitmapPrintDataUrl || bitmapPrintDataUrl !== bitmap.dataUrl} onClick={() => {
            if (!bitmapPrintDataUrl || bitmapPrintDataUrl !== bitmap.dataUrl) return;
            setBitmapPrintDataUrl(null);
            void sendBitmapReceipt(store, api, () => activeStore.current === store, bitmapPrintDataUrl);
          }}>上传并打印</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={confirmClear} onOpenChange={setConfirmClear}>
      <DialogContent>
        <DialogHeader><DialogTitle>清空票面？</DialogTitle><DialogDescription>票面内容和打印备注将被清空，无法恢复。</DialogDescription></DialogHeader>
        <DialogFooter><Button type="button" variant="outline" onClick={() => setConfirmClear(false)}>取消</Button><Button type="button" variant="destructive" onClick={() => { store.patch({ ...emptyDraft(), bitmapMode: draft.bitmapMode, bitmapFont: draft.bitmapFont }); setConfirmClear(false); }}>清空票面</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}

export default function PrintPage({ api, device, isAdmin, onNavigate }: PrintPageProps) {
  const store = draftFor(api, device);
  return <DevicePrintPage key={store.key} store={store} api={api} device={device} isAdmin={isAdmin} onNavigate={onNavigate} />;
}
