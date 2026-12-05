import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { BookOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { getApiError } from '@/lib/api';
import type { PageProps, ReceiptNode } from '@/lib/contracts';
import { draftFor, inspectReceipt, prepareReceiptTemplate } from '@/receipt/session';
import { useToast } from '@/components/ui/toast';
import { CopyButton, DataTable, PageHeading, tableCellClassName } from './page-ui';

const SECTIONS = [
  ['doc-auth', '认证'],
  ['doc-print-text', '打印文字'],
  ['doc-print-template', '打印模板'],
  ['doc-images', '图床'],
  ['doc-logs', '查询日志'],
  ['doc-me', '当前密钥'],
  ['doc-keys', '管理密钥'],
  ['doc-reset', '添加设备或重设密钥'],
  ['doc-sid', '更新 SID'],
  ['doc-errors', '错误'],
] as const;

const templateExample = {
  ad_content: { user_define_template: { root: [
    { content: {
      column_align: [{ column_width: 32, style: { justification: 1 } }],
      lines: { linelist: [{ column: ['收银小票'] }] },
      maxcolumn: 1,
      style: { height: 1, width: 1, justification: 1 },
    } },
    { text: { column: [{ value: '欢迎光临' }], column_align: [{}] } },
    {
      content: {
        column_align: [{ column_width: 20, style: { justification: 0 } }, { column_width: 12, style: { justification: 2 } }],
        lines: { linelist: [{ column: ['拿铁', '¥18.00'] }] },
        maxcolumn: 2,
        style: { height: 0, width: 0, justification: 1 },
      },
    },
    { icon: { value: 'https://example.com/order/1001', style: { justification: 1 }, type: 1 } },
    { icon: { value: 'https://example.com/logo.png', style: { justification: 1 }, type: 3 } },
    { text: { column: [{ value: '__EOL__' }], column_align: [{}] } },
  ] satisfies ReceiptNode[] } },
  reference: 'order-1001',
};

interface CurlExampleOptions {
  method?: string;
  auth?: boolean;
  body?: object;
}

function curlExample(origin: string, path: string, { method = 'GET', auth = true, body }: CurlExampleOptions = {}) {
  const segments = [`curl${method === 'GET' ? '' : ` -X ${method}`} "${origin}${path}"`];
  if (auth) segments.push('-H "Authorization: Bearer $API_KEY"');
  if (body) segments.push('-H "Content-Type: application/json"', `-d '${JSON.stringify(body)}'`);
  return segments.join(' \\\n  ');
}

function InlineCode({ children }: { children: ReactNode }) {
  return <code className="break-words rounded bg-muted px-1 py-0.5 text-[0.9em]">{children}</code>;
}

function CodeExample({ code, name, exportCode }: { code: string; name: string; exportCode?: string }) {
  return <div className="min-w-0 overflow-hidden rounded-md border bg-muted/40">
    <div data-doc-copy-exclude className="flex justify-end border-b px-2 py-1"><CopyButton text={code} label={`复制${name}`} compact /></div>
    <pre tabIndex={0} aria-label={name} data-doc-copy-text={exportCode} className="overflow-x-auto p-3 text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"><code>{code}</code></pre>
  </div>;
}

function Endpoint({ method, path }: { method: string; path: string }) {
  return <p className="flex flex-wrap items-baseline gap-2 font-mono text-xs">
    <span className="rounded border px-1.5 py-0.5 font-semibold">{method}</span>{' '}<span className="break-all">{path}</span>
  </p>;
}

interface ReferenceTableProps {
  label: string;
  headings: readonly string[];
  rows: readonly [string, ...ReactNode[]][];
}

function ReferenceTable({ label, headings, rows }: ReferenceTableProps) {
  return <div className="overflow-hidden rounded-md border">
    <DataTable label={label} headings={headings}>
      {rows.map(([firstCell, ...otherCells]) => <tr key={firstCell}>
        <th scope="row" className={`${tableCellClassName} font-medium`}>{firstCell}</th>
        {otherCells.map((cell, index) => <td key={index} className={tableCellClassName}>{cell}</td>)}
      </tr>)}
    </DataTable>
  </div>;
}

function DocSection({ sectionIndex, children }: { sectionIndex: number; children: ReactNode }) {
  const [id, title] = SECTIONS[sectionIndex];
  return <Card id={id} tabIndex={-1} className="min-w-0 scroll-mt-[calc(var(--workspace-header-height,0px)+1.5rem)] gap-3">
    <CardHeader><CardTitle><h2 className="text-lg">{title}</h2></CardTitle></CardHeader>
    <CardContent className="min-w-0 space-y-4 text-sm leading-relaxed">{children}</CardContent>
  </Card>;
}

function jumpToSection(event: MouseEvent<HTMLAnchorElement>, sectionId: string) {
  event.preventDefault();
  const section = document.getElementById(sectionId);
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ block: 'start' });
}

function getDocumentText(documentSection: HTMLElement) {
  const blocks = Array.from(documentSection.querySelectorAll('h1, h2, h3, p, pre, ul, table'));
  return blocks.filter(block => !block.closest('[data-doc-copy-exclude]')).map(block => {
    if (block instanceof HTMLTableElement) {
      return Array.from(block.rows, row => Array.from(row.cells, cell => cell.textContent.trim()).join('\t')).join('\n');
    }
    if (block.tagName === 'UL') {
      return Array.from(block.querySelectorAll(':scope > li'), item => `- ${item.textContent.trim()}`).join('\n');
    }
    if (block.tagName === 'PRE') {
      const example = block.getAttribute('data-doc-copy-text') ?? block.textContent;
      return `${block.getAttribute('aria-label')}\n${example}`;
    }
    return block.textContent.trim();
  }).filter(Boolean).join('\n\n');
}

function CurrentReceiptTemplate({ device, api, onNavigate }: Pick<PageProps, 'device' | 'api' | 'onNavigate'>) {
  const store = draftFor(api, device);
  const { items, busy, bitmapMode } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [, setExpiryRevision] = useState(0);
  const { root, pendingImages, nextImageExpiry, problem } = inspectReceipt(items);
  const showToast = useToast();
  const [hasUploadError, setHasUploadError] = useState(false);

  useEffect(() => {
    if (nextImageExpiry === undefined) return;
    const timer = setTimeout(() => setExpiryRevision(revision => revision + 1), Math.max(1, nextImageExpiry - Date.now()));
    return () => clearTimeout(timer);
  }, [nextImageExpiry]);

  async function prepareTemplate() {
    setHasUploadError(false);
    try {
      await prepareReceiptTemplate(store, api);
    } catch (failure) {
      setHasUploadError(true);
      showToast(getApiError(failure).message || '图片上传失败，请重试。', { kind: 'error' });
    }
  }

  if (bitmapMode) return <div className="space-y-2">
    <p>图片模式的票面可在打印页下载为 PNG。切换到原生打印后可复制 JSON 模板。</p>
    <Button type="button" variant="outline" size="sm" onClick={() => onNavigate('print')}>返回打印页</Button>
  </div>;

  if (problem) return <div className="space-y-2">
    <p>{problem.message}</p>
    <Button type="button" variant="outline" size="sm" onClick={() => onNavigate('print')}>前往打印页编辑票面</Button>
  </div>;

  if (pendingImages) return <div className="space-y-2">
    <p>还有 {pendingImages} 张本地图片。上传后可复制完整模板。</p>
    <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={prepareTemplate}>{busy || (hasUploadError ? '重新上传' : '上传图片并生成模板')}</Button>
  </div>;

  return <CodeExample name="当前票面模板" code={JSON.stringify({ ad_content: { user_define_template: { root } } }, null, 2)} />;
}

export function DocsPage({ device, apiKey, api, onNavigate }: PageProps) {
  const documentRef = useRef<HTMLElement>(null);
  const getCopyText = useCallback(() => {
    if (!documentRef.current) throw new Error('无法读取 API 文档。');
    return getDocumentText(documentRef.current);
  }, []);
  const origin = typeof window === 'undefined' ? 'http://localhost:4173' : window.location.origin;
  const registrationBody = { name: '前台', sn: '替换为设备 SN', sid: '替换为设备 SID', account_type: 4, account_id: '', sub_account_id: '' };
  const resetBody = { ...registrationBody, confirm_reset: true };
  const confirmationPath = '/v1/verifications/$VERIFICATION_ID/confirm';
  const printResponseExample = { id: 'log_3f9a1c2b7d4e', status: 'printed', device_id: 'dev_a1b2c3d4e5', reference: 'order-1001' };
  const sidUpdateBody = { sid: '替换为新 SID', account_type: 2, account_id: '', sub_account_id: '' };
  const deviceSidUpdateBody = { ...sidUpdateBody, account_type: device.account_type ?? sidUpdateBody.account_type, account_id: device.account_id ?? '', sub_account_id: device.sub_account_id ?? '' };

  return <section ref={documentRef} className="min-w-0 space-y-4">
    <PageHeading title="API 文档" icon={BookOpen} description={<>示例使用当前服务地址。将 <InlineCode>$API_KEY</InlineCode> 替换为设备的密钥。</>}>
      <div data-doc-copy-exclude><CopyButton text={getCopyText} label="复制整页文档" /></div>
    </PageHeading>
    <div className="grid min-w-0 gap-4 lg:grid-cols-[10rem_minmax(0,1fr)]">
      <nav aria-label="文档目录" className="flex flex-wrap gap-1 self-start rounded-lg border p-2 lg:sticky lg:top-[calc(var(--workspace-header-height,0px)+1rem)] lg:flex-col">
        {SECTIONS.map(([id, title]) => <a key={id} href={`#${id}`} onClick={(event) => jumpToSection(event, id)} className="rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{title}</a>)}
      </nav>
      <article className="min-w-0 space-y-4">
        <DocSection sectionIndex={0}>
          <p>每个 API Key 只对应一个设备。打印请求使用密钥识别设备，不需要设备 SN 或 SID。</p>
          <CodeExample name="认证请求头" code="Authorization: Bearer $API_KEY" />
          <ReferenceTable label="密钥类型" headings={['类型', '签发方式', '可用操作']} rows={[
            ['管理密钥', '在小票机上完成验证码验证', '打印、查看设备全部日志、修改设备、管理密钥'],
            ['打印密钥', '由管理密钥创建', '打印、查看自己的日志'],
          ]} />
          {device && apiKey && <p data-doc-copy-exclude className="break-words text-muted-foreground">当前设备：{device.name}（<InlineCode>{device.id}</InlineCode>）；当前密钥：{apiKey.name}（<InlineCode>{apiKey.prefix}…</InlineCode>）。</p>}
        </DocSection>

        <DocSection sectionIndex={1}>
          <Endpoint method="POST" path="/v1/print" />
          <CodeExample name="打印文字请求" code={curlExample(origin, '/v1/print', { method: 'POST', body: { text: '订单 #1001\n合计 ¥36.00', reference: 'order-1001' } })} />
          <ReferenceTable label="打印请求字段" headings={['字段', '说明']} rows={[
            ['text', <>要打印的文字，换行用 <InlineCode>{'\\n'}</InlineCode>，与 <InlineCode>ad_content</InlineCode> 二选一。</>],
            ['ad_content', '打印模板，与 text 二选一。'],
            ['reference', '可选，最多 64 个字符，写入日志，可填写订单号等业务标识。'],
          ]} />
          <h3 className="font-medium">响应示例</h3>
          <CodeExample name="打印响应" code={JSON.stringify({ ...printResponseExample, device_id: device?.id || printResponseExample.device_id }, null, 2)} exportCode={JSON.stringify(printResponseExample, null, 2)} />
          <p>打印时会自动省略 emoji、上下标和部分修饰字符。</p>
        </DocSection>

        <DocSection sectionIndex={2}>
          <p><InlineCode>ad_content.user_define_template.root</InlineCode> 是 1–200 个节点组成的数组。每个节点只能包含 <InlineCode>text</InlineCode>、<InlineCode>content</InlineCode> 或 <InlineCode>icon</InlineCode> 之一。</p>
          <h3 className="font-medium">票面元素</h3>
          <ul className="list-disc space-y-1 pl-5">
            <li>文字：每行最多 4 个文本项。编辑器使用 <InlineCode>text.column[].value</InlineCode> 生成左对齐文字，使用标准字号的 <InlineCode>content</InlineCode> 生成居中或右对齐文字。</li>
            <li>放大文字：使用单列 <InlineCode>content</InlineCode>。<InlineCode>style.height</InlineCode> 和 <InlineCode>style.width</InlineCode> 分别控制纵向和横向倍率，取值 0–2。</li>
            <li>表格：每行使用一个 <InlineCode>content</InlineCode> 节点，<InlineCode>lines.linelist</InlineCode> 只放一行。<InlineCode>column_align[].column_width</InlineCode> 是列宽权重，不是像素；文字超过列宽时会换行。</li>
            <li>空行：将 <InlineCode>text.column[0].value</InlineCode> 设为 <InlineCode>__EOL__</InlineCode>。</li>
            <li>二维码：<InlineCode>icon.type = 1</InlineCode>，<InlineCode>value</InlineCode> 是待编码的文本或 URL。尺寸由设备决定。</li>
            <li>图片：<InlineCode>icon.type = 3</InlineCode>，<InlineCode>value</InlineCode> 是公网图片 URL。打印宽度由设备决定。</li>
          </ul>
          <p><InlineCode>style.justification</InlineCode> 的 0、1、2 分别表示左对齐、居中和右对齐。表格可为每一列分别设置对齐。</p>
          <CodeExample name="打印模板 JSON" code={JSON.stringify(templateExample, null, 2)} />
          <div data-doc-copy-exclude><CurrentReceiptTemplate device={device} api={api} onNavigate={onNavigate} /></div>
        </DocSection>

        <DocSection sectionIndex={3}>
          <p>管理密钥和打印密钥均可上传图片。服务管理员通过 <InlineCode>WECHAT_PRINTER_PUBLIC_URL</InlineCode> 配置图床的公网地址。</p>
          <Endpoint method="POST" path="/v1/images" />
          <p>将示例中的 <InlineCode>BASE64_IMAGE</InlineCode> 替换为图片文件的 Base64 内容；上传 JPEG 时使用 <InlineCode>image/jpeg</InlineCode>。</p>
          <CodeExample name="上传图片请求" code={curlExample(origin, '/v1/images', { method: 'POST', body: { data_url: 'data:image/png;base64,BASE64_IMAGE' } })} />
          <p><InlineCode>data_url</InlineCode> 接受 PNG 和 JPEG，解码后单张不超过 8 MiB。</p>
          <CodeExample name="上传图片响应" code={JSON.stringify({ url: 'https://print.example.com/images/Vh3kQ9xL2mTzR8pWc1nYbA.png', expires_at: '2026-12-04T09:30:00.000Z' }, null, 2)} />
          <p>上传成功返回 <InlineCode>200</InlineCode>。<InlineCode>url</InlineCode> 无需密钥即可访问，请填入打印模板的 <InlineCode>icon.value</InlineCode>，并在上传后 1 小时内提交打印。<InlineCode>expires_at</InlineCode> 是 ISO 8601 格式的失效时间。</p>
          <Endpoint method="GET / HEAD" path="/images/{文件名}" />
          <p>图片失效后，该链接返回 404，文件会自动清理。打印日志保留原链接，预览只在图片位置显示占位图形。</p>
        </DocSection>

        <DocSection sectionIndex={4}>
          <Endpoint method="GET" path="/v1/logs" />
          <CodeExample name="查询日志请求" code={curlExample(origin, '/v1/logs?type=print&limit=20')} />
          <ReferenceTable label="查询日志参数" headings={['参数', '说明']} rows={[
            ['type', 'print、device 或 key，不填则查询全部类型。'],
            ['key_id', '管理密钥可按来源密钥筛选。打印密钥只能查询自己的记录。'],
            ['log_id', '按完整日志编号查询。查询结果仍受密钥权限限制。'],
            ['limit', '每页 1–100 条，默认 50。'],
            ['before', <>填上一页响应中的 <InlineCode>next_before</InlineCode>，为 <InlineCode>null</InlineCode> 时已到末页。</>],
          ]} />
          <CodeExample name="日志响应" code={JSON.stringify({
            data: [{ id: 'log_3f9a1c2b7d4e', time: '2026-12-04T08:30:00.000Z', type: 'print', event: 'print', status: 'success', channel: 'api', key_id: 'key_a1b2c3d4e5', key_name: '收银系统', key_prefix: 'wcp_example', ip: '192.0.2.20', reference: 'order-1001', message: '已发送到小票机', error_code: null, summary: { nodes: 1, images: 0, qrCodes: 0, preview: '订单 #1001 合计 ¥36.00', firstLine: '订单 #1001' } }],
            next_before: null,
          }, null, 2)} />
          <Endpoint method="GET" path="/v1/logs/{id}" />
          <p>返回单条日志，字段与列表相同，另含打印日志的完整模板 <InlineCode>root</InlineCode>；只保存了文字摘要的记录为 <InlineCode>null</InlineCode>。日志不存在或不在当前密钥的可见范围内时返回 404。</p>
        </DocSection>

        <DocSection sectionIndex={5}>
          <Endpoint method="GET" path="/v1/me" />
          <p>返回密钥绑定的 <InlineCode>device</InlineCode> 和 <InlineCode>api_key</InlineCode>，可用于检查密钥是否有效。</p>
          <CodeExample name="当前密钥请求" code={curlExample(origin, '/v1/me')} />
        </DocSection>

        <DocSection sectionIndex={6}>
          <p>以下操作需要管理密钥。</p>
          <Endpoint method="GET" path="/v1/keys" />
          <p>列出设备的密钥，包括已撤销的密钥。列表返回前缀，不返回完整密钥。</p>
          <Endpoint method="POST" path="/v1/keys" />
          <CodeExample name="创建打印密钥请求" code={curlExample(origin, '/v1/keys', { method: 'POST', body: { name: '收银系统' } })} />
          <p>完整密钥 <InlineCode>api_key.key</InlineCode> 只在创建成功时返回一次。</p>
          <Endpoint method="DELETE" path="/v1/keys/{key_id}" />
          <p>撤销指定密钥。使用该密钥的请求会立即失败。</p>
          <Endpoint method="PATCH" path="/v1/device" />
          <p>修改设备名称，请求体为 <InlineCode>{'{"name":"前台"}'}</InlineCode>。</p>
        </DocSection>

        <DocSection sectionIndex={7}>
          <p>在控制台选择「设备接入」可添加设备或重设密钥。调用 API 时填写设备 SN 和凭据，再用小票上的验证码完成确认。此流程不需要旧 API Key。</p>
          <h3 className="font-medium">1. 打印验证码</h3>
          <Endpoint method="POST" path="/v1/devices" />
          <p>将示例中的 SN、SID 和账号字段替换为设备信息。重设时使用原设备 SN，并设置 <InlineCode>confirm_reset: true</InlineCode> 表示同意重设。</p>
          <CodeExample name="添加设备验证码请求" code={curlExample(origin, '/v1/devices', { method: 'POST', auth: false, body: registrationBody })} />
          <CodeExample name="重设密钥验证码请求" code={curlExample(origin, '/v1/devices', { method: 'POST', auth: false, body: resetBody })} />
          <p>响应为 <InlineCode>202</InlineCode>，包含 <InlineCode>verification_id</InlineCode>、<InlineCode>expires_at</InlineCode>、<InlineCode>expires_in_seconds</InlineCode> 和 <InlineCode>existing_device</InlineCode>。</p>
          <p>验证码为 6 位数字，10 分钟内有效，最多尝试 5 次。同一设备每 60 秒可请求一次。打印验证码不会撤销旧密钥。</p>
          <h3 className="font-medium">2. 提交验证码</h3>
          <Endpoint method="POST" path="/v1/verifications/{verification_id}/confirm" />
          <p>将上一请求返回的 <InlineCode>verification_id</InlineCode> 设为 <InlineCode>$VERIFICATION_ID</InlineCode>，并把示例中的 <InlineCode>code</InlineCode> 改成小票上的验证码。</p>
          <CodeExample name="配对或重设确认请求" code={curlExample(origin, confirmationPath, { method: 'POST', auth: false, body: { code: '123456', key_name: '管理密钥' } })} />
          <p>确认成功返回 <InlineCode>201</InlineCode>，包含 <InlineCode>device</InlineCode>、<InlineCode>api_key</InlineCode> 和 <InlineCode>created_device</InlineCode>。新管理密钥的完整值在 <InlineCode>api_key.key</InlineCode> 中，只返回一次。</p>
          <p><strong>仅确认成功后</strong>，同一设备此前的所有管理密钥和打印密钥失效。设备 ID、其他设备及其密钥和已有日志不变。未确认、验证码过期或确认失败时，旧密钥仍然有效。</p>
        </DocSection>

        <DocSection sectionIndex={8}>
          <p>使用管理密钥发起更新。只更换 SID 时，请从 <InlineCode>GET /v1/me</InlineCode> 读取并保留设备原有的账号类型、账号 ID 和子账号 ID。确认成功后，现有密钥继续有效。</p>
          <Endpoint method="POST" path="/v1/device/verifications" />
          <CodeExample name="更新 SID 验证码请求"
            code={curlExample(origin, '/v1/device/verifications', { method: 'POST', body: deviceSidUpdateBody })}
            exportCode={curlExample(origin, '/v1/device/verifications', { method: 'POST', body: sidUpdateBody })} />
          <Endpoint method="POST" path="/v1/verifications/{verification_id}/confirm" />
          <CodeExample name="更新 SID 确认请求" code={curlExample(origin, confirmationPath, { method: 'POST', auth: false, body: { code: '123456' } })} />
          <p>提交小票上的验证码后，成功响应为 <InlineCode>200</InlineCode>，返回更新后的 <InlineCode>device</InlineCode>。</p>
        </DocSection>

        <DocSection sectionIndex={9}>
          <CodeExample name="错误响应" code={JSON.stringify({ error: { code: 'sid_expired', message: '设备 SID 已失效，请更新设备凭据。', log_id: 'log_3f9a1c2b7d4e' } }, null, 2)} />
          <ReferenceTable label="接口错误" headings={['错误码', 'HTTP', '处理方式']} rows={[
            ['invalid_request / invalid_json', '400', '按 message 修正请求体。'],
            ['unauthorized', '401', '提供有效 API Key。'],
            ['forbidden', '403', '使用管理密钥。'],
            ['not_found', '404', '核对接口路径或密钥 ID。'],
            ['payload_too_large', '413', '缩小请求体。上传图片时压缩图片或降低分辨率。'],
            ['key_reset_confirmation_required', '409', '该设备已接入。同意重设后，携带 confirm_reset: true 重新请求验证码。'],
            ['sid_expired', '409', '由管理员更新 SID 后重试。'],
            ['verification_not_found / too_many_attempts', '410', '重新打印验证码。'],
            ['invalid_code', '422', '核对小票上的验证码，剩余次数见 attempts_remaining。'],
            ['rate_limited', '429', '等待 Retry-After 指定的秒数后重试。'],
            ['printer_rejected / printer_unavailable', '502', '查看 message。小票机服务拒绝请求或不可达；printer_rejected 包含 printer_errcode。'],
            ['invalid_image', '400', '提交有效的 PNG 或 JPEG Data URL。'],
            ['image_too_large', '413', '将图片压缩到 8 MiB 以内。'],
            ['image_upload_failed', '500', '稍后重试。'],
            ['image_host_unavailable', '503', '请服务管理员配置 WECHAT_PRINTER_PUBLIC_URL，或使用已有的公网图片链接。'],
          ]} />
        </DocSection>
      </article>
    </div>
  </section>;
}
