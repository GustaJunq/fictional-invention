/** Client settings, persisted in localStorage of the game origin. */
export interface Settings {
  showFps: boolean;
  showTimer: boolean;
  showCoins: boolean;
  /** KeyboardEvent.code that resets the timer (and the run, in practice modes). */
  resetKey: string;
  /** KeyboardEvent.code that opens the overlay menu. */
  menuKey: string;
  /** Send LiveSplit "reset" before "starttimer" when a new run starts. */
  lsAutoReset: boolean;
  /** Collecting a coin ends the attempt: LiveSplit pause (no-coin category). */
  coinEndsRun: boolean;
  /** When a coin ends the attempt, kill the hero automatically. */
  autokill: boolean;
  /** Also pause LiveSplit on a normal death. */
  pauseOnDeath: boolean;
  /** Active mode (see modes.ts). Always reset to 'valid' at boot. */
  mode: 'valid' | 'seed' | 'practice';
  seed: number;
  practiceChunk: string;
  /** true: repeat the chunk forever; false: start on it, then the normal route. */
  practiceRepeat: boolean;
  /** Practice with the seeded generation too (same variations every attempt). */
  practiceFixedVariations: boolean;
  /** KeyboardEvent.code that restarts the run immediately (quick reset). */
  quickResetKey: string;
  coinFlash: boolean;
  /** Frame-rate cap (0 = uncapped). */
  fpsCap: number;
  /** Trim the rear of the last train car to the visible model ("Modified by TR"). */
  trainRearPrecise: boolean;
  /** Streamer Mode (game Settings panel): ON = no "Save me!" and no hoverboard. */
  streamerMode: boolean;
  /** Corner timer: 'auto' = only when the LiveSplit One panel is hidden. */
  hudTimer: 'auto' | 'always' | 'never';
  /** Pause the timer (LiveSplit / LiveSplit One / HUD) while the game is paused. */
  pauseOnGamePause: boolean;
}

export const DEFAULTS: Settings = {
  showFps: true,
  showTimer: true,
  showCoins: true,
  resetKey: 'F2',
  menuKey: 'F1',
  lsAutoReset: true,
  coinEndsRun: true,
  autokill: true,
  pauseOnDeath: true,
  mode: 'valid',
  seed: 12345,
  practiceChunk: 'default_epic',
  practiceRepeat: true,
  practiceFixedVariations: false,
  quickResetKey: 'KeyR',
  coinFlash: true,
  fpsCap: 0,
  trainRearPrecise: false,
  streamerMode: true,
  hudTimer: 'auto',
  pauseOnGamePause: false,
};

const KEY = 'thirdrail:settings:v1'; // v2: pauseOnDeath default changed

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return { ...DEFAULTS };
}

export function saveSettings(s: Settings): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ }
}
