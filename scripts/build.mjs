// Bundles every entry point with esbuild (fast, no tsc emit needed).
import { build } from 'esbuild';

const common = { bundle: true, sourcemap: 'inline', logLevel: 'warning', target: 'es2022' };
const nodeExternal = ['electron', 'playwright-core', 'webcrack'];

await Promise.all([
  build({ ...common, platform: 'node', format: 'cjs', external: nodeExternal,
    entryPoints: { 'main/main': 'src/main/main.ts', 'main/preload': 'src/main/preload.ts' }, outdir: 'dist' }),
  build({ ...common, platform: 'node', format: 'cjs', external: nodeExternal,
    entryPoints: {
      'cli/fetch-build': 'src/cli/fetch-build.ts',
      'cli/serve': 'src/cli/serve.ts',
      'cli/recon': 'src/cli/recon.ts',
      'cli/validate': 'src/cli/validate.ts',
    }, outdir: 'dist' }),
  // Runs inside the game page (main world). Plain IIFE, no Node APIs.
  build({ ...common, platform: 'browser', format: 'iife', sourcemap: false,
    entryPoints: { 'inject/inject': 'src/inject/index.ts' }, outdir: 'dist' }),
]);
console.log('build ok');
