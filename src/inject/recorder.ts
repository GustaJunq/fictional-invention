/**
 * Run recorder: builds the .trrun record of every attempt (see src/core/trrun.ts)
 * and hands it to the main process, which adds the game identity and signs it.
 *
 * Timeline timestamps are milliseconds since the run start (performance.now).
 * An attempt is closed on: end-of-run screen, a new attempt (reset), back to
 * the menu, or the window closing.
 */
import { trLog } from './console';
import { AUTOKILL_CAUSE, GameEvent, onGameEvent, runInfo } from './game-events';
import { Modes } from './modes';
import { Overlay } from './overlay';
import { Settings } from './settings';
import { SpeedrunTimer } from './timer';
import { gameConfig } from './tap';
import { fpsCap } from './fpscap';
import type { RunEvent, RunRecord } from '../core/trrun';

interface Native { runs?: { save(p: unknown): Promise<{ name: string }> } }
const native = (): Native | undefined => (window as any).thirdrailNative;

export class Recorder {
  private events: RunEvent[] = [];
  private t0 = 0;
  private open = false;
  private startedAt = '';
  private death: { coins: number; distance: number; score: number; cause: string | null } | null = null;
  private invalidLogged = new Set<string>();
  /** Every modification active at any point of the attempt. */
  private mods = new Set<string>();
  readonly saved: { name: string; valid: boolean }[] = [];

  constructor(private game: any, private settings: Settings, private modes: Modes, private timer: SpeedrunTimer,
    private overlay: Overlay, private menuOpen: () => boolean) {
    onGameEvent((e) => this.onEvent(e));
    for (const type of ['keydown', 'keyup'] as const) {
      window.addEventListener(type, (e) => {
        if (!this.open || e.repeat || this.menuOpen()) return;
        this.push({ t: this.now(), type: 'key', code: e.code, down: type === 'keydown' });
      }, true);
    }
    for (const type of ['pointerdown', 'pointerup'] as const) {
      window.addEventListener(type, (e) => {
        if (!this.open || this.menuOpen()) return;
        this.push({ t: this.now(), type: 'pointer', down: type === 'pointerdown',
          x: Math.round((e.clientX / innerWidth) * 1000) / 1000, y: Math.round((e.clientY / innerHeight) * 1000) / 1000 });
      }, true);
    }
    window.addEventListener('beforeunload', () => this.close('quit'));
    // Validity can only get worse during an attempt: log each new reason in the timeline.
    modes.onChange(() => {
      if (!this.open) return;
      for (const m of this.modes.modifications()) this.mods.add(m);
      const fresh = this.modes.attempt.reasons.filter((r) => !this.invalidLogged.has(r));
      if (!this.modes.attempt.valid && fresh.length) {
        fresh.forEach((r) => this.invalidLogged.add(r));
        this.push({ t: this.now(), type: 'invalid', reasons: fresh });
      }
    });
  }

  private now() { return Math.round((performance.now() - this.t0) * 10) / 10; }
  private push(e: RunEvent) { if (this.events.length < 200000) this.events.push(e); }

  private onEvent(e: GameEvent) {
    switch (e.type) {
      case 'runStart':
        if (this.open) this.close('reset');
        this.events = [];
        this.death = null;
        this.invalidLogged = new Set();
        this.mods = new Set(this.modes.modifications());
        this.t0 = performance.now();
        this.startedAt = new Date().toISOString();
        this.open = true;
        this.push({ t: 0, type: 'start', via: e.via });
        break;
      case 'control': this.push({ t: this.now(), type: 'control' }); break;
      case 'chunk': {
        const cfg = gameConfig();
        this.push({ t: this.now(), type: 'chunk', index: e.index, name: e.name, start: e.start, fp: e.fp.hash, forced: !!(cfg?.chunk || cfg?.route) });
        break;
      }
      case 'coin': this.push({ t: this.now(), type: 'coin', coins: e.coins }); break;
      case 'death': {
        const st = this.game.stats;
        this.death = { coins: runInfo.coins, distance: st?.distance ?? 0, score: st?.score ?? 0, cause: this.game.hero?.player?.deathCause ?? null };
        this.push({ t: this.now(), type: 'death', coins: this.death.coins, distance: Math.round(this.death.distance), score: this.death.score });
        break;
      }
      case 'revive': this.death = null; this.push({ t: this.now(), type: 'revive' }); break;
      case 'saveMeSkipped': this.push({ t: this.now(), type: 'saveMeSkipped' }); break;
      case 'endScreen': this.close(this.death?.cause === AUTOKILL_CAUSE ? 'coin-autokill' : 'death'); break;
      case 'idle': if (this.open) this.close('menu'); break;
    }
  }

  /** Closes the current attempt and saves it. */
  close(reason: string) {
    if (!this.open) return;
    this.open = false;
    this.push({ t: this.now(), type: 'end', reason });
    const st = this.game.stats;
    const reasons = [...this.modes.attempt.reasons];
    const chunks = this.events.filter((e) => e.type === 'chunk') as Extract<RunEvent, { type: 'chunk' }>[];
    if (chunks.some((c) => c.forced) && !reasons.some((r) => /forçad/.test(r))) reasons.push('trecho forçado');
    const s = this.settings;
    const run: RunRecord = {
      attempt: runInfo.attempt,
      mode: s.mode,
      valid: s.mode === 'valid' && this.modes.attempt.valid && reasons.length === 0,
      invalidReasons: reasons,
      ...(this.mods.size ? { modifications: [...this.mods] } : {}),
      seed: s.mode === 'seed' || (s.mode === 'practice' && s.practiceFixedVariations) ? s.seed : null,
      practice: s.mode === 'practice' ? { chunk: s.practiceChunk, repeat: s.practiceRepeat, fixedVariations: s.practiceFixedVariations } : null,
      rules: { coinEndsRun: s.coinEndsRun, autokill: s.autokill, pauseOnDeath: s.pauseOnDeath, streamerMode: s.streamerMode, pauseOnGamePause: s.pauseOnGamePause },
      fpsCap: fpsCap(),
      startedAt: this.startedAt,
      endedAt: new Date().toISOString(),
      durationMs: Math.round(this.timer.elapsedMs()),
      end: reason,
      coins: this.death?.coins ?? runInfo.coins,
      distance: Math.round(this.death?.distance ?? st?.distance ?? 0),
      score: this.death?.score ?? st?.score ?? 0,
      deathCause: this.death?.cause ?? null,
      chunks: chunks.length,
      inputs: this.events.filter((e) => e.type === 'key' || e.type === 'pointer').length,
    };
    const payload = { run, events: this.events };
    this.events = [];
    const n = native();
    if (!n?.runs) { trLog('run not saved: no native bridge'); return; }
    n.runs.save(payload).then((r) => {
      this.saved.push({ name: r.name, valid: run.valid });
      trLog(`run saved: ${r.name} (${run.valid ? 'VALID' : 'INVALID: ' + reasons.join(', ')})`);
      const label = !run.valid ? 'INVÁLIDA' : run.modifications ? 'Modified by TR' : 'VÁLIDA';
      this.overlay.toast(`Run salva — ${label} · ${r.name}`, run.valid ? 'ok' : 'bad');
    }).catch((e) => { trLog(`run save failed: ${e}`); this.overlay.toast('Falha ao salvar a run', 'bad'); });
  }
}
