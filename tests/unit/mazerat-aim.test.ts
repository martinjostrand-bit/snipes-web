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

// Spec 2.4 (v0.25) and 9.1 WP 16c: Mazerats aim and wait as in the original.
//
// - Firing: after each step, from its new position, a Mazerat finds its firing direction F from
//   P, the direction to the Vermazer, and d, its own direction, with X = floor(|dx| / 2) and
//   Y = floor(|dy| / 2):
//   1. If P = d: F = d when d is straight, or when d is diagonal and |(|dx| - |dy|)| < 4; else
//      there is no F. Rules 2 and 3 apply only when P != d.
//   2. If P != d and Y <= 2: F is right when P and d are both among up-right, right and
//      down-right, and left when both are among up-left, left and down-left.
//   3. If P != d, rule 2 gave no F and X <= 2: F is up when P and d are both among up-left,
//      up and up-right, and down when both are among down-left, down and down-right.
//   With no F it draws nothing. With F, if s = floor(D / 2^(accuracy + 1)) <= 10, it draws
//   the fire chance, 1 / 2^(s + 1), once; on success its shot appears just outside its
//   footprint in direction F, and its own direction does not change.
// - With all 8 directions blocked, a Mazerat stays put with the direction it started trying
//   from and waits 10 ticks; so does a ghost (tests/unit/ghosts.test.ts).
// - A Mazerat waits 13 ticks after a diagonal step taken on the keep chance (sub-step 1), and 10
//   after any other step, a diagonal one in sub-step 2 included.
//
// As in tests/unit/mazerats.test.ts: `state.mazerats` holds the Mazerats with their position, their
// direction (`dx`, `dy`) and turning sense `turn`; anything else a Mazerat holds is copied from a
// Mazerat that has just appeared, so a copy takes its first step on the next tick. Each random
// draw is one `nextFloat` from `state.rng`; the tests choose a PRNG state whose next values
// are what a case needs, and count the draws a tick used. A shot is compared by its position
// and direction only. Every case is at letter A (accuracy 2: s = floor(D / 8)).

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Mazerat = GameState["mazerats"][number];
type Shot = GameState["mazeratShots"][number];
type Turn = Mazerat["turn"];

const SHOT = 2; // a shot's footprint is SHOT x SHOT cells (2.10)
const MAZERAT_W = 4; // a Mazerat's footprint is MAZERAT_W x MAZERAT_H cells (2.10)
const MAZERAT_H = 2;
const KEEP = 3 / 4; // the keep chance (2.4)
const RANDOM_TURN = 1 / 4; // the random-turn chance (2.4)
const PATIENCE = 10 * 60 * 60; // ten minutes of ticks, the longest a test waits for a spawn

const UP: Dir = [0, -1];
const UP_RIGHT: Dir = [1, -1];
const RIGHT: Dir = [1, 0];
const DOWN_RIGHT: Dir = [1, 1];
const DOWN: Dir = [0, 1];
const DOWN_LEFT: Dir = [-1, 1];
const LEFT: Dir = [-1, 0];
const UP_LEFT: Dir = [-1, -1];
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

// Spec 2.4: the three directions on each side.
const RIGHT_THREE = [UP_RIGHT, RIGHT, DOWN_RIGHT];
const LEFT_THREE = [UP_LEFT, LEFT, DOWN_LEFT];
const TOP_THREE = [UP_LEFT, UP, UP_RIGHT];
const BOTTOM_THREE = [DOWN_LEFT, DOWN, DOWN_RIGHT];

// Each direction with its name, for it.each.
function named(dirs: readonly Dir[]): (readonly [string, Dir])[] {
  return dirs.map((d) => [name(d), d] as const);
}

const STRAIGHTS = named(CLOCKWISE.filter(([dx, dy]) => dx === 0 || dy === 0));
const DIAGONALS = named(CLOCKWISE.filter(([dx, dy]) => dx !== 0 && dy !== 0));

function same(a: Dir, b: Dir): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function name(d: Dir): string {
  return NAMES[CLOCKWISE.findIndex((c) => same(c, d))];
}

function dirOf(s: { readonly dx: number; readonly dy: number }): Dir {
  return [(s.dx + 0) as Axis, (s.dy + 0) as Axis];
}

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

function plus(p: Point, [dx, dy]: Dir, k = 1): Point {
  return { x: p.x + k * dx, y: p.y + k * dy };
}

function where(p: Point): Point {
  return { x: p.x, y: p.y };
}

function bare(s: Shot): Shot {
  return { x: s.x, y: s.y, dx: s.dx, dy: s.dy };
}

// Spec 2.4: where a Mazerat at p firing F puts its shot: just outside its footprint, over its
// middle two columns straight up or down, over its two rows straight left or right, touching
// the matching corner diagonally.
function shotFrom(p: Point, [dx, dy]: Dir): Shot {
  return {
    x: dx < 0 ? p.x - SHOT : dx > 0 ? p.x + MAZERAT_W : p.x + 1,
    y: dy < 0 ? p.y - SHOT : dy > 0 ? p.y + MAZERAT_H : p.y,
    dx,
    dy,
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

const KEEPS = [0, KEEP] as const; // the keep chance succeeds
const LEAVES = [KEEP, 1] as const; // it fails
const RANDOMLY = [0, RANDOM_TURN] as const; // the random-turn chance succeeds
const TOWARD = [RANDOM_TURN, 1] as const; // it fails: the direction to the Vermazer
const SURE = [0, 1 / 4096] as const; // below every fire chance 2.4 can give

// --- Games ---------------------------------------------------------------------------------

let template: Mazerat | undefined;

// A Mazerat that has just appeared, spawned by a lone nest in an open room.
function newMazerat(): Mazerat {
  if (template !== undefined) return template;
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
  template = state.mazerats[0];
  return template;
}

// A Mazerat at `p` going d, that takes its first step on the next tick.
function mazerat(p: Point, d: Dir, turn: Turn = 1): Mazerat {
  return { ...newMazerat(), x: p.x, y: p.y, dx: d[0], dy: d[1], turn };
}

const field = grid(320, 320);
// The Mazerat starts at S; kept on course, it ends its step at S + d.
const S = { x: 150, y: 150 };

// A game at A1 in `maze` with the Vermazer at `vermazer` and only the given Mazerats.
function arena(
  maze: Grid,
  vermazer: Point,
  mazerats: readonly Mazerat[],
  rng: Rng,
): GameState {
  const game = createGame(1, "A1");
  return {
    ...game,
    maze,
    vermazer: { ...game.vermazer, x: vermazer.x, y: vermazer.y },
    nests: [],
    mazerats,
    ghosts: [],
    shots: [],
    mazeratShots: [],
    rng,
  };
}

interface Aim {
  /** Where the Mazerat is after its step, and its direction. */
  readonly at: Point;
  readonly dir: Dir;
  /** The shots after the tick, by position and direction. */
  readonly shots: Shot[];
  /** The draws the tick used. */
  readonly draws: number;
}

// The Mazerat at S going d keeps on course one cell (the keep chance, 2.4) with the Vermazer at
// (dx, dy) from where the Mazerat ends its step; `fire` is the range of the next draw, the fire
// chance if there is one.
function aim(
  d: Dir,
  dx: number,
  dy: number,
  fire: readonly [number, number] = SURE,
): Aim {
  const end = plus(S, d);
  const rng = rngIn(KEEPS, fire);
  const after = step(
    arena(field, { x: end.x + dx, y: end.y + dy }, [mazerat(S, d)], rng),
    NO_INPUT,
  );
  const s = after.mazerats[0];
  return {
    at: where(s),
    dir: dirOf(s),
    shots: after.mazeratShots.map(bare),
    draws: drawsUsed(rng, after.rng),
  };
}

// Checks that the Mazerat went d and fired one shot in direction F, drawing twice.
function expectFires(a: Aim, d: Dir, F: Dir, what: string): void {
  const end = plus(S, d);
  expect(a.at, what).toEqual(end);
  expect(name(a.dir), `${what}: its direction`).toBe(name(d));
  expect(a.shots, what).toEqual([shotFrom(end, F)]);
  expect(a.draws, `${what}: the keep chance and the fire chance`).toBe(2);
}

// Checks that the Mazerat went d and had no F: no shot and no fire-chance draw.
function expectNoF(a: Aim, d: Dir, what: string): void {
  expect(a.at, what).toEqual(plus(S, d));
  expect(name(a.dir), `${what}: its direction`).toBe(name(d));
  expect(a.shots, what).toEqual([]);
  expect(a.draws, `${what}: only the keep chance`).toBe(1);
}

// Where to put the Vermazer, from the Mazerat's end, so that P is p and the distances are those
// given: `along` on the axes P points along, `aside` on an axis P does not point along. For a
// straight P the other axis is 0 (|dx| or |dy| below 2).
function offset(p: Dir, along: number, aside = 0): Point {
  return {
    x: p[0] !== 0 ? p[0] * along : aside,
    y: p[1] !== 0 ? p[1] * along : aside,
  };
}

// ===========================================================================================

describe("2.4 Mazerats: Firing rule 1, P = d", () => {
  it.each(STRAIGHTS)(
    "going straight %s at a Vermazer straight ahead, it fires along d",
    (_name, dir) => {
      const o = offset(dir, 20);
      expectFires(aim(dir, o.x, o.y), dir, dir, name(dir));
    },
  );

  it.each(DIAGONALS)(
    "going diagonally %s at a Vermazer on the diagonal or within 3 of it, it fires along d",
    (_name, dir) => {
      for (const [ax, ay] of [
        [12, 12],
        [12, 9],
        [9, 12],
      ]) {
        expectFires(
          aim(dir, dir[0] * ax, dir[1] * ay),
          dir,
          dir,
          `${name(dir)}, |dx| ${ax}, |dy| ${ay}`,
        );
      }
    },
  );

  it.each(DIAGONALS)(
    "going diagonally %s with |(|dx| - |dy|)| of 4 or more, there is no F, and rules 2 and 3 are not used",
    (_name, dir) => {
      // |dy| = 4, so Y = 2 and rule 2 would give F; |dx| = 4, so X = 2 and rule 3 would.
      for (const [ax, ay] of [
        [8, 4],
        [10, 4],
        [4, 8],
        [4, 10],
        [20, 2],
        [2, 20],
      ]) {
        expectNoF(
          aim(dir, dir[0] * ax, dir[1] * ay),
          dir,
          `${name(dir)}, |dx| ${ax}, |dy| ${ay}`,
        );
      }
    },
  );
});

// The 6 pairs of different P and d among three directions.
function pairs(three: readonly Dir[]): [P: Dir, d: Dir][] {
  return three.flatMap((p) =>
    three.filter((d) => !same(p, d)).map((d) => [p, d] as [Dir, Dir]),
  );
}

describe("2.4 Mazerats: Firing rule 2, sideways at a Vermazer nearly on its row", () => {
  for (const [side, three, F] of [
    ["right", RIGHT_THREE, RIGHT],
    ["left", LEFT_THREE, LEFT],
  ] as const) {
    it.each(pairs(three).map(([p, d]) => [name(p), name(d), p, d] as const))(
      `P %s and d %s give F ${side}`,
      (pName, dName, p, d) => {
        if (p[1] === 0) {
          // P straight: |dy| below 2, so Y = 0.
          for (const dy of [-1, 0, 1]) {
            expectFires(
              aim(d, p[0] * 20, dy),
              d,
              F,
              `P ${pName}, d ${dName}, dy ${dy}`,
            );
          }
        } else {
          // P diagonal: |dy| 5 is Y = 2, which fires; |dy| 6 is Y = 3, which does not.
          expectFires(
            aim(d, p[0] * 20, p[1] * 5),
            d,
            F,
            `P ${pName}, d ${dName}, |dy| 5`,
          );
          expectFires(
            aim(d, p[0] * 20, p[1] * 2),
            d,
            F,
            `P ${pName}, d ${dName}, |dy| 2`,
          );
          expectNoF(
            aim(d, p[0] * 20, p[1] * 6),
            d,
            `P ${pName}, d ${dName}, |dy| 6`,
          );
        }
      },
    );
  }
});

describe("2.4 Mazerats: Firing rule 3, up or down at a Vermazer nearly in its column", () => {
  for (const [side, three, F] of [
    ["up", TOP_THREE, UP],
    ["down", BOTTOM_THREE, DOWN],
  ] as const) {
    it.each(pairs(three).map(([p, d]) => [name(p), name(d), p, d] as const))(
      `P %s and d %s give F ${side}`,
      (pName, dName, p, d) => {
        if (p[0] === 0) {
          // P straight: |dx| below 2, so X = 0.
          for (const dx of [-1, 0, 1]) {
            expectFires(
              aim(d, dx, p[1] * 20),
              d,
              F,
              `P ${pName}, d ${dName}, dx ${dx}`,
            );
          }
        } else {
          // P diagonal: |dx| 5 is X = 2, which fires; |dx| 6 is X = 3, which does not.
          expectFires(
            aim(d, p[0] * 5, p[1] * 20),
            d,
            F,
            `P ${pName}, d ${dName}, |dx| 5`,
          );
          expectFires(
            aim(d, p[0] * 2, p[1] * 20),
            d,
            F,
            `P ${pName}, d ${dName}, |dx| 2`,
          );
          expectNoF(
            aim(d, p[0] * 6, p[1] * 20),
            d,
            `P ${pName}, d ${dName}, |dx| 6`,
          );
        }
      },
    );
  }
});

describe("2.4 Mazerats: Firing, the cases the spec names", () => {
  it("P up with d right gives no F", () => {
    for (const dx of [-1, 0, 1]) {
      expectNoF(aim(RIGHT, dx, -20), RIGHT, `dx ${dx}`);
    }
  });

  it("P up with d up-right gives F up, not right", () => {
    for (const dx of [-1, 0, 1]) {
      expectFires(aim(UP_RIGHT, dx, -20), UP_RIGHT, UP, `dx ${dx}`);
    }
    // Close by too, where Y <= 2: rule 2 does not apply, as P up is not among the right three.
    expectFires(aim(UP_RIGHT, 0, -5), UP_RIGHT, UP, "dy -5");
  });

  it("P left with d up gives no F", () => {
    for (const dy of [-1, 0, 1]) {
      expectNoF(aim(UP, -20, dy), UP, `dy ${dy}`);
    }
  });

  it("P up-right with d up-left gives F up when X <= 2 and no F when X > 2", () => {
    for (const dx of [2, 3, 4, 5]) {
      expectFires(aim(UP_LEFT, dx, -20), UP_LEFT, UP, `dx ${dx}`);
    }
    for (const dx of [6, 7, 12]) {
      expectNoF(aim(UP_LEFT, dx, -20), UP_LEFT, `dx ${dx}`);
    }
  });

  // Every pair of different P and d that are not both among the right three, the left three,
  // the top three or the bottom three. The Vermazer is 5 cells off on each axis P points along
  // (X or Y = 2) and 0 on the other, so a rule that wrongly took such a pair would fire.
  const SIDES = [RIGHT_THREE, LEFT_THREE, TOP_THREE, BOTTOM_THREE];
  const apart = CLOCKWISE.flatMap((p) =>
    CLOCKWISE.filter(
      (d) =>
        !same(p, d) &&
        !SIDES.some(
          (side) =>
            side.some((s) => same(s, p)) && side.some((s) => same(s, d)),
        ),
    ).map((d) => [name(p), name(d), p, d] as const),
  );

  it("the test's own list: 32 such pairs, 5 for each straight P and 3 for each diagonal one", () => {
    expect(apart).toHaveLength(32);
  });

  it.each(apart)(
    "P %s and d %s have no side in common: no F",
    (pName, dName, p, d) => {
      const o = offset(p, 5);
      expectNoF(aim(d, o.x, o.y), d, `P ${pName}, d ${dName}`);
    },
  );
});

describe("2.4 Mazerats: Firing, the fire-chance draw", () => {
  it("draws the fire chance once when there is an F and s <= 10, and not when s > 10", () => {
    // Rule 2: P down-right, d right, |dy| 5. At letter A s = floor(D / 8): D = 87 is s = 10,
    // D = 88 is s = 11.
    expectFires(aim(RIGHT, 82, 5), RIGHT, RIGHT, "D 87");
    expectNoF(aim(RIGHT, 83, 5), RIGHT, "D 88");
    // Rule 3: P down-left, d down, |dx| 5.
    expectFires(aim(DOWN, -5, 82), DOWN, DOWN, "D 87");
    expectNoF(aim(DOWN, -5, 83), DOWN, "D 88");
  });

  it("on a fire-chance draw just above 1 / 2^(s + 1) it draws once and fires nothing", () => {
    // Rule 2 with s = 3 (D = 25): the chance is 1/16.
    const a = aim(DOWN_RIGHT, 20, -5, [1 / 16, 1 / 16 + 0.01]);
    expect(a.at).toEqual(plus(S, DOWN_RIGHT));
    expect(a.shots).toEqual([]);
    expect(a.draws).toBe(2);
    const b = aim(DOWN_RIGHT, 20, -5, [1 / 16 - 0.01, 1 / 16]);
    expect(b.shots).toEqual([shotFrom(plus(S, DOWN_RIGHT), RIGHT)]);
    expect(b.draws).toBe(2);
  });

  it("puts no shot where its start in direction F would cover a wall, but draws", () => {
    // Rule 3: d up-right, P up; a wall cell where the shot fired up would start.
    const end = plus(S, UP_RIGHT);
    const start = shotFrom(end, UP);
    const maze = grid(320, 320, [{ x: start.x, y: start.y }]);
    const rng = rngIn(KEEPS, SURE);
    const after = step(
      arena(maze, { x: end.x, y: end.y - 20 }, [mazerat(S, UP_RIGHT)], rng),
      NO_INPUT,
    );
    expect(where(after.mazerats[0])).toEqual(end);
    expect(after.mazeratShots).toEqual([]);
    expect(drawsUsed(rng, after.rng)).toBe(2);
  });
});

describe("2.4 Mazerats: with all 8 directions blocked", () => {
  // A Mazerat shut in a pocket just its size: every way is blocked.
  const p = { x: 100, y: 100 };
  const walls: Point[] = [];
  for (let x = p.x - 1; x <= p.x + MAZERAT_W; x++) {
    walls.push({ x, y: p.y - 1 }, { x, y: p.y + MAZERAT_H });
  }
  for (let y = p.y; y < p.y + MAZERAT_H; y++) {
    walls.push({ x: p.x - 1, y }, { x: p.x + MAZERAT_W, y });
  }
  const pocket = grid(320, 320, walls);
  // The Vermazer far off, where the Mazerat has no F or s > 10: it draws nothing for firing.
  const far = { x: p.x + 120, y: p.y + 100 };

  // The direction a random draw in bucket b (floor(value * 8) = b) gives a Mazerat that turns
  // at random in the open field, learned from the game as in tests/unit/mazerats.test.ts.
  function randomDirection(b: number): Dir {
    const state = arena(
      field,
      { x: S.x, y: S.y + 150 },
      [mazerat(S, UP_LEFT)],
      rngIn(LEAVES, RANDOMLY, [b / 8, (b + 1) / 8]),
    );
    return dirOf(step(state, NO_INPUT).mazerats[0]);
  }

  function bucketFor(d: Dir): readonly [number, number] {
    for (let b = 0; b < 8; b++) {
      if (same(randomDirection(b), d))
        return [b / 8 + 1e-6, (b + 1) / 8 - 1e-6];
    }
    throw new Error(`No bucket gives ${name(d)}`);
  }

  it.each([1, -1] as const)(
    "sense %d: starting from each of the 8 random directions, it ends with that one and stays put",
    (turn) => {
      for (const d of CLOCKWISE) {
        const rng = rngIn(LEAVES, RANDOMLY, bucketFor(d));
        const after = step(
          arena(pocket, far, [mazerat(p, UP_LEFT, turn)], rng),
          NO_INPUT,
        );
        expect(where(after.mazerats[0]), name(d)).toEqual(p);
        expect(name(dirOf(after.mazerats[0])), name(d)).toBe(name(d));
        expect(after.mazerats[0].turn).toBe(turn);
        expect(drawsUsed(rng, after.rng), name(d)).toBe(3);
      }
    },
  );

  it.each([1, -1] as const)(
    "sense %d: starting from the direction to the Vermazer, it ends with that one, also when the keep chance succeeded",
    (turn) => {
      // The direction to the Vermazer at `far` is down-right.
      for (const rng of [rngIn(LEAVES, TOWARD), rngIn(KEEPS, TOWARD)]) {
        const after = step(
          arena(pocket, far, [mazerat(p, LEFT, turn)], rng),
          NO_INPUT,
        );
        expect(where(after.mazerats[0])).toEqual(p);
        expect(name(dirOf(after.mazerats[0]))).toBe(name(DOWN_RIGHT));
        expect(drawsUsed(rng, after.rng)).toBe(2);
      }
    },
  );

  it.each(named([UP_RIGHT, DOWN_LEFT, RIGHT, UP]))(
    "it waits 10 ticks, also when it ends with a diagonal direction (%s)",
    (_name, dir) => {
      const rng = rngIn(LEAVES, RANDOMLY, bucketFor(dir));
      let state = step(arena(pocket, far, [mazerat(p, LEFT)], rng), NO_INPUT);
      expect(name(dirOf(state.mazerats[0]))).toBe(name(dir));
      const drew = state.rng;
      for (let t = 2; t <= 10; t++) {
        state = step(state, NO_INPUT);
        expect(state.rng, `tick ${t}`).toEqual(drew);
      }
      // Tick 11: its next step draws.
      state = step(state, NO_INPUT);
      expect(drawsUsed(drew, state.rng)).toBeGreaterThan(0);
    },
  );
});

describe("2.4 Mazerats: 13 ticks only after a diagonal step taken on the keep chance", () => {
  // The Vermazer far off, where no Mazerat has an F with s <= 10.
  const away = { x: S.x + 150, y: S.y + 3 };

  // The tick, from the first, on which the Mazerat next draws, after its step on tick 1.
  function nextDraw(start: GameState): number {
    let state = step(start, NO_INPUT);
    for (let t = 2; t <= 30; t++) {
      const before = state.rng;
      state = step(state, NO_INPUT);
      if (state.rng.state !== before.state) return t;
    }
    return -1;
  }

  it.each(DIAGONALS)(
    "kept on course diagonally %s (sub-step 1), its next step is 13 ticks later",
    (_name, dir) => {
      const rng = rngIn(KEEPS);
      const start = arena(field, away, [mazerat(S, dir)], rng);
      const after = step(start, NO_INPUT);
      expect(where(after.mazerats[0])).toEqual(plus(S, dir));
      expect(nextDraw(start)).toBe(14);
    },
  );

  it("turned toward the Vermazer onto a diagonal (sub-step 2), its next step is 10 ticks later", () => {
    // Going left, the keep chance fails; the Vermazer is down-right of it.
    const vermazer = { x: S.x + 30, y: S.y + 40 };
    const rng = rngIn(LEAVES, TOWARD);
    const start = arena(field, vermazer, [mazerat(S, LEFT)], rng);
    const after = step(start, NO_INPUT);
    expect(name(dirOf(after.mazerats[0]))).toBe(name(DOWN_RIGHT));
    expect(where(after.mazerats[0])).toEqual(plus(S, DOWN_RIGHT));
    expect(nextDraw(start)).toBe(11);
  });

  it("keeping its diagonal direction in sub-step 2, when the keep chance failed, its next step is 10 ticks later", () => {
    // Going down-right, the keep chance fails and the direction to the Vermazer is down-right
    // again: the same diagonal step, but not taken on the keep chance.
    const vermazer = { x: S.x + 30, y: S.y + 40 };
    const rng = rngIn(LEAVES, TOWARD);
    const start = arena(field, vermazer, [mazerat(S, DOWN_RIGHT)], rng);
    const after = step(start, NO_INPUT);
    expect(name(dirOf(after.mazerats[0]))).toBe(name(DOWN_RIGHT));
    expect(where(after.mazerats[0])).toEqual(plus(S, DOWN_RIGHT));
    expect(nextDraw(start)).toBe(11);
  });

  it("the keep chance succeeded but its way was blocked, and it went diagonally in sub-step 2: 10 ticks", () => {
    // Going up, a wall row just above it blocks up, up-left and up-right; the Vermazer is
    // down-left of it.
    const walls = Array.from({ length: 20 }, (_, i) => ({
      x: S.x - 8 + i,
      y: S.y - 1,
    }));
    const maze = grid(320, 320, walls);
    const vermazer = { x: S.x - 30, y: S.y + 40 };
    const rng = rngIn(KEEPS, TOWARD);
    const start = arena(maze, vermazer, [mazerat(S, UP)], rng);
    const after = step(start, NO_INPUT);
    expect(name(dirOf(after.mazerats[0]))).toBe(name(DOWN_LEFT));
    expect(where(after.mazerats[0])).toEqual(plus(S, DOWN_LEFT));
    expect(nextDraw(start)).toBe(11);
  });

  it("kept on course straight, its next step is 10 ticks later", () => {
    const start = arena(field, away, [mazerat(S, UP)], rngIn(KEEPS));
    expect(nextDraw(start)).toBe(11);
  });
});
