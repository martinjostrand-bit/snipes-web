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

// Spec 2.2, 2.4, 2.5, 2.6, 2.10, 4.3 and 9.1 WP 16: bouncing diagonal shots.
//
// - At the letters with bouncing shots (G to L and Q to Z, 2.6) a diagonal shot the Vermazer
//   fires draws N, from 1 to 8, with one `nextFloat` from `state.rng` on the tick it is fired.
//   Nothing is drawn for a straight shot, for a Mazerat's shot, at the other letters, or when no
//   shot is fired. The tests do not assume which value gives which N: they find out, per
//   eighth of the PRNG's range, how often the shot bounces, and check that the eight
//   eighths give each N from 1 to 8 once.
// - The shots in flight stay in `state.shots`, each with its position (`x`, `y`, its top-left
//   cell) and direction (`dx`, `dy`), as in the WP 08 tests. How a shot keeps its bounces left
//   is the implementation's, but it is plain data in the state.
// - Spec 2.5 (v0.24, WP 16b): a diagonal shot steps as two straight steps, the horizontal one
//   first heading up-left or up-right and the vertical one first heading down-left or
//   down-right. A bounce reverses only the blocked step's direction and uses one bounce:
//   blocked on its first step the shot stays where it is; blocked on its second it ends the
//   tick at the first step's position. So a corner or a corner gap takes two bounces on two
//   ticks in a row. With no bounces left it stops at the first blocked step, like any shot:
//   it disappears on the tick it would step there. (WP 16b replaced the WP 16 rule that a
//   bounce stays put and reverses both directions at a corner, a corner gap or a wall end.)
// - A shot that has bounced hits the Vermazer in play, who comes last in the order of 2.5, and
//   kills it (2.2): `state.lives` drops by one and `state.respawn` is above 0.
// - Spec 2.5 (v0.25, WP 16c): a shot steps on ticks 1, 3, 5, 6, 8, 10, 11, ... after the tick
//   it appears (3 steps every 5 ticks) and does not move between; a bounce is one of its steps
//   and does not change the cycle. The test's model gives a flight step by step; `watch` checks
//   that the shot does not move or turn between steps and gives its steps too.
//
// The games have no nests, Mazerats or ghosts unless a test says so, so nothing else draws from
// the PRNG.

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Mazerat = GameState["mazerats"][number];
type Shot = GameState["shots"][number];

const VERMAZER = 4; // the Vermazer's footprint is VERMAZER x VERMAZER cells (2.10)
const SHOT = 2; // a shot's footprint is SHOT x SHOT cells (2.10)
const KEEP = 3 / 4; // a Mazerat's keep chance (2.4)
const MOST = 8; // 2.5: N is at most 8
const PATIENCE = 10 * 60 * 60; // ten minutes of ticks, the longest a test waits for a spawn

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
// Spec 2.6: the letters with bouncing diagonal shots.
const BOUNCING = [..."GHIJKLQRSTUVWXYZ"];
const NOT_BOUNCING = LETTERS.filter((l) => !BOUNCING.includes(l));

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
const EIGHT = [...STRAIGHTS, ...DIAGONALS];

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

// The direction of a shot, with -0 read as 0.
function dirOf(s: { readonly dx: number; readonly dy: number }): Dir {
  return [(s.dx + 0) as Axis, (s.dy + 0) as Axis];
}

function same(a: Dir, b: Dir): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function opposite([dx, dy]: Dir): Dir {
  return [(0 - dx) as Axis, (0 - dy) as Axis];
}

function fire([fireX, fireY]: Dir, keys: Partial<InputState> = {}): InputState {
  return { ...NO_INPUT, fireX, fireY, ...keys };
}

// An open grid, walls at the given cells.
function grid(width: number, height: number, walls: readonly Point[] = []) {
  const set = new Set(
    walls.map((w) => `${mod(w.x, width)},${mod(w.y, height)}`),
  );
  return createGrid(width, height, ({ x, y }) =>
    set.has(`${x},${y}`) ? "wall" : "open",
  );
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

interface Flying {
  readonly x: number;
  readonly y: number;
  readonly dir: Dir;
}

// Spec 2.5: heading up-left or up-right the horizontal step comes first, heading down-left or
// down-right the vertical one.
function firstStep(p: Point, [dx, dy]: Dir): Point {
  return dy < 0 ? { x: p.x + dx, y: p.y } : { x: p.x, y: p.y + dy };
}

// Spec 2.5 and 2.10: what a shot at p going d with `left` bounces left does on its next tick,
// walls only: it moves on, stops, or bounces on its first or its second straight step, and
// where it is after it with which direction.
function stepAt(
  maze: Grid,
  p: Point,
  d: Dir,
  left: number,
): { kind: "move" | "stop" | "first" | "second"; next?: Flying } {
  const [dx, dy] = d;
  if (dx === 0 || dy === 0) {
    const next = plus(p, d);
    return fits(maze, next)
      ? { kind: "move", next: { ...wrapped(maze, next), dir: d } }
      : { kind: "stop" };
  }
  const first = firstStep(p, d);
  if (!fits(maze, first)) {
    if (left === 0) return { kind: "stop" };
    const dir: Dir = dy < 0 ? [(0 - dx) as Axis, dy] : [dx, (0 - dy) as Axis];
    return { kind: "first", next: { ...wrapped(maze, p), dir } };
  }
  if (!fits(maze, plus(p, d))) {
    if (left === 0) return { kind: "stop" };
    const dir: Dir = dy < 0 ? [dx, (0 - dy) as Axis] : [(0 - dx) as Axis, dy];
    return { kind: "second", next: { ...wrapped(maze, first), dir } };
  }
  return { kind: "move", next: { ...wrapped(maze, plus(p, d)), dir: d } };
}

// Where a shot that starts at `start` going d with n bounces is after each of its steps, from
// where it appears to its last place before it disappears at a wall, or its first `limit`
// places. Nothing else is in its way.
function model(
  maze: Grid,
  start: Point,
  d: Dir,
  n: number,
  limit?: number,
): Flying[] {
  const path: Flying[] = [{ ...wrapped(maze, start), dir: d }];
  let left = n;
  while (path.length < (limit ?? 5000)) {
    const at = path[path.length - 1];
    const { kind, next } = stepAt(maze, at, at.dir, left);
    if (next === undefined) return path;
    if (kind !== "move") left--;
    path.push(next);
  }
  if (limit !== undefined) return path;
  throw new Error("The test's flight never ends");
}

function bounces(path: readonly Flying[]): number {
  return path.filter((p, i) => i > 0 && !same(p.dir, path[i - 1].dir)).length;
}

// Spec 2.5 (v0.25): whether a shot steps on the t-th tick after the tick it appears, how many
// steps it has taken by then, and the tick of its k-th step (k >= 1).
function stepsOn(t: number): boolean {
  return t > 0 && [0, 1, 3].includes(t % 5);
}

function stepsBy(t: number): number {
  return 3 * Math.floor(t / 5) + [0, 1, 1, 2, 2][t % 5];
}

function tickOfStep(k: number): number {
  return 5 * Math.floor((k - 1) / 3) + [1, 3, 5][(k - 1) % 3];
}

// The ticks `watch` must run, the firing tick included, to see a shot's k-th step.
function ticksFor(k: number): number {
  return tickOfStep(k) + 1;
}

// A flight given step by step (the model's), as it is after each tick from the tick it
// appears until it disappears on the step after its last.
function perTick(steps: readonly Flying[]): Flying[] {
  const gone = tickOfStep(steps.length);
  return range(0, gone - 1).map((t) => steps[stepsBy(t)]);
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

// How many draws lead from `before` to `after`; -1 if not 0 to 64.
function drawsUsed(before: Rng, after: Rng): number {
  let r = before;
  for (let n = 0; n <= 64; n++) {
    if (r.state === after.state) return n;
    r = nextFloat(r)[1];
  }
  return -1;
}

const found = new Map<string, Rng>();

// A PRNG whose next values lie in the given ranges [from, to), one range per draw.
function rngIn(...ranges: (readonly [number, number])[]): Rng {
  const key = JSON.stringify(ranges);
  const known = found.get(key);
  if (known !== undefined) return known;
  for (let seed = 0; seed < 20_000_000; seed++) {
    const rng = createRng(seed);
    const v = values(rng, ranges.length);
    if (ranges.every(([from, to], i) => v[i] >= from && v[i] < to)) {
      found.set(key, rng);
      return rng;
    }
  }
  throw new Error(`No PRNG state for ${key}`);
}

// The bottom and the top of the b-th eighth of the PRNG's range.
function low(b: number): readonly [number, number] {
  return [b / 8, b / 8 + 1 / 64];
}

function high(b: number): readonly [number, number] {
  return [(b + 1) / 8 - 1 / 64, (b + 1) / 8];
}

const KEEPS = [0, KEEP] as const; // a Mazerat's keep chance succeeds (2.4)
const SURE = [0, 1 / 4096] as const; // below every fire chance 2.4 can give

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
  readonly mazerats?: readonly Mazerat[];
  readonly respawn?: number;
}

// A game at `skill` (G1, bouncing and no other feature, if not given) in `maze` with the
// Vermazer at `vermazer`, in play, and nothing else.
function arena(setup: Setup): GameState {
  const g = game(setup.skill ?? "G1");
  return {
    ...g,
    maze: setup.maze,
    vermazer: { ...g.vermazer, x: setup.vermazer.x, y: setup.vermazer.y },
    nests: [],
    mazerats: setup.mazerats ?? [],
    ghosts: [],
    shots: [],
    mazeratShots: [],
    rng: setup.rng ?? g.rng,
    respawn: setup.respawn ?? 0,
  };
}

interface Watched {
  /** The shot after each tick from the one it was fired on, while it is there. */
  readonly path: Flying[];
  /** The shot where it appeared and after each of its steps (2.5), while it is there. */
  readonly steps: Flying[];
  /** The state after each tick, the first being the tick it was fired on. */
  readonly states: GameState[];
  /** The shot was gone before `limit` ticks had passed. */
  readonly ended: boolean;
}

// Holds the fire keys d on the first tick, then nothing (or `keys(tick)` from the second tick
// on), and follows the one shot fired until it is gone or `limit` ticks have passed.
// `change`, if given, may change the state after a tick. On the ticks between its steps the
// shot must be where it was, going the same way (2.5, v0.25).
function watch(
  state: GameState,
  d: Dir,
  options: {
    readonly limit?: number;
    readonly keys?: (tick: number) => InputState;
    readonly change?: (s: GameState, tick: number) => GameState;
  } = {},
): Watched {
  const limit = options.limit ?? 400;
  const states: GameState[] = [];
  const path: Flying[] = [];
  let s = state;
  for (let tick = 1; tick <= limit; tick++) {
    s = step(s, tick === 1 ? fire(d) : (options.keys?.(tick) ?? NO_INPUT));
    if (options.change) s = options.change(s, tick);
    states.push(s);
    expect(s.shots.length, `tick ${tick}`).toBeLessThanOrEqual(1);
    if (s.shots.length === 0) {
      expect(tick, "no shot was fired").toBeGreaterThan(1);
      return { path, steps: stepsOf(path), states, ended: true };
    }
    const now = { ...where(s.shots[0]), dir: dirOf(s.shots[0]) };
    if (tick > 1 && !stepsOn(tick - 1)) {
      expect(now, `tick ${tick}, between steps`).toEqual(path[path.length - 1]);
    }
    path.push(now);
  }
  return { path, steps: stepsOf(path), states, ended: false };
}

// The places of a flight followed tick by tick on the ticks of its steps, and where it
// appeared.
function stepsOf(path: readonly Flying[]): Flying[] {
  return path.filter((_, t) => t === 0 || stepsOn(t));
}

// A corridor 200 cells long, open from row 1 to row 8, with walls on rows 0 and 9: a shot
// fired diagonally along it bounces off its two walls, away from the Vermazer at its left end.
const corridor = createGrid(200, 10, ({ y }) =>
  y === 0 || y === 9 ? "wall" : "open",
);
const IN_CORRIDOR = { x: 10, y: 1 };
const CORRIDOR_SHOT = spawnFor(IN_CORRIDOR, DOWN_RIGHT);

let table: number[] | undefined;

// How often a shot bounces for a draw in the bottom of each eighth of the PRNG's range.
function bounceTable(): number[] {
  if (table !== undefined) return table;
  table = range(0, 7).map((b) => {
    const seen = watch(
      arena({ maze: corridor, vermazer: IN_CORRIDOR, rng: rngIn(low(b)) }),
      DOWN_RIGHT,
    );
    return seen.ended ? bounces(seen.path) : -1;
  });
  return table;
}

// A PRNG whose next draw gives a bouncing shot n bounces.
function rngFor(n: number): Rng {
  const b = bounceTable().indexOf(n);
  if (b < 0) throw new Error(`No draw gives ${n} bounces`);
  return rngIn(low(b));
}

// --- Walls that a diagonal shot at q going d meets on its next step ------------------------

// The column and row just beyond the shot's footprint at q in the direction d.
function beyond(q: Point, [dx, dy]: Dir): { cx: number; ry: number } {
  return {
    cx: dx > 0 ? q.x + SHOT : q.x - 1,
    ry: dy > 0 ? q.y + SHOT : q.y - 1,
  };
}

interface Kind {
  readonly name: string;
  /** The wall cells. */
  readonly walls: (q: Point, d: Dir) => Point[];
  /** Where a bouncing shot at q going d is after its bounce, and its direction (2.5). */
  readonly after: (q: Point, d: Dir) => Flying;
}

// Spec 2.5: a bounce on the first step stays where it is and reverses that step's direction
// (dx heading up, dy heading down); a bounce on the second step ends at the first step's
// position and reverses the other direction.
function onFirst(q: Point, [dx, dy]: Dir): Flying {
  return {
    ...q,
    dir: dy < 0 ? [(0 - dx) as Axis, dy] : [dx, (0 - dy) as Axis],
  };
}

function onSecond(q: Point, [dx, dy]: Dir): Flying {
  return {
    ...firstStep(q, [dx, dy]),
    dir: dy < 0 ? [dx, (0 - dy) as Axis] : [(0 - dx) as Axis, dy],
  };
}

// A horizontal wall across its way: only the vertical straight position is blocked. Heading
// down that is the first step, heading up the second: dy reverses either way.
const ROW: Kind = {
  name: "a horizontal wall: dy reverses, on the first step heading down and the second heading up",
  walls: (q, d) =>
    range(-10, 10).map((i) => ({ x: q.x + i, y: beyond(q, d).ry })),
  after: (q, d) => (d[1] > 0 ? onFirst(q, d) : onSecond(q, d)),
};

// A vertical wall across its way: only the horizontal straight position is blocked. Heading
// up that is the first step, heading down the second: dx reverses either way.
const COLUMN: Kind = {
  name: "a vertical wall: dx reverses, on the first step heading up and the second heading down",
  walls: (q, d) =>
    range(-10, 10).map((i) => ({ x: beyond(q, d).cx, y: q.y + i })),
  after: (q, d) => (d[1] < 0 ? onFirst(q, d) : onSecond(q, d)),
};

const CORNER: Kind = {
  name: "an inside corner: the first step is blocked",
  walls: (q, d) => [...ROW.walls(q, d), ...COLUMN.walls(q, d)],
  after: onFirst,
};

// Two wall cells that touch at a corner: the diagonal position is open, both straight
// positions are blocked (2.1, 2.10).
const GAP: Kind = {
  name: "a corner gap: the first step is blocked",
  walls: (q, [dx, dy]) => {
    const { cx, ry } = beyond(q, [dx, dy]);
    return [
      { x: cx, y: dy > 0 ? q.y : q.y + 1 },
      { x: dx > 0 ? q.x : q.x + 1, y: ry },
    ];
  },
  after: onFirst,
};

// A horizontal wall whose end is the diagonal position's far corner: neither straight
// position is blocked, so only the second step is.
const WALL_END: Kind = {
  name: "the end of a wall: the second step is blocked",
  walls: (q, [dx, dy]) => {
    const { cx, ry } = beyond(q, [dx, dy]);
    return range(0, 10).map((i) => ({ x: cx + i * dx, y: ry }));
  },
  after: onSecond,
};

const KINDS = [ROW, COLUMN, CORNER, GAP, WALL_END];
const BACK_KINDS = [CORNER, GAP];

// The Vermazer in an open field; a shot it fires d reaches Q after K moves, and meets the walls
// of a kind on its next step.
const P = { x: 100, y: 100 };
const K = 8;

function layout(kind: Kind, d: Dir) {
  const start = spawnFor(P, d);
  const q = plus(start, d, K);
  const maze = grid(240, 240, kind.walls(q, d));
  return { start, q, maze };
}

// ===========================================================================================

// Guards on the test's own places: the model agrees with what each layout is meant to be.
describe("2.10 Sizes: the places the bounce tests use", () => {
  it.each(KINDS.map((k) => [k.name, k] as const))("%s", (_, kind) => {
    for (const [name, d] of DIAGONALS) {
      const { start, q, maze } = layout(kind, d);
      const path = model(maze, start, d, 1, K + 2);
      for (let t = 0; t <= K; t++) {
        expect(path[t], name).toEqual({ ...plus(start, d, t), dir: d });
      }
      expect(path[K + 1], name).toEqual(kind.after(q, d));
      const across = !fits(maze, { x: q.x + d[0], y: q.y });
      const down = !fits(maze, { x: q.x, y: q.y + d[1] });
      const diagonal = !fits(maze, plus(q, d));
      if (kind === ROW) {
        expect([across, down, diagonal], name).toEqual([false, true, true]);
      }
      if (kind === COLUMN) {
        expect([across, down, diagonal], name).toEqual([true, false, true]);
      }
      if (kind === CORNER) {
        expect([across, down, diagonal], name).toEqual([true, true, true]);
      }
      if (kind === GAP) {
        expect([across, down, diagonal], name).toEqual([true, true, false]);
      }
      if (kind === WALL_END) {
        expect([across, down, diagonal], name).toEqual([false, false, true]);
      }
      // The Vermazer's footprint is open and away from every wall.
      for (let y = P.y - 1; y <= P.y + VERMAZER; y++) {
        for (let x = P.x - 1; x <= P.x + VERMAZER; x++) {
          expect(cellAt(maze, { x, y }), name).toBe("open");
        }
      }
    }
  });

  it("the corridor's flights end, away from the Vermazer", () => {
    for (let n = 0; n <= MOST; n++) {
      const path = model(corridor, CORRIDOR_SHOT, DOWN_RIGHT, n);
      expect(bounces(path)).toBe(n);
      for (const p of path) expect(p.x).toBeGreaterThan(IN_CORRIDOR.x + 3);
      expect(path[path.length - 1].x).toBeLessThan(corridor.width - SHOT);
    }
  });
});

describe("2.5 Bullets: a bouncing shot bounces exactly its drawn N times, then stops", () => {
  it("draws N from 1 to 8: each eighth of the PRNG's range gives a different N", () => {
    const counts: number[] = [];
    for (let b = 0; b < 8; b++) {
      const seen = [low(b), high(b)].map((r) => {
        const watched = watch(
          arena({ maze: corridor, vermazer: IN_CORRIDOR, rng: rngIn(r) }),
          DOWN_RIGHT,
        );
        expect(watched.ended, `eighth ${b}: the shot never stopped`).toBe(true);
        const n = bounces(watched.path);
        expect(n, `eighth ${b}`).toBeGreaterThanOrEqual(1);
        expect(n, `eighth ${b}`).toBeLessThanOrEqual(MOST);
        return n;
      });
      expect(seen[1], `the top and bottom of eighth ${b}`).toBe(seen[0]);
      counts.push(seen[0]);
    }
    expect([...counts].sort((a, b) => a - b)).toEqual(range(1, MOST));
  });

  it("follows its path exactly: N bounces, each on its own step, then it stops at the next wall", () => {
    for (let b = 0; b < 8; b++) {
      for (const r of [low(b), high(b)]) {
        const watched = watch(
          arena({ maze: corridor, vermazer: IN_CORRIDOR, rng: rngIn(r) }),
          DOWN_RIGHT,
        );
        const n = bounces(watched.path);
        expect(watched.ended).toBe(true);
        expect(watched.steps, `eighth ${b}, ${n} bounces`).toEqual(
          model(corridor, CORRIDOR_SHOT, DOWN_RIGHT, n),
        );
        // WP 16c: and tick by tick, it stays put between steps.
        expect(watched.path, `eighth ${b}, ${n} bounces`).toEqual(
          perTick(model(corridor, CORRIDOR_SHOT, DOWN_RIGHT, n)),
        );
      }
    }
  });

  it("draws once, on the tick it is fired, and nothing while it flies and bounces", () => {
    for (let b = 0; b < 8; b++) {
      const start = arena({
        maze: corridor,
        vermazer: IN_CORRIDOR,
        rng: rngIn(low(b)),
      });
      const { states } = watch(start, DOWN_RIGHT);
      expect(drawsUsed(start.rng, states[0].rng)).toBe(1);
      for (const s of states) expect(s.rng).toEqual(states[0].rng);
    }
  });

  it("with no bounces left it stops at the next wall, also at a corner gap", () => {
    // Fired down-right, the shot bounces off a horizontal wall at Q, on its first step, to go
    // up-right, and meets a corner gap at Q2. With N = 1 it stops there. With N = 2 it
    // bounces there on its first step, to go up-left, and stops on its next step, its second
    // straight step being blocked. With N = 3 that second step bounces too: it ends that step
    // one cell left of Q2 going down-left, and stops at the horizontal wall.
    const d = DOWN_RIGHT;
    const start = spawnFor(P, d);
    const q = plus(start, d, K);
    const up: Dir = [1, -1];
    const q2 = plus(q, up, 6);
    const maze = grid(240, 240, [...ROW.walls(q, d), ...GAP.walls(q2, up)]);
    const paths = [1, 2, 3].map((n) => model(maze, start, d, n));
    // Guards on the test's own layout.
    expect(paths[0][paths[0].length - 1]).toEqual({ ...q2, dir: up });
    expect(paths[1][paths[1].length - 1]).toEqual({ ...q2, dir: UP_LEFT });
    expect(paths[2][paths[2].length - 1]).toEqual({
      x: q.x - 1,
      y: q.y,
      dir: DOWN_LEFT,
    });
    expect(paths.map(bounces)).toEqual([1, 2, 3]);

    for (const [i, expected] of paths.entries()) {
      const n = i + 1;
      const watched = watch(arena({ maze, vermazer: P, rng: rngFor(n) }), d);
      expect(watched.ended, `N = ${n}`).toBe(true);
      expect(watched.steps, `N = ${n}`).toEqual(expected);
      expect(watched.path, `N = ${n}`).toEqual(perTick(expected));
    }
  });

  it("can bounce 8 times, the most", () => {
    const watched = watch(
      arena({ maze: corridor, vermazer: IN_CORRIDOR, rng: rngFor(MOST) }),
      DOWN_RIGHT,
    );
    expect(watched.ended).toBe(true);
    expect(bounces(watched.path)).toBe(MOST);
  });

  it("keeps its bounces left in the state, as plain data that can be copied", () => {
    for (const n of [1, 5, MOST]) {
      const start = arena({
        maze: corridor,
        vermazer: IN_CORRIDOR,
        rng: rngFor(n),
      });
      const fired = step(start, fire(DOWN_RIGHT));
      // A copy of the state partway through the flight flies on the same.
      let a = fired;
      for (let t = 0; t < 4; t++) a = step(a, NO_INPUT);
      let b = structuredClone(a);
      expect(b).toEqual(a);
      const path: Flying[] = [];
      for (let t = 0; t < 200 && a.shots.length > 0; t++) {
        a = step(a, NO_INPUT);
        b = step(b, NO_INPUT);
        expect(b.shots).toEqual(a.shots);
        path.push(...a.shots.map((s) => ({ ...where(s), dir: dirOf(s) })));
      }
      expect(a.shots).toEqual([]);
      expect(b.shots).toEqual([]);
      const whole = model(corridor, CORRIDOR_SHOT, DOWN_RIGHT, n);
      expect(path).toEqual(perTick(whole).slice(5));
    }
  });
});

describe("2.5 Bullets / 2.10 Sizes: how a diagonal shot bounces", () => {
  it.each(KINDS.map((k) => [k.name, k] as const))(
    "at %s, reversing only the blocked step's direction",
    (_, kind) => {
      for (const [name, d] of DIAGONALS) {
        const { start, q, maze } = layout(kind, d);
        const begin = arena({ maze, vermazer: P, rng: rngFor(MOST) });
        const { states, steps } = watch(begin, d, { limit: ticksFor(K + 2) });
        for (let t = 0; t <= K; t++) {
          expect(steps[t], `${name}, step ${t}`).toEqual({
            ...plus(start, d, t),
            dir: d,
          });
        }
        expect(steps[K + 1], `${name}: the bounce`).toEqual(kind.after(q, d));
        expect(steps[K + 2], `${name}: after the bounce`).toEqual(
          model(maze, start, d, MOST, K + 3)[K + 2],
        );
        for (const s of states) expect(s.lives).toBe(begin.lives);
      }
    },
  );

  it.each(BOUNCING.map((l) => `${l}1`))(
    "bounces at %s, a letter with bouncing shots",
    (skill) => {
      for (const kind of [ROW, CORNER]) {
        for (const [name, d] of DIAGONALS) {
          const { q, maze } = layout(kind, d);
          const { steps } = watch(arena({ maze, vermazer: P, skill }), d, {
            limit: ticksFor(K + 2),
          });
          expect(steps[K], `${kind.name}, ${name}`).toEqual({ ...q, dir: d });
          expect(steps[K + 1], `${kind.name}, ${name}`).toEqual(
            kind.after(q, d),
          );
        }
      }
    },
  );

  it.each(BACK_KINDS.map((k) => [k.name, k] as const))(
    "at %s, it bounces on two steps in a row and comes back the way it came, one cell aside heading up",
    (_, kind) => {
      for (const [name, d] of DIAGONALS) {
        const { start, q, maze } = layout(kind, d);
        const { steps: path } = watch(
          arena({ maze, vermazer: P, rng: rngFor(MOST) }),
          d,
          {
            limit: ticksFor(2 * K + 3),
          },
        );
        const back = opposite(d);
        // Heading down both bounces are on the first step; heading up the second is on the
        // second step, one cell sideways (2.5).
        const aside = d[1] < 0 ? { x: q.x - d[0], y: q.y } : q;
        expect(path[K + 1], name).toEqual(kind.after(q, d));
        expect(path[K + 2], name).toEqual({ ...aside, dir: back });
        for (let t = 1; t <= K; t++) {
          expect(path[K + 2 + t], `${name}, ${t} back`).toEqual({
            ...plus(aside, back, t),
            dir: back,
          });
        }
        expect(where(path[2 * K + 2]), name).toEqual({
          x: start.x + aside.x - q.x,
          y: start.y,
        });
      }
    },
  );
});

describe("2.2 Vermazer / 2.5 Bullets: a bounced shot kills the Vermazer", () => {
  it.each(BACK_KINDS.map((k) => [k.name, k] as const))(
    "its own shot, back from %s, kills it",
    (_, kind) => {
      for (const [name, d] of DIAGONALS) {
        const { maze } = layout(kind, d);
        const begin = arena({ maze, vermazer: P, rng: rngFor(MOST) });
        // The shot bounces on two steps and is back next to the Vermazer after 2K + 2 steps, and
        // enters its footprint on the next. On the tick of that step (2.5, v0.25) the Vermazer
        // holds a movement key and a fire key.
        const hit = ticksFor(2 * K + 3);
        const { states } = watch(begin, d, {
          limit: hit + 2,
          keys: (tick) =>
            tick === hit
              ? { ...NO_INPUT, moveX: 1, moveY: 0, fireX: 0, fireY: 1 }
              : NO_INPUT,
        });
        for (let t = 1; t < hit; t++) {
          expect(states[t - 1].lives, `${name}, tick ${t}`).toBe(begin.lives);
          expect(states[t - 1].respawn, `${name}, tick ${t}`).toBe(0);
          expect(states[t - 1].shots, `${name}, tick ${t}`).toHaveLength(1);
        }
        const after = states[hit - 1];
        expect(after.lives, name).toBe(begin.lives - 1);
        expect(after.respawn, name).toBeGreaterThan(0);
        // Out of play at once: it neither moves nor fires on that tick (2.4).
        expect(where(after.vermazer), name).toEqual(P);
        expect(after.shots, name).toEqual([]);
      }
    },
  );

  it.each(BOUNCING.map((l) => `${l}1`))("at %s", (skill) => {
    const d = DOWN_LEFT;
    const { maze } = layout(CORNER, d);
    const begin = arena({ maze, vermazer: P, skill, rng: rngFor(MOST) });
    const hit = ticksFor(2 * K + 3);
    const { states } = watch(begin, d, { limit: hit + 1 });
    expect(states.length, "the shot stopped too early").toBe(hit);
    expect(states[hit - 2].lives).toBe(begin.lives);
    expect(states[hit - 1].lives).toBe(begin.lives - 1);
    expect(states[hit - 1].respawn).toBeGreaterThan(0);
  });

  it("does not hit a Vermazer out of play, and flies on through where it is", () => {
    // A room whose walls are its top row and left column. The shot goes down-right into the
    // corner, bounces there on two steps, comes back up-left through the Vermazer's place and,
    // with N = 2, stops at the opposite corner. The Vermazer is out of play from the tick after
    // it fired.
    const room = createGrid(40, 40, ({ x, y }) =>
      x === 0 || y === 0 ? "wall" : "open",
    );
    const at = { x: 10, y: 10 };
    const start = spawnFor(at, DOWN_RIGHT);
    const expected = model(room, start, DOWN_RIGHT, 2);
    expect(expected[expected.length - 1]).toEqual({ x: 1, y: 1, dir: UP_LEFT });
    const begin = arena({ maze: room, vermazer: at, rng: rngFor(2) });
    const watched = watch(begin, DOWN_RIGHT, {
      change: (s, tick) => (tick === 1 ? { ...s, respawn: 200 } : s),
    });
    expect(watched.ended).toBe(true);
    expect(watched.steps).toEqual(expected);
    for (const s of watched.states) expect(s.lives).toBe(begin.lives);
  });
});

describe("2.5 Bullets: only the Vermazer's diagonal shots bounce", () => {
  // A room whose walls are its top row and left column; the grid wraps, so they are also its
  // bottom and right walls.
  const room = createGrid(40, 40, ({ x, y }) =>
    x === 0 || y === 0 ? "wall" : "open",
  );
  const at = { x: 18, y: 18 };

  it.each(BOUNCING.map((l) => `${l}1`))(
    "a straight shot stops at the first wall at %s, and draws nothing",
    (skill) => {
      for (const [name, d] of STRAIGHTS) {
        const begin = arena({ maze: room, vermazer: at, skill });
        const watched = watch(begin, d);
        expect(watched.ended, name).toBe(true);
        expect(watched.steps, name).toEqual(
          model(room, spawnFor(at, d), d, MOST),
        );
        expect(bounces(watched.path), name).toBe(0);
        for (const s of watched.states) expect(s.rng, name).toEqual(begin.rng);
      }
    },
  );

  it.each(NOT_BOUNCING.map((l) => `${l}1`))(
    "a diagonal shot stops at the first wall at %s, a letter without bouncing",
    (skill) => {
      for (const kind of KINDS) {
        for (const [name, d] of DIAGONALS) {
          const { start, q, maze } = layout(kind, d);
          const begin = arena({ maze, vermazer: P, skill });
          const watched = watch(begin, d, { limit: ticksFor(K + 2) });
          expect(watched.ended, `${kind.name}, ${name}`).toBe(true);
          expect(watched.steps, `${kind.name}, ${name}`).toEqual(
            model(maze, start, d, 0),
          );
          expect(watched.steps[K], `${kind.name}, ${name}`).toEqual({
            ...q,
            dir: d,
          });
          for (const s of watched.states) expect(s.rng).toEqual(begin.rng);
        }
      }
    },
  );

  it.each(BOUNCING.map((l) => `${l}1`))(
    "a Mazerat's diagonal shot stops at the first wall at %s, and draws nothing",
    (skill) => {
      // A horizontal wall on row 112 between a Mazerat going down-right and the Vermazer below
      // it. The Mazerat keeps on to (101, 101), fires down-right at the Vermazer and is then
      // taken away. Its shot meets the wall as the Vermazer's shot in the ROW layout does.
      const maze = createGrid(320, 320, ({ y }) =>
        y === 112 ? "wall" : "open",
      );
      const rng = rngIn(KEEPS, SURE);
      const begin = arena({
        maze,
        vermazer: { x: 121, y: 121 },
        skill,
        mazerats: [mazerat({ x: 100, y: 100 }, DOWN_RIGHT)],
        rng,
      });
      let state = step(begin, NO_INPUT);
      expect(state.mazeratShots.map(look)).toEqual([
        { x: 105, y: 103, dir: DOWN_RIGHT },
      ]);
      // The keep chance and the fire chance, and no draw for the shot.
      expect(drawsUsed(rng, state.rng)).toBe(2);
      const drawn = state.rng;
      state = { ...state, mazerats: [] };
      const path: Flying[] = [look(state.mazeratShots[0])];
      for (let tick = 0; tick < 60 && state.mazeratShots.length > 0; tick++) {
        state = step(state, NO_INPUT);
        path.push(...state.mazeratShots.map(look));
        expect(state.rng).toEqual(drawn);
      }
      expect(state.mazeratShots).toEqual([]);
      // Tick by tick, on the 2.5 cycle (v0.25).
      expect(path).toEqual(
        perTick(model(maze, { x: 105, y: 103 }, DOWN_RIGHT, 0)),
      );
      expect(path[path.length - 1]).toEqual({
        x: 112,
        y: 110,
        dir: DOWN_RIGHT,
      });
      expect(state.lives).toBe(begin.lives);
    },
  );
});

describe("2.5 Bullets / 4.3: the bounce draw", () => {
  const field = grid(240, 240);

  it.each(LETTERS.map((l) => `${l}1`))(
    "at %s, one draw for a diagonal shot only when the letter has bouncing",
    (skill) => {
      const bouncing = BOUNCING.includes(skill[0]);
      for (const [name, d] of EIGHT) {
        const begin = arena({ maze: field, vermazer: P, skill });
        const after = step(begin, fire(d));
        expect(after.shots.map(look), name).toEqual([
          { ...spawnFor(P, d), dir: d },
        ]);
        const diagonal = d[0] !== 0 && d[1] !== 0;
        expect(drawsUsed(begin.rng, after.rng), name).toBe(
          bouncing && diagonal ? 1 : 0,
        );
      }
    },
  );

  it("draws nothing when no shot is fired: Space held, reloading, or the start on a wall", () => {
    for (const [name, d] of DIAGONALS) {
      const begin = arena({ maze: field, vermazer: P });
      // Space held.
      const fast = step(begin, fire(d, { fast: true }));
      expect(fast.shots, name).toEqual([]);
      expect(drawsUsed(begin.rng, fast.rng), name).toBe(0);
      // Holding the key on, while the last shot reloads.
      let s = step(begin, fire(d));
      const fired = s.rng;
      for (let t = 0; t < 5; t++) {
        s = step(s, fire(d));
        expect(s.shots, name).toHaveLength(1);
        expect(s.rng, name).toEqual(fired);
      }
      // The start position covers a wall.
      const spot = spawnFor(P, d);
      const walled = arena({ maze: grid(240, 240, [spot]), vermazer: P });
      const blocked = step(walled, fire(d));
      expect(blocked.shots, name).toEqual([]);
      expect(drawsUsed(walled.rng, blocked.rng), name).toBe(0);
    }
  });

  it("draws once for each diagonal shot, as each is fired", () => {
    // Holding a diagonal fire key fires again as soon as the reload is over.
    const begin = arena({ maze: field, vermazer: P });
    let s = begin;
    let draws = 0;
    let shotsFired = 0;
    for (let t = 0; t < 60; t++) {
      const before = s;
      s = step(s, fire(UP_LEFT));
      const fresh = s.shots.filter(
        (x) => x.x === spawnFor(P, UP_LEFT).x && x.y === spawnFor(P, UP_LEFT).y,
      ).length;
      shotsFired += fresh;
      draws += drawsUsed(before.rng, s.rng);
    }
    expect(shotsFired).toBeGreaterThan(2);
    expect(draws).toBe(shotsFired);
  });
});

describe("2.6 Skill level: bouncing changes only the Vermazer's diagonal shots", () => {
  // Pairs of letters that differ only in bouncing: the same other features, accuracy and
  // burst chance.
  const PAIRS = [
    ["B", "G"],
    ["C", "H"],
    ["D", "I"],
    ["E", "J"],
    ["F", "K"],
    ["M", "Q"],
    ["N", "R"],
    ["O", "S"],
    ["P", "T"],
  ] as const;
  const room = createGrid(40, 40, ({ x, y }) =>
    x === 0 || y === 0 ? "wall" : "open",
  );

  // What the rules decide in a tick, the shots as positions and directions only.
  function plain(s: GameState) {
    return {
      rng: s.rng,
      vermazer: where(s.vermazer),
      shots: s.shots.map(look),
      mazeratShots: s.mazeratShots.map(look),
      lives: s.lives,
      respawn: s.respawn,
      score: s.score,
      cleared: s.cleared,
      gameOver: s.gameOver,
    };
  }

  it.each(PAIRS)(
    "%s and %s give the same game while only straight shots are fired",
    (off, on) => {
      for (const [name, d] of STRAIGHTS) {
        let a = arena({
          maze: room,
          vermazer: { x: 18, y: 18 },
          skill: `${off}1`,
        });
        let b = arena({
          maze: room,
          vermazer: { x: 18, y: 18 },
          skill: `${on}1`,
        });
        for (let t = 1; t <= 40; t++) {
          const keys = t <= 20 ? fire(d) : NO_INPUT;
          a = step(a, keys);
          b = step(b, keys);
          expect(plain(b), `${name}, tick ${t}`).toEqual(plain(a));
        }
      }
    },
  );

  it.each(PAIRS)(
    "%s and %s fly a diagonal shot the same way until it meets a wall",
    (off, on) => {
      for (const [name, d] of DIAGONALS) {
        const { maze } = layout(ROW, d);
        const a = watch(arena({ maze, vermazer: P, skill: `${off}1` }), d, {
          limit: K + 1,
        });
        const b = watch(arena({ maze, vermazer: P, skill: `${on}1` }), d, {
          limit: K + 1,
        });
        expect(b.path, name).toEqual(a.path);
        for (let t = 0; t <= K; t++) {
          expect(drawsUsed(a.states[t].rng, b.states[t].rng), name).toBe(1);
          expect({ ...plain(b.states[t]), rng: null }, name).toEqual({
            ...plain(a.states[t]),
            rng: null,
          });
        }
      }
    },
  );
});

// --- Mazerats ---------------------------------------------------------------------------------

function look(s: Shot): Flying {
  return { ...where(s), dir: dirOf(s) };
}

let mazeratTemplate: Mazerat | undefined;

// A Mazerat that has just appeared, spawned by a lone nest in an open room.
function newMazerat(): Mazerat {
  if (mazeratTemplate !== undefined) return mazeratTemplate;
  const room = createGrid(64, 48, ({ x, y }) =>
    x === 0 || y === 0 ? "wall" : "open",
  );
  const g = createGame(1, "A9");
  let state: GameState = {
    ...g,
    maze: room,
    vermazer: { ...g.vermazer, x: 4, y: 4 },
    nests: [{ ...g.nests[0], x: 40, y: 30, hits: 0 }],
    mazerats: [],
    shots: [],
    mazeratShots: [],
  };
  for (let t = 0; t < PATIENCE && state.mazerats.length === 0; t++) {
    state = step(state, NO_INPUT);
  }
  if (state.mazerats.length === 0) throw new Error("No Mazerat appeared");
  mazeratTemplate = state.mazerats[0];
  return mazeratTemplate;
}

// A Mazerat at `p` going d, that takes its first step on the next tick.
function mazerat(p: Point, d: Dir): Mazerat {
  return { ...newMazerat(), x: p.x, y: p.y, dx: d[0], dy: d[1], turn: 1 };
}
