import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { AddressInfo } from 'node:net';

/**
 * A tiny static server for the built app (dist/) that can "publish a new
 * version": after publishNewVersion(), sw.js is served with extra bytes, so
 * the browser's next update check installs a new worker — exactly what a
 * real deploy looks like to an open tab. (Playwright's request routing does
 * not see the browser's own service-worker update fetch, hence this server.)
 * Binds to 127.0.0.1 on a free port; serves only files under dist/.
 */
export interface VersionServer { url: string, publishNewVersion(): void, close(): Promise<void> }

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

export async function startVersionServer(): Promise<VersionServer> {
  const root = resolve(process.cwd(), 'dist');
  let version = 0;
  const server: Server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url || '/', 'http://x').pathname);
    const file = resolve(root, '.' + (path.endsWith('/') ? path + 'index.html' : path));
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    try {
      let body: Buffer | string = await readFile(file);
      if (path === '/sw.js' && version) body = body.toString('utf8') + `\n// test build ${version}\n`;
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    publishNewVersion: () => { version++; },
    close: () => new Promise(r => server.close(() => r())),
  };
}
