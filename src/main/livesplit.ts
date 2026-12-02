/**
 * Client for the LiveSplit Server component (TCP, default port 16834).
 * In LiveSplit: right click -> Control -> Start TCP Server.
 *
 * Commands are plain text lines terminated by CRLF (starttimer, pause,
 * resume, reset, split, ...). The connection is kept alive with automatic
 * reconnects; commands issued while disconnected are dropped (a stale
 * "starttimer" replayed later would corrupt the timing).
 */
import * as net from 'node:net';

export type LiveSplitStatus = 'connected' | 'disconnected' | 'disabled';

export class LiveSplitClient {
  private sock: net.Socket | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  status: LiveSplitStatus = 'disconnected';
  onStatus: (s: LiveSplitStatus, detail: string) => void = () => {};

  constructor(readonly host: string, readonly port: number, private log: (...a: unknown[]) => void = console.log) {}

  start() { this.stopped = false; this.connect(); }

  stop() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.sock?.destroy();
    this.setStatus('disconnected', 'stopped');
  }

  private setStatus(s: LiveSplitStatus, detail: string) {
    if (s === this.status && s !== 'connected') return;
    this.status = s;
    this.onStatus(s, detail);
  }

  private connect() {
    if (this.stopped) return;
    const sock = net.createConnection({ host: this.host, port: this.port });
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 5000);
    sock.on('connect', () => {
      this.sock = sock;
      this.log(`[livesplit] connected to ${this.host}:${this.port}`);
      this.setStatus('connected', `${this.host}:${this.port}`);
    });
    sock.on('data', () => { /* replies only for get* commands; unused */ });
    sock.on('error', () => { /* handled by close */ });
    sock.on('close', () => {
      if (this.sock === sock) this.sock = null;
      this.setStatus('disconnected', `${this.host}:${this.port}`);
      if (!this.stopped) this.retryTimer = setTimeout(() => this.connect(), 3000);
    });
  }

  /** Sends one command. Returns false (and drops it) when not connected. */
  send(cmd: string): boolean {
    if (!/^[a-z]+( [\w:.\-]+)?$/i.test(cmd)) { this.log('[livesplit] rejected command', cmd); return false; }
    if (!this.sock || this.sock.destroyed) { this.log(`[livesplit] not connected, dropped "${cmd}"`); return false; }
    this.sock.write(cmd + '\r\n');
    this.log(`[livesplit] -> ${cmd}`);
    return true;
  }
}

/** Parses "--livesplit=host:port", "--livesplit=off" or THIRDRAIL_LIVESPLIT. */
export function liveSplitTarget(argv: string[]): { host: string; port: number } | null {
  const raw = argv.find((a) => a.startsWith('--livesplit='))?.split('=')[1] ?? process.env.THIRDRAIL_LIVESPLIT ?? '127.0.0.1:16834';
  if (raw === 'off' || raw === '0') return null;
  const [host, port] = raw.includes(':') ? raw.split(':') : ['127.0.0.1', raw];
  return { host: host || '127.0.0.1', port: Number(port) || 16834 };
}
