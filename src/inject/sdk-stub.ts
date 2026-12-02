/**
 * Local replacement for the Poki SDK. The real SDK shows ads, sends analytics
 * and talks to the portal; the game only needs the calls to resolve.
 *
 * - init / commercialBreak resolve immediately (no ads, no waiting)
 * - rewardedBreak resolves `false` (no ad was watched -> no reward). This keeps
 *   runs honest: nothing is granted for free.
 * - every other method is a no-op; unknown names are logged once.
 */
type AnyFn = (...a: unknown[]) => unknown;

export function installSdkStub(log: (msg: string) => void): void {
  const seen = new Set<string>();
  const known: Record<string, AnyFn> = {
    init: () => Promise.resolve(),
    commercialBreak: (cb?: unknown) => { if (typeof cb === 'function') (cb as AnyFn)(); return Promise.resolve(); },
    rewardedBreak: (cb?: unknown) => { if (typeof cb === 'function') (cb as AnyFn)(); return Promise.resolve(false); },
    getURLParam: () => '',
    isAdBlocked: () => false,
    shareableURL: () => Promise.reject(new Error('disabled in client')),
    getLanguage: () => 'en',
  };
  const sdk = new Proxy({} as Record<string, unknown>, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (prop === 'then') return undefined; // never look like a Promise
      if (prop in target) return target[prop];
      if (prop in known) return known[prop];
      return (...args: unknown[]) => {
        if (!seen.has(prop)) { seen.add(prop); log(`PokiSDK.${prop}() stubbed`); }
        void args;
        return undefined;
      };
    },
    set(target, prop, value) { target[prop as string] = value; return true; },
  });
  Object.defineProperty(window, 'PokiSDK', { value: sdk, configurable: false, writable: false });
}

/**
 * The game fires analytics beacons at Poki hosts (navigator.sendBeacon). The
 * main process blocks them anyway; dropping them here avoids the attempt and
 * the resulting console noise. Same-origin beacons pass through untouched.
 */
export function installBeaconFilter(log: (msg: string) => void): void {
  const orig = navigator.sendBeacon?.bind(navigator);
  if (!orig) return;
  const seen = new Set<string>();
  navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
    let host = '';
    try { host = new URL(String(url), location.href).host; } catch { /* ignore */ }
    if (host && host !== location.host) {
      if (!seen.has(host)) { seen.add(host); log(`dropped beacon to ${host}`); }
      return true;
    }
    return orig(url, data);
  };
}
