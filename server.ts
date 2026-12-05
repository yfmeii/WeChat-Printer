import http from 'node:http';
import path from 'node:path';
import { createStore } from './server/store.ts';
import { createVerificationRegistry } from './server/verification.ts';
import { createWechatPrinter } from './server/wechat-printer.ts';
import { createImageHost, fetchPublicImage } from './server/image-host.ts';
import { createRequestHandler, type LogLevel } from './server/app.ts';

const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = import.meta.dirname;
const DATA_DIRECTORY = process.env.WECHAT_PRINTER_DATA_DIR ? path.resolve(process.env.WECHAT_PRINTER_DATA_DIR) : path.join(ROOT, 'data');
const PUBLIC_URL = process.env.WECHAT_PRINTER_PUBLIC_URL?.trim();
const TRUST_PROXY = process.env.TRUST_PROXY === '1';

function log(level: LogLevel, message: string, detail = '') {
  const suffix = detail ? ` | ${String(detail).replace(/\s+/g, ' ').trim()}` : '';
  const line = `[${new Date().toISOString()}] [${level}] ${message}${suffix}`;
  if (level === 'ERROR') console.error(line);
  else if (level === 'WARN') console.warn(line);
  else console.log(line);
}

let imageHost: ReturnType<typeof createImageHost>;
try {
  imageHost = createImageHost({
    publicBaseUrl: PUBLIC_URL,
    storageDirectory: path.join(DATA_DIRECTORY, 'images'),
    onCleanupError: (error) => log('WARN', '过期图片清理失败', error instanceof Error ? error.message : String(error)),
  });
} catch (error) {
  log('ERROR', '图床配置无效', error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const store = createStore({ dataDirectory: DATA_DIRECTORY });
const handleRequest = createRequestHandler({
  store,
  verifications: createVerificationRegistry(),
  printer: createWechatPrinter(),
  imageHost,
  fetchPublicImage,
  staticRoot: path.join(ROOT, 'dist'),
  log,
  trustProxy: TRUST_PROXY,
});

const server = http.createServer(handleRequest);

server.listen(PORT, HOST, () => {
  log('INFO', `WeChat Printer local app is running at http://${HOST}:${PORT}`);
  log('INFO', `Data directory: ${DATA_DIRECTORY}`);
  log('INFO', PUBLIC_URL ? `Image host: ${PUBLIC_URL}` : 'Image uploads disabled (WECHAT_PRINTER_PUBLIC_URL is unset)');
});

server.on('error', (error) => {
  log('ERROR', '本地服务错误', error.message);
  if (!server.listening) {
    imageHost.close();
    store.close();
  }
  process.exitCode = 1;
});

function shutdown(signal: NodeJS.Signals) {
  server.close(() => {
    imageHost.close();
    store.close();
    log('INFO', `${signal}: local app stopped`);
    process.exit(0);
  });
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
