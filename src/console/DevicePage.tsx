import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowRight, ChevronDown, Eye, EyeOff, Fingerprint, KeyRound, LoaderCircle, Pencil, Printer, Save, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getApiError } from '@/lib/api';
import type { Device, PageProps, VerificationChallenge } from '@/lib/contracts';
import { useToast } from '@/components/ui/toast';
import { CopyButton, fieldClassName, formatDateTime, PageHeading } from './page-ui';

type RenameDeviceProps = Pick<PageProps, 'api' | 'onRefreshDevice'> & { name: string };
type SidUpdateProps = Pick<PageProps, 'api' | 'device' | 'onRefreshDevice'>;

interface SidCredentials {
  sid: string;
  account_type: string;
  account_id: string;
  sub_account_id: string;
}

interface PendingVerification {
  id: string;
  expiresAt: number;
}

function RenameDevice({ api, name: currentName, onRefreshDevice }: RenameDeviceProps) {
  const [name, setName] = useState(currentName);
  const [saving, setSaving] = useState(false);
  const showToast = useToast();

  async function renameDevice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) {
      showToast('请填写设备名称。', { kind: 'error' });
      return;
    }
    setSaving(true);
    try {
      await api('/v1/device', { method: 'PATCH', body: { name: name.trim() } });
      setName(name.trim());
      showToast('设备名称已保存。', { kind: 'success' });
      try {
        await onRefreshDevice();
      } catch {
        showToast('设备信息刷新失败，请重新打开控制台。', { kind: 'error' });
      }
    } catch (requestError) {
      showToast(getApiError(requestError).message || '保存失败，请重试。', { kind: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return <Card>
    <CardHeader><CardTitle className="flex items-center gap-2"><Pencil aria-hidden="true" className="size-5 text-primary" />设备名称</CardTitle></CardHeader>
    <CardContent>
      <form className="space-y-3" onSubmit={renameDevice}>
        <div className="flex flex-wrap items-end gap-2">
          <div className={`${fieldClassName} grow`}>
            <Label className="sr-only" htmlFor="console-device-name">设备名称</Label>
            <Input id="console-device-name" required maxLength={32} autoComplete="off" disabled={saving} value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <Button type="submit" variant="outline" size="icon" aria-label="保存设备名称" title="保存设备名称" disabled={saving} aria-busy={saving}>
            {saving ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : <Save aria-hidden="true" />}
          </Button>
        </div>
      </form>
    </CardContent>
  </Card>;
}

function DeviceDetails({ device }: { device: Device }) {
  const [expanded, setExpanded] = useState(false);
  const toggleLabel = expanded ? '收起设备信息' : '展开设备信息';
  const fields: [label: string, value: string | number | null | undefined][] = [
    ['设备 ID', device.id],
    ['设备 SN', device.sn],
    ['SID', device.sid_masked],
    ['账号类型', device.account_type],
    ['账号 ID', device.account_id],
    ['子账号 ID', device.sub_account_id],
    ['最近验证', formatDateTime(device.verified_at)],
  ];

  return <Card>
    <CardHeader className="flex flex-row items-center justify-between gap-2">
      <CardTitle className="flex items-center gap-2"><Printer aria-hidden="true" className="size-5 text-primary" />设备信息</CardTitle>
      <Button type="button" size="icon-sm" variant="ghost" aria-label={toggleLabel} title={toggleLabel} aria-expanded={expanded} aria-controls="console-device-details" onClick={() => setExpanded((previous) => !previous)}>
        <ChevronDown aria-hidden="true" className={expanded ? 'rotate-180' : undefined} />
      </Button>
    </CardHeader>
    <div id="console-device-details" hidden={!expanded}>
      {expanded && <CardContent>
        <dl className="divide-y">
          {fields.map(([label, value]) => <div key={label} className="grid min-h-10 grid-cols-[7rem_minmax(0,1fr)] items-center gap-2 py-1 text-sm">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="flex flex-wrap items-center gap-1 break-all font-mono">
              {value ?? '—'}
              {label === '设备 ID' && <CopyButton text={device.id} label="复制设备 ID" compact />}
            </dd>
          </div>)}
        </dl>
      </CardContent>}
    </div>
  </Card>;
}

function getVerificationRequestMessage(failure: unknown) {
  const error = getApiError(failure);
  if (error.code === 'sid_expired') return 'SID 已失效，请重新获取设备 SID。';
  if (error.code === 'printer_rejected' && error.details?.printer_errcode === 268697610) return `${error.message} 商家通设备需填写账号 ID 和子账号 ID。`;
  return error.message || '验证码未能打印，请重试。';
}

function SidUpdate({ api, device, onRefreshDevice }: SidUpdateProps) {
  const [credentials, setCredentials] = useState<SidCredentials | null>(null);
  const [showSid, setShowSid] = useState(false);
  const [verification, setVerification] = useState<PendingVerification | null>(null);
  const [secondsRemaining, setSecondsRemaining] = useState(0);
  const [code, setCode] = useState('');
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  const requiresAccountIds = Number(credentials?.account_type) === 4;

  useEffect(() => {
    if (!verification) return;
    const timer = setInterval(() => {
      const seconds = Math.max(0, Math.ceil((verification.expiresAt - Date.now()) / 1000));
      setSecondsRemaining(seconds);
      if (seconds === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [verification]);

  function startSidUpdate() {
    setCredentials({ sid: '', account_type: String(device.account_type ?? ''), account_id: device.account_id ?? '', sub_account_id: device.sub_account_id ?? '' });
  }

  function closeSidUpdate() {
    setCredentials(null);
    setShowSid(false);
    setVerification(null);
    setCode('');
  }

  function updateCredential(field: keyof SidCredentials, value: string) {
    setCredentials((previous) => previous && { ...previous, [field]: value });
  }

  async function printVerificationCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!credentials) return;
    const body: SidCredentials = {
      sid: String(credentials.sid).trim(),
      account_type: String(credentials.account_type).trim(),
      account_id: String(credentials.account_id).trim(),
      sub_account_id: String(credentials.sub_account_id).trim(),
    };
    if (requiresAccountIds && (!body.account_id || !body.sub_account_id)) {
      showToast('商家通设备需填写账号 ID 和子账号 ID。', { kind: 'error' });
      return;
    }
    if (!body.sid || !/^\d{1,10}$/.test(body.account_type) || !/^\d{0,20}$/.test(body.account_id) || !/^\d{0,20}$/.test(body.sub_account_id)) {
      showToast('请填写新 SID 和账号类型。账号类型、账号 ID 和子账号 ID 只能填写数字。', { kind: 'error' });
      return;
    }
    setBusy(true);
    try {
      const result = await api<VerificationChallenge>('/v1/device/verifications', { method: 'POST', body });
      const expiresAt = Date.parse(result.expires_at);
      setVerification({ id: result.verification_id, expiresAt });
      setSecondsRemaining(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
      setCredentials((previous) => previous && { ...previous, sid: '' });
      setShowSid(false);
    } catch (requestError) {
      showToast(getVerificationRequestMessage(requestError), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function confirmSidUpdate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verification) return;
    if (verification.expiresAt <= Date.now()) {
      setSecondsRemaining(0);
      return;
    }
    const normalizedCode = code.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(normalizedCode)) {
      showToast('请输入小票上的 6 位数字验证码。', { kind: 'error' });
      return;
    }
    setBusy(true);
    try {
      await api(`/v1/verifications/${encodeURIComponent(verification.id)}/confirm`, { method: 'POST', body: { code: normalizedCode } });
      closeSidUpdate();
      showToast('SID 已更新。', { kind: 'success' });
      try {
        await onRefreshDevice();
      } catch {
        showToast('设备信息刷新失败，请重新打开控制台。', { kind: 'error' });
      }
    } catch (requestError) {
      const apiError = getApiError(requestError);
      if (apiError.status === 410 || apiError.code === 'too_many_attempts' || apiError.code === 'verification_not_found') {
        setVerification((previous) => previous && { ...previous, expiresAt: 0 });
        setSecondsRemaining(0);
      }
      showToast(apiError.message || '验证失败，请重试。', { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  function returnToCredentials() {
    setVerification(null);
    setCode('');
  }

  const expired = secondsRemaining <= 0;
  const remainingTime = `${Math.floor(secondsRemaining / 60)}:${String(secondsRemaining % 60).padStart(2, '0')}`;

  return <Card>
    <CardHeader><CardTitle className="flex items-center gap-2"><Fingerprint aria-hidden="true" className="size-5 text-primary" />更新 SID</CardTitle><CardDescription>使用新 SID 打印验证码，确认后更新设备凭据。已有 API Key 保持有效。</CardDescription></CardHeader>
    <CardContent className="space-y-3">
      {!credentials && <Button type="button" variant="outline" disabled={busy} onClick={startSidUpdate}>填写新 SID</Button>}
      {credentials && !verification && <form className="space-y-4" onSubmit={printVerificationCode}>
        <div className={fieldClassName}>
          <Label htmlFor="console-new-sid">新 SID</Label>
          <div className="flex gap-2">
            <Input id="console-new-sid" autoFocus required maxLength={512} autoComplete="off" spellCheck={false} type={showSid ? 'text' : 'password'} value={credentials.sid} onChange={(event) => updateCredential('sid', event.target.value)} />
            <Button type="button" size="icon" variant="outline" aria-label={showSid ? '隐藏新 SID' : '显示新 SID'} onClick={() => setShowSid((previous) => !previous)}>{showSid ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}</Button>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className={fieldClassName}><Label htmlFor="console-new-account-type">账号类型</Label><Input id="console-new-account-type" required inputMode="numeric" maxLength={10} value={credentials.account_type} onChange={(event) => updateCredential('account_type', event.target.value)} /></div>
          <div className={fieldClassName}>
            <Label htmlFor="console-new-account-id">账号 ID{requiresAccountIds ? '' : '（选填）'}</Label>
            <Input id="console-new-account-id" required={requiresAccountIds} inputMode="numeric" maxLength={20} value={credentials.account_id} onChange={(event) => updateCredential('account_id', event.target.value)} />
          </div>
          <div className={fieldClassName}>
            <Label htmlFor="console-new-sub-account-id">子账号 ID{requiresAccountIds ? '' : '（选填）'}</Label>
            <Input id="console-new-sub-account-id" required={requiresAccountIds} inputMode="numeric" maxLength={20} value={credentials.sub_account_id} onChange={(event) => updateCredential('sub_account_id', event.target.value)} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}><Printer aria-hidden="true" />{busy ? '正在打印…' : '打印验证码'}</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={closeSidUpdate}>取消</Button>
        </div>
      </form>}
      {verification && <form className="space-y-4" onSubmit={confirmSidUpdate}>
        <div className={fieldClassName}>
          <Label htmlFor="console-sid-update-code">小票上的验证码</Label>
          <Input id="console-sid-update-code" autoFocus required disabled={expired} inputMode="numeric" autoComplete="one-time-code" aria-describedby="console-sid-code-validity" className="max-w-48 font-mono" value={code} onChange={(event) => setCode(event.target.value)} />
          <p id="console-sid-code-validity" className="text-sm text-muted-foreground">{expired ? '请返回重新打印验证码。' : `验证码剩余有效时间：${remainingTime}。`}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {expired ? <Button type="button" disabled={busy} onClick={returnToCredentials}>返回重新打印</Button> : <Button type="submit" disabled={busy}>{busy ? '正在验证…' : '验证并更新'}</Button>}
          <Button type="button" variant="outline" disabled={busy} onClick={closeSidUpdate}>关闭</Button>
        </div>
      </form>}
    </CardContent>
  </Card>;
}

export function DevicePage({ api, device, apiKey, isAdmin, onRefreshDevice, onNavigate }: PageProps) {
  if (!device || !isAdmin) return null;
  return <section key={`${device.id}:${apiKey?.id}`} className="max-w-3xl space-y-4">
    <PageHeading title="设备" icon={SlidersHorizontal} />
    <RenameDevice api={api} name={device.name} onRefreshDevice={onRefreshDevice} />
    <DeviceDetails device={device} />
    <SidUpdate api={api} device={device} onRefreshDevice={onRefreshDevice} />
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><KeyRound aria-hidden="true" className="size-5 text-primary" />重设设备密钥</CardTitle>
        <CardDescription>使用同一设备 SN 重新配对。验证码确认成功后，该设备的全部旧密钥（含打印密钥）失效；其他设备和已有日志不受影响。</CardDescription>
      </CardHeader>
      <CardContent><Button type="button" variant="outline" onClick={() => onNavigate('docs')}>查看重设步骤<ArrowRight aria-hidden="true" /></Button></CardContent>
    </Card>
  </section>;
}
