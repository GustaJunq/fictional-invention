/**
 * Read-only game hooks -> run events. Targets (see RECON.md):
 *   game.runWithIntro()        player tapped "press to play"        -> runStart
 *   game.run()                 direct run start (no intro)           -> runStart (if not already started)
 *   game.runFromIntro()        intro finished, player has control    -> control
 *   game.idle()                back to the menu / pre-run            -> idle
 *   game.gameover()            run ended                             -> death
 *   game.revive()              save-me used                          -> revive
 *   stats.coins (accessor)     set: pickup (+1) / get: HUD reads     -> coin / coinRead
 * game.state values: 0 IDLE, 1 RUNNING, 2 PAUSED, 3 GAMEOVER.
 */
import { trLog } from './console';
import { hookAccessor, hookMethod, installedHooks, whenGame } from './hooks';

export const GameState = { IDLE: 0, RUNNING: 1, PAUSED: 2, GAMEOVER: 3 } as const;

export type GameEvent =
  | { type: 'ready' }
  | { type: 'runStart'; via: string }
  | { type: 'control' }
  | { type: 'idle' }
  | { type: 'death' }
  | { type: 'revive' }
  | { type: 'coin'; coins: number; delta: number }
  | { type: 'chunk'; name: string; index: number; start: number; fp: ChunkPrint }
  | { type: 'saveMeSkipped' }
  | { type: 'endScreen' }
  | { type: 'gamePause' }
  | { type: 'gameResume' }
  | { type: 'coinRead'; coins: number };

type Listener = (e: GameEvent) => void;
const listeners: Listener[] = [];
export function onGameEvent(fn: Listener) { listeners.push(fn); }
function emit(e: GameEvent) {
  for (const l of listeners) { try { l(e); } catch (err) { trLog('listener error', err); } }
}

/**
 * Fingerprint of one generated chunk: its name plus every level entity created
 * while it was being placed (kind, position relative to the chunk, state).
 * Two runs produced the same track iff their fingerprints match in order.
 */
export interface ChunkPrint { index: number; name: string; start: number; entities: number; hash: string; draws: number }

function fnv1a(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

let drawsProbe: () => number = () => -1;
/** Lets the seed module report how many RNG draws a generation call took. */
export function setDrawsProbe(fn: () => number) { drawsProbe = fn; }

function describeEntity(e: any, chunkZ: number): string {
  const b = e.body;
  const r = (v: unknown) => (typeof v === 'number' ? Math.round(v * 100) / 100 : '');
  const kind = e.type ?? e.name ?? e.constructor?.name ?? '?';
  return `${kind}@${r(b?.x ?? e.x)},${r(b?.y ?? e.y)},${r((b?.z ?? e.z ?? 0) - chunkZ)}:${e.active ? 1 : 0}`;
}

export const runInfo = { attempt: 0, active: false, coins: 0, lastRead: -1, chunks: [] as string[], prints: [] as ChunkPrint[] };

/**
 * Decides whether the "Save me!" offer is skipped after a death. When it
 * returns true the game goes straight to the end-of-run screen.
 */
let skipSaveMe: () => boolean = () => false;
export function setSaveMePolicy(fn: () => boolean) { skipSaveMe = fn; }

export async function installGameHooks(): Promise<any> {
  const game = await whenGame();
  let introDepth = 0;

  const startAttempt = (via: string) => {
    runInfo.attempt++;
    runInfo.active = true;
    runInfo.coins = 0;
    runInfo.chunks = [];
    runInfo.prints = [];
    trLog(`hook run start #${runInfo.attempt} via ${via}`);
    emit({ type: 'runStart', via });
  };

  hookMethod(game, 'runWithIntro', {
    before: () => { introDepth++; startAttempt('runWithIntro'); },
    // runWithIntro is async, but its internal idle() runs synchronously before
    // the first await, so the depth guard only needs to cover the sync part.
    after: () => { introDepth = Math.max(0, introDepth - 1); },
  }, 'game.runWithIntro');
  hookMethod(game, 'run', {
    before: (self) => { if (!runInfo.active && self.state !== GameState.RUNNING) startAttempt('run'); },
  }, 'game.run');
  hookMethod(game, 'runFromIntro', { after: () => { trLog('hook run control (intro finished)'); emit({ type: 'control' }); } }, 'game.runFromIntro');
  hookMethod(game, 'idle', {
    after: () => {
      if (introDepth > 0) return; // runWithIntro calls idle() internally
      if (runInfo.active) trLog('hook idle (attempt closed)');
      runInfo.active = false;
      emit({ type: 'idle' });
    },
  }, 'game.idle');
  hookMethod(game, 'gameover', {
    before: (self) => { if (self.state !== GameState.GAMEOVER) { trLog(`hook death (coins=${runInfo.coins})`); emit({ type: 'death' }); } },
  }, 'game.gameover');
  hookMethod(game, 'revive', { after: () => emit({ type: 'revive' }) }, 'game.revive');
  // In-game pause (pause button / Esc / window blur) and resume (after the countdown).
  hookMethod(game, 'pause', {
    around: (orig, self, args) => { const was = self.state; const r = orig(...args); if (was === GameState.RUNNING && self.state === GameState.PAUSED) emit({ type: 'gamePause' }); return r; },
  }, 'game.pause');
  hookMethod(game, 'resume', {
    around: (orig, self, args) => { const was = self.state; const r = orig(...args); if (was === GameState.PAUSED && self.state === GameState.RUNNING) emit({ type: 'gameResume' }); return r; },
  }, 'game.resume');

  hookAccessor(Object.getPrototypeOf(game.stats), 'coins', {
    set: (_self, nv, old) => {
      if (typeof nv !== 'number' || typeof old !== 'number' || nv <= old) return;
      if (game.state !== GameState.RUNNING) return; // gameover screen conversions etc.
      runInfo.coins = nv;
      trLog(`hook coin pickup: ${old} -> ${nv}`);
      emit({ type: 'coin', coins: nv, delta: nv - old });
    },
    get: (_self, v) => {
      if (v === runInfo.lastRead) return; // the HUD reads every frame; log changes only
      runInfo.lastRead = v;
      trLog(`hook coins read = ${v}`);
      emit({ type: 'coinRead', coins: v });
    },
  }, 'stats.coins');

  // Track: every chunk actually placed in the world (name as resolved by the chunk library),
  // with a fingerprint of the entities it created (variations, obstacles, coins, pickups).
  let before: Set<unknown> | null = null;
  hookMethod(game.level, 'placeNextChunk', {
    before: (self) => { before = new Set(self.entities); },
    after: (self, _args, chunk) => {
      const prev = before; before = null;
      if (!chunk) return;
      const name = chunk.node?.__name ?? chunk.name;
      const added = (self.entities as any[]).filter((e) => !prev?.has(e));
      const desc = added.map((e) => describeEntity(e, chunk.z)).sort().join('|');
      const fp: ChunkPrint = { index: chunk.index, name, start: chunk.start, entities: added.length, hash: fnv1a(`${name}#${chunk.start}#${desc}`), draws: drawsProbe() };
      runInfo.chunks.push(name);
      runInfo.prints.push(fp);
      if (runInfo.chunks.length > 300) { runInfo.chunks.shift(); runInfo.prints.shift(); }
      trLog(`hook chunk placed #${chunk.index}: ${name} @${chunk.start} ents=${fp.entities} fp=${fp.hash}${fp.draws >= 0 ? ` draws=${fp.draws}` : ''}`);
      emit({ type: 'chunk', name, index: chunk.index, start: chunk.start, fp });
    },
  }, 'level.placeNextChunk');

  // End of run: the UI flow ("nav") opens "Save me!" ~0.75s after game over.
  // The signal calls nav.gameover() by name, so an instance override is enough.
  const nav = game.app?.nav;
  if (nav) {
    // End-of-run screen (after death, with or without "Save me!").
    hookMethod(nav, 'toGameover', { before: () => { if (runInfo.active) emit({ type: 'endScreen' }); } }, 'nav.toGameover');
    hookMethod(nav, 'gameover', {
      around: (orig, self) => {
        if (!skipSaveMe()) return orig();
        trLog('save-me skipped -> end of run');
        emit({ type: 'saveMeSkipped' });
        return self.toGameover(false);
      },
    }, 'nav.gameover');
  }

  trLog('game hooks installed:', installedHooks().join(', '));
  emit({ type: 'ready' });
  return game;
}

/**
 * Kills the hero through the game's own death path (player.die). If a
 * hoverboard is active the first call only breaks the board, so retry.
 */
/** Death cause recorded by the autokill (shows up in .trrun files). */
export const AUTOKILL_CAUSE = 'thirdrail-autokill-coin';

export function killHero(game: any, reason = AUTOKILL_CAUSE) {
  const player = game?.hero?.player;
  if (!player || typeof player.die !== 'function') { trLog('autokill: player.die not found'); return; }
  let tries = 0;
  const attempt = () => {
    if (player.dead || game.state !== GameState.RUNNING) return;
    if (tries++ > 5) { trLog('autokill: hero did not die after retries'); return; }
    player.die(reason);
    setTimeout(attempt, 50);
  };
  trLog('autokill: killing hero (coin collected)');
  attempt();
}
