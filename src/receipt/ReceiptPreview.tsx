import { memo, useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import QRCode from 'qrcode';
import { getApiError } from '../lib/api.ts';
import type { ApiClient } from '../lib/contracts';
import { decodeImage, fetchPreviewImage, isImageUrl, renderMonochrome } from './images.ts';
import { layoutPrintedBlock, LINE_CAPACITIES, printableText, type PrintedBlock, type ReceiptItem } from './model.ts';

const JUSTIFY = ['justify-start', 'justify-center', 'justify-end'];
const previewHint = 'py-4 text-center font-sans text-xs text-zinc-600';
const previewImage = 'block max-h-[60cqi] max-w-[60cqi] object-contain [image-rendering:pixelated]';
const QR_SYMBOL_WIDTH = 19;
const QR_QUIET_ZONE_MODULES = 4;
const EXPIRED_IMAGE_ERROR_CODE = 'image_expired';

type RemoteImageFailure = { message: string; expired: boolean };
type PreviewResult<Failure> = { src: string; error?: never } | { src?: never; error: Failure };

function ExpiredImagePlaceholder() {
  return <span role="img" aria-label="图片已过期" title="图片已过期"
    className="grid aspect-square w-[40cqi] place-items-center rounded-sm border border-dashed border-zinc-400 bg-zinc-100 text-zinc-400">
    <ImageOff aria-hidden="true" className="size-[12cqi]" />
  </span>;
}

function RemoteImage({ api, url }: { api: ApiClient; url: string }) {
  const [result, setResult] = useState<PreviewResult<RemoteImageFailure> | null>(null);
  useEffect(() => {
    if (!isImageUrl(url)) return;
    const controller = new AbortController();
    const { signal } = controller;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const showExpired = () => setResult({ error: { message: '', expired: true } });
    async function load() {
      const { blob, expiresAt } = await fetchPreviewImage(api, url, signal);
      if (signal.aborted) return;
      const image = await decodeImage(blob);
      try {
        if (signal.aborted) return;
        const src = renderMonochrome(image);
        if (expiresAt !== null) {
          const remaining = expiresAt - Date.now();
          if (remaining <= 0) { showExpired(); return; }
          expiryTimer = setTimeout(showExpired, remaining);
        }
        setResult({ src });
      } finally { URL.revokeObjectURL(image.src); }
    }
    const loadTimer = setTimeout(() => load().catch((error: unknown) => {
      if (signal.aborted) return;
      const failure = getApiError(error);
      setResult({ error: { message: failure.message, expired: failure.code === EXPIRED_IMAGE_ERROR_CODE } });
    }), 350);
    return () => {
      controller.abort();
      clearTimeout(loadTimer);
      clearTimeout(expiryTimer);
    };
  }, [api, url]);
  if (result?.src) return <img src={result.src} className={previewImage} alt="图片打印效果" />;
  if (result?.error?.expired) return <ExpiredImagePlaceholder />;
  return <span className={previewHint}>{!url ? '待添加图片' : !isImageUrl(url) ? '图片链接不完整' : result?.error ? `图片预览失败：${result.error.message}` : '正在读取图片…'}</span>;
}

function QrImage({ value }: { value: string }) {
  const [result, setResult] = useState<{ imageUrl: string; moduleCount: number } | { error: true } | null>(null);
  useEffect(() => {
    if (!value) return;
    let disposed = false;
    async function renderQrImage() {
      const options = { errorCorrectionLevel: 'M' as const };
      const moduleCount = QRCode.create(value, options).modules.size;
      const imageUrl = await QRCode.toDataURL(value, { ...options, width: 264, margin: 0 });
      if (!disposed) setResult({ imageUrl, moduleCount });
    }
    void renderQrImage().catch(() => { if (!disposed) setResult({ error: true }); });
    return () => { disposed = true; };
  }, [value]);
  if (result && 'imageUrl' in result) {
    const topQuietZone = `${QR_SYMBOL_WIDTH * QR_QUIET_ZONE_MODULES / result.moduleCount}cqi`;
    return <img src={result.imageUrl} alt="二维码预览" className="box-content bg-white px-[4cqi] pb-[4cqi] [image-rendering:pixelated]"
      style={{ width: `${QR_SYMBOL_WIDTH}cqi`, height: `${QR_SYMBOL_WIDTH}cqi`, paddingTop: topQuietZone }} />;
  }
  return <span className={previewHint}>{!value ? '待填写二维码内容' : result ? '无法生成二维码，请缩短内容。' : '正在生成二维码…'}</span>;
}

// 实测放大文字的字形按倍率放大，行间留白仍是普通行的 1/4，不随倍率增加。
const PRINTED_GLYPH_SHARE = 0.75;

function PrintedLines({ block }: { block: PrintedBlock }) {
  const horizontalScale = LINE_CAPACITIES[0] / block.capacity;
  const verticalScale = block.heightLevel + 1;
  const lineHeightRatio = PRINTED_GLYPH_SHARE * verticalScale + (1 - PRINTED_GLYPH_SHARE);
  return block.lines.map((line, lineIndex) => <div key={lineIndex} className="relative" style={{ height: `calc(var(--receipt-line-height) * ${lineHeightRatio})` }}>
    {line.map((glyph, glyphIndex) => glyph.character.trim() && <span key={glyphIndex} className="absolute inset-y-0 grid place-items-center overflow-visible"
      style={{ left: `${glyph.offset / block.capacity * 100}%`, width: `${glyph.width / block.capacity * 100}%` }}>
      <span className={`inline-block whitespace-pre leading-none${glyph.width >= 2 ? ' text-[1.2em]' : ''}`} style={{ transform: `scale(${horizontalScale}, ${verticalScale})` }}>{glyph.character}</span>
    </span>)}
  </div>);
}

const PreviewBlock = memo(function PreviewBlock({ item, api }: { item: ReceiptItem; api: ApiClient }) {
  if (item.type === 'eol') return <div className="h-(--receipt-line-height)" aria-label="空行" />;
  if (item.type === 'image' || item.type === 'qrcode') {
    const value = item.type === 'qrcode' ? printableText(item.value).trim() : '';
    return <div className={`flex min-w-0 ${JUSTIFY[item.alignment]}${item.type === 'image' ? ' my-2' : ''}`}>
      {item.type === 'qrcode' ? <QrImage key={value} value={value} /> : item.processedDataUrl ? <img alt="图片打印效果" src={item.processedDataUrl} className={previewImage} /> : <RemoteImage key={item.url.trim()} url={item.url.trim()} api={api} />}
    </div>;
  }
  const block = layoutPrintedBlock(item);
  if (!block) return null;
  const text = block.lines.map(line => line.map(glyph => glyph.character).join('').trim()).join('\n');
  return <div><span className="sr-only">{text}</span><div aria-hidden="true"><PrintedLines block={block} /></div></div>;
});

export default function ReceiptPreview({ items, api }: { items: readonly ReceiptItem[]; api: ApiClient }) {
  return <div className="relative isolate flex max-h-[60dvh] min-h-64 items-start justify-center overflow-auto rounded-lg border bg-muted px-3 pt-5 pb-8 sm:px-5">
    <div aria-hidden="true" className="dot-surface pointer-events-none absolute inset-0 -z-10 text-muted-foreground/25" />
    <div aria-label="58 毫米票面预览" className="receipt-paper w-full max-w-[17rem] shadow-md">
      <div className="receipt-paper-body">
        {items.map(item => <PreviewBlock key={item.id} item={item} api={api} />)}
      </div>
    </div>
  </div>;
}
