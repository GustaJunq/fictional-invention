/**
 * "Precise train rear" (optional, labelled "Modified by TR").
 *
 * Every train car has the same fixed collision box (18 x 29 x 58), whatever
 * its model. For some models the box sticks out past the visible end of the
 * car (cargo wagon: 1.43, freight locomotive: 3.10 units). With the option on,
 * ONLY the rear end of the LAST car of each train is trimmed to the end of the
 * visible model. Front, sides, top and the gaps between cars are untouched.
 *
 * Geometry (RECON): the hero runs towards decreasing z. body.back (center + d/2)
 * is the face the player meets first; body.front (center - d/2) is the train's
 * rear as seen by the player. Models are rotated 180 degrees when a car is built,
 * so the rear of a car is at center - (model local max z).
 *
 * Runs with this on are not hidden: the overlay shows "Modified by TR" and the
 * .trrun file records the modification (verdict "MODIFIED BY TR").
 */
import { trLog } from './console';
import { hookMethod } from './hooks';
import { findExport } from './tap';

const ORIGINAL_DEPTH = 58;

export interface TrainRearStats { trimmedCars: number; lastTrim: number; models: Record<string, number> }

export function installTrainRear(game: any, enabled: () => boolean): { stats: TrainRearStats } {
  const stats: TrainRearStats = { trimmedCars: 0, lastTrim: 0, models: {} };
  const Box3 = findExport((v) => typeof v === 'function' && v.prototype && typeof v.prototype.setFromObject === 'function'
    && typeof v.prototype.expandByPoint === 'function')?.value;
  const lib = game.app?.library;
  if (!Box3 || !lib) { trLog('train rear: three Box3 / library not found - feature unavailable'); return { stats }; }

  /** Local max z of a model (its rear end once the car rotates it 180 degrees), cached per model name. */
  const rearExtent = new Map<string, number>();
  const measure = (name: string, model: any): number | null => {
    if (rearExtent.has(name)) return rearExtent.get(name)!;
    try {
      const saved = { ry: model.rotation?.y, x: model.position?.x, y: model.position?.y, z: model.position?.z, parent: model.parent };
      // measure in the model's own frame: no rotation, at the origin
      model.rotation.y = 0; model.position.set(0, 0, 0);
      if (saved.parent) saved.parent.remove(model);
      model.updateMatrixWorld(true);
      const box = new Box3().setFromObject(model);
      model.rotation.y = saved.ry; model.position.set(saved.x, saved.y, saved.z);
      if (saved.parent) saved.parent.add(model);
      if (!Number.isFinite(box.max.z)) return null;
      rearExtent.set(name, box.max.z);
      stats.models[name] = Math.round((ORIGINAL_DEPTH / 2 - box.max.z) * 100) / 100;
      return box.max.z;
    } catch { return null; }
  };

  // Which model each car got: capture library.getEntity() calls made inside build().
  let building: any = null;
  hookMethod(lib, 'getEntity', {
    after: (_s, [name], ent) => { if (building && typeof name === 'string' && ent) { building.__trModel = name; measure(name, ent); } },
  }, 'hitbox:library.getEntity');

  let carProtoHooked = false;
  const hookCarClass = (car: any) => {
    if (carProtoHooked) return;
    carProtoHooked = true;
    const proto = Object.getPrototypeOf(car);
    hookMethod(proto, 'build', {
      before: (self) => { building = self; self.__trModel = null; },
      after: () => { building = null; },
    }, 'hitbox:train.build');
  };

  // Cars come from the object pool: restore the original box before the game positions a reused car.
  hookMethod(game.pool, 'get', {
    after: (_s, _a, ent) => {
      if (ent && 'wagonModelName' in ent) {
        hookCarClass(ent);
        if (ent.body && ent.body.depth !== ORIGINAL_DEPTH) ent.body.depth = ORIGINAL_DEPTH;
        ent.__trTrimmed = 0;
      }
    },
  }, 'hitbox:pool.get');

  const restore = (car: any) => {
    const b = car.body;
    const back = b.back;
    b.depth = ORIGINAL_DEPTH;
    b.back = back; // the face the player meets first never moves
    car.__trTrimmed = 0;
  };

  /**
   * One pass over the cars in the level. Runs a couple of frames after a chunk
   * is placed: the game adds entities to the scene lazily, so right after the
   * placement the car behind may not be listed yet (it would look like the last
   * one). Each pass also undoes any trim that is no longer right (option turned
   * off, or a car now has another car right behind it).
   */
  const pass = () => {
    const cars = (game.level.entities as any[]).filter((e) => 'wagonModelName' in e && e.body && e.active);
    const on = enabled();
    for (const car of cars) {
      const b = car.body;
      const originalFront = b.back - ORIGINAL_DEPTH;
      const follower = cars.some((o) => o !== car && Math.abs(o.body.x - b.x) < 1 && Math.abs(o.body.back - originalFront) < 4);
      if (car.__trTrimmed) {
        if (!on || follower) restore(car);
        continue;
      }
      if (!on || follower) continue;
      const maxZ = car.__trModel ? rearExtent.get(car.__trModel) : undefined;
      if (maxZ === undefined) continue;
      const trim = ORIGINAL_DEPTH / 2 - maxZ;
      if (!(trim > 0.01 && trim < 20)) continue;
      const back = b.back;
      b.depth = ORIGINAL_DEPTH - trim; // shrink...
      b.back = back;                   // ...keeping the face the player meets first exactly in place
      car.__trTrimmed = trim;
      stats.trimmedCars++;
      stats.lastTrim = trim;
    }
  };

  let pendingFrames = 0;
  hookMethod(game.level, 'placeNextChunk', { after: () => { pendingFrames = 2; } }, 'hitbox:level.placeNextChunk');
  hookMethod(game.level, 'postupdate', {
    after: () => { if (pendingFrames > 0 && --pendingFrames === 0) pass(); },
  }, 'hitbox:level.postupdate');
  // Toggling the option applies right away to the cars already on the track.
  let last = enabled();
  setInterval(() => { const now = enabled(); if (now !== last) { last = now; pass(); } }, 250);

  trLog('train rear: ready');
  return { stats };
}
