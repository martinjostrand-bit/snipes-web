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

// Spec 2.4, 2.5, 4.3 and 9.1 WP 16c: shots move at 36 cells/s, as in the original.
//
// - A shot steps on the tick after it appears and then every 2, 2 and 1 ticks in a repeating
//   cycle: on ticks 1, 3, 5, 6, 8, 10, 11, ... after the tick it appears, 3 steps every 5
//   ticks. Between steps it does not move. This holds for the Vermazer's shots and the Mazerats',
//   straight and diagonal; a step of a diagonal shot is its two straight steps (2.5, WP 16b).
// - Hits are found in the first stage of every tick, also on a tick when the shot does not
//   step: an entity that steps onto a shot between its steps is hit in the first stage of the
//   next tick, whether or not the shot steps then.
// - A bounce happens on a step, the new direction applies from the next step, and a bounce
//   does not change the cycle; a corner or a corner gap takes two bounces on two steps in a
//   row: ticks 1 and 3 for a shot fired with its footprint touching both walls.
// - The fire rate is unchanged: a held fire key fires every 13 ticks.
//
// The shots are `state.shots` and `state.mazeratShots`, each with its position (`x`, `y`, the
// top-left cell of its 2 x 2 footprint) and direction (`dx`, `dy`). Anything else a shot
// holds, such as its place in its step cycle, is the implementation's: the tests compare only
// these, and a shot they put into a state has nothing else, so it counts as one that appeared
// on the tick before: its first step is on the next tick. Where the drawn shot slides is
// checked in tests/unit/motion.test.ts and tests/unit/shot-steps.test.ts.

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Shot = GameState["shots"][number];
type Mazerat = GameState["mazerats"][number];

interface Flying {
  readonly x: number;
  readonly y: number;
  readonly dir: Dir;
}

const VERMAZER = 4; // the Vermazer's footprint is VERMAZER x VERMAZER cells (2.10)
const SHOT = 2; // a shot's footprint is SHOT x SHOT cells (2.10)
const MAZERAT_W = 4; // a Mazerat's footprint is MAZERAT_W x MAZERAT_H cells (2.10)
const MAZERAT_H = 2;
const KEEP = 3 / 4; // a Mazerat's keep chance (2.4)
const FIRE_TICKS = 13; // 2.5: ticks from one of the Vermazer's shots to the next
const MOST = 8; // 2.5: N is at most 8
const PATIENCE = 10 * 60 * 60; // ten minutes of ticks, the longest a test waits for a spawn

// Spec 2.5: the ticks after it appears on which a shot steps, in its first two cycles and a
// bit.
const STEP_TICKS = [1, 3, 5, 6, 8, 10, 11];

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
const DIAGONALS = EIGHT.filter(([, [dx, dy]]) => dx !== 0 && dy !== 0);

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

function look(s: Shot): Flying {
  return { ...where(s), dir: dirOf(s) };
}

function flying(p: Point, dir: Dir): Flying {
  return { x: p.x, y: p.y, dir };
}

function shot(p: Point, [dx, dy]: Dir): Shot {
  return { x: p.x, y: p.y, dx, dy };
}

function fire([fireX, fireY]: Dir): InputState {
  return { ...NO_INPUT, fireX, fireY };
}

function move([moveX, moveY]: Dir): InputState {
  return { ...NO_INPUT, moveX, moveY };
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

// Spec 2.10: where a Vermazer's shot fired d appears, next to the Vermazer at p.
function spawnFor(p: Point, [dx, dy]: Dir): Point {
  return {
    x: dx < 0 ? p.x - SHOT : dx > 0 ? p.x + VERMAZER : p.x + 1,
    y: dy < 0 ? p.y - SHOT : dy > 0 ? p.y + VERMAZER : p.y + 1,
  };
}

// Spec 2.4: where a Mazerat at p firing d puts its shot.
function mazeratShotStart(p: Point, [dx, dy]: Dir): Point {
  return {
    x: dx < 0 ? p.x - SHOT : dx > 0 ? p.x + MAZERAT_W : p.x + 1,
    y: dy < 0 ? p.y - SHOT : dy > 0 ? p.y + MAZERAT_H : p.y,
  };
}

// The test's own count of the steps a shot has taken by the t-th tick after it appears, from
// the list of 2.5 and its 5-tick cycle.
function stepsBy(t: number): number {
  let n = 0;
  for (let k = 1; k <= t; k++) if (STEP_TICKS.includes(((k - 1) % 5) + 1)) n++;
  return n;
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

const KEEPS = [0, KEEP] as const; // a Mazerat's keep chance succeeds (2.4)
const SURE = [0, 1 / 4096] as const; // below every fire chance 2.4 can give

// --- Games ---------------------------------------------------------------------------------

const field = grid(240, 240);
const P = { x: 100, y: 100 };

interface Setup {
  readonly maze?: Grid;
  readonly vermazer?: Point;
  readonly skill?: string;
  readonly rng?: Rng;
  readonly mazerats?: readonly Mazerat[];
  readonly shots?: readonly Shot[];
  readonly mazeratShots?: readonly Shot[];
}

// A game at `skill` (A1 if not given) in `maze` (the open field if not given) with the Vermazer
// at `vermazer` (P if not given), in play, and only what the setup names: no nests, Mazerats,
// ghosts or shots otherwise.
function arena(setup: Setup = {}): GameState {
  const g = createGame(1, setup.skill ?? "A1");
  return {
    ...g,
    maze: setup.maze ?? field,
    vermazer: { ...g.vermazer, ...(setup.vermazer ?? P) },
    nests: [],
    mazerats: setup.mazerats ?? [],
    ghosts: [],
    shots: setup.shots ?? [],
    mazeratShots: setup.mazeratShots ?? [],
    rng: setup.rng ?? g.rng,
    respawn: 0,
  };
}

// The states after each of `inputs`, one per tick; states[0] is `start`.
function run(start: GameState, inputs: readonly InputState[]): GameState[] {
  const states = [start];
  for (const input of inputs) {
    states.push(step(states[states.length - 1], input));
  }
  return states;
}

function quiet(ticks: number): InputState[] {
  return Array.from({ length: ticks }, () => NO_INPUT);
}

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

// A Mazerat at `p` going d, that takes its first step on the next tick, as a new Mazerat does.
function mazerat(p: Point, [dx, dy]: Dir): Mazerat {
  return { ...newMazerat(), x: p.x, y: p.y, dx, dy, turn: 1 };
}

// --- Bouncing shots: which draw gives which N (2.5) ----------------------------------------

// A corridor 200 cells long, open from row 1 to row 8, with walls on rows 0 and 9: a shot
// fired down-right along it bounces off its two walls, away from the Vermazer at its left end.
const corridor = createGrid(200, 10, ({ y }) =>
  y === 0 || y === 9 ? "wall" : "open",
);

let table: number[] | undefined;

// How often a shot bounces for a draw in the bottom of each eighth of the PRNG's range: the
// test learns this from the game, as tests/unit/bounce.test.ts does.
function bounceTable(): number[] {
  if (table !== undefined) return table;
  table = range(0, 7).map((b) => {
    let s = arena({
      maze: corridor,
      vermazer: { x: 10, y: 1 },
      skill: "G1",
      rng: rngIn([b / 8, b / 8 + 1 / 64]),
    });
    s = step(s, fire(DOWN_RIGHT));
    let turns = 0;
    for (let t = 0; t < 2000 && s.shots.length > 0; t++) {
      const before = s.shots[0];
      s = step(s, NO_INPUT);
      if (s.shots.length > 0 && s.shots[0].dy !== before.dy) turns++;
      if (s.shots.length > 0 && s.shots[0].dx !== before.dx) turns++;
    }
    return turns;
  });
  return table;
}

// A PRNG whose next draw gives a bouncing shot 8 bounces, the most.
function mostBounces(): Rng {
  const b = bounceTable().indexOf(MOST);
  if (b < 0) throw new Error("No draw gives 8 bounces");
  return rngIn([b / 8, b / 8 + 1 / 64]);
}

// ===========================================================================================

describe("2.5 Bullets: a shot steps on ticks 1, 3, 5, 6, 8, 10 and 11 after it appears", () => {
  it.each(EIGHT)(
    "the Vermazer's shot fired %s, and between its steps it does not move",
    (_name, d) => {
      const states = run(arena(), [fire(d), ...quiet(12)]);
      const start = spawnFor(P, d);
      // states[1] is the tick it appears on; states[1 + t] is t ticks after it.
      expect(states[1].shots.map(look)).toEqual([flying(start, d)]);
      let k = 0;
      for (let t = 1; t <= 12; t++) {
        if (STEP_TICKS.includes(t)) k++;
        expect(states[1 + t].shots.map(look), `tick ${t}`).toEqual([
          flying(wrapped(field, plus(start, d, k)), d),
        ]);
      }
      // The test's own check of its count: 7 steps by tick 11, and then one more on tick 13.
      expect(k).toBe(7);
    },
  );

  it.each(EIGHT)(
    "a Mazerat's shot fired %s by a Mazerat, and between its steps it does not move",
    (_name, d) => {
      // The Mazerat keeps on course one cell (2.4) and fires d at the Vermazer 30 cells on along
      // d, where its shot does not reach in 12 ticks. Then it is taken away.
      const S = { x: 100, y: 100 };
      const end = plus(S, d);
      const begin = arena({
        vermazer: plus(end, d, 30),
        mazerats: [mazerat(S, d)],
        rng: rngIn(KEEPS, SURE),
      });
      const fired = step(begin, NO_INPUT);
      const start = mazeratShotStart(end, d);
      expect(fired.mazeratShots.map(look)).toEqual([flying(start, d)]);
      const states = run({ ...fired, mazerats: [] }, quiet(12));
      let k = 0;
      for (let t = 1; t <= 12; t++) {
        if (STEP_TICKS.includes(t)) k++;
        expect(states[t].mazeratShots.map(look), `tick ${t}`).toEqual([
          flying(plus(start, d, k), d),
        ]);
      }
    },
  );

  it.each(EIGHT)(
    "a Mazerat's shot going %s put into a state steps on the next tick, then on the same cycle",
    (_name, d) => {
      // The Vermazer is off the shot's line.
      const start = { x: 120, y: 120 };
      const vermazer = plus(start, [d[1], (0 - d[0]) as Axis], 20);
      const states = run(
        arena({ vermazer, mazeratShots: [shot(start, d)] }),
        quiet(12),
      );
      let k = 0;
      for (let t = 1; t <= 12; t++) {
        if (STEP_TICKS.includes(t)) k++;
        expect(states[t].mazeratShots.map(look), `tick ${t}`).toEqual([
          flying(plus(start, d, k), d),
        ]);
      }
    },
  );
});

describe("2.5 Bullets: 36 cells/s, 3 steps every 5 ticks", () => {
  it.each(EIGHT)(
    "the Vermazer's shot fired %s takes 36 steps in ticks 1 to 60 after it appears",
    (_name, d) => {
      const states = run(arena(), [fire(d), ...quiet(60)]);
      const start = spawnFor(P, d);
      let moves = 0;
      for (let t = 1; t <= 60; t++) {
        const [a, b] = [states[t].shots[0], states[1 + t].shots[0]];
        if (a.x !== b.x || a.y !== b.y) moves++;
        expect(where(b), `tick ${t}`).toEqual(
          wrapped(field, plus(start, d, stepsBy(t))),
        );
      }
      expect(moves).toBe(36);
      // 36 cells each way for a diagonal.
      expect(states[61].shots.map(look)).toEqual([
        flying(wrapped(field, plus(start, d, 36)), d),
      ]);
    },
  );

  it.each(EIGHT)(
    "a Mazerat's shot going %s takes 36 steps in ticks 1 to 60 after it appears",
    (_name, d) => {
      const start = { x: 120, y: 120 };
      const vermazer = plus(start, [d[1], (0 - d[0]) as Axis], 20);
      const states = run(
        arena({ vermazer, mazeratShots: [shot(start, d)] }),
        quiet(60),
      );
      let moves = 0;
      for (let t = 1; t <= 60; t++) {
        const [a, b] = [
          states[t - 1].mazeratShots[0],
          states[t].mazeratShots[0],
        ];
        if (a.x !== b.x || a.y !== b.y) moves++;
      }
      expect(moves).toBe(36);
      expect(states[60].mazeratShots.map(look)).toEqual([
        flying(wrapped(field, plus(start, d, 36)), d),
      ]);
    },
  );

  it("the test's own count: 3 steps in every 5 ticks, 36 in 60", () => {
    expect(range(1, 15).filter((t) => stepsBy(t) > stepsBy(t - 1))).toEqual([
      1, 3, 5, 6, 8, 10, 11, 13, 15,
    ]);
    expect(stepsBy(60)).toBe(36);
  });
});

describe("2.5 Bullets / 4.3: an entity that steps onto a shot between its steps is hit on the next tick", () => {
  // A Mazerat's shot going up in column 120, from row 100. It steps up on ticks 1, 3, 5, ...:
  // after tick 1 it covers rows 99 and 100, after tick 3 rows 98 and 99. The Vermazer, just left
  // of its column, steps right onto it between two of its steps.
  const column = 120;
  const upShot = shot({ x: column, y: 100 }, UP);

  it("the Vermazer steps onto it on tick 2 and is hit on tick 3, a tick the shot would step", () => {
    const vermazer = { x: column - VERMAZER, y: 97 };
    const states = run(arena({ vermazer, mazeratShots: [upShot] }), [
      NO_INPUT,
      move(RIGHT),
      NO_INPUT,
    ]);
    const lives = states[0].lives;
    // After tick 2: the Vermazer is on the shot, which has not moved since tick 1, and alive.
    expect(states[2].mazeratShots.map(look)).toEqual([
      flying({ x: column, y: 99 }, UP),
    ]);
    expect(where(states[2].vermazer)).toEqual({
      x: column - VERMAZER + 1,
      y: 97,
    });
    expect(states[2].lives).toBe(lives);
    expect(states[2].respawn).toBe(0);
    // Tick 3: hit where it stands, and gone.
    expect(states[3].lives).toBe(lives - 1);
    expect(states[3].respawn).toBeGreaterThan(0);
    expect(states[3].mazeratShots).toEqual([]);
  });

  it("the Vermazer steps onto it on tick 3 and is hit on tick 4, a tick the shot does not step", () => {
    const vermazer = { x: column - VERMAZER, y: 96 };
    const states = run(arena({ vermazer, mazeratShots: [upShot] }), [
      NO_INPUT,
      NO_INPUT,
      move(RIGHT),
      NO_INPUT,
    ]);
    const lives = states[0].lives;
    expect(states[3].mazeratShots.map(look)).toEqual([
      flying({ x: column, y: 98 }, UP),
    ]);
    expect(where(states[3].vermazer)).toEqual({
      x: column - VERMAZER + 1,
      y: 96,
    });
    expect(states[3].lives).toBe(lives);
    expect(states[3].respawn).toBe(0);
    expect(states[4].lives).toBe(lives - 1);
    expect(states[4].respawn).toBeGreaterThan(0);
    expect(states[4].mazeratShots).toEqual([]);
  });

  // A Mazerat going right steps on ticks 1 and 11, kept on course, from S: its footprint is at
  // columns S.x + 1 to S.x + 4 from tick 1, and S.x + 2 to S.x + 5 from tick 11. A Vermazer's
  // shot going left along its rows is at columns S.x + 5 and S.x + 6 after tick 11, just right
  // of the Mazerat before its step, so the Mazerat steps onto it. The Vermazer is far below, so the
  // Mazerat draws only its keep chance.
  // - Put in at the start, the shot steps on ticks 1, 3, 5, 6, 8, 10 and 11 (onto S.x + 5),
  //   and tick 12 is not one of its steps.
  // - Put in after tick 9, it steps on tick 10 (onto S.x + 5), not on tick 11, and tick 12 is
  //   one of its steps.
  const S = { x: 100, y: 100 };
  const below = { x: S.x, y: S.y + 150 };

  it.each([
    // [what, the ticks before the shot is put in, the column it is put in at]
    ["a tick the shot does not step", 0, S.x + 12],
    ["a tick the shot would step", 9, S.x + 6],
  ] as const)(
    "a Mazerat steps onto a Vermazer's shot on tick 11 and is hit on tick 12, %s",
    (_name, before, x) => {
      let state = arena({
        vermazer: below,
        mazerats: [mazerat(S, RIGHT)],
        rng: rngIn(KEEPS, KEEPS),
      });
      const put = shot({ x, y: S.y }, LEFT);
      for (let t = 1; t <= 12; t++) {
        if (t === before + 1) state = { ...state, shots: [put] };
        state = step(state, NO_INPUT);
        if (t < 12) {
          expect(state.mazerats, `tick ${t}`).toHaveLength(1);
          if (t > before) expect(state.shots, `tick ${t}`).toHaveLength(1);
        }
        if (t === 11) {
          // The Mazerat stepped onto the shot and was not hit on this tick.
          expect(where(state.mazerats[0])).toEqual({ x: S.x + 2, y: S.y });
          expect(state.shots.map(look)).toEqual([
            flying({ x: S.x + 5, y: S.y }, LEFT),
          ]);
        }
      }
      // Tick 12: the Mazerat is hit and the shot is gone.
      expect(state.mazerats).toEqual([]);
      expect(state.shots).toEqual([]);
    },
  );
});

describe("2.5 Bullets: a bounce happens on a step, and the steps keep the same cycle", () => {
  // The Vermazer at P fires at G1 with 8 bounces. Each list is the shot's place after each tick
  // from the tick it appears (tick 0), worked out by hand from 2.5.
  const DR = DOWN_RIGHT;
  const UR = UP_RIGHT;
  const row = (y: number) => range(0, 239).map((x) => ({ x, y }));
  const CASES: [name: string, d: Dir, wall: number, path: Flying[]][] = [
    [
      "down-right, a first-step bounce on its 4th step (tick 6)",
      DR,
      109,
      [
        flying({ x: 104, y: 104 }, DR),
        flying({ x: 105, y: 105 }, DR),
        flying({ x: 105, y: 105 }, DR),
        flying({ x: 106, y: 106 }, DR),
        flying({ x: 106, y: 106 }, DR),
        flying({ x: 107, y: 107 }, DR),
        flying({ x: 107, y: 107 }, UR),
        flying({ x: 107, y: 107 }, UR),
        flying({ x: 108, y: 106 }, UR),
        flying({ x: 108, y: 106 }, UR),
        flying({ x: 109, y: 105 }, UR),
        flying({ x: 110, y: 104 }, UR),
      ],
    ],
    [
      "down-right, a first-step bounce on its 3rd step (tick 5)",
      DR,
      108,
      [
        flying({ x: 104, y: 104 }, DR),
        flying({ x: 105, y: 105 }, DR),
        flying({ x: 105, y: 105 }, DR),
        flying({ x: 106, y: 106 }, DR),
        flying({ x: 106, y: 106 }, DR),
        flying({ x: 106, y: 106 }, UR),
        flying({ x: 107, y: 105 }, UR),
        flying({ x: 107, y: 105 }, UR),
        flying({ x: 108, y: 104 }, UR),
        flying({ x: 108, y: 104 }, UR),
        flying({ x: 109, y: 103 }, UR),
        flying({ x: 110, y: 102 }, UR),
      ],
    ],
    [
      "up-right, a second-step bounce on its 4th step (tick 6)",
      UR,
      94,
      [
        flying({ x: 104, y: 98 }, UR),
        flying({ x: 105, y: 97 }, UR),
        flying({ x: 105, y: 97 }, UR),
        flying({ x: 106, y: 96 }, UR),
        flying({ x: 106, y: 96 }, UR),
        flying({ x: 107, y: 95 }, UR),
        flying({ x: 108, y: 95 }, DR),
        flying({ x: 108, y: 95 }, DR),
        flying({ x: 109, y: 96 }, DR),
        flying({ x: 109, y: 96 }, DR),
        flying({ x: 110, y: 97 }, DR),
        flying({ x: 111, y: 98 }, DR),
      ],
    ],
  ];

  it.each(CASES)("heading %s", (_name, d, wall, path) => {
    const begin = arena({
      maze: grid(240, 240, row(wall)),
      skill: "G1",
      rng: mostBounces(),
    });
    const states = run(begin, [fire(d), ...quiet(path.length - 1)]);
    path.forEach((p, t) => {
      expect(states[1 + t].shots.map(look), `tick ${t}`).toEqual([p]);
    });
    for (const s of states) expect(s.lives).toBe(begin.lives);
  });
});

describe("2.5 Bullets / 2.10 Sizes: a corner or corner gap takes two bounces on consecutive steps, ticks 1 and 3", () => {
  // The Vermazer at P fires each diagonal at G1 with 8 bounces; the shot appears with its
  // footprint touching both walls. A corner's walls each run at least two cells past the
  // footprint; a corner gap is two wall cells that block both straight positions. Its place
  // after ticks 0 to 4 from the tick it appears, as an offset from where it appears, and its
  // direction (2.5: heading down both bounces are on the first straight step; heading up the
  // second is on the second straight step, one cell sideways).
  const CASES: [name: string, d: Dir, after: [Point, Dir][]][] = [
    [
      "down-right",
      DOWN_RIGHT,
      [
        [{ x: 0, y: 0 }, DOWN_RIGHT],
        [{ x: 0, y: 0 }, UP_RIGHT],
        [{ x: 0, y: 0 }, UP_RIGHT],
        [{ x: 0, y: 0 }, UP_LEFT],
        [{ x: 0, y: 0 }, UP_LEFT],
      ],
    ],
    [
      "down-left",
      DOWN_LEFT,
      [
        [{ x: 0, y: 0 }, DOWN_LEFT],
        [{ x: 0, y: 0 }, UP_LEFT],
        [{ x: 0, y: 0 }, UP_LEFT],
        [{ x: 0, y: 0 }, UP_RIGHT],
        [{ x: 0, y: 0 }, UP_RIGHT],
      ],
    ],
    [
      "up-right",
      UP_RIGHT,
      [
        [{ x: 0, y: 0 }, UP_RIGHT],
        [{ x: 0, y: 0 }, UP_LEFT],
        [{ x: 0, y: 0 }, UP_LEFT],
        [{ x: -1, y: 0 }, DOWN_LEFT],
        [{ x: -1, y: 0 }, DOWN_LEFT],
      ],
    ],
    [
      "up-left",
      UP_LEFT,
      [
        [{ x: 0, y: 0 }, UP_LEFT],
        [{ x: 0, y: 0 }, UP_RIGHT],
        [{ x: 0, y: 0 }, UP_RIGHT],
        [{ x: 1, y: 0 }, DOWN_RIGHT],
        [{ x: 1, y: 0 }, DOWN_RIGHT],
      ],
    ],
  ];

  // The column and row just beyond the footprint of a shot at s going d.
  function beyond(s: Point, [dx, dy]: Dir): { cx: number; ry: number } {
    return {
      cx: dx > 0 ? s.x + SHOT : s.x - 1,
      ry: dy > 0 ? s.y + SHOT : s.y - 1,
    };
  }

  // A corner: a row and a column of wall, each from 2 cells before the footprint to 2 cells
  // past the corner where they meet.
  function corner(s: Point, d: Dir): Point[] {
    const { cx, ry } = beyond(s, d);
    return [
      ...range(-2 - SHOT, 2).map((i) => ({ x: cx + i * d[0], y: ry })),
      ...range(-2 - SHOT, 2).map((i) => ({ x: cx, y: ry + i * d[1] })),
    ];
  }

  // A corner gap: two wall cells, one blocking each straight position.
  function gap(s: Point, [dx, dy]: Dir): Point[] {
    const { cx, ry } = beyond(s, [dx, dy]);
    return [
      { x: cx, y: dy > 0 ? s.y : s.y + 1 },
      { x: dx > 0 ? s.x : s.x + 1, y: ry },
    ];
  }

  for (const [place, walls] of [
    ["a corner", corner],
    ["a corner gap", gap],
  ] as const) {
    it.each(CASES)(`fired %s into ${place}`, (name, d, after) => {
      const s = spawnFor(P, d);
      const maze = grid(240, 240, walls(s, d));
      // The test's own check: the walls leave the Vermazer's footprint and the shot's start
      // open.
      for (const w of walls(s, d)) {
        const inVermazer =
          w.x >= P.x &&
          w.x < P.x + VERMAZER &&
          w.y >= P.y &&
          w.y < P.y + VERMAZER;
        const inShot =
          w.x >= s.x && w.x < s.x + SHOT && w.y >= s.y && w.y < s.y + SHOT;
        expect(inVermazer || inShot, name).toBe(false);
      }
      const begin = arena({ maze, skill: "G1", rng: mostBounces() });
      const states = run(begin, [fire(d), ...quiet(4)]);
      after.forEach(([offset, dir], t) => {
        expect(states[1 + t].shots.map(look), `${name}, tick ${t}`).toEqual([
          flying({ x: s.x + offset.x, y: s.y + offset.y }, dir),
        ]);
      });
    });
  }
});

describe("2.5 Bullets: the fire rate is unchanged", () => {
  it.each(EIGHT)(
    "holding fire %s fires on ticks 1, 14, 27 and 40, every 13 ticks",
    (_name, d) => {
      const states = run(
        arena(),
        Array.from({ length: 45 }, () => fire(d)),
      );
      const fired = range(1, 45).filter(
        (t) => states[t].shots.length > states[t - 1].shots.length,
      );
      expect(fired).toEqual([1, 1 + FIRE_TICKS, 1 + 2 * FIRE_TICKS, 40]);
    },
  );
});

describe("2.5 Bullets: diagonal shots of both kinds keep the cycle", () => {
  it.each(DIAGONALS)(
    "a Vermazer's shot fired %s and a Mazerat's shot going the same way step on the same ticks",
    (_name, d) => {
      // Both appear on the same tick: the Vermazer fires on tick 1 and the Mazerat's shot is put
      // in after it.
      let state = step(arena(), fire(d));
      const mazeratStart = { x: 40, y: 40 };
      state = { ...state, mazeratShots: [shot(mazeratStart, d)] };
      const vermazerStart = where(state.shots[0]);
      for (let t = 1; t <= 15; t++) {
        state = step(state, NO_INPUT);
        expect(where(state.shots[0]), `tick ${t}`).toEqual(
          wrapped(field, plus(vermazerStart, d, stepsBy(t))),
        );
        expect(where(state.mazeratShots[0]), `tick ${t}`).toEqual(
          wrapped(field, plus(mazeratStart, d, stepsBy(t))),
        );
      }
    },
  );
});
