/**
 * CI / release check: the packaged app must not contain any game file, and
 * must carry the auto-update configuration.
 *   npm run check-package [-- <unpacked dir>] [--no-update-config]   (default: release/win-unpacked)
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const posArgs = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dir = path.resolve(posArgs[0] ?? 'release/win-unpacked');
// `electron-builder --win dir` does not write app-update.yml (only the NSIS target does).
const needUpdateConfig = !process.argv.includes('--no-update-config');
const resources = fs.existsSync(path.join(dir, 'resources')) ? path.join(dir, 'resources') : dir;
const asarFile = path.join(resources, 'app.asar');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const asar = require('@electron/asar');
// Normalised to '/' (on Windows the listing uses '\\', which would make every check below vacuous).
const files: string[] = (asar.listPackage(asarFile, { isPack: false }) as string[]).map((f) => f.replace(/\\/g, '/'));

/** Anything that looks like the game build: its modules, data, packed models, media, cache folders. */
const GAME = [/\.pk$/i, /\/cache\//, /game-cache/, /\/(assets|bundles)\/.*\.(js|json|png|webp|ogg|mp3|wav|fbx)$/i,
  /index-[A-Za-z0-9_-]{8}\.js$/, /ResourceBridge-/, /chunks-(idle|basic|full)\.json$/, /asset-sizes\.json$/, /lasvegas/i];
const offending = files.filter((f) => !f.startsWith('/node_modules/') && GAME.some((r) => r.test(f)))
  .concat(files.filter((f) => f.startsWith('/node_modules/') && /\.pk$|asset-sizes|chunks-full/.test(f)));
const outsideAsar = fs.readdirSync(resources).filter((f) => !['app.asar', 'app.asar.unpacked', 'app-update.yml', 'elevate.exe'].includes(f));

const checks: [string, boolean, string][] = [
  ['app.asar present', files.length > 0, `${files.length} entries`],
  ['no game files in the package', offending.length === 0, offending.slice(0, 5).join(', ')],
  ['nothing unexpected next to app.asar', outsideAsar.length === 0, outsideAsar.join(', ')],
  ['client code packaged', ['/dist/main/main.js', '/dist/main/preload.js', '/dist/inject/inject.js', '/dist/ui/firstrun.html'].every((f) => files.includes(f)), ''],
  ['auto-update config (app-update.yml)', !needUpdateConfig || fs.existsSync(path.join(resources, 'app-update.yml')), needUpdateConfig ? '' : 'not required for a dir build'],
];
let failed = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
}
process.exit(failed ? 1 : 0);
