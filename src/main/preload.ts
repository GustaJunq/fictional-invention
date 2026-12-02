/**
 * Preload (isolated world). Exposes a tiny, fixed bridge to the page:
 * only whitelisted LiveSplit commands can be sent; nothing else from Node.
 */
import { contextBridge, ipcRenderer } from 'electron';

const ALLOWED = new Set(['starttimer', 'startorsplit', 'split', 'pause', 'resume', 'reset', 'unsplit', 'skipsplit']);

contextBridge.exposeInMainWorld('thirdrailNative', {
  /** Launch options from the command line (fps cap, test flags). Read once at boot. */
  launchOptions(): { fpsCap: number; testMode: boolean } {
    return ipcRenderer.sendSync('thirdrail:launch-options');
  },
  livesplit(cmd: string): void {
    if (typeof cmd === 'string' && ALLOWED.has(cmd)) ipcRenderer.send('thirdrail:livesplit', cmd);
  },
  onLiveSplitStatus(cb: (status: string, detail: string) => void): void {
    ipcRenderer.on('thirdrail:livesplit-status', (_e, status: string, detail: string) => cb(status, detail));
    ipcRenderer.send('thirdrail:livesplit-status?');
  },
});
