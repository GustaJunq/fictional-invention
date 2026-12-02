/**
 * Receives the module exports handed over by the server-side "export tap"
 * (see src/core/game-server.ts) and finds internal objects by *shape*, so
 * it keeps working when a new build renames the minified exports.
 */
import { trLog } from './console';

type Thunks = Record<string, () => unknown>;
const modules = new Map<string, Thunks>();

export function installTapReceiver() {
  (globalThis as any).__thirdrailTap = (file: string, exportsObj: Thunks) => { modules.set(file, exportsObj); };
}

/** Returns the first exported value that satisfies `pred`. */
export function findExport<T = any>(pred: (v: any) => boolean): { value: T; where: string } | null {
  for (const [file, thunks] of modules) {
    for (const [name, get] of Object.entries(thunks)) {
      let v: unknown;
      try { v = get(); } catch { continue; } // TDZ / not initialised yet
      try { if (v && pred(v)) return { value: v as T, where: `${file}#${name}` }; } catch { /* ignore */ }
    }
  }
  return null;
}

export function tappedModules(): string[] { return [...modules.keys()]; }

/**
 * The game configuration singleton: overridable from GAME_CONFIG / URL, read
 * live by the route system (`chunk`, `route`), renderer (`fps`, ...) etc.
 * Identified by a set of its field names.
 */
let config: any = null;
export function gameConfig(): any {
  if (config) return config;
  const hit = findExport((v) => typeof v === 'object' && 'chunk' in v && 'route' in v && 'bundlesPath' in v && 'visibleMaxDistance' in v && typeof v.override === 'function');
  if (hit) { config = hit.value; trLog(`game config found at ${hit.where}`); }
  return config;
}
