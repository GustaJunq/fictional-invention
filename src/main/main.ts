/**
 * Electron main process.
 *  - Chromium performance flags + uncapped frame rate
 *  - downloads the official build into ./cache on first run (progress window)
 *  - serves it through the privileged `thirdrail://game/` protocol
 *  - blocks every outgoing http(s) request from the page (no ads, analytics,
 *    portal scripts, beacons); only the cached build + client script load
 */
import { app, BrowserWindow, ipcMain, Menu, protocol, session } from 'electron';
import * as path from 'node:path';
import { ensureBuild, currentBuild, BuildInfo } from '../core/build-cache';
import { createGameServer } from '../core/game-server';
import { LiveSplitClient, liveSplitTarget } from './livesplit';

const argv = process.argv;
const flag = (name: string) => argv.includes(`--${name}`) || process.env[`THIRDRAIL_${name.toUpperCase().replace(/-/g, '_')}`] === '1';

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

// Separate profile (save data, settings) - used by the validator so tests never touch the real save.
const profileArg = argv.find((a) => a.startsWith('--profile='))?.split('=').slice(1).join('=');
if (profileArg) app.setPath('userData', path.resolve(profileArg));

protocol.registerSchemesAsPrivileged([{
  scheme: 'thirdrail',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

const LOADING_HTML = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><body style="margin:0;background:#0b316b;color:#fff;font:16px system-ui;display:flex;align-items:center;justify-content:center;height:100vh">
<div style="text-align:center"><h2>ThirdRail</h2><div id=s>Preparando build...</div></div></body></html>`)}`;

async function prepareBuild(win: BrowserWindow): Promise<BuildInfo> {
  const status = (t: string) => win.webContents.executeJavaScript(`document.getElementById('s').textContent=${JSON.stringify(t)}`).catch(() => {});
  const versionId = argv.find((a) => a.startsWith('--version-id='))?.split('=')[1] || process.env.THIRDRAIL_VERSION;
  if (flag('offline')) {
    const cur = currentBuild();
    if (!cur) throw new Error('--offline mas não há build em ./cache');
    return cur;
  }
  return ensureBuild({
    versionId,
    onProgress: (p) => status(p.total ? `Baixando build oficial: ${p.done}/${p.total} arquivos (${(p.bytes / 1e6).toFixed(1)} MB)` : `Baixando: ${p.phase}...`),
  });
}

async function main() {
  await app.whenReady();
  Menu.setApplicationMenu(null);

  const sizeArg = argv.find((a) => a.startsWith('--window='))?.split('=')[1]?.split('x').map(Number);
  const win = new BrowserWindow({
    width: sizeArg?.[0] || 1280, height: sizeArg?.[1] || 800, backgroundColor: '#0b316b', title: 'ThirdRail',
    autoHideMenuBar: true, show: true,
    webPreferences: {
      contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  // ---------- LiveSplit (TCP server component) ----------
  const lsTarget = liveSplitTarget(argv);
  const livesplit = lsTarget ? new LiveSplitClient(lsTarget.host, lsTarget.port) : null;
  let lsStatus: [string, string] = livesplit ? ['disconnected', `${lsTarget!.host}:${lsTarget!.port}`] : ['disabled', ''];
  const pushStatus = () => { if (!win.isDestroyed()) win.webContents.send('thirdrail:livesplit-status', ...lsStatus); };
  if (livesplit) {
    livesplit.onStatus = (s, d) => { lsStatus = [s, d]; pushStatus(); };
    livesplit.start();
    app.on('before-quit', () => livesplit.stop());
  }
  ipcMain.on('thirdrail:livesplit', (e, cmd: unknown) => {
    if (e.sender !== win.webContents || typeof cmd !== 'string') return;
    livesplit?.send(cmd);
  });
  const fpsCapArg = Number(argv.find((a) => a.startsWith('--fps-cap='))?.split('=')[1] ?? 0);
  ipcMain.on('thirdrail:launch-options', (e) => {
    e.returnValue = { fpsCap: Number.isFinite(fpsCapArg) ? fpsCapArg : 0, testMode: flag('test-mode') };
  });
  ipcMain.on('thirdrail:livesplit-status?', (e) => { if (e.sender === win.webContents) pushStatus(); });
  await win.loadURL(LOADING_HTML);

  let build: BuildInfo;
  try {
    build = await prepareBuild(win);
  } catch (e) {
    console.error(e);
    await win.webContents.executeJavaScript(`document.getElementById('s').textContent=${JSON.stringify('Falha ao obter a build: ' + String(e))}`);
    return;
  }

  const server = createGameServer({ build, distDir: path.resolve(__dirname, '..') });
  const ses = session.defaultSession;
  ses.protocol.handle('thirdrail', async (req) => {
    const u = new URL(req.url);
    const r = await server.handle(u.pathname);
    return new Response(r.body as BodyInit, { status: r.status, headers: r.headers });
  });

  // Block everything that is not the local build (ads, analytics, beacons, portal).
  const blocked = new Set<string>();
  ses.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url;
    if (/^(thirdrail|data|blob|devtools|chrome-extension):/.test(u)) return cb({});
    const host = (() => { try { return new URL(u).host; } catch { return u; } })();
    if (!blocked.has(host)) { blocked.add(host); console.log('[block]', host); }
    cb({ cancel: true });
  });
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('thirdrail://')) e.preventDefault(); });

  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) { win.webContents.toggleDevTools(); e.preventDefault(); }
  });
  win.webContents.on('console-message', (details) => {
    // Electron >= 35 passes a details object.
    const d = details as unknown as { message?: string; level?: string };
    if (flag('verbose') || (d.message ?? '').startsWith('[thirdrail]')) console.log(`[page:${d.level ?? ''}]`, d.message);
  });

  await win.loadURL('thirdrail://game/index.html');
  win.setTitle(`ThirdRail — build ${build.versionId.slice(0, 8)}`);
}

app.on('window-all-closed', () => app.quit());
main().catch((e) => { console.error(e); app.exit(1); });
