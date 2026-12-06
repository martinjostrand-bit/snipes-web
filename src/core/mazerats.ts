import { fits, overlaps, wrap, type Box, type Grid, type Point } from "./grid";
import { nextFloat, type Rng } from "./rng";
import { fireShot, type Shot } from "./shots";

// Spec 2.10: a Mazerat covers MAZERAT_W x MAZERAT_H cells; its position is its top-left cell.
export const MAZERAT_W = 4;
export const MAZERAT_H = 2;

type Axis = -1 | 0 | 1;
export type Turn = 1 | -1;

// Spec 2.4: the 8 directions clockwise on the screen, from up (y grows downwards). A random
// direction is item floor(v * 8) of this list, and turning one-eighth of a turn in sense
// `turn` moves `turn` places along it.
export const DIRECTIONS: readonly (readonly [Axis, Axis])[] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];
// Spec 2.4: a random turning sense is item floor(v * 2) of this list.
const TURNS: readonly Turn[] = [1, -1];

// Spec 2.4: the chances of keeping the current direction and of turning at random.
const KEEP_CHANCE = 3 / 4;
const RANDOM_TURN_CHANCE = 1 / 4;
// Spec 2.4: ticks from a diagonal step kept on course (sub-step 1) to the next, and from any
// other step, or staying put.
const DIAGONAL_TICKS = 13;
const STRAIGHT_TICKS = 10;
// Spec 2.4: the largest s at which a Mazerat fires, how far off the diagonal |(|dx| - |dy|)| may
// be for a diagonal shot, and the largest X or Y for a shot sideways or up or down at a Vermazer
// it does not head for.
const MAX_FIRE_S = 10;
const DIAGONAL_SLACK = 4;
const SIDE_RANGE = 2;
// Spec 2.4: directions by their place in DIRECTIONS.
const UP = 0;
const RIGHT = 2;
const DOWN = 4;
const LEFT = 6;

export interface Mazerat {
  readonly x: number;
  readonly y: number;
  readonly dx: Axis;
  readonly dy: Axis;
  /** 1 turns clockwise on the screen, -1 anticlockwise. */
  readonly turn: Turn;
  /** Ticks left before the Mazerat takes its next step. */
  readonly wait: number;
  /** Spec 3: its lasting identity, for drawing it. The rules never read it. */
  readonly id: number;
}

export function mazeratBox(mazerat: Point): Box {
  return { x: mazerat.x, y: mazerat.y, width: MAZERAT_W, height: MAZERAT_H };
}

// Spec 2.4: a Mazerat's face half is its right half when it goes down-left, left or up-left,
// else its left half; the other is its spear half.
export function facesRight(mazerat: { readonly dx: number }): boolean {
  return mazerat.dx < 0;
}

// Spec 2.4: a new Mazerat at `at` draws its direction, then its turning sense. Its wait runs
// out in the tick it appears, so it takes its first step on the next tick. `id` is its
// identity (3).
export function createMazerat(
  start: Rng,
  at: Point,
  id: number,
): [mazerat: Mazerat, next: Rng] {
  const [v, rng] = nextFloat(start);
  const [w, next] = nextFloat(rng);
  const [dx, dy] = DIRECTIONS[Math.floor(v * DIRECTIONS.length)];
  const turn = TURNS[Math.floor(w * TURNS.length)];
  return [{ x: at.x, y: at.y, dx, dy, turn, wait: 1, id }, next];
}

// Spec 2.4 and 4.3: every Mazerat whose wait is over steps and may fire, in the order they
// appeared. `nests` block them, and `vermazer` is where the Vermazer is after this tick's move.
// Returns the Mazerats, the shots they fired and the identities of the Mazerats that fired them.
export function stepMazerats(
  maze: Grid,
  start: Rng,
  nests: readonly Box[],
  mazerats: readonly Mazerat[],
  vermazer: Point,
  accuracy: number,
): { rng: Rng; mazerats: Mazerat[]; shots: Shot[]; fired: number[] } {
  let rng = start;
  const shots: Shot[] = [];
  const fired: number[] = [];
  const next = mazerats.map((mazerat) => {
    if (mazerat.wait > 0) return { ...mazerat, wait: mazerat.wait - 1 };
    let moved: Mazerat;
    let shot: Shot | undefined;
    [moved, rng] = moveMazerat(maze, rng, nests, mazerat, vermazer);
    [shot, rng] = aimAndFire(maze, rng, moved, vermazer, accuracy);
    if (shot !== undefined) {
      shots.push(shot);
      fired.push(mazerat.id);
    }
    return moved;
  });
  return { rng, mazerats: next, shots, fired };
}

// Spec 2.4: one step. It keeps its direction on the keep chance if that way is open;
// otherwise it starts from a random direction or the one to the Vermazer and turns one-eighth
// at a time in its own sense until a way is open. With none open it stays put, with the
// direction it started trying from.
function moveMazerat(
  maze: Grid,
  start: Rng,
  nests: readonly Box[],
  mazerat: Mazerat,
  vermazer: Point,
): [mazerat: Mazerat, next: Rng] {
  const open = (i: number): boolean =>
    canStep(maze, nests, mazeratBox(mazerat), i);
  let [v, rng] = nextFloat(start);
  let dir = directionIndex(mazerat.dx, mazerat.dy);
  const kept = v < KEEP_CHANCE && open(dir);
  if (!kept) {
    [v, rng] = nextFloat(rng);
    let first: number;
    if (v < RANDOM_TURN_CHANCE) {
      [v, rng] = nextFloat(rng);
      first = Math.floor(v * DIRECTIONS.length);
    } else {
      first = toward(maze, mazerat, vermazer).dir;
    }
    let found = false;
    for (let k = 0; k < DIRECTIONS.length && !found; k++) {
      dir = (first + k * mazerat.turn + DIRECTIONS.length) % DIRECTIONS.length;
      found = open(dir);
    }
    if (!found) {
      // It ends with the direction it started trying from, as in the original.
      const [dx, dy] = DIRECTIONS[first];
      return [{ ...mazerat, dx, dy, wait: STRAIGHT_TICKS - 1 }, rng];
    }
  }
  const [dx, dy] = DIRECTIONS[dir];
  const to = wrap(maze, { x: mazerat.x + dx, y: mazerat.y + dy });
  const ticks = kept && dx !== 0 && dy !== 0 ? DIAGONAL_TICKS : STRAIGHT_TICKS;
  return [{ ...mazerat, ...to, dx, dy, wait: ticks - 1 }, rng];
}

// Spec 2.1, 2.4 and 2.10: whether a Mazerat or ghost whose footprint is `from` can step in
// direction `i`: its footprint there covers no wall and no nest cell, and a diagonal step has
// at least one of the two straight positions on the way open too (no corner gaps).
export function canStep(
  maze: Grid,
  nests: readonly Box[],
  from: Box,
  i: number,
): boolean {
  const open = (mx: number, my: number): boolean => {
    const box = { ...from, x: from.x + mx, y: from.y + my };
    return fits(maze, box) && !nests.some((h) => overlaps(maze, box, h));
  };
  const [dx, dy] = DIRECTIONS[i];
  if (!open(dx, dy)) return false;
  return dx === 0 || dy === 0 || open(dx, 0) || open(0, dy);
}

// Spec 2.4: after its step, a Mazerat that has a firing direction (firingDirection) and is near
// enough fires that way on the fire chance, 1 / 2^(s + 1). No shot appears where its start
// would cover a wall.
function aimAndFire(
  maze: Grid,
  rng: Rng,
  mazerat: Mazerat,
  vermazer: Point,
  accuracy: number,
): [shot: Shot | undefined, next: Rng] {
  const { dir, dx, dy } = toward(maze, mazerat, vermazer);
  const fire = firingDirection(
    directionIndex(mazerat.dx, mazerat.dy),
    dir,
    dx,
    dy,
  );
  const s = Math.floor((Math.abs(dx) + Math.abs(dy)) / 2 ** (accuracy + 1));
  if (fire === undefined || s > MAX_FIRE_S) return [undefined, rng];
  const [v, next] = nextFloat(rng);
  if (v >= 1 / 2 ** (s + 1)) return [undefined, next];
  const [fx, fy] = DIRECTIONS[fire];
  return [fireShot(maze, mazeratBox(mazerat), fx, fy), next];
}

// Spec 2.4: the firing direction F of a Mazerat going `d` with the Vermazer in direction `p` at
// dx, dy, or undefined when it has none. Heading for the Vermazer it fires its own way, on a
// diagonal only when the Vermazer is nearly on it. Otherwise, with the Vermazer within 2 of the
// original's rows, it fires right or left when p and d are both among the right three or the
// left three; else, within 2 of its columns, up or down when both are among the top three or
// the bottom three.
function firingDirection(
  d: number,
  p: number,
  dx: number,
  dy: number,
): number | undefined {
  if (p === d) {
    const diagonal = d % 2 === 1;
    return !diagonal || Math.abs(Math.abs(dx) - Math.abs(dy)) < DIAGONAL_SLACK
      ? d
      : undefined;
  }
  // Whether p and d are both within one-eighth of a turn of `side`.
  const both = (side: number): boolean =>
    [p, d].every((i) => [0, 1, 7].includes((i - side + 8) % 8));
  if (Math.floor(Math.abs(dy) / 2) <= SIDE_RANGE) {
    const side = [RIGHT, LEFT].find(both);
    if (side !== undefined) return side;
  }
  if (Math.floor(Math.abs(dx) / 2) <= SIDE_RANGE) {
    return [UP, DOWN].find(both);
  }
  return undefined;
}

// Spec 2.4: the shortest signed distances from `from` to `to` with wrap-around (exactly half
// the maze counts as positive), and the direction to `to`: straight up or down when less than
// 2 columns off, straight left or right when less than 2 rows off, otherwise diagonal.
export function toward(
  maze: Grid,
  from: Point,
  to: Point,
): { dir: number; dx: number; dy: number } {
  const ahead = wrap(maze, { x: to.x - from.x, y: to.y - from.y });
  const dx = ahead.x > maze.width / 2 ? ahead.x - maze.width : ahead.x;
  const dy = ahead.y > maze.height / 2 ? ahead.y - maze.height : ahead.y;
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  if (Math.abs(dx) < 2) return { dir: directionIndex(0, sy), dx, dy };
  if (Math.abs(dy) < 2) return { dir: directionIndex(sx, 0), dx, dy };
  return { dir: directionIndex(sx, sy), dx, dy };
}

export function directionIndex(dx: number, dy: number): number {
  return DIRECTIONS.findIndex(([x, y]) => x === dx && y === dy);
}
