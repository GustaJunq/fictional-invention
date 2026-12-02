/** CLI: serve the cached build + client inject on http://127.0.0.1:<port>/ (debug in a normal browser). */
import * as path from 'node:path';
import { currentBuild } from '../core/build-cache';
import { startHttpServer } from '../core/http-server';

(async () => {
  const build = currentBuild();
  if (!build) throw new Error('no build in ./cache - run `npm run fetch-build` first');
  const port = Number(process.argv[2] || 8787);
  const s = await startHttpServer({ build, distDir: path.resolve(__dirname, '..') }, port);
  console.log(`serving ${build.versionId} at ${s.url}`);
})().catch((e) => { console.error(e); process.exit(1); });
