/**
 * Track control through the game's own debug configuration (see RECON.md §3):
 *
 *   config.chunk = "a,b,c"  -> the route system returns exactly this list every
 *                              time it needs a new sequence (so it loops).
 *   config.route = "name"   -> every sequence is [default_fallback, <section>].
 *
 * Both are read live by RouteSystem.getSequence(), so editing the config
 * object (reached through the module export tap) changes the next sequence.
 * An unknown chunk name does NOT error in the game: it silently becomes an
 * empty chunk, so every name is validated against the catalog first.
 */
import { sscLog, sscWarn } from './console';
import { gameConfig } from './tap';

export interface ChunkInfo { name: string; blocks: number; pack: 'idle' | 'basic' | 'full' }

const PACKS = ['idle', 'basic', 'full'] as const;
let catalog: ChunkInfo[] | null = null;

/** Same naming rule as the game's chunk library (intro / RouteChunk._reportedName / node name). */
function collect(node: any, depth: number, pack: ChunkInfo['pack'], out: Map<string, ChunkInfo>) {
  if (!node || typeof node !== 'object' || depth <= 0) return;
  depth--;
  if (node.name === 'intro') { out.set('intro', { name: 'intro', blocks: 0, pack }); return; }
  const rc = node.components?.RouteChunk;
  if (rc) {
    const name = rc._reportedName || node.name;
    out.set(name, { name, blocks: rc._blockCount || 0, pack });
    return;
  }
  const kids = node.children ?? node;
  for (const k of Object.keys(kids)) collect(kids[k], depth, pack, out);
}

/** All chunk names of this build (read from the same JSON files the game loads). */
export async function loadChunkCatalog(): Promise<ChunkInfo[]> {
  if (catalog) return catalog;
  const out = new Map<string, ChunkInfo>();
  for (const pack of PACKS) {
    try {
      const r = await fetch(`/assets/data/chunks-${pack}.json`);
      if (r.ok) collect(await r.json(), 6, pack, out);
    } catch (e) { sscWarn(`chunk catalog: ${pack} failed`, e); }
  }
  catalog = [...out.values()];
  sscLog(`chunk catalog: ${catalog.length} chunks`);
  return catalog;
}

/** Section names of the normal route pool (runtime, from the route builder). */
export function sectionNames(): string[] {
  const b = (window as any).game?.route?.builder;
  return b?.sectionsMid ? Object.keys(b.sectionsMid) : [];
}

function cfgOrThrow() {
  const cfg = gameConfig();
  if (!cfg) throw new Error('game config not reachable (export tap missing?)');
  return cfg;
}

/** Normalises the accepted spellings (routeChunk_x / route_chunk_x / x). */
const norm = (n: string) => n.trim().replace(/^routeChunk_/, '').replace(/^route_chunk_/, '');

export async function forceChunks(names: string[], opts: { immediate?: boolean } = {}): Promise<string[]> {
  const cat = await loadChunkCatalog();
  const known = new Set(cat.map((c) => c.name));
  const list = names.map(norm).filter(Boolean);
  const bad = list.filter((n) => !known.has(n) || n === 'intro');
  if (!list.length || bad.length) throw new Error(`unknown chunk(s): ${bad.join(', ') || '(empty)'}`);
  const cfg = cfgOrThrow();
  cfg.chunk = list.join(',');
  cfg.route = '';
  if (opts.immediate) flushSequence();
  sscLog(`track: forcing chunks [${cfg.chunk}]`);
  return list;
}

export function forceRoute(section: string, opts: { immediate?: boolean } = {}) {
  const s = section.trim().replace(/^route_section_/, '').replace(/^routeSection_/, '');
  const pool = sectionNames();
  if (pool.length && !pool.includes(s)) throw new Error(`unknown section: ${s}`);
  const cfg = cfgOrThrow();
  cfg.route = s;
  cfg.chunk = '';
  if (opts.immediate) flushSequence();
  sscLog(`track: forcing route section ${s}`);
}

/** Back to the normal random route. */
export function clearForcing(opts: { immediate?: boolean } = {}) {
  const cfg = gameConfig();
  if (!cfg) return;
  if (cfg.chunk || cfg.route) sscLog('track: forcing cleared');
  cfg.chunk = '';
  cfg.route = '';
  if (opts.immediate) flushSequence();
}

export function forcingState() {
  const cfg = gameConfig();
  return { chunk: cfg?.chunk ?? null, route: cfg?.route ?? null };
}

/** Drops the already-computed sequence so the next chunk follows the new config. */
function flushSequence() {
  const level = (window as any).game?.level;
  if (level && Array.isArray(level.sequence)) level.sequence.length = 0;
}
