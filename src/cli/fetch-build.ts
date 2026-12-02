/** CLI: download (or verify) the official build into ./cache. */
import { ensureBuild, readMeta } from '../core/build-cache';

(async () => {
  const versionId = process.argv.find((a) => a.startsWith('--version='))?.split('=')[1] || process.env.THIRDRAIL_VERSION;
  let last = '';
  const info = await ensureBuild({
    versionId,
    onProgress: (p) => {
      const line = `${p.phase} ${p.done}/${p.total} ${(p.bytes / 1e6).toFixed(1)}MB`;
      if (line !== last) { last = line; process.stdout.write(line + '\n'); }
    },
  });
  const meta = readMeta(info);
  console.log(JSON.stringify({ versionId: info.versionId, dir: info.dir, complete: meta?.complete, themes: meta?.themes, failed: meta?.failed }, null, 2));
  if (!meta?.complete) process.exitCode = 2;
})().catch((e) => { console.error(e); process.exit(1); });
