/**
 * Preload (isolated world). Exposes a tiny, fixed bridge to the page:
 * only whitelisted LiveSplit commands can be sent; nothing else from Node.
 */
import { contextBridge, ipcRenderer } from 'electron';

const ALLOWED = new Set(['starttimer', 'startorsplit', 'split', 'pause', 'resume', 'reset', 'unsplit', 'skipsplit']);

contextBridge.exposeInMainWorld('thirdrailNative', {
  /** Startup / first-run screen. */
  firstRun: {
    onProgress(cb: (p: unknown) => void): void {
      ipcRenderer.on('thirdrail:firstrun', (_e, p) => cb(p));
      ipcRenderer.send('thirdrail:firstrun-ready');
    },
    retry(): void { ipcRenderer.send('thirdrail:firstrun-retry'); },
  },
  /** Launch options from the command line (fps cap, test flags). Read once at boot. */
  launchOptions(): Record<string, any> {
    return ipcRenderer.sendSync('thirdrail:launch-options');
  },
  /** Run files (.trrun): save the finished attempt, list / open recorded runs. */
  runs: {
    save: (payload: unknown) => ipcRenderer.invoke('thirdrail:run-save', payload),
    list: () => ipcRenderer.invoke('thirdrail:runs-list'),
    open: (name?: string) => ipcRenderer.invoke('thirdrail:run-open', name),
  },
  /** Auto-update (GitHub Releases): current state, manual check, live changes. */
  update: {
    state: () => ipcRenderer.invoke('thirdrail:update-state'),
    check: () => ipcRenderer.send('thirdrail:update-check'),
    onChange(cb: (s: unknown) => void): void { ipcRenderer.on('thirdrail:update', (_e, s) => cb(s)); },
  },
  /** Shows / hides the LiveSplit One panel (same as F3). */
  toggleLiveSplitOne(): void { ipcRenderer.send('thirdrail:toggle-livesplit-one'); },
  /** Opens / closes LiveSplit One's full app (splits, layout) on top of the game (same as F4). */
  editLiveSplitOne(): void { ipcRenderer.send('thirdrail:edit-livesplit-one'); },
  /** Writes ThirdRail's compact layout (timer only) into LiveSplit One again. */
  compactLiveSplitOneLayout(): void { ipcRenderer.send('thirdrail:lso-compact-layout'); },
  /** Overlay position / size / opacity. */
  setLiveSplitOneOverlay(patch: { corner?: string; size?: string; opacity?: number }): void { ipcRenderer.send('thirdrail:lso-config', patch); },
  livesplit(cmd: string): void {
    if (typeof cmd === 'string' && ALLOWED.has(cmd)) ipcRenderer.send('thirdrail:livesplit', cmd);
  },
  onLiveSplitStatus(cb: (status: string, detail: string, one?: { status: string; detail: string; panelVisible: boolean }) => void): void {
    ipcRenderer.on('thirdrail:livesplit-status', (_e, status: string, detail: string, one) => cb(status, detail, one));
    ipcRenderer.send('thirdrail:livesplit-status?');
  },
});
