/**
 * The game build is obfuscated with javascript-obfuscator's "disable console
 * output" option: once its module runs, console.log/info/warn/... become
 * no-ops. We keep references captured *before* that, so client logs (hooks,
 * LiveSplit events) stay visible in DevTools, the Electron terminal and
 * Playwright.
 */
const saved = {
  log: console.log.bind(console),
  info: console.info.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
};

export const sscLog = (...a: unknown[]) => saved.log('[ssc]', ...a);
export const sscWarn = (...a: unknown[]) => saved.warn('[ssc]', ...a);
export const rawConsole = saved;
