/**
 * LiveSplit One inside ThirdRail.
 *
 * - The official web app (https://one.livesplit.org) runs in a side panel
 *   (WebContentsView) with its own session, separate from the game's.
 * - ThirdRail hosts a local WebSocket server; LiveSplit One's "Connect to
 *   Server" connects to it and then obeys JSON commands
 *   ({"command":"start"|"pause"|"resume"|"reset",...}) and reports events
 *   ({"event":"Started"|...}). Protocol verified against the live app.
 * - LiveSplit One does not reconnect on its own and has no URL parameter for
 *   the server, so after each load ThirdRail drives its own dialog
 *   (Settings -> Server Connection -> Connect -> URL -> Connect -> OK). While its
 *   Settings screen is open LiveSplit One locks the timer and answers "Busy", so
 *   the script always closes it with "OK" (which also saves the URL). If that ever
 *   fails (UI changed), the panel stays usable and connecting by hand works:
 *   the address is fixed (ws://127.0.0.1:16836) and LiveSplit One remembers it.
 */
import { session, WebContentsView } from 'electron';
import { WebSocketServer, WebSocket } from 'ws';

export const LSO_URL = 'https://one.livesplit.org/';
export const LSO_PARTITION = 'persist:thirdrail-livesplit-one';
export const LSO_DEFAULT_PORT = 16836;

/** Overlay mode: only LiveSplit One's timer layout, transparent page, none of its own UI. */
const OVERLAY_CSS = `
html, body, body > div, body > div > div, .is-mobile { background: transparent !important; }
button, .Toastify { display: none !important; }
body > div > div > div > div:first-child { display: none !important; }
`;

export type LsoMode = 'overlay' | 'edit' | 'hidden';

/**
 * ThirdRail's compact layout: a single Timer component whose height matches
 * the overlay, so the digits fill the box. Written into LiveSplit One's own
 * storage (IndexedDB "LiveSplit" / store "settings" / key "layout"), which it
 * reads on load.
 */
export function compactLayout(height: number) {
  return { components: [{ Timer: { height } }], general: {} };
}

/** Remembers whether / which compact layout ThirdRail wrote (kept by the main process). */
export interface LayoutPolicy {
  applied(): boolean;
  lastJson(): string | null;
  markApplied(json: string): void;
  height(): number;
}

const IDB = (body: string) => `new Promise((res) => {
  const r = indexedDB.open('LiveSplit', 2);
  r.onerror = () => res({ error: String(r.error) });
  r.onupgradeneeded = () => { try { r.transaction.abort(); } catch {} res({ notReady: true }); };
  r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('settings')) { db.close(); return res({ notReady: true }); } ${body} };
})`;

export type LsoStatus = 'disabled' | 'loading' | 'connecting' | 'connected' | 'disconnected' | 'offline' | 'manual';

/** ThirdRail's LiveSplit commands -> LiveSplit One server protocol. */
const TRANSLATE: Record<string, object> = {
  starttimer: { command: 'start' },
  start: { command: 'start' },
  split: { command: 'split' },
  startorsplit: { command: 'splitOrStart' },
  pause: { command: 'pause' },
  resume: { command: 'resume' },
  // saveAttempt: never block on LiveSplit One's "save this attempt?" question during a run reset
  reset: { command: 'reset', saveAttempt: true },
  unsplit: { command: 'undoSplit' },
  skipsplit: { command: 'skipSplit' },
};

/**
 * Drives LiveSplit One's own UI to connect to `url`. Runs inside the panel page.
 * Kept as a string: executed with webContents.executeJavaScript.
 */
const connectScript = (url: string) => `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const btn = (re) => [...document.querySelectorAll('button')].filter((b) => re.test(b.textContent.trim()));
  const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(150); } return null; };
  const settings = await until(() => btn(/^Settings$/)[0]);
  if (!settings) return 'no-settings';
  settings.click();
  // ThirdRail drives the timer: LiveSplit One's own control buttons only take room in the overlay.
  await until(() => [...document.querySelectorAll('tr')].length > 3);
  const ctl = [...document.querySelectorAll('tr')].find((r) => /Show Control Buttons/.test(r.innerText));
  const box = ctl && ctl.querySelector('input[type=checkbox]');
  if (box && box.checked) box.click();
  const row = await until(() => [...document.querySelectorAll('tr')].find((r) => /Server Connection/.test(r.innerText)));
  if (!row) return 'no-server-row';
  const connectBtn = [...row.querySelectorAll('button')].find((b) => /^Connect$/.test(b.textContent.trim()));
  // Settings stays open = timer locked ("Busy"): always leave with OK (it also saves the server URL).
  const leave = async () => { await sleep(300); (btn(/^OK$/)[0] || btn(/^Back$/)[0])?.click(); };
  if (!connectBtn) { await leave(); return 'already-connected'; }
  connectBtn.click();
  const input = await until(() => [...document.querySelectorAll('input')].filter((i) => !i.type || i.type === 'text').pop());
  if (!input) return 'no-input';
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(url)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(100);
  const confirm = btn(/^Connect$/).pop();
  if (!confirm) return 'no-confirm';
  confirm.click();
  await sleep(500);
  await leave();
  return 'ok';
})()`;

export class LiveSplitOnePanel {
  readonly view: WebContentsView;
  status: LsoStatus = 'loading';
  port = 0;
  private wss: WebSocketServer | null = null;
  private sock: WebSocket | null = null;
  private connectTimer: NodeJS.Timeout | null = null;
  private lastEvents: string[] = [];
  private cssKey: string | null = null;
  mode: LsoMode = 'overlay';
  private opacity = 1;
  onStatus: (s: LsoStatus, detail: string) => void = () => {};
  /** Compact layout policy (first run only, follows the overlay size while it is still ours). */
  layoutPolicy: LayoutPolicy | null = null;
  private forceCompact = false;
  /** Every message LiveSplit One sent (events + answers), newest last (diagnostics / tests). */
  readonly received: string[] = [];

  constructor(private log: (...a: unknown[]) => void = console.log) {
    this.view = new WebContentsView({
      webPreferences: { partition: LSO_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    this.view.setBackgroundColor('#00000000');
  }

  /** Overlay: timer only, transparent around it. Edit: the whole LiveSplit One app (splits, layout, settings). */
  async setMode(mode: LsoMode, opacity = this.opacity) {
    this.mode = mode;
    this.opacity = opacity;
    this.view.setVisible(mode !== 'hidden');
    this.view.setBackgroundColor(mode === 'edit' ? '#0b111b' : '#00000000');
    await this.applyCss();
  }

  private async applyCss() {
    const wc = this.view.webContents;
    if (wc.isDestroyed() || !wc.getURL().startsWith(LSO_URL)) return;
    if (this.cssKey) { await wc.removeInsertedCSS(this.cssKey).catch(() => {}); this.cssKey = null; }
    if (this.mode === 'overlay') {
      this.cssKey = await wc.insertCSS(`${OVERLAY_CSS}\nhtml { opacity: ${Math.max(0.2, Math.min(1, this.opacity))} !important; }`).catch(() => null);
    }
  }

  private setStatus(s: LsoStatus, detail = '') {
    this.status = s;
    this.onStatus(s, detail || this.url());
  }

  url() { return `ws://127.0.0.1:${this.port}`; }

  async start(opts: { proxy?: string } = {}) {
    const ses = session.fromPartition(LSO_PARTITION);
    if (opts.proxy) await ses.setProxy({ proxyRules: opts.proxy });
    ses.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'clipboard-sanitized-write'));
    this.view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.view.webContents.on('will-navigate', (e, u) => { if (!u.startsWith(LSO_URL)) e.preventDefault(); });
    // LiveSplit One asks "leave with unsaved changes?" on unload. The only unloads here are ThirdRail's own
    // reloads (new layout) and app exit; splits are saved by LSO itself, so never block on that prompt.
    this.view.webContents.on('will-prevent-unload', (e) => e.preventDefault());

    this.port = await this.listen(LSO_DEFAULT_PORT).catch(() => this.listen(0));
    this.log(`[livesplit-one] server on ${this.url()}`);

    this.view.webContents.on('did-finish-load', async () => {
      this.cssKey = null;
      void this.applyCss();
      if (await this.maybeWriteCompactLayout()) return; // the page reloads with it; connect after that
      this.scheduleConnect(1500);
    });
    this.view.webContents.on('did-fail-load', (_e, code, desc, u) => {
      if (u.startsWith(LSO_URL)) { this.setStatus('offline', `${desc} (${code})`); void this.showOffline(); }
    });
    this.setStatus('loading');
    void this.view.webContents.loadURL(LSO_URL);
  }

  private listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({ host: '127.0.0.1', port });
      wss.once('error', reject);
      wss.once('listening', () => {
        this.wss = wss;
        wss.on('connection', (s) => this.onConnection(s));
        resolve((wss.address() as { port: number }).port);
      });
    });
  }

  private onConnection(s: WebSocket) {
    this.sock?.close();
    this.sock = s;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.log('[livesplit-one] connected');
    this.setStatus('connected');
    // On a fresh profile LiveSplit One creates its storage only when settings are first saved (the auto-connect's
    // OK), so the first-run compact layout can only be written now. It reloads the page; the connection comes back.
    if (this.layoutPolicy && !this.layoutPolicy.applied()) setTimeout(() => { void this.maybeWriteCompactLayout(); }, 800);
    s.on('message', (d) => {
      const m = String(d);
      this.received.push(m);
      if (this.received.length > 200) this.received.shift();
      if (m.startsWith('{"event"')) { this.lastEvents.push(m); if (this.lastEvents.length > 20) this.lastEvents.shift(); }
    });
    s.on('close', () => {
      if (this.sock === s) { this.sock = null; this.setStatus('disconnected'); this.scheduleConnect(2000); }
    });
  }

  /** (Re)connects LiveSplit One to our server by driving its own dialog. */
  private scheduleConnect(delay: number) {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(async () => {
      if (this.sock || this.view.webContents.isDestroyed()) return;
      this.setStatus('connecting');
      let r = 'error';
      const wasOverlay = this.mode === 'overlay';
      if (wasOverlay && this.cssKey) { await this.view.webContents.removeInsertedCSS(this.cssKey).catch(() => {}); this.cssKey = null; }
      r = (await this.js<string>(connectScript(this.url()), 20000)) ?? 'timeout';
      if (wasOverlay) await this.applyCss();
      this.log(`[livesplit-one] auto-connect: ${r}`);
      // give the socket a moment; if it did not arrive, tell the user how to connect by hand
      setTimeout(() => { if (!this.sock) this.setStatus('manual', `Settings → Server Connection → Connect → ${this.url()}`); }, 3000);
    }, delay);
  }

  /**
   * Writes the compact layout when: asked by the user (button), never done before (first run), or the
   * stored layout is still the one ThirdRail wrote and the overlay size changed. Never touches a layout
   * the user edited. Returns true when the page is being reloaded to pick it up.
   */
  private async maybeWriteCompactLayout(): Promise<boolean> {
    const pol = this.layoutPolicy;
    const wc = this.view.webContents;
    if (!pol || wc.isDestroyed() || !wc.getURL().startsWith(LSO_URL)) return false;
    const want = JSON.stringify(compactLayout(pol.height()));
    let stored: string | null = null;
    try {
      const r = await this.js(IDB(`const g = db.transaction('settings').objectStore('settings').get('layout'); g.onsuccess = () => { res({ layout: g.result === undefined ? null : JSON.stringify(g.result) }); db.close(); };`));
      if (!r || r.notReady || r.error) return false; // storage not created yet / page busy: tried again later
      stored = r.layout;
    } catch { return false; }
    const ours = stored !== null && stored === pol.lastJson();
    const write = this.forceCompact || !pol.applied() || (ours && stored !== want);
    if (!write || stored === want) { this.forceCompact = false; return false; }
    this.forceCompact = false;
    try {
      const r = await this.js(IDB(`const tx = db.transaction('settings', 'readwrite'); tx.objectStore('settings').put(${want}, 'layout'); tx.oncomplete = () => { res({ ok: true }); db.close(); }; tx.onerror = () => res({ error: String(tx.error) });`));
      if (!r?.ok) { this.log('[livesplit-one] compact layout not written', r); return false; }
    } catch (e) { this.log('[livesplit-one] compact layout failed', e); return false; }
    pol.markApplied(want);
    this.log(`[livesplit-one] compact layout written (timer height ${pol.height()}), reloading`);
    this.sock?.close();
    // keep LSO's "unsaved changes" beforeunload prompt out of our own reload (capture listeners run first)
    await this.js(`window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true); window.onbeforeunload = null; 1`, 1000);
    wc.reload();
    return true;
  }

  /** Re-applies the compact layout now (F1 button), or follows a size change while it is ours. */
  async refreshCompactLayout(force = false) {
    if (force) this.forceCompact = true;
    await this.maybeWriteCompactLayout();
  }

  /** executeJavaScript that can never hang (a page that is reloading may never answer). */
  private js<T = any>(code: string, ms = 5000): Promise<T | undefined> {
    const wc = this.view.webContents;
    if (wc.isDestroyed()) return Promise.resolve(undefined);
    return Promise.race([
      wc.executeJavaScript(code, true).catch(() => undefined),
      new Promise<undefined>((r) => setTimeout(() => r(undefined), ms)),
    ]);
  }

  private async showOffline() {
    const html = `<body style="margin:0;background:#0b111b;color:#cfd8dc;font:13px system-ui;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center;padding:16px">
      <div><b>LiveSplit One indisponível</b><br><br>Sem conexão com one.livesplit.org.<br>O LiveSplit de desktop continua funcionando.<br><br>
      <a href="#" onclick="location.href='${LSO_URL}';return false" style="color:#ffb300">Tentar de novo</a></div></body>`;
    await this.view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
  }

  /** Sends a ThirdRail LiveSplit command (starttimer, pause, resume, reset, ...). */
  send(cmd: string): boolean {
    const msg = TRANSLATE[cmd];
    if (!msg || !this.sock || this.sock.readyState !== WebSocket.OPEN) return false;
    this.sock.send(JSON.stringify(msg));
    this.log(`[livesplit-one] -> ${JSON.stringify(msg)}`);
    return true;
  }

  /** Raw protocol request (tests / diagnostics). */
  sendRaw(obj: object) { if (this.sock?.readyState === WebSocket.OPEN) this.sock.send(JSON.stringify(obj)); }

  stop() {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.sock?.close();
    this.wss?.close();
  }
}
