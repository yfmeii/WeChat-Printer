import dns from 'node:dns';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net, { type LookupFunction } from 'node:net';
import path from 'node:path';
import { URL } from 'node:url';

const IMAGE_PROXY_MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_PROXY_MAX_REDIRECTS = 3;
const UPSTREAM_TIMEOUT_MS = 30_000;
const USER_AGENT = 'WeChatPrinter/1.0';
export const IMAGE_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
export const HOSTED_IMAGE_TTL_MS = 60 * 60 * 1000;
const HOSTED_IMAGE_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const HOSTED_IMAGE_PATH_PREFIX = 'images/';
const HOSTED_IMAGE_FILE_PATTERN = /^([A-Za-z0-9_-]{22})\.(png|jpg)$/;
const HOSTED_IMAGE_CONTENT_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg' };

interface PublicImage {
  contentType: string;
  body: Buffer;
}

export class ImageUploadError extends Error {
  constructor(readonly code: 'invalid_image' | 'image_too_large' | 'image_host_unavailable', message: string) {
    super(message);
  }
}

interface ImageHostOptions {
  publicBaseUrl?: string | undefined;
  storageDirectory: string;
  now?: () => number;
  onCleanupError?: (error: unknown) => void;
}

function parseImageDataUrl(dataUrl: string) {
  const match = /^data:image\/(png|jpeg|jpg);base64,([a-z0-9+/]+={0,2})$/i.exec(dataUrl);
  if (!match) throw new ImageUploadError('invalid_image', '请提供 Base64 编码的 PNG 或 JPEG 图片。');
  const extension = match[1].toLowerCase() === 'png' ? 'png' : 'jpg';
  const encodedImage = match[2];
  const imageData = Buffer.from(encodedImage, 'base64');
  if (imageData.length > IMAGE_UPLOAD_MAX_BYTES) throw new ImageUploadError('image_too_large', '图片大小不能超过 8 MiB。');
  if (imageData.toString('base64') !== encodedImage || !hasImageSignature(extension, imageData)) {
    throw new ImageUploadError('invalid_image', '图片内容与格式不符。');
  }
  return { extension, imageData };
}

function normalizePublicBaseUrl(value: string): string {
  const target = URL.parse(value.trim());
  if (!target || (target.protocol !== 'http:' && target.protocol !== 'https:')) throw new Error('WECHAT_PRINTER_PUBLIC_URL 必须是 HTTP 或 HTTPS 地址');
  if (target.username || target.password) throw new Error('WECHAT_PRINTER_PUBLIC_URL 不能包含用户名或密码');
  if (target.search || target.hash) throw new Error('WECHAT_PRINTER_PUBLIC_URL 不能包含查询参数或锚点');
  if (!target.pathname.endsWith('/')) target.pathname += '/';
  return target.href;
}

function hasImageSignature(extension: string, imageData: Buffer): boolean {
  if (extension === 'png') return imageData.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return imageData.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
}

function ignoreMissingFile(error: unknown): null {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
  throw error;
}

export function createImageHost({ publicBaseUrl, storageDirectory, now = Date.now, onCleanupError = console.error }: ImageHostOptions) {
  const imageBaseUrl = publicBaseUrl?.trim() ? new URL(HOSTED_IMAGE_PATH_PREFIX, normalizePublicBaseUrl(publicBaseUrl)) : null;

  // Keep the expiry on disk so reads and cleanup agree across restarts.
  function getExpiry(stats: { mtimeMs: number }) {
    return Math.round(stats.mtimeMs) + HOSTED_IMAGE_TTL_MS;
  }

  async function cleanupExpiredImages() {
    const fileNames = await fs.readdir(storageDirectory).catch(ignoreMissingFile);
    const currentTime = now();
    for (const fileName of fileNames ?? []) {
      if (!HOSTED_IMAGE_FILE_PATTERN.test(fileName)) continue;
      const filePath = path.join(storageDirectory, fileName);
      const stats = await fs.lstat(filePath).catch(ignoreMissingFile);
      if (stats?.isFile() && getExpiry(stats) <= currentTime) {
        await fs.rm(filePath, { force: true }).catch(onCleanupError);
      }
    }
  }

  const runCleanup = () => { void cleanupExpiredImages().catch(onCleanupError); };
  runCleanup();
  const cleanupTimer = setInterval(runCleanup, HOSTED_IMAGE_SWEEP_INTERVAL_MS);
  cleanupTimer.unref();

  return {
    async upload(dataUrl: string) {
      if (!imageBaseUrl) throw new ImageUploadError('image_host_unavailable', '请联系服务管理员配置图片的公网访问地址，或使用已有的公网图片链接。');
      const { extension, imageData } = parseImageDataUrl(dataUrl);
      const fileName = `${randomBytes(16).toString('base64url')}.${extension}`;
      const filePath = path.join(storageDirectory, fileName);
      await fs.mkdir(storageDirectory, { recursive: true, mode: 0o700 });
      await fs.writeFile(filePath, imageData, { flag: 'wx', mode: 0o600 });
      const uploadedAt = now();
      try {
        await fs.utimes(filePath, uploadedAt / 1000, uploadedAt / 1000);
      } catch (error) {
        await fs.rm(filePath, { force: true }).catch(onCleanupError);
        throw error;
      }
      return { url: new URL(fileName, imageBaseUrl).href, expiresAt: uploadedAt + HOSTED_IMAGE_TTL_MS };
    },
    async readHostedImage(fileName: string) {
      const match = HOSTED_IMAGE_FILE_PATTERN.exec(fileName);
      if (!match) return null;
      const filePath = path.join(storageDirectory, fileName);
      const stats = await fs.lstat(filePath).catch(ignoreMissingFile);
      if (!stats?.isFile()) return null;
      const expiresAt = getExpiry(stats);
      if (expiresAt <= now()) {
        await fs.rm(filePath, { force: true }).catch(onCleanupError);
        return null;
      }
      const body = await fs.readFile(filePath).catch(ignoreMissingFile);
      return body && expiresAt > now() ? { contentType: HOSTED_IMAGE_CONTENT_TYPES[match[2]], body, expiresAt } : null;
    },
    hostedFileNameFromUrl(url: string) {
      const target = URL.parse(url);
      if (!imageBaseUrl || !target || target.origin !== imageBaseUrl.origin || !target.pathname.startsWith(imageBaseUrl.pathname)) return null;
      const fileName = target.pathname.slice(imageBaseUrl.pathname.length);
      return HOSTED_IMAGE_FILE_PATTERN.test(fileName) ? fileName : null;
    },
    close() {
      clearInterval(cleanupTimer);
    },
  };
}

export type ImageHost = ReturnType<typeof createImageHost>;

const privateAddresses = new net.BlockList();
privateAddresses.addSubnet('0.0.0.0', 8, 'ipv4');
privateAddresses.addSubnet('10.0.0.0', 8, 'ipv4');
privateAddresses.addSubnet('100.64.0.0', 10, 'ipv4');
privateAddresses.addSubnet('127.0.0.0', 8, 'ipv4');
privateAddresses.addSubnet('169.254.0.0', 16, 'ipv4');
privateAddresses.addSubnet('172.16.0.0', 12, 'ipv4');
privateAddresses.addSubnet('192.168.0.0', 16, 'ipv4');
privateAddresses.addSubnet('224.0.0.0', 3, 'ipv4');
privateAddresses.addSubnet('::', 96, 'ipv6');
privateAddresses.addSubnet('fc00::', 7, 'ipv6');
privateAddresses.addSubnet('fe80::', 10, 'ipv6');
privateAddresses.addSubnet('fec0::', 10, 'ipv6');
privateAddresses.addSubnet('ff00::', 8, 'ipv6');

export function isPrivateAddress(address: string): boolean {
  const family = net.isIP(address);
  return family !== 0 && privateAddresses.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

function isPublicLookupAddress({ address, family }: dns.LookupAddress): boolean {
  return (family === 4 || family === 6) && net.isIP(address) === family && !isPrivateAddress(address);
}

const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  if (options.all) {
    dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, []);
      const publicAddresses = addresses.filter(isPublicLookupAddress);
      if (publicAddresses.length === 0) return callback(new Error('不允许访问内网地址'), []);
      callback(null, publicAddresses);
    });
    return;
  }
  dns.lookup(hostname, { ...options, all: false }, (error, address, family) => {
    if (error) return callback(error, '', 0);
    if (!isPublicLookupAddress({ address, family })) return callback(new Error('不允许访问内网地址'), '', 0);
    callback(null, address, family);
  });
};

/** Fetches a public image for the editor preview and checks the destination on each redirect. */
export function fetchPublicImage(rawUrl: string, redirectsRemaining = IMAGE_PROXY_MAX_REDIRECTS): Promise<PublicImage> {
  return new Promise((resolve, reject) => {
    const target = typeof rawUrl === 'string' ? URL.parse(rawUrl) : null;
    if (!target) { reject(new Error('图片地址无效')); return; }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') { reject(new Error('只支持 HTTP 或 HTTPS 图片地址')); return; }
    if (isPrivateAddress(target.hostname.replace(/^\[|\]$/g, ''))) {
      reject(new Error('不允许访问内网地址'));
      return;
    }
    const transport = target.protocol === 'https:' ? https : http;
    const request = transport.get(target, { lookup: publicOnlyLookup, headers: { 'User-Agent': USER_AGENT } }, (response) => {
      response.on('error', reject);
      const statusCode = response.statusCode ?? 0;
      const location = response.headers.location;
      if (statusCode >= 300 && statusCode < 400 && location) {
        response.resume();
        if (redirectsRemaining <= 0) { reject(new Error('图片重定向次数过多')); return; }
        const nextTarget = URL.parse(location, target.href);
        if (!nextTarget) { reject(new Error('图片地址无效')); return; }
        fetchPublicImage(nextTarget.toString(), redirectsRemaining - 1).then(resolve, reject);
        return;
      }
      if (statusCode !== 200) { response.resume(); reject(new Error(`图片请求失败（HTTP ${statusCode}）`)); return; }
      const chunks: Buffer[] = [];
      let receivedBytes = 0;
      response.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.length;
        if (receivedBytes > IMAGE_PROXY_MAX_BYTES) { request.destroy(new Error('图片超过 10MB')); return; }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({ contentType: response.headers['content-type'] || 'application/octet-stream', body: Buffer.concat(chunks) }));
    });
    request.on('error', reject);
    request.setTimeout(UPSTREAM_TIMEOUT_MS, () => request.destroy(new Error('图片请求超时')));
  });
}
