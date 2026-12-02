/**
 * Client script injected into the game page (main world) before the game's
 * module runs: Poki SDK stub, HUD overlay, read-only game hooks and the
 * LiveSplit run rules.
 */
import { sscLog } from './console'; // must be first: captures console before the game disables it
import { installTapReceiver, gameConfig, tappedModules } from './tap';
import { installBeaconFilter, installSdkStub } from './sdk-stub';
import * as track from './track';
import { loadSettings, saveSettings } from './settings';
import { SpeedrunTimer } from './timer';
import { Overlay } from './overlay';
import { installGameHooks, runInfo } from './game-events';
import { installRunRules, liveSplitState } from './livesplit';
import { installedHooks } from './hooks';

installTapReceiver(); // must exist before the game modules evaluate
installSdkStub((m) => sscLog(m));
installBeaconFilter((m) => sscLog(m));

const settings = loadSettings();
const timer = new SpeedrunTimer();
const overlay = new Overlay(settings, timer);
timer.onChange((s) => sscLog('timer', s, s === 'running' ? `(started by ${timer.startedBy})` : ''));

let rules: { reset(): void } | null = null;

window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.code === settings.resetKey) {
    e.preventDefault();
    if (rules) rules.reset(); else timer.reset();
    sscLog('reset key');
  }
}, true);

installGameHooks().then((game) => {
  rules = installRunRules(game, settings, timer, overlay);
  if (!gameConfig()) sscLog('WARNING: game config not found - track forcing unavailable');
  track.loadChunkCatalog().catch(() => {});
}).catch((e) => sscLog('hook install failed', e));

const api = {
  version: '0.3.0',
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
  log: sscLog,
};
(window as unknown as { __ssc: typeof api }).__ssc = api;
sscLog('client injected');
