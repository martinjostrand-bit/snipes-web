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

// Spec 2.3, 2.5, 2.6, 2.7 and 9.1 WP 16: nests resisting Mazerat shots.
//
// - At the letters W to Z (2.6) a Mazerat's shot that reaches a nest does not damage it: the
//   nest's hits (`Nest.hits`, WP 09) stay as they were, so no number of Mazerat shots destroys
//   it. The shot still hits the nest, the first entity it meets (2.5), and disappears, as at
//   the other letters. At every other letter a Mazerat's shot damages a nest like the Vermazer's
//   shot (WP 10).
// - The Vermazer's shots damage nests at every letter, and a nest destroyed on a tick on which
//   one of them hit it gives its 100 points (2.7). A Mazerat's shot still kills Mazerats and
//   ghosts at W to Z, with no points.
//
// Spec 2.5 (v0.25, WP 16c): shots step 3 cells every 5 ticks, so a shot from FROM_LEFT reaches
// H, 19 steps on, on its 32nd tick; the tests run 50.
//
// Nests are copies of a new game's nest whose wait for the next spawn never runs out. Each
// game keeps a second nest far from everything, so that the level is not cleared and no level
// bonus is added. Mazerats and ghosts are copies of ones that have just appeared, as in the
// WP 10 and WP 15 tests.

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Mazerat = GameState["mazerats"][number];
type Ghost = GameState["ghosts"][number];
type Shot = GameState["shots"][number];

const HITS = 20; // 2.3: the 20th hit destroys a nest
const NEST_POINTS = 100; // 2.7
const KEEP = 3 / 4; // a Mazerat's keep chance (2.4)
const PATIENCE = 10 * 60 * 60; // ten minutes of ticks, the longest a test waits for a spawn
const NEVER = Number.MAX_SAFE_INTEGER; // a nest's wait that never runs out

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
// Spec 2.6: the letters whose nests resist Mazerat shots.
const RESISTING = [..."WXYZ"];

const RIGHT: Dir = [1, 0];
const DOWN: Dir = [0, 1];
const LEFT: Dir = [-1, 0];

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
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

function shot(p: Point, [dx, dy]: Dir): Shot {
  return { x: p.x, y: p.y, dx, dy };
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

const field = grid(320, 320);
// A nest in the way of a Mazerat's shot fired right from (40, 100) along rows 100 and 101.
const H = { x: 60, y: 99 };
const FROM_LEFT = { x: 40, y: 100 };
// The Vermazer, and a second nest that keeps the level from being cleared, far from H.
const FAR = { x: 200, y: 160 };
const FAR_NEST = { x: 250, y: 250 };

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
  readonly maze?: Grid;
  readonly vermazer?: Point;
  readonly skill?: string;
  readonly nests?: readonly (Point & { readonly hits?: number })[];
  readonly mazerats?: readonly Mazerat[];
  readonly ghosts?: readonly Ghost[];
  readonly shots?: readonly Shot[];
  readonly mazeratShots?: readonly Shot[];
  readonly rng?: Rng;
}

// A game at `skill` (W1 if not given) in `maze` (the field if not given) with only what the
// setup names, and the far nest after the nests it names.
function arena(setup: Setup): GameState {
  const g = game(setup.skill ?? "W1");
  const nests: readonly (Point & { readonly hits?: number })[] = [
    ...(setup.nests ?? []),
    FAR_NEST,
  ];
  return {
    ...g,
    maze: setup.maze ?? field,
    vermazer: { ...g.vermazer, ...(setup.vermazer ?? FAR) },
    nests: nests.map((h) => ({
      ...g.nests[0],
      x: h.x,
      y: h.y,
      hits: h.hits ?? 0,
      wait: NEVER,
    })),
    mazerats: setup.mazerats ?? [],
    ghosts: setup.ghosts ?? [],
    shots: setup.shots ?? [],
    mazeratShots: setup.mazeratShots ?? [],
    rng: setup.rng ?? g.rng,
    respawn: 0,
  };
}

function run(state: GameState, ticks: number, input = NO_INPUT): GameState {
  let current = state;
  for (let t = 0; t < ticks; t++) current = step(current, input);
  return current;
}

// The nest at p, if it is still there.
function nestAt(state: GameState, p: Point) {
  return state.nests.find((h) => h.x === p.x && h.y === p.y);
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

let ghostTemplate: Ghost | undefined;

// A ghost that has just appeared at D1, from a Mazerat going right hit on its spear half (its
// right half) by a Vermazer's shot that already covers it.
function newGhost(): Ghost {
  if (ghostTemplate !== undefined) return ghostTemplate;
  const at = { x: 150, y: 150 };
  const state = step(
    {
      ...arena({ skill: "D1" }),
      mazerats: [mazerat(at, RIGHT)],
      shots: [shot({ x: at.x + 2, y: at.y }, DOWN)],
    },
    NO_INPUT,
  );
  if (state.ghosts.length !== 1) {
    throw new Error("No ghost appeared from a hit on a Mazerat's spear half");
  }
  ghostTemplate = state.ghosts[0];
  return ghostTemplate;
}

function ghost(p: Point): Ghost {
  return { ...newGhost(), x: p.x, y: p.y };
}

// ===========================================================================================

describe("2.5 Bullets / 2.6 Skill level: nests resist Mazerat shots only at W to Z", () => {
  it.each(LETTERS.map((l) => `${l}1`))(
    "at %s a Mazerat's shot that reaches a nest damages it only without the feature",
    (skill) => {
      const resists = RESISTING.includes(skill[0]);
      const begin = arena({
        skill,
        nests: [{ ...H, hits: 5 }],
        mazeratShots: [shot(FROM_LEFT, RIGHT)],
      });
      const after = run(begin, 50);
      expect(nestAt(after, H)?.hits).toBe(resists ? 5 : 6);
      // The shot hit the nest and is gone, at every letter.
      expect(after.mazeratShots).toEqual([]);
      expect(after.score).toBe(0);
    },
  );

  it.each(RESISTING.map((l) => `${l}1`))(
    "at %s a nest with 19 hits survives any number of Mazerat shots",
    (skill) => {
      // Twelve Mazerat shots in a row along rows 100 and 101, reaching the nest one after
      // another.
      const shots = Array.from({ length: 12 }, (_, i) =>
        shot({ x: FROM_LEFT.x - 3 * i, y: FROM_LEFT.y }, RIGHT),
      );
      const begin = arena({
        skill,
        nests: [{ ...H, hits: HITS - 1 }],
        mazeratShots: shots,
      });
      // The last shot reaches the nest after 52 steps, on tick 87 (2.5, v0.25).
      const after = run(begin, 120);
      expect(nestAt(after, H)?.hits).toBe(HITS - 1);
      expect(after.nests).toHaveLength(2);
      // Every shot hit the nest and is gone.
      expect(after.mazeratShots).toEqual([]);
      expect(after.score).toBe(0);
      expect(after.cleared).toBe(false);
    },
  );

  it.each(["A1", "D1", "G1", "M1", "T1", "V1"])(
    "at %s, without the feature, one Mazerat shot destroys a nest with 19 hits, with no points",
    (skill) => {
      const begin = arena({
        skill,
        nests: [{ ...H, hits: HITS - 1 }],
        mazeratShots: [shot(FROM_LEFT, RIGHT)],
      });
      const after = run(begin, 50);
      expect(nestAt(after, H)).toBeUndefined();
      expect(after.nests).toHaveLength(1);
      expect(after.score).toBe(0);
    },
  );

  it.each(RESISTING.map((l) => `${l}1`))(
    "at %s a Mazerat firing at the Vermazer hits a nest between them without damaging it",
    (skill) => {
      // A lane 8 rows high: the Mazerat keeps going right and fires at the Vermazer; its shot
      // meets the nest on the way.
      const lane = grid(400, 8);
      const h = { x: 120, y: 1 };
      let state = step(
        arena({
          skill,
          maze: lane,
          vermazer: { x: 140, y: 2 },
          nests: [h],
          mazerats: [mazerat({ x: 100, y: 2 }, RIGHT)],
          rng: rngIn(KEEPS, SURE),
        }),
        NO_INPUT,
      );
      expect(state.mazeratShots).toHaveLength(1);
      state = run({ ...state, mazerats: [] }, 30);
      expect(state.mazeratShots).toEqual([]);
      expect(nestAt(state, h)?.hits).toBe(0);
      // The same at T, which differs from W only in this feature: one hit.
      let control = step(
        arena({
          skill: "T1",
          maze: lane,
          vermazer: { x: 140, y: 2 },
          nests: [h],
          mazerats: [mazerat({ x: 100, y: 2 }, RIGHT)],
          rng: rngIn(KEEPS, SURE),
        }),
        NO_INPUT,
      );
      control = run({ ...control, mazerats: [] }, 30);
      expect(nestAt(control, h)?.hits).toBe(1);
    },
  );
});

describe("2.3 Nests / 2.7 Scoring: the Vermazer's shots still damage resisting nests", () => {
  it.each(RESISTING.map((l) => `${l}1`))(
    "at %s a Vermazer's shot hits a nest once, and its 20th hit destroys it for 100 points",
    (skill) => {
      const once = run(
        arena({
          skill,
          nests: [{ ...H, hits: 5 }],
          shots: [shot(FROM_LEFT, RIGHT)],
        }),
        50,
      );
      expect(nestAt(once, H)?.hits).toBe(6);
      expect(once.shots).toEqual([]);
      const last = run(
        arena({
          skill,
          nests: [{ ...H, hits: HITS - 1 }],
          shots: [shot(FROM_LEFT, RIGHT)],
        }),
        50,
      );
      expect(nestAt(last, H)).toBeUndefined();
      expect(last.score).toBe(NEST_POINTS);
    },
  );

  // A Vermazer's shot from the left and a Mazerat's shot from the right reach the nest on the same
  // tick, the first.
  const both = {
    shots: [shot({ x: H.x - 2, y: H.y }, RIGHT)],
    mazeratShots: [shot({ x: H.x + 4, y: H.y + 2 }, LEFT)],
  };

  it.each([
    ["T1", "W1"],
    ["U1", "X1"],
    ["V1", "Y1"],
  ] as const)(
    "a nest with 18 hits, hit by a Vermazer's and a Mazerat's shot on one tick: destroyed at %s, not at %s",
    (off, on) => {
      const a = step(
        arena({ skill: off, nests: [{ ...H, hits: HITS - 2 }], ...both }),
        NO_INPUT,
      );
      expect(a.shots).toEqual([]);
      expect(a.mazeratShots).toEqual([]);
      expect(nestAt(a, H)).toBeUndefined();
      expect(a.score).toBe(NEST_POINTS);
      const b = step(
        arena({ skill: on, nests: [{ ...H, hits: HITS - 2 }], ...both }),
        NO_INPUT,
      );
      expect(b.shots).toEqual([]);
      expect(b.mazeratShots).toEqual([]);
      expect(nestAt(b, H)?.hits).toBe(HITS - 1);
      expect(b.score).toBe(0);
    },
  );

  it.each(RESISTING.map((l) => `${l}1`))(
    "at %s a nest with 19 hits, hit by a Vermazer's and a Mazerat's shot on one tick, is destroyed for 100 points",
    (skill) => {
      const after = step(
        arena({ skill, nests: [{ ...H, hits: HITS - 1 }], ...both }),
        NO_INPUT,
      );
      expect(nestAt(after, H)).toBeUndefined();
      expect(after.score).toBe(NEST_POINTS);
    },
  );
});

describe("2.5 Bullets: at W to Z a Mazerat's shot still kills Mazerats and ghosts", () => {
  it.each(RESISTING.map((l) => `${l}1`))(
    "at %s a Mazerat's shot kills a Mazerat, with no points",
    (skill) => {
      // The shot covers the face half (the left half) of a Mazerat going right.
      const at = { x: 150, y: 150 };
      const after = step(
        arena({
          skill,
          mazerats: [mazerat(at, RIGHT)],
          mazeratShots: [shot(at, DOWN)],
        }),
        NO_INPUT,
      );
      expect(after.mazerats).toEqual([]);
      expect(after.mazeratShots).toEqual([]);
      expect(after.score).toBe(0);
    },
  );

  it.each(RESISTING.map((l) => `${l}1`))(
    "at %s a Mazerat's shot kills a ghost, with no points",
    (skill) => {
      const at = { x: 150, y: 150 };
      const after = step(
        arena({ skill, ghosts: [ghost(at)], mazeratShots: [shot(at, DOWN)] }),
        NO_INPUT,
      );
      expect(after.ghosts).toEqual([]);
      expect(after.mazeratShots).toEqual([]);
      expect(after.score).toBe(0);
    },
  );
});

describe("2.6 Skill level: resisting nests change only the hits Mazerat shots do to nests", () => {
  // Pairs of letters that differ only in nests resisting Mazerat shots.
  const PAIRS = [
    ["T", "W"],
    ["U", "X"],
    ["V", "Y"],
  ] as const;

  // What the rules decide in a tick, but for the nests' hits.
  function plain(s: GameState) {
    return {
      rng: s.rng,
      vermazer: s.vermazer,
      nests: s.nests.map((h) => ({ ...h, hits: 0 })),
      mazerats: s.mazerats,
      ghosts: s.ghosts,
      shots: s.shots,
      mazeratShots: s.mazeratShots,
      lives: s.lives,
      respawn: s.respawn,
      score: s.score,
      cleared: s.cleared,
      gameOver: s.gameOver,
    };
  }

  it.each(PAIRS)(
    "%s and %s give the same game but for the hits a Mazerat's shot does to a nest",
    (off, on) => {
      // A Mazerat's shot reaches the nest, another passes below it, the Vermazer fires at a
      // Mazerat, and a ghost and a Mazerat move about.
      const setup = (skill: string): Setup => ({
        skill,
        vermazer: { x: 150, y: 100 },
        nests: [{ ...H, hits: 3 }],
        mazerats: [mazerat({ x: 180, y: 140 }, LEFT)],
        ghosts: [ghost({ x: 120, y: 160 })],
        mazeratShots: [
          shot(FROM_LEFT, RIGHT),
          shot({ x: FROM_LEFT.x, y: H.y + 6 }, RIGHT),
        ],
      });
      let a = arena(setup(`${off}1`));
      let b = arena(setup(`${on}1`));
      const keys: InputState = { ...NO_INPUT, fireX: 1, fireY: 1 };
      for (let t = 1; t <= 40; t++) {
        a = step(a, keys);
        b = step(b, keys);
        expect(plain(b), `tick ${t}`).toEqual(plain(a));
      }
      expect(nestAt(a, H)?.hits).toBe(4);
      expect(nestAt(b, H)?.hits).toBe(3);
    },
  );
});
