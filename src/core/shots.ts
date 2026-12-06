import { cellAt, wrap, type Box, type Grid, type Point } from "./grid";

// Spec 2.10: a shot covers SHOT_SIZE x SHOT_SIZE cells; its position is the top-left one.
export const SHOT_SIZE = 2;

// Spec 2.5: a bouncing shot draws N, from 1 to MOST_BOUNCES, when it is fired.
export const MOST_BOUNCES = 8;

export interface Shot {
  readonly x: number;
  readonly y: number;
  readonly dx: -1 | 0 | 1;
  readonly dy: -1 | 0 | 1;
  /** Spec 2.5: the bounces it has left; none when not given. */
  readonly bounces?: number;
  /** Spec 2.5: it has bounced, so it can hit the Vermazer. */
  readonly bounced?: boolean;
  /** Spec 2.5: the ticks since it appeared, which time its steps; 0 when not given. */
  readonly age?: number;
  /** Spec 3: a Vermazer's shot's number among its shots fired in the game, from 1, for drawing
   * it. The rules never read it. */
  readonly number?: number;
}

export function shotBox(shot: Point): Box {
  return { x: shot.x, y: shot.y, width: SHOT_SIZE, height: SHOT_SIZE };
}

// Spec 2.4 and 2.10: a shot appears just outside the footprint of whoever fires it (the
// Vermazer or a Mazerat), in the firing direction: over the footprint's middle two columns or
// rows when fired straight, touching the matching corner when fired diagonally. Undefined
// when no direction is given or a cell there is a wall.
export function fireShot(
  maze: Grid,
  from: Box,
  dx: -1 | 0 | 1,
  dy: -1 | 0 | 1,
): Shot | undefined {
  if (dx === 0 && dy === 0) return undefined;
  const at = wrap(maze, {
    x: from.x + spawnOffset(dx, from.width),
    y: from.y + spawnOffset(dy, from.height),
  });
  return fits(maze, at.x, at.y) ? { ...at, dx, dy } : undefined;
}

// Spec 2.5: whether a shot steps on the `age`-th tick after it appears: on ticks 1, 3, 5, 6, 8,
// 10, 11, ..., 2, 2 and 1 ticks apart in a repeating cycle.
export function stepsOn(age: number): boolean {
  return age > 0 && ((age - 1) % 5) % 2 === 0;
}

function spawnOffset(d: -1 | 0 | 1, size: number): number {
  if (d < 0) return -SHOT_SIZE;
  return d > 0 ? size : (size - SHOT_SIZE) / 2;
}

// Spec 2.1, 2.5 and 2.10: moves every shot on by one tick's flight. A shot whose footprint
// already covers a cell of a target's footprint (a shot fired onto a target, or a target that
// stepped onto it) disappears, and `hits` gets that target's index. Otherwise, if its step is
// due (stepsOn), it steps: a straight shot takes one straight step of one cell; a diagonal shot
// takes two, tested in turn: the horizontal one first heading up, the vertical one first
// heading down, the second from the first step's position. A shot disappears at the first step
// that would put its footprint on a wall, and when it enters a target's footprint at its new
// position, which then counts as a hit. Walls are unharmed. A diagonal shot with bounces left
// bounces instead of stopping, using one bounce: the blocked step's direction reverses, and the
// shot stays where it is when its first step was blocked, or ends at the first step's
// position, hitting what it covers there, when its second was. Once it has bounced,
// `afterBounce` are its targets too, after all of `targets`.
export function moveShots(
  maze: Grid,
  shots: readonly Shot[],
  targets: readonly Box[],
  afterBounce: readonly Box[] = [],
): { shots: Shot[]; hits: number[] } {
  const flying: Shot[] = [];
  const hits: number[] = [];
  const aimedAt = (s: Shot) =>
    s.bounced ? [...targets, ...afterBounce] : targets;
  for (const given of shots) {
    const shot = { ...given, age: (given.age ?? 0) + 1 };
    const { x, y, dx, dy } = shot;
    const struck = aimedAt(shot).findIndex((t) => overlaps(maze, shot, t));
    if (struck >= 0) {
      hits.push(struck);
      continue;
    }
    if (!stepsOn(shot.age)) {
      flying.push(shot);
      continue;
    }
    const left = shot.bounces ?? 0;
    const diagonal = dx !== 0 && dy !== 0;
    const first = wrap(maze, dy < 0 ? { x: x + dx, y } : { x, y: y + dy });
    if (diagonal && !fits(maze, first.x, first.y)) {
      // Spec 2.5: blocked on its first step, it stays and hits nothing on this tick.
      if (left > 0) {
        flying.push({
          ...shot,
          ...(dy < 0 ? { dx: -dx as -1 | 1 } : { dy: -dy as -1 | 1 }),
          bounces: left - 1,
          bounced: true,
        });
      }
      continue;
    }
    let moved: Shot = { ...shot, ...wrap(maze, { x: x + dx, y: y + dy }) };
    if (!fits(maze, moved.x, moved.y)) {
      if (!diagonal || left === 0) continue;
      // Spec 2.5: blocked on its second step, it ends at the first step's position.
      moved = {
        ...shot,
        ...first,
        ...(dy < 0 ? { dy: -dy as -1 | 1 } : { dx: -dx as -1 | 1 }),
        bounces: left - 1,
        bounced: true,
      };
    }
    const hit = aimedAt(moved).findIndex((t) => overlaps(maze, moved, t));
    if (hit >= 0) hits.push(hit);
    else flying.push(moved);
  }
  return { shots: flying, hits };
}

// Spec 2.10: a position is open when every cell of the footprint there is open, with wrap-around.
function fits(maze: Grid, x: number, y: number): boolean {
  for (let dy = 0; dy < SHOT_SIZE; dy++) {
    for (let dx = 0; dx < SHOT_SIZE; dx++) {
      if (cellAt(maze, { x: x + dx, y: y + dy }) === "wall") return false;
    }
  }
  return true;
}

// Whether the shot's footprint at `at` shares a cell with the box, with wrap-around.
function overlaps(maze: Grid, at: Point, box: Box): boolean {
  return (
    spans(at.x, box.x, box.width, maze.width) &&
    spans(at.y, box.y, box.height, maze.height)
  );
}

// Whether [a, a + SHOT_SIZE) and [b, b + length) meet on an axis that wraps after `size`.
function spans(a: number, b: number, length: number, size: number): boolean {
  const offset = (((a - b) % size) + size) % size;
  return offset < length || offset > size - SHOT_SIZE;
}
