/**
 * Downloads the official game build (Poki CDN) into the cache and keeps a small
 * metadata file per version. Game files never leave the cache: not committed,
 * never packaged in the installer (installed app: <userData>/game-cache).
 *
 * Layout:
 *   cache/current.json                    -> { versionId, base, ... }
 *   cache/builds/<versionId>/...          -> mirror of the CDN paths
 *   cache/builds/<versionId>/.client-meta.json
 */
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { CDN_HEADERS, GAME_ID, GDN_HOST, KNOWN_THEMES, POKI_GAMES_HOST, cacheDir } from './constants';
import { readManifest, sha256File, writeManifest, hashesOf } from './integrity';

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string>;
  headers?: { get(name: string): string | null };
}>;

export interface BuildInfo {
  versionId: string;
  base: string; // https://<id>.gdn.poki.com/<versionId>/
  dir: string;  // absolute path to cache/builds/<versionId>
}

export interface BuildMeta {
  versionId: string;
  base: string;
  downloadedAt: string;
  complete: boolean;
  themes: string[];
  fileCount: number;
  totalBytes: number;
  failed: string[];
  /** Referenced somewhere but not hosted on the CDN (404) - unused by the game. */
  missingOptional: string[];
  lazyFetched: string[];
}

export type Progress = (p: { done: number; total: number; bytes: number; file?: string; phase: string }) => void;

const log = (...a: unknown[]) => console.log('[build-cache]', ...a);

export function buildDir(versionId: string): string {
  return path.join(cacheDir(), 'builds', versionId);
}

function infoFor(versionId: string): BuildInfo {
  return { versionId, base: `${GDN_HOST}/${versionId}/`, dir: buildDir(versionId) };
}

/** Reads the build currently selected in cache/current.json (if any). */
export function currentBuild(): BuildInfo | null {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(cacheDir(), 'current.json'), 'utf8'));
    if (j.versionId && fs.existsSync(path.join(buildDir(j.versionId), 'index.html'))) return infoFor(j.versionId);
  } catch { /* none yet */ }
  return null;
}

export function readMeta(info: BuildInfo): BuildMeta | null {
  try { return JSON.parse(fs.readFileSync(path.join(info.dir, '.client-meta.json'), 'utf8')); } catch { return null; }
}

async function writeMeta(info: BuildInfo, meta: BuildMeta) {
  await fsp.writeFile(path.join(info.dir, '.client-meta.json'), JSON.stringify(meta, null, 2));
}

/** Asks the official Poki iframe page which game version is live right now. */
export async function resolveLiveVersion(fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<string> {
  const qs = new URLSearchParams({
    tag: 'pg-thirdrail', site_id: '3', iso_lang: 'en', country: 'US',
    poki_url: 'https://poki.com/en/g/subway-surfers', hoist: 'yes',
  });
  const r = await fetchImpl(`${POKI_GAMES_HOST}?${qs}`, {
    headers: { ...CDN_HEADERS, Referer: 'https://poki.com/' },
    signal: AbortSignal.timeout(15000), // offline -> fall back to the cached build quickly
  });
  if (!r.ok) throw new Error(`games.poki.com answered ${r.status}`);
  const html = await r.text();
  const m = html.match(/game_version_id=([0-9a-f-]{36})/) || html.match(/"gameVersion"\s*:\s*"([0-9a-f-]{36})"/);
  if (!m) throw new Error('could not find game_version_id in games.poki.com page (format changed?)');
  return m[1];
}

/** Strips query/hash and leading slashes; rejects path traversal. */
export function safeRelPath(p: string): string | null {
  let rel = decodeURIComponent(p.split('#')[0].split('?')[0]).replace(/^\/+/, '');
  if (rel === '') rel = 'index.html';
  const norm = path.posix.normalize(rel);
  if (norm.startsWith('..') || path.isAbsolute(norm) || norm.includes('\0')) return null;
  return norm;
}

async function fetchToFile(fetchImpl: FetchLike, url: string, dest: string, tries = 4): Promise<number> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetchImpl(url, { headers: CDN_HEADERS, signal: AbortSignal.timeout(60000) });
      if (r.status === 404) throw Object.assign(new Error(`404 ${url}`), { notFound: true });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      const buf = Buffer.from(await r.arrayBuffer());
      // Truncated transfer check: Content-Length is the body size unless the CDN compressed it.
      const len = r.headers?.get('content-length');
      const enc = r.headers?.get('content-encoding');
      if (len && !enc && Number(len) !== buf.length) throw new Error(`truncated ${url}: ${buf.length}/${len} bytes`);
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.part`;
      await fsp.writeFile(tmp, buf);
      await fsp.rename(tmp, dest);
      return buf.length;
    } catch (e) {
      lastErr = e;
      if ((e as { notFound?: boolean }).notFound) throw e;
      await new Promise((res) => setTimeout(res, 500 * 2 ** i));
    }
  }
  throw lastErr;
}

/** Fetches one file of a build into the cache (used for lazy cache misses too). */
export async function fetchBuildFile(info: BuildInfo, rel: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<string> {
  const safe = safeRelPath(rel);
  if (!safe) throw new Error(`unsafe path ${rel}`);
  const dest = path.join(info.dir, safe);
  if (!fs.existsSync(dest)) await fetchToFile(fetchImpl, info.base + safe, dest);
  return dest;
}

/** Static ES module imports / modulepreloads are plain text even in the obfuscated bundle. */
function staticJsRefs(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(/["'`]\.\/([\w.-]+\.js)["'`]/g)) out.add(m[1]);
  return [...out];
}

function htmlRefs(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/(?:src|href)=["']([^"':]+?)["']/g)) {
    if (m[1].startsWith('//')) continue; // protocol-relative = third party (Poki SDK)
    const rel = safeRelPath(m[1]);
    if (rel && !rel.startsWith('/')) out.add(rel);
  }
  return [...out];
}

/**
 * Evaluates the obfuscator's string-decoder code and returns the decoded
 * values. Node CLI: webcrack's default (isolated-vm). Electron: a hidden,
 * sandboxed, offline Chromium renderer (isolated-vm has no Electron build).
 */
export type DeobSandbox = (code: string) => Promise<unknown>;

/**
 * Dynamic imports are hidden behind the obfuscator's string array, so we run
 * the deobfuscator (webcrack) over each JS file to discover them. The output
 * is also kept in cache/recon/<version>/ for the recon.
 */
async function deobfuscate(code: string, sandbox?: DeobSandbox): Promise<string> {
  const { webcrack } = await import('webcrack');
  const r = await webcrack(code, { unpack: false, deobfuscate: true, unminify: true, jsx: false, mangle: false, ...(sandbox ? { sandbox } : {}) });
  return r.code;
}

export function reconDir(versionId: string): string {
  return path.join(cacheDir(), 'recon', versionId);
}

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

export interface DownloadOptions {
  versionId?: string;
  fetchImpl?: FetchLike;
  onProgress?: Progress;
  concurrency?: number;
  /** Also write deobfuscated JS into cache/recon (default true). */
  deob?: boolean;
  /** Evaluator for the deobfuscator (required inside Electron). */
  sandbox?: DeobSandbox;
}

/**
 * Ensures a complete copy of the build exists in ./cache. Resolves the live
 * version unless one is given. Falls back to the last cached version offline.
 */
export async function ensureBuild(opts: DownloadOptions = {}): Promise<BuildInfo> {
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const progress = opts.onProgress ?? (() => {});
  let versionId = opts.versionId;
  if (!versionId) {
    try {
      progress({ done: 0, total: 0, bytes: 0, phase: 'resolving version' });
      versionId = await resolveLiveVersion(fetchImpl);
      log('live version', versionId);
    } catch (e) {
      const cur = currentBuild();
      if (cur) { log('offline? using cached', cur.versionId, String(e)); return cur; }
      throw e;
    }
  }
  const info = infoFor(versionId);
  const meta = readMeta(info);
  if (meta?.complete) { await setCurrent(info); return info; }

  await fsp.mkdir(info.dir, { recursive: true });
  const failed: string[] = [];
  let bytes = 0;
  const missingOptional: string[] = [];
  const get = async (rel: string, optional = false): Promise<boolean> => {
    try {
      const dest = path.join(info.dir, rel);
      if (!fs.existsSync(dest)) { const n = await fetchToFile(fetchImpl, info.base + rel, dest); bytes += n; }
      return true;
    } catch (e) { (optional ? missingOptional : failed).push(rel); return false; }
  };

  // 1. Entry files.
  progress({ done: 0, total: 0, bytes, phase: 'index' });
  if (!(await get('index.html'))) throw new Error('could not download index.html');
  await get('asset-sizes.json');
  const indexHtml = await fsp.readFile(path.join(info.dir, 'index.html'), 'utf8');

  // 2. JS graph (static refs + deobfuscated dynamic imports).
  progress({ done: 0, total: 0, bytes, phase: 'scripts' });
  const jsQueue: { rel: string; optional: boolean }[] = htmlRefs(indexHtml).filter((r) => r.endsWith('.js')).map((rel) => ({ rel, optional: false }));
  const seenJs = new Set<string>();
  const rdir = reconDir(versionId);
  while (jsQueue.length) {
    const { rel, optional } = jsQueue.shift()!;
    if (seenJs.has(rel)) continue;
    seenJs.add(rel);
    if (!(await get(rel, optional))) continue;
    const src = await fsp.readFile(path.join(info.dir, rel), 'utf8');
    const dir = path.posix.dirname(rel);
    const refs = new Set(staticJsRefs(src));
    const deobRefs = new Set<string>();
    if (opts.deob !== false) {
      try {
        const out = path.join(rdir, rel);
        let deob: string;
        if (fs.existsSync(out)) deob = await fsp.readFile(out, 'utf8');
        else {
          deob = await deobfuscate(src, opts.sandbox);
          await fsp.mkdir(path.dirname(out), { recursive: true });
          await fsp.writeFile(out, deob);
        }
        for (const r of staticJsRefs(deob)) if (!refs.has(r)) deobRefs.add(r);
      } catch (e) { log('deobfuscation failed for', rel, String(e)); }
    }
    // Only index.html entries are mandatory; anything discovered inside JS is optional
    // (e.g. ./sw.js, a service worker the game disables with NOSW and the CDN does not host).
    for (const r of refs) jsQueue.push({ rel: path.posix.join(dir, r), optional: true });
    for (const r of deobRefs) jsQueue.push({ rel: path.posix.join(dir, r), optional: true });
  }

  // 3. Asset list from the game's own manifest + every World Tour bundle that exists.
  const files = new Set<string>();
  const htmlAssets = htmlRefs(indexHtml).filter((r) => !r.endsWith('.js'));
  try {
    const sizes = JSON.parse(await fsp.readFile(path.join(info.dir, 'asset-sizes.json'), 'utf8'));
    for (const k of Object.keys(sizes.files ?? {})) files.add(k);
    for (const k of Object.keys(sizes.atlases ?? {})) files.add(k);
  } catch { failed.push('asset-sizes.json(parse)'); }
  const themes: string[] = [];
  progress({ done: 0, total: 0, bytes, phase: 'bundles' });
  for (const t of KNOWN_THEMES) {
    if (await get(`bundles/${t}/manifest.json`, true)) {
      themes.push(t);
      try {
        const m = JSON.parse(await fsp.readFile(path.join(info.dir, `bundles/${t}/manifest.json`), 'utf8'));
        for (const k of Object.keys(m.assetSizes?.files ?? {})) files.add(k);
        for (const k of Object.keys(m.assetSizes?.atlases ?? {})) files.add(k);
      } catch { failed.push(`bundles/${t}/manifest.json(parse)`); }
    }
  }
  // Font css files reference ../assets/font/*; manifest webmanifest references icons. Covered by asset-sizes.

  const list = [...files].map(safeRelPath).filter((x): x is string => !!x);
  let done = 0;
  for (const r of htmlAssets) if (!files.has(r)) await get(r, true); // e.g. favicons the CDN does not host
  await pool(list, opts.concurrency ?? 6, async (rel) => {
    await get(rel);
    done++;
    if (done % 25 === 0 || done === list.length) progress({ done, total: list.length, bytes, file: rel, phase: 'assets' });
  });

  // Verification: hash every file (size + SHA-256) into .integrity.json.
  if (failed.length === 0) {
    progress({ done: 0, total: 0, bytes, phase: 'verifying' });
    await writeManifest(info, (d, t) => progress({ done: d, total: t, bytes, phase: 'verifying' }));
  }

  const newMeta: BuildMeta = {
    versionId, base: info.base, downloadedAt: new Date().toISOString(),
    complete: failed.length === 0, themes,
    fileCount: list.length + seenJs.size + 2, totalBytes: bytes, failed, missingOptional, lazyFetched: meta?.lazyFetched ?? [],
  };
  await writeMeta(info, newMeta);
  await setCurrent(info);
  log(`done: ${newMeta.fileCount} files, ${(bytes / 1e6).toFixed(1)} MB new, themes=${themes.join(',')}, failed=${failed.length}`);
  return info;
}

async function setCurrent(info: BuildInfo) {
  await fsp.mkdir(cacheDir(), { recursive: true });
  await fsp.writeFile(path.join(cacheDir(), 'current.json'), JSON.stringify({ versionId: info.versionId, base: info.base, gameId: GAME_ID }, null, 2));
}

/** Records a file that had to be fetched lazily (cache miss at runtime). */
export async function noteLazyFetch(info: BuildInfo, rel: string) {
  const meta = readMeta(info);
  if (!meta) return;
  if (!meta.lazyFetched.includes(rel)) {
    meta.lazyFetched.push(rel);
    await writeMeta(info, meta);
  }
}

/**
 * Re-downloads the given files from the official source and updates their
 * manifest entries. Returns the files that could not be fetched.
 */
export async function repairFiles(info: BuildInfo, rels: string[], fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<string[]> {
  const failed: string[] = [];
  const m = readManifest(info);
  for (const rel of rels) {
    const dest = path.join(info.dir, rel);
    await fsp.rm(dest, { force: true });
    try {
      await fetchToFile(fetchImpl, info.base + rel, dest);
      if (m) m.files[rel] = { size: (await fsp.stat(dest)).size, sha256: await sha256File(dest) };
    } catch { failed.push(rel); }
  }
  if (m) {
    Object.assign(m, hashesOf(m.files));
    await fsp.writeFile(path.join(info.dir, '.integrity.json'), JSON.stringify(m));
  }
  log(`repaired ${rels.length - failed.length}/${rels.length} file(s)`);
  return failed;
}

/**
 * Deobfuscates every JS file of a cached build into cache/recon/<v>/ (used when
 * the recon is needed but the build was downloaded without it).
 */
export async function deobfuscateBuild(info: BuildInfo, sandbox?: DeobSandbox): Promise<number> {
  const assets = path.join(info.dir, 'assets');
  let n = 0;
  for (const f of await fsp.readdir(assets)) {
    if (!f.endsWith('.js')) continue;
    const out = path.join(reconDir(info.versionId), 'assets', f);
    if (fs.existsSync(out)) continue;
    const code = await deobfuscate(await fsp.readFile(path.join(assets, f), 'utf8'), sandbox);
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.writeFile(out, code);
    n++;
  }
  return n;
}
