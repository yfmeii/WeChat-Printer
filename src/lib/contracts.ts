export interface ApiRequestOptions {
  method?: string
  body?: unknown
  key?: string
  signal?: AbortSignal
}

export interface ApiClient {
  (path: string, options: ApiRequestOptions & { raw: true }): Promise<Response>
  <Result = unknown>(path: string, options?: ApiRequestOptions & { raw?: false }): Promise<Result>
}

export interface Device {
  id: string
  name: string
  sn?: string
  sid_masked?: string
  account_type?: number
  account_id?: string | null
  sub_account_id?: string | null
  created_at?: string
  updated_at?: string
  verified_at?: string
}

export interface ApiKey {
  id: string
  name: string
  role: 'admin' | 'print'
  prefix: string
  created_at: string
  created_by_key_id: string | null
  last_used_at: string | null
  revoked_at: string | null
}

export interface Identity {
  device: Device
  api_key: ApiKey
}

export interface Session {
  deviceId: string
  deviceName: string
  key: string
  keyName: string
  role?: ApiKey['role']
  keyPrefix?: string
}

interface ReceiptStyle {
  justification: number
}

interface ReceiptColumnAlignment {
  column_width?: number
  style?: ReceiptStyle
}

export type ReceiptNode =
  | { text: { column: { value: string }[]; column_align: ReceiptColumnAlignment[] } }
  | { content: {
      column_align: ReceiptColumnAlignment[]
      lines: { linelist: { column: string[] }[] }
      maxcolumn: number
      style: ReceiptStyle & { height: number; width: number }
    } }
  | { icon: { type: number; value: string; style: ReceiptStyle } }

export interface PageProps {
  api: ApiClient
  device: Device
  apiKey: ApiKey
  isAdmin: boolean
  onSignOut: () => void
  onRefreshDevice: () => Promise<Identity>
  onNavigate: (path: string) => void
}

export interface VerificationChallenge {
  verification_id: string
  expires_at: string
  expires_in_seconds: number
  existing_device?: boolean
}

export interface IssuedIdentity extends Identity {
  api_key: ApiKey & { key: string }
  created_device: boolean
}
