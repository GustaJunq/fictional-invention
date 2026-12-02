// Bundles every entry point with esbuild (fast, no tsc emit needed).
import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';

const common = { bundle: true, sourcemap: 'inline', logLevel: 'warning', target: 'es2022' };
const nodeExternal = ['electron', 'playwright-core', 'webcrack', 'electron-updater', '@electron/asar'];

await Promise.all([
  build({ ...common, platform: 'node', format: 'cjs', external: nodeExternal,
    entryPoints: { 'main/main': 'src/main/main.ts', 'main/preload': 'src/main/preload.ts' }, outdir: 'dist' }),
  build({ ...common, platform: 'node', format: 'cjs', external: nodeExternal,
    entryPoints: {
      'cli/fetch-build': 'src/cli/fetch-build.ts',
      'cli/serve': 'src/cli/serve.ts',
      'cli/recon': 'src/cli/recon.ts',
      'cli/validate': 'src/cli/validate.ts',
      'cli/check-package': 'src/cli/check-package.ts',
      'cli/trrun': 'src/cli/trrun.ts',
    }, outdir: 'dist' }),
  // Runs inside the game page (main world). Plain IIFE, no Node APIs.
  build({ ...common, platform: 'browser', format: 'iife', sourcemap: false,
    entryPoints: { 'inject/inject': 'src/inject/index.ts' }, outdir: 'dist' }),
]);
// Static UI pages (first-run screen) are copied as-is.
mkdirSync('dist/ui', { recursive: true });
cpSync('src/ui', 'dist/ui', { recursive: true });
console.log('build ok');
