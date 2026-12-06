import { cellAt, type Grid, type Point } from "../../src/core/grid";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
} from "../../src/core/state";

// Spec 3, 4.3 and 9.1 WP 09: what the page shows for `?seed=N`, worked out in Node with the
// game's own core. With `?seed=N` the page plays `createGame(N, skill)` from the title screen
// (WP 13), at the skill level shown there, A1 in a new browser context, and steps it with the
// keys held, so a game in the core with no keys held shows what the page shows while no key is
// pressed.
// The view is 80 x 44 maze cells of 16 x 16 pixels below one HUD row, with the Vermazer's 4 x 4
// footprint in its middle (2.10, 3).

export const CELL_PX = 16;
export const VIEW_COLS = 80;
export const VIEW_ROWS = 44;
export const VERMAZER = 4;
export const SHOT = 2;
export const NEST = 4;
export const MAZERAT_W = 4;
export const MAZERAT_H = 2;
export const MAX_SEED = 2 ** 32 - 1;
export const TICKS_PER_SECOND = 60;

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

// Where the Vermazer's footprint is drawn on the canvas: in the middle of the view, below the
// HUD row (3).
export const VERMAZER_ON_CANVAS: Box = {
  x: ((VIEW_COLS - VERMAZER) / 2) * CELL_PX,
  y: ((VIEW_ROWS - VERMAZER) / 2 + 1) * CELL_PX,
  width: VERMAZER * CELL_PX,
  height: VERMAZER * CELL_PX,
};

// The Vermazer's footprint and one cell all round it. The Vermazer blinks and shows its eyebrows
// now and then, at random, and the eyebrows reach out of the footprint, above it and a little
// to each side (3, WP 11c), so tests that compare whole pictures leave these pixels out.
export const VERMAZER_AREA_ON_CANVAS: Box = {
  x: VERMAZER_ON_CANVAS.x - CELL_PX,
  y: VERMAZER_ON_CANVAS.y - CELL_PX,
  width: VERMAZER_ON_CANVAS.width + 2 * CELL_PX,
  height: VERMAZER_ON_CANVAS.height + 2 * CELL_PX,
};

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

// The maze cell drawn at the view's top-left: as many columns left of the Vermazer's footprint
// as right of it, and as many rows above as below (3).
export function viewOrigin(maze: Grid, vermazer: Point): Point {
  return {
    x: mod(vermazer.x - (VIEW_COLS - VERMAZER) / 2, maze.width),
    y: mod(vermazer.y - (VIEW_ROWS - VERMAZER) / 2, maze.height),
  };
}

// Where a footprint is drawn on the canvas, in canvas pixels, if all of it is in the view.
export function onCanvas(maze: Grid, origin: Point, box: Box): Box | undefined {
  const col = mod(box.x - origin.x, maze.width);
  const row = mod(box.y - origin.y, maze.height);
  if (col + box.width > VIEW_COLS || row + box.height > VIEW_ROWS) {
    return undefined;
  }
  return {
    x: col * CELL_PX,
    y: (row + 1) * CELL_PX,
    width: box.width * CELL_PX,
    height: box.height * CELL_PX,
  };
}

// Whether any cell of a footprint is in the view or within `margin` cells of it.
export function nearView(
  maze: Grid,
  origin: Point,
  box: Box,
  margin: number,
): boolean {
  const col = mod(box.x - origin.x + margin, maze.width);
  const row = mod(box.y - origin.y + margin, maze.height);
  const across = col < VIEW_COLS + 2 * margin || col + box.width > maze.width;
  const down = row < VIEW_ROWS + 2 * margin || row + box.height > maze.height;
  return across && down;
}

export function nestBox(p: Point): Box {
  return { x: p.x, y: p.y, width: NEST, height: NEST };
}

export function mazeratBox(p: Point): Box {
  return { x: p.x, y: p.y, width: MAZERAT_W, height: MAZERAT_H };
}

export function shotBox(p: Point): Box {
  return { x: p.x, y: p.y, width: SHOT, height: SHOT };
}

export function vermazerBox(p: Point): Box {
  return { x: p.x, y: p.y, width: VERMAZER, height: VERMAZER };
}

function cells(box: Box): Point[] {
  const result: Point[] = [];
  for (let dy = 0; dy < box.height; dy++) {
    for (let dx = 0; dx < box.width; dx++) {
      result.push({ x: box.x + dx, y: box.y + dy });
    }
  }
  return result;
}

export function overlaps(maze: Grid, a: Box, b: Box): boolean {
  const keys = new Set(
    cells(a).map((c) => `${mod(c.x, maze.width)},${mod(c.y, maze.height)}`),
  );
  return cells(b).some((c) =>
    keys.has(`${mod(c.x, maze.width)},${mod(c.y, maze.height)}`),
  );
}

function clear(maze: Grid, box: Box): boolean {
  return cells(box).every((c) => cellAt(maze, c) === "open");
}

// --- Quiet seeds ---------------------------------------------------------------------------

// The tests that need a still view move the Vermazer a few cells at most, so a margin of a
// whole block (2.10) around the view is kept free.
const MARGIN = 16;
const QUIET_TICKS = 60 * TICKS_PER_SECOND;

// Whether, in the game of this seed with no key held, no nest, Mazerat or Mazerat's shot (2.4,
// WP 10) is in the start view or near it for a whole minute: the page then shows only the
// maze and the Vermazer.
export function isQuiet(seed: number): boolean {
  let state = createGame(seed);
  const { maze } = state;
  const origin = viewOrigin(maze, state.vermazer);
  if (state.nests.some((h) => nearView(maze, origin, nestBox(h), MARGIN))) {
    return false;
  }
  for (let tick = 0; tick <= QUIET_TICKS; tick++) {
    if (
      state.mazerats.some((s) => nearView(maze, origin, mazeratBox(s), MARGIN))
    ) {
      return false;
    }
    if (
      state.mazeratShots.some((s) => nearView(maze, origin, shotBox(s), MARGIN))
    ) {
      return false;
    }
    state = step(state, NO_INPUT);
  }
  return true;
}

const quiet = new Map<string, number[]>();

// The first `count` quiet seeds counting from `from` in steps of `by` (1 or -1).
export function quietSeeds(count: number, from = 1, by = 1): number[] {
  const memo = `${count},${from},${by}`;
  const known = quiet.get(memo);
  if (known !== undefined) return known;
  const seeds: number[] = [];
  for (
    let seed = from;
    seeds.length < count && seed >= 0 && seed <= MAX_SEED;
    seed += by
  ) {
    if (Math.abs(seed - from) > 2000) {
      throw new Error(`No ${count} quiet seeds near ${from}`);
    }
    if (isQuiet(seed)) seeds.push(seed);
  }
  quiet.set(memo, seeds);
  return seeds;
}

// Whether the walls drawn in the start view of two games differ.
export function differentViews(a: GameState, b: GameState): boolean {
  const oa = viewOrigin(a.maze, a.vermazer);
  const ob = viewOrigin(b.maze, b.vermazer);
  for (let row = 0; row < VIEW_ROWS; row++) {
    for (let col = 0; col < VIEW_COLS; col++) {
      const wa = cellAt(a.maze, { x: oa.x + col, y: oa.y + row });
      const wb = cellAt(b.maze, { x: ob.x + col, y: ob.y + row });
      if (wa !== wb) return true;
    }
  }
  return false;
}

// --- A nest in the view --------------------------------------------------------------------

export type Axis = -1 | 0 | 1;

export interface NestSight {
  readonly seed: number;
  /** Where the nest is drawn on the canvas. */
  readonly nest: Box;
  /** The fire direction from the start whose shots hit that nest first. */
  readonly fireX: Axis;
  readonly fireY: Axis;
}

const STRAIGHT: [Axis, Axis][] = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
];

// Spec 2.5 and 2.10, the test's own model of a straight shot fired from the Vermazer at
// `vermazer`: it appears just outside the footprint and moves one cell at a time until its
// footprint would cover a wall. Returns the index of the first nest it enters, or -1.
function shotHits(
  maze: Grid,
  vermazer: Point,
  dx: Axis,
  dy: Axis,
  nests: readonly Point[],
): number {
  let p = {
    x:
      dx < 0
        ? vermazer.x - SHOT
        : dx > 0
          ? vermazer.x + VERMAZER
          : vermazer.x + 1,
    y:
      dy < 0
        ? vermazer.y - SHOT
        : dy > 0
          ? vermazer.y + VERMAZER
          : vermazer.y + 1,
  };
  const shot = (q: Point): Box => ({
    x: q.x,
    y: q.y,
    width: SHOT,
    height: SHOT,
  });
  if (!clear(maze, shot(p))) return -1;
  if (nests.some((h) => overlaps(maze, shot(p), nestBox(h)))) return -1;
  for (let n = 0; n < 1000; n++) {
    p = { x: p.x + dx, y: p.y + dy };
    if (!clear(maze, shot(p))) return -1;
    const hit = nests.findIndex((h) => overlaps(maze, shot(p), nestBox(h)));
    if (hit >= 0) return hit;
  }
  return -1;
}

let sight: NestSight | undefined;

// The first seed whose start view shows the whole of a nest, clear of the Vermazer, that the
// Vermazer can shoot from the start without moving.
export function nestInSight(): NestSight {
  if (sight !== undefined) return sight;
  for (let seed = 1; seed <= 20000; seed++) {
    const game = createGame(seed);
    const { maze, vermazer, nests } = game;
    const origin = viewOrigin(maze, vermazer);
    for (const [dx, dy] of STRAIGHT) {
      const hit = shotHits(maze, vermazer, dx, dy, nests);
      if (hit < 0) continue;
      const box = nestBox(nests[hit]);
      const drawn = onCanvas(maze, origin, box);
      if (drawn === undefined) continue;
      if (
        overlaps(maze, box, {
          ...vermazerBox(vermazer),
          x: vermazer.x - 1,
          y: vermazer.y - 1,
          width: VERMAZER + 2,
          height: VERMAZER + 2,
        })
      ) {
        continue;
      }
      sight = { seed, nest: drawn, fireX: dx, fireY: dy };
      return sight;
    }
  }
  throw new Error("No seed with a nest in sight of the start");
}

export interface MazeratSight {
  readonly seed: number;
  /** Where on the canvas the Mazerat is drawn while it is in sight. */
  readonly mazerat: Box;
  /** The tick it is spawned on, counted from the start of the game. */
  readonly tick: number;
}

// Spec 2.4 (WP 10): Mazerats move, one cell every 10 or 13 ticks, so the Mazerat is followed for
// SIGHT_TICKS after it appears. The area it covers in that time, at most SIGHT_CELLS on a side,
// must be open, in the view, and clear of the Vermazer, the nests, the other Mazerats and the
// Mazerats' shots all that time, so that only this Mazerat is drawn there.
const SIGHT_TICKS = 2 * TICKS_PER_SECOND;
const SIGHT_CELLS = 12;

// The smallest box, not wrapped, that holds both boxes, measured the short way round.
function union(maze: Grid, a: Box, b: Box): Box {
  const dx = mod(b.x - a.x + maze.width / 2, maze.width) - maze.width / 2;
  const dy = mod(b.y - a.y + maze.height / 2, maze.height) - maze.height / 2;
  const x = Math.min(a.x, a.x + dx);
  const y = Math.min(a.y, a.y + dy);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, a.x + dx + b.width) - x,
    height: Math.max(a.y + a.height, a.y + dy + b.height) - y,
  };
}

let mazeratSight: MazeratSight | undefined;

// The first seed in which, with no key held, a Mazerat is spawned within the first 20 seconds
// and stays in sight in the start view for SIGHT_TICKS, alone in the area it covers.
export function mazeratInSight(): MazeratSight {
  if (mazeratSight !== undefined) return mazeratSight;
  for (let seed = 1; seed <= 20000; seed++) {
    let state = createGame(seed);
    const { maze, vermazer } = state;
    const origin = viewOrigin(maze, vermazer);
    if (!state.nests.some((h) => nearView(maze, origin, nestBox(h), 4))) {
      continue;
    }
    for (let tick = 1; tick <= 20 * TICKS_PER_SECOND; tick++) {
      const before = state.mazerats.length;
      state = step(state, NO_INPUT);
      if (state.mazerats.length <= before) continue;
      // The new Mazerat is the last to appear (2.4: the Mazerats are in the order they appeared).
      const index = state.mazerats.length - 1;
      const states = [state];
      let later = state;
      for (let t = 0; t < SIGHT_TICKS; t++) {
        later = step(later, NO_INPUT);
        states.push(later);
      }
      let area = mazeratBox(state.mazerats[index]);
      for (const s of states) {
        if (s.mazerats.length <= index) break;
        area = union(maze, area, mazeratBox(s.mazerats[index]));
      }
      const drawn = onCanvas(maze, origin, area);
      const alone = states.every(
        (s) =>
          s.mazerats.length > index &&
          s.mazerats.every(
            (o, i) => i === index || !overlaps(maze, area, mazeratBox(o)),
          ) &&
          !s.mazeratShots.some((o) => overlaps(maze, area, shotBox(o))) &&
          !s.nests.some((h) => overlaps(maze, area, nestBox(h))) &&
          !overlaps(maze, area, vermazerBox(s.vermazer)),
      );
      if (
        drawn !== undefined &&
        area.width <= SIGHT_CELLS &&
        area.height <= SIGHT_CELLS &&
        clear(maze, area) &&
        alone
      ) {
        mazeratSight = { seed, mazerat: drawn, tick };
        return mazeratSight;
      }
    }
  }
  throw new Error(
    "No seed with a Mazerat that stays in sight in the start view",
  );
}

// --- The Vermazer out of play ----------------------------------------------------------------

export interface DeathSight {
  readonly seed: number;
  /** Where the Vermazer's footprint is drawn on the canvas, in the middle of the view. */
  readonly vermazer: Box;
  /** The tick it dies on and the tick it comes back on, counted from the start of the game. */
  readonly died: number;
  readonly back: number;
}

// Spec 2.2 and 9.1 WP 11: the Vermazer, out of play, stays where it died, so the view does not
// move. The out-of-play time must be long enough to see, at least half a second.
const DEATH_TICKS = 30 * TICKS_PER_SECOND;
const MIN_OUT = TICKS_PER_SECOND / 2;

let deathSight: DeathSight | undefined;

// The first seed in which, with no key held, the Vermazer dies after 5 and within 30 seconds
// and, until it comes back, nothing is drawn on its footprint or next to it: no nest, Mazerat
// or Mazerat's shot.
export function deathInSight(): DeathSight {
  if (deathSight !== undefined) return deathSight;
  for (let seed = 1; seed <= 20000; seed++) {
    let state = createGame(seed);
    const lives = state.lives;
    let died = -1;
    for (let tick = 1; tick <= DEATH_TICKS && died < 0; tick++) {
      state = step(state, NO_INPUT);
      if (state.lives !== lives) died = tick;
    }
    // Not too early, so that the page is surely showing the game before it.
    if (died < 5 * TICKS_PER_SECOND) continue;
    const { maze, vermazer } = state;
    const near: Box = {
      x: vermazer.x - 1,
      y: vermazer.y - 1,
      width: VERMAZER + 2,
      height: VERMAZER + 2,
    };
    let clearAll = true;
    let back = died;
    while (
      state.respawn > 0 &&
      clearAll &&
      back - died <= 60 * TICKS_PER_SECOND
    ) {
      clearAll =
        !state.nests.some((h) => overlaps(maze, near, nestBox(h))) &&
        !state.mazerats.some((s) => overlaps(maze, near, mazeratBox(s))) &&
        !state.mazeratShots.some((s) => overlaps(maze, near, shotBox(s)));
      state = step(state, NO_INPUT);
      back++;
    }
    if (!clearAll || state.respawn > 0 || back - died < MIN_OUT) continue;
    const drawn = onCanvas(
      maze,
      viewOrigin(maze, vermazer),
      vermazerBox(vermazer),
    );
    if (drawn === undefined) continue;
    deathSight = { seed, vermazer: drawn, died, back };
    return deathSight;
  }
  throw new Error(
    "No seed in which the Vermazer dies early with nothing near it",
  );
}
