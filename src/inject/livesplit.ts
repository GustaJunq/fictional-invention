/**
 * Run rules driving LiveSplit (through the Electron bridge) and the overlay
 * timer, which mirrors LiveSplit so the HUD agrees with the splits window.
 *
 *   run start (player taps play)  -> LiveSplit: reset (optional) + starttimer
 *   coin picked up                -> LiveSplit: pause  + autokill the hero
 *   death                         -> LiveSplit: pause (setting pauseOnDeath, default on)
 *   reset key                     -> LiveSplit: reset
 *   Streamer Mode ON (game Settings panel)  -> "Save me!" skipped, straight to end of run
 *   revive through "Save me!" (Streamer OFF) after a death -> LiveSplit: resume
 */
import { trLog } from './console';
import { GameEvent, killHero, onGameEvent, runInfo, setSaveMePolicy } from './game-events';
import { Overlay } from './overlay';
import { Settings } from './settings';
import { SpeedrunTimer } from './timer';

interface LsoState {
  status: string; detail: string; panelVisible: boolean;
  editing?: boolean; corner?: string; size?: string; opacity?: number;
}
interface NativeBridge {
  livesplit(cmd: string): void;
  onLiveSplitStatus(cb: (status: string, detail: string, one?: LsoState) => void): void;
}
const native = (): NativeBridge | undefined => (window as any).thirdrailNative;

export const liveSplitState = {
  status: 'unavailable', detail: '', sent: [] as string[], blocked: [] as string[],
  /** LiveSplit One side panel (inside ThirdRail). */
  one: { status: 'disabled', detail: '', panelVisible: false } as LsoState,
};

/** Only valid runs reach LiveSplit (see modes.ts). */
let gate: () => boolean = () => true;
export function setLiveSplitGate(fn: () => boolean) { gate = fn; }

function send(cmd: string) {
  if (!gate()) {
    liveSplitState.blocked.push(cmd);
    if (liveSplitState.blocked.length > 50) liveSplitState.blocked.shift();
    trLog(`livesplit (blocked: not a valid run) ${cmd}`);
    return;
  }
  liveSplitState.sent.push(cmd);
  if (liveSplitState.sent.length > 50) liveSplitState.sent.shift();
  trLog(`livesplit <- ${cmd}`);
  native()?.livesplit(cmd);
}

export function installRunRules(game: any, settings: Settings, timer: SpeedrunTimer, overlay: Overlay) {
  native()?.onLiveSplitStatus((status, detail, one) => {
    const changed = status !== liveSplitState.status || JSON.stringify(one) !== JSON.stringify(liveSplitState.one);
    liveSplitState.status = status;
    liveSplitState.detail = detail;
    if (one) liveSplitState.one = one;
    if (changed) trLog(`livesplit status: desktop ${status} ${detail} | one ${one?.status ?? '-'} panel=${one?.panelVisible}`);
    refreshStatus();
  });
  const ONE_LABEL: Record<string, string> = {
    connected: 'conectado', connecting: 'conectando…', loading: 'carregando…', disconnected: 'desconectado',
    offline: 'sem internet', manual: 'conecte em Settings → Server Connection', disabled: 'desligado',
  };
  const refreshStatus = () => {
    if (!native()) { overlay.setStatus('LiveSplit: indisponível (fora do Electron)'); return; }
    const parts: string[] = [];
    const one = liveSplitState.one;
    if (one.status !== 'disabled') parts.push(`LiveSplit One: ${ONE_LABEL[one.status] ?? one.status}${one.panelVisible ? '' : ' (F3 mostra)'}`);
    if (liveSplitState.status === 'connected' || one.status === 'disabled') {
      parts.push(`LiveSplit: ${liveSplitState.status === 'connected' ? 'conectado' : liveSplitState.status === 'disabled' ? 'desligado' : 'desconectado'}`);
    }
    let ls = parts.join(' · ');
    if (!gate()) ls += ' · inativo (não é run válida)';
    overlay.setStatus(ls);
    // The corner timer is only a fallback: hide it while the LiveSplit One panel is on screen.
    overlay.timerVisible = settings.hudTimer === 'always' || (settings.hudTimer === 'auto' && !one.panelVisible);
  };
  refreshStatus();
  setInterval(refreshStatus, 500);

  let coinHandled = false;
  let lsPaused = false;
  let autokilled = false;
  const pauseLs = () => { if (!lsPaused) { lsPaused = true; send('pause'); } timer.pause(); };
  // "Save me!" exists only with Streamer Mode OFF (set in the game's own Settings panel).
  setSaveMePolicy(() => settings.streamerMode);
  let pausedByDeath = false;
  let pausedByGame = false;

  onGameEvent((e: GameEvent) => {
    switch (e.type) {
      case 'runStart':
        coinHandled = false;
        lsPaused = false;
        autokilled = false;
        pausedByDeath = false;
        pausedByGame = false;
        if (settings.lsAutoReset) send('reset');
        send('starttimer');
        timer.reset();
        timer.start('run start');
        overlay.setCoins(`Moedas: 0`);
        break;
      case 'coin':
        overlay.setCoins(`Moedas: ${e.coins}`);
        overlay.flash();
        if (coinHandled || !settings.coinEndsRun) break;
        coinHandled = true;
        pauseLs();
        if (settings.autokill) { autokilled = true; killHero(game); }
        break;
      case 'coinRead':
        overlay.setCoins(`Moedas: ${e.coins}`);
        break;
      case 'death':
        if (settings.pauseOnDeath && !lsPaused) { pauseLs(); pausedByDeath = true; }
        break;
      case 'gamePause':
        // Optional: in-game pause also pauses the timer (off by default: real time keeps running).
        if (settings.pauseOnGamePause && timer.state === 'running' && !lsPaused) { pausedByGame = true; lsPaused = true; send('pause'); timer.pause(); }
        break;
      case 'gameResume':
        if (pausedByGame) { pausedByGame = false; lsPaused = false; send('resume'); timer.resume(); }
        break;
      case 'revive':
        // Revived through "Save me!": the attempt goes on. Only undo a pause caused by the death
        // (an attempt ended by a coin in no-coin mode stays paused).
        if (pausedByDeath && !coinHandled) { pausedByDeath = false; lsPaused = false; send('resume'); timer.resume(); }
        break;
    }
  });

  return {
    /** Reset key: discard the attempt in LiveSplit and re-arm the HUD timer. */
    reset() {
      send('reset');
      timer.reset();
      runInfo.coins = 0;
    },
  };
}
