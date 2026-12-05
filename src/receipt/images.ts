import type { ApiClient } from '../lib/contracts';

export interface Crop {
  left: number;
  top: number;
  size: number;
}

export interface ImageTone {
  gamma: number;
  contrast: number;
  background: 'white' | 'black';
}

export const IMAGE_SIZE = 280;
export const DEFAULT_TONE: ImageTone = { gamma: 1, contrast: 0, background: 'white' };

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function boundCrop({ left, top, size }: Crop, width: number, height: number): Crop {
  const side = clamp(size, 1, Math.min(width, height));
  return { left: clamp(left, 0, width - side), top: clamp(top, 0, height - side), size: side };
}

export function applyDither({ data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>, { gamma, contrast, background }: ImageTone = DEFAULT_TONE): void {
  const luminance = new Float32Array(width * height);
  const backdrop = background === 'black' ? 0 : 255;
  const contrastFactor = 259 * (contrast + 255) / (255 * (259 - contrast));
  for (let position = 0; position < luminance.length; position++) {
    const pixel = position * 4;
    const alpha = data[pixel + 3] / 255;
    const light = (data[pixel] * 0.299 + data[pixel + 1] * 0.587 + data[pixel + 2] * 0.114) * alpha + backdrop * (1 - alpha);
    luminance[position] = clamp(contrastFactor * (255 * Math.pow(light / 255, 1 / gamma) - 128) + 128, 0, 255);
  }
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const position = row * width + column;
      const value = luminance[position] < 128 ? 0 : 255;
      const error = luminance[position] - value;
      const pixel = position * 4;
      data[pixel] = data[pixel + 1] = data[pixel + 2] = value;
      data[pixel + 3] = 255;
      if (column + 1 < width) luminance[position + 1] += error * 7 / 16;
      if (row + 1 < height) {
        if (column > 0) luminance[position + width - 1] += error * 3 / 16;
        luminance[position + width] += error * 5 / 16;
        if (column + 1 < width) luminance[position + width + 1] += error / 16;
      }
    }
  }
}

export function renderMonochrome(image: HTMLImageElement, crop: Crop | null = null, tone: ImageTone = DEFAULT_TONE): string {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, IMAGE_SIZE / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = crop ? IMAGE_SIZE : Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = crop ? IMAGE_SIZE : Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('浏览器无法处理图片。');
  if (crop) context.drawImage(image, crop.left, crop.top, crop.size, crop.size, 0, 0, IMAGE_SIZE, IMAGE_SIZE);
  else context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  applyDither(pixels, tone);
  context.putImageData(pixels, 0, 0);
  return canvas.toDataURL('image/png');
}

export function isImageUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try { return ['https:', 'http:'].includes(new URL(value).protocol); }
  catch { return false; }
}

export async function fetchPreviewImage(api: ApiClient, url: string, signal?: AbortSignal) {
  if (!isImageUrl(url)) throw new Error('请输入完整的 HTTP 或 HTTPS 图片链接。');
  const response = await api(`/v1/image-proxy?url=${encodeURIComponent(url.trim())}`, { method: 'GET', raw: true, ...(signal ? { signal } : {}) });
  if (!response.ok) throw new Error(`图片读取失败（HTTP ${response.status}）。`);
  const expiresAt = Date.parse(response.headers.get('X-Image-Expires-At') ?? '');
  return { blob: await response.blob(), expiresAt: Number.isFinite(expiresAt) ? expiresAt : null };
}

export async function fetchImageBlob(api: ApiClient, url: string, signal?: AbortSignal): Promise<Blob> {
  return (await fetchPreviewImage(api, url, signal)).blob;
}

export async function decodeImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error();
    return image;
  } catch {
    URL.revokeObjectURL(url);
    throw new Error('无法读取图片，请选择其他图片。');
  }
}
