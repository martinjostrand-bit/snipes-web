import { fits, overlaps, wrap, type Box, type Grid, type Point } from "./grid";
import { nextFloat, type Rng } from "./rng";
import { createMazerat, MAZERAT_H, MAZERAT_W, type Mazerat } from "./mazerats";

// Spec 2.10: a nest covers NEST_SIZE x NEST_SIZE cells; its position is its top-left cell.
export const NEST_SIZE = 4;

// Spec 2.3: the 20th hit destroys a nest.
export const NEST_HITS = 20;

// Spec 2.3: ticks from one Mazerat a nest spawns to the next (a tunable constant).
const SPAWN_TICKS = 120;

// Spec 2.10: where a new Mazerat may appear, relative to its nest: touching one of its sides.
const SPAWN_OFFSETS: readonly Point[] = [
  { x: 0, y: -MAZERAT_H },
  { x: 0, y: NEST_SIZE },
  { x: -MAZERAT_W, y: 0 },
  { x: -MAZERAT_W, y: MAZERAT_H },
  { x: NEST_SIZE, y: 0 },
  { x: NEST_SIZE, y: MAZERAT_H },
];

export interface Nest {
  readonly x: number;
  readonly y: number;
  /** The hits taken so far. */
  readonly hits: number;
  /** Ticks left before the nest spawns its next Mazerat. */
  readonly wait: number;
}

export function nestBox(nest: Point): Box {
  return { x: nest.x, y: nest.y, width: NEST_SIZE, height: NEST_SIZE };
}

// Spec 2.3 and 2.10: `count` nests at random open spots, none sharing a cell with another
// nest or with `keepClear` (the Vermazer).
export function placeNests(
  maze: Grid,
  start: Rng,
  count: number,
  keepClear: Box,
): [nests: Nest[], next: Rng] {
  const nests: Nest[] = [];
  let rng = start;
  while (nests.length < count) {
    let fx: number;
    let fy: number;
    [fx, rng] = nextFloat(rng);
    [fy, rng] = nextFloat(rng);
    const at = nestBox({
      x: Math.floor(fx * maze.width),
      y: Math.floor(fy * maze.height),
    });
    if (
      fits(maze, at) &&
      !overlaps(maze, at, keepClear) &&
      nests.every((h) => !overlaps(maze, at, nestBox(h)))
    ) {
      nests.push({ x: at.x, y: at.y, hits: 0, wait: SPAWN_TICKS - 1 });
    }
  }
  return [nests, rng];
}

// Spec 2.3: each hit adds one to the nest's hits; the 20th destroys it. `hits` holds the index
// of the nest each hit landed on.
export function hitNests(
  nests: readonly Nest[],
  hits: readonly number[],
): readonly Nest[] {
  if (hits.length === 0) return nests;
  return nests
    .map((h, i) => ({
      ...h,
      hits: h.hits + hits.filter((j) => j === i).length,
    }))
    .filter((h) => h.hits < NEST_HITS);
}

// Spec 2.3, 2.4 and 2.10: every nest counts down to its next spawn. When it is due and there
// are fewer than `max` enemies on the map, a Mazerat appears at a random place touching the
// nest where its footprint covers no wall, and draws its direction and turning sense; with no
// such place, none appears. The new Mazerats get the identities from `firstId` on, in turn (3).
export function spawnMazerats(
  maze: Grid,
  start: Rng,
  nests: readonly Nest[],
  mazerats: readonly Mazerat[],
  max: number,
  firstId: number,
): { rng: Rng; nests: Nest[]; mazerats: readonly Mazerat[] } {
  let rng = start;
  let all = mazerats;
  const next = nests.map((nest) => {
    if (nest.wait > 0) return { ...nest, wait: nest.wait - 1 };
    if (all.length < max) {
      const places = SPAWN_OFFSETS.map((o) =>
        wrap(maze, { x: nest.x + o.x, y: nest.y + o.y }),
      ).filter((p) =>
        fits(maze, { ...p, width: MAZERAT_W, height: MAZERAT_H }),
      );
      if (places.length > 0) {
        let f: number;
        let mazerat: Mazerat;
        [f, rng] = nextFloat(rng);
        [mazerat, rng] = createMazerat(
          rng,
          places[Math.floor(f * places.length)],
          firstId + all.length - mazerats.length,
        );
        all = [...all, mazerat];
      }
    }
    return { ...nest, wait: SPAWN_TICKS - 1 };
  });
  return { rng, nests: next, mazerats: all };
}
