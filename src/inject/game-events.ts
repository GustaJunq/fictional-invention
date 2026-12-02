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
import { sscLog } from './console';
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
  | { type: 'coinRead'; coins: number };

type Listener = (e: GameEvent) => void;
const listeners: Listener[] = [];
export function onGameEvent(fn: Listener) { listeners.push(fn); }
function emit(e: GameEvent) {
  for (const l of listeners) { try { l(e); } catch (err) { sscLog('listener error', err); } }
}

export const runInfo = { attempt: 0, active: false, coins: 0, lastRead: -1 };

export async function installGameHooks(): Promise<any> {
  const game = await whenGame();
  let introDepth = 0;

  const startAttempt = (via: string) => {
    runInfo.attempt++;
    runInfo.active = true;
    runInfo.coins = 0;
    sscLog(`hook run start #${runInfo.attempt} via ${via}`);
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
  hookMethod(game, 'runFromIntro', { after: () => { sscLog('hook run control (intro finished)'); emit({ type: 'control' }); } }, 'game.runFromIntro');
  hookMethod(game, 'idle', {
    after: () => {
      if (introDepth > 0) return; // runWithIntro calls idle() internally
      if (runInfo.active) sscLog('hook idle (attempt closed)');
      runInfo.active = false;
      emit({ type: 'idle' });
    },
  }, 'game.idle');
  hookMethod(game, 'gameover', {
    before: (self) => { if (self.state !== GameState.GAMEOVER) { sscLog(`hook death (coins=${runInfo.coins})`); emit({ type: 'death' }); } },
  }, 'game.gameover');
  hookMethod(game, 'revive', { after: () => emit({ type: 'revive' }) }, 'game.revive');

  hookAccessor(Object.getPrototypeOf(game.stats), 'coins', {
    set: (_self, nv, old) => {
      if (typeof nv !== 'number' || typeof old !== 'number' || nv <= old) return;
      if (game.state !== GameState.RUNNING) return; // gameover screen conversions etc.
      runInfo.coins = nv;
      sscLog(`hook coin pickup: ${old} -> ${nv}`);
      emit({ type: 'coin', coins: nv, delta: nv - old });
    },
    get: (_self, v) => {
      if (v === runInfo.lastRead) return; // the HUD reads every frame; log changes only
      runInfo.lastRead = v;
      sscLog(`hook coins read = ${v}`);
      emit({ type: 'coinRead', coins: v });
    },
  }, 'stats.coins');

  sscLog('game hooks installed:', installedHooks().join(', '));
  emit({ type: 'ready' });
  return game;
}

/**
 * Kills the hero through the game's own death path (player.die). If a
 * hoverboard is active the first call only breaks the board, so retry.
 */
export function killHero(game: any, reason = 'ssc-coin') {
  const player = game?.hero?.player;
  if (!player || typeof player.die !== 'function') { sscLog('autokill: player.die not found'); return; }
  let tries = 0;
  const attempt = () => {
    if (player.dead || game.state !== GameState.RUNNING) return;
    if (tries++ > 5) { sscLog('autokill: hero did not die after retries'); return; }
    player.die(reason);
    setTimeout(attempt, 50);
  };
  sscLog('autokill: killing hero (coin collected)');
  attempt();
}
