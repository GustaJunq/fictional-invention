/**
 * Fixed seed for track generation (RECON.md §4).
 *
 * The game has no seedable RNG: everything uses Math.random. Visual effects
 * consume it at a frame-rate dependent pace, so a seeded global Math.random
 * would still diverge between 30/60/uncapped FPS. Instead, Math.random is
 * swapped for a seeded PRNG ONLY while the track is being generated:
 *
 *   level.nextInSequence()   route / section / chunk choice
 *   level.placeNextChunk()   chunk construction: variations, pickup spawns
 *
 * Generation also reads three frame-dependent values (RECON.md §4):
 *   stats.data.distance  (repeat-avoidance expiry)       -> virtual distance
 *   stats.data.time      (difficulty level = time / 20s) -> virtual time
 *   pickup timers        (mystery box 180s, letters 20s) -> virtual timers
 * During a seeded generation call they are replaced by values derived only
 * from the position of the chunk being generated, then restored. So the same
 * seed + same chunk positions => the same track, whatever the frame rate.
 *
 * Virtual time uses the game's own speed curve (110 -> 220 units/s over the
 * first 180 s), i.e. the time a run without stumbles reaches that distance.
 *
 * Two more frame-rate effects are neutralised:
 *  - Object pools: generation takes entities from pools; a recycled object is
 *    reused, an empty pool constructs a new one (whose constructor draws random
 *    numbers for visuals). What is back in the pool depends on when the hero
 *    passed older objects, i.e. on frame timing. Constructions use the real
 *    Math.random, so they never consume the seeded stream.
 *  - One stream per generation call: each outermost call gets its own PRNG
 *    derived from (seed, call kind, call number). The order of calls does not
 *    depend on the frame rate, so a stray extra draw can never shift later
 *    chunks.
 */
import { sscLog } from './console';
import { hookMethod } from './hooks';
import { gameConfig } from './tap';

/** mulberry32: small, fast, well-distributed 32-bit PRNG. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mixes seed / kind / counter into a 32-bit stream seed (splitmix-style). */
function streamSeed(seed: number, kind: number, n: number): number {
  let h = (seed ^ Math.imul(kind + 1, 0x9e3779b1) ^ Math.imul(n + 1, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Time (s) at which a run without stumbles reaches distance d (speed curve of the game). */
export function timeAtDistance(d: number): number {
  const vMin = 110, vMax = 220, ramp = 180;
  const k = (vMax - vMin) / ramp / 2; // d(t) = vMin t + k t^2 for t < ramp
  const dRamp = vMin * ramp + k * ramp * ramp;
  if (d <= 0) return 0;
  if (d >= dRamp) return ramp + (d - dRamp) / vMax;
  return (-vMin + Math.sqrt(vMin * vMin + 4 * k * d)) / (2 * k);
}

export interface SeedController {
  readonly active: boolean;
  readonly seed: number;
  /** Math.random draws taken by generation since the last reseed. */
  readonly draws: number;
  enable(seed: number): void;
  disable(): void;
  reseed(): void;
  /** Draw count of the generation call currently running (for chunk fingerprints). */
  drawsInCall(): number;
}

export function installSeed(game: any): SeedController {
  const realRandom = Math.random;
  let active = false;
  let seed = 0;
  let prng = mulberry32(0);
  let draws = 0;
  let callStartDraws = 0;
  let depth = 0;
  const calls = [0, 0]; // per kind: 0 = nextInSequence, 1 = placeNextChunk
  // virtual pickup timers: last virtual time each timed pickup fired
  let lastFired = new Map<string, number>();

  const seeded = () => { draws++; return prng(); };

  const ctl: SeedController = {
    get active() { return active; },
    get seed() { return seed; },
    get draws() { return draws; },
    enable(s: number) { seed = s >>> 0; active = true; ctl.reseed(); sscLog(`seed: enabled ${seed}`); },
    disable() { if (active) sscLog('seed: disabled'); active = false; },
    reseed() {
      prng = mulberry32(seed);
      calls[0] = calls[1] = 0;
      draws = 0;
      lastFired = new Map();
      if (active) sscLog(`seed: reseeded ${seed}`);
    },
    drawsInCall: () => draws - callStartDraws,
  };

  // placeChunks() generates while nextPosition < distance + config.visibleMaxDistance
  const visibleMax = () => {
    const v = gameConfig()?.visibleMaxDistance;
    return typeof v === 'number' ? v : 0;
  };

  function enter(kind: number): () => void {
    prng = mulberry32(streamSeed(seed, kind, calls[kind]++));
    const stats = game.stats;
    const data = stats?.data;
    const saved = { time: data?.time, distance: data?.distance };
    // Distance at which this generation "should" have been triggered.
    const vDist = Math.max(0, (game.level?.nextPosition ?? 0) - visibleMax());
    const vTime = timeAtDistance(vDist);
    if (data) { data.distance = vDist; data.time = vTime; }
    const timers: { tp: any; real: number; key: string }[] = [];
    for (const tp of game.pickup?.timedPickups ?? []) {
      const key = String(tp.type);
      const initial = key === 'letter' ? 20 : 0; // letters start available (game initialises timer = target)
      const since = lastFired.has(key) ? vTime - lastFired.get(key)! : vTime + initial;
      timers.push({ tp, real: tp.timer, key });
      tp.timer = since;
    }
    Math.random = seeded;
    callStartDraws = draws;
    return () => {
      Math.random = realRandom;
      if (data) { data.time = saved.time; data.distance = saved.distance; }
      for (const t of timers) {
        // getNextPickup() zeroes the timer of the pickup it hands out
        if (t.tp.timer === 0) lastFired.set(t.key, vTime);
        t.tp.timer = t.real;
      }
    };
  }

  const wrap = (obj: any, name: string, kind: number) => hookMethod(obj, name, {
    around: (orig, _self, args) => {
      if (!active || depth > 0) { depth++; try { return orig(...args); } finally { depth--; } }
      depth++;
      const exit = enter(kind);
      try { return orig(...args); } finally { exit(); depth--; }
    },
  }, `seed:level.${name}`);

  hookMethod(game.level, 'reset', { before: () => { if (active) ctl.reseed(); } }, 'seed:level.reset');
  wrap(game.level, 'nextInSequence', 0);
  wrap(game.level, 'placeNextChunk', 1);

  // Pool constructions run on the real Math.random (see header).
  const realDuring = (willConstruct: (self: any, args: any[]) => boolean) => ({
    around: (orig: (...a: any[]) => any, self: any, args: any[]) => {
      if (!(depth > 0 && active && Math.random === seeded && willConstruct(self, args))) return orig(...args);
      Math.random = realRandom;
      try { return orig(...args); } finally { Math.random = seeded; }
    },
  });
  if (game.pool?.get) hookMethod(game.pool, 'get', realDuring((self, [Cls]) => !(self._pools?.get(Cls)?.length > 0)), 'seed:pool.get');
  if (game.level?.chunkPool?.get) hookMethod(game.level.chunkPool, 'get', realDuring((self) => !(self._pool?.length > 0)), 'seed:chunkPool.get');
  return ctl;
}
