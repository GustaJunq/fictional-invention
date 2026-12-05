/**
 * Run files (.trrun): the page sends what it recorded, the main process adds
 * client / game identity from its own verified state, signs and writes the
 * file to <userData>/runs/. Also lists and opens run files for the viewer.
 */
import { app, BaseWindow, dialog, ipcMain, WebContents } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { RunEvent, RunRecord, TRRUN_FORMAT, TRRUN_VERSION, TrrunFile, parseRun, signRun, summarizeRun } from '../core/trrun';

interface StartupInfo {
  build: { versionId: string };
  integrity: { ok: boolean; codeHash: string; buildHash: string };
}

export const runsDir = () => path.join(app.getPath('userData'), 'runs');

function fileName(r: RunRecord): string {
  const ts = r.startedAt.replace(/[:]/g, '-').replace(/\..+$/, '').replace('T', '_');
  return `${ts}_${r.mode}_${r.valid ? 'valida' : 'invalida'}_${r.attempt}.trrun`;
}

export function installRunFiles(page: WebContents, win: BaseWindow, getStartup: () => StartupInfo | null) {
  const fromPage = (e: Electron.IpcMainInvokeEvent) => e.sender === page;

  ipcMain.handle('thirdrail:run-save', async (e, payload: { run: RunRecord; events: RunEvent[] }) => {
    if (!fromPage(e)) throw new Error('not allowed');
    const st = getStartup();
    if (!st) throw new Error('game not ready');
    const doc: TrrunFile = signRun({
      format: TRRUN_FORMAT,
      formatVersion: TRRUN_VERSION,
      client: { name: 'ThirdRail', version: app.getVersion() },
      game: { versionId: st.build.versionId, codeHash: st.integrity.codeHash, buildHash: st.integrity.buildHash, filesIntact: st.integrity.ok },
      run: payload.run,
      events: payload.events,
    });
    fs.mkdirSync(runsDir(), { recursive: true });
    const file = path.join(runsDir(), fileName(payload.run));
    fs.writeFileSync(file, JSON.stringify(doc, null, 1));
    console.log(`[runs] saved ${path.basename(file)} (${payload.run.valid ? 'valid' : 'INVALID'}; ${payload.events.length} events)`);
    return { file, name: path.basename(file) };
  });

  ipcMain.handle('thirdrail:runs-list', async (e) => {
    if (!fromPage(e)) throw new Error('not allowed');
    if (!fs.existsSync(runsDir())) return [];
    const st = getStartup();
    return fs.readdirSync(runsDir()).filter((f) => f.endsWith('.trrun')).sort().reverse().slice(0, 30).map((name) => {
      const { doc, status } = parseRun(fs.readFileSync(path.join(runsDir(), name), 'utf8'));
      const s = summarizeRun(doc, status, st ? { versionId: st.build.versionId, codeHash: st.integrity.codeHash } : null);
      return { name, verdict: s.verdict, mode: doc?.run.mode ?? '?', durationMs: doc?.run.durationMs ?? 0, coins: doc?.run.coins ?? 0, startedAt: doc?.run.startedAt ?? '' };
    });
  });

  ipcMain.handle('thirdrail:run-open', async (e, name?: string) => {
    if (!fromPage(e)) throw new Error('not allowed');
    let file: string;
    if (name) file = path.join(runsDir(), path.basename(name)); // only files inside the runs folder
    else {
      const r = await dialog.showOpenDialog(win, { title: 'Abrir run do ThirdRail', filters: [{ name: 'Run do ThirdRail', extensions: ['trrun'] }], properties: ['openFile'] });
      if (r.canceled || !r.filePaths[0]) return null;
      file = r.filePaths[0];
    }
    const st = getStartup();
    const { doc, status } = parseRun(fs.readFileSync(file, 'utf8'));
    return { name: path.basename(file), summary: summarizeRun(doc, status, st ? { versionId: st.build.versionId, codeHash: st.integrity.codeHash } : null) };
  });
}
