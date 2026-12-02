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
  /** Also pause LiveSplit on a normal death (off by default). */
  pauseOnDeath: boolean;
  /** Active mode: normal | seed | coin-practice */
  mode: 'normal' | 'seed' | 'coin-practice';
  seed: number;
  practiceChunk: string;
  practiceRepeat: boolean;
  coinFlash: boolean;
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
  pauseOnDeath: false,
  mode: 'normal',
  seed: 12345,
  practiceChunk: '',
  practiceRepeat: true,
  coinFlash: true,
};

const KEY = 'ssc:settings:v1';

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
