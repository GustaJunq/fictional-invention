/**
 * HUD overlay drawn above the game canvas: FPS, speedrun timer, coin counter,
 * coin-pickup flash and a status line. Pure DOM, pointer-events disabled so
 * it never steals input from the game (the menu re-enables them on itself).
 */
import { Settings } from './settings';
import { SpeedrunTimer, formatTime } from './timer';

const CSS = `
#tr-hud{position:fixed;bottom:10px;left:10px;z-index:2147483000;pointer-events:none;
  font:600 14px/1.25 ui-monospace,Menlo,Consolas,monospace;color:#fff;text-shadow:0 1px 2px #000,0 0 4px #000;}
#tr-hud .row{white-space:pre}
#tr-timer{font-size:28px;letter-spacing:.5px}
#tr-timer.armed{color:#cfd8dc}#tr-timer.running{color:#7CFC00}#tr-timer.paused{color:#ffd54f}
#tr-coins{color:#ffd54f}
#tr-status{font-size:12px;opacity:.85}
#tr-badge{position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483001;pointer-events:none;
  font:800 13px/1.2 system-ui,Segoe UI,Roboto,sans-serif;color:#fff;padding:4px 12px;border-radius:14px;
  text-shadow:0 1px 2px rgba(0,0,0,.6);white-space:nowrap;max-width:96vw;overflow:hidden;text-overflow:ellipsis}
#tr-badge.valid{background:rgba(46,125,50,.85);font-size:11px;padding:2px 9px}
#tr-badge.invalid{background:#c62828;font-size:15px}
#tr-badge.seed{background:#5e35b1;font-size:15px}
#tr-badge.practice{background:#ef6c00;font-size:15px}
#tr-badge.modified{background:#00838f;font-size:13px}
#tr-warn{position:fixed;top:34px;left:50%;transform:translateX(-50%);z-index:2147483001;pointer-events:none;display:none;
  font:700 12px/1.35 system-ui,Segoe UI,Roboto,sans-serif;color:#fff;padding:6px 12px;border-radius:8px;max-width:min(760px,94vw);
  text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.4)}
#tr-warn.warn{display:block;background:#b71c1c}
#tr-warn.info{display:block;background:#1565c0}
#tr-toast{position:fixed;right:12px;bottom:12px;z-index:2147483002;pointer-events:none;display:none;
  font:700 12px/1.35 system-ui,Segoe UI,Roboto,sans-serif;color:#fff;padding:7px 12px;border-radius:8px;max-width:60vw;
  box-shadow:0 2px 10px rgba(0,0,0,.45)}
#tr-toast.ok{display:block;background:#2e7d32}#tr-toast.bad{display:block;background:#c62828}
#tr-frame{position:fixed;inset:0;z-index:2147482998;pointer-events:none;display:none}
#tr-frame.seed{display:block;box-shadow:inset 0 0 0 5px #7e57c2}
#tr-frame.practice{display:block;box-shadow:inset 0 0 0 5px #fb8c00}
#tr-frame.invalid{display:block;box-shadow:inset 0 0 0 5px #e53935}
#tr-frame.modified{display:block;box-shadow:inset 0 0 0 3px #26c6da}
#tr-flash{position:fixed;inset:0;z-index:2147482999;pointer-events:none;opacity:0;
  box-shadow:inset 0 0 0 6px #ffd54f, inset 0 0 60px rgba(255,213,79,.55);transition:opacity .18s ease-out}
#tr-flash.on{opacity:1;transition:none}
`;

export class Overlay {
  readonly root: HTMLDivElement;
  private fpsEl: HTMLDivElement;
  private timerEl: HTMLDivElement;
  private coinsEl: HTMLDivElement;
  private statusEl: HTMLDivElement;
  private flashEl: HTMLDivElement;
  private badgeEl: HTMLDivElement;
  private frameEl: HTMLDivElement;
  private badge = { text: '', kind: 'valid' };
  private warnEl: HTMLDivElement;
  private toastEl: HTMLDivElement;
  private toastTimer = 0;
  private warnTimer = 0;
  private frames = 0;
  private fpsWindowStart = performance.now();
  fps = 0;
  /** Corner timer visibility (decided by the LiveSplit rules: hidden while the LiveSplit One panel shows). */
  timerVisible = true;
  private coinText = '';
  private statusText = '';
  private flashTimer = 0;
  private style: HTMLStyleElement;

  constructor(private settings: Settings, private timer: SpeedrunTimer) {
    const style = document.createElement('style');
    style.textContent = CSS;
    this.root = document.createElement('div');
    this.root.id = 'tr-hud';
    this.timerEl = this.row('tr-timer');
    this.coinsEl = this.row('tr-coins');
    this.fpsEl = this.row('tr-fps');
    this.statusEl = this.row('tr-status');
    this.flashEl = document.createElement('div');
    this.flashEl.id = 'tr-flash';
    this.badgeEl = document.createElement('div');
    this.badgeEl.id = 'tr-badge';
    this.frameEl = document.createElement('div');
    this.frameEl.id = 'tr-frame';
    this.warnEl = document.createElement('div');
    this.warnEl.id = 'tr-warn';
    this.toastEl = document.createElement('div');
    this.toastEl.id = 'tr-toast';
    this.style = style;
    this.ensureMounted();
    requestAnimationFrame(this.tick);
  }

  /**
   * (Re)attaches the HUD. Called every frame: the page's body is not ours and
   * its content can be rearranged by the game, so never assume we stay mounted.
   */
  private ensureMounted() {
    if (!document.body) return;
    if (!this.style.isConnected) (document.head || document.documentElement).appendChild(this.style);
    if (!this.root.isConnected) document.body.appendChild(this.root);
    if (!this.flashEl.isConnected) document.body.appendChild(this.flashEl);
    if (!this.badgeEl.isConnected) document.body.appendChild(this.badgeEl);
    if (!this.frameEl.isConnected) document.body.appendChild(this.frameEl);
    if (!this.warnEl.isConnected) document.body.appendChild(this.warnEl);
    if (!this.toastEl.isConnected) document.body.appendChild(this.toastEl);
  }

  private row(id: string): HTMLDivElement {
    const d = document.createElement('div');
    d.id = id; d.className = 'row';
    this.root.appendChild(d);
    return d;
  }

  setCoins(text: string) { this.coinText = text; }
  setStatus(text: string) { this.statusText = text; }

  /** Short notification in the bottom-right corner (e.g. "run saved"). */
  toast(text: string, kind: 'ok' | 'bad' = 'ok', ms = 6000) {
    clearTimeout(this.toastTimer);
    this.toastEl.textContent = text;
    this.toastEl.className = kind;
    this.toastTimer = window.setTimeout(() => { this.toastEl.className = ''; }, ms);
  }

  /**
   * Health banner under the mode badge: 'warn' stays (integration problems),
   * 'info' disappears after a few seconds.
   */
  setWarning(text: string, level: 'warn' | 'info' | '' = 'warn') {
    clearTimeout(this.warnTimer);
    this.warnEl.textContent = text;
    this.warnEl.className = text ? level : '';
    if (text && level === 'info') this.warnTimer = window.setTimeout(() => { this.warnEl.className = ''; }, 10000);
  }

  /**
   * Mode indicator: small green "RUN VÁLIDA", or a large coloured badge plus a
   * coloured frame around the window for anything that is not a valid run.
   * The window title carries the mode too (visible in OBS window capture).
   */
  setBadge(text: string, kind: 'valid' | 'invalid' | 'seed' | 'practice' | 'modified') {
    if (text === this.badge.text && kind === this.badge.kind) return;
    this.badge = { text, kind };
    this.badgeEl.textContent = text;
    this.badgeEl.className = kind;
    this.frameEl.className = kind === 'valid' ? '' : kind;
    document.title = kind === 'valid' ? 'ThirdRail — RUN VÁLIDA' : `ThirdRail — [${text}]`;
  }

  flash() {
    if (!this.settings.coinFlash) return;
    this.flashEl.classList.add('on');
    clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => this.flashEl.classList.remove('on'), 60);
  }

  private tick = (now: number) => {
    this.ensureMounted();
    this.frames++;
    const dt = now - this.fpsWindowStart;
    if (dt >= 500) {
      this.fps = (this.frames * 1000) / dt;
      this.frames = 0;
      this.fpsWindowStart = now;
    }
    const s = this.settings;
    this.fpsEl.style.display = s.showFps ? '' : 'none';
    this.timerEl.style.display = s.showTimer && this.timerVisible ? '' : 'none';
    this.coinsEl.style.display = s.showCoins && this.coinText ? '' : 'none';
    if (s.showFps) this.fpsEl.textContent = `${this.fps.toFixed(0)} FPS`;
    if (s.showTimer) {
      this.timerEl.textContent = formatTime(this.timer.elapsedMs(now));
      this.timerEl.className = `row ${this.timer.state}`;
    }
    if (this.coinsEl.textContent !== this.coinText) this.coinsEl.textContent = this.coinText;
    if (this.statusEl.textContent !== this.statusText) this.statusEl.textContent = this.statusText;
    requestAnimationFrame(this.tick);
  };
}
