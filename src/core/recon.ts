/**
 * Reconnaissance (read-only). Works on the deobfuscated copy of a cached build
 * (cache/recon/<version>/assets, produced by the downloader) and locates every
 * target the client relies on by *signature* (decoded strings and method
 * names). Run by `npm run recon` and automatically by the client whenever a
 * new game version is detected. Output stays in the cache (never committed).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BuildInfo, reconDir } from './build-cache';

export interface Target { id: string; area: string; file: RegExp; sig: RegExp; runtime: string; note: string }

/** Signatures are matched against the deobfuscated text (strings decoded). */
const TARGETS: Target[] = [
  // ---- build / engine
  { id: 'version-string', area: 'build', file: /^index-/, sig: /"v\d+\.\d+\.\d+-theme-[\w-]+"/, runtime: '-', note: 'internal version label shown in settings' },
  { id: 'theme-class', area: 'world', file: /^index-/, sig: /\.theme = "[a-z0-9-]+";/, runtime: 'config.theme', note: 'theme compiled into the bundle (overrideGameConfig)' },
  { id: 'theme-bundle-loader', area: 'world', file: /^index-/, sig: /Could not load theme manifest for: /, runtime: '-', note: 'loads bundles/<theme>/manifest.json' },
  // ---- config
  { id: 'config-class', area: 'config', file: /^ResourceBridge-/, sig: /this\.override\(window\.GAME_CONFIG\)/, runtime: 'module export (found by shape)', note: 'config singleton; GAME_CONFIG then URL params override existing keys' },
  { id: 'config-chunk-default', area: 'config', file: /^ResourceBridge-/, sig: /this\.chunk = ``;/, runtime: 'config.chunk', note: 'forced chunk list (comma separated), default empty' },
  { id: 'config-route-default', area: 'config', file: /^ResourceBridge-/, sig: /this\.route = ``;/, runtime: 'config.route', note: 'forced route section, default empty' },
  // ---- game / run state
  { id: 'game-global', area: 'state', file: /^index-/, sig: /window\.game = this;/, runtime: 'window.game', note: 'Game instance exposed by the game itself' },
  { id: 'state-enum', area: 'state', file: /^index-/, sig: /\.RUNNING = 1;/, runtime: 'game.state', note: '0 IDLE, 1 RUNNING, 2 PAUSED, 3 GAMEOVER' },
  { id: 'game-run', area: 'state', file: /^index-/, sig: /console\.log\("\[Game\] run"\)/, runtime: 'game.run()', note: 'run start without intro' },
  { id: 'game-runWithIntro', area: 'state', file: /^index-/, sig: /async runWithIntro\(\)/, runtime: 'game.runWithIntro()', note: 'player tapped "press to play"' },
  { id: 'game-runFromIntro', area: 'state', file: /^index-/, sig: /^\s+runFromIntro\(\) \{/, runtime: 'game.runFromIntro()', note: 'intro finished, player has control' },
  { id: 'game-gameover', area: 'state', file: /^index-/, sig: /\[Game\] gameover - play time:/, runtime: 'game.gameover()', note: 'run ended' },
  { id: 'game-revive', area: 'state', file: /^index-/, sig: /console\.log\("\[Game\] revive"\)/, runtime: 'game.revive()', note: 'save-me used' },
  { id: 'game-signals', area: 'state', file: /^index-/, sig: /this\.onGameover = new \w+\("gameover"\)/, runtime: 'game.onRun/onGameover/onReset...', note: 'signals; listeners called as listener[name]()' },
  { id: 'player-die', area: 'state', file: /^index-/, sig: /console\.log\("\[Player\]", "DIE"/, runtime: 'game.hero.player.die(reason)', note: 'death path (hoverboard absorbs first hit)' },
  { id: 'nav-toGame', area: 'state', file: /^index-/, sig: /^\s+async toGame\(\) \{/, runtime: 'game.app.nav.toGame()', note: 'UI flow: start/restart a run' },
  { id: 'nav-gameover', area: 'state', file: /^index-/, sig: /\$\.saveme\.open\(\)/, runtime: 'game.app.nav.gameover()', note: 'opens "Save me!" after game over' },
  { id: 'nav-toGameover', area: 'state', file: /^index-/, sig: /^\s+async toGameover\(/, runtime: 'game.app.nav.toGameover()', note: 'end-of-run screen' },
  { id: 'tutorial-flag', area: 'state', file: /^index-/, sig: /tutorial\.enabled = !this\.app\.user\.tutorial/, runtime: 'game.app.user.tutorial', note: 'tutorial on until the profile flag is set' },
  // ---- coins
  { id: 'stats-system', area: 'coins', file: /^index-/, sig: /this\.mysteryBoxTarget = \d+;/, runtime: 'game.stats (its prototype has the coins get/set accessor)', note: 'per-run stats; coins accessor wraps data.coins' },
  { id: 'coin-pickup', area: 'coins', file: /^index-/, sig: /this\.game\.stats\.coins \+= 1;/, runtime: 'Coin.onCollect()', note: 'pickup increments stats.coins by 1' },
  { id: 'stats-defaults', area: 'coins', file: /^index-/, sig: /^\s+chunkName: "",/, runtime: 'game.stats.data', note: 'per-run stats record (coins, distance, chunkIndex...)' },
  // ---- track generation
  { id: 'level-system', area: 'track', file: /^index-/, sig: /console\.log\("\[LevelSystem\] reset"\)/, runtime: 'game.level', note: 'chunk placement / sequence' },
  { id: 'level-placeNextChunk', area: 'track', file: /^index-/, sig: /\[LevelSystem\] place next chunk at:/, runtime: 'game.level.placeNextChunk()', note: 'instantiates the next chunk' },
  { id: 'level-nextInSequence', area: 'track', file: /^index-/, sig: /^\s+nextInSequence\(\) \{/, runtime: 'game.level.nextInSequence()', note: 'pulls from route sequence' },
  { id: 'route-getSequence', area: 'track', file: /^index-/, sig: /\.chunk\.split\(","\)/, runtime: 'game.route.getSequence()', note: 'honours config.chunk / config.route' },
  { id: 'route-builder', area: 'track', file: /^index-/, sig: /this\.minDistanceBetweenRepeats = \d+/, runtime: 'game.route.builder', note: 'weighted section pool by difficulty level' },
  { id: 'route-getSectionByLevel', area: 'track', file: /^index-/, sig: /^\s+getSectionByLevel\(/, runtime: 'game.route.builder.getSectionByLevel()', note: 'random section pick' },
  { id: 'chunk-library', area: 'track', file: /^index-/, sig: /\[Data\] Chunk data not found: /, runtime: 'not exported (module local)', note: 'name -> chunk data; unknown name => empty chunk' },
  { id: 'chunk-init', area: 'track', file: /^index-/, sig: /console\.log\("\[Chunk\] Init:"/, runtime: 'chunk.init() (game.level.chunks[i])', note: 'mount + environment; content randomizers run here' },
  { id: 'chunk-randomizers', area: 'rng', file: /^index-/, sig: /static randomWeightChildRandomizer\(/, runtime: 'chunk definition builder (static)', note: 'per-chunk variations via Math.random' },
  // ---- RNG
  { id: 'rng-helper-item', area: 'rng', file: /^index-/, sig: /^\s+static item\(/, runtime: 'random helper (static)', note: 'random pick used by route selection' },
  { id: 'perlin-seed', area: 'rng', file: /^index-/, sig: /prototype\.seed = function/, runtime: '-', note: 'noise seed for visuals only, not gameplay' },
];

function scan(dir: string) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
  const texts = new Map(files.map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8').split('\n')]));
  return TARGETS.map((t) => {
    const hits: { file: string; line: number }[] = [];
    for (const [f, lines] of texts) {
      if (!t.file.test(f)) continue;
      lines.forEach((l, i) => { if (t.sig.test(l)) hits.push({ file: f, line: i + 1 }); });
    }
    return { ...t, file: undefined, sig: String(t.sig), hits, status: hits.length === 1 ? 'found' : hits.length ? 'ambiguous' : 'missing' };
  });
}

function randomStats(dir: string) {
  const idx = fs.readdirSync(dir).find((f) => f.startsWith('index-'));
  const src = idx ? fs.readFileSync(path.join(dir, idx), 'utf8') : '';
  return { mathRandomCallSites: (src.match(/Math\.random\(\)/g) ?? []).length, seededGameplayRng: /\bseedrandom\b|mulberry|xorshift|\bsfc32\b/i.test(src) };
}

function sectionPool(dir: string) {
  const idx = fs.readdirSync(dir).find((f) => f.startsWith('index-'));
  const src = idx ? fs.readFileSync(path.join(dir, idx), 'utf8') : '';
  const m = src.match(/this\.sectionsMid = \{([\s\S]*?)\};/);
  if (!m) return {};
  const pool: Record<string, number> = {};
  for (const e of m[1].matchAll(/"?([\w-]+)"?: (\d+)/g)) pool[e[1]] = Number(e[2]);
  return pool;
}

function chunkCatalog(buildDirPath: string) {
  const out: { name: string; blocks: number; pack: string }[] = [];
  const walk = (n: any, depth: number, pack: string) => {
    if (!n || typeof n !== 'object' || depth <= 0) return;
    depth--;
    if (n.name === 'intro') { out.push({ name: 'intro', blocks: 0, pack }); return; }
    const rc = n.components?.RouteChunk;
    if (rc) { out.push({ name: rc._reportedName || n.name, blocks: rc._blockCount || 0, pack }); return; }
    const kids = n.children ?? n;
    for (const k of Object.keys(kids)) walk(kids[k], depth, pack);
  };
  for (const pack of ['idle', 'basic', 'full']) {
    const f = path.join(buildDirPath, 'assets', 'data', `chunks-${pack}.json`);
    if (fs.existsSync(f)) walk(JSON.parse(fs.readFileSync(f, 'utf8')), 6, pack);
  }
  return out;
}

export interface ReconReport {
  versionId: string;
  generatedAt: string;
  targets: (Omit<Target, 'file' | 'sig'> & { sig: string; hits: { file: string; line: number }[]; status: 'found' | 'ambiguous' | 'missing' })[];
  rng: { mathRandomCallSites: number; seededGameplayRng: boolean };
  sectionPool: Record<string, number>;
  chunks: { name: string; blocks: number; pack: string }[];
}

/** Runs the recon for a cached build and writes cache/recon/<v>/recon.json. */
export function runRecon(build: BuildInfo): ReconReport {
  const dir = path.join(reconDir(build.versionId), 'assets');
  if (!fs.existsSync(dir)) throw new Error(`no deobfuscated code at ${dir}`);
  const report: ReconReport = {
    versionId: build.versionId,
    generatedAt: new Date().toISOString(),
    targets: scan(dir) as ReconReport['targets'],
    rng: randomStats(dir),
    sectionPool: sectionPool(dir),
    chunks: chunkCatalog(build.dir),
  };
  fs.writeFileSync(path.join(reconDir(build.versionId), 'recon.json'), JSON.stringify(report, null, 2));
  return report;
}

export function readRecon(versionId: string): ReconReport | null {
  try { return JSON.parse(fs.readFileSync(path.join(reconDir(versionId), 'recon.json'), 'utf8')); } catch { return null; }
}

/** Short summary for the overlay: which targets were not found uniquely. */
export function reconSummary(r: ReconReport) {
  return {
    versionId: r.versionId,
    total: r.targets.length,
    missing: r.targets.filter((t) => t.status === 'missing').map((t) => t.id),
    ambiguous: r.targets.filter((t) => t.status === 'ambiguous').map((t) => t.id),
  };
}
