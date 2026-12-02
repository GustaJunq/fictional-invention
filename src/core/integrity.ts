/**
 * Integrity of the cached game build.
 *
 *   .integrity.json (per version)   size + SHA-256 of every file, written right
 *                                   after a verified download
 *   codeHash                        SHA-256 over the hashes of the files that define
 *                                   behaviour (JS, index.html, data JSON, manifests):
 *                                   identifies the exact game build in run files
 *   buildHash                       same over every file
 *
 * At every start: quick check (every file exists with the recorded size) plus a
 * re-hash of the code files (~4 MB). Anything missing / modified is reported so
 * the caller can re-download it from the official source.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { BuildInfo } from './build-cache';

export interface FileEntry { size: number; sha256: string }
export interface IntegrityManifest {
  versionId: string;
  createdAt: string;
  files: Record<string, FileEntry>;
  codeHash: string;
  buildHash: string;
}

const MANIFEST = '.integrity.json';
const IGNORE = /(^|\/)\.(client-meta|integrity)\.json$|\.part$/;

/** Files whose content defines game behaviour (re-hashed on every start). */
export function isCodeFile(rel: string): boolean {
  return rel === 'index.html' || rel === 'asset-sizes.json' || /^assets\/[^/]+\.js$/.test(rel)
    || /^assets\/data\/[^/]+\.json$/.test(rel) || /^bundles\/[^/]+\/manifest\.json$/.test(rel);
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256');
  await new Promise<void>((res, rej) => {
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('end', () => res()).on('error', rej);
  });
  return h.digest('hex');
}

async function listFiles(dir: string, base = ''): Promise<string[]> {
  const out: string[] = [];
  for (const ent of await fsp.readdir(path.join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${ent.name}` : ent.name;
    if (ent.isDirectory()) out.push(...await listFiles(dir, rel));
    else if (!IGNORE.test(rel)) out.push(rel);
  }
  return out;
}

function combine(entries: [string, FileEntry][]): string {
  const h = createHash('sha256');
  for (const [rel, e] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) h.update(`${rel}\0${e.size}\0${e.sha256}\n`);
  return h.digest('hex');
}

export function hashesOf(files: Record<string, FileEntry>) {
  const all = Object.entries(files);
  return { codeHash: combine(all.filter(([r]) => isCodeFile(r))), buildHash: combine(all) };
}

export type IntegrityProgress = (done: number, total: number) => void;

/** Hashes every file of the build and writes the manifest. */
export async function writeManifest(info: BuildInfo, onProgress: IntegrityProgress = () => {}): Promise<IntegrityManifest> {
  const rels = await listFiles(info.dir);
  const files: Record<string, FileEntry> = {};
  let done = 0;
  for (const rel of rels) {
    const abs = path.join(info.dir, rel);
    files[rel] = { size: (await fsp.stat(abs)).size, sha256: await sha256File(abs) };
    if (++done % 50 === 0 || done === rels.length) onProgress(done, rels.length);
  }
  const m: IntegrityManifest = { versionId: info.versionId, createdAt: new Date().toISOString(), files, ...hashesOf(files) };
  await fsp.writeFile(path.join(info.dir, MANIFEST), JSON.stringify(m));
  return m;
}

export function readManifest(info: BuildInfo): IntegrityManifest | null {
  try { return JSON.parse(fs.readFileSync(path.join(info.dir, MANIFEST), 'utf8')); } catch { return null; }
}

export interface VerifyResult {
  ok: boolean;
  missing: string[];
  sizeMismatch: string[];
  modified: string[];   // code files whose SHA-256 differs from the manifest
  codeHash: string;     // hash of the code files as they are on disk now
  manifest: IntegrityManifest | null;
}

/** Quick check of all files + full re-hash of the code files. */
export async function verifyBuild(info: BuildInfo, onProgress: IntegrityProgress = () => {}): Promise<VerifyResult> {
  const m = readManifest(info);
  const res: VerifyResult = { ok: false, missing: [], sizeMismatch: [], modified: [], codeHash: '', manifest: m };
  if (!m) return res;
  const entries = Object.entries(m.files);
  const now: Record<string, FileEntry> = {};
  let done = 0;
  for (const [rel, e] of entries) {
    const abs = path.join(info.dir, rel);
    let st: fs.Stats | null = null;
    try { st = await fsp.stat(abs); } catch { /* missing */ }
    if (!st) res.missing.push(rel);
    else if (st.size !== e.size) res.sizeMismatch.push(rel);
    else if (isCodeFile(rel)) {
      const sha = await sha256File(abs);
      if (sha !== e.sha256) res.modified.push(rel);
      now[rel] = { size: st.size, sha256: sha };
    }
    if (++done % 100 === 0 || done === entries.length) onProgress(done, entries.length);
  }
  res.codeHash = hashesOf(now).codeHash;
  res.ok = !res.missing.length && !res.sizeMismatch.length && !res.modified.length && res.codeHash === m.codeHash;
  return res;
}

/** Deletes the given files so the downloader fetches them again from the official source. */
export async function dropFiles(info: BuildInfo, rels: string[]) {
  for (const rel of rels) await fsp.rm(path.join(info.dir, rel), { force: true });
}
