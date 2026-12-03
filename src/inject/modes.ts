/**
 * Play modes and run validity.
 *
 *   valid    - vanilla game. The only mode that drives LiveSplit.
 *   seed     - normal route, generation seeded (same track every run). Not a valid run.
 *   practice - coin practice: a chosen chunk forced through the game's native
 *              config (repeat it, or start on it and continue the normal route),
 *              optionally with fixed variations (seed). Not a valid run.
 *
 * Validity is *checked*, not assumed: in valid mode every game-config field
 * that alters the run must be at its default, and the generation seed must be
 * off. Anything else turns the HUD badge red and flags the attempt.
 * The client always boots in valid mode.
 */
import { trLog } from './console';
import { GameEvent, onGameEvent, runInfo } from './game-events';
import { hookMethod } from './hooks';
import { SeedController } from './seed';
import { Settings, saveSettings } from './settings';
import { gameConfig } from './tap';
import * as track from './track';

export type Mode = Settings['mode'];

export interface Validity { valid: boolean; reasons: string[] }

/** Config fields that change gameplay and their vanilla values. */
const CONFIG_DEFAULTS: [string, (v: any) => boolean, string][] = [
  ['chunk', (v) => !v, 'trecho forçado'],
  ['route', (v) => !v, 'rota forçada'],
  ['god', (v) => !v, 'god mode'],
  ['modCoins', (v) => !v, 'moedas modificadas'],
  ['timeScale', (v) => v === 1 || v === undefined, 'timeScale alterado'],
  ['speed', (v) => !v, 'velocidade fixa'],
  ['forcePickup', (v) => !v, 'power-up forçado'],
  ['gravity', (v) => v === undefined || v === gravityDefault, 'gravidade alterada'],
];
let gravityDefault: unknown;

export class Modes {
  /** Validity snapshot of the current attempt (set at run start, can only get worse). */
  attempt: Validity = { valid: true, reasons: [] };
  private listeners: (() => void)[] = [];
  /** Extra reasons from outside the game config (game files altered, integration incomplete). */
  private extra: () => string[] = () => [];
  setExtraReasons(fn: () => string[]) { this.extra = fn; }
  /** "Start on chunk": the chosen chunk still has to be moved to the front of the track. */
  private startOnPending = false;

  constructor(private game: any, private settings: Settings, private seed: SeedController) {
    gravityDefault = gameConfig()?.gravity;
    // Safety: never start the client in a practice mode left over from last session.
    settings.mode = 'valid';
    saveSettings(settings);

    // "Start on the chunk, then normal route": stop forcing once it has been taken.
    hookMethod(game.level, 'nextInSequence', {
      after: (_self, _args, chunkData) => {
        if (this.settings.mode !== 'practice' || this.settings.practiceRepeat) return;
        const cfg = gameConfig();
        if (cfg?.chunk && chunkData?.__name === this.settings.practiceChunk) {
          track.clearForcing();
          if (game.route) game.route.firstPassed = true; // skip the run-start section
          trLog('practice: chunk taken once, back to the normal route');
        }
      },
    }, 'modes:level.nextInSequence');

    // The run start queues several chunks and placeChunks() places the queue
    // from the END (last queued = first met after the intro). For "start on",
    // move the chosen chunk to the end of the queue so the player meets it first.
    hookMethod(game.level, 'placeChunks', {
      before: (self) => {
        if (!this.startOnPending || this.settings.mode !== 'practice' || this.settings.practiceRepeat) return;
        const q: string[] | undefined = self.queued;
        const name = this.settings.practiceChunk;
        const i = q ? q.findIndex((n) => String(n).replace(/^routeChunk_/, '') === name) : -1;
        if (!q || i < 0) return;
        q.push(q.splice(i, 1)[0]);
        this.startOnPending = false;
        trLog(`practice: ${name} moved to the front of the track`);
      },
    }, 'modes:level.placeChunks');

    onGameEvent((e: GameEvent) => {
      if (e.type === 'runStart') this.onRunStart();
    });
    setInterval(() => this.refresh(), 500);
  }

  onChange(fn: () => void) { this.listeners.push(fn); }
  private emit() { for (const l of this.listeners) l(); }

  /** Current state of the game vs. the selected mode. */
  check(): Validity {
    const reasons: string[] = [];
    if (this.settings.mode !== 'valid') reasons.push(this.settings.mode === 'seed' ? 'modo seed fixa' : 'modo treino');
    if (this.seed.active && this.settings.mode === 'valid') reasons.push('seed ativa');
    const cfg = gameConfig();
    if (!cfg) reasons.push('config do jogo inacessível');
    else for (const [k, ok, label] of CONFIG_DEFAULTS) if (!ok(cfg[k])) reasons.push(label);
    reasons.push(...this.extra());
    return { valid: reasons.length === 0, reasons };
  }

  private refresh() {
    const now = this.check();
    if (runInfo.active && this.attempt.valid && !now.valid) {
      this.attempt = { valid: false, reasons: now.reasons };
      trLog(`attempt #${runInfo.attempt} flagged INVALID: ${now.reasons.join(', ')}`);
    }
    this.emit();
  }

  /** Applies the selected mode to the game (config + seed). Takes effect on the next sequence. */
  apply() {
    const s = this.settings;
    try {
      if (s.mode === 'valid') {
        this.seed.disable();
        track.clearForcing();
      } else if (s.mode === 'seed') {
        track.clearForcing();
        this.seed.enable(s.seed);
      } else {
        if (!s.practiceChunk) throw new Error('nenhum trecho escolhido');
        // forceChunks validates the name against the catalog (async); config is set when it resolves
        void track.forceChunks([s.practiceChunk]).catch((e) => trLog(`practice: ${e}`));
        if (s.practiceFixedVariations) this.seed.enable(s.seed); else this.seed.disable();
      }
    } catch (e) { trLog(`mode apply failed: ${e}`); }
    saveSettings(s);
    this.emit();
  }

  setMode(m: Mode) {
    this.settings.mode = m;
    trLog(`mode -> ${m}`);
    this.apply();
  }

  private onRunStart() {
    if (this.settings.mode !== 'valid') {
      // Training modes start from a clean sequence that follows the current settings
      // (re-applied each run: "start on chunk" clears the forcing after one use).
      if (this.game.level?.sequence) this.game.level.sequence.length = 0;
      this.startOnPending = this.settings.mode === 'practice' && !this.settings.practiceRepeat;
      this.apply();
    }
    this.attempt = this.check();
    trLog(`attempt #${runInfo.attempt} ${this.attempt.valid ? 'VALID' : 'NOT VALID: ' + this.attempt.reasons.join(', ')}`);
    this.emit();
  }

  /** LiveSplit is only driven for valid runs. */
  liveSplitAllowed(): boolean { return this.settings.mode === 'valid' && this.check().valid; }

  /**
   * Collision adjustments made by the client. Not cheating-by-stealth: a run
   * with any of these is labelled "Modified by TR" on the overlay and in the
   * run file, never shown as an unmodified valid run.
   */
  modifications(): string[] {
    const m: string[] = [];
    if (this.settings.trainRearPrecise) m.push('traseira dos trens = fim do modelo visível (último vagão)');
    return m;
  }

  label(): { text: string; kind: 'valid' | 'invalid' | 'seed' | 'practice' | 'modified' } {
    const s = this.settings;
    if (s.mode === 'seed') return { text: `SEED FIXA ${s.seed} — NÃO É RUN VÁLIDA`, kind: 'seed' };
    if (s.mode === 'practice') {
      const how = s.practiceRepeat ? 'repetindo' : 'começa em';
      return { text: `TREINO — ${how} ${s.practiceChunk || '?'}${s.practiceFixedVariations ? ` · seed ${s.seed}` : ''} — NÃO É RUN VÁLIDA`, kind: 'practice' };
    }
    const v = this.check();
    if (!v.valid) return { text: `INVÁLIDA — ${v.reasons.join(', ')}`, kind: 'invalid' };
    if (!this.attempt.valid && runInfo.active) return { text: `TENTATIVA INVÁLIDA — ${this.attempt.reasons.join(', ')}`, kind: 'invalid' };
    if (this.modifications().length) return { text: 'Modified by TR — traseira dos trens precisa', kind: 'modified' };
    return { text: 'RUN VÁLIDA', kind: 'valid' };
  }
}
