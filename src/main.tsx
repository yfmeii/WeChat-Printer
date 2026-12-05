import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { BookOpen, KeyRound, LoaderCircle, LogOut, Plus, Printer, ScrollText, SlidersHorizontal } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { NativeSelect } from '@/components/ui/native-select'
import { ToastMessage, ToastProvider, useToast } from '@/components/ui/toast'
import ThemeControl from '@/components/ThemeControl'
import AccessPanel from '@/AccessPanel'
import { DevicePage, DocsPage, KeysPage, LogsPage } from '@/console/Pages'
import PrintPage from '@/receipt/PrintPage'
import { getApiError, request } from '@/lib/api'
import type { ApiClient, ApiRequestOptions, Identity, PageProps, Session } from '@/lib/contracts'
import { createSessionStore, formatSessionKey } from '@/lib/sessions'
import './theme.css'

type Route = {
  path: string
  title: string
  icon: LucideIcon
  page?: ComponentType<PageProps>
  admin?: boolean
}

const printRoute: Route = { path: 'print', title: '打印', icon: Printer }
const routes: Route[] = [
  printRoute,
  { path: 'logs', title: '日志', icon: ScrollText, page: LogsPage },
  { path: 'device', title: '设备', icon: SlidersHorizontal, page: DevicePage, admin: true },
  { path: 'keys', title: 'API Key', icon: KeyRound, page: KeysPage, admin: true },
  { path: 'docs', title: 'API 文档', icon: BookOpen, page: DocsPage },
]

function navigate(path: string) { location.hash = `/${path}` }
function readRoute() { return location.hash.replace(/^#\/?/, '') || 'print' }

type WorkspaceProps = Pick<PageProps, 'api' | 'onRefreshDevice' | 'onSignOut'> & {
  identity: Identity & { key: string }
  sessions: Session[]
  storageWarning: string
  onLogin: (key: string) => Promise<void>
  onAddDevice: () => void
}

function Workspace({ identity, sessions, storageWarning, api, onLogin, onAddDevice, onRefreshDevice, onSignOut }: WorkspaceProps) {
  const { device, api_key: apiKey } = identity
  const [route, setRoute] = useState(readRoute)
  const showToast = useToast()
  const [switching, setSwitching] = useState(false)
  const headerRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const header = headerRef.current
    const workspace = header?.parentElement
    if (!header || !workspace) return

    const updateHeaderHeight = () => {
      workspace.style.setProperty('--workspace-header-height', `${header.offsetHeight}px`)
    }
    updateHeaderHeight()
    const observer = new ResizeObserver(updateHeaderHeight)
    observer.observe(header)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const changeRoute = () => setRoute(readRoute())
    window.addEventListener('hashchange', changeRoute)
    return () => window.removeEventListener('hashchange', changeRoute)
  }, [])
  const isAdmin = apiKey.role === 'admin'
  const allowedRoutes = routes.filter(item => !item.admin || isAdmin)
  const routePath = route.split('?', 1)[0]
  const current = allowedRoutes.find(item => item.path === routePath) || printRoute
  const ActivePage = current.page
  const activeSessionIndex = sessions.findIndex(session => session.key === identity.key)
  const pageProps: PageProps = { api, device, apiKey, isAdmin, onSignOut, onRefreshDevice, onNavigate: navigate }
  return <div>
    <header ref={headerRef} className="sticky inset-x-0 top-0 z-30 border-b bg-card shadow-sm">
      <div className="masthead border-t-2 border-t-signal">
        <div className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2.5 px-4 py-3 sm:grid-cols-[1fr_auto_minmax(9rem,15rem)_auto] sm:gap-x-3 sm:px-6">
          <a href="#/print" className="inline-flex w-fit items-center gap-2.5 rounded-lg font-semibold whitespace-nowrap"><span className="brand-mark"><Printer aria-hidden="true" className="size-5" /></span>小票机打印台</a>
          <div className="justify-self-end"><ThemeControl /></div>
          <div className="relative grid min-w-0">
            <NativeSelect aria-label="当前设备和密钥" value={activeSessionIndex} disabled={switching} className="h-10 rounded-lg border-masthead-line bg-masthead text-masthead-foreground sm:ps-9" onChange={async event => {
              const selected = sessions[Number(event.target.value)]
              if (!selected) return
              setSwitching(true)
              try { await onLogin(selected.key) } catch (failure) { showToast(getApiError(failure).message, { kind: 'error' }) } finally { setSwitching(false) }
            }}>{sessions.map((session, index) => <option key={index} value={index}>{session.deviceName || session.deviceId}：{formatSessionKey(session)}</option>)}</NativeSelect>
            <Printer aria-hidden="true" className="pointer-events-none absolute inset-y-0 start-3 my-auto hidden size-4 text-signal sm:block" />
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-signal px-2.5 text-sm font-semibold whitespace-nowrap text-masthead hover:bg-signal/90 disabled:opacity-60 sm:px-3" onClick={onAddDevice} disabled={switching}><Plus aria-hidden="true" className="size-4" />设备接入</button>
            <Dialog><DialogTrigger asChild><button type="button" className="masthead-button" aria-label="移除当前登录密钥" title="移除当前登录密钥" disabled={switching}><LogOut aria-hidden="true" className="size-5" /></button></DialogTrigger>
              <DialogContent><DialogHeader><DialogTitle>移除密钥「{apiKey.name}」并退出？</DialogTitle><DialogDescription>只从此浏览器移除该密钥，不撤销它。再次使用该密钥登录时需重新输入。</DialogDescription></DialogHeader><DialogFooter><DialogClose asChild><Button variant="outline">取消</Button></DialogClose><Button onClick={onSignOut}>移除并退出</Button></DialogFooter></DialogContent>
            </Dialog>
          </div>
        </div>
      </div>
      <nav aria-label="控制台" className="mx-auto flex max-w-7xl gap-1.5 overflow-x-auto px-4 py-2 sm:px-6">{allowedRoutes.map(({path, title, icon: Icon}) => <a key={path} href={`#/${path}`} aria-current={path === current.path ? 'page' : undefined} className={cn('flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-3 text-sm font-medium outline-offset-[-2px]', path === current.path ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}><Icon aria-hidden="true" className="size-[18px]" />{title}</a>)}</nav>
    </header>
    <main className="mx-auto grid max-w-7xl gap-5 px-4 py-6 sm:px-6 sm:py-8">
      <ToastMessage message={storageWarning} />
      {current.path === 'print' && <PrintPage {...pageProps} />}
      {ActivePage && <ActivePage {...pageProps} />}
    </main>
  </div>
}

function App() {
  const [sessionStore] = useState(createSessionStore)
  const [sessions, setSessions] = useState(sessionStore.read)
  const [identity, setIdentity] = useState<(Identity & { key: string }) | null>(null)
  const [restoring, setRestoring] = useState(true)
  const [message, setMessage] = useState('')
  const activeKey = useRef('')
  const loginSequence = useRef(0)

  const enter = useCallback((key: string, result: Identity, replacesDeviceKeys = false) => {
    const update = sessionStore.remember(key, result, replacesDeviceKeys)
    setSessions(update.sessions)
    activeKey.current = key
    setIdentity({ key, device: result.device, api_key: result.api_key })
    setMessage(update.persisted ? '' : '无法保存登录信息。请在关闭页面前保留密钥。')
  }, [sessionStore])

  const login = useCallback(async (key: string) => {
    const sequence = ++loginSequence.current
    let result: Identity
    try { result = await request<Identity>('/v1/me', { key }) } catch (failure) {
      if (sequence === loginSequence.current && getApiError(failure).status === 401) {
        setSessions(sessionStore.forget(key).sessions)
      }
      throw failure
    }
    if (sequence === loginSequence.current) enter(key, result)
  }, [enter, sessionStore])

  useEffect(() => {
    const key = sessionStore.read()[0]?.key
    if (key) login(key).catch((failure: unknown) => setMessage(getApiError(failure).message)).finally(() => setRestoring(false))
    else setRestoring(false)
  }, [login, sessionStore])

  const exit = useCallback((reason = '', forget = true) => {
    ++loginSequence.current
    if (forget) {
      const update = sessionStore.forget(activeKey.current)
      setSessions(update.sessions)
      if (!update.persisted) reason += '已退出，但无法从此浏览器移除保存的密钥。'
    }
    activeKey.current = ''; setIdentity(null); setMessage(reason)
  }, [sessionStore])
  const key = identity?.key
  const api = useMemo<ApiClient>(() => {
    function authenticatedRequest(path: string, options: ApiRequestOptions & { raw: true }): Promise<Response>
    function authenticatedRequest<Result = unknown>(path: string, options?: ApiRequestOptions & { raw?: false }): Promise<Result>
    async function authenticatedRequest(path: string, options?: ApiRequestOptions & { raw?: boolean }): Promise<unknown> {
      if (!key || key !== activeKey.current) throw new Error('设备已切换，请在当前设备重新操作。')
      const { raw, ...requestOptions } = options ?? {}
      try {
        if (raw) return await request(path, { ...requestOptions, key, raw: true })
        return await request(path, { ...requestOptions, key })
      } catch (failure) {
        if (getApiError(failure).status === 401 && key === activeKey.current) exit('当前密钥已失效，请使用新密钥登录。')
        throw failure
      }
    }
    return authenticatedRequest
  }, [key, exit])
  const refresh = useCallback(async () => {
    const result = await api<Identity>('/v1/me')
    if (key && key === activeKey.current) enter(key, result)
    return result
  }, [key, api, enter])

  if (restoring) return <p className="flex items-center gap-2 p-6 text-sm text-muted-foreground" role="status"><LoaderCircle aria-hidden="true" className="size-4 text-primary motion-safe:animate-spin" />正在连接设备…</p>
  if (!identity) return <AccessPanel sessions={sessions} onLogin={login} onEnter={issued => {
    ++loginSequence.current
    navigate('print'); enter(issued.api_key.key, issued, !issued.created_device)
  }} initialError={message} />
  return <Workspace key={identity.api_key.id} identity={identity} sessions={sessions} storageWarning={message} api={api} onLogin={login} onAddDevice={() => exit('', false)} onRefreshDevice={refresh} onSignOut={() => exit()} />
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing application root element.')
createRoot(root).render(<ToastProvider><App /></ToastProvider>)
