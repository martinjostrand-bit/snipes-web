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

// Spec 2.2, 2.4, 2.5, 2.10, 4.3, 6.2 and 9.1 WP 11: the Vermazer dies on touching an enemy or
// on being hit by an enemy's shot, loses one life, and comes back at a safe spot after a short
// delay.
//
// - `state.lives` is the number of lives the Vermazer has left: a whole number that goes down by
//   exactly one with each death and never below 0. How many a game starts with is the digit's
//   (2.6, WP 12), so here it is only checked to be above 0.
// - `state.respawn` is 0 while the Vermazer is in play. From the tick it dies until it comes back
//   it is above 0 (a whole number of ticks); then the Vermazer is out of play: it cannot move,
//   fire, be hit or touch anything, so `state.vermazer` stays where it died. On the tick it comes
//   back, `respawn` is 0 again and `state.vermazer` is where it came back.
// - Touching (2.2, 2.4, 2.10): the Vermazer's 4 x 4 footprint and a Mazerat's 4 x 2 footprint share
//   a cell after the Vermazer moves or after the Mazerats step, even if not at the end of the tick.
//   Being next to each other is not touching.
// - Hit (2.2, 2.4, 2.5): a Mazerat's shot (`state.mazeratShots`, 2 x 2) enters a cell of the
//   Vermazer's footprint, or was fired onto it; that shot disappears. Shots move and hits are
//   resolved first in a tick, so a shot fired onto the Vermazer hits on the next tick, and a
//   Vermazer that is hit does not move that tick (4.3).
// - Safe spot (2.2, spec v0.12): the start position (2.10) of a block with no nest cell, where no
//   Mazerat and no Mazerat shot is in that block or the 8 around it. A block is 16 x 12 cells: 15 x
//   11 open ones with the wall line on its left and top. The blocks are tried farthest first
//   from the block where the Vermazer died, by |columns| + |rows| between them with wrap-around,
//   ties by row, then column; with none safe it tries again on the next tick. Blocks are
//   counted here from the block of the start; the tests keep to blocks whose order by row and
//   column does not depend on which block of the maze counts as the first.
// - Nothing else kills the Vermazer in WP 11: not its own straight shots (bouncing shots are
//   WP 16, deadly walls WP 17, ghosts WP 15).
// - What follows the loss of the last life (game over) is WP 13's; here the lives only never go
//   below 0.
//
// Mazerats are copies of one that has just appeared, as in the WP 10 tests, so a copy takes its
// first step on the next tick; the PRNG is chosen so that each Mazerat does what a case needs.
//
// Spec 2.5 (v0.25, WP 16c): a shot steps on ticks 1, 3, 5, 6, 8, 10, 11, ... after it appears,
// 3 steps every 5 ticks. A shot the tests put into a state is `{ x, y, dx, dy }` and nothing
// else, so it counts as one that appeared on the tick before; the tests compare only these
// four of a shot.

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Mazerat = GameState["mazerats"][number];
type Shot = GameState["mazeratShots"][number];

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const VERMAZER = 4; // the Vermazer's footprint is VERMAZER x VERMAZER cells (2.10)
const SHOT = 2; // a shot's footprint is SHOT x SHOT cells (2.10)
const MAZERAT_W = 4; // a Mazerat's footprint is MAZERAT_W x MAZERAT_H cells (2.10)
const MAZERAT_H = 2;
const BLOCK_W = 16; // the maze's blocks are BLOCK_W x BLOCK_H cells (2.10)
const BLOCK_H = 12;
const BLOCKS_X = 16; // the maze is BLOCKS_X x BLOCKS_Y blocks (2.10)
const BLOCKS_Y = 20;
const KEEP = 3 / 4; // the keep chance (2.4)
const FIRE_TICKS = 13; // ticks from one Vermazer's shot to the next (2.5)
const SHORT = 10 * 60; // ten seconds of ticks: the longest a "short delay" (2.2) may be
const PATIENCE = 10 * 60 * 60; // ten minutes of ticks, the longest a test waits for a spawn

const UP: Dir = [0, -1];
const UP_RIGHT: Dir = [1, -1];
const RIGHT: Dir = [1, 0];
const DOWN_RIGHT: Dir = [1, 1];
const DOWN: Dir = [0, 1];
const DOWN_LEFT: Dir = [-1, 1];
const LEFT: Dir = [-1, 0];
const UP_LEFT: Dir = [-1, -1];
const EIGHT: [name: string, d: Dir][] = [
  ["up", UP],
  ["up-right", UP_RIGHT],
  ["right", RIGHT],
  ["down-right", DOWN_RIGHT],
  ["down", DOWN],
  ["down-left", DOWN_LEFT],
  ["left", LEFT],
  ["up-left", UP_LEFT],
];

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

// Whether two footprints share a cell, with wrap-around.
function overlaps(maze: Grid, a: Box, b: Box): boolean {
  const keys = new Set(
    cells(a).map((c) => `${mod(c.x, maze.width)},${mod(c.y, maze.height)}`),
  );
  return cells(b).some((c) =>
    keys.has(`${mod(c.x, maze.width)},${mod(c.y, maze.height)}`),
  );
}

// Whether the footprint has no wall cell, with wrap-around (2.10).
function clear(maze: Grid, box: Box): boolean {
  return cells(box).every((c) => cellAt(maze, c) === "open");
}

function vermazerBox(p: Point): Box {
  return { x: p.x, y: p.y, width: VERMAZER, height: VERMAZER };
}

function mazeratBox(p: Point): Box {
  return { x: p.x, y: p.y, width: MAZERAT_W, height: MAZERAT_H };
}

function shotBox(p: Point): Box {
  return { x: p.x, y: p.y, width: SHOT, height: SHOT };
}

function where(p: Point): Point {
  return { x: p.x, y: p.y };
}

// An open grid, walls at the cells `wall` picks.
function grid(
  width: number,
  height: number,
  wall: (p: Point) => boolean = () => false,
): Grid {
  return createGrid(width, height, (p) => (wall(p) ? "wall" : "open"));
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

// A PRNG whose next values lie in the given ranges [from, to), one range per draw.
function rngIn(...ranges: (readonly [number, number])[]): Rng {
  const key = JSON.stringify(ranges);
  const known = found.get(key);
  if (known !== undefined) return known;
  for (let seed = 0; seed < 10_000_000; seed++) {
    const rng = createRng(seed);
    const v = values(rng, ranges.length);
    if (ranges.every(([from, to], i) => v[i] >= from && v[i] < to)) {
      found.set(key, rng);
      return rng;
    }
  }
  throw new Error(`No PRNG state for ${key}`);
}

const KEEPS = [0, KEEP] as const; // the keep chance succeeds (2.4)
const SURE = [0, 1 / 4096] as const; // below every fire chance 2.4 can give
const HOLDS = [1 / 2, 1] as const; // above every fire chance 2.4 can give

// --- Games ---------------------------------------------------------------------------------

let template: Mazerat | undefined;

// A Mazerat that has just appeared, spawned by a lone nest in an open room.
function newMazerat(): Mazerat {
  if (template !== undefined) return template;
  const room = grid(64, 48, ({ x, y }) => x === 0 || y === 0);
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
function mazerat(p: Point, [dx, dy]: Dir): Mazerat {
  return { ...newMazerat(), x: p.x, y: p.y, dx, dy, turn: 1 };
}

function shot(p: Point, [dx, dy]: Dir): Shot {
  return { x: p.x, y: p.y, dx, dy };
}

// A shot's position and direction, without anything else it holds.
function bare(s: Shot): Shot {
  return { x: s.x, y: s.y, dx: s.dx, dy: s.dy };
}

// Spec 2.5 (v0.25): the steps a shot has taken by the end of the t-th tick after it appears.
function stepsBy(t: number): number {
  return 3 * Math.floor(t / 5) + [0, 1, 1, 2, 2][t % 5];
}

// The tick after it appears on which a shot takes its k-th step (k >= 1).
function tickOfStep(k: number): number {
  return 5 * Math.floor((k - 1) / 3) + [1, 3, 5][(k - 1) % 3];
}

interface Setup {
  readonly maze: Grid;
  readonly vermazer: Point;
  readonly mazerats?: readonly Mazerat[];
  readonly mazeratShots?: readonly Shot[];
  readonly rng?: Rng;
  readonly lives?: number;
}

// A game at A1 in `maze` with only what the setup names: no nests, so nothing is spawned.
function arena(setup: Setup): GameState {
  const game = createGame(1, "A1");
  return {
    ...game,
    maze: setup.maze,
    vermazer: { ...game.vermazer, x: setup.vermazer.x, y: setup.vermazer.y },
    nests: [],
    mazerats: setup.mazerats ?? [],
    shots: [],
    mazeratShots: setup.mazeratShots ?? [],
    rng: setup.rng ?? game.rng,
    lives: setup.lives ?? game.lives,
  };
}

// A generated maze with the Vermazer at its start and no nests or Mazerats (2.10: the start is
// 5 cells from its block's left wall and 3 from its top wall).
function quietGame(seed: number): GameState {
  return { ...createGame(seed), nests: [], mazerats: [] };
}

// Spec 2.10: the start position of the block `bx` columns right of and `by` rows below the
// block whose start position is `from`, wrapped.
function blockStart(maze: Grid, from: Point, bx: number, by: number): Point {
  return {
    x: mod(from.x + bx * BLOCK_W, maze.width),
    y: mod(from.y + by * BLOCK_H, maze.height),
  };
}

// Which block start position `p` is, counted from the block of start position `from`, as
// "column,row"; undefined if `p` is not a block's start position.
function blockOf(maze: Grid, from: Point, p: Point): string | undefined {
  const dx = mod(p.x - from.x, maze.width);
  const dy = mod(p.y - from.y, maze.height);
  if (dx % BLOCK_W !== 0 || dy % BLOCK_H !== 0) return undefined;
  return `${dx / BLOCK_W},${dy / BLOCK_H}`;
}

// A nest like a new game's at `p`, with no hits taken.
function nestAt(p: Point): GameState["nests"][number] {
  return { ...createGame(1).nests[0], x: p.x, y: p.y, hits: 0 };
}

function hold(fireX: Axis, fireY: Axis, moveX: Axis = 0, moveY: Axis = 0) {
  return { ...NO_INPUT, fireX, fireY, moveX, moveY };
}

// The Vermazer's shots in `after` that are not a shot of `before` moved on by one cell or left
// where it was (2.5: a shot does not step on every tick), that is, the shots fired this tick.
function newShots(before: GameState, after: GameState): GameState["shots"] {
  const { maze } = after;
  const flown = new Set(
    before.shots.flatMap((s) => [
      `${mod(s.x + s.dx, maze.width)},${mod(s.y + s.dy, maze.height)},${s.dx},${s.dy}`,
      `${s.x},${s.y},${s.dx},${s.dy}`,
    ]),
  );
  return after.shots.filter((s) => !flown.has(`${s.x},${s.y},${s.dx},${s.dy}`));
}

// A shot from the left that enters the Vermazer's footprint on its second move, on the third
// tick (2.5).
function shotFromLeft(vermazer: Point): Shot {
  return shot({ x: vermazer.x - 3, y: vermazer.y + 1 }, RIGHT);
}

interface Death {
  /** The state on the tick the Vermazer died. */
  readonly dead: GameState;
  /** The ticks from the start to the death. */
  readonly tick: number;
}

// Steps until the Vermazer's lives go down, at most `limit` ticks.
function untilDeath(
  start: GameState,
  limit: number,
  input: InputState = NO_INPUT,
): Death | undefined {
  let state = start;
  for (let tick = 1; tick <= limit; tick++) {
    state = step(state, input);
    if (state.lives !== start.lives) return { dead: state, tick };
  }
  return undefined;
}

interface Return {
  /** The state on the tick the Vermazer came back. */
  readonly back: GameState;
  /** The ticks from the death to the return. */
  readonly ticks: number;
  /** Every state while the Vermazer was out of play, the death tick's first. */
  readonly out: GameState[];
}

// Steps a Vermazer who has just died until it is back in play, at most SHORT ticks.
function untilBack(
  dead: GameState,
  input: InputState = NO_INPUT,
  each: (s: GameState) => GameState = (s) => s,
): Return | undefined {
  let state = dead;
  const out = [dead];
  for (let ticks = 1; ticks <= SHORT; ticks++) {
    state = each(step(state, input));
    if (state.respawn === 0) return { back: state, ticks, out };
    out.push(state);
  }
  return undefined;
}

// An open field the size of the maze (2.10), larger than any shot flies in these tests, with
// the Vermazer in its middle.
const field = grid(BLOCKS_X * BLOCK_W, BLOCKS_Y * BLOCK_H);
const P = { x: 150, y: 150 };

// ===========================================================================================

describe("2.2 Vermazer: a new game starts with the Vermazer in play and lives left", () => {
  it.each(["A1", "M5", "Z9", "C3", "W7", "B8"])("at %s", (skill) => {
    for (const seed of [0, 1, 42]) {
      const game = createGame(seed, skill);
      expect(Number.isInteger(game.lives)).toBe(true);
      expect(game.lives).toBeGreaterThan(0);
      expect(game.respawn).toBe(0);
    }
  });

  it("is the same for the same seed and keeps the game plain data", () => {
    const game = createGame(5, "B4");
    expect(createGame(5, "B4")).toEqual(game);
    expect(structuredClone(game)).toEqual(game);
  });
});

describe("2.2 Vermazer / 2.4 Mazerats: instant death on being hit by a Mazerat's shot (2.5, 2.10)", () => {
  // Each shot starts 12 cells back along its line from the Vermazer's middle, so whichever of
  // the 8 directions it flies in, its 10th move takes it into the footprint: on tick 16 (2.5).
  it.each(EIGHT)(
    "a shot flying %s kills the Vermazer on the tick it enters the footprint, and is gone",
    (_name, d) => {
      const start = { x: P.x + 1 - 12 * d[0], y: P.y + 1 - 12 * d[1] };
      let state = arena({
        maze: field,
        vermazer: P,
        mazeratShots: [shot(start, d)],
      });
      const lives = state.lives;
      expect(tickOfStep(10)).toBe(16);
      for (let tick = 1; tick < tickOfStep(10); tick++) {
        state = step(state, NO_INPUT);
        expect(state.lives, `tick ${tick}`).toBe(lives);
        expect(state.respawn, `tick ${tick}`).toBe(0);
        expect(state.mazeratShots, `tick ${tick}`).toHaveLength(1);
      }
      state = step(state, NO_INPUT);
      expect(state.lives).toBe(lives - 1);
      expect(state.respawn).toBeGreaterThan(0);
      expect(state.mazeratShots).toEqual([]);
    },
  );

  it("is killed by a shot that a Mazerat fires at it, when the shot arrives", () => {
    // The Mazerat keeps going right, 7 columns from the Vermazer and one row off: the Vermazer is to
    // its right (2.4), D = 8 and s = 1 at letter A, and it fires. Its shot appears 3 cells left
    // of the Vermazer, moves on the next tick and enters the footprint with its second step,
    // two ticks later (2.5, WP 16c).
    let state = arena({
      maze: field,
      vermazer: P,
      mazerats: [mazerat({ x: P.x - 8, y: P.y + 1 }, RIGHT)],
      rng: rngIn(KEEPS, SURE),
    });
    const lives = state.lives;
    state = step(state, NO_INPUT);
    expect(state.mazeratShots.map(bare)).toEqual([
      shot({ x: P.x - 3, y: P.y + 1 }, RIGHT),
    ]);
    state = step(state, NO_INPUT);
    expect(state.lives).toBe(lives);
    state = step(state, NO_INPUT);
    expect(state.lives).toBe(lives);
    expect(state.mazeratShots.map(bare)).toEqual([
      shot({ x: P.x - 2, y: P.y + 1 }, RIGHT),
    ]);
    state = step(state, NO_INPUT);
    expect(state.lives).toBe(lives - 1);
    expect(state.respawn).toBeGreaterThan(0);
    expect(state.mazeratShots).toEqual([]);
  });

  it("is killed on the next tick by a shot fired onto it", () => {
    // The Mazerat steps to 5 columns left of the Vermazer and fires; its shot appears on the
    // Vermazer's left column. Shots move and hit first in a tick, so it hits on the next tick.
    let state = arena({
      maze: field,
      vermazer: P,
      mazerats: [mazerat({ x: P.x - 6, y: P.y + 1 }, RIGHT)],
      rng: rngIn(KEEPS, SURE),
    });
    const lives = state.lives;
    state = step(state, NO_INPUT);
    expect(state.mazeratShots.map(bare)).toEqual([
      shot({ x: P.x - 1, y: P.y + 1 }, RIGHT),
    ]);
    expect(state.lives).toBe(lives);
    expect(state.respawn).toBe(0);
    state = step(state, NO_INPUT);
    expect(state.lives).toBe(lives - 1);
    expect(state.respawn).toBeGreaterThan(0);
    expect(state.mazeratShots).toEqual([]);
  });

  it("does not move on the tick a shot hits it, nor while it is out of play", () => {
    // Holding right all along; the shot enters its footprint on its first move, before the
    // Vermazer moves (4.3).
    let state = arena({
      maze: field,
      vermazer: P,
      mazeratShots: [shot({ x: P.x - SHOT, y: P.y + 1 }, RIGHT)],
    });
    const lives = state.lives;
    const right = hold(0, 0, 1, 0);
    state = step(state, right);
    expect(state.lives).toBe(lives - 1);
    expect(state.respawn).toBeGreaterThan(0);
    expect(where(state.vermazer)).toEqual(P);
    for (let tick = 2; tick <= SHORT && state.respawn > 0; tick++) {
      state = step(state, right);
      if (state.respawn > 0) {
        expect(where(state.vermazer), `tick ${tick}`).toEqual(P);
      }
    }
  });

  it.each([
    ["right, over the Vermazer's top row", { x: P.x - 12, y: P.y - 1 }, RIGHT],
    [
      "right, over its bottom row",
      { x: P.x - 12, y: P.y + VERMAZER - 1 },
      RIGHT,
    ],
    ["down, over its left column", { x: P.x - 1, y: P.y - 12 }, DOWN],
    ["up, over its right column", { x: P.x + VERMAZER - 1, y: P.y + 15 }, UP],
    [
      "down-right, over its top-left cell",
      { x: P.x - 11, y: P.y - 11 },
      DOWN_RIGHT,
    ],
  ] as const)(
    "is killed by a shot flying %s, sharing only one row, column or cell with the footprint",
    (_name, start, d) => {
      const state = arena({
        maze: field,
        vermazer: P,
        mazeratShots: [shot(start, d)],
      });
      const death = untilDeath(state, 20);
      expect(death).toBeDefined();
      expect(death?.dead.lives).toBe(state.lives - 1);
      expect(death?.dead.mazeratShots).toEqual([]);
    },
  );

  it.each([
    ["right, just above the Vermazer", { x: P.x - 12, y: P.y - SHOT }, RIGHT],
    ["right, just below it", { x: P.x - 12, y: P.y + VERMAZER }, RIGHT],
    ["down, just left of it", { x: P.x - SHOT, y: P.y - 12 }, DOWN],
    ["up, just right of it", { x: P.x + VERMAZER, y: P.y + 15 }, UP],
    [
      "down-right, past its top-right corner",
      { x: P.x - 6, y: P.y - 12 },
      DOWN_RIGHT,
    ],
  ] as const)(
    "is not hurt by a shot flying %s, next to the footprint but never on it",
    (_name, start, d) => {
      let state = arena({
        maze: field,
        vermazer: P,
        mazeratShots: [shot(start, d)],
      });
      const lives = state.lives;
      for (let tick = 1; tick <= 30; tick++) {
        state = step(state, NO_INPUT);
        expect(state.lives, `tick ${tick}`).toBe(lives);
        expect(state.respawn, `tick ${tick}`).toBe(0);
      }
      // The shot flew on past the Vermazer: 18 steps in 30 ticks (2.5, WP 16c).
      expect(state.mazeratShots).toHaveLength(1);
      expect(where(state.mazeratShots[0])).toEqual({
        x: start.x + stepsBy(30) * d[0],
        y: start.y + stepsBy(30) * d[1],
      });
    },
  );

  it("is not hurt by a shot that a wall stops before it", () => {
    // A wall column 4 cells left of the Vermazer, between it and the shot.
    const walled = grid(field.width, field.height, ({ x }) => x === P.x - 4);
    let state = arena({
      maze: walled,
      vermazer: P,
      mazeratShots: [shot({ x: P.x - 20, y: P.y + 1 }, RIGHT)],
    });
    const lives = state.lives;
    for (let tick = 1; tick <= 40; tick++) {
      state = step(state, NO_INPUT);
      expect(state.lives, `tick ${tick}`).toBe(lives);
      expect(state.respawn, `tick ${tick}`).toBe(0);
    }
    expect(state.mazeratShots).toEqual([]);
  });

  it("is not hurt by its own straight shot, even when it comes round the maze to it", () => {
    // A lane 64 cells round: the shot fired right comes round to the Vermazer's left side, 58
    // steps on, on tick 97 (2.5, WP 16c).
    const lane = grid(64, 8);
    const at = { x: 10, y: 2 };
    let state = arena({ maze: lane, vermazer: at });
    const lives = state.lives;
    let cameRound = false;
    for (let tick = 1; tick <= 120; tick++) {
      state = step(state, tick === 1 ? hold(1, 0) : NO_INPUT);
      expect(state.lives, `tick ${tick}`).toBe(lives);
      expect(state.respawn, `tick ${tick}`).toBe(0);
      if (state.shots.some((s) => s.x === at.x - SHOT)) cameRound = true;
    }
    // Guard: the shot came round to just left of the Vermazer.
    expect(cameRound).toBe(true);
  });
});

describe("2.2 Vermazer / 2.10 Sizes: instant death on touching a Mazerat", () => {
  it("is killed by a Mazerat that steps onto it", () => {
    // Right next to the Vermazer, the Mazerat keeps going right, onto the Vermazer's left column.
    const state = arena({
      maze: field,
      vermazer: P,
      mazerats: [mazerat({ x: P.x - MAZERAT_W, y: P.y + 1 }, RIGHT)],
      rng: rngIn(KEEPS, HOLDS),
    });
    const after = step(state, NO_INPUT);
    expect(where(after.mazerats[0])).toEqual({
      x: P.x - MAZERAT_W + 1,
      y: P.y + 1,
    });
    expect(after.lives).toBe(state.lives - 1);
    expect(after.respawn).toBeGreaterThan(0);
  });

  it("is killed by a Mazerat that shares only one cell with it", () => {
    // The Mazerat covers the Vermazer's bottom-left cell, and still does after a step right.
    const state = arena({
      maze: field,
      vermazer: P,
      mazerats: [
        mazerat({ x: P.x - MAZERAT_W + 1, y: P.y + VERMAZER - 1 }, RIGHT),
      ],
      rng: rngIn(KEEPS),
    });
    const after = step(state, NO_INPUT);
    expect(after.lives).toBe(state.lives - 1);
    expect(after.respawn).toBeGreaterThan(0);
  });

  it("is killed when it steps onto a Mazerat that stands still", () => {
    // The Mazerat steps down on the first tick and then waits 10 ticks (2.4). The Vermazer, moving
    // right one cell every 3 ticks, is next to it after its third step (tick 7) and on it after
    // its fourth (tick 10).
    let state = arena({
      maze: field,
      vermazer: P,
      mazerats: [mazerat({ x: P.x + VERMAZER + 3, y: P.y + 1 }, DOWN)],
      rng: rngIn(KEEPS),
    });
    const lives = state.lives;
    const right = hold(0, 0, 1, 0);
    for (let tick = 1; tick < 10; tick++) {
      state = step(state, right);
      expect(state.lives, `tick ${tick}`).toBe(lives);
      expect(state.respawn, `tick ${tick}`).toBe(0);
    }
    expect(where(state.vermazer)).toEqual({ x: P.x + 3, y: P.y });
    expect(where(state.mazerats[0])).toEqual({
      x: P.x + VERMAZER + 3,
      y: P.y + 2,
    });
    state = step(state, right);
    expect(state.lives).toBe(lives - 1);
    expect(state.respawn).toBeGreaterThan(0);
  });

  it("is killed by a Mazerat it steps onto, even when the Mazerat steps off it in the same tick", () => {
    // Right next to the Vermazer, the Mazerat keeps going right. The Vermazer steps right onto it,
    // then the Mazerat steps on, off the Vermazer: touching is checked after the Vermazer moves too.
    const state = arena({
      maze: field,
      vermazer: P,
      mazerats: [mazerat({ x: P.x + VERMAZER, y: P.y + 1 }, RIGHT)],
      rng: rngIn(KEEPS),
    });
    const after = step(state, hold(0, 0, 1, 0));
    expect(where(after.mazerats[0])).toEqual({
      x: P.x + VERMAZER + 1,
      y: P.y + 1,
    });
    expect(
      overlaps(
        field,
        mazeratBox(after.mazerats[0]),
        vermazerBox({ x: P.x + 1, y: P.y }),
      ),
    ).toBe(false);
    expect(after.lives).toBe(state.lives - 1);
    expect(after.respawn).toBeGreaterThan(0);
  });

  // Mazerats right next to the Vermazer on each side and at each corner, going away from it.
  it.each([
    ["left", { x: P.x - MAZERAT_W, y: P.y + 1 }, LEFT],
    ["right", { x: P.x + VERMAZER, y: P.y + 1 }, RIGHT],
    ["above", { x: P.x, y: P.y - MAZERAT_H }, UP],
    ["below", { x: P.x, y: P.y + VERMAZER }, DOWN],
    ["up-left", { x: P.x - MAZERAT_W, y: P.y - MAZERAT_H }, UP_LEFT],
    ["up-right", { x: P.x + VERMAZER, y: P.y - MAZERAT_H }, UP_RIGHT],
    ["down-left", { x: P.x - MAZERAT_W, y: P.y + VERMAZER }, DOWN_LEFT],
    ["down-right", { x: P.x + VERMAZER, y: P.y + VERMAZER }, DOWN_RIGHT],
  ] as const)("is not touched by a Mazerat next to it, %s", (_name, at, d) => {
    let state = arena({
      maze: field,
      vermazer: P,
      mazerats: [mazerat(at, d)],
      rng: rngIn(KEEPS),
    });
    expect(overlaps(field, mazeratBox(at), vermazerBox(P))).toBe(false);
    const lives = state.lives;
    for (let tick = 1; tick <= 9; tick++) {
      state = step(state, NO_INPUT);
      expect(state.lives, `tick ${tick}`).toBe(lives);
      expect(state.respawn, `tick ${tick}`).toBe(0);
    }
    // Guard: the Mazerat stepped away.
    expect(where(state.mazerats[0])).toEqual({
      x: at.x + d[0],
      y: at.y + d[1],
    });
  });
});

describe("2.2 Vermazer: each death costs exactly one life", () => {
  it("loses one life to two shots that hit on the same tick", () => {
    const state = arena({
      maze: field,
      vermazer: P,
      mazeratShots: [
        shot({ x: P.x - 11, y: P.y + 1 }, RIGHT),
        shot({ x: P.x + 13, y: P.y + 1 }, LEFT),
      ],
    });
    // Each enters the footprint with its 10th step, on tick 16 (2.5, WP 16c).
    const death = untilDeath(state, 20);
    expect(death?.tick).toBe(tickOfStep(10));
    expect(death?.dead.lives).toBe(state.lives - 1);
    expect(death?.dead.respawn).toBeGreaterThan(0);
  });

  it("loses one life to a shot and a Mazerat that reach it on the same tick", () => {
    // The shot enters the footprint on its first move; the Mazerat steps up onto the Vermazer and
    // holds its fire.
    const state = arena({
      maze: field,
      vermazer: P,
      mazerats: [mazerat({ x: P.x, y: P.y + VERMAZER }, UP)],
      mazeratShots: [shot({ x: P.x - SHOT, y: P.y + 1 }, RIGHT)],
      rng: rngIn(KEEPS, HOLDS),
    });
    const after = step(state, NO_INPUT);
    expect(overlaps(field, mazeratBox(after.mazerats[0]), vermazerBox(P))).toBe(
      true,
    );
    expect(after.lives).toBe(state.lives - 1);
    expect(after.respawn).toBeGreaterThan(0);
  });

  it("is not hurt again while it is out of play", () => {
    // A Mazerat on the footprint's top two rows, which stays on that place for 10 ticks, and
    // shots arriving on its bottom two rows one after another.
    const state = arena({
      maze: field,
      vermazer: P,
      mazerats: [mazerat(P, RIGHT)],
      mazeratShots: [2, 4, 6, 8, 10, 12].map((k) =>
        shot({ x: P.x - k, y: P.y + 2 }, RIGHT),
      ),
      rng: rngIn(KEEPS),
    });
    const after = step(state, NO_INPUT);
    expect(after.lives).toBe(state.lives - 1);
    const back = untilBack(after);
    expect(back).toBeDefined();
    for (const [i, s] of (back?.out ?? []).entries()) {
      expect(s.lives, `tick ${i + 1}`).toBe(state.lives - 1);
    }
  });

  it("loses one more life when it dies again after coming back", () => {
    const game = quietGame(3);
    const first = untilDeath(
      { ...game, mazeratShots: [shotFromLeft(game.vermazer)] },
      5,
    );
    expect(first?.dead.lives).toBe(game.lives - 1);
    const back = untilBack(first?.dead ?? game);
    expect(back).toBeDefined();
    if (back === undefined) return;
    expect(back.back.lives).toBe(game.lives - 1);
    const again = untilDeath(
      { ...back.back, mazeratShots: [shotFromLeft(back.back.vermazer)] },
      5,
    );
    expect(again?.dead.lives).toBe(game.lives - 2);
    expect(again?.dead.respawn).toBeGreaterThan(0);
  });

  it("never has fewer than 0 lives", () => {
    // The last life is lost; then a shot is fired at the Vermazer whenever it is in play.
    let state: GameState = { ...quietGame(4), lives: 1 };
    state = { ...state, mazeratShots: [shotFromLeft(state.vermazer)] };
    let died = false;
    for (let tick = 1; tick <= 3 * SHORT; tick++) {
      state = step(state, NO_INPUT);
      expect(Number.isInteger(state.lives), `tick ${tick}`).toBe(true);
      expect(state.lives, `tick ${tick}`).toBeGreaterThanOrEqual(0);
      if (state.lives === 0) died = true;
      if (state.respawn === 0 && state.mazeratShots.length === 0) {
        state = { ...state, mazeratShots: [shotFromLeft(state.vermazer)] };
      }
    }
    expect(died).toBe(true);
  });
});

describe("2.2 Vermazer / 2.10 Sizes: comes back at a safe spot after a short delay", () => {
  it("is out of play from the tick it dies, and back in play within ten seconds", () => {
    const game = quietGame(1);
    const death = untilDeath(
      { ...game, mazeratShots: [shotFromLeft(game.vermazer)] },
      5,
    );
    expect(death?.tick).toBe(3);
    if (death === undefined) return;
    expect(death.dead.respawn).toBeGreaterThan(0);
    const back = untilBack(death.dead);
    expect(back, "not back in play within ten seconds").toBeDefined();
    if (back === undefined) return;
    expect(back.ticks).toBeGreaterThanOrEqual(1);
    expect(back.ticks).toBeLessThanOrEqual(SHORT);
    for (const s of back.out) {
      expect(Number.isInteger(s.respawn)).toBe(true);
      expect(s.respawn).toBeGreaterThan(0);
    }
    // It comes back with the life it had left, in play.
    expect(back.back.lives).toBe(game.lives - 1);
    expect(back.back.respawn).toBe(0);
  });

  it.each([1, 2, 3, 42])(
    "comes back at the start position of the block farthest from where it died (seed %d)",
    (seed) => {
      // It walks 3 cells right first, so that it dies away from its block's start position.
      // The farthest block is 8 columns and 10 rows away, half the maze round both ways.
      let state: GameState = quietGame(seed);
      const start = where(state.vermazer);
      for (let tick = 0; tick < 9; tick++)
        state = step(state, hold(0, 0, 1, 0));
      expect(where(state.vermazer)).toEqual({ x: start.x + 3, y: start.y });
      const death = untilDeath(
        { ...state, mazeratShots: [shotFromLeft(state.vermazer)] },
        5,
      );
      expect(death).toBeDefined();
      if (death === undefined) return;
      const back = untilBack(death.dead);
      expect(back).toBeDefined();
      if (back === undefined) return;
      const p = where(back.back.vermazer);
      expect(p).toEqual(blockStart(state.maze, start, 8, 10));
      expect(clear(back.back.maze, vermazerBox(p))).toBe(true);
    },
  );

  it("comes back farthest from the block where it died, wherever that is", () => {
    // Killed on the start position of the block 3 columns right of and 5 rows below the start.
    const game = quietGame(5);
    const start = where(game.vermazer);
    const there = blockStart(game.maze, start, 3, 5);
    const death = untilDeath(
      {
        ...game,
        vermazer: { ...game.vermazer, ...there },
        mazeratShots: [shotFromLeft(there)],
      },
      5,
    );
    expect(death).toBeDefined();
    if (death === undefined) return;
    const back = untilBack(death.dead);
    expect(back).toBeDefined();
    expect(where(back?.back.vermazer ?? there)).toEqual(
      blockStart(game.maze, start, 3 + 8, 5 + 10),
    );
  });

  // From the start block, the farthest block is (8, 10) in columns and rows counted from it.
  // Next, 17 blocks away, come (8, 9), (7, 10), (9, 10) and (8, 11), in that order: by row,
  // then column. The Vermazer dies at once on 10 Mazerats that stand on its start position; with
  // as many enemies as A1 allows, no nest spawns (2.3). The Mazerats and Mazerat shots are put back
  // where they were, and new shots removed, after every tick.
  it.each<[string, string, number[][], number[][], number[][]]>([
    ["nothing else", "8,10", [], [], []],
    ["a nest in the farthest block", "8,9", [[8, 10]], [], []],
    ["a Mazerat two rows above the farthest block", "8,10", [], [[8, 8]], []],
    ["a Mazerat in a block next to the farthest", "8,9", [], [[9, 11]], []],
    [
      "a Mazerat shot in a block next to the farthest",
      "8,9",
      [],
      [],
      [[8, 11]],
    ],
    [
      "a nest in the farthest block and a Mazerat next to the next one",
      "7,10",
      [[8, 10]],
      [[8, 8]],
      [],
    ],
  ])(
    "with %s, it comes back in block %s",
    (_name, want, nestBlocks, mazeratBlocks, shotBlocks) => {
      const game = quietGame(1);
      const { maze } = game;
      const start = where(game.vermazer);
      const at = ([bx, by]: number[]): Point => blockStart(maze, start, bx, by);
      const mazerats = [
        ...Array.from({ length: 10 }, () => mazerat(start, UP)),
        ...mazeratBlocks.map((b) => mazerat(at(b), UP)),
      ];
      const shots = shotBlocks.map((b) => {
        const p = at(b);
        return shot({ x: p.x + 1, y: p.y + 1 }, RIGHT);
      });
      const reset = (s: GameState): GameState => ({
        ...s,
        mazerats,
        mazeratShots: shots,
      });
      const nests = nestBlocks.map((b) => nestAt(at(b)));
      const dead = step(reset({ ...game, nests }), NO_INPUT);
      expect(dead.lives).toBe(game.lives - 1);
      const back = untilBack(reset(dead), NO_INPUT, reset);
      expect(back).toBeDefined();
      expect(back?.back.nests).toHaveLength(nests.length);
      expect(blockOf(maze, start, back?.back.vermazer ?? start)).toBe(want);
    },
  );

  it("fires no shot while out of play, even with a fire key held, and fires again once back", () => {
    // Holding fire right all along: it fires on tick 1 and would again on tick 14. The shot
    // from the left kills it on tick 3 (2.5, WP 16c).
    const game = quietGame(2);
    const fire = hold(1, 0);
    let state: GameState = {
      ...game,
      mazeratShots: [shotFromLeft(game.vermazer)],
    };
    let before = state;
    state = step(state, fire);
    expect(newShots(before, state)).toHaveLength(1);
    before = state;
    state = step(state, fire);
    expect(state.lives).toBe(game.lives);
    expect(newShots(before, state)).toEqual([]);
    before = state;
    state = step(state, fire);
    expect(state.lives).toBe(game.lives - 1);
    expect(newShots(before, state)).toEqual([]);
    let ticks = 0;
    while (state.respawn > 0 && ticks < SHORT) {
      before = state;
      state = step(state, fire);
      ticks++;
      if (state.respawn > 0) {
        expect(newShots(before, state), `tick ${ticks} out of play`).toEqual(
          [],
        );
      }
    }
    expect(state.respawn).toBe(0);
    // Back in play, the held key fires again within one reload.
    let fired = newShots(before, state).length > 0;
    for (let t = 0; t <= FIRE_TICKS && !fired; t++) {
      before = state;
      state = step(state, fire);
      fired = newShots(before, state).length > 0;
    }
    expect(fired).toBe(true);
  });

  it("comes back where nothing is near, with Mazerats on the start position of nearly every block", () => {
    // A Mazerat on the place the Vermazer would start from in every block except a group of
    // 3 x 3 blocks half the maze away. The Mazerats are put back there, and their shots
    // removed, after every tick. The Vermazer starts on one of them, which kills it at once.
    const game = quietGame(1);
    const { maze } = game;
    const start = where(game.vermazer);
    const blockers: Mazerat[] = [];
    for (let by = 0; by < maze.height / BLOCK_H; by++) {
      for (let bx = 0; bx < maze.width / BLOCK_W; bx++) {
        if (Math.abs(bx - 8) <= 1 && Math.abs(by - 10) <= 1) continue;
        const p = {
          x: mod(start.x + bx * BLOCK_W, maze.width),
          y: mod(start.y + by * BLOCK_H, maze.height),
        };
        expect(clear(maze, mazeratBox(p))).toBe(true);
        blockers.push(mazerat(p, UP));
      }
    }
    expect(blockers).toHaveLength(16 * 20 - 9);
    const reset = (s: GameState): GameState => ({
      ...s,
      mazerats: blockers,
      mazeratShots: [],
    });
    const state = reset(game);
    const dead = step(state, NO_INPUT);
    expect(dead.lives).toBe(game.lives - 1);
    expect(dead.respawn).toBeGreaterThan(0);

    const back = untilBack(reset(dead), NO_INPUT, (s) => {
      // Checked before the Mazerats are put back: as the tick left them.
      if (s.respawn === 0) {
        const p = vermazerBox(s.vermazer);
        expect(clear(maze, p)).toBe(true);
        for (const b of s.mazerats) {
          expect(
            overlaps(maze, mazeratBox(b), p),
            `Mazerat at ${b.x},${b.y}`,
          ).toBe(false);
        }
        for (const b of s.mazeratShots) {
          expect(overlaps(maze, shotBox(b), p), `shot at ${b.x},${b.y}`).toBe(
            false,
          );
        }
      }
      return reset(s);
    });
    expect(back).toBeDefined();
    if (back === undefined) return;
    // The middle block of the group is the only safe one, and the farthest too.
    expect(where(back.back.vermazer)).toEqual(blockStart(maze, start, 8, 10));
    expect(back.back.lives).toBe(game.lives - 1);
    // It is not killed on the next tick either.
    const next = step(back.back, NO_INPUT);
    expect(next.lives).toBe(game.lives - 1);
    expect(next.respawn).toBe(0);
  }, 120_000);

  it("stays out of play while no block is safe, and comes back on the next tick once one is", () => {
    // A Mazerat on the start position of every block, put back after every tick; the Vermazer
    // starts on one of them. Long after any short delay, the Mazerats are taken away.
    const game = quietGame(1);
    const { maze } = game;
    const start = where(game.vermazer);
    const blockers: Mazerat[] = [];
    for (let by = 0; by < BLOCKS_Y; by++) {
      for (let bx = 0; bx < BLOCKS_X; bx++) {
        blockers.push(mazerat(blockStart(maze, start, bx, by), UP));
      }
    }
    const reset = (s: GameState): GameState => ({
      ...s,
      mazerats: blockers,
      mazeratShots: [],
    });
    let state = reset(step(reset(game), NO_INPUT));
    expect(state.lives).toBe(game.lives - 1);
    for (let tick = 2; tick <= SHORT + 60; tick++) {
      state = step(state, NO_INPUT);
      expect(state.respawn, `tick ${tick}`).toBeGreaterThan(0);
      state = reset(state);
    }
    state = step({ ...state, mazerats: [], mazeratShots: [] }, NO_INPUT);
    expect(state.respawn).toBe(0);
    expect(where(state.vermazer)).toEqual(blockStart(maze, start, 8, 10));
    expect(state.lives).toBe(game.lives - 1);
  }, 120_000);
});
