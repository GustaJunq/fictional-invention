/**
 * Run file viewer for moderators.
 *   npm run trrun -- <arquivo.trrun> [--json] [--events]
 * Exit code: 0 = VÁLIDA, 1 = INVÁLIDA, 2 = NÃO CONFIÁVEL (assinatura não confere / arquivo inválido),
 *            3 = MODIFIED BY TR (válida, com ajuste de colisão do ThirdRail declarado no arquivo).
 * The signature only detects manual edits; it is not an infallible anti-cheat.
 */
import * as fs from 'node:fs';
import { parseRun, summarizeRun } from '../core/trrun';

const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!file) { console.error('uso: npm run trrun -- <arquivo.trrun> [--json] [--events]'); process.exit(64); }
const { doc, status } = parseRun(fs.readFileSync(file, 'utf8'));
const s = summarizeRun(doc, status);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ file, ...s }, null, 2));
} else {
  console.log(`ThirdRail — run ${file}\n`);
  const w = Math.max(...s.lines.map(([k]) => k.length), 8);
  for (const [k, v] of s.lines) console.log(`  ${k.padEnd(w)}  ${v}`);
  if (s.reasons.length) { console.log('\n  Motivos:'); for (const r of s.reasons) console.log(`   - ${r}`); }
  console.log(`\n  Chunks (${s.chunkNames.length}): ${s.chunkNames.join(' → ') || '—'}`);
  if (process.argv.includes('--events') && doc) {
    console.log('\n  Linha do tempo (ms desde o início):');
    for (const e of doc.events) console.log(`   ${String(e.t).padStart(9)}  ${e.type}  ${JSON.stringify({ ...e, t: undefined, type: undefined })}`);
  }
  console.log('\n  Nota: a assinatura detecta edição manual do arquivo; não é anti-cheat infalível.');
}
process.exit({ 'VÁLIDA': 0, 'INVÁLIDA': 1, 'NÃO CONFIÁVEL': 2, 'MODIFIED BY TR': 3 }[s.verdict]);
