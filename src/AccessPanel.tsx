import { useEffect, useId, useRef, useState } from 'react'
import type { ChangeEvent, ComponentProps, FormEvent } from 'react'
import { ArrowRight, CircleCheck, ClipboardPaste, Copy, Eye, EyeOff, KeyRound, Link2, Printer, ShieldCheck, TriangleAlert } from 'lucide-react'
import ThemeControl from '@/components/ThemeControl'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { ToastMessage, useToast } from '@/components/ui/toast'
import { getApiError, request } from '@/lib/api'
import type { IssuedIdentity, Session, VerificationChallenge } from '@/lib/contracts'
import { getSessionKeyDetails, groupSessionsByDevice } from '@/lib/sessions'
import type { SavedDevice } from '@/lib/sessions'

const emptyDevice = { name: '', sn: '', sid: '', account_type: '2', account_id: '', sub_account_id: '' }
const accountFields = [['account_type', '账号类型'], ['account_id', '商户账号 ID'], ['sub_account_id', '子账号 ID']] as const

type DeviceForm = typeof emptyDevice
type AccessAction = 'login' | 'print' | 'verify'
type RunAccessAction = (action: AccessAction, task: () => Promise<void>) => Promise<void>
type AccessPanelProps = {
  sessions: Session[]
  onLogin: (key: string) => Promise<void>
  onEnter: (issued: IssuedIdentity) => void
  initialError: string
}

function parseObject(text: string): Record<string, unknown> | undefined {
  const value: unknown = JSON.parse(text)
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  return undefined
}

type FormFieldProps = ComponentProps<'input'> & { label: string; secret?: boolean }

function FormField({ label, secret, ...props }: FormFieldProps) {
  const inputId = useId()
  const [visible, setVisible] = useState(false)
  return <div className="grid min-w-0 gap-2">
    <Label htmlFor={inputId}>{label}</Label>
    <div className="relative">
      <Input id={inputId} autoComplete="off" {...props} type={secret && !visible ? 'password' : 'text'} className={secret ? 'pr-11 font-mono' : props.className} />
      {secret && <Button type="button" variant="ghost" size="icon-sm" className="absolute inset-y-0 right-0.5 my-auto" aria-label={`${visible ? '隐藏' : '显示'} ${label}`} aria-pressed={visible} onClick={() => setVisible(!visible)}>{visible ? <EyeOff /> : <Eye />}</Button>}
    </div>
  </div>
}

function ImportDevice({ onImport }: { onImport: (fields: Partial<DeviceForm>) => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const showToast = useToast()
  function fill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    event.stopPropagation()
    let payload: ReturnType<typeof parseObject>
    try { payload = parseObject(text) } catch { showToast('内容不是有效的 JSON，请粘贴完整的打印请求。', { kind: 'error' }); return }
    if (!payload?.device_sn || !payload.sid || !/^\d+$/.test(String(payload.account_type))) {
      showToast('请确认打印请求包含 device_sn、sid 和 account_type。', { kind: 'error' }); return
    }
    onImport({ sn: String(payload.device_sn), sid: String(payload.sid), account_type: String(payload.account_type), account_id: String(payload.account_id ?? ''), sub_account_id: String(payload.sub_account_id ?? '') })
    setText(''); setOpen(false)
  }
  return <Dialog open={open} onOpenChange={value => { setOpen(value); setText('') }}>
    <DialogTrigger asChild><Button type="button" variant="outline"><ClipboardPaste />从 JSON 填充</Button></DialogTrigger>
    <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto"><DialogHeader><DialogTitle>从打印请求填充设备信息</DialogTitle><DialogDescription>粘贴小票机的打印请求 JSON。</DialogDescription></DialogHeader>
      <form className="grid gap-4" onSubmit={fill}>
        <Textarea aria-label="打印请求 JSON" autoFocus value={text} onChange={event => setText(event.target.value)} className="min-h-40 max-h-[45dvh] overflow-y-auto font-mono" />
        <DialogFooter><Button type="submit">填充</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

function IssuedKey({ issued, onEnter }: { issued: IssuedIdentity; onEnter: AccessPanelProps['onEnter'] }) {
  const showToast = useToast()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
    function warnBeforeLeaving(event: BeforeUnloadEvent) { event.preventDefault() }
    window.addEventListener('beforeunload', warnBeforeLeaving)
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving)
  }, [])

  return <section className="grid gap-4" aria-labelledby="issued-title">
    <h2 ref={heading} tabIndex={-1} id="issued-title" className="flex items-center gap-2 text-lg font-semibold"><CircleCheck aria-hidden="true" className="size-5 text-success" />{issued.created_device ? '设备已绑定' : '密钥已重设'}</h2>
    <p className="wrap-anywhere text-sm text-muted-foreground">{issued.device.name}（<span className="font-mono">{issued.device.id}</span>）</p>
    <Label htmlFor="issued-key">新管理密钥</Label>
    <div className="flex gap-2"><Input id="issued-key" className="font-mono" readOnly value={issued.api_key.key} onFocus={event => event.target.select()} /><Button aria-label="复制管理密钥" variant="outline" size="icon" onClick={async () => {
      try { await navigator.clipboard.writeText(issued.api_key.key); showToast('已复制。', { kind: 'success' }) } catch { showToast('复制失败，请选中密钥后复制。', { kind: 'error' }) }
    }}><Copy /></Button></div>
    <p className="text-sm text-muted-foreground">请保存密钥，离开后无法再次查看。{!issued.created_device && '请为各调用方创建新的打印密钥。'}</p>
    <Button onClick={() => onEnter(issued)}>进入控制台<ArrowRight /></Button>
  </section>
}

function PairDevice({ action, runAction, onIssued }: { action: AccessAction | null; runAction: RunAccessAction; onIssued: (issued: IssuedIdentity) => void }) {
  const [device, setDevice] = useState(emptyDevice)
  const [challenge, setChallenge] = useState<(VerificationChallenge & { resendAt: number; invalid?: boolean }) | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const [code, setCode] = useState('')
  const [keyName, setKeyName] = useState('管理密钥')
  const showToast = useToast()
  const [now, setNow] = useState(Date.now)
  const busy = action !== null
  useEffect(() => {
    if (!challenge) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [challenge])

  function update(fields: Partial<DeviceForm>) { setDevice(previous => ({ ...previous, ...fields })); setConfirmReset(false) }
  function input(field: keyof DeviceForm) { return { value: device[field], onChange: (event: ChangeEvent<HTMLInputElement>) => update({ [field]: event.target.value }) } }
  function printCode() {
    if (challenge && Date.now() < challenge.resendAt) return
    return runAction('print', async () => {
      try {
        const result = await request<VerificationChallenge>('/v1/devices', { method: 'POST', body: { ...device, ...(confirmReset ? { confirm_reset: true } : {}) } })
        const time = Date.now()
        setChallenge({ ...result, resendAt: time + 60000 }); setNow(time); setCode('')
      } catch (failure) {
        const requestError = getApiError(failure)
        if (requestError.code === 'key_reset_confirmation_required') {
          setChallenge(null); setCode(''); setConfirmReset(true)
        } else showToast(requestError.message, { kind: 'error' })
      }
    })
  }
  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!challenge || challenge.invalid || Date.now() >= Date.parse(challenge.expires_at)) return
    return runAction('verify', async () => {
      try {
        const result = await request<IssuedIdentity>(`/v1/verifications/${encodeURIComponent(challenge.verification_id)}/confirm`, { method: 'POST', body: { code, key_name: keyName } })
        onIssued(result)
      } catch (failure) {
        const requestError = getApiError(failure)
        if (requestError.status === 410) {
          setChallenge({ ...challenge, invalid: true }); setCode('')
        }
        showToast(requestError.message, { kind: 'error' })
      }
    })
  }

  const isReset = confirmReset || challenge?.existing_device
  const resendSeconds = challenge ? Math.max(0, Math.ceil((challenge.resendAt - now) / 1000)) : 0
  const expired = challenge !== null && (challenge.invalid || now >= Date.parse(challenge.expires_at))
  const warning = <p role="alert" className="flex items-start gap-2 rounded-md bg-warning-surface px-3 py-2.5 text-sm text-warning"><TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />此设备已绑定。验证成功后，这台设备的全部旧密钥立即失效，使用它们的打印服务需更换密钥。设备 ID 和历史日志保留。</p>
  return <div className="grid gap-4">
    {challenge ? <form onSubmit={verify} className="grid gap-4">
      <div className="flex items-center justify-between"><h2 className="font-semibold">{isReset ? '验证并重设密钥' : '验证设备'}</h2><Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setChallenge(null); setConfirmReset(false) }}>修改设备信息</Button></div>
      {isReset && warning}
      <div className="grid gap-1 text-sm text-muted-foreground">
        <p className="wrap-anywhere">{device.name || `尾号 ${device.sn.slice(-4)} 的设备`}</p>
        <p>{expired ? '请重新打印验证码。' : `验证码有效至 ${new Date(challenge.expires_at).toLocaleTimeString('zh-CN', { hour12: false })}。`}</p>
      </div>
      <FormField key={challenge.verification_id} label="小票上的 6 位验证码" autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" disabled={busy || expired} required value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} className="text-center font-mono text-xl tracking-[.35em]" />
      <FormField label="密钥名称" value={keyName} maxLength={32} disabled={busy} onChange={event => setKeyName(event.target.value)} />
      <div className="flex flex-wrap justify-between gap-2"><Button type="button" variant="outline" disabled={busy || resendSeconds > 0} onClick={printCode}><Printer aria-hidden="true" />{action === 'print' ? '正在发送…' : '重新打印'}{resendSeconds > 0 && `（${resendSeconds}s）`}</Button><Button type="submit" variant={isReset ? 'destructive' : 'default'} disabled={busy || expired}><ShieldCheck aria-hidden="true" />{action === 'verify' ? '处理中…' : isReset ? '验证并重设全部密钥' : '验证并创建密钥'}</Button></div>
    </form> : <form onSubmit={event => { event.preventDefault(); printCode() }}>
      <fieldset disabled={busy} className="grid gap-4">
        <FormField label="设备名称" placeholder="例如：前台" maxLength={32} {...input('name')} />
        <FormField label="设备 SN" required maxLength={64} className="font-mono" {...input('sn')} />
        <FormField label="设备 SID" required secret maxLength={512} {...input('sid')} />
        <div className="grid gap-3 sm:grid-cols-3">
          {accountFields.map(([field, label]) => <FormField key={field} label={label} title={field} inputMode="numeric" pattern="[0-9]+" required={field === 'account_type' || Number(device.account_type) === 4} {...input(field)} />)}
        </div>
        {confirmReset && warning}
        <div className="flex flex-wrap justify-between gap-2"><ImportDevice onImport={update} /><Button type="submit" variant={confirmReset ? 'destructive' : 'default'}><Printer />{action === 'print' ? '正在发送…' : confirmReset ? '打印重设验证码' : '打印验证码'}</Button></div>
      </fieldset>
    </form>}
  </div>
}

function SavedDeviceKeys({ savedDevice, disabled, onLogin }: { savedDevice: SavedDevice; disabled: boolean; onLogin: (key: string) => void }) {
  const headingId = useId()
  return <section className="grid min-w-0 rounded-xl border bg-card text-card-foreground" aria-labelledby={headingId}>
    <div className="flex min-w-0 items-center gap-3 border-b px-4 py-3">
      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground">
        <span className="flex h-5 w-4 justify-center rounded-[5px] border-[1.5px] border-current pt-2.5">
          <span className="h-px w-2 rounded-full bg-current" />
        </span>
      </span>
      <div className="min-w-0">
        <h3 id={headingId} className="wrap-anywhere text-sm font-semibold">{savedDevice.deviceName || '未命名设备'}</h3>
        <p className="wrap-anywhere font-mono text-xs text-muted-foreground">{savedDevice.deviceId}</p>
      </div>
    </div>
    <div className="grid gap-0.5 p-1.5">
      {savedDevice.sessions.map(session => {
        const keyDetails = getSessionKeyDetails(session).join(' · ')
        return <Button key={session.key} type="button" variant="ghost" size="sm" className="h-auto min-h-11 min-w-0 justify-start gap-2 rounded-md py-2 text-left" disabled={disabled} onClick={() => onLogin(session.key)}>
          <KeyRound aria-hidden="true" className="size-4 text-muted-foreground" />
          <span className="grid min-w-0 flex-1 gap-0.5 wrap-anywhere whitespace-normal">
            <span>{session.keyName || 'API Key'}</span>
            {keyDetails && <span className="text-xs font-normal text-muted-foreground">{keyDetails}</span>}
          </span>
          <ArrowRight aria-hidden="true" className="size-4" />
        </Button>
      })}
    </div>
  </section>
}

export default function AccessPanel({ sessions, onLogin, onEnter, initialError }: AccessPanelProps) {
  const [key, setKey] = useState('')
  const showToast = useToast()
  const [action, setAction] = useState<AccessAction | null>(null)
  const [issued, setIssued] = useState<IssuedIdentity | null>(null)
  const actionRef = useRef<AccessAction | 'issued' | null>(null)
  const busy = action !== null
  const showSavedDevices = !issued && sessions.length > 0

  async function runAction(nextAction: AccessAction, task: () => Promise<void>) {
    if (actionRef.current !== null) return
    actionRef.current = nextAction
    setAction(nextAction)
    try { await task() } finally {
      if (actionRef.current === nextAction) {
        actionRef.current = null
        setAction(null)
      }
    }
  }

  function login(value: string) {
    return runAction('login', async () => {
      try { await onLogin(value.trim()) } catch (failure) { showToast(getApiError(failure).message, { kind: 'error' }) }
    })
  }

  function showIssued(result: IssuedIdentity) {
    actionRef.current = 'issued'
    setIssued(result)
  }
  return <main className={`mx-auto grid w-full gap-6 px-4 py-6 sm:gap-8 sm:px-6 sm:py-10 ${showSavedDevices ? 'max-w-6xl' : 'max-w-xl'}`}>
    <ToastMessage message={initialError} />
    <header className="masthead flex items-center justify-between gap-3 rounded-xl px-4 py-3 sm:px-5">
      <h1 className="flex items-center gap-2.5 text-lg font-semibold tracking-tight sm:text-xl"><span className="brand-mark"><Printer aria-hidden="true" className="size-5" /></span>小票机打印台</h1>
      <ThemeControl />
    </header>
    {issued ? <Card><CardContent><IssuedKey issued={issued} onEnter={onEnter} /></CardContent></Card> : <>
      {showSavedDevices && <section aria-labelledby="saved-keys-heading" className="grid min-w-0 gap-3">
        <h2 id="saved-keys-heading" className="font-semibold">已保存的密钥</h2>
        <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {groupSessionsByDevice(sessions).map(savedDevice => <SavedDeviceKeys key={savedDevice.deviceId} savedDevice={savedDevice} disabled={busy} onLogin={login} />)}
        </div>
      </section>}
      <Card className="w-full max-w-xl"><CardContent>
        <Tabs defaultValue={initialError ? 'login' : 'pair'}>
          <TabsList className="mb-4 w-full group-data-[orientation=horizontal]/tabs:h-11"><TabsTrigger value="pair" disabled={busy}><Link2 aria-hidden="true" />绑定 / 重设密钥</TabsTrigger><TabsTrigger value="login" disabled={busy}><KeyRound aria-hidden="true" />使用 API Key</TabsTrigger></TabsList>
          <TabsContent value="pair" forceMount className="data-[state=inactive]:hidden"><PairDevice action={action} runAction={runAction} onIssued={showIssued} /></TabsContent>
          <TabsContent value="login"><form onSubmit={event => { event.preventDefault(); login(key) }}><fieldset disabled={busy} className="grid gap-4"><FormField secret label="API Key" required value={key} onChange={event => setKey(event.target.value)} /><Button>{action === 'login' ? '正在验证…' : '进入控制台'}<ArrowRight aria-hidden="true" /></Button></fieldset></form></TabsContent>
        </Tabs>
      </CardContent></Card>
    </>}
  </main>
}
