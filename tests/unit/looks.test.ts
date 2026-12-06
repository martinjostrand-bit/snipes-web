import { describe, expect, it } from "vitest";
import { createGrid, type Grid, type Point } from "../../src/core/grid";
import { createRng, nextFloat, type Rng } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";
import { findRun, recordingContext, type Shape } from "../recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as sprites from "../../src/render/sprites";
import * as view from "../../src/render/view";

// Spec 3 (Vermazer, Mazerat, Nest, ghost and shots; v0.25), 4.3 and 9.1 WP 11c: when the sprites
// blink, show their eyebrows and open their mouths, and that the view changes nothing in the
// game.
//
// What the sprites look like changes with the ticks that run, never with time or with frames.
// The view keeps it apart from the game, in "looks" made by plain functions in
// src/render/sprites.ts:
//
// - `startLooks(seed)`: the looks when a game starts. `seed` seeds the view's own random
//   generator, in render/, from which every random interval below is drawn; the game's PRNG
//   is never drawn by the view.
// - `tickLooks(looks, state)`: the looks after one more tick has run, given the game state
//   that `step` returned for that tick. Ticks that do not run (a paused game) are never given.
// - `vermazerLook(looks)`: `{ blinking, brows }` for the Vermazer;
//   `mazeratLook(looks, state, i)`: `{ blinking, mouthOpen }` for `state.mazerats[i]`;
//   `ghostLook(looks, state, i)`: `{ blinking }` for `state.ghosts[i]`; where `state` is the
//   state given to the last `tickLooks`. These are what the sprites are drawn with
//   (tests/unit/sprites.test.ts).
// - `drawGame(ctx, state, alpha, looks)` in src/render/view.ts draws the game `alpha` of a
//   tick after `state` with those looks: the Vermazer with `drawVermazer(ctx, state.aim,
//   vermazerLook(looks))`, each mazerat with `drawMazerat(ctx, Mazerat, mazeratLook(...))` and each ghost
//   with `drawGhost(ctx, ghostLook(...))`, each over its drawn position (WP 11b).
//
// Timing (3): something shown for N ticks from tick t is shown in the frames drawn after tick
// t and in the next N - 1 ticks, and ends on tick t + N; something that begins k ticks after
// it ended, or k ticks after tick a, is shown from tick t + N + k, or a + k. A random n to m
// ticks is a whole number drawn uniformly from n to m inclusive. Here "after tick k" is the
// looks given the state of tick k; tick 0 is the new game, the first tick is 1.
//
// - Eyebrows: hidden when a game starts; the first random showing begins a random 180 to 360
//   ticks after the game's first tick (tick 1); each showing lasts 36 ticks; whenever a showing
//   ends, random or from a shot, the next random showing begins a random 180 to 360 ticks
//   later. Every shot the Vermazer fires shows them for 36 ticks from its tick, restarting the
//   36 if they are shown, and cancels any random showing not yet begun.
// - Blinks: 7 ticks each. The Vermazer's begin a random 120 to 300 ticks after its previous blink
//   ended or the game started; a Mazerat's or ghost's after its previous blink ended or after it
//   appeared (the tick on which `step` added it).
// - A Mazerat's mouth opens for 9 ticks from the tick its shot appears (a Mazerat's shot that is
//   new on that tick: `age` 0 or not given, 2.5), and not when its fire chance succeeds but no
//   shot appears.

type Looks = ReturnType<typeof sprites.startLooks>;
type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Mazerat = GameState["mazerats"][number];
type Shot = GameState["shots"][number];

const NEVER = Number.MAX_SAFE_INTEGER; // a nest's wait that never runs out

const BROWS_TICKS = 36;
const BROWS_GAP = [180, 360] as const;
const BLINK_TICKS = 7;
const BLINK_GAP = [120, 300] as const;
const MOUTH_TICKS = 9;

const FIRE_UP: InputState = { ...NO_INPUT, fireY: -1 };
const RIGHT: Dir = [1, 0];
const LEFT: Dir = [-1, 0];

function range(from: number, to: number): number[] {
  const values: number[] = [];
  for (let v = from; v <= to; v++) values.push(v);
  return values;
}

function sorted(values: Iterable<number>): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

// --- Mazes and games -----------------------------------------------------------------------

function grid(width: number, height: number, walls: readonly Point[] = []) {
  const set = new Set(walls.map((w) => `${w.x},${w.y}`));
  return createGrid(width, height, ({ x, y }) =>
    set.has(`${x},${y}`) ? "wall" : "open",
  );
}

// A room with walls along its left and top edges, which wrap round to close it.
function room(width: number, height: number): Grid {
  return createGrid(width, height, ({ x, y }) =>
    x === 0 || y === 0 ? "wall" : "open",
  );
}

// The cells round a box of `w` x `h` cells at `p`.
function ring(p: Point, w: number, h: number): Point[] {
  const cells: Point[] = [];
  for (let y = p.y - 1; y <= p.y + h; y++) {
    for (let x = p.x - 1; x <= p.x + w; x++) {
      if (x < p.x || x >= p.x + w || y < p.y || y >= p.y + h) {
        cells.push({ x, y });
      }
    }
  }
  return cells;
}

// A nest at `p` that never spawns, so that the level goes on.
function idleNest(game: GameState, p: Point) {
  return { ...game.nests[0], x: p.x, y: p.y, hits: 0, wait: NEVER };
}

// The Vermazer alone in a 64 x 48 room, with a nest far from it that never spawns. The Vermazer
// starts in the open and a shot up from it stops at the room's top wall.
function quiet(rngSeed = 1): GameState {
  const game = createGame(1, "A1");
  return {
    ...game,
    maze: room(64, 48),
    nests: [idleNest(game, { x: 40, y: 30 })],
    mazerats: [],
    ghosts: [],
    shots: [],
    mazeratShots: [],
    rng: createRng(rngSeed),
  };
}

// The states from `start` (tick 0) for `ticks` ticks, with `input(k)` held on tick k.
function play(
  start: GameState,
  ticks: number,
  input: (tick: number) => InputState = () => NO_INPUT,
): GameState[] {
  const states = [start];
  for (let k = 1; k <= ticks; k++) states.push(step(states[k - 1], input(k)));
  return states;
}

// Goes on from `states` (whose last state is tick states.length - 1) for `ticks` more ticks.
function more(
  states: readonly GameState[],
  ticks: number,
  input: (tick: number) => InputState = () => NO_INPUT,
): GameState[] {
  const all = [...states];
  const first = all.length;
  for (let k = first; k < first + ticks; k++) {
    all.push(step(all[k - 1], input(k)));
  }
  return all;
}

// Goes on from `states` for `ticks` more ticks, the first of them stepped from `changed`
// instead of from the last state: a test's change to the game between two ticks, which the
// view does not see.
function goOn(
  states: readonly GameState[],
  changed: GameState,
  ticks: number,
  input: (tick: number) => InputState = () => NO_INPUT,
): GameState[] {
  const all = [...states];
  let last = changed;
  for (let i = 0; i < ticks; i++) {
    last = step(last, input(all.length));
    all.push(last);
  }
  return all;
}

// The looks after each of the ticks of `states`: looks[0] when the game starts.
function looksOver(states: readonly GameState[], seed: number): Looks[] {
  const looks = [sprites.startLooks(seed)];
  for (let k = 1; k < states.length; k++) {
    looks.push(sprites.tickLooks(looks[k - 1], states[k]));
  }
  return looks;
}

// Whether the Vermazer's eyebrows are shown, and whether it blinks, after each tick of `states`.
function vermazerFlags(
  states: readonly GameState[],
  seed: number,
): { brows: boolean[]; blinking: boolean[] } {
  let looks = sprites.startLooks(seed);
  const first = sprites.vermazerLook(looks);
  const brows = [first.brows];
  const blinking = [first.blinking];
  for (let k = 1; k < states.length; k++) {
    looks = sprites.tickLooks(looks, states[k]);
    const look = sprites.vermazerLook(looks);
    brows.push(look.brows);
    blinking.push(look.blinking);
  }
  return { brows, blinking };
}

interface Span {
  /** The first tick after which it is shown. */
  readonly begin: number;
  /** The first tick after which it is no longer shown; undefined if it still is at the end. */
  readonly end: number | undefined;
}

// The spans in which `shown` is true, from tick `from` on.
function spans(shown: readonly boolean[], from = 0): Span[] {
  const result: Span[] = [];
  let begin: number | undefined;
  for (let k = from; k < shown.length; k++) {
    if (shown[k] && begin === undefined) begin = k;
    if (!shown[k] && begin !== undefined) {
      result.push({ begin, end: k });
      begin = undefined;
    }
  }
  if (begin !== undefined) result.push({ begin, end: undefined });
  return result;
}

// The gaps from the end of each span to the beginning of the next.
function gaps(all: readonly Span[]): number[] {
  const result: number[] = [];
  for (let i = 1; i < all.length; i++) {
    const end = all[i - 1].end;
    if (end !== undefined) result.push(all[i].begin - end);
  }
  return result;
}

function durations(all: readonly Span[]): number[] {
  return all.flatMap((s) => (s.end === undefined ? [] : [s.end - s.begin]));
}

let quietStates: GameState[] | undefined;

// The quiet game with no key held for 2,200 ticks.
function quietRun(): GameState[] {
  quietStates ??= play(quiet(), 2200);
  return quietStates;
}

// The quiet game with a fire key held on each of the ticks `shots` (and none on others),
// checking that each fires a shot.
function shootingRun(shots: readonly number[], ticks: number): GameState[] {
  const states = play(quiet(), ticks, (k) =>
    shots.includes(k) ? FIRE_UP : NO_INPUT,
  );
  for (const t of shots) {
    expect(states[t].shots.length, `a shot fired on tick ${t}`).toBeGreaterThan(
      states[t - 1].shots.length,
    );
  }
  return states;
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

const KEEPS = [0, 3 / 4] as const; // 2.4: the keep chance succeeds
const SURE = [0, 1 / 4096] as const; // below every fire chance 2.4 can give

// --- Mazerats and ghosts ---------------------------------------------------------------------

// Mazerats that appear on tick 1, one next to each of the nests at `nests` (with a wait of 0,
// so they spawn on the first tick), in a game at `skill` in `maze` with the Vermazer at
// `vermazer`. Returns tick 0 and tick 1. Each Mazerat keeps the identity the game gives it, which
// the view's looks follow; the tests then move the Mazerats by changing their position and
// direction only.
function spawned(
  skill: string,
  maze: Grid,
  vermazer: Point,
  nests: readonly Point[],
): GameState[] {
  const game = createGame(1, skill);
  const start: GameState = {
    ...game,
    maze,
    vermazer: { ...game.vermazer, ...vermazer },
    nests: nests.map((p) => ({ ...game.nests[0], ...p, hits: 0, wait: 0 })),
    mazerats: [],
    ghosts: [],
    shots: [],
    mazeratShots: [],
  };
  const states = play(start, 1);
  expect(states[1].mazerats, "the Mazerats that appear on tick 1").toHaveLength(
    nests.length,
  );
  return states;
}

// `mazerat` moved to `p` going `dir`, taking its next step on the next tick.
function moved(mazerat: Mazerat, p: Point, [dx, dy]: Dir): Mazerat {
  return { ...mazerat, x: p.x, y: p.y, dx, dy, wait: 0 };
}

// A shot of the Vermazer's on the 2 x 2 cells at `p`, so that it hits what it covers there in
// the first stage of the next tick (2.5).
function shotOn(p: Point): Shot {
  return { x: p.x, y: p.y, dx: 0, dy: -1 };
}

// Spec 2.4: a Mazerat's spear half: its left half when it goes down-left, left or up-left.
function spearHalf(s: Mazerat): Point {
  return { x: s.dx < 0 ? s.x : s.x + 2, y: s.y };
}

function isNewShot(s: Shot): boolean {
  return (s.age ?? 0) === 0;
}

// --- Two trapped Mazerats, or two trapped ghosts ----------------------------------------------

// Spec 2.4: Mazerats and ghosts in holes just their size, walled all round, stay put. The
// Vermazer is far from them, so the Mazerats never fire and the ghosts never burst, and nothing
// is ever killed.
const TRAP = 320;
const HOLES: readonly Point[] = [
  { x: 100, y: 100 },
  { x: 100, y: 120 },
];
const trapMaze = grid(
  TRAP,
  TRAP,
  HOLES.flatMap((h) => ring(h, 4, 2)),
);
const FAR = { x: 260, y: 260 };
const GHOSTS_APPEAR = 200; // the tick the trapped Mazerats are turned into ghosts

interface Trapped {
  readonly states: GameState[];
  /** The tick each of the two entities appeared. */
  readonly appeared: readonly number[];
  readonly kind: "mazerat" | "ghost";
}

const trappedRuns = new Map<string, Trapped>();

// Two Mazerats that appear on tick 1 and are put in the holes; or, as ghosts, the same two
// Mazerats hit on their spear halves on tick GHOSTS_APPEAR, which leaves two ghosts in the holes.
// 1,600 ticks.
function trapped(kind: "mazerat" | "ghost"): Trapped {
  const known = trappedRuns.get(kind);
  if (known !== undefined) return known;
  const skill = kind === "mazerat" ? "A9" : "D9";
  const first = spawned(skill, trapMaze, FAR, [
    { x: 200, y: 100 },
    { x: 200, y: 120 },
  ]);
  const tick1 = first[1];
  // From tick 2 on, the Mazerats are in the holes.
  const holed: GameState = {
    ...tick1,
    mazerats: tick1.mazerats.map((s, i) => moved(s, HOLES[i], [s.dx, s.dy])),
    nests: [idleNest(tick1, { x: 40, y: 250 })],
  };
  let states: GameState[];
  if (kind === "mazerat") {
    states = goOn(first, holed, 1599);
  } else {
    states = goOn(first, holed, GHOSTS_APPEAR - 2);
    // A shot of the Vermazer's on each Mazerat's spear half.
    const before = states[GHOSTS_APPEAR - 1];
    states = goOn(
      states,
      {
        ...before,
        shots: [...before.shots, ...before.mazerats.map(spearHalf).map(shotOn)],
      },
      1600 - GHOSTS_APPEAR,
    );
    expect(states[GHOSTS_APPEAR].mazerats, "Mazerats left").toEqual([]);
    expect(states[GHOSTS_APPEAR].ghosts, "ghosts").toHaveLength(2);
  }
  // Nothing is killed after that, and they stay in their holes.
  const last = states.at(-1) as GameState;
  const list = (s: GameState) => (kind === "mazerat" ? s.mazerats : s.ghosts);
  expect(list(last)).toHaveLength(2);
  const from = kind === "mazerat" ? 2 : GHOSTS_APPEAR;
  for (let k = from; k < states.length; k++) {
    expect(list(states[k]), `tick ${k}`).toHaveLength(2);
    list(states[k]).forEach((e, i) => {
      expect(Math.abs(e.x - HOLES[i].x), `tick ${k}`).toBeLessThan(4);
      expect(e.y, `tick ${k}`).toBe(HOLES[i].y);
    });
  }
  expect(last.lives).toBe(tick1.lives);
  const run: Trapped = {
    states,
    appeared: kind === "mazerat" ? [1, 1] : [GHOSTS_APPEAR, GHOSTS_APPEAR],
    kind,
  };
  trappedRuns.set(kind, run);
  return run;
}

// Whether each of the two entities blinks after each tick, from the tick they appeared.
function blinkFlags(run: Trapped, seed: number): boolean[][] {
  const looks = looksOver(run.states, seed);
  const flags: boolean[][] = [[], []];
  for (let k = 0; k < run.states.length; k++) {
    for (const i of [0, 1]) {
      const present = k >= run.appeared[i];
      flags[i].push(
        present &&
          (run.kind === "mazerat"
            ? sprites.mazeratLook(looks[k], run.states[k], i).blinking
            : sprites.ghostLook(looks[k], run.states[k], i).blinking),
      );
    }
  }
  return flags;
}

// ===========================================================================================

describe("3 Presentation: Vermazer — eyebrows, at random", () => {
  it("are hidden when a game starts, and the first random showing begins 180 to 360 ticks after the game's first tick", () => {
    const states = quietRun().slice(0, 400);
    for (let seed = 0; seed < 200; seed++) {
      const { brows } = vermazerFlags(states, seed);
      const [first] = spans(brows);
      expect(brows[0], `seed ${seed}: when the game starts`).toBe(false);
      expect(first, `seed ${seed}`).toBeDefined();
      expect(first.begin - 1, `seed ${seed}`).toBeGreaterThanOrEqual(
        BROWS_GAP[0],
      );
      expect(first.begin - 1, `seed ${seed}`).toBeLessThanOrEqual(BROWS_GAP[1]);
    }
  });

  it("each showing lasts 36 ticks, and the next begins 180 to 360 ticks after it ended", () => {
    const states = quietRun();
    for (let seed = 0; seed < 100; seed++) {
      const all = spans(vermazerFlags(states, seed).brows);
      expect(all.length, `seed ${seed}: showings`).toBeGreaterThanOrEqual(4);
      for (const d of durations(all)) expect(d, `seed ${seed}`).toBe(36);
      for (const g of gaps(all)) {
        expect(g, `seed ${seed}`).toBeGreaterThanOrEqual(BROWS_GAP[0]);
        expect(g, `seed ${seed}`).toBeLessThanOrEqual(BROWS_GAP[1]);
      }
    }
  });
});

describe("3 Presentation: Vermazer — eyebrows on every shot", () => {
  it("a shot shows them for 36 ticks from its tick: after that tick and the next 35, ending on the 36th", () => {
    const t = 30;
    const states = shootingRun([t], 120);
    for (let seed = 0; seed < 50; seed++) {
      const { brows } = vermazerFlags(states, seed);
      for (let k = 0; k <= 120; k++) {
        expect(brows[k], `seed ${seed}, tick ${k}`).toBe(
          k >= t && k < t + BROWS_TICKS,
        );
      }
    }
  });

  it("a shot cancels a random showing not yet begun; the next random showing begins 180 to 360 ticks after the shot's showing ends", () => {
    const t = 30;
    const end = t + BROWS_TICKS;
    const states = shootingRun([t], 900);
    let wouldHaveShown = 0;
    for (let seed = 0; seed < 200; seed++) {
      const all = spans(vermazerFlags(states, seed).brows);
      expect(all[0], `seed ${seed}`).toEqual({ begin: t, end });
      const next = all[1].begin - end;
      expect(next, `seed ${seed}`).toBeGreaterThanOrEqual(BROWS_GAP[0]);
      expect(next, `seed ${seed}`).toBeLessThanOrEqual(BROWS_GAP[1]);
      // Without the shot, the first random showing of this seed.
      const [unshot] = spans(
        vermazerFlags(quietRun().slice(0, 400), seed).brows,
      );
      if (unshot.begin < end + BROWS_GAP[0]) wouldHaveShown++;
    }
    // The test's own check: for some seeds the cancelled showing would have come earlier.
    expect(wouldHaveShown).toBeGreaterThan(0);
  });

  it("a second shot while they are shown restarts the 36 ticks from its tick", () => {
    const states = shootingRun([30, 50], 700);
    for (let seed = 0; seed < 50; seed++) {
      const all = spans(vermazerFlags(states, seed).brows);
      expect(all[0], `seed ${seed}`).toEqual({
        begin: 30,
        end: 50 + BROWS_TICKS,
      });
      const next = all[1].begin - (50 + BROWS_TICKS);
      expect(next, `seed ${seed}`).toBeGreaterThanOrEqual(BROWS_GAP[0]);
      expect(next, `seed ${seed}`).toBeLessThanOrEqual(BROWS_GAP[1]);
    }
  });

  it("a shot during a random showing restarts the 36 ticks from its tick, and the next random showing begins 180 to 360 ticks after that", () => {
    const base = quietRun();
    for (let seed = 0; seed < 20; seed++) {
      const [random] = spans(vermazerFlags(base.slice(0, 400), seed).brows);
      const shot = random.begin + 10;
      const states = more(base.slice(0, shot), 500, (k) =>
        k === shot ? FIRE_UP : NO_INPUT,
      );
      expect(states[shot].shots.length).toBeGreaterThan(0);
      const all = spans(vermazerFlags(states, seed).brows);
      expect(all[0], `seed ${seed}`).toEqual({
        begin: random.begin,
        end: shot + BROWS_TICKS,
      });
      const next = all[1].begin - (shot + BROWS_TICKS);
      expect(next, `seed ${seed}`).toBeGreaterThanOrEqual(BROWS_GAP[0]);
      expect(next, `seed ${seed}`).toBeLessThanOrEqual(BROWS_GAP[1]);
    }
  });

  it("a fire key held without a shot (Space held) shows nothing", () => {
    const states = play(quiet(), 120, (k) =>
      k >= 30 ? { ...FIRE_UP, fast: true } : NO_INPUT,
    );
    expect(states.at(-1)?.shots).toEqual([]);
    for (let seed = 0; seed < 20; seed++) {
      expect(
        vermazerFlags(states, seed).brows.some(Boolean),
        `seed ${seed}`,
      ).toBe(false);
    }
  });
});

describe("3 Presentation: Vermazer — blinking", () => {
  it("does not blink when a game starts; the first blink begins 120 to 300 ticks after the game started", () => {
    // "After the game started": counted from tick 0 (the new game) the first blink begins
    // after tick 120 to 300; counted from its first tick, after tick 121 to 301. The next test
    // checks that a game keeps to one of the two.
    const states = quietRun().slice(0, 400);
    for (let seed = 0; seed < 200; seed++) {
      const { blinking } = vermazerFlags(states, seed);
      expect(blinking[0], `seed ${seed}`).toBe(false);
      const [first] = spans(blinking);
      expect(first.begin, `seed ${seed}`).toBeGreaterThanOrEqual(BLINK_GAP[0]);
      expect(first.begin, `seed ${seed}`).toBeLessThanOrEqual(BLINK_GAP[1] + 1);
    }
  });

  it("each blink lasts 7 ticks, and the next begins 120 to 300 ticks after it ended", () => {
    const states = quietRun();
    for (let seed = 0; seed < 100; seed++) {
      const all = spans(vermazerFlags(states, seed).blinking);
      expect(all.length, `seed ${seed}: blinks`).toBeGreaterThanOrEqual(6);
      for (const d of durations(all)) expect(d, `seed ${seed}`).toBe(7);
      for (const g of gaps(all)) {
        expect(g, `seed ${seed}`).toBeGreaterThanOrEqual(BLINK_GAP[0]);
        expect(g, `seed ${seed}`).toBeLessThanOrEqual(BLINK_GAP[1]);
      }
    }
  });
});

describe("3 Presentation: random intervals take every whole value from n to m", () => {
  it("the first showing of the eyebrows begins after every tick from 181 to 361 (180 to 360 after the first tick)", () => {
    const states = quietRun().slice(0, 362);
    const firsts: number[] = [];
    for (let seed = 0; seed < 3000; seed++) {
      firsts.push(spans(vermazerFlags(states, seed).brows)[0].begin - 1);
    }
    expect(sorted(firsts)).toEqual(range(180, 360));
  }, 120_000);

  it("the gaps between showings of the eyebrows take every value from 180 to 360", () => {
    const states = quietRun();
    const all: number[] = [];
    for (let seed = 0; seed < 600; seed++) {
      all.push(...gaps(spans(vermazerFlags(states, seed).brows)));
    }
    expect(sorted(all)).toEqual(range(180, 360));
  }, 120_000);

  it("the Vermazer's first blink begins 120 to 300 ticks after the game started, every value", () => {
    const states = quietRun().slice(0, 303);
    const firsts: number[] = [];
    for (let seed = 0; seed < 3000; seed++) {
      firsts.push(spans(vermazerFlags(states, seed).blinking)[0].begin);
    }
    const values = sorted(firsts);
    // Counted from tick 0 or from tick 1 (see above), but the same in every game.
    expect([range(120, 300), range(121, 301)]).toContainEqual(values);
  }, 120_000);

  it("the gaps between the Vermazer's blinks take every value from 120 to 300", () => {
    const states = quietRun();
    const all: number[] = [];
    for (let seed = 0; seed < 600; seed++) {
      all.push(...gaps(spans(vermazerFlags(states, seed).blinking)));
    }
    expect(sorted(all)).toEqual(range(120, 300));
  }, 120_000);

  it.each(["mazerat", "ghost"] as const)(
    "a %s's blinks begin every value from 120 to 300 ticks after it appeared or its previous blink ended",
    (kind) => {
      const run = trapped(kind);
      const all: number[] = [];
      for (let seed = 0; seed < 400; seed++) {
        blinkFlags(run, seed).forEach((flags, i) => {
          const blinks = spans(flags);
          all.push(blinks[0].begin - run.appeared[i], ...gaps(blinks));
        });
      }
      expect(sorted(all)).toEqual(range(120, 300));
    },
    120_000,
  );
});

describe("3 Presentation: Mazerat and ghost — blinks", () => {
  it.each(["mazerat", "ghost"] as const)(
    "each %s blinks for 7 ticks, first 120 to 300 ticks after it appeared, then 120 to 300 ticks after its previous blink ended",
    (kind) => {
      const run = trapped(kind);
      for (let seed = 0; seed < 50; seed++) {
        blinkFlags(run, seed).forEach((flags, i) => {
          const what = `seed ${seed}, ${kind} ${i}`;
          const blinks = spans(flags);
          expect(blinks.length, what).toBeGreaterThanOrEqual(4);
          const first = blinks[0].begin - run.appeared[i];
          expect(first, what).toBeGreaterThanOrEqual(BLINK_GAP[0]);
          expect(first, what).toBeLessThanOrEqual(BLINK_GAP[1]);
          for (const d of durations(blinks)) expect(d, what).toBe(BLINK_TICKS);
          for (const g of gaps(blinks)) {
            expect(g, what).toBeGreaterThanOrEqual(BLINK_GAP[0]);
            expect(g, what).toBeLessThanOrEqual(BLINK_GAP[1]);
          }
        });
      }
    },
    60_000,
  );

  it.each(["mazerat", "ghost"] as const)(
    "%ss that appear on the same tick do not blink together",
    (kind) => {
      const run = trapped(kind);
      let together = 0;
      for (let seed = 0; seed < 50; seed++) {
        const [a, b] = blinkFlags(run, seed).map((f) => spans(f)[0].begin);
        if (a === b) together++;
      }
      expect(together).toBeLessThanOrEqual(5);
    },
    60_000,
  );

  it("a ghost's first blink is counted from when the ghost appeared, not from when its Mazerat did", () => {
    // The Mazerats appeared on tick 1 and became ghosts on tick 200.
    const run = trapped("ghost");
    for (let seed = 0; seed < 50; seed++) {
      for (const flags of blinkFlags(run, seed)) {
        const first = spans(flags, GHOSTS_APPEAR)[0].begin;
        expect(first - GHOSTS_APPEAR, `seed ${seed}`).toBeGreaterThanOrEqual(
          BLINK_GAP[0],
        );
      }
    }
  }, 60_000);

  it.each(["mazerat", "ghost"] as const)(
    "a %s's blink stays with it when one before it in the list is killed",
    (kind) => {
      const run = trapped(kind);
      // A seed in which the second blinks while the first does not, from a tick before until
      // after the second's blink.
      for (let seed = 0; seed < 200; seed++) {
        const [one, two] = blinkFlags(run, seed);
        const blink = spans(two).find(
          (s) =>
            s.end !== undefined &&
            s.end + 2 < run.states.length &&
            range(s.begin - 1, s.end + 1).every((k) => !one[k]),
        );
        if (blink === undefined) continue;
        const b = blink.begin;
        // The first is killed by a shot of the Vermazer's on it, in the first stage of tick b + 1.
        const at = run.states[b];
        const list = (s: GameState) =>
          kind === "mazerat" ? s.mazerats : s.ghosts;
        const victim = list(at)[0];
        const states = goOn(
          run.states.slice(0, b + 1),
          { ...at, shots: [...at.shots, shotOn(victim)] },
          BLINK_TICKS + 1,
        );
        const looks = looksOver(states, seed);
        const look = (k: number) =>
          kind === "mazerat"
            ? sprites.mazeratLook(looks[k], states[k], 0)
            : sprites.ghostLook(looks[k], states[k], 0);
        expect(list(states[b + 1]), "one is left").toHaveLength(1);
        expect(list(states[b + 1])[0].y).toBe(HOLES[1].y);
        for (let k = b + 1; k <= b + BLINK_TICKS; k++) {
          expect(look(k).blinking, `seed ${seed}, tick ${k}`).toBe(
            k < blink.end!,
          );
        }
        return;
      }
      throw new Error("No seed with the second blinking alone");
    },
    60_000,
  );
});

describe("3 Presentation: Mazerat — the mouth opens when its shot appears", () => {
  // A Mazerat at S going right keeps on course (the keep chance) to S + (1, 0) on tick 2 and,
  // with the Vermazer straight ahead 20 cells from there, fires right (2.4): its shot appears
  // just outside its footprint.
  const S = { x: 150, y: 150 };
  const VERMAZER_AT = { x: S.x + 21, y: S.y };
  const field = grid(TRAP, TRAP);

  function oneMazerat(maze: Grid): GameState[] {
    const first = spawned("A1", maze, VERMAZER_AT, [{ x: 40, y: 250 }]);
    const tick1 = first[1];
    const ready: GameState = {
      ...tick1,
      mazerats: [moved(tick1.mazerats[0], S, RIGHT)],
      nests: [idleNest(tick1, { x: 40, y: 250 })],
      rng: rngIn(KEEPS, SURE),
    };
    return goOn(first, ready, 10);
  }

  it("opens for 9 ticks from the tick its shot appears: after that tick and the next 8", () => {
    const states = oneMazerat(field);
    // The test's own check: the Mazerat stepped and its shot appeared on tick 2.
    expect(states[2].mazerats[0]).toMatchObject({ x: S.x + 1, y: S.y });
    expect(states[2].mazeratShots.filter(isNewShot)).toHaveLength(1);
    for (let seed = 0; seed < 20; seed++) {
      const looks = looksOver(states, seed);
      for (let k = 1; k <= 11; k++) {
        expect(
          sprites.mazeratLook(looks[k], states[k], 0).mouthOpen,
          `seed ${seed}, tick ${k}`,
        ).toBe(k >= 2 && k < 2 + MOUTH_TICKS);
      }
    }
  });

  it("does not open when the fire chance succeeds but its shot's start position is a wall, so no shot appears", () => {
    // A wall column just right of where the Mazerat ends its step.
    const walled = grid(
      TRAP,
      TRAP,
      range(0, TRAP - 1).map((y) => ({ x: S.x + 5, y })),
    );
    const states = oneMazerat(walled);
    // The test's own check: it stepped and drew the keep chance and the fire chance.
    expect(states[2].mazerats[0]).toMatchObject({ x: S.x + 1, y: S.y });
    expect(drawsUsed(rngIn(KEEPS, SURE), states[2].rng)).toBe(2);
    expect(states[2].mazeratShots).toEqual([]);
    for (let seed = 0; seed < 20; seed++) {
      const looks = looksOver(states, seed);
      for (let k = 1; k <= 11; k++) {
        expect(
          sprites.mazeratLook(looks[k], states[k], 0).mouthOpen,
          `seed ${seed}, tick ${k}`,
        ).toBe(false);
      }
    }
  });

  it("opens only for the Mazerat whose shot appeared, and stays with it when a Mazerat before it is killed", () => {
    // Two Mazerats appear together. The first goes left far from the Vermazer and does not fire;
    // the second goes right at S and fires on tick 2. On tick 3 a shot of the Vermazer's kills
    // the first, so the second is first in the list.
    const first = spawned("A1", field, VERMAZER_AT, [
      { x: 200, y: 100 },
      { x: 200, y: 120 },
    ]);
    const tick1 = first[1];
    const ready: GameState = {
      ...tick1,
      mazerats: [
        moved(tick1.mazerats[0], { x: 60, y: 200 }, LEFT),
        moved(tick1.mazerats[1], S, RIGHT),
      ],
      nests: [idleNest(tick1, { x: 40, y: 250 })],
      rng: rngIn(KEEPS, KEEPS, SURE),
    };
    let states = goOn(first, ready, 1);
    const tick2 = states[2];
    expect(tick2.mazerats[1]).toMatchObject({ x: S.x + 1, y: S.y });
    expect(tick2.mazeratShots.filter(isNewShot)).toHaveLength(1);
    states = goOn(
      states,
      { ...tick2, shots: [...tick2.shots, shotOn(tick2.mazerats[0])] },
      9,
    );
    expect(states[3].mazerats).toHaveLength(1);
    expect(states[3].mazerats[0]).toMatchObject({ x: S.x + 1, y: S.y });
    for (let seed = 0; seed < 20; seed++) {
      const looks = looksOver(states, seed);
      expect(sprites.mazeratLook(looks[2], states[2], 0).mouthOpen).toBe(false);
      expect(sprites.mazeratLook(looks[2], states[2], 1).mouthOpen).toBe(true);
      for (let k = 3; k <= 11; k++) {
        expect(
          sprites.mazeratLook(looks[k], states[k], 0).mouthOpen,
          `seed ${seed}, tick ${k}`,
        ).toBe(k < 2 + MOUTH_TICKS);
      }
    }
  });
});

describe("3 Presentation: the view changes nothing in the game", () => {
  it("tickLooks and drawGame leave the game state as it was, its PRNG included", () => {
    // Mazerats until tick 200, then ghosts.
    const run = trapped("ghost");
    const maze = structuredClone(run.states[0].maze);
    let looks = sprites.startLooks(7);
    for (let k = 1; k < 400; k++) {
      const state = run.states[k];
      // The maze, the same all game long, is compared once, at the end.
      const before = structuredClone({ ...state, maze: null });
      looks = sprites.tickLooks(looks, state);
      sprites.vermazerLook(looks);
      state.mazerats.forEach((_, i) => sprites.mazeratLook(looks, state, i));
      state.ghosts.forEach((_, i) => sprites.ghostLook(looks, state, i));
      view.drawGame(recordingContext().ctx, state, 0.5, looks);
      expect({ ...state, maze: null }, `tick ${k}`).toEqual(before);
    }
    expect(run.states[399].maze).toEqual(maze);
  }, 60_000);

  it("the looks come from the view's own generator: the same looks seed gives the same looks whatever the game's PRNG, and other seeds other looks", () => {
    // The quiet game draws nothing from its PRNG, so two games that differ only in it are the
    // same game.
    const a = play(quiet(1), 800);
    const b = play(quiet(99), 800);
    for (let seed = 0; seed < 10; seed++) {
      expect(vermazerFlags(b, seed), `seed ${seed}`).toEqual(
        vermazerFlags(a, seed),
      );
    }
    const firsts = new Set(
      range(0, 9).map((seed) => spans(vermazerFlags(a, seed).brows)[0].begin),
    );
    expect(firsts.size).toBeGreaterThan(1);
  });

  it("only ticks that run count: drawing any number of frames between ticks changes no look", () => {
    const states = shootingRun([30, 300], 700);
    const seed = 3;
    let once = sprites.startLooks(seed);
    let often = sprites.startLooks(seed);
    for (let k = 1; k < states.length; k++) {
      once = sprites.tickLooks(once, states[k]);
      view.drawGame(recordingContext().ctx, states[k], 0, once);
      often = sprites.tickLooks(often, states[k]);
      for (const alpha of [0, 0.25, 0.5, 0.75, 0.99, 0.99, 0.99]) {
        view.drawGame(recordingContext().ctx, states[k], alpha, often);
      }
      expect(sprites.vermazerLook(often), `tick ${k}`).toEqual(
        sprites.vermazerLook(once),
      );
    }
  }, 60_000);
});

// --- drawGame ------------------------------------------------------------------------------

const CELL = 16;
const VIEW_COLS = 80;
const VIEW_ROWS = 44;

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

// Where `drawGame` draws a footprint of `w` x `h` cells whose drawn top-left cell is `p`, in
// canvas pixels, if all of it is in the view: the view's top-left cell is the origin for the
// Vermazer's drawn position, below the HUD row (3).
function onCanvas(
  state: GameState,
  vermazer: Point,
  p: Point,
  w: number,
  h: number,
): Point | undefined {
  const origin = view.viewOrigin(state.maze, vermazer);
  const col = mod(p.x - origin.x, state.maze.width);
  const row = mod(p.y - origin.y, state.maze.height);
  if (col + w > VIEW_COLS || row + h > VIEW_ROWS) return undefined;
  return { x: col * CELL, y: (row + 1) * CELL };
}

// The shapes `draw` makes with the context's origin at `at`.
function drawnAt(
  at: Point,
  draw: (ctx: CanvasRenderingContext2D) => void,
): Shape[] {
  const rec = recordingContext();
  rec.ctx.translate(at.x, at.y);
  draw(rec.ctx);
  return rec.shapes;
}

interface Seen {
  plain: number;
  brows: number;
  blinking: number;
  mazerats: number;
  mouths: number;
  mazeratBlinks: number;
  ghosts: number;
}

// A game at D5 in a 160 x 120 room, two nests near the Vermazer, the Vermazer firing right now and
// then: checks on every tick that `drawGame` draws the Vermazer, each Mazerat and each ghost in
// the view with its sprite and its looks. Returns what it saw.
function checkDrawGame(seed: number): Seen {
  const game = createGame(seed, "D5");
  const start: GameState = {
    ...game,
    maze: room(160, 120),
    vermazer: { ...game.vermazer, x: 80, y: 60 },
    nests: [
      { ...game.nests[0], x: 96, y: 52, hits: 0, wait: 0 },
      { ...game.nests[0], x: 62, y: 72, hits: 0, wait: 0 },
    ],
    mazerats: [],
    ghosts: [],
    shots: [],
    mazeratShots: [],
  };
  // Firing for 40 ticks of every 120.
  const states = play(start, 420, (k) =>
    k % 120 < 40 ? { ...NO_INPUT, fireX: 1 } : NO_INPUT,
  );
  const looks = looksOver(states, seed);
  const seen: Seen = {
    plain: 0,
    brows: 0,
    blinking: 0,
    mazerats: 0,
    mouths: 0,
    mazeratBlinks: 0,
    ghosts: 0,
  };
  for (let k = 1; k < states.length; k++) {
    const state = states[k];
    const alpha = 0.5;
    const rec = recordingContext();
    view.drawGame(rec.ctx, state, alpha, looks[k]);
    const drawn = view.drawnPositions(state, alpha);
    const expectDrawn = (what: string, run: Shape[]) => {
      expect(run.length, what).toBeGreaterThan(0);
      expect(
        findRun(rec.shapes, run),
        `tick ${k}: ${what}`,
      ).toBeGreaterThanOrEqual(0);
    };
    const vermazerAt = onCanvas(state, drawn.vermazer, drawn.vermazer, 4, 4);
    expect(vermazerAt).toEqual({ x: 38 * CELL, y: 21 * CELL });
    const vermazerLook = sprites.vermazerLook(looks[k]);
    const vermazerRun = drawnAt(vermazerAt as Point, (ctx) =>
      sprites.drawVermazer(ctx, state.aim, vermazerLook),
    );
    if (state.respawn === 0) {
      expectDrawn("the Vermazer", vermazerRun);
      if (vermazerLook.brows) seen.brows++;
      else seen.plain++;
      if (vermazerLook.blinking) seen.blinking++;
    } else {
      // Spec 2.2: not shown while out of play.
      expect(findRun(rec.shapes, vermazerRun), `tick ${k}`).toBe(-1);
    }
    state.mazerats.forEach((mazerat, i) => {
      const at = onCanvas(state, drawn.vermazer, drawn.mazerats[i], 4, 2);
      if (at === undefined) return;
      const look = sprites.mazeratLook(looks[k], state, i);
      expectDrawn(
        `Mazerat ${i}`,
        drawnAt(at, (ctx) => sprites.drawMazerat(ctx, mazerat, look)),
      );
      seen.mazerats++;
      if (look.mouthOpen) seen.mouths++;
      if (look.blinking) seen.mazeratBlinks++;
    });
    state.ghosts.forEach((_, i) => {
      const at = onCanvas(state, drawn.vermazer, drawn.ghosts[i], 2, 2);
      if (at === undefined) return;
      const look = sprites.ghostLook(looks[k], state, i);
      expectDrawn(
        `ghost ${i}`,
        drawnAt(at, (ctx) => sprites.drawGhost(ctx, look)),
      );
      seen.ghosts++;
    });
  }
  return seen;
}

describe("3 Presentation: drawGame draws the sprites with their looks", () => {
  it("draws the Vermazer with its last firing direction and look, and each Mazerat and ghost in the view with its direction and look, over their drawn positions", () => {
    // Games are tried until one shows, on some tick, each look: the Vermazer with and without
    // eyebrows and blinking, a Mazerat with its mouth open, a Mazerat blinking and a ghost.
    for (let seed = 1; seed <= 40; seed++) {
      const seen = checkDrawGame(seed);
      if (Object.values(seen).every((n) => n > 0)) return;
    }
    throw new Error("No game showed every look");
  }, 120_000);
});
