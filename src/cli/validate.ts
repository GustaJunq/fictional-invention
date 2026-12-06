/**
 * Headless validation with Playwright driving the real Electron app.
 *
 *   npm run validate                    # all checks
 *   npm run validate -- --phase=1       # wrapper / overlay
 *   npm run validate -- --phase=ls      # hooks + LiveSplit rules (mock LiveSplit server)
 *   npm run validate -- --phase=track   # native track forcing (config.chunk) + save-me skip
 *   npm run validate -- --phase=seed    # fixed seed: 3 runs (30 / 60 / uncapped fps) must match
 *   npm run validate -- --phase=modes   # F1 menu, practice / seed / valid modes, quick reset, indicator
 *   npm run validate -- --phase=dist    # packaged app: first run, verify/repair, recon warning
 *   npm run validate -- --phase=runs    # .trrun recording, validity, signature, CLI + in-client viewer
 *   npm run validate -- --phase=hitbox  # "Modified by TR" precise train rear
 *   npm run validate -- --phase=streamer # Streamer Mode row in the game Settings panel
 *   npm run validate -- --phase=lso     # LiveSplit One panel inside ThirdRail (needs internet)
 *
 * On Linux without a display it re-executes itself under xvfb-run. WebGL then
 * runs on SwiftShader (--software-gl), so FPS numbers are not representative.
 * Runs use an isolated profile (test-results/profile) - never the real save.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { _electron as electron, ElectronApplication, Page } from 'playwright-core';

const root = path.resolve(__dirname, '..', '..');
const outDir = path.join(root, 'test-results');
const phaseArg = process.argv.find((a) => a.startsWith('--phase='))?.split('=')[1] ?? 'all';
const wants = (n: string) => phaseArg === 'all' || phaseArg.split(',').includes(n);

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.THIRDRAIL_UNDER_XVFB) {
  const r = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', process.execPath, __filename, ...process.argv.slice(2)], {
    stdio: 'inherit', env: { ...process.env, THIRDRAIL_UNDER_XVFB: '1' },
  });
  process.exit(r.status ?? 1);
}

interface Ctx {
  app: ElectronApplication; page: Page;
  logs: string[]; errors: string[];
}

const results: { name: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: boolean, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Console noise that is not an error of the game or the client. */
const IGNORED_ERRORS = [/GL Driver Message/i, /GPU stall due to ReadPixels/i];

/**
 * Validation runs with --vsync: with SwiftShader (software WebGL) an uncapped
 * frame rate starves the compositor and screenshots/evaluate time out. The
 * uncapped mode is checked separately.
 */
async function launch(extraArgs: string[] = ['--vsync'], profile = 'profile'): Promise<Ctx> {
  const electronPath = require('electron') as unknown as string;
  const profileDir = path.join(outDir, profile);
  fs.rmSync(profileDir, { recursive: true, force: true });
  // The LiveSplit One panel (internet + narrower game view) is only on in the phases that test it ('+lso').
  const withLso = extraArgs.includes('+lso');
  const args = [root, '--software-gl', '--offline', `--profile=${profileDir}`, ...extraArgs.filter((a) => a !== '+lso'), ...(withLso ? [] : ['--no-livesplit-one'])];
  if (process.platform === 'linux' && process.getuid?.() === 0) args.unshift('--no-sandbox');
  const app = await electron.launch({ executablePath: electronPath, args, env: { ...process.env, NODE_OPTIONS: '' }, timeout: 60000 });
  const logs: string[] = [];
  const errors: string[] = [];
  let page = await gamePage(app);
  page.on('console', (m) => {
    const t = m.text();
    logs.push(`${m.type()}: ${t}`);
    if (m.type() === 'error' && !IGNORED_ERRORS.some((r) => r.test(t))) errors.push(t);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  // (waitForURL does not settle for custom schemes; poll. Loading screen and game share the window.)
  for (const t = Date.now(); !page.url().startsWith('thirdrail://'); ) {
    if (Date.now() - t > 600000) throw new Error('game page never opened (download failed?)');
    await sleep(250);
    page = app.windows().find((w) => w.url().startsWith('thirdrail://')) ?? page;
  }
  return { app, page, logs, errors };
}

/** The game view's page (startup screen file:// or the game thirdrail://), never the LiveSplit One panel. */
async function gamePage(app: ElectronApplication): Promise<Page> {
  await app.firstWindow();
  for (const t = Date.now(); Date.now() - t < 60000; await sleep(200)) {
    const p = app.windows().find((w) => /^(thirdrail|file):/.test(w.url()));
    if (p) return p;
  }
  throw new Error('game view not found');
}

async function closeApp(ctx: Ctx) {
  await Promise.race([ctx.app.close().catch(() => {}), sleep(8000)]);
  try { ctx.app.process().kill('SIGKILL'); } catch { /* already gone */ }
}

async function waitGameIdle(ctx: Ctx) {
  await ctx.page.waitForFunction(() => {
    const g = (window as any).game;
    return !!g && g.state === 0 && !document.getElementById('message')?.offsetParent && (window as any).__thirdrail?.hooks().length > 0;
  }, undefined, { timeout: 180000, polling: 500 });
}

/**
 * Screenshot via webContents.capturePage (Playwright's own waits on fonts/animations).
 * which: the game view (default) or the LiveSplit One panel.
 */
async function screenshot(ctx: Ctx, name: string, which: 'game' | 'lso' = 'game') {
  fs.mkdirSync(outDir, { recursive: true });
  const b64 = await ctx.app.evaluate(async ({ webContents }, w) => {
    const wc = webContents.getAllWebContents().find((c) => (w === 'lso' ? /livesplit\.org/ : /^(thirdrail|file):/).test(c.getURL()));
    return wc ? (await wc.capturePage()).toPNG().toString('base64') : '';
  }, which);
  if (b64) fs.writeFileSync(path.join(outDir, name), Buffer.from(b64, 'base64'));
}

function saveLogs(ctx: Ctx, name: string) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, name), ctx.logs.join('\n'));
}

// ---------------------------------------------------------------- phase 1
async function phase1() {
  const ctx = await launch();
  try {
    const { page } = ctx;
    await waitGameIdle(ctx);
    check('P1 game loaded (window.game in IDLE state)', true);
    const probe = await page.evaluate(() => ({
      hasClient: !!(window as any).__thirdrail,
      stub: typeof (window as any).PokiSDK?.init === 'function',
      scripts: [...document.scripts].map((s) => s.src).filter((s) => s && !s.startsWith('thirdrail://')),
    }));
    check('P1 client injected', probe.hasClient);
    check('P1 Poki SDK replaced by local stub', probe.stub);
    check('P1 no third-party <script> in page', probe.scripts.length === 0, probe.scripts.join(', '));
    await page.waitForTimeout(3000);
    const fps = await page.evaluate(() => (window as any).__thirdrail.overlay.fps as number);
    check('P1 FPS counter running', fps > 0, `${fps.toFixed(1)} fps (software GL, vsync)`);
    const hud = await page.evaluate(() => document.getElementById('tr-timer')?.textContent);
    check('P1 HUD timer visible and armed before the run', hud === '0:00.000', String(hud));
    await page.keyboard.press('KeyQ'); // a menu keypress must NOT start the timer (run start does)
    await page.waitForTimeout(300);
    const st = await page.evaluate(() => (window as any).__thirdrail.timer.state);
    check('P1 menu input does not start the timer', st === 'armed', st);
    await screenshot(ctx, 'phase1-idle.png');
    check('P1 no console errors / page errors', ctx.errors.length === 0, ctx.errors.slice(0, 5).join(' | '));
  } finally {
    saveLogs(ctx, 'console-phase1.log');
    await closeApp(ctx);
  }

  // Uncapped mode: the switch must be active. Measured FPS under SwiftShader
  // depends on CPU load (seen 22-105 fps), so it is reported, not asserted.
  const un = await launch([], 'profile-uncapped');
  try {
    await waitGameIdle(un);
    const sw = await un.app.evaluate(({ app }) => [app.commandLine.hasSwitch('disable-frame-rate-limit'), app.commandLine.hasSwitch('disable-gpu-vsync')]);
    await un.page.waitForTimeout(4000);
    const fps = await un.page.evaluate(() => (window as any).__thirdrail.overlay.fps as number);
    check('P1 frame-rate limit disabled (uncapped)', sw[0] && sw[1], `switches=${JSON.stringify(sw)}, measured ${fps.toFixed(1)} fps on software GL`);
  } finally { await closeApp(un); }
}

/**
 * Test profile only: mark the tutorial as done so runs are normal ones.
 * The game computes tutorial.enabled at reset time, so persist + reload.
 * (page.reload() never settles for custom schemes, like waitForURL.)
 */
async function skipTutorial(ctx: Ctx) {
  const { page } = ctx;
  await page.evaluate(() => { const u = (window as any).game.app.user; u.tutorial = true; u.save?.(); });
  await page.waitForTimeout(500);
  await page.evaluate(() => { (window as any).__beforeReload = true; setTimeout(() => location.reload(), 50); });
  await page.waitForFunction(() => !(window as any).__beforeReload, undefined, { timeout: 60000, polling: 250 });
  await waitGameIdle(ctx);
  await page.waitForTimeout(1500);
}

// ---------------------------------------------------------------- hooks + LiveSplit
async function mockLiveSplit() {
  const got: string[] = [];
  let connections = 0;
  const server = net.createServer((s) => {
    connections++;
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf('\r\n')) >= 0) { got.push(buf.slice(0, i)); buf = buf.slice(i + 2); }
    });
    s.on('error', () => {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { port: (server.address() as net.AddressInfo).port, got, connections: () => connections, close: () => server.close() };
}

/** Test-only "bot": steer toward the lane of the nearest coin ahead (lanes at x = -20/0/+20). */
async function steerTowardCoin(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const g = (window as any).game; const hb = g.hero.body;
    if (g.state !== 1) return null;
    const ahead = g.level.entities.filter((e: any) => e.attractable && 'arc' in e && e.active && e.model && e.body
      && e.body.z < hb.z && e.body.z > hb.z - 200 && e.body.y < 15);
    ahead.sort((a: any, b: any) => b.body.z - a.body.z);
    const c = ahead[0];
    if (!c) return 0;
    const tx = Math.round(c.body.x / 20) * 20;
    return tx > hb.x + 4 ? 1 : tx < hb.x - 4 ? -1 : 0;
  });
}

async function phaseLiveSplit() {
  const ls = await mockLiveSplit();
  const ctx = await launch(['--vsync', `--livesplit=127.0.0.1:${ls.port}`], 'profile-ls');
  try {
    const { page } = ctx;
    await waitGameIdle(ctx);
    const hooks = await page.evaluate(() => (window as any).__thirdrail.hooks() as string[]);
    const expected = ['game.runWithIntro', 'game.run', 'game.runFromIntro', 'game.idle', 'game.gameover', 'game.revive', 'stats.coins'];
    check('P3 all game hooks installed', expected.every((h) => hooks.includes(h)), hooks.join(', '));
    await page.waitForFunction(() => (window as any).__thirdrail.liveSplit.status === 'connected', undefined, { timeout: 15000 }).catch(() => {});
    check('LS client connected to LiveSplit server', ls.connections() > 0);
    check('P3 hook logs coin value read', ctx.logs.some((l) => /\[thirdrail\] hook coins read = \d+/.test(l)));

    await skipTutorial(ctx);
    await page.mouse.click(640, 520); // "press to play"
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await sleep(500);
    check('P3 hook logs run start', ctx.logs.some((l) => /\[thirdrail\] hook run start #1/.test(l)));
    check('LS reset + starttimer sent on run start', ls.got[0] === 'reset' && ls.got[1] === 'starttimer', JSON.stringify(ls.got));
    const t1 = await page.evaluate(() => (window as any).__thirdrail.timer.state);
    check('HUD timer running after run start', t1 === 'running', t1);

    // Collect a real coin (steering bot, restarting through the game's own flow on death).
    let attempts = 1; let coin = false;
    for (let i = 0; i < 600 && !coin; i++) {
      await sleep(150);
      const st = await page.evaluate(() => [(window as any).game.state, (window as any).__thirdrail.runInfo.coins]);
      if (st[1] > 0) { coin = true; break; }
      if (st[0] === 3) {
        if (attempts >= 6) break;
        attempts++;
        await sleep(2000);
        await page.evaluate(() => (window as any).game.app.nav.toGame());
        await sleep(3000);
        continue;
      }
      const d = await steerTowardCoin(page);
      if (d === 1) await page.keyboard.press('ArrowRight'); else if (d === -1) await page.keyboard.press('ArrowLeft');
    }
    const diag = await page.evaluate(() => { const g = (window as any).game; return { tutorial: g.tutorial?.enabled, userTutorial: g.app.user.tutorial, state: g.state, dist: g.stats.distance | 0 }; });
    check('P3 real coin pickup observed by hook', coin, `attempts=${attempts} ${JSON.stringify(diag)}`);
    if (!coin) await screenshot(ctx, 'livesplit-no-coin.png');
    if (coin) {
      await sleep(1500);
      const after = await page.evaluate(() => ({ state: (window as any).game.state, dead: (window as any).game.hero.player.dead, timer: (window as any).__thirdrail.timer.state, hud: document.getElementById('tr-coins')?.textContent }));
      check('LS pause sent on coin pickup', ls.got[ls.got.length - 1] === 'pause', JSON.stringify(ls.got));
      check('Autokill: hero dead / game over after coin', after.state === 3 && after.dead === true, JSON.stringify(after));
      check('HUD timer paused after coin', after.timer === 'paused', after.timer);
      check('HUD coin counter shows the pickup', /Moedas: [1-9]/.test(after.hud ?? ''), String(after.hud));
      check('P3 hook logs coin pickup', ctx.logs.some((l) => /\[thirdrail\] hook coin pickup: 0 -> 1/.test(l)));
      await screenshot(ctx, 'livesplit-coin-autokill.png');
    }
    const n = ls.got.length;
    await page.keyboard.press('F2');
    await sleep(500);
    check('LS reset sent by reset key (F2)', ls.got.length === n + 1 && ls.got[n] === 'reset', JSON.stringify(ls.got.slice(n)));
    check('LS no console errors / page errors', ctx.errors.length === 0, ctx.errors.slice(0, 5).join(' | '));
  } finally {
    saveLogs(ctx, 'console-livesplit.log');
    await closeApp(ctx);
    ls.close();
  }
}

// ---------------------------------------------------------------- track forcing (native config)
async function phaseTrack() {
  const ls = await mockLiveSplit();
  const ctx = await launch(['--vsync', `--livesplit=127.0.0.1:${ls.port}`], 'profile-track');
  try {
    const { page } = ctx;
    await waitGameIdle(ctx);
    await skipTutorial(ctx);
    const cfg = await page.evaluate(() => {
      const c = (window as any).__thirdrail.config();
      return c ? { chunk: c.chunk, route: c.route, tapped: (window as any).__thirdrail.tapped().length } : null;
    });
    check('P2 game config reached through export tap', !!cfg && cfg.chunk === '' && cfg.route === '', JSON.stringify(cfg));
    const cat = await page.evaluate(async () => (await (window as any).__thirdrail.track.loadChunkCatalog()).length);
    check('P2 chunk catalog built from game data', cat === 50, `${cat} chunks`);
    const sections = await page.evaluate(() => (window as any).__thirdrail.track.sectionNames().length);
    check('P2 route section pool readable', sections > 20, `${sections} sections`);
    const bad = await page.evaluate(async () => {
      try { await (window as any).__thirdrail.track.forceChunks(['does_not_exist']); return 'accepted'; } catch (e) { return String(e); }
    });
    check('Track: unknown chunk name rejected (game would place an empty chunk)', /unknown chunk/.test(bad), bad);

    const FORCED = 'default_epic';
    await page.evaluate(async (n) => (window as any).__thirdrail.track.forceChunks([n]), FORCED);
    const set = await page.evaluate(() => (window as any).__thirdrail.config().chunk);
    check('Track: config.chunk edited', set === FORCED, set);

    await page.mouse.click(640, 520);
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    // Let a few chunks get placed (the run starts with intro + 3 queued chunks).
    await page.waitForFunction(() => (window as any).__thirdrail.runInfo.chunks.length >= 4, undefined, { timeout: 60000, polling: 300 }).catch(() => {});
    const placed = await page.evaluate(() => ({
      names: (window as any).__thirdrail.runInfo.chunks as string[],
      lengths: (window as any).game.level.chunks.map((c: any) => [c.node?.__name, c.length]),
    }));
    const afterIntro = placed.names.filter((n) => n !== 'intro');
    check('Track: every placed chunk after intro is the forced one', afterIntro.length >= 3 && afterIntro.every((n) => n === FORCED), JSON.stringify(placed.names));
    check('Track: forced chunks are real (non-empty) chunks', placed.lengths.filter((l: any) => l[0] === FORCED).every((l: any) => l[1] > 0), JSON.stringify(placed.lengths));
    await screenshot(ctx, 'track-forced-chunk.png');

    // Deaths are triggered through the game's own death function (player.die,
    // same path as a crash) so the coin count is guaranteed to be 0.
    const dieNow = () => page.evaluate(() => (window as any).game.hero.player.die('validate'));
    // UI panels share a base class whose open()/close() maintain `_opened`
    // (`visible` is not usable: pixi containers default to visible=true).
    const saveMeOpen = () => page.evaluate(() => (window as any).game.app.saveme?._opened === true);
    const endOfRunOpen = () => page.evaluate(() => {
      const a = (window as any).game.app;
      return a.gameover?._opened === true || a.highScoreScreen?._opened === true;
    });

    // Case A - no-coin mode ON: normal death -> LiveSplit pause + "Save me!" skipped.
    // Fresh run, normal route, killed as soon as the player has control (before any coin).
    await page.evaluate(() => (window as any).__thirdrail.track.clearForcing());
    if ((await page.evaluate(() => (window as any).game.state)) !== 3) {
      await dieNow();
      await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    }
    await sleep(2000);
    await page.evaluate(() => (window as any).game.app.nav.toGame());
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    const nA = ls.got.length;
    const coinsA = await page.evaluate(() => { const c = (window as any).__thirdrail.runInfo.coins; (window as any).game.hero.player.die('validate'); return c; });
    await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    await sleep(2500); // nav opens "Save me!" ~0.75s after game over
    check('Death A (Streamer Mode on, 0 coins): LS pause sent', coinsA === 0 && ls.got.slice(nA).includes('pause'), `coins=${coinsA} ls=${JSON.stringify(ls.got.slice(nA))}`);
    const a = { log: ctx.logs.some((l) => /save-me skipped/.test(l)), saveMe: await saveMeOpen(), endOfRun: await endOfRunOpen() };
    check('Death A: "Save me!" skipped -> end of run', a.log && !a.saveMe && a.endOfRun, JSON.stringify(a));
    await screenshot(ctx, 'death-nocoin-end-of-run.png');

    // Case B - Streamer Mode OFF: LS still pauses on death (pauseOnDeath), "Save me!" shown as usual.
    await page.evaluate(() => { (window as any).__thirdrail.settings.coinEndsRun = false; (window as any).__thirdrail.settings.streamerMode = false; });
    const skippedBefore = ctx.logs.filter((l) => /save-me skipped/.test(l)).length;
    await page.evaluate(() => (window as any).game.app.nav.toGame());
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await sleep(1500);
    const nB = ls.got.length;
    await dieNow();
    await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    await sleep(2500);
    check('Death B (Streamer Mode off): LS pause sent (pauseOnDeath)', ls.got.slice(nB).includes('pause'), JSON.stringify(ls.got.slice(nB)));
    const skippedAfter = ctx.logs.filter((l) => /save-me skipped/.test(l)).length;
    const b = { skippedLogs: skippedAfter - skippedBefore, saveMe: await saveMeOpen() };
    check('Death B: "Save me!" shown with Streamer Mode off', b.skippedLogs === 0 && b.saveMe, JSON.stringify(b));
    await screenshot(ctx, 'death-normal-saveme.png');
    await page.evaluate(() => { (window as any).__thirdrail.settings.coinEndsRun = true; (window as any).__thirdrail.settings.streamerMode = true; });

    await page.evaluate(() => (window as any).__thirdrail.track.clearForcing());
    const cleared = await page.evaluate(() => (window as any).__thirdrail.config().chunk);
    check('Track: forcing cleared (config back to default)', cleared === '', JSON.stringify(cleared));
    check('Track: no console errors / page errors', ctx.errors.length === 0, ctx.errors.slice(0, 5).join(' | '));
  } finally {
    saveLogs(ctx, 'console-track.log');
    await closeApp(ctx);
    ls.close();
  }
}

// ---------------------------------------------------------------- fixed seed determinism
interface SeedRun { cap: number; seed: number | null; prints: any[]; fps: number; state: number; distance: number }

/**
 * One real run: given frame-rate cap, optional seed. Test-only setup: god mode,
 * collisions/collection disabled (hero runs straight through), no-coin rule off,
 * so many chunks get generated with no input. Small window = faster software GL.
 */
async function seedRun(cap: number, seedValue: number | null, minChunks: number): Promise<SeedRun> {
  const ctx = await launch([`--window=480x320`, `--fps-cap=${cap}`], `profile-seed-${cap}-${seedValue ?? 'none'}`);
  try {
    const { page } = ctx;
    await waitGameIdle(ctx);
    await skipTutorial(ctx);
    await page.evaluate((sv) => {
      const tr = (window as any).__thirdrail;
      tr.settings.coinEndsRun = false;
      tr.settings.autokill = false;
      tr.config().god = true;
      // Isolate track generation from player interaction: the hero passes through
      // obstacles and collects nothing (a pickup grabbed at one frame rate and missed
      // at another, e.g. a jetpack, would legitimately change the following chunks).
      (window as any).game.physics.resolveHit = () => {};
      if (sv !== null) tr.seed().enable(sv); else tr.seed().disable();
    }, seedValue);
    await page.mouse.click(240, 210);
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 60000 });
    const samples: number[] = [];
    const t0 = Date.now();
    while (Date.now() - t0 < 420000) {
      await sleep(2000);
      const st = await page.evaluate(() => ({ n: (window as any).__thirdrail.runInfo.prints.length, fps: (window as any).__thirdrail.overlay.fps, state: (window as any).game.state }));
      samples.push(st.fps);
      if (st.n >= minChunks || st.state === 3) break;
    }
    const out = await page.evaluate(() => ({
      prints: (window as any).__thirdrail.runInfo.prints.map((p: any) => ({ ...p })),
      state: (window as any).game.state,
      distance: (window as any).game.stats.distance | 0,
    }));
    const fps = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 0;
    saveLogs(ctx, `console-seed-${cap}-${seedValue ?? 'none'}.log`);
    return { cap, seed: seedValue, fps, ...out };
  } finally {
    await closeApp(ctx);
  }
}

function comparePrints(a: any[], b: any[], n: number): string | null {
  for (let i = 0; i < n; i++) {
    const x = a[i], y = b[i];
    if (!x || !y) return `missing chunk #${i}`;
    if (x.name !== y.name || x.start !== y.start || x.hash !== y.hash) {
      return `chunk #${i}: ${x.name}@${x.start} fp=${x.hash} vs ${y.name}@${y.start} fp=${y.hash}`;
    }
  }
  return null;
}

async function phaseSeed() {
  const SEED = 424242;
  const MIN = 14;
  const runs: SeedRun[] = [];
  for (const cap of [30, 60, 0]) {
    const r = await seedRun(cap, SEED, MIN);
    runs.push(r);
    console.log(`  seed run cap=${cap || 'uncapped'}: ${r.prints.length} chunks, ~${r.fps.toFixed(1)} fps measured, distance ${r.distance}, state ${r.state}`);
  }
  fs.writeFileSync(path.join(outDir, 'seed-runs.json'), JSON.stringify(runs, null, 2));
  const n = Math.min(...runs.map((r) => r.prints.length));
  check('Seed: every run generated enough chunks to compare', n >= MIN, `min ${n} (need ${MIN})`);
  const fpsList = runs.map((r) => r.fps.toFixed(1)).join(' / ');
  check('Seed: runs had different frame rates', new Set(runs.map((r) => Math.round(r.fps / 3))).size >= 2, `measured ${fpsList} fps (caps 30 / 60 / uncapped)`);
  const d1 = comparePrints(runs[0].prints, runs[1].prints, n);
  const d2 = comparePrints(runs[0].prints, runs[2].prints, n);
  check(`Seed: identical chunks + variations, cap 30 vs 60 (${n} chunks)`, d1 === null, d1 ?? '');
  check(`Seed: identical chunks + variations, cap 30 vs uncapped (${n} chunks)`, d2 === null, d2 ?? '');
  check('Seed: generation drew from the seeded RNG', runs[0].prints.some((p) => p.draws > 0), `draws: ${runs[0].prints.slice(0, 8).map((p) => p.draws).join(',')}`);

  // Negative control: without a seed two runs must differ (proves the fingerprint is sensitive).
  const c1 = await seedRun(0, null, MIN);
  const c2 = await seedRun(0, null, MIN);
  const nc = Math.min(c1.prints.length, c2.prints.length, MIN);
  const dc = comparePrints(c1.prints, c2.prints, nc);
  check('Seed control: two unseeded runs differ', dc !== null, dc ?? 'identical (fingerprint not sensitive?)');
}

// ---------------------------------------------------------------- modes + F1 menu (UI only, no DevTools)
/*
 * Playwright's selector actions (click, waitForSelector, selectOption) wait on
 * actionability checks that never settle on thirdrail:// pages (same family of issue
 * as waitForURL / reload). So the UI is driven with real mouse clicks at the
 * element's on-screen position, and <select> changes like the browser does
 * (focus by click, set value, dispatch "change").
 */
async function uiClick(page: Page, selector: string) {
  const box = await page.evaluate((sel) => {
    const el = document.querySelector(sel) as HTMLElement | null;
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  }, selector);
  if (!box || !box.w || !box.h) throw new Error(`not visible: ${selector}`);
  await page.mouse.click(box.x, box.y);
  await sleep(250);
}
async function uiSelect(page: Page, selector: string, value: string) {
  await uiClick(page, selector);
  await page.keyboard.press('Escape').catch(() => {}); // close a native popup if one opened
  const ok = await page.evaluate(([sel, v]) => {
    const el = document.querySelector(sel) as HTMLSelectElement | null;
    if (!el || ![...el.options].some((o) => o.value === v)) return false;
    el.value = v;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, [selector, value] as const);
  if (!ok) throw new Error(`option ${value} not in ${selector}`);
  await sleep(250);
}
const menuIsOpen = (page: Page) => page.evaluate(() => !!document.querySelector('#tr-menu.open') && (window as any).__thirdrail.menu()?.open === true);
async function toggleMenu(page: Page, want: boolean) {
  await page.keyboard.press('F1');
  await page.waitForFunction((w) => (window as any).__thirdrail.menu()?.open === w, want, { timeout: 5000, polling: 100 });
}
async function phaseModes() {
  const ls = await mockLiveSplit();
  const ctx = await launch(['--vsync', `--livesplit=127.0.0.1:${ls.port}`], 'profile-modes');
  try {
    const { page } = ctx;
    await waitGameIdle(ctx);
    await skipTutorial(ctx);
    const badge = () => page.evaluate(() => ({ kind: document.getElementById('tr-badge')?.className, text: document.getElementById('tr-badge')?.textContent, frame: document.getElementById('tr-frame')?.className, title: document.title }));
    const cfgChunk = () => page.evaluate(() => (window as any).__thirdrail.config().chunk as string);
    const st = () => page.evaluate(() => (window as any).game.state as number);
    const placedAfterIntro = () => page.evaluate(() => ((window as any).__thirdrail.runInfo.chunks as string[]).filter((n) => n !== 'intro'));
    const waitChunks = (n: number) => page.waitForFunction((k) => (window as any).__thirdrail.runInfo.chunks.filter((x: string) => x !== 'intro').length >= k, n, { timeout: 60000, polling: 300 });
    const attempt = () => page.evaluate(() => (window as any).__thirdrail.runInfo.attempt as number);

    let b = await badge();
    check('Modes: boots in valid mode (green badge, no frame, title)', b.kind === 'valid' && b.frame === '' && /RUN VÁLIDA/.test(b.title), JSON.stringify(b));

    // F1 opens the menu; pick "Treino no coin" and a chunk with the mouse/keyboard only.
    await toggleMenu(page, true);
    check('Menu: F1 opens the menu', await menuIsOpen(page));
    await uiClick(page, '#tr-menu .modes button[data-m="practice"]');
    await uiSelect(page, '#tr-chunk', 'default_tunnel');
    await uiClick(page, '#tr-menu input[name=tr-rep][value="1"]');
    await sleep(500);
    check('Menu: practice chunk applied to the game config', (await cfgChunk()) === 'default_tunnel', await cfgChunk());
    await page.keyboard.press('KeyR'); // inside the menu: must NOT reach the game / quick reset
    await sleep(800);
    check('Menu: keys pressed while open do not reach the game', (await st()) === 0 && (await attempt()) === 0, `state=${await st()} attempt=${await attempt()}`);
    await screenshot(ctx, 'menu-practice.png');
    await toggleMenu(page, false);
    check('Menu: F1 closes the menu', !(await menuIsOpen(page)));
    b = await badge();
    check('Indicator: practice -> orange badge + frame + title', b.kind === 'practice' && b.frame === 'practice' && /TREINO/.test(b.title) && /default_tunnel/.test(b.text ?? ''), JSON.stringify(b));

    // Quick reset key starts the practice run on the chosen chunk.
    const lsBefore = ls.got.length;
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await waitChunks(3);
    let placed = await placedAfterIntro();
    check('Practice (repeat): every chunk is the chosen one', placed.length >= 3 && placed.every((n) => n === 'default_tunnel'), JSON.stringify(placed));
    check('Practice: LiveSplit receives nothing', ls.got.length === lsBefore, JSON.stringify(ls.got.slice(lsBefore)));
    await screenshot(ctx, 'practice-run.png');

    // Quick reset in the middle of a run -> new attempt, same chunk.
    const a1 = await attempt();
    await page.keyboard.press('KeyR');
    await page.waitForFunction((a) => (window as any).__thirdrail.runInfo.attempt > a && (window as any).game.state === 1, a1, { timeout: 30000 });
    await waitChunks(3);
    placed = await placedAfterIntro();
    check('Quick reset mid-run: new attempt on the chosen chunk', placed.length >= 3 && placed.every((n) => n === 'default_tunnel'), `attempt ${a1}->${await attempt()} ${JSON.stringify(placed)}`);

    // "Start on the chunk, then normal route".
    await toggleMenu(page, true);
    await uiClick(page, '#tr-menu input[name=tr-rep][value="0"]');
    await toggleMenu(page, false);
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await waitChunks(3);
    placed = await placedAfterIntro();
    check('Practice (start on): first chunk is the chosen one, then the normal route', placed[0] === 'default_tunnel' && placed.slice(1).some((n) => n !== 'default_tunnel') && (await cfgChunk()) === '', JSON.stringify(placed));

    // Seed mode from the menu.
    await toggleMenu(page, true);
    await uiClick(page, '#tr-menu .modes button[data-m="seed"]');
    await toggleMenu(page, false);
    b = await badge();
    const seedOn = await page.evaluate(() => (window as any).__thirdrail.seed().active);
    check('Indicator: seed mode -> purple badge + frame, seed active', b.kind === 'seed' && b.frame === 'seed' && seedOn && (await cfgChunk()) === '', JSON.stringify(b));

    // Back to a valid run: everything vanilla again, LiveSplit driven.
    await toggleMenu(page, true);
    await uiClick(page, '#tr-menu .modes button[data-m="valid"]');
    await toggleMenu(page, false);
    const vanilla = await page.evaluate(() => ({ chunk: (window as any).__thirdrail.config().chunk, route: (window as any).__thirdrail.config().route, seed: (window as any).__thirdrail.seed().active }));
    check('Valid mode: config and seed back to vanilla', vanilla.chunk === '' && vanilla.route === '' && !vanilla.seed, JSON.stringify(vanilla));
    const n0 = ls.got.length;
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await sleep(500);
    check('Valid run: LiveSplit gets reset + starttimer', ls.got.slice(n0).join(',') === 'reset,starttimer', JSON.stringify(ls.got.slice(n0)));
    b = await badge();
    check('Indicator: valid run -> green badge', b.kind === 'valid', JSON.stringify(b));

    // Tampering during a valid run is detected (config edited behind the client's back).
    await page.evaluate(() => { (window as any).__thirdrail.config().god = true; });
    await sleep(1200);
    b = await badge();
    const att = await page.evaluate(() => (window as any).__thirdrail.modes().attempt);
    const gate = await page.evaluate(() => (window as any).__thirdrail.modes().liveSplitAllowed());
    check('Validity: altered config in valid mode -> red INVÁLIDA, attempt flagged, LiveSplit gated', b.kind === 'invalid' && /god/.test(b.text ?? '') && !att.valid && !gate, JSON.stringify({ b, att, gate }));
    await screenshot(ctx, 'invalid-config.png');
    await page.evaluate(() => { (window as any).__thirdrail.config().god = false; });
    check('Modes: no console errors / page errors', ctx.errors.length === 0, ctx.errors.slice(0, 5).join(' | '));
  } finally {
    saveLogs(ctx, 'console-modes.log');
    await closeApp(ctx);
    ls.close();
  }
}

// ---------------------------------------------------------------- distribution (packaged app)
/**
 * Runs the PACKAGED app (electron-builder output, app.isPackaged = true) from a
 * fresh user profile: first-run download into <profile>/game-cache, file
 * verification + repair, recon on a new game version and its overlay warning.
 * Needs `npx electron-builder --linux dir` (the Windows installer itself is built on
 * a Windows runner, see .github/workflows/release.yml).
 */
async function launchPackaged(profile: string, extra: string[]): Promise<Ctx> {
  const exe = path.join(root, 'release', 'linux-unpacked', 'thirdrail');
  if (!fs.existsSync(exe)) throw new Error('packaged app missing: run `npx electron-builder --linux dir --publish never` first');
  const args = ['--software-gl', '--vsync', `--profile=${profile}`, ...extra];
  if (process.env.HTTPS_PROXY) args.push(`--proxy-server=${process.env.HTTPS_PROXY}`); // CI behind a proxy only
  if (process.platform === 'linux' && process.getuid?.() === 0) args.unshift('--no-sandbox');
  const app = await electron.launch({ executablePath: exe, args, env: { ...process.env, NODE_OPTIONS: '' }, timeout: 60000 });
  const logs: string[] = [];
  const errors: string[] = [];
  app.process().stdout?.on('data', (d) => logs.push(`main: ${String(d).trim()}`));
  app.process().stderr?.on('data', (d) => logs.push(`main-err: ${String(d).trim()}`));
  const page = await gamePage(app);
  page.on('console', (m) => { logs.push(`${m.type()}: ${m.text()}`); if (m.type() === 'error' && !IGNORED_ERRORS.some((r) => r.test(m.text()))) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return { app, page, logs, errors };
}

async function waitGamePage(ctx: Ctx, timeoutMs: number, onTick?: (st: any) => Promise<void>) {
  const t0 = Date.now();
  const view = () => ctx.app.windows().find((w) => /^(thirdrail|file):/.test(w.url()));
  while (!view()?.url().startsWith('thirdrail://')) {
    if (Date.now() - t0 > timeoutMs) throw new Error('game page never opened');
    const st = await view()?.evaluate(() => (window as any).__firstRunState?.()).catch(() => null);
    if (st?.error) throw new Error(`startup error: ${st.error}`);
    if (onTick) await onTick(st);
    await sleep(500);
  }
  ctx.page = view()!;
  await waitGameIdle(ctx);
}

async function phaseDist() {
  for (const d of ['win-unpacked', 'linux-unpacked']) {
    const dir = path.join(root, 'release', d);
    if (!fs.existsSync(dir)) continue;
    // win-unpacked here comes from `--win dir` (the NSIS installer is built on a Windows runner)
    const extra = d === 'win-unpacked' ? ['--no-update-config'] : [];
    const r = spawnSync(process.execPath, [path.join(__dirname, 'check-package.js'), dir, ...extra], { encoding: 'utf8' });
    check(`Dist: package ${d} has no game files + update config`, r.status === 0, r.stdout.split('\n').filter((l) => l.startsWith('FAIL')).join(' | '));
  }
  const profile = path.join(outDir, 'profile-dist');
  fs.rmSync(profile, { recursive: true, force: true });
  const cache = path.join(profile, 'game-cache');

  // 1. first run from an empty profile
  let ctx = await launchPackaged(profile, []);
  const seen = new Set<string>();
  let shot = false;
  try {
    await waitGamePage(ctx, 600000, async (st) => {
      if (!st) return;
      st.steps.forEach((c: string, i: number) => { if (c) seen.add(`${i}:${c}`); });
      if (!shot && /arquivos ·/.test(st.detail)) { shot = true; await screenshot(ctx, 'dist-firstrun-download.png').catch(() => { shot = false; }); }
    });
    const lo = await ctx.page.evaluate(() => (window as any).__thirdrail.launch);
    const builds = fs.existsSync(path.join(cache, 'builds')) ? fs.readdirSync(path.join(cache, 'builds')) : [];
    check('Dist first run: game downloaded into the user profile cache', builds.length === 1 && fs.existsSync(path.join(cache, 'builds', builds[0], 'index.html')), cache);
    check('Dist first run: startup screen showed download progress', shot && seen.has('1:active'), [...seen].join(','));
    check('Dist first run: files verified (SHA-256 manifest, integrity ok)', !!lo.integrity?.ok && fs.existsSync(path.join(cache, 'builds', builds[0], '.integrity.json')) && /^[0-9a-f]{64}$/.test(lo.game?.codeHash ?? ''), JSON.stringify({ ok: lo.integrity?.ok, codeHash: lo.game?.codeHash?.slice(0, 12) }));
    check('Dist first run: recon ran inside the packaged app (sandboxed deobfuscation)', lo.recon?.total === 33 && lo.recon.missing.length === 0 && lo.recon.ambiguous.length === 0, JSON.stringify(lo.recon));
    check('Dist: client version reported from the package', lo.client?.name === 'ThirdRail' && /^\d+\.\d+\.\d+/.test(lo.client?.version ?? ''), JSON.stringify(lo.client));
    // Read the updater state from the main process (its log line can be printed before Playwright attaches to stdout).
    const upd = await ctx.app.evaluate(async () => {
      for (let i = 0; i < 40; i++) { const u = (globalThis as any).__thirdrailUpdate; if (u && !['not-started', 'checking'].includes(u.phase)) return u; await new Promise((r) => setTimeout(r, 250)); }
      return (globalThis as any).__thirdrailUpdate;
    });
    check('Dist: auto-update check ran without breaking the app (no release published yet)', !!upd && upd.phase !== 'not-started' && upd.phase !== 'disabled' && upd.phase !== 'unavailable', JSON.stringify(upd));
    // the page knows the same state: F1 → "Atualização" line (never silent)
    await toggleMenu(ctx.page, true);
    const updLine = await ctx.page.evaluate(() => document.querySelector('#tr-update')?.parentElement?.textContent?.replace(/\s+/g, ' ').trim() ?? '');
    await toggleMenu(ctx.page, false);
    check('Dist: F1 menu shows the client version and the update status', updLine.includes(`ThirdRail ${upd?.current}`) && !/procurando|só no app/.test(updLine), updLine);
    const lsoOk = await ctx.app.evaluate(async () => {
      for (let i = 0; i < 120; i++) { const l = (globalThis as any).__thirdrailLso; if (l?.status === 'connected') return 'connected'; await new Promise((r) => setTimeout(r, 500)); }
      return (globalThis as any).__thirdrailLso?.status ?? 'none';
    });
    check('Dist: LiveSplit One panel loads and connects in the packaged app', lsoOk === 'connected', lsoOk);
    check('Dist first run: no console errors', ctx.errors.length === 0, ctx.errors.slice(0, 3).join(' | '));
  } finally { saveLogs(ctx, 'console-dist-firstrun.log'); await closeApp(ctx); }

  // 2. damaged / modified files are detected and repaired from the official source
  const ver = fs.readdirSync(path.join(cache, 'builds'))[0];
  const bdir = path.join(cache, 'builds', ver);
  const js = fs.readdirSync(path.join(bdir, 'assets')).find((f) => f.startsWith('grind-'))!;
  const asset = 'assets/animations-basic/catch.pk';
  fs.appendFileSync(path.join(bdir, 'assets', js), '\n/* tampered */\n');
  fs.truncateSync(path.join(bdir, asset), 100);
  ctx = await launchPackaged(profile, []);
  try {
    await waitGamePage(ctx, 300000);
    const lo = await ctx.page.evaluate(() => (window as any).__thirdrail.launch);
    const rep: string[] = lo.integrity?.repaired ?? [];
    check('Dist repair: modified JS + truncated asset detected and re-downloaded', rep.includes(`assets/${js}`) && rep.includes(asset) && lo.integrity.ok, JSON.stringify(lo.integrity));
    check('Dist repair: files restored on disk', !fs.readFileSync(path.join(bdir, 'assets', js), 'utf8').includes('tampered') && fs.statSync(path.join(bdir, asset)).size > 100);
  } finally { saveLogs(ctx, 'console-dist-repair.log'); await closeApp(ctx); }

  // 3a. new game version, integration intact -> info banner
  const statePath = path.join(profile, 'thirdrail-state.json');
  fs.writeFileSync(statePath, JSON.stringify({ lastGameVersion: 'previous-version' }));
  ctx = await launchPackaged(profile, ['--offline']);
  try {
    await waitGamePage(ctx, 300000);
    await sleep(1000);
    const w = await ctx.page.evaluate(() => ({ cls: document.getElementById('tr-warn')?.className, text: document.getElementById('tr-warn')?.textContent }));
    check('Dist new version (intact): overlay says integration OK', w.cls === 'info' && /Versão nova do jogo detectada.*OK \(33\/33\)/.test(w.text ?? ''), JSON.stringify(w));
  } finally { await closeApp(ctx); }

  // 3b. new game version where a hook target disappeared -> warning names it
  const fake = '00000000-0000-4000-8000-000000000000';
  fs.cpSync(bdir, path.join(cache, 'builds', fake), { recursive: true });
  fs.cpSync(path.join(cache, 'recon', ver, 'assets'), path.join(cache, 'recon', fake, 'assets'), { recursive: true });
  const idx = fs.readdirSync(path.join(cache, 'recon', fake, 'assets')).find((f) => f.startsWith('index-'))!;
  const ip = path.join(cache, 'recon', fake, 'assets', idx);
  fs.writeFileSync(ip, fs.readFileSync(ip, 'utf8').replace('async toGameover(', 'async toGameoverRenamed('));
  fs.writeFileSync(path.join(cache, 'current.json'), JSON.stringify({ versionId: fake }));
  fs.writeFileSync(statePath, JSON.stringify({ lastGameVersion: ver }));
  ctx = await launchPackaged(profile, ['--offline']);
  try {
    await waitGamePage(ctx, 300000);
    await sleep(1000);
    const w = await ctx.page.evaluate(() => ({ cls: document.getElementById('tr-warn')?.className, text: document.getElementById('tr-warn')?.textContent }));
    check('Dist new version (broken): overlay warns and names the missing target', w.cls === 'warn' && /Versão nova do jogo/.test(w.text ?? '') && /nav-toGameover/.test(w.text ?? ''), JSON.stringify(w));
    await screenshot(ctx, 'dist-recon-warning.png');
  } finally {
    saveLogs(ctx, 'console-dist-recon.log');
    await closeApp(ctx);
    fs.writeFileSync(path.join(cache, 'current.json'), JSON.stringify({ versionId: ver }));
  }
}

// ---------------------------------------------------------------- run files (.trrun)
function runCli(file: string, ...extra: string[]) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'trrun.js'), file, ...extra], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

async function phaseRuns() {
  const profileName = 'profile-runs';
  const ctx = await launch(['--vsync'], profileName);
  const runsDir = path.join(outDir, profileName, 'runs');
  const listRuns = () => (fs.existsSync(runsDir) ? fs.readdirSync(runsDir).filter((f) => f.endsWith('.trrun')).sort() : []);
  try {
    const { page } = ctx;
    await waitGameIdle(ctx);
    await skipTutorial(ctx);
    const launchOpts = await page.evaluate(() => (window as any).__thirdrail.launch);
    const waitNewRun = async (before: number) => {
      const t0 = Date.now();
      while (listRuns().length <= before) { if (Date.now() - t0 > 30000) throw new Error('run file not written'); await sleep(300); }
      const f = listRuns().filter((x) => !before || true).map((x) => ({ x, m: fs.statSync(path.join(runsDir, x)).mtimeMs })).sort((a, b) => b.m - a.m)[0].x;
      return { file: path.join(runsDir, f), doc: JSON.parse(fs.readFileSync(path.join(runsDir, f), 'utf8')) };
    };
    const endRun = async () => {
      // natural death first; if the hero survives too long, die through the game's own death path
      await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 40000, polling: 300 })
        .catch(() => page.evaluate(() => (window as any).game.hero.player.die('validate')));
      await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    };

    // 1. a valid run with real inputs
    let n = listRuns().length;
    await page.mouse.click(640, 520);
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowUp']) { await sleep(400); await page.keyboard.press(k); }
    await endRun();
    let { file, doc } = await waitNewRun(n);
    const keys = doc.events.filter((e: any) => e.type === 'key');
    const ts = doc.events.map((e: any) => e.t);
    check('Runs: .trrun written for a valid run', doc.format === 'thirdrail-run' && doc.run.mode === 'valid' && doc.run.valid === true, `${path.basename(file)} reasons=${JSON.stringify(doc.run.invalidReasons)}`);
    check('Runs: client + game identity (version and code hash match the app)', doc.client.name === 'ThirdRail' && doc.game.versionId === launchOpts.game.versionId && doc.game.codeHash === launchOpts.game.codeHash && doc.game.filesIntact === true, JSON.stringify(doc.game).slice(0, 140));
    check('Runs: inputs recorded with timestamps', keys.length >= 6 && keys.every((e: any) => e.t > 0) && ts.every((t: number, i: number) => i === 0 || t >= ts[i - 1]), `${keys.length} key events, first t=${keys[0]?.t}`);
    check('Runs: chunks, coins/death and end recorded', doc.events.filter((e: any) => e.type === 'chunk').length >= 3 && doc.events.some((e: any) => e.type === 'death') && doc.events.at(-1).type === 'end' && doc.run.durationMs > 0, `chunks=${doc.run.chunks} end=${doc.run.end} coins=${doc.run.coins} t=${doc.run.durationMs}ms`);
    let cli = runCli(file);
    check('Runs CLI: valid run -> VÁLIDA, signature intact (exit 0)', cli.code === 0 && /VÁLIDA/.test(cli.out) && /íntegra/.test(cli.out), cli.out.split('\n').slice(2, 4).join(' | '));
    const toast = await page.evaluate(() => document.getElementById('tr-toast')?.textContent ?? '');
    check('Runs: overlay confirms the saved run', /Run salva — VÁLIDA/.test(toast), toast);
    const validFile = file;

    // 2. practice run -> invalid in the file
    await toggleMenu(page, true);
    await uiClick(page, '#tr-menu .modes button[data-m="practice"]');
    await uiSelect(page, '#tr-chunk', 'default_tunnel');
    await toggleMenu(page, false);
    n = listRuns().length;
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await sleep(1500);
    await page.evaluate(() => (window as any).game.hero.player.die('validate'));
    await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    ({ file, doc } = await waitNewRun(n));
    check('Runs: practice run marked invalid in the file', doc.run.mode === 'practice' && doc.run.valid === false && doc.run.invalidReasons.includes('modo treino') && doc.events.some((e: any) => e.type === 'chunk' && e.forced), JSON.stringify(doc.run.invalidReasons));
    cli = runCli(file);
    check('Runs CLI: practice run -> INVÁLIDA (exit 1)', cli.code === 1 && /INVÁLIDA/.test(cli.out), cli.out.split('\n').slice(2, 3).join(''));

    // 3. valid mode but a chunk forced behind the client's back -> invalid
    await toggleMenu(page, true);
    await uiClick(page, '#tr-menu .modes button[data-m="valid"]');
    await toggleMenu(page, false);
    await page.evaluate(() => { (window as any).__thirdrail.config().chunk = 'default_epic'; });
    n = listRuns().length;
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await sleep(1500);
    await page.evaluate(() => (window as any).game.hero.player.die('validate'));
    await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    ({ file, doc } = await waitNewRun(n));
    check('Runs: forced chunk in valid mode -> file invalid (trecho forçado)', doc.run.mode === 'valid' && doc.run.valid === false && doc.run.invalidReasons.some((r: string) => /forçad/.test(r)), JSON.stringify(doc.run.invalidReasons));
    await page.evaluate(() => { (window as any).__thirdrail.config().chunk = ''; });

    // 4. manual edits are detected
    const tampered = path.join(runsDir, 'zz_editada_manualmente.trrun');
    const td = JSON.parse(fs.readFileSync(validFile, 'utf8'));
    td.run.coins = 0; td.run.durationMs += 5000;
    fs.writeFileSync(tampered, JSON.stringify(td));
    cli = runCli(tampered);
    check('Runs CLI: edited file -> NÃO CONFIÁVEL / ADULTERADA (exit 2)', cli.code === 2 && /ADULTERADA/.test(cli.out), cli.out.split('\n').slice(2, 4).join(' | '));
    const unsigned = path.join(outDir, 'sem_assinatura.trrun');
    delete td.integrity; fs.writeFileSync(unsigned, JSON.stringify(td));
    cli = runCli(unsigned);
    check('Runs CLI: unsigned file -> NÃO CONFIÁVEL (exit 2)', cli.code === 2 && /ausente/.test(cli.out), '');

    // 5. in-client viewer
    await toggleMenu(page, true);
    await page.waitForFunction(() => document.querySelectorAll('#tr-runs li[data-run]').length >= 4, undefined, { timeout: 10000, polling: 200 });
    const rows = await page.evaluate(() => [...document.querySelectorAll('#tr-runs li[data-run]')].map((li) => [(li as HTMLElement).dataset.run, li.querySelector('.verdict')?.textContent]));
    check('Viewer: run list in the F1 menu with verdicts', rows.some((r) => r[1] === 'VÁLIDA') && rows.some((r) => r[1] === 'INVÁLIDA') && rows.some((r) => r[1] === 'NÃO CONFIÁVEL'), JSON.stringify(rows));
    await uiClick(page, `#tr-runs li[data-run="${path.basename(validFile)}"]`);
    await page.waitForFunction(() => document.querySelector('#tr-viewer.open'), undefined, { timeout: 5000, polling: 100 });
    const view = await page.evaluate(() => document.querySelector('#tr-viewer')?.textContent ?? '');
    check('Viewer: opens the run summary (verdict, signature, time, game)', /VÁLIDA/.test(view) && /íntegra/.test(view) && /Tempo \(timer\)/.test(view) && /igual ao jogo instalado aqui/.test(view), view.slice(0, 160));
    const geo = await page.evaluate(() => { const v = document.getElementById('tr-viewer')!; const r = v.getBoundingClientRect(); return { display: getComputedStyle(v).display, w: r.width, h: r.height, parent: v.parentElement?.id, top: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('#tr-viewer') ? 'viewer' : 'other' }; });
    check('Viewer: summary panel is on top of the screen', geo.display === 'flex' && geo.w > 0 && geo.top === 'viewer', JSON.stringify(geo));
    await sleep(1000); // let the compositor paint (software GL is slow)
    await screenshot(ctx, 'run-viewer.png');
    check('Runs: no console errors / page errors', ctx.errors.length === 0, ctx.errors.slice(0, 3).join(' | '));
  } finally {
    saveLogs(ctx, 'console-runs.log');
    await closeApp(ctx);
  }
}

// ---------------------------------------------------------------- "Modified by TR": precise train rear
async function phaseHitbox() {
  const ls = await mockLiveSplit();
  const profileName = 'profile-hitbox';
  const ctx = await launch(['--vsync', `--livesplit=127.0.0.1:${ls.port}`], profileName);
  const runsDir = path.join(outDir, profileName, 'runs');
  try {
    const { page } = ctx;
    await waitGameIdle(ctx);
    await skipTutorial(ctx);
    // turn the option on through the F1 menu
    await toggleMenu(page, true);
    await uiClick(page, '#tr-trainrear');
    await toggleMenu(page, false);
    const b = await page.evaluate(() => ({ kind: document.getElementById('tr-badge')?.className, text: document.getElementById('tr-badge')?.textContent, title: document.title }));
    check('Hitbox: option on -> "Modified by TR" badge (not invalid)', b.kind === 'modified' && /Modified by TR/.test(b.text ?? '') && /Modified by TR/.test(b.title), JSON.stringify(b));

    const n0 = ls.got.length;
    await page.mouse.click(640, 520);
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await page.waitForFunction(() => (window as any).__thirdrail.runInfo.chunks.filter((c: string) => c !== 'intro').length >= 3, undefined, { timeout: 30000, polling: 300 });
    await sleep(500);
    check('Hitbox: LiveSplit still driven (valid run, modified)', ls.got.slice(n0).join(',') === 'reset,starttimer', JSON.stringify(ls.got.slice(n0)));
    const geo = await page.evaluate(() => {
      const cars = (window as any).game.level.entities.filter((e: any) => 'wagonModelName' in e && e.active);
      const models = (window as any).__thirdrail.trainRear().stats.models;
      return { models, cars: cars.map((c: any) => ({ x: c.body.x, front: c.body.front, back: c.body.back, depth: c.body.depth, trim: c.__trTrimmed || 0, model: c.__trModel })) };
    });
    const trimmed = geo.cars.filter((c: any) => c.trim > 0);
    const isLast = (c: any) => !geo.cars.some((o: any) => o !== c && Math.abs(o.x - c.x) < 1 && Math.abs(o.back - c.front) < 4 + c.trim);
    const exact = trimmed.every((c: any) => Math.abs(c.depth - (58 - (geo.models[c.model] ?? NaN))) < 0.01);
    check('Hitbox: models measured (rear overhang per model)', Object.keys(geo.models).length > 0, JSON.stringify(geo.models));
    check('Hitbox: some last cars trimmed, exactly to the visible model', trimmed.length > 0 && exact, `${trimmed.length}/${geo.cars.length} cars trimmed: ${JSON.stringify(trimmed.slice(0, 3))}`);
    check('Hitbox: only the LAST car of a train is trimmed', trimmed.every(isLast), '');
    check('Hitbox: every other car keeps the original 58-deep box', geo.cars.filter((c: any) => !c.trim).every((c: any) => c.depth === 58), '');
    await page.evaluate(() => (window as any).game.hero.player.die('validate'));
    await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    const t0 = Date.now();
    while (!(fs.existsSync(runsDir) && fs.readdirSync(runsDir).some((f) => f.endsWith('.trrun')))) { if (Date.now() - t0 > 30000) throw new Error('no run file'); await sleep(300); }
    const f = path.join(runsDir, fs.readdirSync(runsDir).find((x) => x.endsWith('.trrun'))!);
    const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
    const cli = runCli(f);
    check('Hitbox: .trrun valid + modification declared, verdict MODIFIED BY TR (exit 3)',
      doc.run.valid === true && (doc.run.modifications ?? []).some((m: string) => /traseira dos trens/.test(m)) && cli.code === 3 && /MODIFIED BY TR/.test(cli.out),
      `${JSON.stringify(doc.run.modifications)} exit=${cli.code}`);
    await screenshot(ctx, 'hitbox-modified.png');

    // option off -> next attempt has no trimmed car (reused cars restored to 58)
    await toggleMenu(page, true);
    await uiClick(page, '#tr-trainrear');
    await toggleMenu(page, false);
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await page.waitForFunction(() => (window as any).__thirdrail.runInfo.chunks.filter((c: string) => c !== 'intro').length >= 3, undefined, { timeout: 30000, polling: 300 });
    await sleep(500);
    const off = await page.evaluate(() => {
      const cars = (window as any).game.level.entities.filter((e: any) => 'wagonModelName' in e && e.active);
      return { n: cars.length, bad: cars.filter((c: any) => c.body.depth !== 58).length, badge: document.getElementById('tr-badge')?.className };
    });
    check('Hitbox: option off -> all cars back to 58, badge RUN VÁLIDA', off.n > 0 && off.bad === 0 && off.badge === 'valid', JSON.stringify(off));
    check('Hitbox: no console errors / page errors', ctx.errors.length === 0, ctx.errors.slice(0, 3).join(' | '));
  } finally {
    saveLogs(ctx, 'console-hitbox.log');
    await closeApp(ctx);
    ls.close();
  }
}

// ---------------------------------------------------------------- Streamer Mode (game Settings panel)
async function phaseStreamer() {
  const ls = await mockLiveSplit();
  const profileName = 'profile-streamer';
  const ctx = await launch(['--vsync', `--livesplit=127.0.0.1:${ls.port}`], profileName);
  const runsDir = path.join(outDir, profileName, 'runs');
  const newestRun = () => {
    const f = fs.readdirSync(runsDir).filter((x) => x.endsWith('.trrun')).map((x) => ({ x, m: fs.statSync(path.join(runsDir, x)).mtimeMs })).sort((a, b) => b.m - a.m)[0];
    return JSON.parse(fs.readFileSync(path.join(runsDir, f.x), 'utf8'));
  };
  try {
    const { page } = ctx;
    await waitGameIdle(ctx);
    await skipTutorial(ctx);
    const rowInfo = () => page.evaluate(() => {
      const r = (window as any).__thirdrail.streamer()?.row();
      if (!r) return null;
      const b = r.getBounds();
      return { title: r.title?.text, sub: r.subtitle?.text, x: b.x + b.width * 0.25, y: b.y + b.height / 2, w: b.width, h: b.height, setting: (window as any).__thirdrail.settings.streamerMode };
    });
    const settingsOpen = () => page.evaluate(() => (window as any).game.app.settings._opened === true);

    // the game's gear button opens its Settings panel, where our row lives
    await page.mouse.click(47, 47);
    await page.waitForFunction(() => (window as any).game.app.settings._opened === true, undefined, { timeout: 10000, polling: 200 });
    await sleep(800);
    let r = await rowInfo();
    check('Streamer: "Streamer Mode" row inside the game Settings panel (default ON)', !!r && r.title === 'Streamer Mode' && r.sub === 'On' && r.setting === true && r.w > 0, JSON.stringify(r));
    await screenshot(ctx, 'streamer-settings-on.png');
    await page.mouse.click(r!.x, r!.y);
    await sleep(600);
    r = await rowInfo();
    check('Streamer: tapping the row switches it OFF', !!r && r.sub === 'Off' && r.setting === false, JSON.stringify(r));
    await page.mouse.click(r!.x, r!.y);
    await sleep(600);
    r = await rowInfo();
    check('Streamer: tapping again switches it back ON', !!r && r.sub === 'On' && r.setting === true, JSON.stringify(r));
    await page.evaluate(() => (window as any).game.app.settings.close());
    await sleep(500);
    check('Streamer: Settings panel closes normally', !(await settingsOpen()));

    // ON: no hoverboard, no "Save me!"
    await page.mouse.click(640, 520);
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await page.waitForFunction(() => (window as any).__thirdrail.timer.state === 'running', undefined, { timeout: 10000 });
    await sleep(2500);
    const boardOn = await page.evaluate(() => { const h = (window as any).game.hero.hoverboard; h.onDoubleTap(); return h.isOn(); });
    check('Streamer ON: double tap does not start the hoverboard', boardOn === false);
    await page.evaluate(() => (window as any).game.hero.player.die('validate'));
    await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    await sleep(2500);
    const endOn = await page.evaluate(() => ({ saveMe: (window as any).game.app.saveme._opened === true, end: (window as any).game.app.gameover._opened === true || (window as any).game.app.highScoreScreen._opened === true }));
    check('Streamer ON: no "Save me!", straight to the end of the run', !endOn.saveMe && endOn.end, JSON.stringify(endOn));
    check('Streamer ON: recorded in the .trrun (run still valid)', newestRun().run.rules.streamerMode === true && newestRun().run.valid === true, JSON.stringify(newestRun().run.rules));

    // OFF (switched through the game panel again): hoverboard + "Save me!" back, revive resumes LiveSplit
    await page.evaluate(() => (window as any).game.app.nav.toGameover ? null : null);
    await page.mouse.click(47, 47).catch(() => {});
    const opened = await page.waitForFunction(() => (window as any).game.app.settings._opened === true, undefined, { timeout: 4000, polling: 200 }).then(() => true).catch(() => false);
    if (!opened) await page.evaluate(() => (window as any).game.app.settings.open());
    await sleep(800);
    r = await rowInfo();
    await page.mouse.click(r!.x, r!.y);
    await sleep(600);
    check('Streamer: switched OFF from the panel', (await rowInfo())?.setting === false);
    await page.evaluate(() => (window as any).game.app.settings.close());
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await page.waitForFunction(() => (window as any).__thirdrail.timer.state === 'running', undefined, { timeout: 10000 });
    await sleep(2500);
    const boardOff = await page.evaluate(() => { const h = (window as any).game.hero.hoverboard; h.onDoubleTap(); return h.isOn(); });
    check('Streamer OFF: double tap starts the hoverboard', boardOff === true);
    const n0 = ls.got.length;
    // first hit only breaks the board, the second one kills
    await page.evaluate(() => (window as any).game.hero.player.die('validate'));
    await sleep(300);
    await page.evaluate(() => (window as any).game.hero.player.die('validate'));
    await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    await page.waitForFunction(() => (window as any).game.app.saveme._opened === true, undefined, { timeout: 8000, polling: 200 }).catch(() => {});
    const saveMe = await page.evaluate(() => (window as any).game.app.saveme._opened === true);
    check('Streamer OFF: "Save me!" offered after death', saveMe);
    await page.evaluate(() => (window as any).game.app.saveme.reviveWithKeys());
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 15000 }).catch(() => {});
    await sleep(800);
    const after = { state: await page.evaluate(() => (window as any).game.state), timer: await page.evaluate(() => (window as any).__thirdrail.timer.state), ls: ls.got.slice(n0) };
    check('Streamer OFF: revive resumes LiveSplit and the HUD timer', after.state === 1 && after.timer === 'running' && after.ls.join(',') === 'pause,resume', JSON.stringify(after));
    await screenshot(ctx, 'streamer-off-revived.png');
    check('Streamer: no console errors / page errors', ctx.errors.length === 0, ctx.errors.slice(0, 3).join(' | '));
  } finally {
    saveLogs(ctx, 'console-streamer.log');
    await closeApp(ctx);
    ls.close();
  }
}

// ---------------------------------------------------------------- LiveSplit One inside ThirdRail
async function phaseLso() {
  const ctx = await launch(['--vsync', '+lso', '--livesplit=off'], 'profile-lso');
  try {
    const { page, app } = ctx;
    await waitGameIdle(ctx);
    await skipTutorial(ctx);
    const lsoStatus = () => app.evaluate(() => (globalThis as any).__thirdrailLso?.status);
    const events = () => app.evaluate(() => ((globalThis as any).__thirdrailLso?.received ?? []).filter((m: string) => m.startsWith('{"event"')).map((m: string) => JSON.parse(m).event));
    const ask = async (command: string) => {
      const n = await app.evaluate(() => (globalThis as any).__thirdrailLso.received.length);
      await app.evaluate((_e, c) => (globalThis as any).__thirdrailLso.sendRaw({ command: c }), command);
      for (let i = 0; i < 20; i++) {
        await sleep(150);
        const r = await app.evaluate((_e, k) => (globalThis as any).__thirdrailLso.received.slice(k).find((m: string) => m.startsWith('{"success"')), n);
        if (r) return JSON.parse(r).success;
      }
      return null;
    };
    for (let i = 0; i < 120 && (await lsoStatus()) !== 'connected'; i++) await sleep(500);
    check('LSO: official LiveSplit One loads in the side panel and auto-connects', (await lsoStatus()) === 'connected', String(await lsoStatus()));
    const contentW = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().find((w) => w.isVisible())!.getContentSize()[0]);
    const contentH = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().find((w) => w.isVisible())!.getContentSize()[1]);
    const ov = () => app.evaluate(() => { const v = (globalThis as any).__thirdrailLso.view; return { ...v.getBounds(), visible: v.getVisible() }; });
    const lsoPage = app.windows().find((w) => /livesplit\.org/.test(w.url()))!;
    const lsoUi = () => lsoPage.evaluate(() => ({
      buttonsShown: [...document.querySelectorAll('button')].filter((b) => getComputedStyle(b).display !== 'none' && b.getBoundingClientRect().width > 0).length,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      controlButtonsSetting: (() => { const r = [...document.querySelectorAll('tr')].find((x) => /Show Control Buttons/.test((x as HTMLElement).innerText)); return r ? (r.querySelector('input[type=checkbox]') as HTMLInputElement)?.checked : 'n/a'; })(),
    }));
    await sleep(1500);
    const gw = await page.evaluate(() => innerWidth);
    let b = await ov();
    check('LSO overlay: the game uses the whole window', gw === contentW, `game innerWidth=${gw}, window ${contentW}`);
    check('LSO overlay: bottom-right corner, medium timer-shaped box (300x110)', b.visible && b.width === 300 && b.height === 110 && b.x === contentW - 312 && b.y === contentH - 122, JSON.stringify(b));
    // compact layout written into LiveSplit One's own storage on first run
    // (bounded: a LiveSplit One page that is reloading may never answer executeJavaScript)
    const storedLayout = () => Promise.race([sleep(8000).then(() => 'TIMEOUT'), app.evaluate(async () => (globalThis as any).__thirdrailLso.view.webContents.executeJavaScript(
      `new Promise((res) => { const r = indexedDB.open('LiveSplit', 2); r.onsuccess = () => { const g = r.result.transaction('settings').objectStore('settings').get('layout'); g.onsuccess = () => { res(g.result ? JSON.stringify(g.result) : null); r.result.close(); }; }; })`, true))]);
    const lay0 = await storedLayout();
    check('LSO compact layout: first run writes a Timer-only layout as tall as the box', lay0 === JSON.stringify({ components: [{ Timer: { height: 110 } }], general: {} }) && (await lsoStatus()) === 'connected', String(lay0));
    const ui = await lsoUi();
    check('LSO overlay: only the timer (LiveSplit One buttons hidden, transparent page)', ui.buttonsShown === 0 && /rgba\(0, 0, 0, 0\)|transparent/.test(ui.bodyBg), JSON.stringify(ui));
    await sleep(800);
    const hud = await page.evaluate(() => ({ status: document.getElementById('tr-status')?.textContent, timer: getComputedStyle(document.getElementById('tr-timer')!).display }));
    check('LSO: HUD says LiveSplit One connected, corner timer hidden', /LiveSplit One: conectado/.test(hud.status ?? '') && hud.timer === 'none', JSON.stringify(hud));

    // A real valid run drives LiveSplit One
    const e0 = (await events()).length;
    await page.mouse.click(640, 420);
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await sleep(1200);
    check('LSO: run start -> LiveSplit One Started and Running', (await events()).slice(e0).includes('Started') && (await ask('getCurrentState'))?.state === 'Running', JSON.stringify((await events()).slice(e0)));
    await page.evaluate(() => (window as any).game.hero.player.die('validate'));
    await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    await sleep(1000);
    check('LSO: death -> LiveSplit One Paused', (await events()).slice(e0).includes('Paused') && (await ask('getCurrentState'))?.state === 'Paused', JSON.stringify((await events()).slice(e0)));
    await page.keyboard.press('F2');
    await sleep(1000);
    check('LSO: F2 -> LiveSplit One Reset (no blocking question)', (await events()).slice(e0).includes('Reset') && (await ask('getCurrentState'))?.state === 'NotRunning', JSON.stringify((await events()).slice(e0)));

    // In-game pause option
    await page.evaluate(() => { (window as any).__thirdrail.settings.pauseOnGamePause = true; });
    const e1 = (await events()).length;
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await page.waitForFunction(() => (window as any).__thirdrail.timer.state === 'running', undefined, { timeout: 10000 });
    await sleep(800);
    await page.evaluate(() => (window as any).game.pause());
    await sleep(800);
    await page.evaluate(() => (window as any).game.resume(0));
    await sleep(800);
    const ev = (await events()).slice(e1);
    check('LSO: game pause/resume -> LiveSplit One Paused/Resumed (option on)', ev.includes('Paused') && ev.includes('Resumed') && (await ask('getCurrentState'))?.state === 'Running', JSON.stringify(ev));

    // whole-window picture (game + overlay) for the docs
    await screenshot(ctx, 'lso-game.png');
    await screenshot(ctx, 'lso-overlay.png', 'lso');
    b = await ov();
    spawnSync('convert', [path.join(outDir, 'lso-game.png'), path.join(outDir, 'lso-overlay.png'), '-geometry', `+${b.x}+${b.y}`, '-composite', path.join(outDir, 'lso-window.png')]);

    // F4: LiveSplit One's full app, centred and large, to edit splits / layout
    await page.keyboard.press('F4');
    await sleep(1200);
    const e = await ov();
    const eui = await lsoUi();
    check('LSO F4: edit mode = full LiveSplit One, centred and large', e.visible && e.width >= 600 && e.height >= 500 && eui.buttonsShown > 3, JSON.stringify({ e, buttons: eui.buttonsShown }));
    await screenshot(ctx, 'lso-edit.png', 'lso');
    await page.keyboard.press('F4');
    await sleep(1200);
    const back = await ov();
    check('LSO F4 again: back to the corner overlay', back.width === 300 && back.height === 110 && (await lsoUi()).buttonsShown === 0, JSON.stringify(back));

    // F3 hides / shows
    await page.keyboard.press('F3');
    await sleep(800);
    const hidden = { v: (await ov()).visible, timer: await page.evaluate(() => getComputedStyle(document.getElementById('tr-timer')!).display) };
    await page.keyboard.press('F3');
    await sleep(800);
    check('LSO F3: hides the overlay (corner timer back) and shows it again', hidden.v === false && hidden.timer !== 'none' && (await ov()).visible === true, JSON.stringify(hidden));

    // position / size from the F1 menu settings; the compact layout follows the size
    const waitConnected = async () => { await sleep(1500); for (let i = 0; i < 60 && (await lsoStatus()) !== 'connected'; i++) await sleep(500); };
    await page.evaluate(() => (window as any).thirdrailNative.setLiveSplitOneOverlay({ corner: 'tl', size: 'L' }));
    await waitConnected();
    const tl = await ov();
    const lay1 = await storedLayout();
    check('LSO config: top-left, large (400x150), timer height follows (150)', tl.x === 12 && tl.y === 12 && tl.width === 400 && tl.height === 150
      && lay1 === JSON.stringify({ components: [{ Timer: { height: 150 } }], general: {} }) && (await lsoStatus()) === 'connected', JSON.stringify({ tl, lay1 }));
    // a layout the user made (F4) is never overwritten by a size change...
    const custom = JSON.stringify({ components: [{ Title: {} }, { Timer: { height: 50 } }], general: {} });
    await Promise.race([sleep(8000), app.evaluate(async (_e, c) => (globalThis as any).__thirdrailLso.view.webContents.executeJavaScript(
      "new Promise((res) => { const r = indexedDB.open('LiveSplit', 2); r.onsuccess = () => { const tx = r.result.transaction('settings', 'readwrite'); tx.objectStore('settings').put(" + c + ", 'layout'); tx.oncomplete = () => { res(1); r.result.close(); }; }; })", true), custom)]);
    await page.evaluate(() => (window as any).thirdrailNative.setLiveSplitOneOverlay({ size: 'S' }));
    await waitConnected();
    const lay2 = await storedLayout();
    check('LSO compact layout: a user-made layout is not overwritten by a size change', lay2 === custom, String(lay2));
    // ...but the F1 button brings the compact one back
    await page.evaluate(() => (window as any).thirdrailNative.compactLiveSplitOneLayout());
    await waitConnected();
    const lay3 = await storedLayout();
    check('LSO compact layout: F1 button re-applies it (timer height 80 for S)', lay3 === JSON.stringify({ components: [{ Timer: { height: 80 } }], general: {} }) && (await lsoStatus()) === 'connected', String(lay3));
    await page.evaluate(() => (window as any).thirdrailNative.setLiveSplitOneOverlay({ corner: 'br', size: 'M' }));
    await waitConnected();
    check('LSO: no console errors / page errors (game page)', ctx.errors.length === 0, ctx.errors.slice(0, 3).join(' | '));
  } finally {
    saveLogs(ctx, 'console-lso.log');
    await closeApp(ctx);
  }
}

// Playwright auto-dismisses beforeunload dialogs; when the page already went away it rejects internally
// ("No dialog is showing") with nobody to catch it. That race is harmless: log it instead of dying.
process.on('unhandledRejection', (e) => {
  if (/handleJavaScriptDialog/.test(String(e))) { console.log(`  (ignored dialog race: ${String(e).split('\n')[0]})`); return; }
  console.error('unhandled rejection:', e);
  check('unhandled rejection', false, String(e));
});

(async () => {
  const phases:[string, () => Promise<void>][] = [['1', phase1], ['ls', phaseLiveSplit], ['track', phaseTrack], ['seed', phaseSeed], ['modes', phaseModes], ['dist', phaseDist], ['runs', phaseRuns], ['hitbox', phaseHitbox], ['streamer', phaseStreamer], ['lso', phaseLso]];
  for (const [name, fn] of phases) {
    if (!wants(name)) continue;
    try { await fn(); } catch (e) { check(`phase ${name} crashed`, false, String(e)); }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Logs/screenshots: test-results/`);
  process.exit(failed.length ? 1 : 0);
})();
