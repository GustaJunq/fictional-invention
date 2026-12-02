/**
 * Client script injected into the game page (main world) before the game's
 * module runs: Poki SDK stub, HUD overlay, read-only game hooks and the
 * LiveSplit run rules.
 */
import { trLog } from './console'; // must be first: captures console before the game disables it
import { installTapReceiver, gameConfig, tappedModules } from './tap';
import { installBeaconFilter, installSdkStub } from './sdk-stub';
import * as track from './track';
import { loadSettings, saveSettings } from './settings';
import { SpeedrunTimer } from './timer';
import { Overlay } from './overlay';
import { installGameHooks, runInfo } from './game-events';
import { installRunRules, liveSplitState } from './livesplit';
import { installedHooks } from './hooks';
import { installFpsCap, setFpsCap, fpsCap } from './fpscap';
import { installSeed, SeedController } from './seed';
import { setDrawsProbe, GameState } from './game-events';
import { Modes } from './modes';
import { Menu } from './menu';
import { setLiveSplitGate } from './livesplit';

installTapReceiver(); // must exist before the game modules evaluate
installSdkStub((m) => trLog(m));
installBeaconFilter((m) => trLog(m));
installFpsCap();
const launch: { fpsCap: number; testMode: boolean } =
  (window as any).thirdrailNative?.launchOptions?.() ?? { fpsCap: 0, testMode: false };

const settings = loadSettings();
const timer = new SpeedrunTimer();
const overlay = new Overlay(settings, timer);
timer.onChange((s) => trLog('timer', s, s === 'running' ? `(started by ${timer.startedBy})` : ''));
// --fps-cap on the command line wins over the menu setting.
setFpsCap(launch.fpsCap || settings.fpsCap);
let seed: SeedController | null = null;

let rules: { reset(): void } | null = null;
let modes: Modes | null = null;
let menu: Menu | null = null;
let gameRef: any = null;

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
  const showBadge = () => { const l = modes!.label(); overlay.setBadge(l.text, l.kind); };
  modes.onChange(showBadge);
  showBadge();
  menu = new Menu(settings, modes, game, quickReset);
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
  track,
  seed: () => seed,
  modes: () => modes,
  menu: () => menu,
  quickReset,
  fpsCap,
  setFpsCap,
  launch,
  log: trLog,
};
(window as unknown as { __thirdrail: typeof api }).__thirdrail = api;
trLog('client injected');
