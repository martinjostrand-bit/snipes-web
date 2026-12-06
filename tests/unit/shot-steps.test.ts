import { describe, expect, it } from "vitest";
import { cellAt, createGrid, type Grid, type Point } from "../../src/core/grid";
import { createRng, nextFloat, type Rng } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  type GameState,
  type InputState,
} from "../../src/core/state";
// Spec 2.7 (WP 13): these tests go on after a level is cleared; see play-on.ts.
import { playOn as step } from "../play-on";
// A namespace import, so that a missing export fails these tests one by one, not the file.
import * as view from "../../src/render/view";

// Spec 2.1, 2.4, 2.5, 2.10, 3 and 9.1 WP 16b: shots step as in the original.
//
// - A straight shot takes one straight step of one cell per tick. Every diagonal shot, the
//   Vermazer's and the Mazerats', takes its step as two straight steps of one cell: heading
//   up-left or up-right the horizontal step comes first, heading down-left or down-right the
//   vertical one. The second starts from the first step's position, so it ends on the diagonal
//   position. Each step is tested with the shot's 2 x 2 footprint, with wrap-around: it is
//   blocked when its footprint there covers a wall cell.
// - A shot with no bounces (a Mazerat's, a Vermazer's at a letter without bouncing, or one that
//   has used its N) disappears at the first blocked step, where it stood at the start of the
//   tick, and hits nothing more: not at the first step's position either. With both steps
//   open it moves to the diagonal position and hits only what it covers there.
// - A bouncing shot (the Vermazer's diagonal shots at G-L and Q-Z, 2.6) with bounces left
//   reverses only the blocked step's direction and uses one bounce. Blocked on its first step
//   it stays where it is and hits nothing on that tick; blocked on its second it ends the tick
//   at the first step's position and hits what it covers there, the Vermazer included, also on
//   the tick of its first bounce.
// - Spec 3: after a second-step bounce the shot is drawn sliding from its old position to the
//   first step's position; after a first-step bounce it is drawn where it is.
//
// Spec 2.5 (v0.25, WP 16c): a shot steps on ticks 1, 3, 5, 6, 8, 10, 11, ... after the tick it
// appears (3 steps every 5 ticks) and does not move between; a bounce is one of its steps.
// These tests are about steps, so `watch` and `watchMazeratShot` follow a shot step by step:
// they check that it does not move or turn on the ticks between its steps, and give it and
// the state after each step. A Mazerat's shot put into a state counts as one that appeared on
// the tick before. Where a test needs a tick between steps, it says so.
//
// The shots in flight are `state.shots` and `state.mazeratShots`, each with its position (`x`,
// `y`, the top-left cell) and direction (`dx`, `dy`), as in the WP 08 and WP 16 tests. A
// Mazerat's shot is put into the state as such plain data; a Vermazer's shot is fired by the
// Vermazer, so that how it keeps its bounces left stays the implementation's. Which value of
// the bounce draw gives which N is found out as in tests/unit/bounce.test.ts. Where a shot is
// drawn comes from `drawnPositions(state, alpha)` in src/render/view.ts (WP 11b).

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Shot = GameState["shots"][number];

interface Flying {
  readonly x: number;
  readonly y: number;
  readonly dir: Dir;
}

const VERMAZER = 4; // the Vermazer's footprint is VERMAZER x VERMAZER cells (2.10)
const SHOT = 2; // a shot's footprint is SHOT x SHOT cells (2.10)
const NEST = 4; // a nest's footprint is NEST x NEST cells (2.10)
const MOST = 8; // 2.5: N is at most 8

const UP: Dir = [0, -1];
const UP_RIGHT: Dir = [1, -1];
const RIGHT: Dir = [1, 0];
const DOWN_RIGHT: Dir = [1, 1];
const DOWN: Dir = [0, 1];
const DOWN_LEFT: Dir = [-1, 1];
const LEFT: Dir = [-1, 0];
const UP_LEFT: Dir = [-1, -1];
const DIAGONALS: [name: string, d: Dir][] = [
  ["up-right", UP_RIGHT],
  ["down-right", DOWN_RIGHT],
  ["down-left", DOWN_LEFT],
  ["up-left", UP_LEFT],
];
const STRAIGHTS: [name: string, d: Dir][] = [
  ["up", UP],
  ["right", RIGHT],
  ["down", DOWN],
  ["left", LEFT],
];

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

function plus(p: Point, [dx, dy]: Dir, k = 1): Point {
  return { x: p.x + k * dx, y: p.y + k * dy };
}

function wrapped(maze: Grid, p: Point): Point {
  return { x: mod(p.x, maze.width), y: mod(p.y, maze.height) };
}

function where(p: Point): Point {
  return { x: p.x, y: p.y };
}

function dirOf(s: { readonly dx: number; readonly dy: number }): Dir {
  return [(s.dx + 0) as Axis, (s.dy + 0) as Axis];
}

function look(s: Shot): Flying {
  return { ...where(s), dir: dirOf(s) };
}

// Spec 2.5 (v0.25): whether a shot steps on the t-th tick after the tick it appears, and the
// tick of its k-th step (k >= 1).
function stepsOn(t: number): boolean {
  return t > 0 && [0, 1, 3].includes(t % 5);
}

function tickOfStep(k: number): number {
  return 5 * Math.floor((k - 1) / 3) + [1, 3, 5][(k - 1) % 3];
}

// The tick, counted from 1 for the tick a Vermazer's shot is fired on as `watch` counts, on which
// it takes its k-th step.
function ticksFor(k: number): number {
  return tickOfStep(k) + 1;
}

function at(maze: Grid, p: Point, dir: Dir): Flying {
  return { ...wrapped(maze, p), dir };
}

function fire([fireX, fireY]: Dir): InputState {
  return { ...NO_INPUT, fireX, fireY };
}

// Spec 2.5: heading up-left or up-right the horizontal step comes first, heading down-left or
// down-right the vertical one.
function horizontalFirst([, dy]: Dir): boolean {
  return dy < 0;
}

// The position after a diagonal shot's first straight step from q.
function firstStep(q: Point, d: Dir): Point {
  return horizontalFirst(d)
    ? { x: q.x + d[0], y: q.y }
    : { x: q.x, y: q.y + d[1] };
}

// The direction after a bounce on the first step: that step's direction reverses.
function turnedFirst([dx, dy]: Dir): Dir {
  return horizontalFirst([dx, dy])
    ? [(0 - dx) as Axis, dy]
    : [dx, (0 - dy) as Axis];
}

// The direction after a bounce on the second step: the other direction reverses.
function turnedSecond([dx, dy]: Dir): Dir {
  return horizontalFirst([dx, dy])
    ? [dx, (0 - dy) as Axis]
    : [(0 - dx) as Axis, dy];
}

// An open grid, walls at the given cells (wrapped).
function grid(width: number, height: number, walls: readonly Point[] = []) {
  const set = new Set(
    walls.map((w) => `${mod(w.x, width)},${mod(w.y, height)}`),
  );
  return createGrid(width, height, ({ x, y }) =>
    set.has(`${x},${y}`) ? "wall" : "open",
  );
}

// Spec 2.10: the cells of a footprint at p, wrapped.
function cellsOf(maze: Grid, p: Point, size: number): string[] {
  const result: string[] = [];
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      const c = wrapped(maze, { x: p.x + dx, y: p.y + dy });
      result.push(`${c.x},${c.y}`);
    }
  }
  return result;
}

function covers(maze: Grid, p: Point, size: number, cell: Point): boolean {
  const c = wrapped(maze, cell);
  return cellsOf(maze, p, size).includes(`${c.x},${c.y}`);
}

// Spec 2.10: whether a shot's footprint at p covers no wall, with wrap-around.
function fits(maze: Grid, p: Point): boolean {
  for (let dy = 0; dy < SHOT; dy++) {
    for (let dx = 0; dx < SHOT; dx++) {
      if (cellAt(maze, { x: p.x + dx, y: p.y + dy }) === "wall") return false;
    }
  }
  return true;
}

// Spec 2.10: where a Vermazer's shot fired d appears, next to the Vermazer at p.
function spawnFor(p: Point, [dx, dy]: Dir): Point {
  return {
    x: dx < 0 ? p.x - SHOT : dx > 0 ? p.x + VERMAZER : p.x + 1,
    y: dy < 0 ? p.y - SHOT : dy > 0 ? p.y + VERMAZER : p.y + 1,
  };
}

// --- The test's own model of a shot's flight (2.5, 2.10) -----------------------------------

// One tick of a shot at p going d with `left` bounces left, walls only.
function stepModel(
  maze: Grid,
  p: Point,
  d: Dir,
  left: number,
): { kind: "move" | "stop" | "first" | "second"; next?: Flying } {
  const diagonal = d[0] !== 0 && d[1] !== 0;
  if (!diagonal) {
    const next = plus(p, d);
    return fits(maze, next)
      ? { kind: "move", next: at(maze, next, d) }
      : { kind: "stop" };
  }
  const first = firstStep(p, d);
  if (!fits(maze, first)) {
    return left > 0
      ? { kind: "first", next: at(maze, p, turnedFirst(d)) }
      : { kind: "stop" };
  }
  if (!fits(maze, plus(p, d))) {
    return left > 0
      ? { kind: "second", next: at(maze, first, turnedSecond(d)) }
      : { kind: "stop" };
  }
  return { kind: "move", next: at(maze, plus(p, d), d) };
}

// Where a shot that starts at `start` going d with n bounces is after each tick, from the tick
// it appears to the last tick before it disappears at a wall. Nothing else is in its way.
function model(maze: Grid, start: Point, d: Dir, n: number): Flying[] {
  const path: Flying[] = [at(maze, start, d)];
  let left = n;
  while (path.length < 5000) {
    const last = path[path.length - 1];
    const { kind, next } = stepModel(maze, last, last.dir, left);
    if (next === undefined) return path;
    if (kind !== "move") left--;
    path.push(next);
  }
  throw new Error("The test's flight never ends");
}

// --- The PRNG ------------------------------------------------------------------------------

function values(rng: Rng, n: number): number[] {
  const result: number[] = [];
  let r = rng;
  for (let i = 0; i < n; i++) {
    let v: number;
    [v, r] = nextFloat(r);
    result.push(v);
  }
  return result;
}

const found = new Map<string, Rng>();

// A PRNG whose next value lies in [from, to).
function rngIn(from: number, to: number): Rng {
  const key = `${from},${to}`;
  const known = found.get(key);
  if (known !== undefined) return known;
  for (let seed = 0; seed < 20_000_000; seed++) {
    const rng = createRng(seed);
    const [v] = values(rng, 1);
    if (v >= from && v < to) {
      found.set(key, rng);
      return rng;
    }
  }
  throw new Error(`No PRNG state for ${key}`);
}

// --- Games ---------------------------------------------------------------------------------

const games = new Map<string, GameState>();

function game(skill: string): GameState {
  let g = games.get(skill);
  if (g === undefined) {
    g = createGame(1, skill);
    games.set(skill, g);
  }
  return g;
}

interface Setup {
  readonly maze: Grid;
  readonly vermazer: Point;
  readonly skill?: string;
  readonly rng?: Rng;
  readonly nests?: readonly Point[];
  readonly mazeratShots?: readonly Flying[];
}

// A game at `skill` (G1, bouncing and no other feature, if not given) in `maze` with the
// Vermazer at `vermazer`, in play, the given nests with no hits taken and the given Mazerats' shots,
// and nothing else.
function arena(setup: Setup): GameState {
  const g = game(setup.skill ?? "G1");
  const template = createGame(1, "A1").nests[0];
  return {
    ...g,
    maze: setup.maze,
    vermazer: { ...g.vermazer, ...wrapped(setup.maze, setup.vermazer) },
    nests: (setup.nests ?? []).map((h) => ({
      ...template,
      ...wrapped(setup.maze, h),
      hits: 0,
    })),
    mazerats: [],
    ghosts: [],
    shots: [],
    mazeratShots: (setup.mazeratShots ?? []).map((s) => ({
      ...wrapped(setup.maze, s),
      dx: s.dir[0],
      dy: s.dir[1],
    })),
    rng: setup.rng ?? g.rng,
    respawn: 0,
  };
}

interface Watched {
  /** The Vermazer's shot where it appeared, then after each of its steps, while it is there. */
  readonly path: Flying[];
  /** The state after the tick it was fired on, then after the tick of each of its steps;
   * the last is the state after the tick it was gone on, if it is gone. */
  readonly states: GameState[];
  /** The state after each tick, the first being the tick it was fired on. */
  readonly ticks: GameState[];
  /** The shot was gone before it had taken `limit` - 1 steps. */
  readonly ended: boolean;
}

// Holds the fire keys d on the first tick, then nothing, and follows the one shot fired until
// it is gone or has taken `limit` - 1 steps, so that `path` has at most `limit` places.
// `change`, if given, may change the state after a tick (counted from 1, the firing tick). On
// the ticks between its steps the shot must be where it was, going the same way (2.5).
function watch(
  state: GameState,
  d: Dir,
  options: {
    readonly limit?: number;
    readonly change?: (s: GameState, tick: number) => GameState;
  } = {},
): Watched {
  const limit = options.limit ?? 400;
  const states: GameState[] = [];
  const ticks: GameState[] = [];
  const path: Flying[] = [];
  let s = state;
  for (let tick = 1; path.length < limit; tick++) {
    s = step(s, tick === 1 ? fire(d) : NO_INPUT);
    if (options.change) s = options.change(s, tick);
    ticks.push(s);
    expect(s.shots.length, `tick ${tick}`).toBeLessThanOrEqual(1);
    const due = tick === 1 || stepsOn(tick - 1);
    if (s.shots.length === 0) {
      expect(tick, "no shot was fired").toBeGreaterThan(1);
      states.push(s);
      return { path, states, ticks, ended: true };
    }
    const now = look(s.shots[0]);
    if (due) {
      path.push(now);
      states.push(s);
    } else {
      expect(now, `tick ${tick}, between steps`).toEqual(path[path.length - 1]);
    }
  }
  return { path, states, ticks, ended: false };
}

// Steps a game with no input and follows its one Mazerat's shot, which appeared on the tick
// before, until it is gone or has taken `limit` steps: the shot after each step, and the
// states after the tick of each step (and of the tick it is gone on). On the ticks between
// its steps it must be where it was, going the same way (2.5).
function watchMazeratShot(
  state: GameState,
  limit = 40,
): { path: Flying[]; states: GameState[] } {
  const path: Flying[] = [];
  const states: GameState[] = [];
  let last = state.mazeratShots.map(look)[0];
  let s = state;
  for (let tick = 1; path.length < limit; tick++) {
    s = step(s, NO_INPUT);
    expect(s.mazeratShots.length, `tick ${tick}`).toBeLessThanOrEqual(1);
    if (s.mazeratShots.length === 0) {
      states.push(s);
      break;
    }
    const now = look(s.mazeratShots[0]);
    if (stepsOn(tick)) {
      path.push(now);
      states.push(s);
    } else {
      expect(now, `tick ${tick}, between steps`).toEqual(last);
    }
    last = now;
  }
  return { path, states };
}

// A corridor 200 cells long, open from row 1 to row 8, with walls on rows 0 and 9: a shot
// fired down-right along it bounces off its two walls, away from the Vermazer at its left end.
const corridor = createGrid(200, 10, ({ y }) =>
  y === 0 || y === 9 ? "wall" : "open",
);
const IN_CORRIDOR = { x: 10, y: 1 };

let table: number[] | undefined;

// How often a shot bounces for a draw in the bottom of each eighth of the PRNG's range.
function bounceTable(): number[] {
  if (table !== undefined) return table;
  table = range(0, 7).map((b) => {
    const seen = watch(
      arena({
        maze: corridor,
        vermazer: IN_CORRIDOR,
        rng: rngIn(b / 8, b / 8 + 1 / 64),
      }),
      DOWN_RIGHT,
    );
    if (!seen.ended) return -1;
    return seen.path.filter(
      (p, i) =>
        i > 0 &&
        (p.dir[0] !== seen.path[i - 1].dir[0] ||
          p.dir[1] !== seen.path[i - 1].dir[1]),
    ).length;
  });
  return table;
}

// A PRNG whose next draw gives a bouncing shot n bounces.
function rngFor(n: number): Rng {
  const b = bounceTable().indexOf(n);
  if (b < 0) throw new Error(`No draw gives ${n} bounces`);
  return rngIn(b / 8, b / 8 + 1 / 64);
}

// --- The places the tests use --------------------------------------------------------------

// The Vermazer in an open 240 x 240 field at P; a shot it fires d is at Q = q(d) after K steps,
// so path[K] is Q, and the walls of a test are around Q.
const SIZE = 240;
const P = { x: 100, y: 100 };
const K = 8;

function q(d: Dir): Point {
  return plus(spawnFor(P, d), d, K);
}

// The cell just beyond the shot's footprint at p on each axis, in the direction d.
function beyond(p: Point, [dx, dy]: Dir): { cx: number; ry: number } {
  return {
    cx: dx > 0 ? p.x + SHOT : p.x - 1,
    ry: dy > 0 ? p.y + SHOT : p.y - 1,
  };
}

// The end cell of a wall that blocks only the straight position a shot at p going d tests
// first: the diagonal position and the other straight position stay open.
function firstOnlyCell(p: Point, d: Dir): Point {
  const { cx, ry } = beyond(p, d);
  return horizontalFirst(d)
    ? { x: cx, y: p.y + 1 }
    : { x: d[0] > 0 ? p.x : p.x + 1, y: ry };
}

// A wall line of 8 cells from that end cell, running away from the shot's way: down from it
// heading up, sideways away from the diagonal heading down.
function firstOnlyWall(p: Point, d: Dir): Point[] {
  const end = firstOnlyCell(p, d);
  return range(0, 7).map((i) =>
    horizontalFirst(d)
      ? { x: end.x, y: end.y + i }
      : { x: end.x - i * d[0], y: end.y },
  );
}

// The end cell of a wall that blocks only the straight position a shot at p going d tests
// second: the diagonal position and the first straight position stay open.
function secondOnlyCell(p: Point, d: Dir): Point {
  const { cx, ry } = beyond(p, d);
  return horizontalFirst(d)
    ? { x: d[0] > 0 ? p.x : p.x + 1, y: ry }
    : { x: cx, y: p.y };
}

function secondOnlyWall(p: Point, d: Dir): Point[] {
  const end = secondOnlyCell(p, d);
  return range(0, 7).map((i) =>
    horizontalFirst(d)
      ? { x: end.x - i * d[0], y: end.y }
      : { x: end.x, y: end.y - i },
  );
}

// A horizontal wall whose end is the diagonal position's far corner: both straight positions
// are open, so only the second step is blocked.
function diagonalOnlyWall(p: Point, d: Dir): Point[] {
  const { cx, ry } = beyond(p, d);
  return range(0, 7).map((i) => ({ x: cx + i * d[0], y: ry }));
}

// Long walls across the way: a horizontal one beyond the footprint's top or bottom side, and a
// vertical one beyond its left or right side, each 21 cells long around p.
function rowWall(p: Point, d: Dir): Point[] {
  return range(-10, 10).map((i) => ({ x: p.x + i, y: beyond(p, d).ry }));
}

function columnWall(p: Point, d: Dir): Point[] {
  return range(-10, 10).map((i) => ({ x: beyond(p, d).cx, y: p.y + i }));
}

// Two wall cells that touch at a corner, each touching the shot's footprint at p: the
// diagonal position is open, both straight positions are blocked (2.1, 2.10).
function gapWalls(p: Point, [dx, dy]: Dir): Point[] {
  const { cx, ry } = beyond(p, [dx, dy]);
  return [
    { x: cx, y: dy > 0 ? p.y : p.y + 1 },
    { x: dx > 0 ? p.x : p.x + 1, y: ry },
  ];
}

// The cell that the shot's footprint covers at its first step's position from p going d, and
// at neither p nor the diagonal position.
function firstStepOnlyCell(p: Point, d: Dir): Point {
  return firstOnlyCell(p, d);
}

// The top-left cell of a 4 x 4 footprint whose one corner is `cell` and that lies away from
// the way of a shot at p going d: it covers `cell` but not p, nor the diagonal position, nor
// any position of the shot's straight line.
function boxAway(p: Point, d: Dir, cell: Point): Point {
  return horizontalFirst(d)
    ? { x: d[0] > 0 ? cell.x : cell.x - 3, y: cell.y }
    : { x: d[0] > 0 ? cell.x - 3 : cell.x, y: cell.y };
}

// ===========================================================================================

// The test's own checks of the places above, for a shot at Q(d) going d (2.10).
function checkPlaces(d: Dir): void {
  {
    const p = q(d);
    const field = grid(SIZE, SIZE);
    const first = firstStep(p, d);
    const other = horizontalFirst(d)
      ? { x: p.x, y: p.y + d[1] }
      : { x: p.x + d[0], y: p.y };
    const diagonal = plus(p, d);
    const blocked = (walls: Point[]) => {
      const maze = grid(SIZE, SIZE, walls);
      return {
        here: !fits(maze, p),
        first: !fits(maze, first),
        other: !fits(maze, other),
        diagonal: !fits(maze, diagonal),
      };
    };
    expect(fits(field, p)).toBe(true);
    expect(blocked(firstOnlyWall(p, d))).toEqual({
      here: false,
      first: true,
      other: false,
      diagonal: false,
    });
    expect(blocked(secondOnlyWall(p, d))).toEqual({
      here: false,
      first: false,
      other: true,
      diagonal: false,
    });
    expect(blocked(diagonalOnlyWall(p, d))).toEqual({
      here: false,
      first: false,
      other: false,
      diagonal: true,
    });
    expect(blocked(gapWalls(p, d))).toEqual({
      here: false,
      first: true,
      other: true,
      diagonal: false,
    });
    expect(blocked([...rowWall(p, d), ...columnWall(p, d)])).toEqual({
      here: false,
      first: true,
      other: true,
      diagonal: true,
    });
    // The cell only the first step's position covers, and a box around it away from the way.
    const cell = firstStepOnlyCell(p, d);
    expect(covers(field, first, SHOT, cell)).toBe(true);
    expect(covers(field, p, SHOT, cell)).toBe(false);
    expect(covers(field, diagonal, SHOT, cell)).toBe(false);
    const box = boxAway(p, d, cell);
    expect(covers(field, box, NEST, cell)).toBe(true);
    for (let k = -K - 1; k <= 20; k++) {
      expect(covers(field, box, NEST, plus(p, d, k)), `${k} steps`).toBe(false);
      for (const c of cellsOf(field, plus(p, d, k), SHOT)) {
        const [x, y] = c.split(",").map(Number);
        expect(covers(field, box, NEST, { x, y }), `${k} steps`).toBe(false);
      }
    }
    // The Vermazer's footprint is open and away from every wall of the tests.
    const walls = [
      ...firstOnlyWall(p, d),
      ...secondOnlyWall(p, d),
      ...diagonalOnlyWall(p, d),
      ...rowWall(p, d),
      ...columnWall(p, d),
    ];
    for (const w of walls) {
      for (let y = P.y - 1; y <= P.y + VERMAZER; y++) {
        for (let x = P.x - 1; x <= P.x + VERMAZER; x++) {
          expect(w).not.toEqual({ x, y });
        }
      }
    }
  }
}

describe("2.5 Bullets: which straight step a diagonal shot tests first", () => {
  // A Vermazer's shot at a letter without bouncing: the wall end that blocks the straight
  // position tested first stops it; one that blocks only the other straight position does
  // not. Heading up the horizontal step comes first, heading down the vertical one.
  it.each(DIAGONALS)(
    "heading %s, a Vermazer's shot at A1 stops at a wall end that blocks the step it tests first, and passes one that blocks only the other",
    (name, d) => {
      checkPlaces(d);
      const p = q(d);
      for (const [walls, stops] of [
        [firstOnlyWall(p, d), true],
        [secondOnlyWall(p, d), false],
      ] as const) {
        const maze = grid(SIZE, SIZE, walls);
        const begin = arena({ maze, vermazer: P, skill: "A1" });
        const watched = watch(begin, d, { limit: K + 4 });
        for (let t = 0; t <= K; t++) {
          expect(watched.path[t], `${name}, step ${t}`).toEqual(
            at(maze, plus(spawnFor(P, d), d, t), d),
          );
        }
        if (stops) {
          // Gone on the tick it would step, from where it stood.
          expect(watched.ended, name).toBe(true);
          expect(watched.path, name).toHaveLength(K + 1);
        } else {
          expect(watched.path[K + 1], name).toEqual(at(maze, plus(p, d), d));
          expect(watched.path[K + 2], name).toEqual(at(maze, plus(p, d, 2), d));
        }
        for (const s of watched.states) expect(s.lives, name).toBe(begin.lives);
        // Spec 2.5: the wall is unharmed.
        expect(watched.states[watched.states.length - 1].maze, name).toEqual(
          maze,
        );
      }
    },
  );

  it.each(["A1", "G1", "Z1"])(
    "a Mazerat's diagonal shot at %s stops at a wall end that blocks the step it tests first, and passes one that blocks only the other",
    (skill) => {
      for (const [name, d] of DIAGONALS) {
        const p = q(d);
        for (const [walls, stops] of [
          [firstOnlyWall(p, d), true],
          [secondOnlyWall(p, d), false],
        ] as const) {
          const maze = grid(SIZE, SIZE, walls);
          // The Vermazer far from the shot's way.
          const begin = arena({
            maze,
            vermazer: plus(P, [-1, 0], 60),
            skill,
            mazeratShots: [at(maze, p, d)],
          });
          const { path, states } = watchMazeratShot(begin, 3);
          if (stops) {
            expect(path, `${name}: gone at once`).toEqual([]);
          } else {
            expect(path, name).toEqual([
              at(maze, plus(p, d), d),
              at(maze, plus(p, d, 2), d),
              at(maze, plus(p, d, 3), d),
            ]);
          }
          // Never bounces, and draws nothing.
          for (const s of states) expect(s.rng, name).toEqual(begin.rng);
        }
      }
    },
  );

  // A Vermazer's shot with N = 1 at G1 is fired d0 at a long vertical wall, bounces once, and
  // goes on as e with no bounces left. Then it meets the wall end of the test at R.
  // Heading up (d0 up), its first step is blocked: it bounces where it is. Heading down, its
  // second step is: it bounces at its first step's position, one cell down.
  const M = 6;
  function afterOneBounce(e: Dir) {
    const d0: Dir = [(0 - e[0]) as Axis, e[1]];
    const q0 = q(d0);
    const q1 = horizontalFirst(d0) ? q0 : plus(q0, [0, e[1]]);
    const r = plus(q1, e, M);
    return { d0, q0, q1, r, column: columnWall(q0, d0) };
  }

  it.each(DIAGONALS)(
    "heading %s, a Vermazer's shot with no bounces left stops at a wall end that blocks the step it tests first, and passes one that blocks only the other",
    (name, e) => {
      const { d0, q0, q1, r, column } = afterOneBounce(e);
      for (const [end, stops] of [
        [firstOnlyWall(r, e), true],
        [secondOnlyWall(r, e), false],
      ] as const) {
        const maze = grid(SIZE, SIZE, [...column, ...end]);
        // The test's own check of its layout: one bounce, then a straight run to R.
        const one = model(maze, spawnFor(P, d0), d0, 1);
        expect(one[K], name).toEqual(at(maze, q0, d0));
        expect(one[K + 1], name).toEqual(at(maze, q1, e));
        expect(one[K + 1 + M], name).toEqual(at(maze, r, e));

        const watched = watch(
          arena({ maze, vermazer: P, rng: rngFor(1) }),
          d0,
          {
            limit: K + M + 5,
          },
        );
        expect(watched.path.slice(0, K + M + 2), name).toEqual(
          one.slice(0, K + M + 2),
        );
        if (stops) {
          expect(watched.ended, name).toBe(true);
          expect(watched.path, name).toHaveLength(K + M + 2);
        } else {
          expect(watched.path[K + M + 2], name).toEqual(
            at(maze, plus(r, e), e),
          );
          expect(watched.path[K + M + 3], name).toEqual(
            at(maze, plus(r, e, 2), e),
          );
        }
      }
    },
  );
});

describe("2.5 Bullets: a bouncing shot reverses only the blocked step's direction", () => {
  it.each(DIAGONALS)(
    "heading %s, a blocked first step reverses only that direction and the shot stays where it is; a wall end at the other straight position takes no bounce",
    (name, d) => {
      const p = q(d);
      // Only the straight position tested second blocked: the shot passes, keeping its bounce.
      const passing = grid(SIZE, SIZE, secondOnlyWall(p, d));
      const passed = watch(
        arena({ maze: passing, vermazer: P, rng: rngFor(1) }),
        d,
        {
          limit: K + 4,
        },
      );
      expect(passed.path.slice(K, K + 4), name).toEqual(
        [0, 1, 2, 3].map((k) => at(passing, plus(p, d, k), d)),
      );
      const long = horizontalFirst(d) ? columnWall(p, d) : rowWall(p, d);
      for (const walls of [firstOnlyWall(p, d), long]) {
        const maze = grid(SIZE, SIZE, walls);
        const begin = arena({ maze, vermazer: P, rng: rngFor(MOST) });
        const { path, states } = watch(begin, d, { limit: K + 3 });
        expect(path[K], name).toEqual(at(maze, p, d));
        const turned = turnedFirst(d);
        expect(path[K + 1], `${name}: the bounce`).toEqual(at(maze, p, turned));
        // The shot moves in its new direction from the next tick.
        expect(path[K + 2], `${name}: after the bounce`).toEqual(
          at(maze, plus(p, turned), turned),
        );
        for (const s of states) expect(s.lives, name).toBe(begin.lives);
      }
    },
  );

  it.each(DIAGONALS)(
    "heading %s, a blocked second step reverses only that direction and the shot ends the tick at the first step's position",
    (name, d) => {
      const p = q(d);
      const long = horizontalFirst(d) ? rowWall(p, d) : columnWall(p, d);
      for (const walls of [diagonalOnlyWall(p, d), long]) {
        const maze = grid(SIZE, SIZE, walls);
        const begin = arena({ maze, vermazer: P, rng: rngFor(MOST) });
        const { path, states } = watch(begin, d, { limit: K + 3 });
        expect(path[K], name).toEqual(at(maze, p, d));
        const turned = turnedSecond(d);
        const first = firstStep(p, d);
        expect(path[K + 1], `${name}: the bounce`).toEqual(
          at(maze, first, turned),
        );
        expect(path[K + 2], `${name}: after the bounce`).toEqual(
          at(maze, plus(first, turned), turned),
        );
        for (const s of states) expect(s.lives, name).toBe(begin.lives);
      }
    },
  );
});

// Spec 2.5 (v0.25, WP 16c): two bounces on consecutive steps (WP 16b: consecutive ticks).
describe("2.5 Bullets / 2.10 Sizes: corners and corner gaps take two bounces on consecutive steps", () => {
  // The shot's footprint at Q touches both walls. A corner's walls run 10 cells past it; a
  // corner gap is two wall cells that touch at a corner.
  // [direction, after the first step, after the second step, after the third step], as the
  // offset from Q and the direction.
  const EXPECTED: [name: string, d: Dir, ticks: [offset: Point, dir: Dir][]][] =
    [
      [
        "down-right",
        DOWN_RIGHT,
        [
          [{ x: 0, y: 0 }, UP_RIGHT],
          [{ x: 0, y: 0 }, UP_LEFT],
          [{ x: -1, y: -1 }, UP_LEFT],
        ],
      ],
      [
        "down-left",
        DOWN_LEFT,
        [
          [{ x: 0, y: 0 }, UP_LEFT],
          [{ x: 0, y: 0 }, UP_RIGHT],
          [{ x: 1, y: -1 }, UP_RIGHT],
        ],
      ],
      [
        "up-right",
        UP_RIGHT,
        [
          [{ x: 0, y: 0 }, UP_LEFT],
          [{ x: -1, y: 0 }, DOWN_LEFT],
          [{ x: -2, y: 1 }, DOWN_LEFT],
        ],
      ],
      [
        "up-left",
        UP_LEFT,
        [
          [{ x: 0, y: 0 }, UP_RIGHT],
          [{ x: 1, y: 0 }, DOWN_RIGHT],
          [{ x: 2, y: 1 }, DOWN_RIGHT],
        ],
      ],
    ];
  const PLACES: [name: string, walls: (p: Point, d: Dir) => Point[]][] = [
    ["a corner", (p, d) => [...rowWall(p, d), ...columnWall(p, d)]],
    ["a corner gap", gapWalls],
  ];

  for (const [place, walls] of PLACES) {
    it.each(EXPECTED)(
      `heading %s into ${place} with at least two bounces left`,
      (name, d, ticks) => {
        const p = q(d);
        const maze = grid(SIZE, SIZE, walls(p, d));
        for (const n of [2, 3, MOST]) {
          const { path } = watch(
            arena({ maze, vermazer: P, rng: rngFor(n) }),
            d,
            {
              limit: K + 5,
            },
          );
          expect(path[K], `${name}, N = ${n}`).toEqual(at(maze, p, d));
          ticks.forEach(([offset, dir], i) => {
            expect(path[K + 1 + i], `${name}, N = ${n}, step ${i + 1}`).toEqual(
              at(maze, { x: p.x + offset.x, y: p.y + offset.y }, dir),
            );
          });
        }
      },
    );

    it.each(EXPECTED)(
      `heading %s into ${place} with one bounce left, the second step stops it`,
      (name, d, ticks) => {
        const p = q(d);
        const maze = grid(SIZE, SIZE, walls(p, d));
        const begin = arena({ maze, vermazer: P, rng: rngFor(1) });
        const watched = watch(begin, d, { limit: K + 5 });
        expect(watched.path[K], name).toEqual(at(maze, p, d));
        const [offset, dir] = ticks[0];
        expect(watched.path[K + 1], name).toEqual(
          at(maze, { x: p.x + offset.x, y: p.y + offset.y }, dir),
        );
        expect(watched.ended, name).toBe(true);
        expect(watched.path, name).toHaveLength(K + 2);
        for (const s of watched.states) expect(s.lives, name).toBe(begin.lives);
      },
    );
  }
});

describe("2.1 Maze / 2.5 Bullets: diagonal shots step across the maze edges", () => {
  // A 64 x 48 maze. Each case: the shot's position Q, where it is after an open step, the
  // wall cell beyond the edge that blocks only the step that crosses it, and where a bounce
  // leaves it.
  const W = 64;
  const H = 48;
  type Case = [
    name: string,
    d: Dir,
    q: Point,
    open: Point,
    wall: Point,
    bounced: Flying,
  ];
  const FIRST: Case[] = [
    [
      "down-right",
      DOWN_RIGHT,
      { x: 20, y: 47 },
      { x: 21, y: 0 },
      { x: 20, y: 1 },
      { x: 20, y: 47, dir: UP_RIGHT },
    ],
    [
      "down-left",
      DOWN_LEFT,
      { x: 20, y: 47 },
      { x: 19, y: 0 },
      { x: 21, y: 1 },
      { x: 20, y: 47, dir: UP_LEFT },
    ],
    [
      "up-right",
      UP_RIGHT,
      { x: 63, y: 20 },
      { x: 0, y: 19 },
      { x: 1, y: 21 },
      { x: 63, y: 20, dir: UP_LEFT },
    ],
    [
      "up-left",
      UP_LEFT,
      { x: 0, y: 20 },
      { x: 63, y: 19 },
      { x: 63, y: 21 },
      { x: 0, y: 20, dir: UP_RIGHT },
    ],
  ];
  const SECOND: Case[] = [
    [
      "down-right",
      DOWN_RIGHT,
      { x: 63, y: 20 },
      { x: 0, y: 21 },
      { x: 1, y: 22 },
      { x: 63, y: 21, dir: DOWN_LEFT },
    ],
    [
      "down-left",
      DOWN_LEFT,
      { x: 0, y: 20 },
      { x: 63, y: 21 },
      { x: 63, y: 22 },
      { x: 0, y: 21, dir: DOWN_RIGHT },
    ],
    [
      "up-right",
      UP_RIGHT,
      { x: 20, y: 0 },
      { x: 21, y: 47 },
      { x: 22, y: 47 },
      { x: 21, y: 0, dir: DOWN_RIGHT },
    ],
    [
      "up-left",
      UP_LEFT,
      { x: 20, y: 0 },
      { x: 19, y: 47 },
      { x: 19, y: 47 },
      { x: 19, y: 0, dir: DOWN_LEFT },
    ],
  ];

  // Where the Vermazer stands so that its shot fired d is at `target` after K + 1 ticks.
  function shooterFor(target: Point, [dx, dy]: Dir): Point {
    const offset = spawnFor({ x: 0, y: 0 }, [dx, dy]);
    return wrapped(grid(W, H), {
      x: target.x - K * dx - offset.x,
      y: target.y - K * dy - offset.y,
    });
  }

  for (const [which, cases] of [
    ["first", FIRST],
    ["second", SECOND],
  ] as const) {
    it.each(cases)(
      `heading %s, a shot whose ${which} step crosses an edge moves with wrap-around, and stops or bounces when the wall that blocks that step is on the other side`,
      (name, d, target, open, wall, bounced) => {
        // The test's own check: that step crosses the edge, and the wall blocks only it.
        const first = firstStep(target, d);
        const crossing = which === "first" ? first : plus(target, d);
        expect(wrapped(grid(W, H), crossing), name).not.toEqual(crossing);
        if (which === "second") {
          expect(wrapped(grid(W, H), first), name).toEqual(first);
        }
        const walled = grid(W, H, [wall]);
        expect(fits(walled, target), name).toBe(true);
        expect(fits(walled, first), name).toBe(which === "second");
        expect(fits(walled, plus(target, d)), name).toBe(which === "first");

        // With no wall: the Vermazer's shot, at a letter without and with bouncing, and a
        // Mazerat's shot move on across the edge.
        const field = grid(W, H);
        for (const skill of ["A1", "G1"]) {
          const { path } = watch(
            arena({ maze: field, vermazer: shooterFor(target, d), skill }),
            d,
            { limit: K + 3 },
          );
          expect(path[K], `${name} at ${skill}`).toEqual({ ...target, dir: d });
          expect(path[K + 1], `${name} at ${skill}`).toEqual({
            ...open,
            dir: d,
          });
        }
        const moved = watchMazeratShot(
          arena({
            maze: field,
            vermazer: { x: 30, y: 30 },
            mazeratShots: [{ ...target, dir: d }],
          }),
          1,
        );
        expect(moved.path, `${name}, a Mazerat's shot`).toEqual([
          { ...open, dir: d },
        ]);

        // With the wall: a shot with no bounces stops where it stood.
        const stopped = watch(
          arena({ maze: walled, vermazer: shooterFor(target, d), skill: "A1" }),
          d,
          { limit: K + 3 },
        );
        expect(stopped.path[K], name).toEqual({ ...target, dir: d });
        expect(stopped.ended, name).toBe(true);
        expect(stopped.path, name).toHaveLength(K + 1);
        const gone = watchMazeratShot(
          arena({
            maze: walled,
            vermazer: { x: 30, y: 30 },
            skill: "G1",
            mazeratShots: [{ ...target, dir: d }],
          }),
          1,
        );
        expect(gone.path, `${name}, a Mazerat's shot`).toEqual([]);

        // A bouncing shot bounces off it.
        const bouncing = watch(
          arena({
            maze: walled,
            vermazer: shooterFor(target, d),
            rng: rngFor(MOST),
          }),
          d,
          { limit: K + 3 },
        );
        expect(bouncing.path[K], name).toEqual({ ...target, dir: d });
        expect(bouncing.path[K + 1], name).toEqual(bounced);
      },
    );
  }
});

describe("2.5 Bullets: what a diagonal shot hits on its two steps", () => {
  // The nest's or the Vermazer's footprint covers a cell of the first step's position, and
  // neither the shot's position, nor the diagonal position, nor anything on the shot's line.
  function boxAtFirstStep(p: Point, d: Dir): Point {
    return boxAway(p, d, firstStepOnlyCell(p, d));
  }

  // With both steps open, an entity covered only at the first step's position is not hit.
  function notHitWhenBothOpen(name: string, d: Dir): void {
    const p = q(d);
    const maze = grid(SIZE, SIZE);
    const nest = boxAtFirstStep(p, d);
    for (const skill of ["A1", "G1"]) {
      const { path, states } = watch(
        arena({ maze, vermazer: P, skill, nests: [nest] }),
        d,
        { limit: K + 6 },
      );
      expect(path.slice(K, K + 6), `${name} at ${skill}`).toEqual(
        range(0, 5).map((k) => at(maze, plus(p, d, k), d)),
      );
      for (const s of states) {
        expect(
          s.nests.map((h) => h.hits),
          `${name} at ${skill}`,
        ).toEqual([0]);
      }
    }
    // A Mazerat's shot passes a nest, and the Vermazer, covered only there.
    for (const target of ["nest", "vermazer"] as const) {
      const begin = arena({
        maze,
        vermazer: target === "vermazer" ? nest : plus(P, [-1, 0], 60),
        skill: "A1",
        nests: target === "nest" ? [nest] : [],
        mazeratShots: [at(maze, p, d)],
      });
      const { path, states } = watchMazeratShot(begin, 4);
      expect(path, `${name}, ${target}`).toEqual(
        range(1, 4).map((k) => at(maze, plus(p, d, k), d)),
      );
      for (const s of states) {
        expect(s.lives, `${name}, ${target}`).toBe(begin.lives);
        expect(s.respawn, `${name}, ${target}`).toBe(0);
        expect(
          s.nests.map((h) => h.hits),
          `${name}, ${target}`,
        ).toEqual(target === "nest" ? [0] : []);
      }
    }
  }

  // A shot stopped on its second step hits nothing at the first step's position.
  function notHitWhenStopped(name: string, d: Dir): void {
    const p = q(d);
    const maze = grid(SIZE, SIZE, diagonalOnlyWall(p, d));
    const nest = boxAtFirstStep(p, d);
    // A Vermazer's shot at a letter without bouncing.
    const watched = watch(
      arena({ maze, vermazer: P, skill: "A1", nests: [nest] }),
      d,
      { limit: K + 4 },
    );
    expect(watched.path[K], name).toEqual(at(maze, p, d));
    expect(watched.ended, name).toBe(true);
    expect(watched.path, name).toHaveLength(K + 1);
    for (const s of watched.states) {
      expect(
        s.nests.map((h) => h.hits),
        name,
      ).toEqual([0]);
    }
    // A Mazerat's shot, with a nest or the Vermazer there.
    for (const target of ["nest", "vermazer"] as const) {
      for (const skill of ["A1", "G1"]) {
        const begin = arena({
          maze,
          vermazer: target === "vermazer" ? nest : plus(P, [-1, 0], 60),
          skill,
          nests: target === "nest" ? [nest] : [],
          mazeratShots: [at(maze, p, d)],
        });
        const { path, states } = watchMazeratShot(begin, 3);
        expect(path, `${name}, ${target} at ${skill}`).toEqual([]);
        for (const s of states) {
          expect(s.lives, `${name}, ${target} at ${skill}`).toBe(begin.lives);
          expect(s.respawn, `${name}, ${target} at ${skill}`).toBe(0);
          expect(
            s.nests.map((h) => h.hits),
            `${name}, ${target} at ${skill}`,
          ).toEqual(target === "nest" ? [0] : []);
        }
      }
    }
  }

  it.each(DIAGONALS)(
    "heading %s, an entity covered only at the first step's position is hit by a second-step bounce, on its first bounce, and not with both steps open or by a shot stopped on its second step",
    (name, d) => {
      notHitWhenBothOpen(name, d);
      notHitWhenStopped(name, d);
      const p = q(d);
      const maze = grid(SIZE, SIZE, diagonalOnlyWall(p, d));
      const nest = boxAtFirstStep(p, d);
      const watched = watch(
        arena({ maze, vermazer: P, rng: rngFor(MOST), nests: [nest] }),
        d,
        { limit: K + 4 },
      );
      expect(watched.path[K], name).toEqual(at(maze, p, d));
      for (let t = 0; t <= K; t++) {
        expect(
          watched.states[t].nests.map((h) => h.hits),
          name,
        ).toEqual([0]);
      }
      // The hit: the nest takes it and the shot is gone.
      expect(
        watched.states[K + 1].nests.map((h) => h.hits),
        name,
      ).toEqual([1]);
      expect(watched.ended, name).toBe(true);
      expect(watched.path, name).toHaveLength(K + 1);
    },
  );

  it.each(DIAGONALS)(
    "heading %s, a second-step bounce hits the Vermazer it covers at the first step's position, on the tick of its first bounce",
    (name, d) => {
      const p = q(d);
      const maze = grid(SIZE, SIZE, diagonalOnlyWall(p, d));
      const spot = boxAtFirstStep(p, d);
      const begin = arena({ maze, vermazer: P, rng: rngFor(MOST) });
      // The Vermazer moves there after the tick of the step before the bounce.
      const watched = watch(begin, d, {
        limit: K + 4,
        change: (s, tick) =>
          tick === ticksFor(K)
            ? { ...s, vermazer: { ...s.vermazer, ...spot } }
            : s,
      });
      expect(watched.path[K], name).toEqual(at(maze, p, d));
      expect(watched.states[K].lives, name).toBe(begin.lives);
      const hit = watched.states[K + 1];
      expect(hit.lives, name).toBe(begin.lives - 1);
      expect(hit.respawn, name).toBeGreaterThan(0);
      expect(hit.shots, name).toEqual([]);
    },
  );

  it.each(DIAGONALS)(
    "heading %s, a first-step bounce does not hit the Vermazer covering its position on that tick, and does on the next",
    (name, d) => {
      const p = q(d);
      const maze = grid(SIZE, SIZE, firstOnlyWall(p, d));
      // A spot for the Vermazer whose footprint covers the shot's at Q and no wall.
      const spot = {
        x: d[0] > 0 ? p.x - 2 : p.x,
        y: d[1] > 0 ? p.y - 2 : p.y,
      };
      for (let y = spot.y; y < spot.y + VERMAZER; y++) {
        for (let x = spot.x; x < spot.x + VERMAZER; x++) {
          expect(cellAt(maze, { x, y }), name).toBe("open");
        }
      }
      const begin = arena({ maze, vermazer: P, rng: rngFor(MOST) });
      const watched = watch(begin, d, {
        limit: K + 4,
        change: (s, tick) =>
          tick === ticksFor(K)
            ? { ...s, vermazer: { ...s.vermazer, ...spot } }
            : s,
      });
      expect(watched.path[K], name).toEqual(at(maze, p, d));
      // The bounce: the shot stays, and the Vermazer it covers is not hit.
      expect(watched.path[K + 1], name).toEqual(at(maze, p, turnedFirst(d)));
      expect(watched.states[K + 1].lives, name).toBe(begin.lives);
      expect(watched.states[K + 1].respawn, name).toBe(0);
      // The next tick it hits the Vermazer where it stands, whether or not a step is due then
      // (2.5, v0.25: hits are found in the first stage of every tick).
      const hit = watched.ticks[ticksFor(K + 1)];
      expect(hit.lives, name).toBe(begin.lives - 1);
      expect(hit.respawn, name).toBeGreaterThan(0);
      expect(hit.shots, name).toEqual([]);
    },
  );
});

describe("2.5 Bullets: each bounce uses one of N", () => {
  it("a shot bouncing between two walls bounces N times, then stops, for N from 1 to 8", () => {
    // The test's own check: each eighth of the bounce draw's range gives a different N.
    expect([...bounceTable()].sort((a, b) => a - b)).toEqual(range(1, MOST));
    // The test's own check of the corridor's model: rows 1 to 8 are open, so a shot going
    // down-right bounces on its first step at the bottom wall, at row 7, staying there, and
    // on its second step at the top wall, at row 1, one cell further right.
    const start = spawnFor(IN_CORRIDOR, DOWN_RIGHT);
    const two = model(corridor, start, DOWN_RIGHT, 2);
    const turns = two.flatMap((p, i) =>
      i > 0 &&
      (p.dir[0] !== two[i - 1].dir[0] || p.dir[1] !== two[i - 1].dir[1])
        ? [{ before: two[i - 1], after: p }]
        : [],
    );
    expect(turns).toHaveLength(2);
    expect(turns[0].before.y).toBe(7);
    expect(where(turns[0].after)).toEqual(where(turns[0].before));
    expect(turns[0].after.dir).toEqual(UP_RIGHT);
    expect(turns[1].before.y).toBe(1);
    expect(where(turns[1].after)).toEqual({ x: turns[1].before.x + 1, y: 1 });
    expect(turns[1].after.dir).toEqual(DOWN_RIGHT);
    // Through the game, for each N.
    for (const n of range(1, MOST)) {
      const watched = watch(
        arena({ maze: corridor, vermazer: IN_CORRIDOR, rng: rngFor(n) }),
        DOWN_RIGHT,
      );
      expect(watched.ended, `N = ${n}`).toBe(true);
      expect(watched.path, `N = ${n}`).toEqual(
        model(corridor, start, DOWN_RIGHT, n),
      );
    }
  });
});

describe("2.5 Bullets: straight shots are unchanged", () => {
  it.each(["A1", "G1", "Z1"])(
    "a straight shot at %s stops at a wall cell in its way and passes one just beside it",
    (skill) => {
      for (const [name, d] of STRAIGHTS) {
        const start = spawnFor(P, d);
        const ahead = plus(start, d, 6);
        // A wall cell in line with one of the shot's two cells, or just beside its way.
        for (const side of [0, 1, -1, SHOT]) {
          const cell =
            d[0] !== 0
              ? {
                  x: d[0] > 0 ? ahead.x + SHOT - 1 : ahead.x,
                  y: start.y + side,
                }
              : {
                  x: start.x + side,
                  y: d[1] > 0 ? ahead.y + SHOT - 1 : ahead.y,
                };
          const inWay = side === 0 || side === 1;
          // A wall line further on ends the flight of a shot that passes.
          const far = plus(start, d, 30);
          const line = range(-20, 20).map((i) =>
            d[0] !== 0
              ? { x: far.x, y: start.y + i }
              : { x: start.x + i, y: far.y },
          );
          const maze = grid(SIZE, SIZE, [cell, ...line]);
          const watched = watch(arena({ maze, vermazer: P, skill }), d, {
            limit: 60,
          });
          expect(watched.ended, `${name}, ${side}`).toBe(true);
          const expected = model(maze, start, d, MOST);
          expect(watched.path, `${name}, ${side}`).toEqual(expected);
          expect(watched.path.length, `${name}, ${side}`).toBe(
            inWay ? 6 : expected.length,
          );
          if (!inWay) expect(expected.length).toBeGreaterThan(20);
          for (const p of watched.path) expect(p.dir).toEqual(d);
        }
      }
    },
  );

  it.each(["A1", "Z1"])(
    "a Mazerat's straight shot at %s steps one cell at a time and stops at the first wall",
    (skill) => {
      for (const [name, d] of STRAIGHTS) {
        const p = q(d);
        const far = plus(p, d, 10);
        const line = range(-20, 20).map((i) =>
          d[0] !== 0 ? { x: far.x, y: p.y + i } : { x: p.x + i, y: far.y },
        );
        const maze = grid(SIZE, SIZE, line);
        const begin = arena({
          maze,
          vermazer: plus(P, [0, 1], 60),
          skill,
          mazeratShots: [at(maze, p, d)],
        });
        const { path } = watchMazeratShot(begin, 20);
        expect(path, name).toEqual(model(maze, p, d, 0).slice(1));
        expect(path.length, name).toBeGreaterThan(5);
      }
    },
  );
});

describe("3 Presentation: Motion — a bounced shot is drawn where the bounce leaves it", () => {
  const ALPHAS = [0, 0.25, 0.5, 0.75, 0.96875];

  function drawnShot(state: GameState, alpha: number): Point {
    return view.drawnPositions(state, alpha).shots[0];
  }

  function expectNear(maze: Grid, got: Point, want: Point, what: string): void {
    // Compared modulo the maze's size, so a drawn point may or may not be wrapped.
    const dx =
      mod(got.x - want.x + maze.width / 2, maze.width) - maze.width / 2;
    const dy =
      mod(got.y - want.y + maze.height / 2, maze.height) - maze.height / 2;
    expect(Math.abs(dx), `${what}: x ${got.x}, want ${want.x}`).toBeLessThan(
      1e-9,
    );
    expect(Math.abs(dy), `${what}: y ${got.y}, want ${want.y}`).toBeLessThan(
      1e-9,
    );
  }

  it.each(DIAGONALS)(
    "heading %s, after a second-step bounce it slides from its old position to the first step's position",
    (name, d) => {
      const p = q(d);
      const long = horizontalFirst(d) ? rowWall(p, d) : columnWall(p, d);
      for (const walls of [diagonalOnlyWall(p, d), long]) {
        const maze = grid(SIZE, SIZE, walls);
        const { states, ticks } = watch(
          arena({ maze, vermazer: P, rng: rngFor(MOST) }),
          d,
          {
            limit: K + 4,
          },
        );
        const bounce = states[K + 1];
        const first = firstStep(p, d);
        expect(look(bounce.shots[0]), name).toEqual(
          at(maze, first, turnedSecond(d)),
        );
        // Spec 3 (v0.25): it slides evenly over the ticks until its next step is due. The
        // ticks are counted from the firing tick, ticks[0].
        const from = tickOfStep(K + 1);
        const span = tickOfStep(K + 2) - from;
        for (let j = 0; j < span; j++) {
          for (const alpha of ALPHAS) {
            const progress = (j + alpha) / span;
            expectNear(
              maze,
              drawnShot(ticks[from + j], alpha),
              {
                x: p.x + (first.x - p.x) * progress,
                y: p.y + (first.y - p.y) * progress,
              },
              `${name}, ${j} ticks after the bounce at ${alpha}`,
            );
          }
        }
        // On its next step it slides on from there in its new direction.
        const next = states[K + 2];
        const nextSpan = tickOfStep(K + 3) - tickOfStep(K + 2);
        for (const alpha of ALPHAS) {
          const turned = turnedSecond(d);
          expectNear(
            maze,
            drawnShot(next, alpha),
            {
              x: first.x + (turned[0] * alpha) / nextSpan,
              y: first.y + (turned[1] * alpha) / nextSpan,
            },
            `${name}, the next step at ${alpha}`,
          );
        }
      }
    },
  );

  it("slides the short way when the first step crosses a maze edge", () => {
    // Heading up-right at the right edge, the horizontal step crosses it and the vertical one
    // is blocked by a wall above.
    const W = 64;
    const H = 48;
    const target = { x: 63, y: 20 };
    const maze = grid(W, H, [{ x: 1, y: 19 }]);
    const vermazer = wrapped(maze, {
      x: target.x - K - VERMAZER,
      y: target.y + K + SHOT,
    });
    const { states, ticks } = watch(
      arena({ maze, vermazer, rng: rngFor(MOST) }),
      UP_RIGHT,
      { limit: K + 3 },
    );
    expect(look(states[K].shots[0])).toEqual({ ...target, dir: UP_RIGHT });
    const bounce = states[K + 1];
    expect(look(bounce.shots[0])).toEqual({ x: 0, y: 20, dir: DOWN_RIGHT });
    // Over the ticks until its next step is due (spec 3, v0.25).
    const from = tickOfStep(K + 1);
    const span = tickOfStep(K + 2) - from;
    for (let j = 0; j < span; j++) {
      for (const alpha of ALPHAS) {
        expectNear(
          maze,
          drawnShot(ticks[from + j], alpha),
          { x: 63 + (j + alpha) / span, y: 20 },
          `${j} ticks after the bounce at ${alpha}`,
        );
      }
    }
  });

  it.each(DIAGONALS)(
    "heading %s into a corner, it is drawn where it is after a first-step bounce",
    (name, d) => {
      const p = q(d);
      const maze = grid(SIZE, SIZE, [...rowWall(p, d), ...columnWall(p, d)]);
      const { states, ticks } = watch(
        arena({ maze, vermazer: P, rng: rngFor(MOST) }),
        d,
        {
          limit: K + 3,
        },
      );
      const bounce = states[K + 1];
      expect(look(bounce.shots[0]), name).toEqual(at(maze, p, turnedFirst(d)));
      // On every tick until its next step (spec 3, v0.25).
      const from = tickOfStep(K + 1);
      for (let j = from; j < tickOfStep(K + 2); j++) {
        for (const alpha of ALPHAS) {
          expectNear(
            maze,
            drawnShot(ticks[j], alpha),
            p,
            `${name}, tick ${j} at ${alpha}`,
          );
        }
      }
    },
  );
});
