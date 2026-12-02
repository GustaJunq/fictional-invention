import * as path from 'node:path';

/** Poki content id of Subway Surfers Web (stable across game versions). */
export const GAME_ID = '5dd312fa-015f-11ea-ad56-9cb6d0d995f7';

/** Official public game page (the version currently live is resolved from here). */
export const POKI_GAME_PAGE = 'https://poki.com/en/g/subway-surfers';

/** Official iframe host; its HTML carries `game_version_id` for the live build. */
export const POKI_GAMES_HOST = `https://games.poki.com/${GAME_ID}`;

/** Official CDN host for the game build files. */
export const GDN_HOST = `https://${GAME_ID}.gdn.poki.com`;

/**
 * The CDN (behind Cloudflare) rejects requests without a browser-like UA /
 * referrer. The client *is* a Chromium browser, so we present as one.
 */
export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

export const CDN_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_UA,
  Referer: 'https://games.poki.com/',
  Accept: '*/*',
};

/**
 * World Tour bundle names we probe for. Only bundles that actually exist on the
 * CDN for the live version are downloaded (others 404 and are skipped).
 * Names come from theme checks found in the game code (see RECON.md).
 */
export const KNOWN_THEMES = [
  'lasvegas', 'newyork', 'buenosaires', 'hawaii', 'hauntedhood',
  '1103-seoul', '1116-cairo', '191-newyork', '194-neworleans', '195-marrakesh',
  '198-atlanta', '199-venice',
];

/** Project root = two levels above dist/<x>/file.js or src/<x>/file.ts. */
export function projectRoot(): string {
  if (process.env.THIRDRAIL_ROOT) return process.env.THIRDRAIL_ROOT;
  return path.resolve(__dirname, '..', '..');
}

export function cacheDir(): string {
  return process.env.THIRDRAIL_CACHE_DIR || path.join(projectRoot(), 'cache');
}
