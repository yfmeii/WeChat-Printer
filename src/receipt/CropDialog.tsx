import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { RadioOptions } from '@/components/ui/radio-options';
import { ToastMessage } from '@/components/ui/toast';
import { getApiError } from '../lib/api.ts';
import type { ApiClient } from '../lib/contracts';
import { boundCrop, clamp, decodeImage, DEFAULT_TONE, fetchImageBlob, IMAGE_SIZE, renderMonochrome, type Crop, type ImageTone } from './images.ts';
import type { ReceiptItem } from './model.ts';

interface RangeFieldProps {
  label: string;
  value: number;
  display?: string | number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}

function RangeField({ label, value, display = value, min, max, step = 1, onChange }: RangeFieldProps) {
  return <label className="grid gap-2 text-sm">
    <span className="flex items-center justify-between gap-4"><span>{label}</span><span className="font-mono text-xs text-muted-foreground">{display}</span></span>
    <input type="range" min={min} max={max} step={step} value={value} aria-label={label} className="h-6 w-full accent-primary" onChange={event => onChange(Number(event.target.value))} />
  </label>;
}

const CORNERS = {
  nw: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize',
  ne: 'right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize',
  sw: 'left-0 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize',
  se: 'right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize',
};

interface CropDrag {
  clientX: number;
  clientY: number;
  crop: Crop;
  corner: string | undefined;
}

interface CropSelectionProps {
  image: HTMLImageElement;
  crop: Crop;
  onChange: (crop: Crop) => void;
}

function CropSelection({ image, crop, onChange }: CropSelectionProps) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<CropDrag | null>(null);
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const longSide = Math.max(width, height);
  const shortSide = Math.min(width, height);
  const minSize = Math.max(1, Math.round(shortSide * 0.15));
  function setSelection(selection: Crop) { onChange(boundCrop(selection, width, height)); }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const corner = event.target instanceof HTMLElement ? event.target.dataset.corner : undefined;
    drag.current = { clientX: event.clientX, clientY: event.clientY, crop, corner };
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    const cropFrame = frame.current;
    if (!start || !cropFrame || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const ratio = width / cropFrame.getBoundingClientRect().width;
    const deltaX = (event.clientX - start.clientX) * ratio;
    const deltaY = (event.clientY - start.clientY) * ratio;
    if (!start.corner) {
      setSelection({ ...start.crop, left: start.crop.left + deltaX, top: start.crop.top + deltaY });
      return;
    }
    const west = start.corner.endsWith('w');
    const north = start.corner.startsWith('n');
    const anchorX = start.crop.left + (west ? start.crop.size : 0);
    const anchorY = start.crop.top + (north ? start.crop.size : 0);
    const maxSize = Math.min(west ? anchorX : width - anchorX, north ? anchorY : height - anchorY);
    const delta = Math.abs(deltaX) >= Math.abs(deltaY) ? deltaX * (west ? -1 : 1) : deltaY * (north ? -1 : 1);
    const size = clamp(start.crop.size + delta, minSize, maxSize);
    setSelection({ left: anchorX - (west ? size : 0), top: anchorY - (north ? size : 0), size });
  }

  function moveWithKeys(event: KeyboardEvent<HTMLDivElement>) {
    const step = Math.max(1, shortSide / (event.shiftKey ? 20 : 150));
    const { key } = event;
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return;
    const [deltaX, deltaY] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[key];
    event.preventDefault();
    setSelection({ ...crop, left: crop.left + deltaX, top: crop.top + deltaY });
  }

  return <div className="grid gap-4">
    <div className="mx-auto grid aspect-square w-full max-w-80 place-items-center overflow-hidden rounded-md bg-muted">
      <div ref={frame} className="relative overflow-hidden" style={{ width: `${100 * width / longSide}%`, height: `${100 * height / longSide}%` }}>
        <img src={image.src} alt="裁剪原图" draggable={false} className="block size-full select-none" />
        <div role="group" tabIndex={0} aria-label="裁剪选区，可用方向键移动" className="absolute touch-none cursor-move border-2 border-white shadow-[0_0_0_600px_rgb(0_0_0/50%)] focus-visible:outline-2 focus-visible:outline-blue-500"
          style={{ left: `${100 * crop.left / width}%`, top: `${100 * crop.top / height}%`, width: `${100 * crop.size / width}%`, height: `${100 * crop.size / height}%` }}
          onPointerDown={startDrag} onPointerMove={moveDrag} onLostPointerCapture={() => { drag.current = null; }} onKeyDown={moveWithKeys}>
          {Object.entries(CORNERS).map(([corner, placement]) => <span key={corner} aria-hidden="true" data-corner={corner} className={`absolute grid size-6 place-items-center ${placement}`}><span className="pointer-events-none size-2.5 rounded-xs border border-zinc-700 bg-white" /></span>)}
        </div>
      </div>
    </div>
    <RangeField label="裁剪大小" value={Math.round(crop.size)} display={`${Math.round(crop.size)} × ${Math.round(crop.size)} px`} min={minSize} max={shortSide}
      onChange={size => setSelection({ left: crop.left + (crop.size - size) / 2, top: crop.top + (crop.size - size) / 2, size })} />
  </div>;
}

type AppliedImage = Required<Pick<ReceiptItem<'image'>, 'url' | 'processedDataUrl'>> & { imageExpiresAt: undefined; sourceBlob: Blob; crop: Crop; tone: ImageTone };

interface CropDialogProps {
  api: ApiClient;
  item: ReceiptItem<'image'>;
  file: File | null;
  onClose: () => void;
  onApply: (image: AppliedImage) => void;
}

export default function CropDialog({ api, item, file, onClose, onApply }: CropDialogProps) {
  const [source, setSource] = useState<{ image: HTMLImageElement; blob: Blob } | null>(null);
  const [failure, setFailure] = useState('');
  const [crop, setCrop] = useState<Crop | null>(null);
  const [tone, setTone] = useState(item.tone || DEFAULT_TONE);
  const [adjusting, setAdjusting] = useState(false);
  useEffect(() => {
    let disposed = false;
    let openedImage: HTMLImageElement | undefined;
    async function load() {
      const blob = file || item.sourceBlob || await fetchImageBlob(api, item.url);
      if (disposed) return;
      openedImage = await decodeImage(blob);
      if (disposed) { URL.revokeObjectURL(openedImage.src); return; }
      const { naturalWidth: width, naturalHeight: height } = openedImage;
      const size = Math.min(width, height);
      setCrop(!file && item.crop ? boundCrop(item.crop, width, height) : { left: (width - size) / 2, top: (height - size) / 2, size });
      setSource({ image: openedImage, blob });
    }
    load().catch((error: unknown) => { if (!disposed) setFailure(getApiError(error).message || '图片读取失败。'); });
    return () => {
      disposed = true;
      if (openedImage) URL.revokeObjectURL(openedImage.src);
    };
  }, [api, item, file]);

  const processed = useMemo(() => {
    if (!adjusting || !source || !crop) return null;
    try { return { dataUrl: renderMonochrome(source.image, crop, tone) }; }
    catch { return { error: '图片处理失败，请返回并重新选择裁剪区域。' }; }
  }, [source, adjusting, crop, tone]);

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{adjusting ? '调整黑白效果' : '裁剪图片'}</DialogTitle>
        <DialogDescription>{adjusting ? `打印图像为 ${IMAGE_SIZE} × ${IMAGE_SIZE} px。` : '拖动选区或使用方向键移动，拖动角点可调整大小。'}</DialogDescription>
      </DialogHeader>
      <ToastMessage message={failure || processed?.error} />
      {failure ? null : !source || !crop ? <p role="status" className="text-sm text-muted-foreground">正在读取图片…</p> : adjusting ? <div className="grid gap-4">
        {processed?.dataUrl && <img src={processed.dataUrl} alt="黑白打印效果" width={IMAGE_SIZE} height={IMAGE_SIZE} className="mx-auto aspect-square max-w-full border [image-rendering:pixelated]" />}
        <RangeField label="伽马" min={0.4} max={2.5} step={0.05} value={tone.gamma} display={tone.gamma.toFixed(2)} onChange={gamma => setTone(previous => ({ ...previous, gamma }))} />
        <RangeField label="对比度" min={-100} max={100} value={tone.contrast} display={tone.contrast > 0 ? `+${tone.contrast}` : tone.contrast} onChange={contrast => setTone(previous => ({ ...previous, contrast }))} />
        {source.blob.type.toLowerCase().split(';')[0] === 'image/png' && <RadioOptions label="透明区域" value={tone.background}
          options={[{ value: 'white', label: '白底' }, { value: 'black', label: '黑底' }]}
          onChange={background => setTone(previous => ({ ...previous, background }))} />}
      </div> : <CropSelection image={source.image} crop={crop} onChange={setCrop} />}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={adjusting ? () => setAdjusting(false) : onClose}>{adjusting ? '返回裁剪' : '取消'}</Button>
        <Button type="button" disabled={!source || !!failure || (adjusting && !processed?.dataUrl)} onClick={() => {
          if (!adjusting) setAdjusting(true);
          else if (processed?.dataUrl && source && crop) onApply({ url: '', processedDataUrl: processed.dataUrl, imageExpiresAt: undefined, sourceBlob: source.blob, crop, tone });
        }}>{adjusting ? '使用图片' : '下一步'}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
