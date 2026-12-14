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
 *
 * Like a real deploy, a new version also renames the hashed entry bundle
 * (index.html and sw.js's precache list point at the new name) and the old
 * name stops existing (404), so an old index.html paired with a new build
 * can't load. `htmlCacheControl` sets the Cache-Control sent with HTML, e.g.
 * GitHub Pages' 'max-age=600'; everything else is 'no-cache'.
 */
export interface VersionServer { url: string, publishNewVersion(): void, close(): Promise<void> }
export interface VersionServerOptions { htmlCacheControl?: string }

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

export async function startVersionServer(options: VersionServerOptions = {}): Promise<VersionServer> {
  const root = resolve(process.cwd(), 'dist');
  const entry = /assets\/index-[\w-]+\.js/.exec(await readFile(resolve(root, 'index.html'), 'utf8'))?.[0];
  if (!entry) throw new Error('version-server: no entry bundle found in dist/index.html');
  let version = 0;
  const entryFor = (v: number) => (v ? entry.replace(/\.js$/, `-v${v}.js`) : entry);
  const server: Server = createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url || '/', 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const current = entryFor(version);
    if (path.endsWith('/' + current)) path = path.slice(0, -current.length) + entry; // same bytes, new name
    else if (/\/assets\/index-[\w-]+\.js$/.test(path)) { res.writeHead(404).end(); return; } // an earlier build's bundle
    const file = resolve(root, '.' + path);
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    try {
      let body: Buffer | string = await readFile(file);
      if (version && (path === '/sw.js' || extname(file) === '.html')) {
        body = body.toString('utf8').replaceAll(entry, current);
        if (path === '/sw.js') {
          // A real build also gets a new SW_BUILD (so a new cache, and the old
          // one is deleted on activation) and a new index.html revision.
          body = body
            .replace(/plant-asset-[^`'"]+/, m => `${m}-v${version}`)
            .replace(/("revision":")([0-9a-f]+)(","url":"index\.html")/, `$1$2v${version}$3`)
            + `\n// test build ${version}\n`;
        }
      }
      const cacheControl = extname(file) === '.html' && options.htmlCacheControl || 'no-cache';
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': cacheControl });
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
