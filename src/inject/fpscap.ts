/**
 * Optional frame-rate cap, implemented on requestAnimationFrame: callbacks are
 * deferred to the next slot of 1000/cap ms. cap = 0 -> no cap (the Chromium
 * frame-rate limit is already disabled by the main process).
 * Installed before the game runs, so the game's own loop is capped too.
 */
let cap = 0;

export function setFpsCap(fps: number) { cap = Math.max(0, Math.floor(fps) || 0); }
export function fpsCap() { return cap; }

export function installFpsCap() {
  const raf = window.requestAnimationFrame.bind(window);
  const caf = window.cancelAnimationFrame.bind(window);
  let nextSlot = 0;
  let seq = 0;
  const live = new Map<number, number>(); // our id -> current native id
  // The run/skip decision is taken once per native frame: every rAF callback
  // of one frame receives the same timestamp and must get the same answer
  // (otherwise the first loop to run would starve the others).
  let frameT = -1;
  let frameAllowed = true;
  const allowed = (t: number): boolean => {
    if (cap <= 0) return true;
    if (t !== frameT) {
      frameT = t;
      const slot = 1000 / cap;
      frameAllowed = t + 0.5 >= nextSlot;
      // advance the slot grid; resync if we fell far behind
      if (frameAllowed) nextSlot = t - nextSlot > slot ? t + slot : nextSlot + slot;
    }
    return frameAllowed;
  };

  window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
    const id = ++seq;
    const tick = (t: number) => {
      if (!allowed(t)) { live.set(id, raf(tick)); return; }
      live.delete(id);
      cb(t);
    };
    live.set(id, raf(tick));
    return id;
  };
  window.cancelAnimationFrame = (id: number) => {
    const n = live.get(id);
    if (n !== undefined) { caf(n); live.delete(id); }
  };
}
