/**
 * HUD timer mirroring LiveSplit. LiveSplit is the authoritative timer; this
 * one only follows the same events so the in-game HUD agrees with it.
 *   armed   -> waiting for the run to start
 *   running -> counting (performance.now based, independent of frame rate)
 *   paused  -> frozen (coin collected / death)
 */
export type TimerState = 'armed' | 'running' | 'paused';

export class SpeedrunTimer {
  state: TimerState = 'armed';
  /** What started the current attempt (for logs / debugging). */
  startedBy = '';
  private startedAt = 0;
  private pausedAt = 0;
  private listeners: ((s: TimerState) => void)[] = [];

  onChange(fn: (s: TimerState) => void) { this.listeners.push(fn); }
  private emit() { for (const l of this.listeners) l(this.state); }

  start(reason: string, now = performance.now()) {
    if (this.state !== 'armed') return;
    this.startedBy = reason;
    this.state = 'running';
    this.startedAt = now;
    this.emit();
  }

  pause(now = performance.now()) {
    if (this.state !== 'running') return;
    this.state = 'paused';
    this.pausedAt = now;
    this.emit();
  }

  /** Continues after a pause (e.g. revive through "Save me!"), keeping the paused time out. */
  resume(now = performance.now()) {
    if (this.state !== 'paused') return;
    this.startedAt += now - this.pausedAt;
    this.state = 'running';
    this.emit();
  }

  reset() {
    if (this.state === 'armed') return;
    this.state = 'armed';
    this.startedAt = this.pausedAt = 0;
    this.emit();
  }

  elapsedMs(now = performance.now()): number {
    if (this.state === 'running') return now - this.startedAt;
    if (this.state === 'paused') return this.pausedAt - this.startedAt;
    return 0;
  }
}

export function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms));
  const m = Math.floor(total / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const msPart = total % 1000;
  const h = Math.floor(m / 60);
  const mm = h ? String(m % 60).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}.${String(msPart).padStart(3, '0')}`;
}
