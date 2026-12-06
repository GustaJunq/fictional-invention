/**
 * Auto-update status from the main process (electron-updater over GitHub Releases).
 * Shown as toasts when something happens and as a line in the F1 menu, so an update
 * that fails (no network, release without latest.yml, …) is never silent.
 */
import type { Overlay } from './overlay';

export interface UpdateInfo { phase: string; detail: string; current: string; version?: string; percent?: number }

export const updateStatus: { s: UpdateInfo | null; listeners: Set<() => void> } = { s: null, listeners: new Set() };

const api = () => (window as any).thirdrailNative?.update as
  | { state(): Promise<UpdateInfo>; check(): void; onChange(cb: (s: UpdateInfo) => void): void }
  | undefined;

export function checkForUpdate(): void { api()?.check(); }

export function updateLabel(s: UpdateInfo | null): string {
  if (!s) return 'só no app instalado';
  switch (s.phase) {
    case 'disabled': return 'desligada (versão de desenvolvimento ou --no-update)';
    case 'not-started': case 'checking': return 'procurando…';
    case 'up-to-date': return 'em dia';
    case 'downloading': return `baixando ${s.version ?? ''}${s.percent != null ? ` (${s.percent}%)` : ''}…`;
    case 'downloaded': return `${s.version} baixada — reinicie para instalar`;
    case 'error': return `falhou: ${s.detail}`;
    case 'inactive': return 'indisponível neste pacote';
    case 'unavailable': return `indisponível: ${s.detail}`;
    default: return s.phase;
  }
}

export function installUpdateStatus(overlay: Overlay): void {
  const n = api();
  if (!n) return;
  const on = (s: UpdateInfo) => {
    const prev = updateStatus.s;
    updateStatus.s = s;
    if (prev?.phase !== s.phase) {
      if (s.phase === 'downloading') overlay.toast(`Atualização ${s.version ?? ''} encontrada — baixando em segundo plano…`);
      else if (s.phase === 'downloaded') overlay.toast(`ThirdRail ${s.version} baixado — reinicie para instalar (F1 → Atualização)`, 'ok', 10000);
      else if (s.phase === 'error') overlay.toast(`Atualização falhou: ${s.detail}`, 'bad', 10000);
    }
    for (const f of updateStatus.listeners) f();
  };
  n.onChange(on);
  void n.state().then((s) => { if (!updateStatus.s || updateStatus.s.phase === 'not-started') on(s); }).catch(() => {});
}
