import QRCode from 'qrcode';
import type { ApiClient } from '../lib/contracts';
import { applyDither, clamp, decodeImage, fetchImageBlob, IMAGE_SIZE } from './images.ts';
import { BITMAP_FIELDS, bitmapFontSize, groupTextColumns, tableLayout, type Alignment, type BitmapStyle, type ReceiptItem } from './model.ts';

export const BITMAP_FONTS = {
  'system-ui': '系统默认',
  serif: '衬线',
  monospace: '等宽',
} as const;

export type BitmapFont = keyof typeof BITMAP_FONTS;
export const BITMAP_MAX_HEIGHT = 2048;
const PAPER_PADDING = 16;
const CONTENT_WIDTH = IMAGE_SIZE - PAPER_PADDING * 2;
const TEXT_ALIGN = ['left', 'center', 'right'] as const;
const alignOffset = (space: number, alignment: Alignment) => space * alignment / 2;

export function getBitmapNumber(style: BitmapStyle | undefined, field: keyof typeof BITMAP_FIELDS, fallback: number): number {
  const limits = BITMAP_FIELDS[field];
  return Math.round(clamp(style?.[field] ?? fallback, limits.min, limits.max));
}

export function hasBitmapContent(items: readonly ReceiptItem[]): boolean {
  return items.some(item => {
    switch (item.type) {
      case 'text': return item.columns.some(value => value.trim());
      case 'table': return item.rows.some(row => row.some(value => value.trim()));
      case 'scaledText': return !!item.text.trim();
      case 'qrcode': return !!item.value.trim();
      case 'image': return !!(item.processedDataUrl || item.url.trim());
      case 'eol': return false;
    }
  });
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function wrapBitmapText(value: string, width: number, measure: (line: string) => number): string[] {
  return value.split(/\r\n?|\n/).flatMap(paragraph => {
    const lines: string[] = [];
    let line = '';
    for (const { segment } of segmenter.segment(paragraph)) {
      if (line && measure(line + segment) > width) {
        lines.push(line);
        line = '';
      }
      line += segment;
    }
    return [...lines, line];
  });
}

export function bitmapQrLayout(moduleCount: number, preferredWidth: number, availableWidth: number) {
  const modulesWithMargin = moduleCount + 8;
  const dots = Math.min(Math.floor(availableWidth / modulesWithMargin), Math.max(2, Math.floor(preferredWidth / modulesWithMargin)));
  if (dots < 2) throw new Error('二维码内容过长，请缩短内容。');
  return { dots, width: modulesWithMargin * dots };
}

export async function renderReceiptBitmap(items: readonly ReceiptItem[], font: BitmapFont, api: ApiClient, signal: AbortSignal): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = IMAGE_SIZE;
  canvas.height = BITMAP_MAX_HEIGHT;
  const drawingContext = canvas.getContext('2d', { willReadFrequently: true });
  if (!drawingContext) throw new Error('浏览器无法生成票面图片。');
  const context: CanvasRenderingContext2D = drawingContext;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  context.textBaseline = 'middle';
  let top = PAPER_PADDING;

  function reserve(height: number): number {
    const previousTop = top;
    top += height;
    if (top + PAPER_PADDING > BITMAP_MAX_HEIGHT) throw new Error('票面图片过长，请减少内容或缩小字号和间距。');
    return previousTop;
  }

  function drawRow(values: string[], columns: { width: number; alignment: Alignment }[], lineHeight: number) {
    if (!values.some(value => value.trim())) return;
    const cells = columns.map(({ width, alignment }, index) => {
      const inset = columns.length > 1 ? Math.min(2, width / 4) : 0;
      const textWidth = width - inset * 2;
      return { width, inset, alignment, textWidth, lines: textWidth > 0 ? wrapBitmapText(values[index] ?? '', textWidth, line => context.measureText(line).width) : [] };
    });
    const rowTop = reserve(Math.max(1, ...cells.map(cell => cell.lines.length)) * lineHeight);
    let left = PAPER_PADDING;
    for (const { width, inset, alignment, textWidth, lines } of cells) {
      context.textAlign = TEXT_ALIGN[alignment];
      lines.forEach((line, index) => context.fillText(line, left + inset + alignOffset(textWidth, alignment), rowTop + (index + 0.5) * lineHeight, textWidth));
      left += width;
    }
  }

  for (const [index, item] of items.entries()) {
    signal.throwIfAborted();
    const start = top;
    const number = (field: keyof typeof BITMAP_FIELDS, fallback: number) => getBitmapNumber(item.bitmapStyle, field, fallback);
    if (item.type === 'eol') {
      reserve(number('blankHeight', 18));
    } else if (item.type === 'image' || item.type === 'qrcode') {
      if (item.type === 'image' && (item.processedDataUrl || item.url.trim())) {
        try {
          const blob = item.processedDataUrl ? await (await fetch(item.processedDataUrl, { signal })).blob() : await fetchImageBlob(api, item.url, signal);
          const image = await decodeImage(blob);
          try {
            signal.throwIfAborted();
            const maximumWidth = CONTENT_WIDTH * number('widthPercent', 65) / 100;
            const scale = Math.min(maximumWidth / image.naturalWidth, CONTENT_WIDTH / image.naturalHeight);
            const width = Math.max(1, Math.round(scale * image.naturalWidth));
            const height = Math.max(1, Math.round(scale * image.naturalHeight));
            context.drawImage(image, PAPER_PADDING + Math.round(alignOffset(CONTENT_WIDTH - width, item.alignment)), reserve(height), width, height);
          } finally { URL.revokeObjectURL(image.src); }
        } catch (error) {
          signal.throwIfAborted();
          throw new Error(`第 ${index + 1} 项图片：${error instanceof Error ? error.message : '无法读取图片。'}`);
        }
      } else if (item.type === 'qrcode' && item.value.trim()) {
        let modules;
        try { modules = QRCode.create(item.value.trim(), { errorCorrectionLevel: 'M' }).modules; }
        catch { throw new Error(`第 ${index + 1} 项二维码无法生成，请缩短内容。`); }
        const { dots, width } = bitmapQrLayout(modules.size, CONTENT_WIDTH * number('widthPercent', 40) / 100, CONTENT_WIDTH);
        const left = PAPER_PADDING + Math.round(alignOffset(CONTENT_WIDTH - width, item.alignment)) + 4 * dots;
        const qrTop = reserve(width) + 4 * dots;
        for (let row = 0; row < modules.size; row++) {
          for (let column = 0; column < modules.size; column++) {
            if (modules.get(row, column)) context.fillRect(left + column * dots, qrTop + row * dots, dots, dots);
          }
        }
      }
    } else {
      const fontSize = number('fontSize', bitmapFontSize(item));
      const lineHeight = Math.ceil(fontSize * number('lineHeight', 140) / 100);
      context.font = `${item.bitmapStyle?.bold ? 'bold ' : ''}${fontSize}px ${font}`;
      if (item.type === 'scaledText') drawRow([item.text], [{ width: CONTENT_WIDTH, alignment: item.alignment }], lineHeight);
      else if (item.type === 'table') {
        const weights = tableLayout(item.columns, 0);
        const columns = item.columns.map(({ alignment }, column) => ({ alignment, width: weights[column] / 32 * CONTENT_WIDTH }));
        if (columns.some(({ width }, column) => width < 1 && item.rows.some(row => row[column]?.trim()))) {
          throw new Error(`第 ${index + 1} 项表格有列宽不足，请调整列宽。`);
        }
        for (const row of item.rows) drawRow(row, columns, lineHeight);
      } else {
        for (const values of groupTextColumns(item.columns)) {
          drawRow(values, values.map(() => ({ alignment: item.alignment ?? 0, width: CONTENT_WIDTH / values.length })), lineHeight);
        }
      }
    }
    if (top !== start) reserve(number('spaceAfter', 0));
  }

  const height = top + PAPER_PADDING;
  const pixels = context.getImageData(0, 0, canvas.width, height);
  applyDither(pixels);
  canvas.height = height;
  context.putImageData(pixels, 0, 0);
  const dataUrl = canvas.toDataURL('image/png');
  if (dataUrl === 'data:,') throw new Error('浏览器无法导出票面图片。');
  return dataUrl;
}
