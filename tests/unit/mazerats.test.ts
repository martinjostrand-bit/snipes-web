import { describe, expect, it } from "vitest";
import { createGrid, type Grid, type Point } from "../../src/core/grid";
import { createRng, nextFloat, type Rng } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  type GameState,
  type InputState,
} from "../../src/core/state";
// Spec 2.7 (WP 13): these tests go on after a level is cleared; see play-on.ts.
import { playOn as step } from "../play-on";

// Spec 2.4, 2.5, 2.6, 2.10, 4.3, 6.2 and 9.1 WP 10: Mazerats move, turn and fire.
//
// - `state.mazerats` holds the Mazerats on the map in the order they appeared, oldest first. Each
//   is a 4 x 2 footprint whose position (`x`, `y`) is its top-left cell (2.10), with its
//   direction (`dx`, `dy`), one of the 8 (each -1, 0 or 1, never both 0; y grows downwards,
//   so up is dy = -1), and its turning sense `turn`: 1 is clockwise on the screen (up, then
//   up-right, right, down-right, down, ...), -1 anticlockwise. Anything else a Mazerat holds is
//   the implementation's: the tests copy it from a Mazerat that has just appeared, so a copy
//   takes its first step on the next tick, as a new Mazerat does (2.4).
// - `state.mazeratShots` holds the Mazerats' shots in flight, each `{ x, y, dx, dy }` like a
//   Vermazer's shot in `state.shots`: a 2 x 2 footprint and its direction. A new game has none.
//   Anything else a shot holds, such as its place in its step cycle (2.5, v0.25), is the
//   implementation's: the tests compare only these four, and a shot they put into a state
//   has nothing else, so it counts as one that appeared on the tick before (WP 16c).
// - `state.rng` is the game's PRNG (`createRng`, `nextFloat`); every random draw in 2.4 is one
//   `nextFloat` from it, in the order 2.4 gives, and nothing else is drawn. The tests choose a
//   PRNG state whose next values are what a case needs, and count the draws a tick used.
//
// 2.4 does not fix the order of the list of 8 directions that a random direction is taken
// from, only that it is fixed, so the tests learn it from the game and check that it is one.
// Spec 2.4 (v0.25, WP 16c): a Mazerat also fires straight sideways, up or down at a Vermazer nearly
// in line (rules 2 and 3 of Firing), with all 8 directions blocked it ends with the direction
// it started trying from, and it waits 13 ticks only after a diagonal step kept on the keep
// chance; spec 2.5: shots step on ticks 1, 3, 5, 6, 8, 10, 11, ... after they appear. The
// tests below that WP 16c changed say so; tests/unit/mazerat-aim.test.ts checks these in full.
// Spec 2.2 and 9.1 WP 11: a Mazerat's shot that reaches the Vermazer, and a Mazerat that touches it,
// kill the Vermazer: `state.lives` goes down by one and `state.respawn` is above 0 while the
// Vermazer waits to come back (tests/unit/death.test.ts checks this in full).

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Mazerat = GameState["mazerats"][number];
type Shot = GameState["mazeratShots"][number];
type Turn = Mazerat["turn"];

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const VERMAZER = 4; // the Vermazer's footprint is VERMAZER x VERMAZER cells (2.10)
const SHOT = 2; // a shot's footprint is SHOT x SHOT cells (2.10)
const NEST = 4; // a nest's footprint is NEST x NEST cells (2.10)
const MAZERAT_W = 4; // a Mazerat's footprint is MAZERAT_W x MAZERAT_H cells (2.10)
const MAZERAT_H = 2;
const HITS = 20; // a nest withstands 19 hits; the 20th destroys it (2.3)
const KEEP = 3 / 4; // the keep chance (2.4)
const RANDOM_TURN = 1 / 4; // the random-turn chance (2.4)
const STRAIGHT_WAIT = 10; // ticks from a straight step to the next (2.4)
const DIAGONAL_WAIT = 13; // ticks from a diagonal step to the next (2.4)
const PATIENCE = 10 * 60 * 60; // ten minutes of ticks, the longest a test waits for a spawn
// Spec 2.6: Mazerat accuracy by letter, A to Z.
const ACCURACY: Record<string, number> = Object.fromEntries(
  [
    2, 3, 4, 3, 4, 4, 3, 4, 3, 4, 4, 5, 3, 4, 3, 4, 3, 4, 3, 4, 4, 5, 4, 4, 5,
    5,
  ].map((a, i) => [String.fromCharCode(65 + i), a]),
);
const LETTERS = Object.keys(ACCURACY);

const UP: Dir = [0, -1];
const UP_RIGHT: Dir = [1, -1];
const RIGHT: Dir = [1, 0];
const DOWN_RIGHT: Dir = [1, 1];
const DOWN: Dir = [0, 1];
const DOWN_LEFT: Dir = [-1, 1];
const LEFT: Dir = [-1, 0];
const UP_LEFT: Dir = [-1, -1];
// The 8 directions clockwise on the screen, the test's own list for turning.
const CLOCKWISE: readonly Dir[] = [
  UP,
  UP_RIGHT,
  RIGHT,
  DOWN_RIGHT,
  DOWN,
  DOWN_LEFT,
  LEFT,
  UP_LEFT,
];
const NAMES = [
  "up",
  "up-right",
  "right",
  "down-right",
  "down",
  "down-left",
  "left",
  "up-left",
];

function name(d: Dir): string {
  return NAMES[CLOCKWISE.findIndex((c) => same(c, d))];
}

function same(a: Dir, b: Dir): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function dirOf(s: { readonly dx: number; readonly dy: number }): Dir {
  return [s.dx as Axis, s.dy as Axis];
}

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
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

function overlaps(maze: Grid, a: Box, b: Box): boolean {
  const keys = new Set(
    cells(a).map((c) => `${mod(c.x, maze.width)},${mod(c.y, maze.height)}`),
  );
  return cells(b).some((c) =>
    keys.has(`${mod(c.x, maze.width)},${mod(c.y, maze.height)}`),
  );
}

function mazeratBox(p: Point): Box {
  return { x: p.x, y: p.y, width: MAZERAT_W, height: MAZERAT_H };
}

function nestBox(p: Point): Box {
  return { x: p.x, y: p.y, width: NEST, height: NEST };
}

function at(maze: Grid, p: Point): Point {
  return { x: mod(p.x, maze.width), y: mod(p.y, maze.height) };
}

function plus(maze: Grid, p: Point, [dx, dy]: Dir, k = 1): Point {
  return at(maze, { x: p.x + k * dx, y: p.y + k * dy });
}

function where(s: Point): Point {
  return { x: s.x, y: s.y };
}

// A shot's position and direction, without anything else it holds.
function bare(s: Shot): Shot {
  return { x: s.x, y: s.y, dx: s.dx, dy: s.dy };
}

// Spec 2.5 (v0.25): the steps a shot has taken by the end of the t-th tick after it appears.
// It steps on ticks 1, 3, 5, 6, 8, 10, 11, ...: 3 steps every 5 ticks.
function stepsBy(t: number): number {
  return 3 * Math.floor(t / 5) + [0, 1, 1, 2, 2][t % 5];
}

// The tick after it appears on which a shot takes its k-th step (k >= 1).
function tickOfStep(k: number): number {
  return 5 * Math.floor((k - 1) / 3) + [1, 3, 5][(k - 1) % 3];
}

// Spec 2.4: where a Mazerat at `p` firing in direction d puts its shot, not wrapped: just
// outside its footprint, over its middle two columns straight up or down, over its two rows
// straight left or right, touching the matching corner diagonally.
function shotStart(p: Point, [dx, dy]: Dir): Point {
  return {
    x: dx < 0 ? p.x - SHOT : dx > 0 ? p.x + MAZERAT_W : p.x + 1,
    y: dy < 0 ? p.y - SHOT : dy > 0 ? p.y + MAZERAT_H : p.y,
  };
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

// A PRNG whose next `n` values pass `ok`. `key` names the condition, for reuse.
function rngWhere(key: string, n: number, ok: (v: number[]) => boolean): Rng {
  const known = found.get(key);
  if (known !== undefined) return known;
  for (let seed = 0; seed < 20_000_000; seed++) {
    const rng = createRng(seed);
    if (ok(values(rng, n))) {
      found.set(key, rng);
      return rng;
    }
  }
  throw new Error(`No PRNG state for ${key}`);
}

// A PRNG whose next values lie in the given ranges [from, to), one range per draw.
function rngIn(...ranges: (readonly [number, number])[]): Rng {
  return rngWhere(JSON.stringify(ranges), ranges.length, (v) =>
    ranges.every(([from, to], i) => v[i] >= from && v[i] < to),
  );
}

const KEEPS = [0, KEEP] as const; // the keep chance succeeds
const LEAVES = [KEEP, 1] as const; // it fails
const RANDOMLY = [0, RANDOM_TURN] as const; // the random-turn chance succeeds
const TOWARD = [RANDOM_TURN, 1] as const; // it fails: the direction to the Vermazer
const ANY = [0, 1] as const;
const SURE = [0, 1 / 4096] as const; // below every fire chance 2.4 can give

// --- Games ---------------------------------------------------------------------------------

// An open room whose walls are its top row and left column, as in the WP 09 tests.
const room = createGrid(64, 48, ({ x, y }) =>
  x === 0 || y === 0 ? "wall" : "open",
);

let template: Mazerat | undefined;

// A Mazerat that has just appeared, spawned by a lone nest.
function newMazerat(): Mazerat {
  if (template !== undefined) return template;
  const game = createGame(1, "A9");
  let state: GameState = {
    ...game,
    maze: room,
    vermazer: { ...game.vermazer, x: 4, y: 4 },
    nests: [{ ...game.nests[0], x: 40, y: 30, hits: 0 }],
    mazerats: [],
    shots: [],
    mazeratShots: [],
  };
  for (let t = 0; t < PATIENCE && state.mazerats.length === 0; t++) {
    state = step(state, NO_INPUT);
  }
  if (state.mazerats.length === 0) throw new Error("No Mazerat appeared");
  template = state.mazerats[0];
  return template;
}

// A Mazerat at `p` going d, that takes its first step on the next tick.
function mazerat(p: Point, d: Dir, turn: Turn = 1): Mazerat {
  return { ...newMazerat(), x: p.x, y: p.y, dx: d[0], dy: d[1], turn };
}

function shot(p: Point, [dx, dy]: Dir): Shot {
  return { x: p.x, y: p.y, dx, dy };
}

interface Setup {
  readonly maze: Grid;
  readonly vermazer: Point;
  readonly mazerats?: readonly Mazerat[];
  readonly nests?: readonly (Point & { readonly hits?: number })[];
  readonly skill?: string;
  readonly rng?: Rng;
  readonly mazeratShots?: readonly Shot[];
}

// A game at `skill` (A1 if not given) in `maze` with only what the setup names. Nests are
// copies of a new game's nest.
function arena(setup: Setup): GameState {
  const game = createGame(1, setup.skill ?? "A1");
  const nest = game.nests[0];
  return {
    ...game,
    maze: setup.maze,
    vermazer: { ...game.vermazer, x: setup.vermazer.x, y: setup.vermazer.y },
    nests: (setup.nests ?? []).map((h) => ({
      ...nest,
      x: h.x,
      y: h.y,
      hits: h.hits ?? 0,
    })),
    mazerats: setup.mazerats ?? [],
    shots: [],
    mazeratShots: setup.mazeratShots ?? [],
    rng: setup.rng ?? game.rng,
  };
}

function run(state: GameState, ticks: number, input = NO_INPUT): GameState {
  let current = state;
  for (let t = 0; t < ticks; t++) current = step(current, input);
  return current;
}

// A big open field. A Mazerat in the middle with the Vermazer FAR below it heads down when it
// goes toward the Vermazer, and at that distance a Mazerat at letter A never fires (2.4: with
// accuracy 2, s = floor(D / 8) > 10 from D = 88 on).
const field = grid(320, 320);
const S = { x: 150, y: 150 };
const FAR = 150;
const below = { x: S.x, y: S.y + FAR };

// The direction a random draw in bucket b (floor(value * 8) = b) gives a Mazerat that turns at
// random in the open field, learned from the game: the PRNG makes the keep chance fail, the
// random-turn chance succeed, and the third value fall in bucket b.
function randomDirection(b: number): Dir {
  const state = arena({
    maze: field,
    vermazer: below,
    mazerats: [mazerat(S, UP_LEFT)],
    rng: rngIn(LEAVES, RANDOMLY, [b / 8, (b + 1) / 8]),
  });
  const after = step(state, NO_INPUT);
  return dirOf(after.mazerats[0]);
}

// The bucket whose random direction is d.
function bucketFor(d: Dir): number {
  for (let b = 0; b < 8; b++) if (same(randomDirection(b), d)) return b;
  throw new Error(`No bucket gives ${name(d)}`);
}

function bucketRange(d: Dir): readonly [number, number] {
  const b = bucketFor(d);
  return [b / 8 + 1e-6, (b + 1) / 8 - 1e-6];
}

// ===========================================================================================

describe("4.3 GameState: Mazerats and their shots", () => {
  it.each([0, 1, 42, 2 ** 32 - 1])(
    "a new game has no Mazerat shots (seed %d)",
    (seed) => {
      expect(createGame(seed).mazeratShots).toEqual([]);
      expect(createGame(seed, "Z9").mazeratShots).toEqual([]);
    },
  );

  it("gives every Mazerat one of the 8 directions and a turning sense", () => {
    let state = createGame(3, "A9");
    let seen = 0;
    const problems: string[] = [];
    for (let tick = 0; tick < 20 * 60; tick++) {
      state = step(state, NO_INPUT);
      for (const s of state.mazerats) {
        if (
          !CLOCKWISE.some((d) => same(d, dirOf(s))) ||
          (s.turn !== 1 && s.turn !== -1)
        ) {
          problems.push(`tick ${tick}: ${JSON.stringify(s)}`);
        }
        seen++;
      }
    }
    expect(problems.slice(0, 5)).toEqual([]);
    expect(seen).toBeGreaterThan(0);
  });

  it("keeps Mazerats and their shots plain data that can be copied", () => {
    const state = run(
      arena({
        maze: field,
        vermazer: { x: S.x + 1, y: S.y - 30 },
        mazerats: [mazerat(S, UP)],
        rng: rngIn(KEEPS, SURE),
      }),
      1,
    );
    expect(state.mazeratShots).toHaveLength(1);
    expect(structuredClone(state)).toEqual(state);
  });

  it("does not change the state it is given while Mazerats step and fire", () => {
    const state = arena({
      maze: field,
      vermazer: { x: S.x + 1, y: S.y - 30 },
      mazerats: [mazerat(S, UP), mazerat({ x: 40, y: 40 }, DOWN_RIGHT, -1)],
      mazeratShots: [shot({ x: 100, y: 100 }, LEFT)],
      rng: rngIn(KEEPS, SURE),
    });
    const before = structuredClone(state);
    const after = step(state, NO_INPUT);
    expect(state).toEqual(before);
    expect(step(before, NO_INPUT)).toEqual(after);
    // Guards: the shot in flight moved on and the first Mazerat fired.
    expect(after.mazeratShots).toHaveLength(2);
    expect(after.mazeratShots.map(bare)).toContainEqual(
      shot({ x: 99, y: 100 }, LEFT),
    );
  });
});

describe("2.4 Mazerats: a new Mazerat draws its direction, then its turning sense", () => {
  // A lone nest in the room spawns; each time, the Mazerats already on the map are removed
  // first, so the tick's draws are the spawn's alone. Its direction is item floor(v * 8) of a
  // fixed list of the 8 directions and its sense item floor(w * 2) of a fixed list of the
  // two, for two values v and w drawn one after the other. Which of the tick's draws they are
  // depends on the nest's own draws (WP 09), so every candidate pair is tried; one must fit
  // every spawn.
  interface Spawn {
    readonly draws: number[];
    readonly dir: Dir;
    readonly turn: Turn;
    readonly next: GameState;
  }

  let spawns: Spawn[] | undefined;
  function collect(): Spawn[] {
    if (spawns !== undefined) return spawns;
    const result: Spawn[] = [];
    let state = arena({
      maze: room,
      vermazer: { x: 4, y: 4 },
      nests: [{ x: 40, y: 30 }],
      skill: "A9",
    });
    for (let tick = 0; tick < 200 * 200 && result.length < 120; tick++) {
      const before: GameState = { ...state, mazerats: [], mazeratShots: [] };
      state = step(before, NO_INPUT);
      if (state.mazerats.length === 1) {
        const n = drawsUsed(before.rng, state.rng);
        const s = state.mazerats[0];
        result.push({
          draws: values(before.rng, n),
          dir: dirOf(s),
          turn: s.turn,
          next: state,
        });
      }
    }
    spawns = result;
    return result;
  }

  it("draws the direction and the sense as two values in a row, the same ones every spawn", () => {
    const all = collect();
    expect(all.length).toBeGreaterThanOrEqual(100);
    const n = all[0].draws.length;
    expect(n).toBeGreaterThanOrEqual(2);
    for (const s of all) expect(s.draws).toHaveLength(n);
    const fits: number[] = [];
    for (let i = 0; i + 1 < n; i++) {
      const dirs = new Map<number, string>();
      const turns = new Map<number, Turn>();
      let ok = true;
      for (const s of all) {
        const b = Math.floor(s.draws[i] * 8);
        const c = Math.floor(s.draws[i + 1] * 2);
        const d = name(s.dir);
        if ((dirs.get(b) ?? d) !== d || (turns.get(c) ?? s.turn) !== s.turn) {
          ok = false;
          break;
        }
        dirs.set(b, d);
        turns.set(c, s.turn);
      }
      // A fixed list: every bucket gives its own direction and sense.
      if (ok && new Set(dirs.values()).size === dirs.size) {
        if (new Set(turns.values()).size === turns.size) fits.push(i);
      }
    }
    expect(
      fits.length,
      "no pair of draws gives the direction and the sense",
    ).toBe(1);
  });

  it("gives new Mazerats every one of the 8 directions and both senses", () => {
    const all = collect();
    expect(new Set(all.map((s) => name(s.dir))).size).toBe(8);
    expect(new Set(all.map((s) => s.turn))).toEqual(new Set([1, -1]));
  });

  it("takes its first step on the tick after it appears, not on that tick", () => {
    for (const s of collect().slice(0, 20)) {
      const appeared = s.next.mazerats[0];
      // The tick it appeared drew nothing for a step: its draws were all the spawn's, the
      // same number every time (above). The next tick it steps, in the open room.
      const after = step({ ...s.next, nests: [] }, NO_INPUT);
      expect(drawsUsed(s.next.rng, after.rng)).toBeGreaterThanOrEqual(1);
      expect(where(after.mazerats[0])).not.toEqual(where(appeared));
    }
  });
});

// Spec 2.4 (v0.25, WP 16c): the 13 ticks follow only a diagonal step kept on the keep chance.
describe("2.4 Mazerats: steps (13 ticks after a diagonal step kept on the keep chance, else 10)", () => {
  it.each([1, 2, 3, 4, 5])(
    "in the open field, every step is one cell, on the tick its wait is over (PRNG seed %d)",
    (seed) => {
      let state = arena({
        maze: field,
        vermazer: below,
        mazerats: [mazerat(S, RIGHT)],
        rng: createRng(seed),
      });
      const steps: { tick: number; dir: Dir; kept: boolean }[] = [];
      for (let tick = 1; tick <= 800; tick++) {
        const before = state;
        // Its shots are removed as they appear: in the open field nothing would stop them, and
        // one could come round the edges and hit the Mazerat.
        state = { ...step(state, NO_INPUT), mazeratShots: [] };
        const was = before.mazerats[0];
        const now = state.mazerats[0];
        const drew = drawsUsed(before.rng, state.rng);
        const moved = now.x !== was.x || now.y !== was.y;
        // It draws only on the ticks it steps, and in the open field every step moves it.
        expect(drew > 0, `tick ${tick}`).toBe(moved);
        if (!moved) {
          expect(dirOf(now), `tick ${tick}`).toEqual(dirOf(was));
          continue;
        }
        // One cell in its new direction.
        expect(where(now), `tick ${tick}`).toEqual(
          plus(field, was, dirOf(now)),
        );
        // In the open field every way is open, so the step was kept on course in sub-step 1
        // exactly when the keep chance, the tick's first draw, succeeded.
        const kept = values(before.rng, 1)[0] < KEEP;
        if (kept) expect(dirOf(now), `tick ${tick}`).toEqual(dirOf(was));
        steps.push({ tick, dir: dirOf(now), kept });
      }
      expect(steps[0].tick).toBe(1);
      for (let i = 1; i < steps.length; i++) {
        const [dx, dy] = steps[i - 1].dir;
        const wait =
          steps[i - 1].kept && dx !== 0 && dy !== 0
            ? DIAGONAL_WAIT
            : STRAIGHT_WAIT;
        expect(steps[i].tick - steps[i - 1].tick, `step ${i}`).toBe(wait);
      }
      // Guards: straight steps, diagonal steps kept on course and diagonal steps taken in
      // sub-step 2 were all seen.
      const diagonal = steps.filter((s) => s.dir[0] !== 0 && s.dir[1] !== 0);
      expect(diagonal.length).toBeGreaterThan(0);
      expect(diagonal.length).toBeLessThan(steps.length);
      expect(diagonal.some((s) => s.kept)).toBe(true);
      expect(diagonal.some((s) => !s.kept)).toBe(true);
    },
  );

  it("steps every 10 ticks going straight and every 13 going diagonally, kept on course", () => {
    for (const [d, wait] of [
      [RIGHT, STRAIGHT_WAIT],
      [UP, STRAIGHT_WAIT],
      [DOWN_LEFT, DIAGONAL_WAIT],
      [UP_RIGHT, DIAGONAL_WAIT],
    ] as const) {
      // Every value keeps it on course; the Vermazer far away keeps it from firing.
      const rng = rngWhere("keep 5", 5, (v) => v.every((x) => x < KEEP));
      let state = arena({
        maze: field,
        vermazer: { x: S.x + 100, y: S.y - 100 },
        mazerats: [mazerat(S, d)],
        rng,
      });
      const ticks: number[] = [];
      for (let tick = 1; tick <= 4 * wait + 1; tick++) {
        const before = state.mazerats[0];
        state = step(state, NO_INPUT);
        const now = state.mazerats[0];
        if (now.x !== before.x || now.y !== before.y) ticks.push(tick);
      }
      expect(ticks, name(d)).toEqual([
        1,
        1 + wait,
        1 + 2 * wait,
        1 + 3 * wait,
        1 + 4 * wait,
      ]);
      expect(where(state.mazerats[0])).toEqual(plus(field, S, d, 5));
      expect(drawsUsed(rng, state.rng)).toBe(5);
    }
  });

  it("stuck in a pocket, it stays put, draws again every 10 ticks and does nothing between", () => {
    const p = { x: 50, y: 50 };
    const walls: Point[] = [];
    for (let x = p.x - 1; x <= p.x + MAZERAT_W; x++) {
      walls.push({ x, y: p.y - 1 }, { x, y: p.y + MAZERAT_H });
    }
    for (let y = p.y; y < p.y + MAZERAT_H; y++) {
      walls.push({ x: p.x - 1, y }, { x: p.x + MAZERAT_W, y });
    }
    const maze = grid(200, 200, walls);
    let state = arena({
      maze,
      vermazer: { x: 150, y: 150 },
      mazerats: [mazerat(p, RIGHT)],
      rng: createRng(9),
    });
    const drawTicks: number[] = [];
    for (let tick = 1; tick <= 61; tick++) {
      const before = state;
      state = step(state, NO_INPUT);
      expect(where(state.mazerats[0])).toEqual(p);
      if (drawsUsed(before.rng, state.rng) > 0) drawTicks.push(tick);
    }
    expect(drawTicks).toEqual([1, 11, 21, 31, 41, 51, 61]);
  });
});

describe("2.4 Mazerats: the direction to the Vermazer, with wrap-around", () => {
  // The keep chance fails and so does the random-turn chance, so the Mazerat takes the direction
  // to the Vermazer; in the open field nothing blocks it, so it steps that way. dx and dy go
  // from the Mazerat's top-left cell to the Vermazer's.
  const cases: [dx: number, dy: number, d: Dir][] = [
    [0, -5, UP],
    [1, -5, UP],
    [-1, -40, UP],
    [0, 5, DOWN],
    [1, 5, DOWN],
    [-1, 40, DOWN],
    [1, 0, DOWN],
    [-1, 0, DOWN],
    [0, 0, DOWN],
    [5, 0, RIGHT],
    [5, 1, RIGHT],
    [60, -1, RIGHT],
    [2, 0, RIGHT],
    [-5, 1, LEFT],
    [-2, -1, LEFT],
    [-60, 0, LEFT],
    [2, 2, DOWN_RIGHT],
    [30, 2, DOWN_RIGHT],
    [-2, -2, UP_LEFT],
    [7, -3, UP_RIGHT],
    [2, -2, UP_RIGHT],
    [-3, 9, DOWN_LEFT],
    [-2, 2, DOWN_LEFT],
    [-40, -70, UP_LEFT],
  ];

  function heading(mazeratAt: Point, vermazer: Point): Dir {
    const state = arena({
      maze: field,
      vermazer: at(field, vermazer),
      mazerats: [mazerat(mazeratAt, UP_LEFT)],
      rng: rngIn(LEAVES, TOWARD, ANY),
    });
    const after = step(state, NO_INPUT);
    expect(where(after.mazerats[0])).toEqual(
      plus(field, mazeratAt, dirOf(after.mazerats[0])),
    );
    return dirOf(after.mazerats[0]);
  }

  it.each(cases)("the Vermazer at dx %d, dy %d: %j", (dx, dy, d) => {
    expect(name(heading(S, { x: S.x + dx, y: S.y + dy }))).toBe(name(d));
  });

  it("measures the shortest way round the edges", () => {
    // 320 cells wide and high: 315 to the right is 5 to the left, and so on.
    expect(name(heading({ x: 2, y: 150 }, { x: 317, y: 150 }))).toBe("left");
    expect(name(heading({ x: 317, y: 150 }, { x: 2, y: 150 }))).toBe("right");
    expect(name(heading({ x: 150, y: 2 }, { x: 150, y: 318 }))).toBe("up");
    expect(name(heading({ x: 150, y: 318 }, { x: 151, y: 3 }))).toBe("down");
    expect(name(heading({ x: 3, y: 4 }, { x: 310, y: 300 }))).toBe("up-left");
  });

  it("counts exactly half the maze as positive", () => {
    // Half of 320 is 160: right or down whichever way round it is measured.
    expect(name(heading({ x: 10, y: 150 }, { x: 170, y: 150 }))).toBe("right");
    expect(name(heading({ x: 170, y: 150 }, { x: 10, y: 150 }))).toBe("right");
    expect(name(heading({ x: 150, y: 10 }, { x: 150, y: 170 }))).toBe("down");
    expect(name(heading({ x: 150, y: 170 }, { x: 150, y: 10 }))).toBe("down");
    expect(name(heading({ x: 10, y: 10 }, { x: 170, y: 170 }))).toBe(
      "down-right",
    );
    expect(name(heading({ x: 170, y: 170 }, { x: 10, y: 10 }))).toBe(
      "down-right",
    );
  });

  it("is measured to where the Vermazer is after it moved this tick (4.3 order)", () => {
    // The Vermazer is one column right of the Mazerat, far above: up. Moving right this tick,
    // it is two columns right: up-right.
    const state = arena({
      maze: field,
      vermazer: { x: S.x + 1, y: S.y - 20 },
      mazerats: [mazerat(S, LEFT)],
      rng: rngIn(LEAVES, TOWARD, ANY),
    });
    const still = step(state, NO_INPUT);
    expect(name(dirOf(still.mazerats[0]))).toBe("up");
    const moving = step(state, { ...NO_INPUT, moveX: 1 });
    expect(moving.vermazer.x).toBe(S.x + 2);
    expect(name(dirOf(moving.mazerats[0]))).toBe("up-right");
  });
});

describe("2.4 Mazerats: keeps its direction, or turns at random or toward the Vermazer", () => {
  it.each(CLOCKWISE.map((d) => [name(d), d] as const))(
    "the keep chance succeeds: it steps on %s, drawing once",
    (_name, d) => {
      const rng = rngIn(KEEPS);
      const after = step(
        arena({ maze: field, vermazer: below, mazerats: [mazerat(S, d)], rng }),
        NO_INPUT,
      );
      expect(where(after.mazerats[0])).toEqual(plus(field, S, d));
      expect(dirOf(after.mazerats[0])).toEqual(d);
      expect(drawsUsed(rng, after.rng)).toBe(1);
    },
  );

  it("keeps its direction on a value just below 3/4, not on one just above", () => {
    const keep = rngIn([KEEP - 0.01, KEEP], TOWARD);
    const leave = rngIn([KEEP, KEEP + 0.01], TOWARD);
    const kept = step(
      arena({
        maze: field,
        vermazer: below,
        mazerats: [mazerat(S, RIGHT)],
        rng: keep,
      }),
      NO_INPUT,
    );
    expect(where(kept.mazerats[0])).toEqual(plus(field, S, RIGHT));
    expect(drawsUsed(keep, kept.rng)).toBe(1);
    const left = step(
      arena({
        maze: field,
        vermazer: below,
        mazerats: [mazerat(S, RIGHT)],
        rng: leave,
      }),
      NO_INPUT,
    );
    // It took the direction to the Vermazer instead, down, after two draws.
    expect(where(left.mazerats[0])).toEqual(plus(field, S, DOWN));
    expect(dirOf(left.mazerats[0])).toEqual(DOWN);
    expect(drawsUsed(leave, left.rng)).toBe(2);
  });

  it("the keep chance fails: it takes the direction to the Vermazer, drawing twice", () => {
    for (const d of CLOCKWISE) {
      const rng = rngIn(LEAVES, TOWARD);
      const after = step(
        arena({ maze: field, vermazer: below, mazerats: [mazerat(S, d)], rng }),
        NO_INPUT,
      );
      expect(where(after.mazerats[0]), name(d)).toEqual(plus(field, S, DOWN));
      expect(dirOf(after.mazerats[0]), name(d)).toEqual(DOWN);
      expect(drawsUsed(rng, after.rng), name(d)).toBe(2);
    }
  });

  it("the random-turn chance succeeds: a random direction from a fixed list of the 8, drawing three times", () => {
    const list = Array.from({ length: 8 }, (_, b) => randomDirection(b));
    // Each bucket gives its own direction: all 8 are in the list once.
    expect(new Set(list.map(name)).size).toBe(8);
    for (let b = 0; b < 8; b++) {
      for (const [from, to] of [
        [b / 8 + 1e-6, b / 8 + 0.01],
        [(b + 1) / 8 - 0.01, (b + 1) / 8 - 1e-6],
      ]) {
        const rng = rngIn(LEAVES, RANDOMLY, [from, to]);
        const after = step(
          arena({
            maze: field,
            vermazer: below,
            mazerats: [mazerat(S, LEFT)],
            rng,
          }),
          NO_INPUT,
        );
        expect(name(dirOf(after.mazerats[0])), `bucket ${b}`).toBe(
          name(list[b]),
        );
        expect(where(after.mazerats[0])).toEqual(plus(field, S, list[b]));
        expect(drawsUsed(rng, after.rng)).toBe(3);
      }
    }
  });

  it("turns at random on a value just below 1/4, toward the Vermazer on one just above", () => {
    const b = bucketFor(UP);
    const random = rngIn(
      LEAVES,
      [RANDOM_TURN - 0.01, RANDOM_TURN],
      [b / 8, (b + 1) / 8],
    );
    const toward = rngIn(
      LEAVES,
      [RANDOM_TURN, RANDOM_TURN + 0.01],
      [b / 8, (b + 1) / 8],
    );
    const a = step(
      arena({
        maze: field,
        vermazer: below,
        mazerats: [mazerat(S, LEFT)],
        rng: random,
      }),
      NO_INPUT,
    );
    expect(dirOf(a.mazerats[0])).toEqual(UP);
    expect(drawsUsed(random, a.rng)).toBe(3);
    const t = step(
      arena({
        maze: field,
        vermazer: below,
        mazerats: [mazerat(S, LEFT)],
        rng: toward,
      }),
      NO_INPUT,
    );
    expect(dirOf(t.mazerats[0])).toEqual(DOWN);
    expect(drawsUsed(toward, t.rng)).toBe(2);
  });

  it("the keep chance succeeds but its way is blocked: it draws the random-turn chance next", () => {
    // A wall cell just right of the Mazerat's lower row blocks right (and the diagonals beside
    // it); the Vermazer is far below.
    const maze = grid(320, 320, [{ x: S.x + MAZERAT_W, y: S.y + 1 }]);
    const toward = rngIn(KEEPS, TOWARD);
    const a = step(
      arena({
        maze,
        vermazer: below,
        mazerats: [mazerat(S, RIGHT)],
        rng: toward,
      }),
      NO_INPUT,
    );
    expect(where(a.mazerats[0])).toEqual(plus(maze, S, DOWN));
    expect(dirOf(a.mazerats[0])).toEqual(DOWN);
    expect(drawsUsed(toward, a.rng)).toBe(2);

    const random = rngIn(KEEPS, RANDOMLY, bucketRange(UP_LEFT));
    const r = step(
      arena({
        maze,
        vermazer: below,
        mazerats: [mazerat(S, RIGHT)],
        rng: random,
      }),
      NO_INPUT,
    );
    expect(where(r.mazerats[0])).toEqual(plus(maze, S, UP_LEFT));
    expect(dirOf(r.mazerats[0])).toEqual(UP_LEFT);
    expect(drawsUsed(random, r.rng)).toBe(3);
  });

  it("when the keep chance fails it may still go its old way, if that is the one chosen", () => {
    const rng = rngIn(LEAVES, TOWARD);
    const after = step(
      arena({
        maze: field,
        vermazer: below,
        mazerats: [mazerat(S, DOWN)],
        rng,
      }),
      NO_INPUT,
    );
    expect(where(after.mazerats[0])).toEqual(plus(field, S, DOWN));
    expect(drawsUsed(rng, after.rng)).toBe(2);
  });
});

describe("2.4 Mazerats: blocked, it turns one-eighth of a turn at a time in its own sense", () => {
  // A wall of two cells just right of the Mazerat blocks right and both diagonals beside it.
  // The Vermazer is far right, so the direction to it is right.
  const p = { x: 100, y: 100 };
  const walls = [
    { x: p.x + MAZERAT_W, y: p.y },
    { x: p.x + MAZERAT_W, y: p.y + 1 },
  ];
  const maze = grid(320, 320, walls);
  const far = { x: p.x + FAR, y: p.y };

  it.each([
    [1, DOWN],
    [-1, UP],
  ] as const)(
    "sense %d: right and its next diagonal are blocked, so it goes %j",
    (turn, d) => {
      const rng = rngIn(LEAVES, TOWARD);
      const after = step(
        arena({
          maze,
          vermazer: far,
          mazerats: [mazerat(p, UP_LEFT, turn)],
          rng,
        }),
        NO_INPUT,
      );
      expect(where(after.mazerats[0])).toEqual(plus(maze, p, d));
      expect(dirOf(after.mazerats[0])).toEqual(d);
      expect(after.mazerats[0].turn).toBe(turn);
      expect(drawsUsed(rng, after.rng)).toBe(2);
    },
  );

  it("starts turning from a random direction when that one is blocked", () => {
    // Random right is blocked; clockwise, down-right is too; then down.
    const rng = rngIn(LEAVES, RANDOMLY, bucketRange(RIGHT));
    const after = step(
      arena({
        maze,
        vermazer: { x: p.x - FAR, y: p.y },
        mazerats: [mazerat(p, UP_LEFT, 1)],
        rng,
      }),
      NO_INPUT,
    );
    expect(dirOf(after.mazerats[0])).toEqual(DOWN);
    expect(where(after.mazerats[0])).toEqual(plus(maze, p, DOWN));
    expect(drawsUsed(rng, after.rng)).toBe(3);
  });

  it("keeps turning past blocked directions: in a corridor with one way out it finds it", () => {
    // Walls all round the Mazerat except a 2-row corridor going left: only left is open, the
    // fifth direction tried either way round from right.
    const q = { x: 100, y: 100 };
    const w: Point[] = [];
    for (let x = q.x - 30; x <= q.x + MAZERAT_W; x++) {
      w.push({ x, y: q.y - 1 }, { x, y: q.y + MAZERAT_H });
    }
    w.push({ x: q.x + MAZERAT_W, y: q.y }, { x: q.x + MAZERAT_W, y: q.y + 1 });
    const corridor = grid(320, 320, w);
    for (const turn of [1, -1] as const) {
      const rng = rngIn(LEAVES, TOWARD);
      const after = step(
        arena({
          maze: corridor,
          vermazer: { x: q.x + FAR, y: q.y },
          mazerats: [mazerat(q, UP, turn)],
          rng,
        }),
        NO_INPUT,
      );
      expect(dirOf(after.mazerats[0]), `sense ${turn}`).toEqual(LEFT);
      expect(where(after.mazerats[0])).toEqual(plus(corridor, q, LEFT));
    }
  });

  it.each([1, -1] as const)(
    "sense %d: with all 8 blocked it stays put and ends with the direction it started trying from (WP 16c)",
    (turn) => {
      const w: Point[] = [];
      for (let x = p.x - 1; x <= p.x + MAZERAT_W; x++) {
        w.push({ x, y: p.y - 1 }, { x, y: p.y + MAZERAT_H });
      }
      for (let y = p.y; y < p.y + MAZERAT_H; y++) {
        w.push({ x: p.x - 1, y }, { x: p.x + MAZERAT_W, y });
      }
      const pocket = grid(320, 320, w);
      for (const rng of [rngIn(LEAVES, TOWARD), rngIn(KEEPS, TOWARD)]) {
        let state = step(
          arena({
            maze: pocket,
            vermazer: far,
            mazerats: [mazerat(p, UP_LEFT, turn)],
            rng,
          }),
          NO_INPUT,
        );
        expect(where(state.mazerats[0])).toEqual(p);
        // Tried right first, then seven more, one-eighth of a turn each, turning after the
        // eighth too: it ends on right, where it started.
        expect(name(dirOf(state.mazerats[0]))).toBe(name(RIGHT));
        expect(drawsUsed(rng, state.rng)).toBe(2);
        // It waits as after a straight step.
        const drew = state.rng;
        state = run(state, STRAIGHT_WAIT - 1);
        expect(state.rng).toEqual(drew);
        state = step(state, NO_INPUT);
        expect(drawsUsed(drew, state.rng)).toBeGreaterThan(0);
      }
    },
  );
});

describe("2.4 Mazerats / 2.1 Maze: no diagonal step through a corner gap", () => {
  // Wall cells just right of the Mazerat's top row and just below its left column: the
  // down-right position is open, but both straight positions on the way are blocked.
  const p = { x: 100, y: 100 };
  const gap = [
    { x: p.x + MAZERAT_W, y: p.y },
    { x: p.x, y: p.y + MAZERAT_H },
  ];
  const far = { x: p.x + FAR, y: p.y + FAR - 20 };

  it("does not keep a diagonal through the gap", () => {
    const maze = grid(320, 320, gap);
    for (const [turn, d] of [
      [1, LEFT],
      [-1, UP],
    ] as const) {
      const rng = rngIn(KEEPS, TOWARD);
      const after = step(
        arena({
          maze,
          vermazer: far,
          mazerats: [mazerat(p, DOWN_RIGHT, turn)],
          rng,
        }),
        NO_INPUT,
      );
      // Down-right through the gap is blocked, and so is the next try either way; the
      // first open one is left clockwise and up anticlockwise.
      expect(name(dirOf(after.mazerats[0])), `sense ${turn}`).toBe(name(d));
      expect(where(after.mazerats[0])).toEqual(plus(maze, p, d));
    }
  });

  it("steps diagonally when one straight position on the way is open", () => {
    for (const wall of gap) {
      const maze = grid(320, 320, [wall]);
      const rng = rngIn(KEEPS);
      const after = step(
        arena({ maze, vermazer: far, mazerats: [mazerat(p, DOWN_RIGHT)], rng }),
        NO_INPUT,
      );
      expect(where(after.mazerats[0])).toEqual(plus(maze, p, DOWN_RIGHT));
      expect(drawsUsed(rng, after.rng)).toBe(1);
    }
  });

  // Spec 2.4 (v0.11): for a Mazerat, a straight position on the way counts as blocked when it
  // covers a wall or a nest cell. Each nest covers the same gap cell as one of the walls above,
  // and no cell of the down-right position or of the Mazerat: nestRight covers the cell just
  // right of the Mazerat's top row, nestDown the cell just below its left column.
  const nestRight = { x: p.x + MAZERAT_W, y: p.y - NEST + 1 };
  const nestDown = { x: p.x - NEST + 1, y: p.y + MAZERAT_H };
  const [wallRight, wallDown] = gap;

  it.each([
    ["a nest and a wall", [nestRight], [wallDown]],
    ["a wall and a nest", [nestDown], [wallRight]],
    ["two nests", [nestRight, nestDown], []],
  ] as const)(
    "does not squeeze diagonally between %s",
    (_name, nests, walls) => {
      // The test's own checks: the nests cover the gap cells, not the Mazerat or its way.
      const down = plus(field, p, DOWN_RIGHT);
      for (const h of nests) {
        expect(overlaps(field, nestBox(h), mazeratBox(p))).toBe(false);
        expect(overlaps(field, nestBox(h), mazeratBox(down))).toBe(false);
      }
      const maze = grid(320, 320, walls);
      for (const [turn, d] of [
        [1, LEFT],
        [-1, UP],
      ] as const) {
        const rng = rngIn(KEEPS, TOWARD);
        const after = step(
          arena({
            maze,
            vermazer: far,
            nests,
            mazerats: [mazerat(p, DOWN_RIGHT, turn)],
            rng,
          }),
          NO_INPUT,
        );
        // As between two walls: down-right is refused, both on keeping it and as the
        // direction to the Vermazer, and so is the next try either way round.
        expect(name(dirOf(after.mazerats[0])), `sense ${turn}`).toBe(name(d));
        expect(where(after.mazerats[0])).toEqual(plus(maze, p, d));
        expect(drawsUsed(rng, after.rng)).toBe(2);
      }
    },
  );

  it.each([
    ["only the right one is blocked, by a nest", [nestRight]],
    ["only the lower one is blocked, by a nest", [nestDown]],
  ] as const)(
    "steps diagonally past a nest when one straight position is open: %s",
    (_name, nests) => {
      const rng = rngIn(KEEPS);
      const after = step(
        arena({
          maze: field,
          vermazer: far,
          nests,
          mazerats: [mazerat(p, DOWN_RIGHT)],
          rng,
        }),
        NO_INPUT,
      );
      expect(where(after.mazerats[0])).toEqual(plus(field, p, DOWN_RIGHT));
      expect(dirOf(after.mazerats[0])).toEqual(DOWN_RIGHT);
      expect(drawsUsed(rng, after.rng)).toBe(1);
    },
  );
});

describe("2.4 Mazerats: walls and nests block Mazerats; Mazerats may overlap each other and the Vermazer", () => {
  const h = { x: 120, y: 100 };
  const left = { x: h.x - MAZERAT_W, y: h.y };

  it.each([
    [1, DOWN],
    [-1, UP],
  ] as const)(
    "a nest in its way: sense %d turns it %j, off the nest",
    (turn, d) => {
      const rng = rngIn(KEEPS, TOWARD);
      const after = step(
        arena({
          maze: field,
          vermazer: { x: h.x + FAR, y: h.y },
          nests: [h],
          mazerats: [mazerat(left, RIGHT, turn)],
          rng,
        }),
        NO_INPUT,
      );
      expect(where(after.mazerats[0])).toEqual(plus(field, left, d));
      expect(overlaps(field, mazeratBox(after.mazerats[0]), nestBox(h))).toBe(
        false,
      );
      expect(drawsUsed(rng, after.rng)).toBe(2);
    },
  );

  it("never covers a nest cell, from any side, in any direction", () => {
    const problems: string[] = [];
    let moved = 0;
    for (const d of CLOCKWISE) {
      // Mazerats all round the nest, each touching it, heading d with the PRNG keeping them on
      // course.
      const around: Mazerat[] = [];
      for (let x = h.x - MAZERAT_W; x <= h.x + NEST; x++) {
        around.push(
          mazerat({ x, y: h.y - MAZERAT_H }, d),
          mazerat({ x, y: h.y + NEST }, d),
        );
      }
      for (let y = h.y - MAZERAT_H + 1; y < h.y + NEST; y++) {
        around.push(
          mazerat({ x: h.x - MAZERAT_W, y }, d),
          mazerat({ x: h.x + NEST, y }, d),
        );
      }
      let state = arena({
        maze: field,
        vermazer: { x: h.x + FAR, y: h.y + FAR },
        nests: [h],
        mazerats: around,
        rng: createRng(name(d).length),
      });
      for (let tick = 0; tick < 40; tick++) {
        const before = state;
        state = step(state, NO_INPUT);
        state = { ...state, mazerats: state.mazerats.slice(0, around.length) };
        if (
          state.mazerats.some(
            (s, i) =>
              s.x !== before.mazerats[i].x || s.y !== before.mazerats[i].y,
          )
        ) {
          moved++;
        }
        for (const s of state.mazerats) {
          if (overlaps(field, mazeratBox(s), nestBox(h))) {
            problems.push(`${name(d)}: Mazerat on the nest at ${s.x},${s.y}`);
          }
        }
      }
      expect(state.mazerats).toHaveLength(around.length);
    }
    expect(problems).toEqual([]);
    // Guard: the Mazerats stepped (on 4 or 5 of the 40 ticks, for each direction).
    expect(moved).toBeGreaterThanOrEqual(8 * 4);
  });

  it("steps onto another Mazerat and onto the Vermazer", () => {
    const other = plus(field, S, RIGHT);
    const rng = rngIn(KEEPS, KEEPS);
    const after = step(
      arena({
        maze: field,
        vermazer: { x: S.x + 2, y: S.y - 1 },
        mazerats: [mazerat(S, RIGHT), mazerat(other, LEFT)],
        rng,
      }),
      NO_INPUT,
    );
    // Both kept their way: the first onto the second's old place and the Vermazer, the second
    // onto the first's.
    expect(where(after.mazerats[0])).toEqual(other);
    expect(where(after.mazerats[1])).toEqual(S);
    expect(after.mazerats).toHaveLength(2);
  });

  it("kills the Vermazer when it touches it (WP 11)", () => {
    // The Mazerat is inside the Vermazer's footprint, and one step leaves it there.
    const state = arena({
      maze: field,
      vermazer: S,
      mazerats: [mazerat({ x: S.x, y: S.y + 1 }, RIGHT)],
      rng: createRng(4),
    });
    expect(state.respawn).toBe(0);
    const after = step(state, NO_INPUT);
    expect(after.lives).toBe(state.lives - 1);
    expect(after.respawn).toBeGreaterThan(0);
    expect(after.mazerats).toHaveLength(1);
  });

  it("goes along a corridor exactly 2 rows high and never into its walls", () => {
    // Rows 10 and 11 are open and wrap round the edges; the Vermazer is in rows 25 to 34,
    // walled off from the Mazerats.
    const maze = createGrid(80, 40, ({ y }) =>
      y === 10 || y === 11 || (y >= 25 && y < 35) ? "open" : "wall",
    );
    let state = arena({
      maze,
      vermazer: { x: 20, y: 30 },
      mazerats: [
        mazerat({ x: 5, y: 10 }, RIGHT),
        mazerat({ x: 60, y: 10 }, LEFT, -1),
      ],
      rng: createRng(12),
    });
    const xs = new Set<number>();
    for (let tick = 0; tick < 3000; tick++) {
      state = step(state, NO_INPUT);
      for (const s of state.mazerats) {
        expect(s.y, `tick ${tick}`).toBe(10);
        expect([1, -1]).toContain(s.dx);
        expect(s.dy).toBe(0);
        xs.add(s.x);
      }
    }
    // It moved along the corridor, both ways.
    expect(xs.size).toBeGreaterThan(20);
  });
});

describe("2.4 Mazerats: the PRNG draws are fixed in order and number", () => {
  it.each([5, 6, 7, 8])(
    "draws nothing on a tick no Mazerat steps (PRNG seed %d)",
    (seed) => {
      let state = run(
        arena({
          maze: field,
          vermazer: below,
          mazerats: [mazerat(S, RIGHT)],
          rng: createRng(seed),
        }),
        1,
      );
      const [dx, dy] = dirOf(state.mazerats[0]);
      const next = 1 + (dx !== 0 && dy !== 0 ? DIAGONAL_WAIT : STRAIGHT_WAIT);
      for (let tick = 2; tick <= next; tick++) {
        const before = state;
        state = step(state, NO_INPUT);
        expect(drawsUsed(before.rng, state.rng) > 0, `tick ${tick}`).toBe(
          tick === next,
        );
      }
    },
  );

  it("draws nothing with no Mazerats, also while the Vermazer moves and fires", () => {
    let state = arena({ maze: field, vermazer: S, rng: createRng(5) });
    const rng = state.rng;
    for (let tick = 0; tick < 100; tick++) {
      state = step(state, { ...NO_INPUT, moveX: 1, fireY: 1 });
    }
    expect(state.rng).toEqual(rng);
    expect(state.shots.length).toBeGreaterThan(0);
  });

  it("steps the Mazerats in the order they appeared", () => {
    // The first value keeps a Mazerat on course; the next two send one toward the Vermazer.
    const a = mazerat(S, RIGHT);
    const b = mazerat({ x: S.x - 60, y: S.y }, LEFT);
    const rng = rngIn(KEEPS, LEAVES, TOWARD);
    const after = step(
      arena({ maze: field, vermazer: below, mazerats: [a, b], rng }),
      NO_INPUT,
    );
    // The first Mazerat drew first and kept on; the second turned toward the Vermazer, which is
    // down-right of it.
    expect(where(after.mazerats[0])).toEqual(plus(field, a, RIGHT));
    expect(where(after.mazerats[1])).toEqual(plus(field, b, DOWN_RIGHT));
    expect(drawsUsed(rng, after.rng)).toBe(3);

    // The other way round, the other one keeps on.
    const swapped = step(
      arena({ maze: field, vermazer: below, mazerats: [b, a], rng }),
      NO_INPUT,
    );
    expect(where(swapped.mazerats[0])).toEqual(plus(field, b, LEFT));
    expect(where(swapped.mazerats[1])).toEqual(plus(field, a, DOWN));
  });

  it("keeps the order of the Mazerats left when one is killed", () => {
    const a = mazerat({ x: 40, y: 40 }, RIGHT);
    const b = mazerat({ x: 100, y: 40 }, RIGHT);
    const c = mazerat({ x: 160, y: 40 }, RIGHT);
    // A Mazerat's shot about to enter b.
    const state = arena({
      maze: field,
      vermazer: below,
      mazerats: [a, b, c],
      mazeratShots: [shot({ x: b.x - SHOT, y: b.y }, RIGHT)],
      rng: rngIn(KEEPS, KEEPS),
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats.map(where)).toEqual([
      plus(field, a, RIGHT),
      plus(field, c, RIGHT),
    ]);
    expect(after.mazeratShots).toEqual([]);
  });
});

// Spec 2.4 (v0.25, WP 16c): rule 1 of Firing, F = d when P = d, and rule 2 for a Vermazer
// nearly on its row; tests/unit/mazerat-aim.test.ts checks rules 2 and 3 in full.
describe("2.4 Mazerats / 2.6 Skill level: fire along its direction at an aligned Vermazer", () => {
  // The Mazerat keeps going right (first value); the second value is the fire chance's. The
  // Vermazer is d cells right of where the Mazerat ends up, on its row unless said otherwise.
  const lane = grid(1600, 8);
  const from = { x: 100, y: 2 };
  const moved = { x: 101, y: 2 };

  function fire(
    rng: Rng,
    vermazer: Point,
    skill = "A1",
    maze: Grid = lane,
    start = from,
    d: Dir = RIGHT,
  ): GameState {
    return step(
      arena({
        maze,
        vermazer: at(maze, vermazer),
        mazerats: [mazerat(start, d)],
        skill,
        rng,
      }),
      NO_INPUT,
    );
  }

  it("fires right at a Vermazer on its row, from just outside its footprint", () => {
    const rng = rngIn(KEEPS, SURE);
    const after = fire(rng, { x: moved.x + 20, y: moved.y });
    expect(after.mazeratShots.map(bare)).toEqual([
      shot(shotStart(moved, RIGHT), RIGHT),
    ]);
    expect(drawsUsed(rng, after.rng)).toBe(2);
  });

  // WP 16c: 1 row off, the direction to the Vermazer is right (rule 1); 2 to 5 rows off it is
  // a diagonal beside right, and with Y = floor(|dy| / 2) <= 2 rule 2 fires right; 6 rows off
  // Y = 3 and nothing fires.
  it.each([
    [1, true],
    [-1, true],
    [2, true],
    [-2, true],
    [3, true],
    [5, true],
    [-5, true],
    [6, false],
    [-6, false],
  ])("the Vermazer %d rows off: fires right %s", (dy, fires) => {
    // In the open field, which is high enough for these rows.
    const rng = rngIn(KEEPS, SURE);
    const end = plus(field, S, RIGHT);
    const vermazer = { x: end.x + 20, y: end.y + dy };
    const after = fire(rng, vermazer, "A1", field, S, RIGHT);
    expect(after.mazeratShots.map(bare)).toEqual(
      fires ? [shot(shotStart(end, RIGHT), RIGHT)] : [],
    );
    expect(drawsUsed(rng, after.rng)).toBe(fires ? 2 : 1);
  });

  it("does not fire at a Vermazer behind it", () => {
    const rng = rngIn(KEEPS, SURE);
    const after = fire(rng, { x: moved.x - 20, y: moved.y });
    expect(after.mazeratShots).toEqual([]);
    expect(drawsUsed(rng, after.rng)).toBe(1);
  });

  it.each([
    [UP, 1, -30, true],
    [UP, -1, -30, true],
    // WP 16c: 2 columns off, the direction to the Vermazer is up-right, beside up (rule 3).
    [UP, 2, -30, true],
    [UP, 6, -30, false],
    [DOWN, 0, 30, true],
    [DOWN, 0, -30, false],
    [LEFT, -30, 1, true],
    // WP 16c: 2 rows off, the direction to the Vermazer is up-left, beside left (rule 2).
    [LEFT, -30, -2, true],
    [LEFT, -30, -6, false],
    [DOWN_RIGHT, 10, 7, true],
    [DOWN_RIGHT, 7, 10, true],
    [DOWN_RIGHT, 2, 2, true],
    [DOWN_RIGHT, 10, 6, false],
    [DOWN_RIGHT, 6, 10, false],
    [DOWN_RIGHT, 20, 2, false],
    [DOWN_RIGHT, -10, -10, false],
    [UP_LEFT, -13, -10, true],
    [UP_LEFT, -14, -10, false],
    [UP_RIGHT, 9, -12, true],
    [DOWN_LEFT, -30, 27, true],
    [DOWN_LEFT, -30, 26, false],
  ] as const)(
    "going %j with the Vermazer at dx %d, dy %d: fires %s",
    (d, dx, dy, fires) => {
      // Diagonally, the Mazerat fires only if |(|dx| - |dy|)| < 4.
      const rng = rngIn(KEEPS, SURE);
      const end = plus(field, S, d);
      const after = fire(
        rng,
        { x: end.x + dx, y: end.y + dy },
        "A1",
        field,
        S,
        d,
      );
      expect(where(after.mazerats[0])).toEqual(end);
      if (fires) {
        expect(after.mazeratShots.map(bare)).toEqual([
          shot(at(field, shotStart(end, d)), d),
        ]);
      } else {
        expect(after.mazeratShots).toEqual([]);
      }
      expect(drawsUsed(rng, after.rng)).toBe(fires ? 2 : 1);
    },
  );

  it.each(CLOCKWISE.map((d) => [name(d), d] as const))(
    "a shot fired %s appears just outside its footprint (2.10)",
    (_name, d) => {
      const rng = rngIn(KEEPS, SURE);
      const end = plus(field, S, d);
      const after = fire(rng, plus(field, end, d, 30), "A1", field, S, d);
      expect(after.mazeratShots.map(bare)).toEqual([
        shot(at(field, shotStart(end, d)), d),
      ]);
      // Its footprint touches the Mazerat's but does not share a cell with it.
      const s = after.mazeratShots[0];
      expect(
        overlaps(field, { ...s, width: SHOT, height: SHOT }, mazeratBox(end)),
      ).toBe(false);
      const grown = {
        x: end.x - 1,
        y: end.y - 1,
        width: MAZERAT_W + 2,
        height: MAZERAT_H + 2,
      };
      expect(overlaps(field, { ...s, width: SHOT, height: SHOT }, grown)).toBe(
        true,
      );
    },
  );

  it("fires after a step in which it stayed put, measured from where it is", () => {
    // Shut in a 4 x 2 pocket with a 2-wide chimney above its middle columns: no way out for
    // its footprint, but room for a shot fired up. A random turn starting up goes all the
    // way round clockwise and ends on up again (WP 16c), the direction to the Vermazer straight
    // above.
    const p = { x: 100, y: 100 };
    const w: Point[] = [];
    for (let x = p.x - 1; x <= p.x + MAZERAT_W; x++) {
      if (x !== p.x + 1 && x !== p.x + 2) w.push({ x, y: p.y - 1 });
      w.push({ x, y: p.y + MAZERAT_H });
    }
    for (let y = p.y; y < p.y + MAZERAT_H; y++) {
      w.push({ x: p.x - 1, y }, { x: p.x + MAZERAT_W, y });
    }
    const pocket = grid(320, 320, w);
    const rng = rngIn(LEAVES, RANDOMLY, bucketRange(UP), SURE);
    const after = step(
      arena({
        maze: pocket,
        vermazer: { x: p.x, y: p.y - 20 },
        mazerats: [mazerat(p, LEFT, 1)],
        rng,
      }),
      NO_INPUT,
    );
    expect(where(after.mazerats[0])).toEqual(p);
    expect(dirOf(after.mazerats[0])).toEqual(UP);
    expect(after.mazeratShots.map(bare)).toEqual([shot(shotStart(p, UP), UP)]);
    expect(drawsUsed(rng, after.rng)).toBe(4);
  });

  it("fires through walls between it and the Vermazer; the wall stops the shot", () => {
    const wall: Point[] = [];
    for (let y = 0; y < 8; y++) wall.push({ x: moved.x + 30, y });
    const maze = grid(1600, 8, wall);
    const rng = rngIn(KEEPS, SURE);
    let state = fire(rng, { x: moved.x + 60, y: moved.y }, "A1", maze);
    expect(state.mazeratShots.map(bare)).toEqual([
      shot(shotStart(moved, RIGHT), RIGHT),
    ]);
    expect(drawsUsed(rng, state.rng)).toBe(2);
    state = { ...state, mazerats: [] };
    const xs: number[] = [];
    // WP 16c: 25 cells at 3 steps every 5 ticks take 43 ticks.
    for (let tick = 0; tick < 80 && state.mazeratShots.length > 0; tick++) {
      state = step(state, NO_INPUT);
      xs.push(...state.mazeratShots.map((s) => s.x));
    }
    expect(state.mazeratShots).toEqual([]);
    // The last place it reached is just left of the wall.
    expect(Math.max(...xs)).toBe(moved.x + 30 - SHOT);
  });

  it("puts no shot where its start would cover a wall, but the fire chance is drawn", () => {
    const start = shotStart(moved, RIGHT);
    const maze = grid(1600, 8, [{ x: start.x + 1, y: start.y + 1 }]);
    const rng = rngIn(KEEPS, SURE);
    const after = fire(rng, { x: moved.x + 20, y: moved.y }, "A1", maze);
    expect(where(after.mazerats[0])).toEqual(moved);
    expect(after.mazeratShots).toEqual([]);
    expect(drawsUsed(rng, after.rng)).toBe(2);
  });

  it.each(Array.from({ length: 11 }, (_, s) => s))(
    "s = %d at letter A: fires on a value just below 1 / 2^(s + 1), not just above",
    (s) => {
      // Accuracy 2: s = floor(D / 8).
      const vermazer = { x: moved.x + 8 * s + 4, y: moved.y };
      const p = 1 / 2 ** (s + 1);
      const below = rngIn(KEEPS, [p * 0.95, p]);
      const above = rngIn(KEEPS, [p, p * 1.05]);
      const yes = fire(below, vermazer);
      expect(yes.mazeratShots).toHaveLength(1);
      expect(drawsUsed(below, yes.rng)).toBe(2);
      const no = fire(above, vermazer);
      expect(no.mazeratShots).toEqual([]);
      expect(drawsUsed(above, no.rng)).toBe(2);
    },
  );

  it.each(LETTERS)(
    "letter %s: fires from s = 10, never when s > 10, with its accuracy",
    (letter) => {
      // s = floor(D / 2^(accuracy + 1)); the last D with s = 10 and the first with s = 11.
      const unit = 2 ** (ACCURACY[letter] + 1);
      const last = 11 * unit - 1;
      const rng = rngIn(KEEPS, SURE);
      const near = fire(rng, { x: moved.x + last, y: moved.y }, `${letter}1`);
      expect(near.mazeratShots, `D = ${last}`).toHaveLength(1);
      expect(drawsUsed(rng, near.rng)).toBe(2);
      const far = fire(
        rng,
        { x: moved.x + last + 1, y: moved.y },
        `${letter}1`,
      );
      expect(far.mazeratShots, `D = ${last + 1}`).toEqual([]);
      expect(drawsUsed(rng, far.rng)).toBe(1);
      // Counted with |dy| as well: one row off is one more.
      const off = fire(
        rng,
        { x: moved.x + last, y: moved.y + 1 },
        `${letter}1`,
      );
      expect(off.mazeratShots, `D = ${last} + 1`).toEqual([]);
      expect(drawsUsed(rng, off.rng)).toBe(1);
    },
  );

  it("does not depend on the digit", () => {
    for (const digit of [1, 5, 9]) {
      const rng = rngIn(KEEPS, SURE);
      const after = fire(rng, { x: moved.x + 87, y: moved.y }, `A${digit}`);
      expect(after.mazeratShots, `A${digit}`).toHaveLength(1);
      const far = fire(rng, { x: moved.x + 88, y: moved.y }, `A${digit}`);
      expect(far.mazeratShots, `A${digit}`).toEqual([]);
    }
  });
});

describe("2.4 Mazerats / 2.5 Bullets: a Mazerat's shot", () => {
  it.each(CLOCKWISE.map((d) => [name(d), d] as const))(
    "fired %s, it first moves on the next tick, then on the 2.5 cycle (WP 16c)",
    (_name, d) => {
      const rng = rngIn(KEEPS, SURE);
      const end = plus(field, S, d);
      let state = step(
        arena({
          maze: field,
          vermazer: plus(field, end, d, 30),
          mazerats: [mazerat(S, d)],
          rng,
        }),
        NO_INPUT,
      );
      const start = at(field, shotStart(end, d));
      expect(where(state.mazeratShots[0])).toEqual(start);
      // Alone from now on.
      state = { ...state, mazerats: [] };
      for (let k = 1; k <= 12; k++) {
        state = step(state, NO_INPUT);
        expect(state.mazeratShots.map(bare), `tick ${k}`).toEqual([
          shot(plus(field, start, d, stepsBy(k)), d),
        ]);
      }
    },
  );

  it.each(["A1", "G1", "Z9"])(
    "stops at the first wall and never bounces, at %s",
    (skill) => {
      // A room 40 x 40 whose walls are its top row and left column. Every shot hits a wall.
      const box = createGrid(40, 40, ({ x, y }) =>
        x === 0 || y === 0 ? "wall" : "open",
      );
      for (const d of CLOCKWISE) {
        // The Vermazer is off every line the shot can take.
        let state = arena({
          maze: box,
          vermazer: { x: 30, y: 20 },
          skill,
          mazeratShots: [shot({ x: 15, y: 13 }, d)],
        });
        const path: Point[] = [{ x: 15, y: 13 }];
        for (
          let tick = 1;
          tick <= 120 && state.mazeratShots.length > 0;
          tick++
        ) {
          state = step(state, NO_INPUT);
          for (const s of state.mazeratShots) {
            expect(dirOf(s), `${skill} ${name(d)}`).toEqual(d);
            // WP 16c: it has taken a step on each of the 2.5 cycle's ticks so far.
            expect(where(s), `${skill} ${name(d)} tick ${tick}`).toEqual(
              plus(box, { x: 15, y: 13 }, d, stepsBy(tick)),
            );
            path.push(where(s));
          }
        }
        expect(state.mazeratShots, `${skill} ${name(d)}`).toEqual([]);
        // It stopped next to a wall: one more cell would put it on one.
        const last = path[path.length - 1];
        const next = plus(box, last, d);
        const onWall = cells({ ...next, width: SHOT, height: SHOT }).some(
          (c) => box.cells[mod(c.y, 40) * 40 + mod(c.x, 40)] === "wall",
        );
        expect(onWall, `${skill} ${name(d)}`).toBe(true);
      }
    },
  );

  it("stops at a corner gap", () => {
    // Going down-right from q, the diagonal position is open but both straight positions are
    // blocked, each by one wall cell.
    const q = { x: 20, y: 20 };
    const maze = grid(64, 64, [
      { x: q.x + 4 + SHOT, y: q.y + 4 },
      { x: q.x + 4, y: q.y + 4 + SHOT },
    ]);
    let state = arena({
      maze,
      vermazer: { x: 50, y: 2 },
      skill: "Z1",
      mazeratShots: [shot(q, DOWN_RIGHT)],
    });
    const path: Point[] = [];
    for (let tick = 0; tick < 20 && state.mazeratShots.length > 0; tick++) {
      state = step(state, NO_INPUT);
      path.push(...state.mazeratShots.map(where));
    }
    expect(state.mazeratShots).toEqual([]);
    // WP 16c: after each tick until its fifth step, on tick 8, finds the gap: 4 steps, on
    // ticks 1, 3, 5 and 6.
    expect(path).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((t) => plus(maze, q, DOWN_RIGHT, stepsBy(t))),
    );
  });

  it("hits a nest in its way: one more hit, and the shot is gone", () => {
    const h = { x: 60, y: 99 };
    let state = arena({
      maze: field,
      vermazer: { x: 200, y: 250 },
      nests: [h],
      mazeratShots: [shot({ x: 40, y: 100 }, RIGHT)],
    });
    // WP 16c: 19 steps to the nest take 32 ticks (2.5).
    for (let tick = 0; tick < 50; tick++) state = step(state, NO_INPUT);
    expect(state.nests).toHaveLength(1);
    expect(state.nests[0]).toMatchObject({ x: h.x, y: h.y, hits: 1 });
    expect(state.mazeratShots).toEqual([]);
  });

  it("is hit by a shot that enters one cell of its footprint", () => {
    // The shot covers rows 100 and 101; a nest whose bottom row is 100 is hit, one whose
    // bottom row is 99 is passed.
    for (const [y, hit] of [
      [97, true],
      [96, false],
      [101, true],
      [102, false],
    ] as const) {
      let state = arena({
        maze: field,
        vermazer: { x: 200, y: 250 },
        nests: [{ x: 60, y }],
        mazeratShots: [shot({ x: 40, y: 100 }, RIGHT)],
      });
      // WP 16c: 19 steps to the nest take 32 ticks (2.5).
      for (let tick = 0; tick < 50; tick++) state = step(state, NO_INPUT);
      expect(state.nests[0].hits, `nest at row ${y}`).toBe(hit ? 1 : 0);
      expect(state.mazeratShots.length, `nest at row ${y}`).toBe(hit ? 0 : 1);
    }
  });

  it("destroys a nest with its 20th hit", () => {
    const h = { x: 60, y: 99 };
    let state = arena({
      maze: field,
      vermazer: { x: 200, y: 250 },
      nests: [{ ...h, hits: HITS - 1 }],
      mazeratShots: [shot({ x: 40, y: 100 }, RIGHT)],
    });
    // WP 16c: 19 steps to the nest take 32 ticks (2.5).
    for (let tick = 0; tick < 50; tick++) state = step(state, NO_INPUT);
    expect(state.nests).toEqual([]);
    expect(state.mazeratShots).toEqual([]);
  });

  it("from a Mazerat firing at the Vermazer, hits a nest between them", () => {
    const h = { x: 120, y: 1 };
    const lane = grid(400, 8);
    const rng = rngIn(KEEPS, SURE);
    let state = step(
      arena({
        maze: lane,
        vermazer: { x: 140, y: 2 },
        nests: [h],
        mazerats: [mazerat({ x: 100, y: 2 }, RIGHT)],
        rng,
      }),
      NO_INPUT,
    );
    expect(state.mazeratShots).toHaveLength(1);
    state = { ...state, mazerats: [] };
    for (let tick = 0; tick < 30; tick++) state = step(state, NO_INPUT);
    expect(state.nests[0].hits).toBe(1);
    expect(state.mazeratShots).toEqual([]);
  });

  it("kills a Mazerat in its way, and the shot is gone", () => {
    // The Mazerat keeps going right, away from the shot, which catches it up.
    const victim = mazerat({ x: 60, y: 100 }, RIGHT);
    let state = arena({
      maze: field,
      vermazer: below,
      mazerats: [victim],
      mazeratShots: [shot({ x: 40, y: 100 }, RIGHT)],
      rng: rngWhere("keep 6", 6, (v) => v.every((x) => x < KEEP)),
    });
    // WP 16c: the shot catches it up on about tick 38 (2.5).
    for (let tick = 0; tick < 50; tick++) state = step(state, NO_INPUT);
    expect(state.mazerats).toEqual([]);
    expect(state.mazeratShots).toEqual([]);
  });

  it("from a Mazerat firing at the Vermazer, kills another Mazerat between them", () => {
    const lane = grid(400, 8);
    // The first Mazerat keeps on and fires; the second keeps going left, twice.
    const rng = rngWhere(
      "keep fire keep keep",
      4,
      (v) => v[0] < KEEP && v[1] < SURE[1] && v[2] < KEEP && v[3] < KEEP,
    );
    let state = step(
      arena({
        maze: lane,
        vermazer: { x: 160, y: 2 },
        mazerats: [
          mazerat({ x: 100, y: 2 }, RIGHT),
          mazerat({ x: 120, y: 3 }, LEFT),
        ],
        rng,
      }),
      NO_INPUT,
    );
    // The first fired; the second kept going left, toward the shot.
    expect(state.mazeratShots).toHaveLength(1);
    expect(where(state.mazerats[1])).toEqual({ x: 119, y: 3 });
    state = { ...state, mazerats: [state.mazerats[1]] };
    for (let tick = 0; tick < 20; tick++) state = step(state, NO_INPUT);
    expect(state.mazerats).toEqual([]);
    expect(state.mazeratShots).toEqual([]);
  });

  it("disappears when it reaches the Vermazer, and kills it (WP 11)", () => {
    const vermazer = { x: 70, y: 99 };
    let state = arena({
      maze: field,
      vermazer,
      mazeratShots: [shot({ x: 40, y: 100 }, RIGHT)],
    });
    const lives = state.lives;
    let gone = -1;
    // WP 16c: its 29th step is on tick 48 (2.5).
    const arrival = tickOfStep(29);
    for (let tick = 1; tick <= arrival; tick++) {
      state = step(state, NO_INPUT);
      if (gone < 0 && state.mazeratShots.length === 0) gone = tick;
      if (tick < arrival) {
        expect(state.lives, `tick ${tick}`).toBe(lives);
        expect(state.respawn, `tick ${tick}`).toBe(0);
      }
      for (const s of state.mazeratShots) {
        expect(
          overlaps(
            field,
            { ...s, width: SHOT, height: SHOT },
            { ...vermazer, width: VERMAZER, height: VERMAZER },
          ),
          `tick ${tick}`,
        ).toBe(false);
      }
    }
    // It entered the Vermazer's footprint on its 29th move, from x 40 to 69, and killed it.
    expect(gone).toBe(arrival);
    expect(arrival).toBe(48);
    expect(state.lives).toBe(lives - 1);
    expect(state.respawn).toBeGreaterThan(0);
  });

  it("is not stopped by the Vermazer's shots, nor stops them", () => {
    // A Vermazer's shot and a Mazerat's shot cross; both fly on to the walls.
    const box = createGrid(64, 64, ({ x, y }) =>
      x === 0 || y === 0 ? "wall" : "open",
    );
    // WP 16c: they cover the same cells about 46 ticks after the Vermazer fires.
    let state = arena({
      maze: box,
      vermazer: { x: 30, y: 50 },
      mazeratShots: [shot({ x: 60, y: 20 }, LEFT)],
    });
    state = step(state, { ...NO_INPUT, fireY: -1 });
    expect(state.shots).toHaveLength(1);
    let both = 0;
    let crossed = false;
    for (let tick = 0; tick < 50; tick++) {
      state = step(state, NO_INPUT);
      if (state.shots.length === 1 && state.mazeratShots.length === 1) {
        both++;
        const [a, b] = [state.shots[0], state.mazeratShots[0]];
        const size = { width: SHOT, height: SHOT };
        if (overlaps(box, { ...a, ...size }, { ...b, ...size })) crossed = true;
      }
    }
    expect(both).toBeGreaterThan(15);
    expect(crossed).toBe(true);
    // The Mazerat's shot stepped on the 2.5 cycle all along (WP 16c): 31 cells in 51 ticks.
    expect(state.mazeratShots.map(bare)).toEqual([
      shot({ x: 60 - stepsBy(51), y: 20 }, LEFT),
    ]);
  });
});

describe("2.4 Mazerats / 2.5 Bullets: one shot from the Vermazer kills a Mazerat", () => {
  // The Vermazer fires right once. Its shot covers rows 101 and 102. The Mazerats keep going right,
  // away from it, on the rows they start on. WP 16c: at 3 steps every 5 ticks (2.5) the shot
  // is past x 80 after 45 ticks, so each test runs 60.
  const vermazer = { x: 50, y: 100 };
  const keep = rngWhere("keep 8", 8, (v) => v.every((x) => x < KEEP));

  function shootAt(mazerats: Mazerat[]): { state: GameState; passed: boolean } {
    let state = arena({ maze: field, vermazer, mazerats, rng: keep });
    let passed = false;
    for (let tick = 0; tick < 60; tick++) {
      state = step(state, tick === 0 ? { ...NO_INPUT, fireX: 1 } : NO_INPUT);
      if (state.shots.some((s) => s.x > 80)) passed = true;
    }
    return { state, passed };
  }

  it("kills a Mazerat whose footprint the shot enters by one row", () => {
    for (const y of [102, 100]) {
      const { state, passed } = shootAt([mazerat({ x: 60, y }, RIGHT)]);
      expect(state.mazerats, `Mazerat at row ${y}`).toEqual([]);
      expect(state.shots, `Mazerat at row ${y}`).toEqual([]);
      expect(passed).toBe(false);
    }
  });

  it("passes a Mazerat just beside its way", () => {
    for (const y of [103, 99]) {
      const { state, passed } = shootAt([mazerat({ x: 60, y }, RIGHT)]);
      expect(state.mazerats, `Mazerat at row ${y}`).toHaveLength(1);
      expect(passed, `Mazerat at row ${y}`).toBe(true);
      // It kept going right, on ticks 1, 11, 21, 31, 41 and 51.
      expect(where(state.mazerats[0])).toEqual({ x: 66, y });
    }
  });

  it("kills only the first Mazerat in its way", () => {
    const { state } = shootAt([
      mazerat({ x: 75, y: 101 }, RIGHT),
      mazerat({ x: 60, y: 101 }, RIGHT),
    ]);
    // The one further on is left, after its steps on ticks 1, 11, 21, 31, 41 and 51.
    expect(state.mazerats.map(where)).toEqual([{ x: 81, y: 101 }]);
    expect(state.shots).toEqual([]);
  });

  it("kills a Mazerat on the tick the shot enters it, before the Mazerat steps (4.3 order)", () => {
    // The shot is two cells left of the Mazerat, which would step right, out of its way, this
    // tick. Shots move first.
    const s = mazerat({ x: 60, y: 101 }, RIGHT);
    const state = arena({ maze: field, vermazer, mazerats: [s], rng: keep });
    const shotAt = {
      ...state,
      shots: [shot({ x: s.x - SHOT, y: 101 }, RIGHT)],
    };
    const after = step(shotAt, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.shots).toEqual([]);
  });

  it("does not hurt a Mazerat out of its way", () => {
    const { state } = shootAt([
      mazerat({ x: 60, y: 101 }, RIGHT),
      mazerat({ x: 60, y: 120 }, RIGHT),
    ]);
    expect(state.mazerats).toHaveLength(1);
    expect(state.mazerats[0].y).toBe(120);
  });
});
