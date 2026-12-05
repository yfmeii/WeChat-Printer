import { printableText } from '../src/lib/printable-text.ts';
import { isRecord, type Credentials } from './domain.ts';

export const MAX_ROOT_NODES = 200;

type NodeFields = Record<string, unknown>;
type TextNode = { text: NodeFields & { column?: NodeFields[] } };
type ContentLine = NodeFields & { column?: unknown[] };
type ContentLines = NodeFields & { linelist?: ContentLine[] };
type ContentNode = { content: NodeFields & { lines?: ContentLines } };
type PrintNode = TextNode | ContentNode | { icon: NodeFields };

export interface PrinterPayload {
  device_sn: string;
  ad_content: { user_define_template: { root: PrintNode[] } };
  account_type: number;
  sid: string;
  account_id?: number;
  sub_account_id?: number;
}

export class PayloadError extends Error {
  readonly code = 'invalid_request';
}

function textNode(value: string): TextNode {
  return { text: { column: [{ value }], column_align: [{}] } };
}

export function verificationCodeRoot(code: string, deviceName: string): PrintNode[] {
  return [
    textNode(`${deviceName} 设备验证`),
    textNode('__EOL__'),
    { content: {
      column_align: [{ column_width: 32, style: { justification: 1 } }],
      lines: { linelist: [{ column: [`${code.slice(0, 3)} ${code.slice(3)}`] }] },
      maxcolumn: 1,
      style: { height: 2, width: 1, justification: 1 },
    } },
    textNode('__EOL__'),
    textNode('在网页中输入此验证码，10 分钟内有效。'),
    textNode('__EOL__'),
  ];
}

function isContentLine(value: unknown): value is ContentLine {
  return isRecord(value) && (value.column === undefined || Array.isArray(value.column));
}

function isContentLines(value: unknown): value is ContentLines {
  return isRecord(value) && (value.linelist === undefined || (Array.isArray(value.linelist) && value.linelist.every(isContentLine)));
}

function parseNode(node: unknown, index: number): PrintNode {
  if (!isRecord(node) || Object.keys(node).length !== 1 || !('text' in node || 'content' in node || 'icon' in node)) {
    throw new PayloadError(`root[${index}] 必须且只能包含 text、content、icon 之一。`);
  }
  if (isRecord(node.text)) {
    const { column, ...fields } = node.text;
    if (column === undefined) return { text: fields };
    if (Array.isArray(column) && column.every(isRecord)) {
      return { text: { ...fields, column: column.map(cell => typeof cell.value === 'string' ? { ...cell, value: printableText(cell.value) } : cell) } };
    }
  } else if (isRecord(node.content)) {
    const { lines, ...fields } = node.content;
    if (lines === undefined) return { content: fields };
    if (isContentLines(lines)) {
      if (!lines.linelist) return { content: { ...fields, lines } };
      const linelist = lines.linelist.map(line => line.column ? {
        ...line, column: line.column.map(value => typeof value === 'string' ? printableText(value) : value),
      } : line);
      return { content: { ...fields, lines: { ...lines, linelist } } };
    }
  } else if (isRecord(node.icon)) {
    const icon = node.icon;
    return { icon: icon.type === 1 && typeof icon.value === 'string' ? { ...icon, value: printableText(icon.value) } : icon };
  }
  throw new PayloadError(`root[${index}] 的节点格式无效。`);
}

export function rootFromRequestBody(body: unknown): PrintNode[] {
  if (!isRecord(body)) throw new PayloadError('请求体必须是 JSON 对象。');
  const template = isRecord(body.ad_content) ? body.ad_content.user_define_template : undefined;
  const root = isRecord(template) ? template.root : undefined;
  if (typeof body.text === 'string') {
    if (root) throw new PayloadError('text 和 ad_content 只能二选一。');
    if (!printableText(body.text).trim()) throw new PayloadError('text 不能为空。');
    return [textNode(body.text)];
  }
  if (!Array.isArray(root)) throw new PayloadError('请提供 text，或 ad_content.user_define_template.root 数组。');
  if (!root.length) throw new PayloadError('root 至少需要一个节点。');
  if (root.length > MAX_ROOT_NODES) throw new PayloadError(`root 最多 ${MAX_ROOT_NODES} 个节点。`);
  return root.map(parseNode);
}

export function buildPrinterPayload(device: Credentials, root: PrintNode[]): PrinterPayload {
  return {
    device_sn: device.sn,
    ad_content: { user_define_template: { root } },
    account_type: Number(device.accountType),
    sid: device.sid,
    ...(device.accountId ? { account_id: Number(device.accountId) } : {}),
    ...(device.subAccountId ? { sub_account_id: Number(device.subAccountId) } : {}),
  };
}

function firstNonblankLine(values: readonly string[]) {
  return values.join(' ').split('\n').map(line => line.trim()).find(Boolean) ?? '';
}

/** Text of a node grouped by printed row: a text node is one row, a content node has one row per linelist entry. */
function nodeTextRows(node: PrintNode): string[][] {
  if ('text' in node) {
    return [(node.text.column ?? []).flatMap(column => typeof column.value === 'string' && column.value !== '__EOL__' ? [column.value] : [])];
  }
  if ('content' in node) {
    return (node.content.lines?.linelist ?? []).map(line => (line.column ?? []).filter((value): value is string => typeof value === 'string'));
  }
  return [];
}

export function summarizeRoot(root: PrintNode[]) {
  const texts: string[] = [];
  let firstLine = '';
  let imageCount = 0;
  let qrCodeCount = 0;
  root.forEach(node => {
    if ('icon' in node) {
      if (node.icon.type === 1) qrCodeCount += 1;
      else imageCount += 1;
      return;
    }
    for (const row of nodeTextRows(node)) {
      if (!firstLine) firstLine = firstNonblankLine(row);
      texts.push(...row);
    }
  });
  const preview = texts.join(' ').replace(/\s+/g, ' ').trim();
  return {
    nodes: root.length, images: imageCount, qrCodes: qrCodeCount,
    preview: preview.length > 60 ? `${preview.slice(0, 60)}…` : preview,
    firstLine: firstLine.length > 120 ? `${firstLine.slice(0, 120)}…` : firstLine,
  };
}
