/**
 * Shared request handler used by both the Electron custom protocol and the
 * plain Node HTTP server (headless validation). Serves the cached build,
 * sanitizes index.html (no Poki SDK / portal scripts) and injects the client.
 */
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { BuildInfo, FetchLike, fetchBuildFile, noteLazyFetch, safeRelPath } from './build-cache';

export interface ServeResult { status: number; headers: Record<string, string>; body: Buffer | string }

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.pk': 'application/octet-stream',
  '.fbx': 'application/octet-stream', '.ico': 'image/x-icon',
};

export const CLIENT_PREFIX = '__client/';

export interface ServerOptions {
  build: BuildInfo;
  /** Directory holding dist/inject (the compiled overlay/hook script). */
  distDir: string;
  fetchImpl?: FetchLike;
  /** Allow fetching cache misses from the official CDN (default true). */
  lazyFetch?: boolean;
}

/**
 * Removes portal pieces from the game's index.html:
 *  - the Poki SDK <script> (ads, analytics, portal messaging) -> replaced by a local no-op stub
 *  - the inline console-capturing script (unbounded window._logs growth)
 * and injects the client script before the game module runs.
 */
export function sanitizeIndexHtml(html: string): { html: string; removed: string[] } {
  const removed: string[] = [];
  let out = html.replace(/<script[^>]*src=["'][^"']*poki-sdk[^"']*["'][^>]*>\s*<\/script>/gi, (m) => { removed.push(m.trim()); return ''; });
  out = out.replace(/<script>(?:(?!<\/script>)[\s\S])*?window\._logs(?:(?!<\/script>)[\s\S])*?<\/script>/g, (m) => {
    // Keep the GAME_CONFIG assignment that lives in the same inline script.
    const cfg = m.match(/window\.GAME_CONFIG\s*=\s*\{[\s\S]*?\}\s*;?/);
    const nosw = /window\.NOSW\s*=\s*true/.test(m) ? 'window.NOSW = true;\n' : '';
    removed.push('inline console-capture script');
    return `<script>\n${nosw}${cfg ? cfg[0] : ''}\n</script>`;
  });
  // Any other absolute third-party script tags (defensive; none expected besides the SDK).
  out = out.replace(/<script[^>]*src=["'](?:https?:)?\/\/[^"']+["'][^>]*>\s*<\/script>/gi, (m) => { removed.push(m.trim()); return ''; });
  // Favicons / PWA manifest: irrelevant in the client and some are not hosted on the CDN (404 noise).
  out = out.replace(/<link[^>]*rel=["'](?:icon|apple-touch-icon[\w-]*|manifest)["'][^>]*>/gi, (m) => { removed.push(m.trim()); return ''; });
  const inject = `<script src="/${CLIENT_PREFIX}inject.js"></script>`;
  out = out.replace(/<head>/i, `<head>\n    ${inject}`);
  return { html: out, removed };
}

export function createGameServer(opts: ServerOptions) {
  const lazy = opts.lazyFetch !== false;
  const inflight = new Map<string, Promise<string>>();

  async function readClientFile(rel: string): Promise<ServeResult> {
    const name = rel.slice(CLIENT_PREFIX.length);
    const file = path.join(opts.distDir, 'inject', path.basename(name));
    try {
      return { status: 200, headers: { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }, body: await fsp.readFile(file) };
    } catch { return { status: 404, headers: {}, body: 'not found' }; }
  }

  async function handle(urlPath: string): Promise<ServeResult> {
    const rel = safeRelPath(urlPath);
    if (!rel) return { status: 400, headers: {}, body: 'bad path' };
    if (rel.startsWith(CLIENT_PREFIX)) return readClientFile(rel);

    const file = path.join(opts.build.dir, rel);
    if (!fs.existsSync(file)) {
      if (!lazy) return { status: 404, headers: {}, body: 'not in cache' };
      try {
        let p = inflight.get(rel);
        if (!p) {
          p = fetchBuildFile(opts.build, rel, opts.fetchImpl);
          inflight.set(rel, p);
        }
        await p;
        inflight.delete(rel);
        console.log('[game-server] lazily cached', rel);
        noteLazyFetch(opts.build, rel).catch(() => {});
      } catch (e) {
        inflight.delete(rel);
        return { status: 404, headers: {}, body: `not available: ${String(e)}` };
      }
    }
    const ext = path.extname(rel).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' };
    if (rel === 'index.html') {
      const { html } = sanitizeIndexHtml(await fsp.readFile(file, 'utf8'));
      return { status: 200, headers, body: html };
    }
    return { status: 200, headers, body: await fsp.readFile(file) };
  }

  return { handle };
}
