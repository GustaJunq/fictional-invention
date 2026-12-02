/**
 * Headless validation with Playwright driving the real Electron app.
 *
 *   npm run validate                    # all checks
 *   npm run validate -- --phase=1       # wrapper / overlay
 *   npm run validate -- --phase=ls      # hooks + LiveSplit rules (mock LiveSplit server)
 *   npm run validate -- --phase=track   # native track forcing (config.chunk) + save-me skip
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

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.SSC_UNDER_XVFB) {
  const r = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', process.execPath, __filename, ...process.argv.slice(2)], {
    stdio: 'inherit', env: { ...process.env, SSC_UNDER_XVFB: '1' },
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
  const args = [root, '--software-gl', '--offline', `--profile=${profileDir}`, ...extraArgs];
  if (process.platform === 'linux' && process.getuid?.() === 0) args.unshift('--no-sandbox');
  const app = await electron.launch({ executablePath: electronPath, args, env: { ...process.env, NODE_OPTIONS: '' }, timeout: 60000 });
  const logs: string[] = [];
  const errors: string[] = [];
  let page = await app.firstWindow();
  page.on('console', (m) => {
    const t = m.text();
    logs.push(`${m.type()}: ${t}`);
    if (m.type() === 'error' && !IGNORED_ERRORS.some((r) => r.test(t))) errors.push(t);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  // (waitForURL does not settle for custom schemes; poll. Loading screen and game share the window.)
  for (const t = Date.now(); !page.url().startsWith('ssc://'); ) {
    if (Date.now() - t > 600000) throw new Error('game page never opened (download failed?)');
    await sleep(250);
    page = app.windows().find((w) => w.url().startsWith('ssc://')) ?? page;
  }
  return { app, page, logs, errors };
}

async function closeApp(ctx: Ctx) {
  await Promise.race([ctx.app.close().catch(() => {}), sleep(8000)]);
  try { ctx.app.process().kill('SIGKILL'); } catch { /* already gone */ }
}

async function waitGameIdle(ctx: Ctx) {
  await ctx.page.waitForFunction(() => {
    const g = (window as any).game;
    return !!g && g.state === 0 && !document.getElementById('message')?.offsetParent && (window as any).__ssc?.hooks().length > 0;
  }, undefined, { timeout: 180000, polling: 500 });
}

/** Screenshot via webContents.capturePage (Playwright's own waits on fonts/animations). */
async function screenshot(ctx: Ctx, name: string) {
  fs.mkdirSync(outDir, { recursive: true });
  const b64 = await ctx.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  fs.writeFileSync(path.join(outDir, name), Buffer.from(b64, 'base64'));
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
      hasSsc: !!(window as any).__ssc,
      stub: typeof (window as any).PokiSDK?.init === 'function',
      scripts: [...document.scripts].map((s) => s.src).filter((s) => s && !s.startsWith('ssc://')),
    }));
    check('P1 client injected', probe.hasSsc);
    check('P1 Poki SDK replaced by local stub', probe.stub);
    check('P1 no third-party <script> in page', probe.scripts.length === 0, probe.scripts.join(', '));
    await page.waitForTimeout(3000);
    const fps = await page.evaluate(() => (window as any).__ssc.overlay.fps as number);
    check('P1 FPS counter running', fps > 0, `${fps.toFixed(1)} fps (software GL, vsync)`);
    const hud = await page.evaluate(() => document.getElementById('ssc-timer')?.textContent);
    check('P1 HUD timer visible and armed before the run', hud === '0:00.000', String(hud));
    await page.keyboard.press('KeyQ'); // a menu keypress must NOT start the timer (run start does)
    await page.waitForTimeout(300);
    const st = await page.evaluate(() => (window as any).__ssc.timer.state);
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
    const fps = await un.page.evaluate(() => (window as any).__ssc.overlay.fps as number);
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
    const hooks = await page.evaluate(() => (window as any).__ssc.hooks() as string[]);
    const expected = ['game.runWithIntro', 'game.run', 'game.runFromIntro', 'game.idle', 'game.gameover', 'game.revive', 'stats.coins'];
    check('P3 all game hooks installed', expected.every((h) => hooks.includes(h)), hooks.join(', '));
    await page.waitForFunction(() => (window as any).__ssc.liveSplit.status === 'connected', undefined, { timeout: 15000 }).catch(() => {});
    check('LS client connected to LiveSplit server', ls.connections() > 0);
    check('P3 hook logs coin value read', ctx.logs.some((l) => /\[ssc\] hook coins read = \d+/.test(l)));

    await skipTutorial(ctx);
    await page.mouse.click(640, 520); // "press to play"
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await sleep(500);
    check('P3 hook logs run start', ctx.logs.some((l) => /\[ssc\] hook run start #1/.test(l)));
    check('LS reset + starttimer sent on run start', ls.got[0] === 'reset' && ls.got[1] === 'starttimer', JSON.stringify(ls.got));
    const t1 = await page.evaluate(() => (window as any).__ssc.timer.state);
    check('HUD timer running after run start', t1 === 'running', t1);

    // Collect a real coin (steering bot, restarting through the game's own flow on death).
    let attempts = 1; let coin = false;
    for (let i = 0; i < 600 && !coin; i++) {
      await sleep(150);
      const st = await page.evaluate(() => [(window as any).game.state, (window as any).__ssc.runInfo.coins]);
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
      const after = await page.evaluate(() => ({ state: (window as any).game.state, dead: (window as any).game.hero.player.dead, timer: (window as any).__ssc.timer.state, hud: document.getElementById('ssc-coins')?.textContent }));
      check('LS pause sent on coin pickup', ls.got[ls.got.length - 1] === 'pause', JSON.stringify(ls.got));
      check('Autokill: hero dead / game over after coin', after.state === 3 && after.dead === true, JSON.stringify(after));
      check('HUD timer paused after coin', after.timer === 'paused', after.timer);
      check('HUD coin counter shows the pickup', /Moedas: [1-9]/.test(after.hud ?? ''), String(after.hud));
      check('P3 hook logs coin pickup', ctx.logs.some((l) => /\[ssc\] hook coin pickup: 0 -> 1/.test(l)));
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
      const c = (window as any).__ssc.config();
      return c ? { chunk: c.chunk, route: c.route, tapped: (window as any).__ssc.tapped().length } : null;
    });
    check('P2 game config reached through export tap', !!cfg && cfg.chunk === '' && cfg.route === '', JSON.stringify(cfg));
    const cat = await page.evaluate(async () => (await (window as any).__ssc.track.loadChunkCatalog()).length);
    check('P2 chunk catalog built from game data', cat === 50, `${cat} chunks`);
    const sections = await page.evaluate(() => (window as any).__ssc.track.sectionNames().length);
    check('P2 route section pool readable', sections > 20, `${sections} sections`);
    const bad = await page.evaluate(async () => {
      try { await (window as any).__ssc.track.forceChunks(['does_not_exist']); return 'accepted'; } catch (e) { return String(e); }
    });
    check('Track: unknown chunk name rejected (game would place an empty chunk)', /unknown chunk/.test(bad), bad);

    const FORCED = 'default_epic';
    await page.evaluate(async (n) => (window as any).__ssc.track.forceChunks([n]), FORCED);
    const set = await page.evaluate(() => (window as any).__ssc.config().chunk);
    check('Track: config.chunk edited', set === FORCED, set);

    await page.mouse.click(640, 520);
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    // Let a few chunks get placed (the run starts with intro + 3 queued chunks).
    await page.waitForFunction(() => (window as any).__ssc.runInfo.chunks.length >= 4, undefined, { timeout: 60000, polling: 300 }).catch(() => {});
    const placed = await page.evaluate(() => ({
      names: (window as any).__ssc.runInfo.chunks as string[],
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
    await page.evaluate(() => (window as any).__ssc.track.clearForcing());
    if ((await page.evaluate(() => (window as any).game.state)) !== 3) {
      await dieNow();
      await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    }
    await sleep(2000);
    await page.evaluate(() => (window as any).game.app.nav.toGame());
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    const nA = ls.got.length;
    const coinsA = await page.evaluate(() => { const c = (window as any).__ssc.runInfo.coins; (window as any).game.hero.player.die('validate'); return c; });
    await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    await sleep(2500); // nav opens "Save me!" ~0.75s after game over
    check('Death A (no-coin mode, 0 coins): LS pause sent', coinsA === 0 && ls.got.slice(nA).includes('pause'), `coins=${coinsA} ls=${JSON.stringify(ls.got.slice(nA))}`);
    const a = { log: ctx.logs.some((l) => /save-me skipped/.test(l)), saveMe: await saveMeOpen(), endOfRun: await endOfRunOpen() };
    check('Death A: "Save me!" skipped -> end of run', a.log && !a.saveMe && a.endOfRun, JSON.stringify(a));
    await screenshot(ctx, 'death-nocoin-end-of-run.png');

    // Case B - no-coin mode OFF: LS still pauses on death (pauseOnDeath), "Save me!" shown as usual.
    await page.evaluate(() => { (window as any).__ssc.settings.coinEndsRun = false; });
    const skippedBefore = ctx.logs.filter((l) => /save-me skipped/.test(l)).length;
    await page.evaluate(() => (window as any).game.app.nav.toGame());
    await page.waitForFunction(() => (window as any).game.state === 1, undefined, { timeout: 30000 });
    await sleep(1500);
    const nB = ls.got.length;
    await dieNow();
    await page.waitForFunction(() => (window as any).game.state === 3, undefined, { timeout: 15000 });
    await sleep(2500);
    check('Death B (no-coin mode off): LS pause sent (pauseOnDeath)', ls.got.slice(nB).includes('pause'), JSON.stringify(ls.got.slice(nB)));
    const skippedAfter = ctx.logs.filter((l) => /save-me skipped/.test(l)).length;
    const b = { skippedLogs: skippedAfter - skippedBefore, saveMe: await saveMeOpen() };
    check('Death B: "Save me!" NOT skipped outside no-coin mode', b.skippedLogs === 0 && b.saveMe, JSON.stringify(b));
    await screenshot(ctx, 'death-normal-saveme.png');
    await page.evaluate(() => { (window as any).__ssc.settings.coinEndsRun = true; });

    await page.evaluate(() => (window as any).__ssc.track.clearForcing());
    const cleared = await page.evaluate(() => (window as any).__ssc.config().chunk);
    check('Track: forcing cleared (config back to default)', cleared === '', JSON.stringify(cleared));
    check('Track: no console errors / page errors', ctx.errors.length === 0, ctx.errors.slice(0, 5).join(' | '));
  } finally {
    saveLogs(ctx, 'console-track.log');
    await closeApp(ctx);
    ls.close();
  }
}

(async () => {
  const phases: [string, () => Promise<void>][] = [['1', phase1], ['ls', phaseLiveSplit], ['track', phaseTrack]];
  for (const [name, fn] of phases) {
    if (!wants(name)) continue;
    try { await fn(); } catch (e) { check(`phase ${name} crashed`, false, String(e)); }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Logs/screenshots: test-results/`);
  process.exit(failed.length ? 1 : 0);
})();
