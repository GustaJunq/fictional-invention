/**
 * ThirdRail — Electron main process.
 *  - Chromium performance flags + uncapped frame rate
 *  - startup screen: resolves the live game version, downloads the official
 *    build into the user's cache (never shipped in the installer), verifies
 *    every file (size + SHA-256), repairs what is missing/modified and runs the
 *    recon when a new game version shows up
 *  - serves the build through the privileged `thirdrail://game/` protocol in an
 *    isolated session where every outgoing http(s) request is blocked
 *  - auto-update from GitHub Releases (installed app only)
 */
import { app, BaseWindow, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session, WebContentsView } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ensureBuild, currentBuild, BuildInfo, FetchLike, repairFiles, reconDir, deobfuscateBuild, DeobSandbox } from '../core/build-cache';
import { createGameServer } from '../core/game-server';
import { readManifest, verifyBuild, writeManifest, VerifyResult } from '../core/integrity';
import { readRecon, reconSummary, runRecon } from '../core/recon';
import { LiveSplitClient, liveSplitTarget } from './livesplit';
import { installRunFiles } from './runs';
import { LiveSplitOnePanel } from './livesplit-one';

const argv = process.argv;
const flag = (name: string) => argv.includes(`--${name}`) || process.env[`THIRDRAIL_${name.toUpperCase().replace(/-/g, '_')}`] === '1';
const arg = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');

// ---------- paths (before anything reads them) ----------
// Separate profile (save data, settings) - used by the validator so tests never touch the real save.
const profileArg = arg('profile');
if (profileArg) app.setPath('userData', path.resolve(profileArg));
// Installed app: the game cache lives in the user's data folder (%APPDATA%\ThirdRail\game-cache).
const cacheArg = arg('cache-dir');
if (cacheArg) process.env.THIRDRAIL_CACHE_DIR = path.resolve(cacheArg);
else if (app.isPackaged && !process.env.THIRDRAIL_CACHE_DIR) process.env.THIRDRAIL_CACHE_DIR = path.join(app.getPath('userData'), 'game-cache');

// ---------- Chromium switches (must be set before 'ready') ----------
const sw = (k: string, v?: string) => app.commandLine.appendSwitch(k, v);
if (!flag('vsync')) {
  sw('disable-frame-rate-limit'); // requestAnimationFrame not tied to 60Hz
  sw('disable-gpu-vsync');
}
sw('ignore-gpu-blocklist');
sw('enable-gpu-rasterization');
sw('enable-zero-copy');
sw('disable-renderer-backgrounding');
sw('disable-background-timer-throttling');
sw('disable-backgrounding-occluded-windows');
sw('force_high_performance_gpu');
sw('autoplay-policy', 'no-user-gesture-required');
// Headless CI / machines without GPU: allow software WebGL (opt-in only).
if (flag('software-gl')) { sw('use-angle', 'swiftshader'); sw('enable-unsafe-swiftshader'); sw('disable-gpu-watchdog'); }

protocol.registerSchemesAsPrivileged([{
  scheme: 'thirdrail',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

const GAME_PARTITION = 'persist:thirdrail';
const statePath = () => path.join(app.getPath('userData'), 'thirdrail-state.json');
interface LsoConfig { visible: boolean; corner: 'tl' | 'tr' | 'bl' | 'br'; size: 'S' | 'M' | 'L'; opacity: number }
function readState(): { lastGameVersion?: string; livesplitOne?: Partial<LsoConfig>; lsoCompactLayout?: string } {
  try { return JSON.parse(fs.readFileSync(statePath(), 'utf8')); } catch { return {}; }
}
function writeState(s: object) {
  fs.mkdirSync(path.dirname(statePath()), { recursive: true });
  fs.writeFileSync(statePath(), JSON.stringify(s, null, 2));
}

/** Downloads use Chromium's network stack (system proxy, OS certificates), like a browser. */
const netFetch: FetchLike = (url, init) => net.fetch(url, { headers: init?.headers, signal: init?.signal }) as any;

/**
 * Sandbox for the deobfuscator: the obfuscator's decoder runs in a hidden
 * Chromium renderer with sandbox on, no Node, no preload and no network.
 */
let sandboxWin: BrowserWindow | null = null;
const deobSandbox: DeobSandbox = async (code) => {
  if (!sandboxWin || sandboxWin.isDestroyed()) {
    const ses = session.fromPartition('thirdrail-deob-sandbox'); // in-memory
    ses.webRequest.onBeforeRequest((_d, cb) => cb({ cancel: true }));
    sandboxWin = new BrowserWindow({ show: false, webPreferences: { partition: 'thirdrail-deob-sandbox', sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await sandboxWin.loadURL('about:blank');
  }
  const w = sandboxWin;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      w.webContents.executeJavaScript(code, false),
      new Promise((_r, rej) => { timer = setTimeout(() => { w.destroy(); rej(new Error('deobfuscator sandbox timeout')); }, 10000); }),
    ]);
  } finally { clearTimeout(timer); }
};

interface StartupResult {
  build: BuildInfo;
  integrity: { ok: boolean; repaired: string[]; problems: string[]; codeHash: string; buildHash: string };
  recon: ReturnType<typeof reconSummary> | null;
  newGameVersion: boolean;
}

type Progress = { step: string; state?: string; title?: string; detail?: string; ratio?: number | null; error?: string };

async function startup(send: (p: Progress) => void): Promise<StartupResult> {
  const versionId = arg('version-id') || process.env.THIRDRAIL_VERSION;
  let build: BuildInfo;
  // 1-2. version + download (skipped offline: last cached build)
  if (flag('offline')) {
    const cur = currentBuild();
    if (!cur) throw new Error('Modo offline, mas ainda não há jogo baixado. Conecte-se à internet e tente de novo.');
    build = cur;
  } else {
    send({ step: 'version', title: 'Consultando a versão atual do jogo…', ratio: null });
    build = await ensureBuild({
      versionId,
      fetchImpl: netFetch,
      sandbox: deobSandbox,
      onProgress: (p) => {
        if (p.phase === 'verifying') {
          send({ step: 'verify', title: 'Verificando os arquivos baixados…', detail: p.total ? `${p.done}/${p.total} arquivos` : '', ratio: p.total ? p.done / p.total : null });
        } else if (p.phase === 'assets') {
          send({ step: 'download', title: 'Baixando o jogo da fonte oficial…', detail: `${p.done}/${p.total} arquivos · ${(p.bytes / 1e6).toFixed(1)} MB`, ratio: p.total ? p.done / p.total : null });
        } else if (p.phase !== 'resolving version') {
          send({ step: 'download', title: 'Baixando o jogo da fonte oficial…', detail: `preparando: ${p.phase}`, ratio: null });
        }
      },
    });
  }

  // 3. verification (+ repair from the official source)
  send({ step: 'verify', title: 'Verificando os arquivos…', ratio: 0 });
  if (!readManifest(build)) await writeManifest(build, (d, t) => send({ step: 'verify', detail: `${d}/${t} arquivos`, ratio: d / t }));
  let v: VerifyResult = await verifyBuild(build, (d, t) => send({ step: 'verify', detail: `${d}/${t} arquivos`, ratio: d / t }));
  let repaired: string[] = [];
  if (!v.ok && v.manifest) {
    const bad = [...v.missing, ...v.sizeMismatch, ...v.modified];
    send({ step: 'verify', title: `Reparando ${bad.length} arquivo(s) a partir da fonte oficial…`, ratio: null });
    const failed = flag('offline') ? bad : await repairFiles(build, bad, netFetch);
    repaired = bad.filter((b) => !failed.includes(b));
    v = await verifyBuild(build);
  }
  const problems = [...v.missing.map((f) => `faltando: ${f}`), ...v.sizeMismatch.map((f) => `tamanho: ${f}`), ...v.modified.map((f) => `modificado: ${f}`)];
  const m = readManifest(build);

  // 4. recon when the game version changed (or was never checked)
  const state = readState();
  const newGameVersion = !!state.lastGameVersion && state.lastGameVersion !== build.versionId;
  let recon = readRecon(build.versionId);
  if (!recon || state.lastGameVersion !== build.versionId) {
    send({ step: 'recon', title: newGameVersion ? 'Versão nova do jogo: conferindo os pontos de integração…' : 'Conferindo os pontos de integração…', ratio: null });
    try {
      await deobfuscateBuild(build, deobSandbox); // no-op for files already done
      recon = runRecon(build);
    } catch (e) { console.warn('[recon] failed', e); }
    sandboxWin?.destroy();
  }
  writeState({ ...state, lastGameVersion: build.versionId });
  send({ step: 'ready', title: 'Pronto', ratio: 1 });
  return {
    build,
    integrity: { ok: v.ok, repaired, problems, codeHash: v.codeHash, buildHash: m?.buildHash ?? '' },
    recon: recon ? reconSummary(recon) : null,
    newGameVersion,
  };
}

/**
 * Updater state: readable from the main process (diagnostics / tests) and pushed to the game page
 * (F1 menu line + toasts), so a failing update is never silent.
 */
interface UpdateState { phase: string; detail: string; current: string; version?: string; percent?: number }
const updateState: UpdateState = { phase: 'not-started', detail: '', current: app.getVersion() };
(globalThis as any).__thirdrailUpdate = updateState;
let updateSink: ((s: UpdateState) => void) | null = null;
let updateCheck: (() => void) | null = null;
const setUpdate = (phase: string, detail = '', extra: Partial<UpdateState> = {}) => {
  Object.assign(updateState, { phase, detail, percent: undefined }, extra);
  updateSink?.({ ...updateState });
};

function setupAutoUpdate(win: BaseWindow) {
  if (!app.isPackaged || flag('no-update')) { setUpdate('disabled'); console.log('[update] disabled (dev build or --no-update)'); return; }
  // require (not import()): electron-updater is CommonJS and exposes autoUpdater
  // through a getter that Node's ESM/CJS interop does not see.
  let autoUpdater: import('electron-updater').AppUpdater;
  try {
    autoUpdater = (require('electron-updater') as typeof import('electron-updater')).autoUpdater;
  } catch (e) { setUpdate('unavailable', String(e)); console.log('[update] unavailable', e); return; }
  const tag = (m: unknown) => `[update] ${typeof m === 'string' ? m : JSON.stringify(m)}`;
  autoUpdater.logger = {
    info: (m: unknown) => console.log(tag(m)), warn: (m: unknown) => console.log(tag(m)),
    error: (m: unknown) => console.log(tag(m)), debug: () => {},
  };
  autoUpdater.autoDownload = true;
  let downloaded = false;
  autoUpdater.on('checking-for-update', () => setUpdate('checking'));
  autoUpdater.on('error', (e) => { setUpdate('error', String(e?.message ?? e).split('\n')[0].slice(0, 300)); console.log('[update] error', e?.message ?? e); });
  autoUpdater.on('update-not-available', (i) => { setUpdate('up-to-date', '', { version: i?.version }); console.log('[update] up to date', i?.version ?? ''); });
  autoUpdater.on('update-available', (i) => { setUpdate('downloading', '', { version: i.version, percent: 0 }); console.log('[update] available', i.version); });
  autoUpdater.on('download-progress', (p) => setUpdate('downloading', '', { percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', async (i) => {
    downloaded = true;
    setUpdate('downloaded', '', { version: i.version });
    const r = await dialog.showMessageBox(win, {
      type: 'info', buttons: ['Reiniciar agora', 'Depois'], defaultId: 0, cancelId: 1,
      title: 'ThirdRail', message: `ThirdRail ${i.version} foi baixado.`, detail: 'A atualização será instalada ao reiniciar (ou quando você fechar o ThirdRail).',
    });
    if (r.response === 0) autoUpdater.quitAndInstall();
  });
  updateCheck = () => {
    if (downloaded) { autoUpdater.quitAndInstall(); return; }
    if (updateState.phase === 'checking' || updateState.phase === 'downloading') return;
    setUpdate('checking');
    console.log(`[update] checking GitHub Releases (current ${app.getVersion()})`);
    autoUpdater.checkForUpdates()
      .then((r) => { if (!r) { setUpdate('inactive', 'updater inactive on this platform/package'); console.log('[update] no check performed (updater inactive on this platform/package)'); } })
      .catch((e) => { setUpdate('error', String(e?.message ?? e).split('\n')[0].slice(0, 300)); console.log('[update] check failed', e?.message ?? e); });
  };
  updateCheck();
  // long sessions: look again every 2 hours
  setInterval(() => { if (!downloaded) updateCheck?.(); }, 2 * 3600 * 1000).unref?.();
}

async function main() {
  await app.whenReady();
  Menu.setApplicationMenu(null);
  // Test environments behind an HTTPS proxy (the installed app just uses the system proxy).
  if (process.env.HTTPS_PROXY && !app.isPackaged) await session.defaultSession.setProxy({ proxyRules: process.env.HTTPS_PROXY });

  const size = arg('window')?.split('x').map(Number);
  const gameSes = session.fromPartition(GAME_PARTITION);
  // Window = the game (left) + LiveSplit One (right panel). A BaseWindow with two views:
  // a BrowserWindow's own page always fills the window, so it could not make room for the panel.
  const win = new BaseWindow({
    width: size?.[0] || 1280, height: size?.[1] || 800, backgroundColor: '#0b111b', title: 'ThirdRail',
    icon: path.join(__dirname, '..', '..', 'resources', 'icon.png'),
    autoHideMenuBar: true, show: true,
  });
  const gameView = new WebContentsView({
    webPreferences: {
      partition: GAME_PARTITION,
      contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  gameView.setBackgroundColor('#0b111b');
  win.contentView.addChildView(gameView);
  const game = gameView.webContents;

  // ---------- LiveSplit One overlay ----------
  // The game always uses the whole window; LiveSplit One sits on top of it in a corner (overlay),
  // or centred and large while its splits / layout are being edited (F4).
  // Timer-shaped boxes: the compact layout's Timer is as tall as the box.
  const SIZES = { S: [220, 80], M: [300, 110], L: [400, 150] } as const;
  const MARGIN = 12;
  const lso = flag('no-livesplit-one') || arg('livesplit-one') === 'off' ? null : new LiveSplitOnePanel();
  const lsoCfg: LsoConfig = { visible: true, corner: 'br', size: 'M', opacity: 1, ...(readState().livesplitOne ?? {}) };
  let editing = false;
  const saveLsoCfg = () => writeState({ ...readState(), livesplitOne: lsoCfg });
  const layout = () => {
    const [w, h] = win.getContentSize();
    gameView.setBounds({ x: 0, y: 0, width: w, height: h });
    if (!lso) return;
    if (editing) {
      const ew = Math.min(900, w - 80), eh = Math.min(720, h - 60);
      lso.view.setBounds({ x: Math.round((w - ew) / 2), y: Math.round((h - eh) / 2), width: ew, height: eh });
    } else {
      const [ow, oh] = SIZES[lsoCfg.size] ?? SIZES.M;
      const x = lsoCfg.corner.endsWith('l') ? MARGIN : w - ow - MARGIN;
      const y = lsoCfg.corner.startsWith('t') ? MARGIN : h - oh - MARGIN;
      lso.view.setBounds({ x, y, width: ow, height: oh });
    }
  };
  const applyLso = () => {
    if (!lso) return;
    layout();
    void lso.setMode(editing ? 'edit' : lsoCfg.visible ? 'overlay' : 'hidden', lsoCfg.opacity);
    pushStatus();
  };
  if (lso) {
    lso.layoutPolicy = {
      applied: () => !!readState().lsoCompactLayout,
      lastJson: () => readState().lsoCompactLayout ?? null,
      markApplied: (json) => writeState({ ...readState(), lsoCompactLayout: json }),
      height: () => (SIZES[lsoCfg.size] ?? SIZES.M)[1],
    };
    win.contentView.addChildView(lso.view); // added after the game view = drawn on top
    app.on('before-quit', () => lso.stop());
  }
  layout();
  win.on('resize', layout);
  const togglePanel = () => {
    if (!lso) return;
    if (editing) editing = false; else lsoCfg.visible = !lsoCfg.visible;
    saveLsoCfg();
    applyLso();
  };
  const toggleEdit = () => {
    if (!lso) return;
    editing = !editing;
    if (editing) lso.view.webContents.focus(); else game.focus();
    applyLso();
  };

  // ---------- LiveSplit: desktop (TCP server component) and/or LiveSplit One ----------
  const lsTarget = liveSplitTarget(argv);
  const livesplit = lsTarget ? new LiveSplitClient(lsTarget.host, lsTarget.port) : null;
  let lsStatus: [string, string] = livesplit ? ['disconnected', `${lsTarget!.host}:${lsTarget!.port}`] : ['disabled', ''];
  const lsoState = () => ({
    status: lso ? lso.status : 'disabled', detail: lso ? lso.url() : '',
    panelVisible: !!lso && (editing || lsoCfg.visible), editing, ...lsoCfg,
  });
  const pushStatus = () => { if (!game.isDestroyed()) game.send('thirdrail:livesplit-status', lsStatus[0], lsStatus[1], lsoState()); };
  if (livesplit) {
    livesplit.onStatus = (s, d) => { lsStatus = [s, d]; pushStatus(); };
    livesplit.start();
    app.on('before-quit', () => livesplit.stop());
  }
  if (lso) lso.onStatus = () => pushStatus();
  ipcMain.on('thirdrail:livesplit', (e, cmd: unknown) => {
    if (e.sender !== game || typeof cmd !== 'string') return;
    livesplit?.send(cmd);
    lso?.send(cmd);
  });
  ipcMain.on('thirdrail:livesplit-status?', (e) => { if (e.sender === game) pushStatus(); });
  ipcMain.on('thirdrail:toggle-livesplit-one', (e) => { if (e.sender === game) togglePanel(); });
  ipcMain.on('thirdrail:edit-livesplit-one', (e) => { if (e.sender === game) toggleEdit(); });
  ipcMain.on('thirdrail:lso-compact-layout', (e) => { if (e.sender === game) void lso?.refreshCompactLayout(true); });
  ipcMain.on('thirdrail:lso-config', (e, patch: Partial<LsoConfig>) => {
    if (e.sender !== game || !patch || typeof patch !== 'object') return;
    if (patch.corner && ['tl', 'tr', 'bl', 'br'].includes(patch.corner)) lsoCfg.corner = patch.corner;
    const sizeChanged = !!patch.size && patch.size !== lsoCfg.size && ['S', 'M', 'L'].includes(patch.size);
    if (patch.size && ['S', 'M', 'L'].includes(patch.size)) lsoCfg.size = patch.size;
    if (sizeChanged) void lso?.refreshCompactLayout(); // timer height follows the box (only while the layout is ThirdRail's)
    if (typeof patch.opacity === 'number' && patch.opacity >= 0.2 && patch.opacity <= 1) lsoCfg.opacity = patch.opacity;
    saveLsoCfg();
    applyLso();
  });

  // ---------- startup screen ----------
  let result: StartupResult | null = null;
  const fpsCapArg = Number(arg('fps-cap') ?? 0);
  updateSink = (st) => { if (!game.isDestroyed()) game.send('thirdrail:update', st); };
  ipcMain.handle('thirdrail:update-state', () => ({ ...updateState }));
  ipcMain.on('thirdrail:update-check', (e) => { if (e.sender === game) updateCheck?.(); });
  ipcMain.on('thirdrail:launch-options', (e) => {
    e.returnValue = {
      fpsCap: Number.isFinite(fpsCapArg) ? fpsCapArg : 0,
      testMode: flag('test-mode'),
      client: { name: 'ThirdRail', version: app.getVersion() },
      game: result ? { versionId: result.build.versionId, codeHash: result.integrity.codeHash, buildHash: result.integrity.buildHash } : null,
      integrity: result?.integrity ?? null,
      recon: result?.recon ?? null,
      newGameVersion: result?.newGameVersion ?? false,
    };
  });
  let lastProgress: Progress = { step: 'version', title: 'Preparando…' };
  const send = (p: Progress) => {
    lastProgress = { ...lastProgress, ...p };
    if (!game.isDestroyed()) game.send('thirdrail:firstrun', lastProgress);
  };
  ipcMain.on('thirdrail:firstrun-ready', () => send({ step: lastProgress.step }));
  installRunFiles(game, win, () => result);

  // Block everything from the game session that is not the local build (ads, analytics, beacons, portal).
  const blocked = new Set<string>();
  gameSes.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url;
    if (/^(thirdrail|data|blob|devtools|chrome-extension|file):/.test(u)) return cb({});
    const host = (() => { try { return new URL(u).host; } catch { return u; } })();
    if (!blocked.has(host)) { blocked.add(host); console.log('[block]', host); }
    cb({ cancel: true });
  });
  gameSes.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  game.setWindowOpenHandler(() => ({ action: 'deny' }));
  game.on('will-navigate', (e, url) => { if (!/^(thirdrail|file):/.test(url)) e.preventDefault(); });
  // Window keys work from both views (game and LiveSplit One panel).
  const keys = (wc: Electron.WebContents) => wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    if (input.key === 'F3') { togglePanel(); e.preventDefault(); }
    if (input.key === 'F4') { toggleEdit(); e.preventDefault(); }
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) { wc.toggleDevTools(); e.preventDefault(); }
  });
  keys(game);
  game.on('console-message', (details) => {
    const d = details as unknown as { message?: string; level?: string };
    if (flag('verbose') || (d.message ?? '').startsWith('[thirdrail]')) console.log(`[page:${d.level ?? ''}]`, d.message);
  });
  if (lso) {
    keys(lso.view.webContents);
    void lso.start({ proxy: process.env.HTTPS_PROXY && !app.isPackaged ? process.env.HTTPS_PROXY : undefined }).then(applyLso);
  }
  // Tests / diagnostics: reach the panel from the main process.
  (globalThis as any).__thirdrailLso = lso;

  await game.loadFile(path.join(__dirname, '..', 'ui', 'firstrun.html'));
  setupAutoUpdate(win);

  const run = async () => {
    try {
      result = await startup(send);
    } catch (e) {
      console.error(e);
      send({ step: lastProgress.step, state: 'fail', error: `Não foi possível preparar o jogo:\n${(e as Error)?.message ?? e}` });
      return;
    }
    const server = createGameServer({ build: result.build, distDir: path.resolve(__dirname, '..'), fetchImpl: netFetch });
    if (!gameSes.protocol.isProtocolHandled('thirdrail')) {
      gameSes.protocol.handle('thirdrail', async (req) => {
        const r = await server.handle(new URL(req.url).pathname);
        return new Response(r.body as BodyInit, { status: r.status, headers: r.headers });
      });
    }
    await game.loadURL('thirdrail://game/index.html');
    win.setTitle(`ThirdRail ${app.getVersion()} — jogo ${result.build.versionId.slice(0, 8)}`);
  };
  ipcMain.on('thirdrail:firstrun-retry', () => { void run(); });
  await run();
}

app.on('window-all-closed', () => app.quit());
main().catch((e) => { console.error(e); app.exit(1); });
