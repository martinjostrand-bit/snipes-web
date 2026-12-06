import { describe, expect, it } from "vitest";
import { cellAt, createGrid, type Grid, type Point } from "../../src/core/grid";
import { levelBonus } from "../../src/core/score";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";

// Spec 2.2, 2.3, 2.5, 2.6, 2.7, 6.2 and 9.1 WP 12: the win condition, the scoring table, the
// level bonus and the lives per digit.
//
// - `state.score` is the Vermazer's score: a whole number, 0 in a new game, that never goes down.
//   It goes up by the 2.7 points, the same at every skill level, for each nest (100) and Mazerat
//   (10) destroyed on a tick on which at least one of the Vermazer's shots hit it, even if a
//   Mazerat's shot made the final hit (a nest's 20th hit, 2.3). One destroyed nest or Mazerat gives
//   its points once, however many shots hit it on that tick. Hits that do not destroy, a nest
//   or Mazerat destroyed only by Mazerats' shots (2.5), a nest whose earlier hits were the Vermazer's
//   but whose final tick was only a Mazerat's shot, the Vermazer's death and shots into walls give
//   nothing. Ghosts come with WP 15.
// - `state.cleared` is true at the end of the first tick on which no nest and no Mazerat is left,
//   whoever's shot removed the last one, also with shots (the Vermazer's or a Mazerat's) still in
//   flight or the Vermazer out of play (2.7, 6.2), and from then on. It is false while any nest
//   or Mazerat is left. A new game has nests, so it is not cleared. 2.7 leaves open the case of a
//   Vermazer with no lives left on the clearing tick (WP 13); no test here clears a level then.
// - `levelBonus(lives, ticks)` in `src/core/score.ts` is the level bonus B(L, T) of 2.7, for L
//   lives (1 or more here) and T ticks: a whole number, at least 0. It never falls when L rises
//   or T falls; it is strictly higher for each extra life; and it is strictly higher for a clear
//   at least 60 ticks faster while both are within the first 18,000 ticks (after that it may
//   stay flat). The formula is WP 18's, so the tests check only these properties. On the tick
//   the level is cleared, the score goes up by levelBonus(state.lives, T) once, on top of that
//   tick's points: `state.lives` is the lives at the end of that tick and T the number of ticks
//   (`step` calls) in the level up to and including that tick, the level's first tick being 1.
//   The bonus is never given again.
// - `createGame(seed, skill).lives` is the digit's number of lives (2.6): 5, 5, 5, 5, 5, 4, 4,
//   3, 2 for digits 1 to 9, whatever the letter.
//
// What follows a cleared level (the next level and its screen) is WP 13's, so the tests only
// check that the level stays cleared and the bonus is not given again while the game is
// stepped on. The games are built from a new game, as in the WP 09 to 11 tests, so the level's
// first `step` is its tick 1. Mazerats are copies of one that has just appeared, so a copy takes
// its first step on the next tick (2.4); shots move before the Mazerats step (4.3), so a shot next
// to a Mazerat kills it on the first tick wherever that Mazerat was going.

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Nest = GameState["nests"][number];
type Mazerat = GameState["mazerats"][number];
type Shot = GameState["shots"][number];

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
const HITS = 20; // the 20th hit destroys a nest (2.3)
const NEST_POINTS = 100; // 2.7
const MAZERAT_POINTS = 10; // 2.7
const FIRE_TICKS = 13; // ticks from one Vermazer's shot to the next (2.5)
const SECOND = 60; // ticks in a second (4.3)
const MINUTE = 60 * SECOND;
const PATIENCE = 10 * MINUTE; // the longest a test waits for a spawn
// Spec 2.6, the digit table: lives for digits 1 to 9.
const LIVES = [5, 5, 5, 5, 5, 4, 4, 3, 2];
const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const MOST_LIVES = Math.max(...LIVES);
const SLOW = 120_000;

const RIGHT: Dir = [1, 0];
const LEFT: Dir = [-1, 0];
const DOWN: Dir = [0, 1];

function cells(box: Box): Point[] {
  const result: Point[] = [];
  for (let dy = 0; dy < box.height; dy++) {
    for (let dx = 0; dx < box.width; dx++) {
      result.push({ x: box.x + dx, y: box.y + dy });
    }
  }
  return result;
}

// Whether the footprint has no wall cell, with wrap-around (2.10).
function clear(maze: Grid, box: Box): boolean {
  return cells(box).every((c) => cellAt(maze, c) === "open");
}

function hold(fireX: Axis, fireY: Axis): InputState {
  return { ...NO_INPUT, fireX, fireY };
}

// A room whose walls are its top row and left column; the grid wraps, so they are also its
// bottom and right walls, and every shot ends at a wall.
const room = createGrid(64, 48, ({ x, y }) =>
  x === 0 || y === 0 ? "wall" : "open",
);

// The places in the room. The Vermazer is far from the nests and Mazerats, and a Mazerat at S or
// S2 is never lined up with it (2.4), so it does not fire at it.
const P = { x: 4, y: 4 };
const H = { x: 40, y: 30 }; // a nest: columns 40 to 43, rows 30 to 33
const H2 = { x: 50, y: 10 }; // another nest, out of every shot's way
const S = { x: 20, y: 30 }; // a Mazerat: columns 20 to 23, rows 30 and 31
const S2 = { x: 20, y: 40 }; // another Mazerat, rows 40 and 41

// Shots that enter a footprint on their first move: from the left (going right) or from the
// right (going left).
function fromLeft(target: Point): Point {
  return { x: target.x - SHOT, y: target.y };
}

function fromRightOfNest(nest: Point): Point {
  return { x: nest.x + NEST, y: nest.y + 1 };
}

function fromRightOfMazerat(s: Point): Point {
  return { x: s.x + MAZERAT_W, y: s.y };
}

let template: Mazerat | undefined;

// A Mazerat that has just appeared, spawned by a lone nest in the room.
function newMazerat(): Mazerat {
  if (template !== undefined) return template;
  const game = createGame(1, "A9");
  let state: GameState = {
    ...game,
    maze: room,
    vermazer: { ...game.vermazer, ...P },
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

// A Mazerat at `p`, that takes its first step on the next tick.
function mazerat(p: Point, [dx, dy]: Dir = RIGHT): Mazerat {
  return { ...newMazerat(), x: p.x, y: p.y, dx, dy, turn: 1 };
}

function shot(p: Point, [dx, dy]: Dir): Shot {
  return { x: p.x, y: p.y, dx, dy };
}

interface Setup {
  readonly maze?: Grid;
  readonly vermazer?: Point;
  readonly nests?: readonly (Point & { readonly hits?: number })[];
  readonly mazerats?: readonly Mazerat[];
  readonly shots?: readonly Shot[];
  readonly mazeratShots?: readonly Shot[];
  readonly lives?: number;
  readonly skill?: string;
}

// A new game at `skill` (A1 if not given) in `maze` (the room if not given) with only what the
// setup names. Nests are copies of a new game's nest. Nothing has been stepped yet, so the time
// taken starts from 0, and so does the score.
function arena(setup: Setup): GameState {
  const game = createGame(1, setup.skill ?? "A1");
  const nest: Nest = game.nests[0];
  return {
    ...game,
    maze: setup.maze ?? room,
    vermazer: { ...game.vermazer, ...(setup.vermazer ?? P) },
    nests: (setup.nests ?? []).map((h) => ({
      ...nest,
      x: h.x,
      y: h.y,
      hits: h.hits ?? 0,
    })),
    mazerats: setup.mazerats ?? [],
    shots: setup.shots ?? [],
    mazeratShots: setup.mazeratShots ?? [],
    lives: setup.lives ?? game.lives,
  };
}

function run(state: GameState, ticks: number, input = NO_INPUT): GameState {
  let current = state;
  for (let t = 0; t < ticks; t++) current = step(current, input);
  return current;
}

// Steps, then takes away the Mazerats and their shots, before they first move, so that a nest
// can wait for a while, or the Vermazer fire, with nothing else happening.
function alone(state: GameState, input: InputState): GameState {
  return { ...step(state, input), mazerats: [], mazeratShots: [] };
}

function quiet(state: GameState): GameState {
  return alone(state, NO_INPUT);
}

// ===========================================================================================

describe("2.7 Levels and scoring: a new game", () => {
  it.each(["A1", "C3", "M5", "W7", "Z9"])(
    "starts at %s with a score of 0, not cleared",
    (skill) => {
      const game = createGame(42, skill);
      expect(game.score).toBe(0);
      expect(game.cleared).toBe(false);
    },
  );

  it("starts without a skill level with a score of 0, not cleared", () => {
    const game = createGame(42);
    expect(game.score).toBe(0);
    expect(game.cleared).toBe(false);
  });

  it("keeps the score and the cleared mark in plain data that can be copied", () => {
    const state = run(createGame(7), 10);
    expect(structuredClone(state)).toEqual(state);
    expect(state.score).toBe(0);
    expect(state.cleared).toBe(false);
  });

  it("is not cleared after a minute of standing still among the nests", () => {
    let state = createGame(3, "A1");
    for (let tick = 1; tick <= MINUTE; tick++) {
      state = step(state, NO_INPUT);
      expect(state.cleared, `tick ${tick}`).toBe(false);
    }
    expect(state.score).toBe(0);
  });
});

describe("2.7 Levels and scoring: points per event", () => {
  it("gives 100 when the Vermazer's shot destroys a nest with its 20th hit", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 1 }, H2],
      shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests.map((h) => ({ x: h.x, y: h.y }))).toEqual([H2]);
    expect(after.score).toBe(NEST_POINTS);
  });

  it.each(Array.from({ length: HITS - 1 }, (_, k) => k))(
    "gives nothing for a hit on a nest that has taken %d hits, which it survives",
    (k) => {
      const state = arena({
        nests: [{ ...H, hits: k }],
        shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
      });
      const after = step(state, NO_INPUT);
      expect(after.nests).toHaveLength(1);
      expect(after.nests[0].hits).toBe(k + 1);
      expect(after.score).toBe(0);
    },
  );

  it("gives 100 once when two of the Vermazer's shots enter a nest with 19 hits on one tick", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 1 }, H2],
      shots: [
        shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT),
        shot(fromRightOfNest(H), LEFT),
      ],
    });
    const after = step(state, NO_INPUT);
    expect(after.shots).toEqual([]);
    expect(after.nests).toHaveLength(1);
    expect(after.score).toBe(NEST_POINTS);
  });

  it("gives 100 for each nest destroyed, adding up over the game", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 1 }, { ...H2, hits: HITS - 1 }, S2],
      shots: [
        shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT),
        shot(fromLeft({ x: H2.x, y: H2.y }), RIGHT),
      ],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toHaveLength(1);
    expect(after.score).toBe(2 * NEST_POINTS);
  });

  it("gives 10 when the Vermazer's shot kills a Mazerat", () => {
    const state = arena({
      nests: [H2],
      mazerats: [mazerat(S)],
      shots: [shot(fromLeft(S), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.score).toBe(MAZERAT_POINTS);
  });

  it("gives 10 for each Mazerat killed on one tick", () => {
    const state = arena({
      nests: [H2],
      mazerats: [mazerat(S), mazerat(S2)],
      shots: [shot(fromLeft(S), RIGHT), shot(fromLeft(S2), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.score).toBe(2 * MAZERAT_POINTS);
  });

  it("gives 110 for a nest and a Mazerat on one tick, keeping the score already made", () => {
    const state = {
      ...arena({
        nests: [{ ...H, hits: HITS - 1 }, H2],
        mazerats: [mazerat(S)],
        shots: [
          shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT),
          shot(fromLeft(S), RIGHT),
        ],
      }),
      score: 1230,
    };
    const after = step(state, NO_INPUT);
    expect(after.nests).toHaveLength(1);
    expect(after.mazerats).toEqual([]);
    expect(after.score).toBe(1230 + NEST_POINTS + MAZERAT_POINTS);
  });

  it("gives 100 for a nest destroyed by shots the Vermazer fires, through the keys", () => {
    // The Vermazer fires right; the shot appears just right of its footprint over its middle two
    // rows (2.10) and enters the nest, 2 cells further on, on its first move.
    const centre = { x: 30, y: 22 };
    const nest = { x: centre.x + VERMAZER + SHOT, y: centre.y + 1 };
    let state = arena({
      vermazer: centre,
      nests: [{ ...nest, hits: HITS - 2 }, H2],
    });
    const scores: number[] = [];
    for (let tick = 0; tick < 2 * FIRE_TICKS; tick++) {
      state = alone(state, hold(1, 0));
      scores.push(state.score);
    }
    expect(state.nests).toHaveLength(1);
    // The 19th hit gave nothing; the 20th, from the second shot, gave 100.
    expect(scores.slice(0, FIRE_TICKS)).toEqual(
      new Array<number>(FIRE_TICKS).fill(0),
    );
    expect(state.score).toBe(NEST_POINTS);
  });

  it("gives nothing for shots that only hit walls", () => {
    let state = arena({ nests: [H] });
    for (const [fx, fy] of [
      [-1, 0],
      [0, -1],
      [-1, -1],
    ] as const) {
      for (let t = 0; t < 3 * FIRE_TICKS; t++)
        state = alone(state, hold(fx, fy));
    }
    for (let t = 0; t < SECOND; t++) state = quiet(state);
    expect(state.shots).toEqual([]);
    expect(state.score).toBe(0);
  });

  it("takes nothing away when the Vermazer dies", () => {
    // A Mazerat's shot that enters the Vermazer's footprint on its first move kills it (2.2).
    const centre = { x: 30, y: 22 };
    const state = {
      ...arena({
        vermazer: centre,
        nests: [H2],
        mazeratShots: [shot({ x: centre.x - SHOT, y: centre.y + 1 }, RIGHT)],
      }),
      score: 470,
    };
    const after = step(state, NO_INPUT);
    expect(after.lives).toBe(state.lives - 1);
    expect(after.respawn).toBeGreaterThan(0);
    expect(after.score).toBe(470);
    // Nor while it waits to come back.
    expect(run(after, SECOND).score).toBe(470);
  });
});

describe("2.5 Bullets / 2.7 Levels and scoring: Mazerat shots give no points", () => {
  it("gives nothing when a Mazerat's shot destroys a nest", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 1 }, H2],
      mazeratShots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toHaveLength(1);
    expect(after.score).toBe(0);
  });

  it("gives nothing for a Mazerat's shot that hits a nest it does not destroy", () => {
    const state = arena({
      nests: [H],
      mazeratShots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests[0].hits).toBe(1);
    expect(after.score).toBe(0);
  });

  it("gives nothing when a Mazerat's shot kills a Mazerat", () => {
    const state = arena({
      nests: [H2],
      mazerats: [mazerat(S)],
      mazeratShots: [shot(fromLeft(S), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.score).toBe(0);
  });

  it("gives the Vermazer's points but not the Mazerat's on the same tick", () => {
    // The Vermazer's shot kills one Mazerat and a Mazerat's shot the other; the Vermazer's shot
    // destroys one nest and a Mazerat's shot the other.
    const state = arena({
      nests: [
        { ...H, hits: HITS - 1 },
        { ...H2, hits: HITS - 1 },
        { x: 50, y: 40 },
      ],
      mazerats: [mazerat(S), mazerat(S2)],
      shots: [
        shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT),
        shot(fromLeft(S2), RIGHT),
      ],
      mazeratShots: [
        shot(fromLeft({ x: H2.x, y: H2.y }), RIGHT),
        shot(fromLeft(S), RIGHT),
      ],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toHaveLength(1);
    expect(after.mazerats).toEqual([]);
    expect(after.score).toBe(NEST_POINTS + MAZERAT_POINTS);
  });

  it("gives nothing when two Mazerats' shots destroy a nest on one tick", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 2 }, H2],
      mazeratShots: [
        shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT),
        shot(fromRightOfNest(H), LEFT),
      ],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toHaveLength(1);
    expect(after.score).toBe(0);
  });

  it("gives nothing when the Vermazer's hit was on an earlier tick than a Mazerat's final one", () => {
    // The Vermazer's shot gives the nest its 19th hit; on the next tick a Mazerat's shot gives it
    // the 20th, with no Vermazer's shot hitting it on that tick.
    let state = arena({
      nests: [{ ...H, hits: HITS - 2 }, H2],
      shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    });
    state = step(state, NO_INPUT);
    expect(state.nests[0]).toMatchObject({ ...H, hits: HITS - 1 });
    expect(state.score).toBe(0);
    state = {
      ...state,
      mazeratShots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    };
    state = step(state, NO_INPUT);
    expect(state.nests).toHaveLength(1);
    expect(state.score).toBe(0);
  });
});

describe("2.7 Levels and scoring: who scores when a Vermazer's shot and a Mazerat's shot hit on one tick", () => {
  // The Vermazer's shot enters from one side and a Mazerat's shot from the other, on the same move.
  it("gives 100 for a nest with 18 hits that takes one of each", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 2 }, H2],
      shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
      mazeratShots: [shot(fromRightOfNest(H), LEFT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests.map((h) => ({ x: h.x, y: h.y }))).toEqual([H2]);
    expect(after.shots).toEqual([]);
    expect(after.mazeratShots).toEqual([]);
    expect(after.score).toBe(NEST_POINTS);
  });

  it("gives 100 for a nest with 18 hits that takes one of each, the Mazerat's from the left", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 2 }, H2],
      shots: [shot(fromRightOfNest(H), LEFT)],
      mazeratShots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toHaveLength(1);
    expect(after.score).toBe(NEST_POINTS);
  });

  it("gives 100 once for a nest with 19 hits that takes one of each", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 1 }, H2],
      shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
      mazeratShots: [shot(fromRightOfNest(H), LEFT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toHaveLength(1);
    expect(after.score).toBe(NEST_POINTS);
  });

  it("gives 100 once for a nest with 18 hits that takes two of the Vermazer's and one Mazerat's", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 2 }, H2],
      shots: [
        shot(fromLeft({ x: H.x, y: H.y }), RIGHT),
        shot(fromLeft({ x: H.x, y: H.y + 2 }), RIGHT),
      ],
      mazeratShots: [shot(fromRightOfNest(H), LEFT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toHaveLength(1);
    expect(after.score).toBe(NEST_POINTS);
  });

  it("gives 10 once for a Mazerat that both shots hit", () => {
    const state = arena({
      nests: [H2],
      mazerats: [mazerat(S)],
      shots: [shot(fromLeft(S), RIGHT)],
      mazeratShots: [shot(fromRightOfMazerat(S), LEFT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.shots).toEqual([]);
    expect(after.mazeratShots).toEqual([]);
    expect(after.score).toBe(MAZERAT_POINTS);
  });

  it("gives 10 once for a Mazerat that both shots hit, the Mazerat's from the left", () => {
    const state = arena({
      nests: [H2],
      mazerats: [mazerat(S)],
      shots: [shot(fromRightOfMazerat(S), LEFT)],
      mazeratShots: [shot(fromLeft(S), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.score).toBe(MAZERAT_POINTS);
  });

  it("adds the bonus when such a hit clears the level", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 2 }],
      mazerats: [mazerat(S)],
      shots: [
        shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT),
        shot(fromLeft(S), RIGHT),
      ],
      mazeratShots: [
        shot(fromRightOfNest(H), LEFT),
        shot(fromRightOfMazerat(S), LEFT),
      ],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toEqual([]);
    expect(after.mazerats).toEqual([]);
    expect(after.cleared).toBe(true);
    expect(after.score).toBe(
      NEST_POINTS + MAZERAT_POINTS + levelBonus(after.lives, 1),
    );
  });
});

describe("2.7 Levels and scoring: points and bonus the same for every letter and digit", () => {
  // Each skill level gets the same scene: on the first tick the Vermazer's shots destroy a nest
  // with 19 hits and kill a Mazerat. With a second nest the level goes on; without, it is cleared.

  function scene(skill: string, last: boolean, lives?: number): GameState {
    return arena({
      skill,
      lives,
      nests: last ? [{ ...H, hits: HITS - 1 }] : [{ ...H, hits: HITS - 1 }, H2],
      mazerats: [mazerat(S)],
      shots: [
        shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT),
        shot(fromLeft(S), RIGHT),
      ],
    });
  }

  // Each digit is its own test, every letter in it, so that no test runs long.
  it.each(DIGITS)(
    "gives 110 for a nest and a Mazerat at every letter, digit %d",
    (digit) => {
      for (const letter of LETTERS) {
        const skill = `${letter}${digit}`;
        const after = step(scene(skill, false), NO_INPUT);
        expect(after.cleared, skill).toBe(false);
        expect(after.score, skill).toBe(NEST_POINTS + MAZERAT_POINTS);
      }
    },
    SLOW,
  );

  it.each(DIGITS)(
    "gives the same bonus for the same lives and time at every letter, digit %d",
    (digit) => {
      for (const letter of LETTERS) {
        const skill = `${letter}${digit}`;
        const after = step(scene(skill, true, 3), NO_INPUT);
        expect(after.cleared, skill).toBe(true);
        expect(after.lives, skill).toBe(3);
        expect(after.score, skill).toBe(
          NEST_POINTS + MAZERAT_POINTS + levelBonus(3, 1),
        );
      }
    },
    SLOW,
  );

  it.each(DIGITS)(
    "gives the bonus from the digit's own lives at every letter, digit %d",
    (digit) => {
      const lives = LIVES[digit - 1];
      for (const letter of LETTERS) {
        const skill = `${letter}${digit}`;
        const after = step(scene(skill, true), NO_INPUT);
        expect(after.cleared, skill).toBe(true);
        expect(after.lives, skill).toBe(lives);
        expect(after.score, skill).toBe(
          NEST_POINTS + MAZERAT_POINTS + levelBonus(lives, 1),
        );
      }
    },
    SLOW,
  );
});

describe("2.7 Levels and scoring: cleared exactly when no nest and no Mazerat is left (6.2)", () => {
  it("is not cleared while a nest is left, with no Mazerats", () => {
    let state = arena({ nests: [H] });
    for (let tick = 1; tick <= SECOND; tick++) {
      state = quiet(state);
      expect(state.cleared, `tick ${tick}`).toBe(false);
    }
  });

  it("is not cleared while a Mazerat is left, with no nests", () => {
    let state = arena({ mazerats: [mazerat(S)] });
    for (let tick = 1; tick <= SECOND; tick++) {
      state = step(state, NO_INPUT);
      expect(state.mazerats, `tick ${tick}`).toHaveLength(1);
      expect(state.cleared, `tick ${tick}`).toBe(false);
    }
    expect(state.score).toBe(0);
  });

  it("is not cleared when one of two nests is destroyed", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 1 }, H2],
      shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toHaveLength(1);
    expect(after.cleared).toBe(false);
  });

  it("is not cleared when the last nest is destroyed while a Mazerat is left, and gives no bonus", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 1 }],
      mazerats: [mazerat(S)],
      shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    });
    let after = step(state, NO_INPUT);
    expect(after.nests).toEqual([]);
    expect(after.mazerats).toHaveLength(1);
    expect(after.cleared).toBe(false);
    expect(after.score).toBe(NEST_POINTS);
    // No nest is left to spawn, and the Mazerat is still there a while later.
    for (let tick = 2; tick <= 20; tick++) {
      after = step(after, NO_INPUT);
      expect(after.mazerats, `tick ${tick}`).toHaveLength(1);
      expect(after.cleared, `tick ${tick}`).toBe(false);
    }
    expect(after.score).toBe(NEST_POINTS);
  });

  it("is not cleared when one of two Mazerats is killed", () => {
    const state = arena({
      mazerats: [mazerat(S), mazerat(S2)],
      shots: [shot(fromLeft(S), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toHaveLength(1);
    expect(after.cleared).toBe(false);
    expect(after.score).toBe(MAZERAT_POINTS);
  });

  it("is cleared on the tick the Vermazer's shot destroys the last nest, with no Mazerats", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 1 }],
      shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toEqual([]);
    expect(after.mazerats).toEqual([]);
    expect(after.cleared).toBe(true);
  });

  it("is cleared on the tick the Vermazer's shot kills the last Mazerat, with no nests", () => {
    const state = arena({
      mazerats: [mazerat(S)],
      shots: [shot(fromLeft(S), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.cleared).toBe(true);
  });

  it("is cleared when the last nest and the last Mazerat go on the same tick", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 1 }],
      mazerats: [mazerat(S)],
      shots: [
        shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT),
        shot(fromLeft(S), RIGHT),
      ],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toEqual([]);
    expect(after.mazerats).toEqual([]);
    expect(after.cleared).toBe(true);
  });

  it("is cleared when a Mazerat's shot destroys the last nest (2.5: it counts toward clearing)", () => {
    const state = arena({
      nests: [{ ...H, hits: HITS - 1 }],
      mazeratShots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.nests).toEqual([]);
    expect(after.cleared).toBe(true);
  });

  it("is cleared when a Mazerat's shot kills the last Mazerat", () => {
    const state = arena({
      mazerats: [mazerat(S)],
      mazeratShots: [shot(fromLeft(S), RIGHT)],
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.cleared).toBe(true);
  });

  it("is cleared with a Vermazer's shot still in flight", () => {
    const state = arena({
      mazerats: [mazerat(S)],
      shots: [shot(fromLeft(S), RIGHT), shot({ x: 10, y: 20 }, DOWN)],
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.shots).toHaveLength(1);
    expect(after.cleared).toBe(true);
  });

  it("is cleared with a Mazerat's shot still in flight (6.2: no nests, Mazerats or ghosts)", () => {
    const state = arena({
      mazerats: [mazerat(S)],
      shots: [shot(fromLeft(S), RIGHT)],
      mazeratShots: [shot({ x: 10, y: 20 }, DOWN)],
    });
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.mazeratShots).toHaveLength(1);
    expect(after.cleared).toBe(true);
  });

  it("is cleared while the Vermazer is out of play, waiting to come back", () => {
    const state = {
      ...arena({ mazerats: [mazerat(S)], shots: [shot(fromLeft(S), RIGHT)] }),
      respawn: SECOND,
    };
    const after = step(state, NO_INPUT);
    expect(after.mazerats).toEqual([]);
    expect(after.respawn).toBeGreaterThan(0);
    expect(after.cleared).toBe(true);
  });

  it("marks a level with no nests and no Mazerats cleared after one tick (6.2)", () => {
    const after = step(arena({}), NO_INPUT);
    expect(after.nests).toEqual([]);
    expect(after.mazerats).toEqual([]);
    expect(after.cleared).toBe(true);
  });

  it("stays cleared while the game is stepped on, moving and firing", () => {
    let state = step(
      arena({
        nests: [{ ...H, hits: HITS - 1 }],
        shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
      }),
      NO_INPUT,
    );
    expect(state.cleared).toBe(true);
    const inputs: InputState[] = [
      NO_INPUT,
      { ...NO_INPUT, moveX: 1, fireX: 1 },
      { ...NO_INPUT, moveY: 1, fireY: 1, fast: true },
      { ...NO_INPUT, moveX: -1, moveY: -1, fireX: -1, fireY: 1 },
    ];
    for (const [i, input] of inputs.entries()) {
      for (let t = 0; t < 2 * SECOND; t++) {
        state = step(state, input);
        expect(state.cleared, `input ${i}, tick ${t}`).toBe(true);
      }
    }
  });

  it("is cleared in a generated maze when the Vermazer destroys the last nest", () => {
    // The Vermazer is at its start, 5 open cells from its block's left wall and 3 from its top
    // wall (2.10). The block has 15 x 11 open cells, so a nest fits right of the place where the
    // Vermazer's shot to the right appears.
    const game = createGame(5, "A1");
    const p = game.vermazer;
    const nest = { x: p.x + VERMAZER + SHOT, y: p.y + 1 };
    expect(clear(game.maze, { ...nest, width: NEST, height: NEST })).toBe(true);
    let state: GameState = {
      ...game,
      nests: [{ ...game.nests[0], ...nest, hits: HITS - 1 }],
      mazerats: [],
    };
    state = step(state, hold(1, 0));
    expect(state.cleared).toBe(false);
    expect(state.shots).toHaveLength(1);
    state = step(state, NO_INPUT);
    expect(state.nests).toEqual([]);
    expect(state.cleared).toBe(true);
    expect(state.score).toBe(NEST_POINTS + levelBonus(state.lives, 2));
  });
});

describe("2.7 Levels and scoring: the level bonus, levelBonus(lives, ticks)", () => {
  // L is 1 or more: a level cleared by a Vermazer with no lives left is open (2.7, WP 13). T
  // counts the level's ticks from 1.
  const LIVES_LEFT = [1, 2, 3, 4, 5];
  const WINDOW = 18_000; // 2.7: the first 5 minutes, in which a faster clear always gives more
  const FASTER = 60; // 2.7: how much faster, in ticks, a clear must be to give strictly more
  const TIMES = [
    1,
    2,
    SECOND,
    10 * SECOND,
    MINUTE,
    3 * MINUTE,
    WINDOW - FASTER,
    WINDOW - 1,
    WINDOW,
    WINDOW + 1,
    10 * MINUTE,
    30 * MINUTE,
    60 * MINUTE,
    10 * 60 * MINUTE,
  ];

  // The pairs (lives, ticks) for which `wrong` is true, at most 10 of them.
  function where(
    wrong: (lives: number, ticks: number) => boolean,
    last: number,
  ): string[] {
    const found: string[] = [];
    for (const lives of LIVES_LEFT) {
      for (let ticks = 1; ticks <= last && found.length < 10; ticks++) {
        if (wrong(lives, ticks)) found.push(`${lives} lives, ${ticks} ticks`);
      }
    }
    return found;
  }

  it("is a whole number, at least 0", () => {
    for (const lives of LIVES_LEFT) {
      for (const ticks of TIMES) {
        const bonus = levelBonus(lives, ticks);
        expect(Number.isInteger(bonus), `${lives} lives, ${ticks} ticks`).toBe(
          true,
        );
        expect(bonus, `${lives} lives, ${ticks} ticks`).toBeGreaterThanOrEqual(
          0,
        );
      }
    }
    expect(
      where(
        (l, t) => !Number.isInteger(levelBonus(l, t)) || levelBonus(l, t) < 0,
        WINDOW + FASTER,
      ),
    ).toEqual([]);
  });

  it("rises with each extra life, at every time", () => {
    for (const ticks of TIMES) {
      for (let lives = 2; lives <= MOST_LIVES; lives++) {
        expect(
          levelBonus(lives, ticks),
          `${lives} lives, ${ticks} ticks`,
        ).toBeGreaterThan(levelBonus(lives - 1, ticks));
      }
    }
  });

  it("never falls for a faster clear, tick by tick in the first 10 minutes", () => {
    expect(
      where((l, t) => levelBonus(l, t) < levelBonus(l, t + 1), 2 * WINDOW),
    ).toEqual([]);
  });

  it("never falls for a faster clear, after that too", () => {
    for (const lives of LIVES_LEFT) {
      for (let i = 1; i < TIMES.length; i++) {
        expect(
          levelBonus(lives, TIMES[i]),
          `${lives} lives, ${TIMES[i]} ticks`,
        ).toBeLessThanOrEqual(levelBonus(lives, TIMES[i - 1]));
      }
    }
  });

  it("is strictly higher for a clear 60 ticks faster, both within the first 18,000 ticks", () => {
    // With the check above, this covers every pair of clears at least 60 ticks apart in the
    // window.
    expect(
      where(
        (l, t) => levelBonus(l, t) <= levelBonus(l, t + FASTER),
        WINDOW - FASTER,
      ),
    ).toEqual([]);
  });

  it("is strictly higher for the fastest clear than for one at the end of the window", () => {
    for (const lives of LIVES_LEFT) {
      expect(levelBonus(lives, 1), `${lives} lives`).toBeGreaterThan(
        levelBonus(lives, WINDOW),
      );
    }
  });

  it("is the same for the same lives and time", () => {
    expect(levelBonus(3, 1234)).toBe(levelBonus(3, 1234));
  });
});

describe("2.7 Levels and scoring: the bonus is given once, when the level is cleared", () => {
  // A lone nest with 19 hits waits `wait` ticks; then a Vermazer's shot destroys it on the next
  // tick, which clears the level on its tick T = wait + 1.
  function clearAfter(wait: number, lives: number): GameState {
    let state = arena({ nests: [{ ...H, hits: HITS - 1 }], lives });
    for (let tick = 0; tick < wait; tick++) state = quiet(state);
    expect(state.nests).toHaveLength(1);
    expect(state.cleared).toBe(false);
    expect(state.score).toBe(0);
    state = {
      ...state,
      shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    };
    const after = step(state, NO_INPUT);
    expect(after.nests).toEqual([]);
    expect(after.cleared).toBe(true);
    expect(after.lives).toBe(lives);
    return after;
  }

  it("adds the bonus to the nest's points on the tick a nest clears the level", () => {
    const after = clearAfter(0, 5);
    expect(after.score).toBe(NEST_POINTS + levelBonus(5, 1));
  });

  it("adds the bonus to the Mazerat's points on the tick a Mazerat clears the level", () => {
    const after = step(
      arena({ mazerats: [mazerat(S)], shots: [shot(fromLeft(S), RIGHT)] }),
      NO_INPUT,
    );
    expect(after.cleared).toBe(true);
    expect(after.score).toBe(MAZERAT_POINTS + levelBonus(after.lives, 1));
  });

  it("gives only the bonus when a Mazerat's shot clears the level", () => {
    const nest = step(
      arena({
        nests: [{ ...H, hits: HITS - 1 }],
        mazeratShots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
      }),
      NO_INPUT,
    );
    expect(nest.cleared).toBe(true);
    expect(nest.score).toBe(levelBonus(nest.lives, 1));

    const mazeratKilled = step(
      arena({
        mazerats: [mazerat(S)],
        mazeratShots: [shot(fromLeft(S), RIGHT)],
      }),
      NO_INPUT,
    );
    expect(mazeratKilled.cleared).toBe(true);
    expect(mazeratKilled.score).toBe(levelBonus(mazeratKilled.lives, 1));
  });

  it("uses the lives left", () => {
    expect(levelBonus(5, SECOND)).toBeGreaterThan(levelBonus(2, SECOND));
    expect(clearAfter(SECOND - 1, 5).score).toBe(
      NEST_POINTS + levelBonus(5, SECOND),
    );
    expect(clearAfter(SECOND - 1, 2).score).toBe(
      NEST_POINTS + levelBonus(2, SECOND),
    );
  });

  it("uses the time taken: the ticks of the level up to and including the clearing one", () => {
    expect(levelBonus(5, SECOND)).toBeGreaterThan(levelBonus(5, 5 * MINUTE));
    expect(clearAfter(5 * MINUTE - 1, 5).score).toBe(
      NEST_POINTS + levelBonus(5, 5 * MINUTE),
    );
    expect(clearAfter(3 * MINUTE - 1, 4).score).toBe(
      NEST_POINTS + levelBonus(4, 3 * MINUTE),
    );
  });

  it("is given after the last Mazerat, not when the last nest goes before it", () => {
    let state = arena({
      nests: [{ ...H, hits: HITS - 1 }],
      mazerats: [mazerat(S)],
      shots: [shot(fromLeft({ x: H.x, y: H.y + 1 }), RIGHT)],
    });
    state = step(state, NO_INPUT);
    expect(state.cleared).toBe(false);
    expect(state.score).toBe(NEST_POINTS);
    const ticks = 30;
    state = run(state, ticks - 2);
    expect(state.mazerats).toHaveLength(1);
    expect(state.score).toBe(NEST_POINTS);
    // A Vermazer's shot just left of where the Mazerat now is kills it on the next tick.
    state = { ...state, shots: [shot(fromLeft(state.mazerats[0]), RIGHT)] };
    state = step(state, NO_INPUT);
    expect(state.mazerats).toEqual([]);
    expect(state.cleared).toBe(true);
    expect(state.score).toBe(
      NEST_POINTS + MAZERAT_POINTS + levelBonus(state.lives, ticks),
    );
  });

  it("is never given again on later ticks", () => {
    let state = clearAfter(0, 5);
    const score = state.score;
    for (const input of [
      NO_INPUT,
      hold(1, 0),
      hold(-1, 1),
      { ...NO_INPUT, moveX: 1 as const, moveY: 1 as const },
    ]) {
      for (let t = 0; t < 3 * SECOND; t++) {
        state = step(state, input);
        expect(state.score).toBe(score);
      }
    }
    expect(state.cleared).toBe(true);
  });
});

describe("2.6 Skill level: the digit sets the lives", () => {
  it.each(DIGITS)(
    "digit %d, every letter",
    (digit) => {
      for (const letter of LETTERS) {
        const skill = `${letter}${digit}`;
        expect(createGame(9, skill).lives, skill).toBe(LIVES[digit - 1]);
      }
    },
    SLOW,
  );

  it("does not depend on the seed", () => {
    for (const seed of [0, 1, 77, 2 ** 32 - 1]) {
      for (const digit of DIGITS) {
        expect(createGame(seed, `B${digit}`).lives).toBe(LIVES[digit - 1]);
      }
    }
  });

  it("gives a game without a skill level the lives of a digit", () => {
    expect(LIVES).toContain(createGame(42).lives);
  });

  it.each([
    ["A6", 4],
    ["M8", 3],
    ["Z9", 2],
  ] as const)("at %s, a death leaves one life fewer", (skill, lives) => {
    const centre = { x: 30, y: 22 };
    const game = createGame(1, skill);
    expect(game.lives).toBe(lives);
    const state: GameState = {
      ...game,
      maze: room,
      vermazer: { ...game.vermazer, ...centre },
      nests: [{ ...game.nests[0], ...H2, hits: 0 }],
      mazerats: [],
      shots: [],
      mazeratShots: [shot({ x: centre.x - SHOT, y: centre.y + 1 }, RIGHT)],
    };
    const after = step(state, NO_INPUT);
    expect(after.lives).toBe(lives - 1);
  });
});

// Guards on the test's own places: every footprint and shot start used above is open.
describe("2.10 Sizes: the places the scoring tests use", () => {
  it("are open in the room", () => {
    for (const h of [H, H2, { x: 50, y: 40 }]) {
      expect(clear(room, { ...h, width: NEST, height: NEST })).toBe(true);
    }
    for (const s of [S, S2]) {
      expect(clear(room, { ...s, width: MAZERAT_W, height: MAZERAT_H })).toBe(
        true,
      );
      expect(clear(room, { ...fromLeft(s), width: SHOT, height: SHOT })).toBe(
        true,
      );
    }
    expect(clear(room, { ...P, width: VERMAZER, height: VERMAZER })).toBe(true);
  });
});
