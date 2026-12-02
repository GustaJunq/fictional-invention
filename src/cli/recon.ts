/**
 * CLI: Phase 2 reconnaissance on the build in ./cache (see src/core/recon.ts).
 *   npm run recon   -> prints a summary, writes cache/recon/<v>/recon.json
 */
import { currentBuild } from '../core/build-cache';
import { runRecon } from '../core/recon';

(() => {
  const build = currentBuild();
  if (!build) throw new Error('no build in ./cache - run `npm run fetch-build` first');
  const report = runRecon(build);
  for (const t of report.targets) {
    const where = t.hits.map((h) => `${h.file}:${h.line}`).join(', ') || '-';
    console.log(`${t.status.padEnd(9)} ${t.area.padEnd(6)} ${t.id.padEnd(26)} ${where}`);
  }
  console.log(`\nMath.random call sites: ${report.rng.mathRandomCallSites}, seeded gameplay RNG: ${report.rng.seededGameplayRng}`);
  console.log(`route section pool: ${Object.keys(report.sectionPool).length}, chunks: ${report.chunks.length}`);
  const bad = report.targets.filter((t) => t.status !== 'found');
  if (bad.length) { console.log(`\n${bad.length} target(s) not uniquely found: ${bad.map((b) => b.id).join(', ')}`); process.exitCode = 2; }
})();
