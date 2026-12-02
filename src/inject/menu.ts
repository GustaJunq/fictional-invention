/**
 * F1 menu: mode (valid run / fixed seed / coin practice), practice chunk from
 * the catalog, repeat or start-on, fixed variations, seed, FPS cap, LiveSplit
 * rules and key bindings. No DevTools needed.
 *
 * While open: the run is paused and keyboard input never reaches the game.
 */
import { sscLog } from './console';
import { fpsCap, setFpsCap } from './fpscap';
import { Modes, Mode } from './modes';
import { Settings, saveSettings } from './settings';
import { loadChunkCatalog, ChunkInfo } from './track';

const CSS = `
#ssc-menu{position:fixed;inset:0;z-index:2147483100;display:none;align-items:center;justify-content:center;
  background:rgba(0,0,0,.55);font:14px/1.35 system-ui,Segoe UI,Roboto,sans-serif;color:#eceff1}
#ssc-menu.open{display:flex}
#ssc-menu .panel{background:#14202e;border:1px solid #2d4258;border-radius:10px;padding:16px 18px;width:min(560px,94vw);
  max-height:92vh;overflow:auto;box-shadow:0 10px 40px rgba(0,0,0,.6)}
#ssc-menu h2{margin:0 0 10px;font-size:17px}#ssc-menu h3{margin:14px 0 6px;font-size:13px;text-transform:uppercase;letter-spacing:.6px;color:#90a4ae}
#ssc-menu .modes{display:flex;gap:6px}
#ssc-menu .modes button{flex:1;padding:9px 6px;border-radius:7px;border:2px solid #37475a;background:#1d2b3b;color:#eceff1;font-weight:700;cursor:pointer}
#ssc-menu .modes button[data-on="1"][data-m="valid"]{border-color:#43a047;background:#1b3a22}
#ssc-menu .modes button[data-on="1"][data-m="seed"]{border-color:#8e6cff;background:#2a2150}
#ssc-menu .modes button[data-on="1"][data-m="practice"]{border-color:#ff8f00;background:#3d2a0d}
#ssc-menu label{display:flex;align-items:center;gap:8px;margin:5px 0}
#ssc-menu select,#ssc-menu input[type=number]{background:#0e1722;color:#eceff1;border:1px solid #37475a;border-radius:5px;padding:4px 6px}
#ssc-menu select{min-width:260px}
#ssc-menu .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
#ssc-menu .btn{padding:7px 12px;border-radius:6px;border:1px solid #4f6b88;background:#24384f;color:#fff;cursor:pointer;font-weight:600}
#ssc-menu .btn.primary{background:#1565c0;border-color:#1e88e5}
#ssc-menu .muted{color:#90a4ae;font-size:12px}
#ssc-menu .status{margin-top:12px;padding:8px;border-radius:6px;font-weight:700}
#ssc-menu .key{font-family:ui-monospace,Consolas,monospace;background:#0e1722;border:1px solid #37475a;border-radius:4px;padding:2px 6px}
#ssc-menu fieldset{border:0;padding:0;margin:0}
#ssc-menu fieldset[disabled]{opacity:.45}
`;

/** KeyboardEvent.code -> label a person recognises (KeyR -> R, Digit1 -> 1). */
export function keyLabel(code: string): string {
  return code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ');
}

export class Menu {
  private root: HTMLDivElement;
  private isOpen = false;
  private pausedRun = false;
  private bindingKey: keyof Settings | null = null;
  private catalog: ChunkInfo[] = [];
  private style: HTMLStyleElement;

  /** The page body is the game's: our nodes can be detached, so (re)attach on use. */
  private ensureMounted() {
    if (!this.style.isConnected) (document.head || document.documentElement).appendChild(this.style);
    if (!this.root.isConnected) document.body.appendChild(this.root);
  }

  constructor(private settings: Settings, private modes: Modes, private game: any, private quickReset: () => void) {
    this.style = document.createElement('style');
    this.style.textContent = CSS;
    this.root = document.createElement('div');
    this.root.id = 'ssc-menu';
    loadChunkCatalog().then((c) => { this.catalog = c; if (this.isOpen) this.render(); }).catch(() => {});
    modes.onChange(() => { if (this.isOpen) this.renderStatus(); });
  }

  get open() { return this.isOpen; }

  toggle() { if (this.isOpen) this.close(); else this.show(); }

  show() {
    if (this.isOpen) return;
    this.isOpen = true;
    this.ensureMounted();
    if (this.game.state === 1) { this.game.pause(); this.pausedRun = true; }
    this.render();
    this.root.classList.add('open');
    sscLog('menu open');
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.bindingKey = null;
    this.root.classList.remove('open');
    if (this.pausedRun && this.game.state === 2) this.game.resume(0);
    this.pausedRun = false;
    sscLog('menu closed');
  }

  /**
   * Keyboard routing while the menu is open (called from the capture-phase
   * listener). Returns true when the event was consumed by the menu.
   */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.isOpen) return false;
    if (this.bindingKey) {
      e.preventDefault();
      if (e.code !== 'Escape') {
        (this.settings as any)[this.bindingKey] = e.code;
        saveSettings(this.settings);
        sscLog(`key ${String(this.bindingKey)} = ${e.code}`);
      }
      this.bindingKey = null;
      this.render();
      return true;
    }
    if (e.code === this.settings.menuKey || e.code === 'Escape') { e.preventDefault(); this.close(); return true; }
    return true; // everything else stays inside the menu (inputs), never reaches the game
  }

  private set<K extends keyof Settings>(k: K, v: Settings[K], reapply = true) {
    this.settings[k] = v;
    saveSettings(this.settings);
    if (reapply) this.modes.apply();
    this.render();
  }

  private chunkOptions(): string {
    const groups: Record<string, ChunkInfo[]> = {};
    for (const c of this.catalog) {
      if (c.name === 'intro' || c.name === 'default_tutorial') continue;
      (groups[c.pack] ??= []).push(c);
    }
    const label: Record<string, string> = { basic: 'Básicos', full: 'Completos' };
    return Object.entries(groups).map(([pack, list]) => `<optgroup label="${label[pack] ?? pack}">${
      list.sort((a, b) => a.name.localeCompare(b.name)).map((c) =>
        `<option value="${c.name}" ${c.name === this.settings.practiceChunk ? 'selected' : ''}>${c.name} (${c.blocks} blocos)</option>`).join('')
    }</optgroup>`).join('');
  }

  private keyBtn(k: keyof Settings, title: string) {
    const waiting = this.bindingKey === k;
    return `<div class="row">${title}: <span class="key">${waiting ? 'pressione uma tecla…' : keyLabel(String(this.settings[k]))}</span>
      <button class="btn" data-bind="${String(k)}">${waiting ? 'Esc cancela' : 'Trocar'}</button></div>`;
  }

  private render() {
    const s = this.settings;
    const m = s.mode;
    const capNow = fpsCap();
    const caps = [0, 30, 60, 120, 144, 165, 240, 360];
    this.root.innerHTML = `<div class="panel">
      <h2>Subway Speedrun Client <span class="muted">— <span class="key">${keyLabel(s.menuKey)}</span> ou Esc fecha</span></h2>
      <div class="modes">
        ${(['valid', 'seed', 'practice'] as Mode[]).map((x) => `<button data-m="${x}" data-on="${m === x ? 1 : 0}">${
          x === 'valid' ? 'Run válida' : x === 'seed' ? 'Seed fixa' : 'Treino no coin'}</button>`).join('')}
      </div>
      <div class="muted" style="margin-top:6px">Só a <b>run válida</b> aciona o LiveSplit. Seed fixa e treino alteram a geração da pista.</div>

      <h3>Treino no coin</h3>
      <fieldset ${m === 'practice' ? '' : 'disabled'}>
        <label>Trecho <select id="ssc-chunk">${this.chunkOptions() || '<option>carregando…</option>'}</select></label>
        <label><input type="radio" name="ssc-rep" value="1" ${s.practiceRepeat ? 'checked' : ''}> Repetir o trecho sem parar</label>
        <label><input type="radio" name="ssc-rep" value="0" ${!s.practiceRepeat ? 'checked' : ''}> Começar no trecho e seguir a rota normal</label>
        <label><input type="checkbox" id="ssc-fixvar" ${s.practiceFixedVariations ? 'checked' : ''}> Variações fixas (mesmas variações a cada tentativa, usa a seed)</label>
      </fieldset>

      <h3>Seed</h3>
      <fieldset ${m === 'valid' ? 'disabled' : ''}>
        <div class="row"><input type="number" id="ssc-seed" min="0" max="4294967295" value="${s.seed}">
          <button class="btn" id="ssc-seed-rnd">Sortear</button></div>
      </fieldset>

      <div class="row" style="margin-top:12px">
        <button class="btn primary" id="ssc-restart">Aplicar e reiniciar a run (${keyLabel(s.quickResetKey)})</button>
      </div>

      <h3>Desempenho</h3>
      <label>Limite de FPS <select id="ssc-cap">${caps.map((c) => `<option value="${c}" ${c === capNow ? 'selected' : ''}>${c ? c + ' fps' : 'sem limite'}</option>`).join('')}</select></label>

      <h3>Regras da run (LiveSplit)</h3>
      <label><input type="checkbox" id="ssc-nocoin" ${s.coinEndsRun ? 'checked' : ''}> Modo no-coin: pegar moeda encerra a tentativa (pausa o LiveSplit, sem "Save me!")</label>
      <label><input type="checkbox" id="ssc-autokill" ${s.autokill ? 'checked' : ''}> Autokill ao pegar moeda</label>
      <label><input type="checkbox" id="ssc-pausedeath" ${s.pauseOnDeath ? 'checked' : ''}> Pausar o LiveSplit na morte</label>

      <h3>Teclas</h3>
      ${this.keyBtn('quickResetKey', 'Reset rápido (reinicia a run)')}
      ${this.keyBtn('resetKey', 'Reset do LiveSplit')}
      ${this.keyBtn('menuKey', 'Menu')}
      <div class="status" id="ssc-status"></div>
    </div>`;
    this.wire();
    this.renderStatus();
  }

  private renderStatus() {
    const el = this.root.querySelector<HTMLDivElement>('#ssc-status');
    if (!el) return;
    const l = this.modes.label();
    const color = { valid: '#2e7d32', invalid: '#c62828', seed: '#5e35b1', practice: '#ef6c00' }[l.kind];
    el.style.background = color;
    el.textContent = l.text;
  }

  private wire() {
    const q = <T extends Element>(sel: string) => this.root.querySelector<T>(sel);
    this.root.querySelectorAll<HTMLButtonElement>('.modes button').forEach((b) =>
      b.addEventListener('click', () => { this.modes.setMode(b.dataset.m as Mode); this.render(); }));
    q<HTMLSelectElement>('#ssc-chunk')?.addEventListener('change', (e) => this.set('practiceChunk', (e.target as HTMLSelectElement).value));
    this.root.querySelectorAll<HTMLInputElement>('input[name=ssc-rep]').forEach((r) =>
      r.addEventListener('change', () => this.set('practiceRepeat', r.value === '1')));
    q<HTMLInputElement>('#ssc-fixvar')?.addEventListener('change', (e) => this.set('practiceFixedVariations', (e.target as HTMLInputElement).checked));
    q<HTMLInputElement>('#ssc-seed')?.addEventListener('change', (e) => {
      const v = Math.floor(Number((e.target as HTMLInputElement).value));
      if (Number.isFinite(v) && v >= 0) this.set('seed', v >>> 0);
    });
    q<HTMLButtonElement>('#ssc-seed-rnd')?.addEventListener('click', () => this.set('seed', (Math.random() * 2 ** 32) >>> 0));
    q<HTMLButtonElement>('#ssc-restart')?.addEventListener('click', () => { this.modes.apply(); this.close(); this.quickReset(); });
    q<HTMLSelectElement>('#ssc-cap')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLSelectElement).value);
      setFpsCap(v);
      this.set('fpsCap', v, false);
    });
    q<HTMLInputElement>('#ssc-nocoin')?.addEventListener('change', (e) => this.set('coinEndsRun', (e.target as HTMLInputElement).checked, false));
    q<HTMLInputElement>('#ssc-autokill')?.addEventListener('change', (e) => this.set('autokill', (e.target as HTMLInputElement).checked, false));
    q<HTMLInputElement>('#ssc-pausedeath')?.addEventListener('change', (e) => this.set('pauseOnDeath', (e.target as HTMLInputElement).checked, false));
    this.root.querySelectorAll<HTMLButtonElement>('[data-bind]').forEach((b) =>
      b.addEventListener('click', () => { this.bindingKey = b.dataset.bind as keyof Settings; this.render(); }));
  }
}
