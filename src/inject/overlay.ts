/**
 * HUD overlay drawn above the game canvas: FPS, speedrun timer, coin counter,
 * coin-pickup flash and a status line. Pure DOM, pointer-events disabled so
 * it never steals input from the game (the menu re-enables them on itself).
 */
import { Settings } from './settings';
import { SpeedrunTimer, formatTime } from './timer';

const CSS = `
#ssc-hud{position:fixed;bottom:10px;left:10px;z-index:2147483000;pointer-events:none;
  font:600 14px/1.25 ui-monospace,Menlo,Consolas,monospace;color:#fff;text-shadow:0 1px 2px #000,0 0 4px #000;}
#ssc-hud .row{white-space:pre}
#ssc-timer{font-size:28px;letter-spacing:.5px}
#ssc-timer.armed{color:#cfd8dc}#ssc-timer.running{color:#7CFC00}#ssc-timer.paused{color:#ffd54f}
#ssc-coins{color:#ffd54f}
#ssc-status{font-size:12px;opacity:.85}
#ssc-flash{position:fixed;inset:0;z-index:2147482999;pointer-events:none;opacity:0;
  box-shadow:inset 0 0 0 6px #ffd54f, inset 0 0 60px rgba(255,213,79,.55);transition:opacity .18s ease-out}
#ssc-flash.on{opacity:1;transition:none}
`;

export class Overlay {
  readonly root: HTMLDivElement;
  private fpsEl: HTMLDivElement;
  private timerEl: HTMLDivElement;
  private coinsEl: HTMLDivElement;
  private statusEl: HTMLDivElement;
  private flashEl: HTMLDivElement;
  private frames = 0;
  private fpsWindowStart = performance.now();
  fps = 0;
  private coinText = '';
  private statusText = '';
  private flashTimer = 0;
  private style: HTMLStyleElement;

  constructor(private settings: Settings, private timer: SpeedrunTimer) {
    const style = document.createElement('style');
    style.textContent = CSS;
    this.root = document.createElement('div');
    this.root.id = 'ssc-hud';
    this.timerEl = this.row('ssc-timer');
    this.coinsEl = this.row('ssc-coins');
    this.fpsEl = this.row('ssc-fps');
    this.statusEl = this.row('ssc-status');
    this.flashEl = document.createElement('div');
    this.flashEl.id = 'ssc-flash';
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
  }

  private row(id: string): HTMLDivElement {
    const d = document.createElement('div');
    d.id = id; d.className = 'row';
    this.root.appendChild(d);
    return d;
  }

  setCoins(text: string) { this.coinText = text; }
  setStatus(text: string) { this.statusText = text; }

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
    this.timerEl.style.display = s.showTimer ? '' : 'none';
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
