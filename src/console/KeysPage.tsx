import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { KeyRound, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { getApiError } from '@/lib/api';
import type { ApiKey, PageProps } from '@/lib/contracts';
import { ToastMessage, useToast } from '@/components/ui/toast';
import { CopyButton, DataTable, fieldClassName, formatDateTime, PageHeading } from './page-ui';

const keyCellClassName = 'px-4 py-2 align-middle';

type DeviceKeysProps = Pick<PageProps, 'api' | 'apiKey' | 'onSignOut'>;

function DeviceKeys({ api, apiKey, onSignOut }: DeviceKeysProps) {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState('');
  const showToast = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [selectedKey, setSelectedKey] = useState<ApiKey | null>(null);
  const [revoking, setRevoking] = useState(false);
  const revokeTrigger = useRef<HTMLButtonElement>(null);
  const refreshTrigger = useRef<HTMLButtonElement>(null);
  const revokeCancel = useRef<HTMLButtonElement>(null);

  function reloadKeys() {
    setLoading(true);
    setLoadError('');
    setReload((previous) => previous + 1);
  }

  useEffect(() => {
    let ignore = false;
    async function loadKeys() {
      try {
        const result = await api<{ data: ApiKey[] }>('/v1/keys', { method: 'GET' });
        if (!ignore) setKeys(result.data);
      } catch (error) {
        if (!ignore) setLoadError(getApiError(error).message || '无法加载 API Key。');
      } finally {
        if (!ignore) setLoading(false);
      }
    }
    loadKeys();
    return () => { ignore = true; };
  }, [api, reload]);

  function closeCreateDialog() {
    if (creating) return;
    setCreateOpen(false);
    setName('');
    setCreatedKey(null);
  }

  function changeCreateOpen(open: boolean) {
    if (open) {
      setCreateOpen(true);
    } else if (!createdKey) {
      closeCreateDialog();
    }
  }

  async function createKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating || createdKey) return;
    if (!name.trim()) {
      showToast('请填写名称。', { kind: 'error' });
      return;
    }
    setCreating(true);
    try {
      const result = await api<{ api_key: ApiKey & { key: string } }>('/v1/keys', { method: 'POST', body: { name: name.trim() } });
      setCreatedKey(result.api_key.key);
      reloadKeys();
    } catch (error) {
      showToast(getApiError(error).message || '创建失败，请重试。', { kind: 'error' });
    } finally {
      setCreating(false);
    }
  }

  async function revokeKey() {
    if (!selectedKey || revoking) return;
    setRevoking(true);
    try {
      const result = await api<{ api_key: ApiKey }>(`/v1/keys/${encodeURIComponent(selectedKey.id)}`, { method: 'DELETE' });
      showToast(`已撤销「${selectedKey.name}」。`, { kind: 'success' });
      if (selectedKey.id === apiKey.id) onSignOut();
      else {
        setKeys((previous) => previous.map((key) => key.id === selectedKey.id ? result.api_key : key));
        reloadKeys();
      }
      setSelectedKey(null);
    } catch (error) {
      showToast(getApiError(error).message || '撤销失败，请重试。', { kind: 'error' });
    } finally {
      setRevoking(false);
    }
  }

  return (
    <Dialog open={createOpen} onOpenChange={changeCreateOpen}>
    <section className="min-w-0 space-y-4">
      <PageHeading title="API Key" icon={KeyRound} description="每个密钥对应一个设备。打印密钥可打印并查看自己的日志；管理密钥还可管理设备和密钥。">
        <div className="flex flex-wrap gap-2">
          <Button ref={refreshTrigger} type="button" variant="outline" size="icon" aria-label="刷新密钥" title="刷新密钥" onClick={reloadKeys}>
            <RefreshCw aria-hidden="true" className={loading ? 'motion-safe:animate-spin' : undefined} />
          </Button>
          <DialogTrigger asChild><Button type="button"><Plus aria-hidden="true" />创建打印密钥</Button></DialogTrigger>
        </div>
      </PageHeading>
      <ToastMessage message={loadError && `API Key 加载失败：${loadError}`} />
      <Card className="min-w-0 gap-0 py-0">
        {keys.length ? <DataTable label="API Key" headings={['名称', '密钥', '类型', '创建时间', '最后使用', '操作']} centerLastColumn>
          {keys.map((key) => <tr key={key.id}>
            <td className={keyCellClassName}><span className="font-medium">{key.name}</span>{key.id === apiKey.id && <span className="ml-2 text-xs text-muted-foreground">当前</span>}</td>
            <td className={`${keyCellClassName} whitespace-nowrap font-mono`}>{key.prefix}…</td>
            <td className={`${keyCellClassName} whitespace-nowrap`}>{key.role === 'admin' ? '管理' : '打印'}</td>
            <td className={`${keyCellClassName} whitespace-nowrap tabular-nums`}>{formatDateTime(key.created_at)}</td>
            <td className={`${keyCellClassName} whitespace-nowrap tabular-nums`}>{key.last_used_at ? formatDateTime(key.last_used_at) : '未使用'}</td>
            <td className={keyCellClassName}>
              {key.revoked_at ? <span className="inline-flex h-8 items-center align-middle whitespace-nowrap text-muted-foreground">已撤销</span> : (
                <Button type="button" variant="destructive-ghost" size="sm" className="align-middle" onClick={(event) => {
                  revokeTrigger.current = event.currentTarget;
                  setSelectedKey(key);
                }}>撤销</Button>
              )}
            </td>
          </tr>)}
        </DataTable> : <p className="p-10 text-center text-sm text-muted-foreground" role="status">{loading ? '正在加载 API Key…' : loadError ? '刷新后重试' : '暂无 API Key'}</p>}
      </Card>

        <DialogContent showCloseButton={!createdKey}>
          <DialogHeader>
            <DialogTitle>{createdKey ? '打印密钥已创建' : '创建打印密钥'}</DialogTitle>
            <DialogDescription>{createdKey ? '请先复制并保存密钥。点击「完成」后无法再次查看。' : '日志中会以密钥名称标识调用来源。'}</DialogDescription>
          </DialogHeader>
          {createdKey ? <div className="space-y-4">
            <div className={fieldClassName}>
              <Label htmlFor="created-print-key">API Key</Label>
              <Textarea id="created-print-key" autoFocus readOnly value={createdKey} className="min-h-24 break-all font-mono" />
            </div>
            <DialogFooter><CopyButton text={createdKey} label="复制密钥" /><Button type="button" onClick={closeCreateDialog}>完成</Button></DialogFooter>
          </div> : <form className="space-y-4" onSubmit={createKey}>
            <div className={fieldClassName}>
              <Label htmlFor="new-print-key-name">名称</Label>
              <Input id="new-print-key-name" required maxLength={32} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
            </div>
            <DialogFooter><Button type="button" variant="outline" disabled={creating} onClick={closeCreateDialog}>取消</Button><Button type="submit" disabled={creating}>{creating ? '正在创建…' : '创建'}</Button></DialogFooter>
          </form>}
        </DialogContent>

      <Dialog open={Boolean(selectedKey)} onOpenChange={(open) => { if (!open && !revoking) setSelectedKey(null); }}>
        <DialogContent onOpenAutoFocus={(event) => {
          event.preventDefault();
          revokeCancel.current?.focus();
        }} onCloseAutoFocus={(event) => {
          event.preventDefault();
          const trigger = revokeTrigger.current?.isConnected ? revokeTrigger.current : refreshTrigger.current;
          trigger?.focus();
        }}>
          <DialogHeader>
            <DialogTitle>撤销「{selectedKey?.name}」？</DialogTitle>
            <DialogDescription>{selectedKey?.id === apiKey.id
              ? '撤销后将退出当前设备，此管理密钥立即失效且无法恢复。要恢复管理权限，请在「绑定 / 重设密钥」中重新验证设备。重设成功后，该设备现有的打印密钥也会被撤销。'
              : '使用此密钥的调用会立即失败，且无法恢复。'}</DialogDescription>
          </DialogHeader>
          <DialogFooter><Button ref={revokeCancel} type="button" variant="outline" disabled={revoking} onClick={() => setSelectedKey(null)}>取消</Button><Button type="button" variant="destructive" disabled={revoking} onClick={revokeKey}>{revoking ? '正在撤销…' : '撤销密钥'}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
    </Dialog>
  );
}

export function KeysPage(props: PageProps) {
  if (!props.device || !props.apiKey || !props.isAdmin) return null;
  return <DeviceKeys key={`${props.device.id}:${props.apiKey.id}`} {...props} />;
}
