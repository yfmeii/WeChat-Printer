import { useEffect, useRef, useState } from 'react';
import { ChevronDown, CircleCheck, CircleX, Code2, Eye, Monitor, RefreshCw, ScrollText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { getApiError } from '@/lib/api';
import type { ApiClient, ApiKey, PageProps } from '@/lib/contracts';
import { ToastMessage } from '@/components/ui/toast';
import ReceiptPreview from '../receipt/ReceiptPreview';
import { createItem, itemsFromRoot, type ReceiptItem } from '../receipt/model.ts';
import { DataTable, formatDateTime, PageHeading, tableCellClassName } from './page-ui';

const LOG_PAGE_SIZE = 50;
const CHANNEL_NAMES = { console: '控制台', api: 'API' };

interface LogEntry {
  id: string;
  time: string;
  type: 'print' | 'device' | 'key';
  status: 'success' | 'failed';
  channel: keyof typeof CHANNEL_NAMES | null;
  key_name: string | null;
  key_prefix: string | null;
  ip: string | null;
  reference: string | null;
  message: string;
  summary: { preview: string; firstLine?: string; images: number; qrCodes: number } | null;
}

type LogContentState =
  | { status: 'loading' }
  | { status: 'loaded'; items: ReceiptItem[] }
  | { status: 'summaryOnly'; items: ReceiptItem[] }
  | { status: 'error'; message: string };

interface LogFilters {
  type: string;
  keyId: string;
  logId: string;
}

interface LogRequest extends LogFilters {
  before: string | null;
  refresh: number;
}

interface LogState {
  entries: LogEntry[];
  nextBefore: string | null;
  loading: boolean;
  error: string;
}

interface LogKeyFilterState {
  keys: ApiKey[];
  error: string;
}

type DeviceLogsProps = Pick<PageProps, 'api' | 'device' | 'apiKey' | 'isAdmin'>;

const loadingLogs: LogState = { entries: [], nextBefore: null, loading: true, error: '' };

function readLogIdFromHash() {
  const logsRoute = window.location.hash.match(/^#\/?logs(?:\?(.*))?$/);
  return logsRoute ? new URLSearchParams(logsRoute[1]).get('log_id') ?? '' : null;
}

/** Logs recorded without the print template only keep a joined text preview, rendered here as a single left-aligned text block. */
function itemsFromSummary(summary: LogEntry['summary']): ReceiptItem[] {
  const previewText = summary?.preview.trim();
  return previewText ? [{ ...createItem('text'), columns: [previewText] }] : [];
}

function LogPreviewDialog({ api, entry, onClose }: { api: ApiClient; entry: LogEntry; onClose: () => void }) {
  const [content, setContent] = useState<LogContentState>({ status: 'loading' });
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let ignore = false;

    async function loadContent() {
      try {
        const result = await api<{ data: { root: unknown[] | null } }>(`/v1/logs/${encodeURIComponent(entry.id)}`, { method: 'GET' });
        if (ignore) return;
        setContent(result.data.root
          ? { status: 'loaded', items: itemsFromRoot(result.data.root) }
          : { status: 'summaryOnly', items: itemsFromSummary(entry.summary) });
      } catch (error) {
        if (!ignore) setContent({ status: 'error', message: getApiError(error).message || '无法加载打印内容。' });
      }
    }

    loadContent();
    return () => { ignore = true; };
  }, [api, entry.id, entry.summary, loadAttempt]);

  function retryLoad() {
    setContent({ status: 'loading' });
    setLoadAttempt((previous) => previous + 1);
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>打印内容</DialogTitle>
          <DialogDescription><span className="tabular-nums">{formatDateTime(entry.time)}</span> · <span className="font-mono">{entry.id}</span></DialogDescription>
        </DialogHeader>
        {content.status === 'loaded' && <ReceiptPreview items={content.items} api={api} />}
        {content.status === 'loading' && <p className="py-10 text-center text-sm text-muted-foreground" role="status">正在加载打印内容…</p>}
        {content.status === 'summaryOnly' && <>
          <ReceiptPreview items={content.items} api={api} />
          <p className="text-sm text-muted-foreground">这条记录只保存了文字摘要，票面按摘要文字生成，排版、图片和二维码与实际打印不同。</p>
        </>}
        {content.status === 'error' && <div className="flex flex-wrap items-center justify-between gap-3 text-sm" role="alert">
          <p className="text-destructive">打印内容加载失败：{content.message}</p>
          <Button type="button" variant="outline" size="sm" onClick={retryLoad}>重试</Button>
        </div>}
      </DialogContent>
    </Dialog>
  );
}

function LogRow({ entry, api }: { entry: LogEntry; api: ApiClient }) {
  const { summary, channel, status } = entry;
  const [previewOpen, setPreviewOpen] = useState(false);
  const firstLine = summary?.firstLine ?? summary?.preview ?? '';
  const contentDetails = [summary?.images && `${summary.images} 张图片`, summary?.qrCodes && `${summary.qrCodes} 个二维码`].filter(Boolean).join('、');
  const failed = status === 'failed';
  const StatusIcon = failed ? CircleX : CircleCheck;
  const ChannelIcon = channel === 'api' ? Code2 : Monitor;

  return (
    <tr>
      <td className={`${tableCellClassName} whitespace-nowrap tabular-nums`} title={entry.time}>{formatDateTime(entry.time)}</td>
      <td className={`${tableCellClassName} whitespace-nowrap font-mono text-xs/5`}>{entry.id}</td>
      <td className={tableCellClassName}>
        <div className="min-w-28 font-medium">{entry.key_name || '未登录请求'}</div>
        {channel && <p className="flex items-center gap-1 text-xs text-muted-foreground"><ChannelIcon aria-hidden="true" className="size-3.5" />{CHANNEL_NAMES[channel]}</p>}
        {entry.key_prefix && <p className="whitespace-nowrap font-mono text-xs text-muted-foreground">{entry.key_prefix}…</p>}
        {entry.ip && <p className="whitespace-nowrap font-mono text-xs text-muted-foreground">{entry.ip}</p>}
      </td>
      <td className={`${tableCellClassName} min-w-48 break-words`}>
        {entry.type === 'print' ? <>
          <div className="flex items-center gap-2">
            <p className={`max-w-64 min-w-0 flex-1 truncate${firstLine ? '' : ' text-muted-foreground'}`} title={firstLine || undefined}>{firstLine || '（无文字）'}</p>
            <Button type="button" variant="outline" size="sm" aria-label={`预览 ${entry.id} 的打印内容`} onClick={() => setPreviewOpen(true)}>
              <Eye aria-hidden="true" />预览
            </Button>
          </div>
          {contentDetails && <p className="text-xs text-muted-foreground">{contentDetails}</p>}
          {failed && <p className="text-xs text-destructive">{entry.message}</p>}
          {previewOpen && <LogPreviewDialog api={api} entry={entry} onClose={() => setPreviewOpen(false)} />}
        </> : <p>{entry.message}</p>}
      </td>
      <td className={`${tableCellClassName} min-w-24 break-all`}>{entry.reference || '—'}</td>
      <td className={tableCellClassName}><span className={`flex w-fit items-center gap-1.5 rounded-full px-2 text-xs/5 font-medium whitespace-nowrap ${failed ? 'bg-danger-surface text-destructive' : 'bg-success-surface text-success'}`}><StatusIcon aria-hidden="true" className="size-3.5" />{failed ? '失败' : '成功'}</span></td>
    </tr>
  );
}

function DeviceLogs({ api, device, apiKey, isAdmin }: DeviceLogsProps) {
  const [draftLogId, setDraftLogId] = useState(() => readLogIdFromHash() ?? '');
  const [request, setRequest] = useState<LogRequest>(() => ({ type: '', keyId: '', logId: draftLogId, before: null, refresh: 0 }));
  const [logs, setLogs] = useState<LogState>(loadingLogs);
  const [keyFilter, setKeyFilter] = useState<LogKeyFilterState>({ keys: [], error: '' });
  const { type, keyId, logId, before, refresh } = request;
  const logIdInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (readLogIdFromHash()) logIdInput.current?.focus();

    function syncHashFilters() {
      const linkedLogId = readLogIdFromHash();
      if (linkedLogId === null) return;
      setDraftLogId(linkedLogId);
      setLogs(loadingLogs);
      setRequest((previous) => ({ ...previous, type: '', keyId: '', logId: linkedLogId, before: null }));
      if (linkedLogId) logIdInput.current?.focus();
    }

    window.addEventListener('hashchange', syncHashFilters);
    return () => window.removeEventListener('hashchange', syncHashFilters);
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    let ignore = false;

    async function loadKeys() {
      try {
        const result = await api<{ data: ApiKey[] }>('/v1/keys', { method: 'GET' });
        if (!ignore) setKeyFilter({ keys: result.data, error: '' });
      } catch (error) {
        if (!ignore) setKeyFilter((previous) => ({ ...previous, error: getApiError(error).message || '无法加载来源密钥。' }));
      }
    }

    loadKeys();
    return () => { ignore = true; };
  }, [api, isAdmin, refresh]);

  useEffect(() => {
    let ignore = false;

    async function loadLogs() {
      const { type, keyId, logId, before } = request;
      const query = new URLSearchParams({ limit: String(LOG_PAGE_SIZE) });
      if (type) query.set('type', type);
      if (isAdmin && keyId) query.set('key_id', keyId);
      if (logId) query.set('log_id', logId);
      if (before) query.set('before', before);

      try {
        const result = await api<{ data: LogEntry[]; next_before: string | null }>(`/v1/logs?${query}`, { method: 'GET' });
        if (!ignore) setLogs((previous) => ({
          entries: before ? [...new Map([...previous.entries, ...result.data].map((entry) => [entry.id, entry])).values()] : result.data,
          nextBefore: result.next_before,
          loading: false,
          error: '',
        }));
      } catch (error) {
        if (!ignore) setLogs((previous) => ({ ...previous, loading: false, error: getApiError(error).message || '无法加载日志。' }));
      }
    }

    loadLogs();
    return () => { ignore = true; };
  }, [api, isAdmin, request]);

  function changeFilter(filter: Partial<LogFilters>) {
    setLogs(loadingLogs);
    setRequest((previous) => ({ ...previous, ...filter, before: null }));
  }

  function applyLogId(nextLogId: string) {
    const hash = nextLogId ? `#/logs?${new URLSearchParams({ log_id: nextLogId })}` : '#/logs';
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
    setDraftLogId(nextLogId);
    changeFilter({ logId: nextLogId });
  }

  function refreshLogs() {
    setLogs((previous) => ({ ...previous, loading: true, error: '' }));
    setRequest((previous) => ({ ...previous, before: null, refresh: previous.refresh + 1 }));
  }

  function loadMoreLogs() {
    if (logs.loading || !logs.nextBefore) return;
    setLogs((previous) => ({ ...previous, loading: true, error: '' }));
    setRequest((previous) => ({ ...previous, before: logs.nextBefore }));
  }

  return (
    <section className="min-w-0 space-y-4">
      <PageHeading title="日志" icon={ScrollText} description={isAdmin ? `${device.name} 的全部记录` : `「${apiKey.name}」的记录`}>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <NativeSelect aria-label="日志类型" value={type} onChange={(event) => changeFilter({ type: event.target.value })}>
            <option value="">全部类型</option>
            <option value="print">打印</option>
            <option value="device">设备</option>
            <option value="key">API Key</option>
          </NativeSelect>
          {isAdmin && <NativeSelect aria-label="来源密钥" value={keyId} onChange={(event) => changeFilter({ keyId: event.target.value })}>
            <option value="">全部来源</option>
            {keyFilter.keys.map((key) => <option key={key.id} value={key.id}>{key.name}（{key.prefix}…）</option>)}
          </NativeSelect>}
          <Button type="button" variant="outline" size="icon" aria-label="刷新日志" title="刷新日志" disabled={logs.loading} onClick={refreshLogs}>
            <RefreshCw aria-hidden="true" className={logs.loading && !before ? 'motion-safe:animate-spin' : undefined} />
          </Button>
        </div>
      </PageHeading>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        const submittedLogId = draftLogId.trim();
        if (submittedLogId) applyLogId(submittedLogId);
      }}>
        <div className="grid w-full min-w-0 gap-2 sm:w-64">
          <Label htmlFor="log-id-filter">日志编号</Label>
          <Input id="log-id-filter" ref={logIdInput} value={draftLogId} onChange={(event) => setDraftLogId(event.target.value)} autoComplete="off" spellCheck={false} />
        </div>
        <Button type="submit" variant="outline" disabled={!draftLogId.trim()}>查询</Button>
        {(logId || draftLogId) && <Button type="button" variant="ghost" onClick={() => {
          applyLogId('');
          logIdInput.current?.focus();
        }}>清空编号</Button>}
      </form>
      <ToastMessage message={keyFilter.error && `来源密钥加载失败：${keyFilter.error}`} />
      <ToastMessage message={logs.error && `日志加载失败：${logs.error}`} />
      <Card className="min-w-0 gap-0 py-0">
        {logs.entries.length > 0 ? (
          <DataTable label="日志" headings={['时间', '日志编号', '来源', '内容', '备注', '状态']}>
            {logs.entries.map((entry) => <LogRow key={entry.id} entry={entry} api={api} />)}
          </DataTable>
        ) : (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground" role="status">
            <ScrollText aria-hidden="true" className="size-4" />{logs.loading ? '正在加载日志…' : logs.error ? '刷新后重试' : logId || type || keyId ? '没有符合条件的日志' : '暂无日志'}
          </div>
        )}
        {logs.nextBefore && <div className="border-t p-3 text-center">
          <Button type="button" variant="ghost" size="sm" disabled={logs.loading} onClick={loadMoreLogs}>
            {logs.loading && before ? '正在加载…' : '加载更多'}<ChevronDown aria-hidden="true" />
          </Button>
        </div>}
      </Card>
    </section>
  );
}

export function LogsPage(props: PageProps) {
  if (!props.device || !props.apiKey) return null;
  return <DeviceLogs key={`${props.device.id}:${props.apiKey.id}`} {...props} />;
}
