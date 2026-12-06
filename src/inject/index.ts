/**
 * Client script injected into the game page (main world) before the game's
 * module runs: Poki SDK stub, HUD overlay, read-only game hooks and the
 * LiveSplit run rules.
 */
import { trLog } from './console'; // must be first: captures console before the game disables it
import { installTapReceiver, gameConfig, tappedModules, findExport } from './tap';
import { installBeaconFilter, installSdkStub } from './sdk-stub';
import * as track from './track';
import { loadSettings, saveSettings } from './settings';
import { SpeedrunTimer } from './timer';
import { Overlay } from './overlay';
import { installUpdateStatus } from './update';
import { installGameHooks, runInfo } from './game-events';
import { installRunRules, liveSplitState } from './livesplit';
import { installedHooks } from './hooks';
import { installFpsCap, setFpsCap, fpsCap } from './fpscap';
import { installSeed, SeedController } from './seed';
import { setDrawsProbe, GameState } from './game-events';
import { Modes } from './modes';
import { Menu } from './menu';
import { setLiveSplitGate } from './livesplit';
import { Recorder } from './recorder';
import { installTrainRear, TrainRearStats } from './hitbox';
import { installStreamerMode } from './streamer';

installTapReceiver(); // must exist before the game modules evaluate
installSdkStub((m) => trLog(m));
installBeaconFilter((m) => trLog(m));
installFpsCap();
export interface LaunchOptions {
  fpsCap: number; testMode: boolean;
  client?: { name: string; version: string };
  game?: { versionId: string; codeHash: string; buildHash: string } | null;
  integrity?: { ok: boolean; repaired: string[]; problems: string[]; codeHash: string; buildHash: string } | null;
  recon?: { versionId: string; total: number; missing: string[]; ambiguous: string[] } | null;
  newGameVersion?: boolean;
}
const launch: LaunchOptions =
  (window as any).thirdrailNative?.launchOptions?.() ?? { fpsCap: 0, testMode: false };

/** Hooks every feature relies on (must all install on a compatible game version). */
const EXPECTED_HOOKS = ['game.runWithIntro', 'game.run', 'game.runFromIntro', 'game.idle', 'game.gameover', 'game.revive',
  'stats.coins', 'level.placeNextChunk', 'nav.gameover'];

/** Overlay banner for a new / changed game version (static recon + runtime hooks + file integrity). */
function healthCheck(): { level: 'warn' | 'info' | ''; text: string; problems: string[] } {
  const problems: string[] = [];
  const r = launch.recon;
  if (r && (r.missing.length || r.ambiguous.length)) problems.push(`recon: ${[...r.missing, ...r.ambiguous].join(', ')} não encontrado(s)`);
  const missingHooks = EXPECTED_HOOKS.filter((h) => !installedHooks().includes(h));
  if (missingHooks.length) problems.push(`hooks: ${missingHooks.join(', ')}`);
  if (!gameConfig()) problems.push('config do jogo inacessível');
  if (launch.integrity && !launch.integrity.ok) problems.push(`arquivos do jogo: ${launch.integrity.problems.slice(0, 3).join('; ')}`);
  const ver = (launch.game?.versionId ?? '').slice(0, 8);
  if (problems.length) {
    return { level: 'warn', problems, text: `${launch.newGameVersion ? `Versão nova do jogo (${ver}). ` : ''}Integração incompleta — ${problems.join(' · ')}. Modos e gravação podem não funcionar.` };
  }
  if (launch.newGameVersion) return { level: 'info', problems, text: `Versão nova do jogo detectada (${ver}): integração OK (${r ? `${r.total - r.missing.length}/${r.total}` : 'hooks'}).` };
  return { level: '', problems, text: '' };
}

const settings = loadSettings();
const timer = new SpeedrunTimer();
const overlay = new Overlay(settings, timer);
installUpdateStatus(overlay);
timer.onChange((s) => trLog('timer', s, s === 'running' ? `(started by ${timer.startedBy})` : ''));
// --fps-cap on the command line wins over the menu setting.
setFpsCap(launch.fpsCap || settings.fpsCap);
let seed: SeedController | null = null;

let rules: { reset(): void } | null = null;
let modes: Modes | null = null;
let menu: Menu | null = null;
let gameRef: any = null;
let recorder: Recorder | null = null;
let trainRear: { stats: TrainRearStats } | null = null;
let streamer: ReturnType<typeof installStreamerMode> | null = null;

/**
 * Quick reset: starts a new attempt right away through the game's own UI flow
 * (nav.toGame closes any open panel and runs the intro). Works from a running
 * run, the end-of-run screen or the main menu. Mode settings are re-applied
 * by the runStart handler, so practice restarts on the chosen chunk.
 */
function quickReset() {
  const g = gameRef;
  if (!g?.app?.nav) return;
  trLog(`quick reset (state ${g.state})`);
  if (g.state === GameState.PAUSED) g.resume(0);
  void g.app.nav.toGame();
}

// Capture phase on window: runs before the game's own keyboard handlers.
window.addEventListener('keydown', (e) => {
  if (menu?.handleKey(e)) { e.stopImmediatePropagation(); return; }
  if (e.repeat) return;
  if (e.code === settings.menuKey) { e.preventDefault(); e.stopImmediatePropagation(); menu?.toggle(); return; }
  if (e.code === settings.resetKey) {
    e.preventDefault();
    if (rules) rules.reset(); else timer.reset();
    trLog('reset key');
    return;
  }
  if (e.code === settings.quickResetKey) { e.preventDefault(); e.stopImmediatePropagation(); quickReset(); }
  // F3 = LiveSplit One panel. Real key presses are taken by the window first (main process);
  // this covers keys that only reach the page (e.g. automation).
  if (e.code === 'F3') { e.preventDefault(); e.stopImmediatePropagation(); (window as any).thirdrailNative?.toggleLiveSplitOne?.(); }
  if (e.code === 'F4') { e.preventDefault(); e.stopImmediatePropagation(); (window as any).thirdrailNative?.editLiveSplitOne?.(); }
}, true);
// The menu also swallows key releases so the game never sees half a key press.
window.addEventListener('keyup', (e) => { if (menu?.open) e.stopImmediatePropagation(); }, true);

installGameHooks().then((game) => {
  rules = installRunRules(game, settings, timer, overlay);
  gameRef = game;
  seed = installSeed(game);
  setDrawsProbe(() => (seed && seed.active ? seed.drawsInCall() : -1));
  modes = new Modes(game, settings, seed);
  setLiveSplitGate(() => modes!.liveSplitAllowed());
  // Runs on a game with altered files or incomplete integration are never valid.
  modes.setExtraReasons(() => {
    const r: string[] = [];
    if (launch.integrity && !launch.integrity.ok) r.push('arquivos do jogo alterados');
    if (EXPECTED_HOOKS.some((h) => !installedHooks().includes(h))) r.push('integração incompleta');
    return r;
  });
  const showBadge = () => { const l = modes!.label(); overlay.setBadge(l.text, l.kind); };
  modes.onChange(showBadge);
  showBadge();
  menu = new Menu(settings, modes, game, quickReset);
  trainRear = installTrainRear(game, () => settings.trainRearPrecise);
  menu.trainRearModels = () => trainRear?.stats.models ?? {};
  streamer = installStreamerMode(game, settings, () => { if (menu?.open) menu.show(); });
  recorder = new Recorder(game, settings, modes, timer, overlay, () => !!menu?.open);
  const h = healthCheck();
  if (h.text) overlay.setWarning(h.text, h.level || 'warn');
  trLog(`health: ${h.problems.length ? 'PROBLEMS ' + h.problems.join(' | ') : 'ok'}${launch.newGameVersion ? ' (new game version)' : ''}`);
  if (!gameConfig()) trLog('WARNING: game config not found - track forcing unavailable');
  track.loadChunkCatalog().catch(() => {});
}).catch((e) => trLog('hook install failed', e));

const api = {
  version: '0.4.0',
  settings,
  saveSettings: () => saveSettings(settings),
  timer,
  overlay,
  runInfo,
  liveSplit: liveSplitState,
  hooks: installedHooks,
  config: gameConfig,
  tapped: tappedModules,
  findExport,
  track,
  seed: () => seed,
  modes: () => modes,
  menu: () => menu,
  recorder: () => recorder,
  trainRear: () => trainRear,
  streamer: () => streamer,
  quickReset,
  fpsCap,
  setFpsCap,
  launch,
  health: healthCheck,
  log: trLog,
};
(window as unknown as { __thirdrail: typeof api }).__thirdrail = api;
trLog('client injected');
