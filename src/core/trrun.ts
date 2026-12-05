/**
 * .trrun — ThirdRail run file.
 *
 * One JSON document per attempt. The page records what happened; the main
 * process adds what it knows first-hand (client version, game version and
 * code hash from the verified cache, file integrity at startup) and signs it.
 *
 * Integrity: HMAC-SHA256 over a canonical serialisation of the whole document
 * (minus the `integrity` field). The key ships inside the client, so this only
 * detects edits made by hand or by naive tools. It is NOT an infallible
 * anti-cheat: anyone who reads the client's code can re-sign a forged file.
 * It helps a moderator, it does not replace video / judgement.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const TRRUN_FORMAT = 'thirdrail-run';
export const TRRUN_VERSION = 1;
const KEY = 'thirdrail/trrun/v1:4f1c9e7a2b5d8c3e6a0f9b2d7c4e1a8f';

export type RunEvent =
  | { t: number; type: 'start'; via: string }
  | { t: number; type: 'control' }
  | { t: number; type: 'key'; code: string; down: boolean }
  | { t: number; type: 'pointer'; down: boolean; x: number; y: number }
  | { t: number; type: 'chunk'; index: number; name: string; start: number; fp: string; forced: boolean }
  | { t: number; type: 'coin'; coins: number }
  | { t: number; type: 'death'; coins: number; distance: number; score: number }
  | { t: number; type: 'revive' }
  | { t: number; type: 'saveMeSkipped' }
  | { t: number; type: 'invalid'; reasons: string[] }
  | { t: number; type: 'end'; reason: string };

export interface RunRecord {
  attempt: number;
  mode: 'valid' | 'seed' | 'practice';
  valid: boolean;
  invalidReasons: string[];
  /** Collision adjustments made by ThirdRail during the attempt ("Modified by TR"). Absent = none. */
  modifications?: string[];
  seed: number | null;
  practice: { chunk: string; repeat: boolean; fixedVariations: boolean } | null;
  rules: { coinEndsRun: boolean; autokill: boolean; pauseOnDeath: boolean; streamerMode?: boolean; pauseOnGamePause?: boolean };
  fpsCap: number;
  startedAt: string;
  endedAt: string;
  /** HUD timer at the end (mirrors LiveSplit: starts on run start, pauses on coin / death). */
  durationMs: number;
  end: string;
  coins: number;
  distance: number;
  score: number;
  deathCause: string | null;
  chunks: number;
  inputs: number;
}

export interface TrrunFile {
  format: typeof TRRUN_FORMAT;
  formatVersion: number;
  client: { name: string; version: string };
  game: { versionId: string; codeHash: string; buildHash: string; filesIntact: boolean };
  run: RunRecord;
  events: RunEvent[];
  integrity?: { algorithm: 'HMAC-SHA256'; value: string };
}

/** Deterministic JSON: object keys sorted at every level. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().filter((k) => (v as any)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

function mac(doc: TrrunFile): string {
  const { integrity: _ignored, ...rest } = doc;
  return createHmac('sha256', KEY).update(canonical(rest)).digest('hex');
}

export function signRun(doc: TrrunFile): TrrunFile {
  return { ...doc, integrity: { algorithm: 'HMAC-SHA256', value: mac(doc) } };
}

export type IntegrityStatus = 'ok' | 'tampered' | 'unsigned' | 'malformed';

export function verifyRun(doc: unknown): IntegrityStatus {
  const d = doc as TrrunFile;
  if (!d || d.format !== TRRUN_FORMAT || typeof d.run !== 'object' || !Array.isArray(d.events)) return 'malformed';
  if (!d.integrity?.value) return 'unsigned';
  const a = Buffer.from(mac(d), 'hex');
  const b = Buffer.from(String(d.integrity.value), 'hex');
  return a.length === b.length && timingSafeEqual(a, b) ? 'ok' : 'tampered';
}

export function parseRun(text: string): { doc: TrrunFile | null; status: IntegrityStatus } {
  try {
    const doc = JSON.parse(text) as TrrunFile;
    return { doc, status: verifyRun(doc) };
  } catch { return { doc: null, status: 'malformed' }; }
}

const fmtTime = (ms: number) => {
  const t = Math.max(0, Math.floor(ms));
  const m = Math.floor(t / 60000), s = Math.floor((t % 60000) / 1000), r = t % 1000;
  return `${m}:${String(s).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
};

export interface RunSummary {
  integrity: IntegrityStatus;
  verdict: 'VÁLIDA' | 'MODIFIED BY TR' | 'INVÁLIDA' | 'NÃO CONFIÁVEL';
  reasons: string[];
  lines: [string, string][];
  chunkNames: string[];
}

/** Human summary for whoever validates the run (CLI and in-client viewer). */
export function summarizeRun(doc: TrrunFile | null, status: IntegrityStatus, currentGame?: { versionId: string; codeHash: string } | null): RunSummary {
  if (!doc || status === 'malformed') {
    return { integrity: status, verdict: 'NÃO CONFIÁVEL', reasons: ['arquivo inválido ou corrompido'], lines: [], chunkNames: [] };
  }
  const r = doc.run;
  const reasons = [...(r.invalidReasons ?? [])];
  if (status !== 'ok') reasons.unshift(status === 'tampered' ? 'arquivo editado depois de gravado (assinatura não confere)' : 'arquivo sem assinatura');
  if (!doc.game.filesIntact) reasons.push('arquivos do jogo alterados no PC do jogador');
  const chunkEvents = doc.events.filter((e): e is Extract<RunEvent, { type: 'chunk' }> => e.type === 'chunk');
  if (chunkEvents.some((c) => c.forced) && !reasons.some((x) => /forçad/.test(x))) reasons.push('trecho forçado durante a run');
  const mods = r.modifications ?? [];
  const verdict = status !== 'ok' ? 'NÃO CONFIÁVEL'
    : !(r.valid && reasons.length === 0) ? 'INVÁLIDA'
    : mods.length ? 'MODIFIED BY TR' : 'VÁLIDA';
  const sameGame = currentGame ? (currentGame.codeHash === doc.game.codeHash ? 'igual ao jogo instalado aqui' : 'DIFERENTE do jogo instalado aqui') : '';
  const lines: [string, string][] = [
    ['Veredito', verdict],
    ['Assinatura', { ok: 'íntegra', tampered: 'ADULTERADA', unsigned: 'ausente', malformed: '—' }[status]],
    ['Modificações (Modified by TR)', mods.length ? mods.join('; ') : 'nenhuma'],
    ['Modo', { valid: 'run válida', seed: `seed fixa (${r.seed})`, practice: `treino no coin (${r.practice?.chunk ?? '?'}${r.practice?.repeat ? ', repetindo' : ''})` }[r.mode] ?? r.mode],
    ['Tempo (timer)', fmtTime(r.durationMs)],
    ['Fim', `${r.end}${r.deathCause ? ` (${r.deathCause})` : ''}`],
    ['Moedas', String(r.coins)],
    ['Distância / pontos', `${Math.round(r.distance)} / ${r.score}`],
    ['Chunks colocados', String(r.chunks)],
    ['Inputs registrados', String(r.inputs)],
    ['Limite de FPS', r.fpsCap ? `${r.fpsCap} fps` : 'sem limite'],
    ['Regras', `no-coin ${r.rules.coinEndsRun ? 'sim' : 'não'} · autokill ${r.rules.autokill ? 'sim' : 'não'}${r.rules.streamerMode === undefined ? '' : ` · Streamer Mode ${r.rules.streamerMode ? 'ON (sem Save me / prancha)' : 'OFF'}`}`],
    ['Início', r.startedAt],
    ['Client', `${doc.client.name} ${doc.client.version}`],
    ['Jogo', `${doc.game.versionId.slice(0, 8)} · código ${doc.game.codeHash.slice(0, 16)}…${sameGame ? ` (${sameGame})` : ''}`],
  ];
  return { integrity: status, verdict, reasons, lines, chunkNames: chunkEvents.map((c) => c.name) };
}
