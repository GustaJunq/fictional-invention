/**
 * Hook system for the game's JavaScript objects.
 *
 * The build is a JS (three.js + pixi) game, not Unity/WASM: there are no
 * native addresses. Instead, targets are identified by stable *runtime names*
 * (method / property names survive the obfuscation because they are resolved
 * from the string table at runtime) reached from `window.game`.
 * See RECON.md for each target and its confidence level.
 *
 * Every hook is reversible (unhook) and wrapped in try/catch so a broken hook
 * can never crash the game.
 */
import { sscWarn } from './console';

type Fn = (...a: any[]) => any;

export interface MethodHook {
  before?: (self: any, args: any[]) => void;
  after?: (self: any, args: any[], ret: any) => void;
  /**
   * Replaces the call. Receives the original (already bound to `self`).
   * Only for behaviour changes explicitly wanted (e.g. skipping "Save me!").
   * If it throws, the original is called instead.
   */
  around?: (orig: (...a: any[]) => any, self: any, args: any[]) => any;
}

const installed: { label: string; undo: () => void }[] = [];

function safe(label: string, fn: () => void) {
  try { fn(); } catch (e) { sscWarn(`hook ${label} threw`, e); }
}

/** Wraps obj[name] (own or inherited). Returns false if it is not a function. */
export function hookMethod(obj: any, name: string, h: MethodHook, label = name): boolean {
  const orig = obj?.[name];
  if (typeof orig !== 'function') { sscWarn(`hook target missing: ${label}`); return false; }
  const hadOwn = Object.prototype.hasOwnProperty.call(obj, name);
  const wrapped: Fn = function (this: any, ...args: any[]) {
    if (h.before) safe(label, () => h.before!(this, args));
    let ret: any;
    if (h.around) {
      try { ret = h.around((...a: any[]) => orig.apply(this, a), this, args); }
      catch (e) { sscWarn(`hook ${label} (around) threw, calling original`, e); ret = orig.apply(this, args); }
    } else ret = orig.apply(this, args);
    if (h.after) safe(label, () => h.after!(this, args, ret));
    return ret;
  };
  obj[name] = wrapped;
  installed.push({ label, undo: () => { if (hadOwn) obj[name] = orig; else delete obj[name]; } });
  return true;
}

export interface AccessorHook {
  get?: (self: any, value: any) => void;
  set?: (self: any, newValue: any, oldValue: any) => void;
}

/** Wraps a getter/setter pair defined on `proto` (e.g. a class prototype). */
export function hookAccessor(proto: any, prop: string, h: AccessorHook, label = prop): boolean {
  let owner = proto;
  let desc: PropertyDescriptor | undefined;
  while (owner && !(desc = Object.getOwnPropertyDescriptor(owner, prop))) owner = Object.getPrototypeOf(owner);
  if (!desc || (!desc.get && !desc.set)) { sscWarn(`accessor target missing: ${label}`); return false; }
  const { get, set } = desc;
  Object.defineProperty(owner, prop, {
    configurable: true,
    enumerable: desc.enumerable,
    get: get && function (this: any) {
      const v = get.call(this);
      if (h.get) safe(label, () => h.get!(this, v));
      return v;
    },
    set: set && function (this: any, nv: any) {
      const old = get ? get.call(this) : undefined;
      set.call(this, nv);
      if (h.set) safe(label, () => h.set!(this, nv, old));
    },
  });
  installed.push({ label, undo: () => Object.defineProperty(owner, prop, desc!) });
  return true;
}

export function unhookAll() {
  while (installed.length) installed.pop()!.undo();
}

export function installedHooks(): string[] {
  return installed.map((h) => h.label);
}

/** Resolves when window.game exists (it is created after the asset load). */
export function whenGame(): Promise<any> {
  return new Promise((resolve) => {
    const tick = () => {
      const g = (window as any).game;
      if (g && g.stats && g.hero) resolve(g); else setTimeout(tick, 100);
    };
    tick();
  });
}
