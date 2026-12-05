import { getApiError } from '../lib/api.ts';
import type { ApiClient, Device, ReceiptNode } from '../lib/contracts';
import { buildRoot, createItem, type ReceiptItem } from './model.ts';
import { isImageUrl } from './images.ts';
import type { BitmapFont } from './bitmap.ts';

type PrintBusy = '' | '正在上传图片…' | '正在生成模板…' | '正在打印…';

export interface PrintResult {
  error?: true;
  code?: string | undefined;
  title: string;
  message?: string;
  logId?: string | undefined;
}

interface ReceiptDraft {
  items: ReceiptItem[];
  bitmapMode: boolean;
  bitmapFont: BitmapFont;
  reference: string;
  busy: PrintBusy;
  result: PrintResult | null;
}

export interface DraftStore {
  key: number;
  getSnapshot(): ReceiptDraft;
  subscribe(listener: () => void): () => void;
  patch(changes: Partial<ReceiptDraft>): void;
}

const sessionDrafts = new WeakMap<ApiClient, Map<Device['id'], DraftStore>>();
let nextDraftKey = 0;

export function emptyDraft(): ReceiptDraft {
  return { items: [createItem('text')], bitmapMode: false, bitmapFont: 'system-ui', reference: '', busy: '', result: null };
}

function createDraftStore(): DraftStore {
  let draft = emptyDraft();
  const listeners = new Set<() => void>();
  return {
    key: ++nextDraftKey,
    getSnapshot: () => draft,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    patch(changes) {
      draft = { ...draft, ...changes };
      listeners.forEach(listener => listener());
    },
  };
}

// 同一次登录复用认证客户端；重新登录同一设备也会获得独立的草稿。
export function draftFor(api: ApiClient, device: Pick<Device, 'id'>): DraftStore {
  let byDevice = sessionDrafts.get(api);
  if (!byDevice) { byDevice = new Map(); sessionDrafts.set(api, byDevice); }
  let store = byDevice.get(device.id);
  if (!store) { store = createDraftStore(); byDevice.set(device.id, store); }
  return store;
}

function assertActive(isActive: () => boolean): void {
  if (!isActive()) throw Object.assign(new Error('已离开打印页，票面尚未发送。'), { code: 'print_cancelled' });
}

function needsImageUpload(item: ReceiptItem, currentTime: number): item is ReceiptItem<'image'> & { processedDataUrl: string } {
  return item.type === 'image' && !!item.processedDataUrl && (!item.url || (item.imageExpiresAt ?? 0) <= currentTime);
}

export function inspectReceipt(items: readonly ReceiptItem[], currentTime = Date.now()) {
  let pendingImages = 0;
  let nextImageExpiry: number | undefined;
  const readyItems = items.filter(item => {
    if (needsImageUpload(item, currentTime)) {
      pendingImages++;
      return false;
    }
    if (item.type === 'image' && item.processedDataUrl && item.imageExpiresAt !== undefined) {
      nextImageExpiry = Math.min(nextImageExpiry ?? Infinity, item.imageExpiresAt);
    }
    return true;
  });
  const root = buildRoot(readyItems);
  const nodeCount = root.length + pendingImages;
  let problem: { title: string; message: string } | null = null;
  if (!nodeCount || nodeCount > 200) {
    problem = !nodeCount ? { title: '票面没有内容', message: '请先添加票面内容。' } : { title: '票面内容过多', message: '单张小票最多 200 个内容节点，表格每个非空行计一项。' };
  }
  const invalidImage = items.findIndex(item => item.type === 'image' && item.url.trim() && !isImageUrl(item.url));
  if (invalidImage >= 0) problem = { title: `第 ${invalidImage + 1} 项图片链接无效`, message: '请输入完整的 HTTP 或 HTTPS 图片链接。' };
  return { root, pendingImages, nextImageExpiry, problem };
}

async function uploadReceiptImages(store: DraftStore, api: ApiClient, isActive: () => boolean): Promise<ReceiptNode[]> {
  const items = [...store.getSnapshot().items];
  for (const [index, item] of items.entries()) {
    if (!needsImageUpload(item, Date.now())) continue;
    assertActive(isActive);
    const uploaded = await uploadImage(api, item.processedDataUrl);
    items[index] = { ...item, ...uploaded };
    store.patch({ items: [...items] });
  }
  const { root, pendingImages } = inspectReceipt(items);
  if (pendingImages) throw Object.assign(new Error('部分图片链接已过期，请重试。'), { code: 'image_upload_failed' });
  return root;
}

async function uploadImage(api: ApiClient, dataUrl: string) {
  try {
    const response = await api<{ url?: unknown; expires_at?: unknown } | null>('/v1/images', { method: 'POST', body: { data_url: dataUrl } });
    const imageExpiresAt = typeof response?.expires_at === 'string' ? Date.parse(response.expires_at) : NaN;
    if (!isImageUrl(response?.url) || !Number.isFinite(imageExpiresAt)) throw new Error('图床未返回可用的图片链接和有效期。');
    return { url: response.url, imageExpiresAt };
  } catch (error: unknown) {
    const failure = getApiError(error);
    if (failure.status === 401) throw error;
    throw Object.assign(new Error(failure.message || '图片上传失败，请重试。'), { code: 'image_upload_failed' });
  }
}

export async function prepareReceiptTemplate(store: DraftStore, api: ApiClient): Promise<void> {
  const draft = store.getSnapshot();
  if (draft.busy) return;
  const { pendingImages, problem } = inspectReceipt(draft.items);
  if (problem) throw new Error(`${problem.title}。${problem.message}`);
  if (!pendingImages) return;
  store.patch({ busy: '正在生成模板…' });
  try {
    await uploadReceiptImages(store, api, () => true);
  } finally { store.patch({ busy: '' }); }
}

export async function sendReceipt(store: DraftStore, api: ApiClient, isActive: () => boolean): Promise<void> {
  const draft = store.getSnapshot();
  if (draft.busy) return;
  const { root, pendingImages, problem } = inspectReceipt(draft.items);
  if (problem) {
    store.patch({ result: { error: true, ...problem } });
    return;
  }
  await dispatchReceipt(store, api, isActive, pendingImages ? () => uploadReceiptImages(store, api, isActive) : null, root);
}

export async function sendBitmapReceipt(store: DraftStore, api: ApiClient, isActive: () => boolean, dataUrl: string): Promise<void> {
  await dispatchReceipt(store, api, isActive, async () => {
    const { url } = await uploadImage(api, dataUrl);
    return [{ icon: { type: 3, value: url, style: { justification: 1 } } }];
  }, []);
}

async function dispatchReceipt(store: DraftStore, api: ApiClient, isActive: () => boolean, prepareRoot: (() => Promise<ReceiptNode[]>) | null, root: ReceiptNode[]): Promise<void> {
  const draft = store.getSnapshot();
  if (draft.busy) return;
  store.patch({ busy: prepareRoot ? '正在上传图片…' : '正在打印…', result: null });
  try {
    assertActive(isActive);
    const receiptRoot = prepareRoot ? await prepareRoot() : root;
    assertActive(isActive);
    store.patch({ busy: '正在打印…' });
    const reference = draft.reference.trim();
    const body = { ad_content: { user_define_template: { root: receiptRoot } }, ...(reference ? { reference } : {}) };
    const response = await api<{ id?: string } | null>('/v1/print', { method: 'POST', body });
    store.patch({ result: { title: '已发送到小票机', logId: response?.id } });
  } catch (error: unknown) {
    const { code, message, details } = getApiError(error);
    const logId = details?.log_id;
    store.patch({ result: {
      error: true, code, title: code === 'image_upload_failed' ? '图片上传失败' : code === 'sid_expired' ? 'SID 已失效' : code === 'print_cancelled' ? '未发送' : '打印失败',
      message: message || '无法确认打印结果，请查看日志。', logId: typeof logId === 'string' ? logId : undefined,
    } });
  } finally { store.patch({ busy: '' }); }
}
