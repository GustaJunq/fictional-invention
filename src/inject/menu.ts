/**
 * F1 menu: mode (valid run / fixed seed / coin practice), practice chunk from
 * the catalog, repeat or start-on, fixed variations, seed, FPS cap, LiveSplit
 * rules and key bindings. No DevTools needed.
 *
 * While open: the run is paused and keyboard input never reaches the game.
 */
import { trLog } from './console';
import { fpsCap, setFpsCap } from './fpscap';
import { Modes, Mode } from './modes';
import { Settings, saveSettings } from './settings';
import { loadChunkCatalog, ChunkInfo } from './track';
import { liveSplitState } from './livesplit';
import { updateStatus, updateLabel, checkForUpdate } from './update';

const CSS = `
#tr-menu{position:fixed;inset:0;z-index:2147483100;display:none;align-items:center;justify-content:center;
  background:rgba(0,0,0,.55);font:14px/1.35 system-ui,Segoe UI,Roboto,sans-serif;color:#eceff1}
#tr-menu.open{display:flex}
#tr-menu .panel{background:#14202e;border:1px solid #2d4258;border-radius:10px;padding:16px 18px;width:min(560px,94vw);
  max-height:92vh;overflow:auto;box-shadow:0 10px 40px rgba(0,0,0,.6)}
#tr-menu h2{margin:0 0 10px;font-size:17px}#tr-menu h3{margin:14px 0 6px;font-size:13px;text-transform:uppercase;letter-spacing:.6px;color:#90a4ae}
#tr-menu .modes{display:flex;gap:6px}
#tr-menu .modes button{flex:1;padding:9px 6px;border-radius:7px;border:2px solid #37475a;background:#1d2b3b;color:#eceff1;font-weight:700;cursor:pointer}
#tr-menu .modes button[data-on="1"][data-m="valid"]{border-color:#43a047;background:#1b3a22}
#tr-menu .modes button[data-on="1"][data-m="seed"]{border-color:#8e6cff;background:#2a2150}
#tr-menu .modes button[data-on="1"][data-m="practice"]{border-color:#ff8f00;background:#3d2a0d}
#tr-menu label{display:flex;align-items:center;gap:8px;margin:5px 0}
#tr-menu select,#tr-menu input[type=number]{background:#0e1722;color:#eceff1;border:1px solid #37475a;border-radius:5px;padding:4px 6px}
#tr-menu select{min-width:260px}
#tr-menu .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
#tr-menu .btn{padding:7px 12px;border-radius:6px;border:1px solid #4f6b88;background:#24384f;color:#fff;cursor:pointer;font-weight:600}
#tr-menu .btn.primary{background:#1565c0;border-color:#1e88e5}
#tr-menu .muted{color:#90a4ae;font-size:12px}
#tr-menu .status{margin-top:12px;padding:8px;border-radius:6px;font-weight:700}
#tr-menu .key{font-family:ui-monospace,Consolas,monospace;background:#0e1722;border:1px solid #37475a;border-radius:4px;padding:2px 6px}
#tr-menu fieldset{border:0;padding:0;margin:0}
#tr-menu fieldset[disabled]{opacity:.45}
#tr-menu .runs{list-style:none;padding:0;margin:6px 0;max-height:170px;overflow:auto;border:1px solid #2d4258;border-radius:6px}
#tr-menu .runs li{display:flex;gap:8px;align-items:center;padding:5px 8px;border-bottom:1px solid #1f2f42;cursor:pointer;font-size:12px}
#tr-menu .runs li:hover{background:#1d2b3b}
#tr-menu .verdict{font-weight:800;border-radius:4px;padding:1px 6px;font-size:11px}
#tr-menu .v-ok{background:#2e7d32}#tr-menu .v-mod{background:#00838f}#tr-menu .v-bad{background:#c62828}#tr-menu .v-untrusted{background:#6a1b9a}
#tr-viewer{position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.6);z-index:2147483200}
#tr-viewer.open{display:flex}
#tr-viewer .panel{width:min(620px,94vw)}
#tr-viewer table{width:100%;border-collapse:collapse;font-size:13px}
#tr-viewer td{padding:3px 6px;border-bottom:1px solid #1f2f42;vertical-align:top}
#tr-viewer td:first-child{color:#90a4ae;white-space:nowrap}
#tr-viewer .chunks{font-family:ui-monospace,Consolas,monospace;font-size:11px;color:#b0bec5;max-height:110px;overflow:auto}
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
  private viewer: HTMLDivElement;
  private style: HTMLStyleElement;

  /** The page body is the game's: our nodes can be detached, so (re)attach on use. */
  private ensureMounted() {
    if (!this.style.isConnected) (document.head || document.documentElement).appendChild(this.style);
    if (!this.root.isConnected) document.body.appendChild(this.root);
    if (!this.viewer.isConnected) this.root.appendChild(this.viewer);
  }

  /** Measured rear overhang per train model (filled by the hitbox module). */
  trainRearModels: () => Record<string, number> = () => ({});

  constructor(private settings: Settings, private modes: Modes, private game: any, private quickReset: () => void) {
    this.style = document.createElement('style');
    this.style.textContent = CSS;
    this.root = document.createElement('div');
    this.root.id = 'tr-menu';
    updateStatus.listeners.add(() => {
      const el = this.root.querySelector('#tr-update');
      if (el) el.textContent = updateLabel(updateStatus.s);
      const b = this.root.querySelector('#tr-update-check');
      if (b) b.textContent = updateStatus.s?.phase === 'downloaded' ? 'Reiniciar e instalar' : 'Procurar atualização';
    });
    this.viewer = document.createElement('div');
    this.viewer.id = 'tr-viewer';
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
    trLog('menu open');
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.bindingKey = null;
    this.root.classList.remove('open');
    if (this.pausedRun && this.game.state === 2) this.game.resume(0);
    this.pausedRun = false;
    trLog('menu closed');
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
        trLog(`key ${String(this.bindingKey)} = ${e.code}`);
      }
      this.bindingKey = null;
      this.render();
      return true;
    }
    if (e.code === 'Escape' && this.viewer.classList.contains('open')) { e.preventDefault(); this.viewer.classList.remove('open'); return true; }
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
      <h2>ThirdRail <span class="muted">— <span class="key">${keyLabel(s.menuKey)}</span> ou Esc fecha</span></h2>
      <div class="modes">
        ${(['valid', 'seed', 'practice'] as Mode[]).map((x) => `<button data-m="${x}" data-on="${m === x ? 1 : 0}">${
          x === 'valid' ? 'Run válida' : x === 'seed' ? 'Seed fixa' : 'Treino no coin'}</button>`).join('')}
      </div>
      <div class="muted" style="margin-top:6px">Só a <b>run válida</b> aciona o LiveSplit. Seed fixa e treino alteram a geração da pista.</div>

      <h3>Treino no coin</h3>
      <fieldset ${m === 'practice' ? '' : 'disabled'}>
        <label>Trecho <select id="tr-chunk">${this.chunkOptions() || '<option>carregando…</option>'}</select></label>
        <label><input type="radio" name="tr-rep" value="1" ${s.practiceRepeat ? 'checked' : ''}> Repetir o trecho sem parar</label>
        <label><input type="radio" name="tr-rep" value="0" ${!s.practiceRepeat ? 'checked' : ''}> Começar no trecho e seguir a rota normal</label>
        <label><input type="checkbox" id="tr-fixvar" ${s.practiceFixedVariations ? 'checked' : ''}> Variações fixas (mesmas variações a cada tentativa, usa a seed)</label>
      </fieldset>

      <h3>Seed</h3>
      <fieldset ${m === 'valid' ? 'disabled' : ''}>
        <div class="row"><input type="number" id="tr-seed" min="0" max="4294967295" value="${s.seed}">
          <button class="btn" id="tr-seed-rnd">Sortear</button></div>
      </fieldset>

      <div class="row" style="margin-top:12px">
        <button class="btn primary" id="tr-restart">Aplicar e reiniciar a run (${keyLabel(s.quickResetKey)})</button>
      </div>

      <h3>Desempenho</h3>
      <label>Limite de FPS <select id="tr-cap">${caps.map((c) => `<option value="${c}" ${c === capNow ? 'selected' : ''}>${c ? c + ' fps' : 'sem limite'}</option>`).join('')}</select></label>

      <h3>Timer — LiveSplit One</h3>
      ${(() => {
        const one = liveSplitState.one;
        if (one.status === 'disabled') return '<div class="muted">LiveSplit One desligado (--livesplit-one=off).</div>';
        const opt = (v: string, cur: string | undefined, label: string) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${label}</option>`;
        return `<div class="row">
          <button class="btn" id="tr-lso-toggle">${one.panelVisible ? 'Esconder' : 'Mostrar'} (F3)</button>
          <button class="btn" id="tr-lso-edit">Editar splits / layout (F4)</button>
          <button class="btn" id="tr-lso-compact">Layout compacto (só o timer)</button></div>
        <div class="row" style="margin-top:6px">
          <label>Canto <select id="tr-lso-corner">${opt('br', one.corner, 'inferior direito')}${opt('bl', one.corner, 'inferior esquerdo')}${opt('tr', one.corner, 'superior direito')}${opt('tl', one.corner, 'superior esquerdo')}</select></label>
          <label>Tamanho <select id="tr-lso-size">${opt('S', one.size, 'P')}${opt('M', one.size, 'M')}${opt('L', one.size, 'G')}</select></label>
          <label>Opacidade <input type="range" id="tr-lso-opacity" min="0.3" max="1" step="0.05" value="${one.opacity ?? 1}"></label></div>
        <div class="muted">Na primeira vez o ThirdRail monta um layout só com o timer, do tamanho do overlay.
          Se você mudar o layout no F4, ele não é sobrescrito; o botão acima volta ao compacto.</div>`;
      })()}
      <label>Timer pequeno no canto <select id="tr-hudtimer">
        <option value="auto" ${s.hudTimer === 'auto' ? 'selected' : ''}>só quando o LiveSplit One está escondido</option>
        <option value="always" ${s.hudTimer === 'always' ? 'selected' : ''}>sempre</option>
        <option value="never" ${s.hudTimer === 'never' ? 'selected' : ''}>nunca</option></select></label>
      <label><input type="checkbox" id="tr-pausegame" ${s.pauseOnGamePause ? 'checked' : ''}> Pausar o timer quando o jogo pausar
        <span class="muted">(desligado = tempo real continua na pausa)</span></label>

      <h3>Regras da run (LiveSplit)</h3>
      <label><input type="checkbox" id="tr-nocoin" ${s.coinEndsRun ? 'checked' : ''}> Modo no-coin: pegar moeda encerra a tentativa (pausa o LiveSplit)</label>
      <label><input type="checkbox" id="tr-autokill" ${s.autokill ? 'checked' : ''}> Autokill ao pegar moeda</label>
      <label><input type="checkbox" id="tr-pausedeath" ${s.pauseOnDeath ? 'checked' : ''}> Pausar o LiveSplit na morte</label>
      <div class="muted">"Save me!" e prancha: <b>Streamer Mode</b> na engrenagem do jogo (agora: ${s.streamerMode ? 'ON — sem Save me e sem prancha' : 'OFF — com Save me e prancha'}).</div>

      <h3>Colisão — Modified by TR</h3>
      <label><input type="checkbox" id="tr-trainrear" ${s.trainRearPrecise ? 'checked' : ''}> Traseira dos trens precisa: corta só a sobra da hitbox
        atrás do <b>último vagão</b>, até o fim do modelo visível (frente, laterais e topo intactos)</label>
      <div class="muted">${(() => { const m = this.trainRearModels(); const k = Object.keys(m); return k.length
        ? 'Sobra medida: ' + k.map((n) => `${n} ${m[n].toFixed(2)}`).join(' · ')
        : 'Sobra medida ao montar os vagões (aparece depois da primeira run).'; })()}<br>
        Runs com isto ligado ficam marcadas <b>Modified by TR</b> no overlay e no arquivo .trrun.</div>

      <h3>Teclas</h3>
      ${this.keyBtn('quickResetKey', 'Reset rápido (reinicia a run)')}
      ${this.keyBtn('resetKey', 'Reset do LiveSplit')}
      ${this.keyBtn('menuKey', 'Menu')}
      <h3>Atualização</h3>
      <div class="row"><span>ThirdRail ${updateStatus.s?.current ?? ''} — <span id="tr-update">${updateLabel(updateStatus.s)}</span></span>
        <button class="btn" id="tr-update-check">${updateStatus.s?.phase === 'downloaded' ? 'Reiniciar e instalar' : 'Procurar atualização'}</button></div>
      <h3>Runs gravadas (.trrun)</h3>
      <div class="row"><button class="btn" id="tr-runs-refresh">Atualizar</button><button class="btn" id="tr-runs-open">Abrir arquivo .trrun…</button></div>
      <ul class="runs" id="tr-runs"><li class="muted">carregando…</li></ul>
      <div class="status" id="tr-status"></div>
    </div>`;
    this.root.appendChild(this.viewer);
    this.wire();
    this.renderStatus();
    void this.loadRuns();
  }

  private native(): any { return (window as any).thirdrailNative; }

  /** Recent run files (from the main process, already verified). */
  async loadRuns() {
    const ul = this.root.querySelector<HTMLUListElement>('#tr-runs');
    if (!ul) return;
    const n = this.native();
    if (!n?.runs) { ul.innerHTML = '<li class="muted">disponível só no app</li>'; return; }
    const list: { name: string; verdict: string; mode: string; durationMs: number; coins: number }[] = await n.runs.list();
    if (!list.length) { ul.innerHTML = '<li class="muted">nenhuma run gravada ainda</li>'; return; }
    const cls = (v: string) => (v === 'VÁLIDA' ? 'v-ok' : v === 'INVÁLIDA' ? 'v-bad' : v === 'MODIFIED BY TR' ? 'v-mod' : 'v-untrusted');
    const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    ul.innerHTML = list.map((r) => `<li data-run="${esc(r.name)}"><span class="verdict ${cls(r.verdict)}">${r.verdict}</span>
      <span>${esc(r.name)}</span><span class="muted">${(r.durationMs / 1000).toFixed(2)} s · ${r.coins} moedas</span></li>`).join('');
    ul.querySelectorAll<HTMLLIElement>('li[data-run]').forEach((li) => li.addEventListener('click', () => void this.openRun(li.dataset.run)));
  }

  /** Shows the moderator summary of a run file (from the list, or any file via the OS dialog). */
  async openRun(name?: string) {
    const n = this.native();
    if (!n?.runs) return;
    const r = await n.runs.open(name);
    if (!r) return;
    const s = r.summary;
    const esc = (t: string) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    const color = s.verdict === 'VÁLIDA' ? '#2e7d32' : s.verdict === 'INVÁLIDA' ? '#c62828' : s.verdict === 'MODIFIED BY TR' ? '#00838f' : '#6a1b9a';
    this.viewer.innerHTML = `<div class="panel">
      <h2>${esc(r.name)}</h2>
      <div class="status" style="background:${color}">${s.verdict}${s.reasons.length ? ' — ' + esc(s.reasons.join('; ')) : ''}</div>
      <table>${s.lines.map(([k, v]: [string, string]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
      <h3>Chunks (${s.chunkNames.length})</h3>
      <div class="chunks">${esc(s.chunkNames.join(' → ') || '—')}</div>
      <div class="muted" style="margin-top:8px">A assinatura detecta edição manual do arquivo; não é anti-cheat infalível.</div>
      <div class="row" style="margin-top:10px"><button class="btn" id="tr-viewer-close">Fechar (Esc)</button></div>
    </div>`;
    this.viewer.classList.add('open');
    this.viewer.querySelector('#tr-viewer-close')?.addEventListener('click', () => this.viewer.classList.remove('open'));
  }

  private renderStatus() {
    const el = this.root.querySelector<HTMLDivElement>('#tr-status');
    if (!el) return;
    const l = this.modes.label();
    const color = { valid: '#2e7d32', invalid: '#c62828', seed: '#5e35b1', practice: '#ef6c00', modified: '#00838f' }[l.kind];
    el.style.background = color;
    el.textContent = l.text;
  }

  private wire() {
    const q = <T extends Element>(sel: string) => this.root.querySelector<T>(sel);
    this.root.querySelectorAll<HTMLButtonElement>('.modes button').forEach((b) =>
      b.addEventListener('click', () => { this.modes.setMode(b.dataset.m as Mode); this.render(); }));
    q<HTMLSelectElement>('#tr-chunk')?.addEventListener('change', (e) => this.set('practiceChunk', (e.target as HTMLSelectElement).value));
    this.root.querySelectorAll<HTMLInputElement>('input[name=tr-rep]').forEach((r) =>
      r.addEventListener('change', () => this.set('practiceRepeat', r.value === '1')));
    q<HTMLInputElement>('#tr-fixvar')?.addEventListener('change', (e) => this.set('practiceFixedVariations', (e.target as HTMLInputElement).checked));
    q<HTMLInputElement>('#tr-seed')?.addEventListener('change', (e) => {
      const v = Math.floor(Number((e.target as HTMLInputElement).value));
      if (Number.isFinite(v) && v >= 0) this.set('seed', v >>> 0);
    });
    q<HTMLButtonElement>('#tr-seed-rnd')?.addEventListener('click', () => this.set('seed', (Math.random() * 2 ** 32) >>> 0));
    q<HTMLButtonElement>('#tr-restart')?.addEventListener('click', () => { this.modes.apply(); this.close(); this.quickReset(); });
    q<HTMLSelectElement>('#tr-cap')?.addEventListener('change', (e) => {
      const v = Number((e.target as HTMLSelectElement).value);
      setFpsCap(v);
      this.set('fpsCap', v, false);
    });
    const nat = () => (window as any).thirdrailNative;
    q<HTMLButtonElement>('#tr-lso-toggle')?.addEventListener('click', () => { nat()?.toggleLiveSplitOne?.(); setTimeout(() => this.render(), 300); });
    q<HTMLButtonElement>('#tr-lso-edit')?.addEventListener('click', () => { this.close(); nat()?.editLiveSplitOne?.(); });
    q<HTMLButtonElement>('#tr-lso-compact')?.addEventListener('click', () => nat()?.compactLiveSplitOneLayout?.());
    q<HTMLSelectElement>('#tr-lso-corner')?.addEventListener('change', (e) => nat()?.setLiveSplitOneOverlay?.({ corner: (e.target as HTMLSelectElement).value }));
    q<HTMLSelectElement>('#tr-lso-size')?.addEventListener('change', (e) => nat()?.setLiveSplitOneOverlay?.({ size: (e.target as HTMLSelectElement).value }));
    q<HTMLInputElement>('#tr-lso-opacity')?.addEventListener('change', (e) => nat()?.setLiveSplitOneOverlay?.({ opacity: Number((e.target as HTMLInputElement).value) }));
    q<HTMLSelectElement>('#tr-hudtimer')?.addEventListener('change', (e) => this.set('hudTimer', (e.target as HTMLSelectElement).value as Settings['hudTimer'], false));
    q<HTMLButtonElement>('#tr-update-check')?.addEventListener('click', () => checkForUpdate());
    q<HTMLInputElement>('#tr-pausegame')?.addEventListener('change', (e) => this.set('pauseOnGamePause', (e.target as HTMLInputElement).checked, false));
    q<HTMLInputElement>('#tr-trainrear')?.addEventListener('change', (e) => this.set('trainRearPrecise', (e.target as HTMLInputElement).checked));
    q<HTMLInputElement>('#tr-nocoin')?.addEventListener('change', (e) => this.set('coinEndsRun', (e.target as HTMLInputElement).checked, false));
    q<HTMLInputElement>('#tr-autokill')?.addEventListener('change', (e) => this.set('autokill', (e.target as HTMLInputElement).checked, false));
    q<HTMLInputElement>('#tr-pausedeath')?.addEventListener('change', (e) => this.set('pauseOnDeath', (e.target as HTMLInputElement).checked, false));
    q<HTMLButtonElement>('#tr-runs-refresh')?.addEventListener('click', () => void this.loadRuns());
    q<HTMLButtonElement>('#tr-runs-open')?.addEventListener('click', () => void this.openRun());
    this.root.querySelectorAll<HTMLButtonElement>('[data-bind]').forEach((b) =>
      b.addEventListener('click', () => { this.bindingKey = b.dataset.bind as keyof Settings; this.render(); }));
  }
}
