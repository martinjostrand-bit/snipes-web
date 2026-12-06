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
// A namespace import, so that a missing export fails these tests one by one, not the file.
import * as view from "../../src/render/view";

// Spec 3 (Motion) and 9.1 WP 11b: the game logic moves in whole cells, but the screen shows
// smooth motion.
//
// `drawnPositions(state, alpha)` in src/render/view.ts gives where everything in `state` is
// drawn, `alpha` (0 <= alpha < 1) of a tick after `step` made `state`: the fraction of the
// tick that has passed, as `carriedMs / TICK_MS` after `advance` (4.3). It returns
// `{ vermazer, mazerats, shots, mazeratShots }`: the drawn top-left cell of the Vermazer's footprint
// and one point per entry of `state.mazerats`, `state.shots` and `state.mazeratShots`, in their
// order, in maze cells that may be fractional. Points are compared modulo the maze's size,
// so a drawn point may or may not be wrapped into the grid. It does not change `state`.
//
// What the tests expect, from spec 3:
// - The Vermazer and each Mazerat slide at an even speed from the cell of their last step to
//   their current cell, arriving when their next step is due. A step on tick T from A to B is
//   drawn at A + (B - A) * min(1, (k - T + alpha) / D) on tick k >= T, where D is the ticks
//   from that step until the next is due: 3 for the Vermazer, 2 with Space held at that step
//   (2.2); for a Mazerat 13 after a diagonal step kept on the keep chance (sub-step 1) and 10
//   after any other step (2.4, v0.25). So it is drawn at A just as it steps, reaches B just as
//   its next step is due, and stays at B while it does not step again.
// - Shots slide the same way (spec 3 and 2.5, v0.25; WP 16c): a shot steps on ticks 1, 3, 5,
//   6, 8, 10, 11, ... after the tick it appears, so D is 2, 2 or 1 ticks. A shot fired on a
//   tick has only one position yet, and is drawn there until its first step.
// - A move across a maze edge slides the short way: B - A is one cell, never most of the maze.
// - Nothing slides into the game: at the start, a new Mazerat and a respawned Vermazer are drawn
//   in place until they step.
// - The view follows the Vermazer's drawn position (`viewOrigin`, tests/unit/view.test.ts), so
//   it scrolls smoothly. Only a respawn and a new Mazerat appear without sliding, so a Vermazer
//   that dies during a slide (2.2: it is then out of play and not drawn) is still drawn
//   sliding on to its cell, and the view with it; the view does not jump until it comes back.
//
// The tests only build games from `createGame` by changing the maze, the nests and the PRNG,
// and leave the Vermazer, Mazerats and shots to the game, so that whatever the state keeps about
// the last step is the game's own. The tests of a death mid-slide also add a Mazerat or a
// Mazerat's shot to kill the Vermazer, and check only where the Vermazer is drawn.

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];

interface Drawn {
  readonly vermazer: Point;
  readonly mazerats: readonly Point[];
  readonly shots: readonly Point[];
  readonly mazeratShots: readonly Point[];
}

function drawn(state: GameState, alpha: number): Drawn {
  return view.drawnPositions(state, alpha);
}

const STEP_TICKS = 3; // ticks from a step of the Vermazer to its next (2.2)
const FAST_STEP_TICKS = 2; // the same with Space held at the step (2.2)
const STRAIGHT_TICKS = 10; // ticks from a Mazerat's straight step to its next (2.4)
const DIAGONAL_TICKS = 13; // ticks from a Mazerat's diagonal step kept on course to its next (2.4)
const KEEP = 3 / 4; // a Mazerat's keep chance (2.4)
const SIGHT = 80 / 2 - 4 / 2; // view columns left of the Vermazer's footprint (3)
const SIGHT_ROWS = 44 / 2 - 4 / 2; // view rows above it (3)
const PATIENCE = 60 * 60; // a minute of ticks, the longest a test waits for something
// Fractions of a tick, exact in binary so that the expected points are exact.
const ALPHAS = [0, 0.25, 0.5, 0.75, 0.96875];
const EXACT = 1e-9;

const EIGHT: [name: string, d: Dir][] = [
  ["up", [0, -1]],
  ["up-right", [1, -1]],
  ["right", [1, 0]],
  ["down-right", [1, 1]],
  ["down", [0, 1]],
  ["down-left", [-1, 1]],
  ["left", [-1, 0]],
  ["up-left", [-1, -1]],
];

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

// The signed difference a - b on an axis that wraps after `size`, between -size/2 and size/2.
function apart(a: number, b: number, size: number): number {
  const d = mod(a - b, size);
  return d > size / 2 ? d - size : d;
}

// How far apart two points are, the short way on each axis, in cells (the larger axis).
function distance(maze: Grid, a: Point, b: Point): number {
  return Math.max(
    Math.abs(apart(a.x, b.x, maze.width)),
    Math.abs(apart(a.y, b.y, maze.height)),
  );
}

// The point `progress` (0 to 1) of the way from `from` to `to`, going the short way.
function between(maze: Grid, from: Point, to: Point, progress: number): Point {
  return {
    x: from.x + apart(to.x, from.x, maze.width) * progress,
    y: from.y + apart(to.y, from.y, maze.height) * progress,
  };
}

function where(p: Point): Point {
  return { x: p.x, y: p.y };
}

function show(p: Point): string {
  return `${p.x},${p.y}`;
}

function hold(
  moveX: Axis,
  moveY: Axis,
  fast = false,
  fireX: Axis = 0,
  fireY: Axis = 0,
): InputState {
  return { moveX, moveY, fast, fireX, fireY };
}

// An open field with no walls, wrapping at its edges.
function field(width: number, height: number): Grid {
  return createGrid(width, height, () => "open");
}

// A new game whose maze is `maze`, with no nests: the Vermazer is at its start (2.10), 14,10.
function game(maze: Grid, seed = 1): GameState {
  return { ...createGame(seed), maze, nests: [] };
}

// A nest like a new game's at `p`, with no hits taken.
function nestAt(p: Point): GameState["nests"][number] {
  return { ...createGame(1).nests[0], x: p.x, y: p.y, hits: 0 };
}

// Runs one input per tick from `start`; states[k] is the state after tick k, states[0] the
// start.
function run(start: GameState, inputs: readonly InputState[]): GameState[] {
  const states = [start];
  for (const input of inputs)
    states.push(step(states[states.length - 1], input));
  return states;
}

function times<T>(n: number, value: T): T[] {
  return Array.from({ length: n }, () => value);
}

// Inputs drawn from a PRNG of the test's own: each held for 1 to 8 ticks.
function randomInputs(seed: number, ticks: number): InputState[] {
  const axes: Axis[] = [-1, 0, 1];
  let rng: Rng = createRng(seed);
  const draw = (n: number): number => {
    let v: number;
    [v, rng] = nextFloat(rng);
    return Math.floor(v * n);
  };
  const inputs: InputState[] = [];
  while (inputs.length < ticks) {
    const input = hold(
      axes[draw(3)],
      axes[draw(3)],
      draw(3) === 0,
      axes[draw(3)],
      axes[draw(3)],
    );
    inputs.push(...times(1 + draw(8), input));
  }
  return inputs.slice(0, ticks);
}

// --- The model of spec 3 -------------------------------------------------------------------

interface Slide {
  readonly from: Point;
  readonly to: Point;
  /** The tick of the step. */
  readonly tick: number;
  /** Ticks from the step until the next is due. */
  readonly ticks: number;
}

function slideAt(maze: Grid, slide: Slide, tick: number, alpha: number) {
  const progress = Math.min(1, (tick - slide.tick + alpha) / slide.ticks);
  return between(maze, slide.from, slide.to, progress);
}

// Where the model draws the Vermazer on every tick of a run (undefined while out of play), as
// a function of the tick and the fraction of it.
function vermazerModel(
  states: readonly GameState[],
  inputs: readonly InputState[],
): ((alpha: number) => Point | undefined)[] {
  const { maze } = states[0];
  let slide: Slide | undefined;
  return states.map((state, k) => {
    if (k > 0) {
      const before = states[k - 1];
      if (before.respawn > 0 && state.respawn === 0) slide = undefined;
      else if (
        state.respawn === 0 &&
        distance(maze, before.vermazer, state.vermazer) > 0
      ) {
        slide = {
          from: where(before.vermazer),
          to: where(state.vermazer),
          tick: k,
          ticks: inputs[k - 1].fast ? FAST_STEP_TICKS : STEP_TICKS,
        };
      }
    }
    const current = slide;
    if (state.respawn > 0) return () => undefined;
    if (current === undefined) return () => where(state.vermazer);
    return (alpha) => slideAt(maze, current, k, alpha);
  });
}

// Spec 2.4 (v0.25): whether the step Mazerat `index` took on tick k was a diagonal step kept on
// the keep chance (sub-step 1), for a game in which it is the only one to draw: the tick's
// first draw kept it on course, and it went its old way.
function keptDiagonal(
  states: readonly GameState[],
  index: number,
  k: number,
): boolean {
  const [before, after] = [
    states[k - 1].mazerats[index],
    states[k].mazerats[index],
  ];
  const [value] = nextFloat(states[k - 1].rng);
  return (
    before.dx !== 0 &&
    before.dy !== 0 &&
    after.dx === before.dx &&
    after.dy === before.dy &&
    value < KEEP
  );
}

// Where the model draws Mazerat `index` (by its place in `state.mazerats`) on every tick from
// the one it appears on; undefined before. With `rule`, each slide lasts as 2.4 says: 13
// ticks after a diagonal step kept on course, 10 after any other, which needs the Mazerat to be
// the only one that draws. Without it, each slide lasts until the Mazerat's next step in
// `states` (spec 3: it arrives when its next step is due), and a slide with no next step in
// `states` is not checked.
function mazeratModel(
  states: readonly GameState[],
  index: number,
  rule = true,
): ((alpha: number) => Point | undefined)[] {
  const { maze } = states[0];
  const moves: number[] = [];
  for (let k = 1; k < states.length; k++) {
    const [a, b] = [states[k - 1].mazerats[index], states[k].mazerats[index]];
    if (a !== undefined && b !== undefined && distance(maze, a, b) > 0) {
      moves.push(k);
    }
  }
  let slide: Slide | undefined;
  return states.map((state, k) => {
    const mazerat = state.mazerats[index];
    if (mazerat === undefined) return () => undefined;
    const before = k > 0 ? states[k - 1].mazerats[index] : undefined;
    if (before !== undefined && distance(maze, before, mazerat) > 0) {
      const next = moves.find((t) => t > k);
      slide = {
        from: where(before),
        to: where(mazerat),
        tick: k,
        ticks: rule
          ? keptDiagonal(states, index, k)
            ? DIAGONAL_TICKS
            : STRAIGHT_TICKS
          : next === undefined
            ? -1
            : next - k,
      };
    }
    const current = slide;
    if (current === undefined) return () => where(mazerat);
    if (current.ticks < 0) return () => undefined;
    return (alpha) => slideAt(maze, current, k, alpha);
  });
}

// Spec 2.5 (v0.25): whether a shot steps on the t-th tick after the tick it appears.
function stepsOn(t: number): boolean {
  return t > 0 && [0, 1, 3].includes(t % 5);
}

// Where the model draws the only shot in `list` on every tick that has exactly one there,
// starting with a tick on which a new shot appeared in an empty list. It is drawn in place on
// the tick it appears; from its last step (on the 2.5 cycle) it slides from where it was then
// to where it is, arriving when its next step is due.
function shotModel(
  states: readonly GameState[],
  list: "shots" | "mazeratShots",
): ((alpha: number) => Point | undefined)[] {
  const { maze } = states[0];
  let appeared = -1;
  return states.map((state, k) => {
    if (state[list].length !== 1) {
      appeared = -1;
      return () => undefined;
    }
    const shot = state[list][0];
    const before = k > 0 ? states[k - 1][list] : [];
    if (before.length === 0) appeared = k;
    if (appeared < 0) return () => undefined;
    const age = k - appeared;
    if (age === 0) return () => where(shot);
    let last = age;
    while (!stepsOn(last)) last--;
    let next = age + 1;
    while (!stepsOn(next)) next++;
    const from = where(states[appeared + last - 1][list][0]);
    return (alpha) =>
      between(maze, from, where(shot), (age - last + alpha) / (next - last));
  });
}

// Every difference between the drawn points and the model's, at every tick and fraction.
function differences(
  states: readonly GameState[],
  model: readonly ((alpha: number) => Point | undefined)[],
  pick: (d: Drawn, state: GameState) => Point | undefined,
  what: string,
): string[] {
  const { maze } = states[0];
  const problems: string[] = [];
  states.forEach((state, k) => {
    for (const alpha of ALPHAS) {
      const expected = model[k](alpha);
      if (expected === undefined) continue;
      const actual = pick(drawn(state, alpha), state);
      if (actual === undefined || distance(maze, actual, expected) > EXACT) {
        problems.push(
          `${what} on tick ${k} at ${alpha}: drawn at ${actual === undefined ? "nothing" : show(actual)}, expected ${show(expected)}`,
        );
      }
    }
  });
  return problems.slice(0, 8);
}

function vermazerDifferences(
  states: readonly GameState[],
  inputs: readonly InputState[],
): string[] {
  return differences(
    states,
    vermazerModel(states, inputs),
    (d) => d.vermazer,
    "vermazer",
  );
}

// The ticks on which the Vermazer stepped.
function stepTicks(states: readonly GameState[]): number[] {
  const { maze } = states[0];
  const ticks: number[] = [];
  for (let k = 1; k < states.length; k++) {
    const [a, b] = [states[k - 1], states[k]];
    if (a.respawn === 0 && b.respawn === 0) {
      if (distance(maze, a.vermazer, b.vermazer) > 0) ticks.push(k);
    }
  }
  return ticks;
}

// --- Mazerats from a nest --------------------------------------------------------------------

interface Mazerats {
  /** The states from the tick the first Mazerat appeared until just before a second one did. */
  readonly states: GameState[];
}

// A game in `maze` with one nest at `nest` and the game's PRNG from `seed`, from the tick its
// first Mazerat appears until just before another appears, at most `ticks` ticks.
function firstMazerat(
  maze: Grid,
  nest: Point,
  seed: number,
  ticks: number,
): Mazerats | undefined {
  let state: GameState = {
    ...game(maze),
    nests: [{ ...nestAt(nest), wait: 0 }],
    rng: createRng(seed),
  };
  for (let t = 0; t < PATIENCE && state.mazerats.length === 0; t++) {
    state = step(state, NO_INPUT);
  }
  if (state.mazerats.length !== 1) return undefined;
  const states = [state];
  for (let t = 0; t < ticks; t++) {
    const next = step(states[states.length - 1], NO_INPUT);
    if (next.mazerats.length !== 1) break;
    states.push(next);
  }
  return { states };
}

// The Mazerat's steps in `states`: [tick, diagonal, kept] for each tick it moved, where `kept`
// says it was a diagonal step kept on the keep chance (2.4, v0.25).
function mazeratSteps(
  states: readonly GameState[],
): [number, boolean, boolean][] {
  const { maze } = states[0];
  const result: [number, boolean, boolean][] = [];
  for (let k = 1; k < states.length; k++) {
    const [a, b] = [states[k - 1].mazerats[0], states[k].mazerats[0]];
    if (distance(maze, a, b) > 0) {
      result.push([
        k,
        apart(a.x, b.x, maze.width) !== 0 && apart(a.y, b.y, maze.height) !== 0,
        keptDiagonal(states, 0, k),
      ]);
    }
  }
  return result;
}

// Whether the Mazerat crossed a maze edge in `states`.
function crossesEdge(states: readonly GameState[]): boolean {
  for (let k = 1; k < states.length; k++) {
    const [a, b] = [states[k - 1].mazerats[0], states[k].mazerats[0]];
    if (Math.abs(a.x - b.x) > 1 || Math.abs(a.y - b.y) > 1) return true;
  }
  return false;
}

// The first PRNG seed for which `pick` accepts the first Mazerat's run.
function findMazerats(
  maze: Grid,
  nest: Point,
  ticks: number,
  pick: (s: Mazerats) => boolean,
): Mazerats {
  for (let seed = 0; seed < 2000; seed++) {
    const found = firstMazerat(maze, nest, seed, ticks);
    if (found !== undefined && pick(found)) return found;
  }
  throw new Error("No PRNG seed gives the Mazerat this case needs");
}

// ===========================================================================================

describe("3 Presentation: Motion — drawnPositions gives a place for everything drawn", () => {
  it("gives one point for each Mazerat, Vermazer's shot and Mazerat's shot, in a busy game", () => {
    let state = createGame(7, "A9");
    const inputs = randomInputs(7, 1500);
    let busy = 0;
    for (const input of inputs) {
      state = step(state, input);
      const d = drawn(state, 0.5);
      expect(d.mazerats).toHaveLength(state.mazerats.length);
      expect(d.shots).toHaveLength(state.shots.length);
      expect(d.mazeratShots).toHaveLength(state.mazeratShots.length);
      for (const p of [
        d.vermazer,
        ...d.mazerats,
        ...d.shots,
        ...d.mazeratShots,
      ]) {
        expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      }
      if (state.mazerats.length > 0 && state.shots.length > 0) busy++;
    }
    // The test's own check that the game had Mazerats and shots to draw.
    expect(busy).toBeGreaterThan(0);
  });

  it("does not change the state", () => {
    const states = run(createGame(3, "A9"), randomInputs(3, 600));
    const last = states[states.length - 1];
    const copy = structuredClone(last);
    for (const alpha of ALPHAS) drawn(last, alpha);
    expect(last).toEqual(copy);
  });

  it("gives the same points for the same state and fraction", () => {
    const states = run(createGame(4, "A9"), randomInputs(4, 600));
    for (const state of states.slice(-20)) {
      expect(drawn(state, 0.25)).toEqual(drawn(structuredClone(state), 0.25));
    }
  });
});

describe("3 Presentation: Motion — the Vermazer slides between cells at an even speed", () => {
  const open = field(40, 30);

  it.each([1, 2, 42, 2026])(
    "is drawn on its cell at the start of a game, at every fraction of the tick (seed %d)",
    (seed) => {
      const start = createGame(seed);
      const states = run(start, times(5, NO_INPUT));
      for (const state of states) {
        for (const alpha of ALPHAS) {
          const p = drawn(state, alpha).vermazer;
          expect(
            distance(state.maze, p, start.vermazer),
            `at ${alpha}`,
          ).toBeLessThan(EXACT);
        }
      }
    },
  );

  it("slides one step to the right over the 3 ticks until its next step is due", () => {
    // Right is held on tick 1 only: the Vermazer steps from 14,10 to 15,10 on tick 1.
    const states = run(game(open), [hold(1, 0), ...times(6, NO_INPUT)]);
    expect(where(states[1].vermazer)).toEqual({ x: 15, y: 10 });
    const cases: [tick: number, alpha: number, x: number][] = [
      [1, 0, 14],
      [1, 0.5, 14 + 1 / 6],
      [2, 0, 14 + 1 / 3],
      [2, 0.75, 14 + 1 / 3 + 1 / 4],
      [3, 0, 14 + 2 / 3],
      [3, 0.5, 14 + 5 / 6],
      [4, 0, 15],
      [4, 0.5, 15],
      [6, 0.96875, 15],
    ];
    for (const [tick, alpha, x] of cases) {
      const p = drawn(states[tick], alpha).vermazer;
      expect(p.x, `tick ${tick} at ${alpha}`).toBeCloseTo(x, 9);
      expect(p.y, `tick ${tick} at ${alpha}`).toBeCloseTo(10, 9);
    }
  });

  it("slides one step with Space held over the 2 ticks until its next step is due", () => {
    // Down with Space on tick 1: the Vermazer steps from 14,10 to 14,11.
    const states = run(game(open), [hold(0, 1, true), ...times(4, NO_INPUT)]);
    expect(where(states[1].vermazer)).toEqual({ x: 14, y: 11 });
    const cases: [tick: number, alpha: number, y: number][] = [
      [1, 0, 10],
      [1, 0.5, 10.25],
      [2, 0, 10.5],
      [2, 0.5, 10.75],
      [3, 0, 11],
      [4, 0.5, 11],
    ];
    for (const [tick, alpha, y] of cases) {
      const p = drawn(states[tick], alpha).vermazer;
      expect(p.x, `tick ${tick} at ${alpha}`).toBeCloseTo(14, 9);
      expect(p.y, `tick ${tick} at ${alpha}`).toBeCloseTo(y, 9);
    }
  });

  it.each(EIGHT)(
    "holding %s, slides evenly from cell to cell, at normal speed and with Space",
    (_name, [dx, dy]) => {
      for (const fast of [false, true]) {
        const inputs = times(40, hold(dx, dy, fast));
        const states = run(game(open), inputs);
        expect(stepTicks(states).length).toBeGreaterThan(10);
        expect(vermazerDifferences(states, inputs), `fast ${fast}`).toEqual([]);
      }
    },
  );

  it.each(EIGHT)(
    "holding %s, arrives at each cell just as it steps on from it",
    (_name, [dx, dy]) => {
      const states = run(game(open), times(30, hold(dx, dy)));
      const ticks = stepTicks(states);
      expect(ticks.length).toBeGreaterThan(5);
      const problems: string[] = [];
      for (const k of ticks) {
        // Just as it steps it is drawn on the cell it steps from, the one the last step
        // took it to.
        const at = drawn(states[k], 0).vermazer;
        if (distance(open, at, states[k - 1].vermazer) > EXACT) {
          problems.push(
            `tick ${k}: drawn at ${show(at)}, not ${show(states[k - 1].vermazer)}`,
          );
        }
        // Just before, it is nearly there.
        const nearly = drawn(states[k - 1], 0.96875).vermazer;
        if (
          k > ticks[0] &&
          distance(open, nearly, states[k - 1].vermazer) > 1 / 3
        ) {
          problems.push(
            `tick ${k - 1}: drawn at ${show(nearly)}, far from its cell`,
          );
        }
      }
      expect(problems).toEqual([]);
    },
  );

  it("stays on its cell once it has arrived, until it steps again, and then slides from there", () => {
    const inputs = [
      ...times(2, hold(1, 0)),
      ...times(9, NO_INPUT),
      ...times(3, hold(0, 1, true)),
      ...times(1, NO_INPUT),
      ...times(4, hold(-1, -1)),
      ...times(7, NO_INPUT),
      ...times(5, hold(1, 1, true)),
      ...times(6, NO_INPUT),
    ];
    const states = run(game(open), inputs);
    expect(vermazerDifferences(states, inputs)).toEqual([]);
    // After the last step has had its time, it is drawn on its cell.
    const last = states[states.length - 1];
    for (const alpha of ALPHAS) {
      expect(
        distance(open, drawn(last, alpha).vermazer, last.vermazer),
      ).toBeLessThan(EXACT);
    }
  });

  it.each(EIGHT.filter(([, [dx, dy]]) => dx === 0 || dy === 0))(
    "does not slide while a held direction (%s) is blocked by a wall in a generated maze",
    (_name, [dx, dy]) => {
      // Going straight, the Vermazer meets a wall within 19 blocks: a whole row or column of
      // blocks open all the way round would be a cycle, and the maze has none (2.1).
      const inputs = times(800, hold(dx, dy));
      const states = run(createGame(5), inputs);
      expect(vermazerDifferences(states, inputs)).toEqual([]);
      const last = states[states.length - 1];
      // The test's own check that it has been blocked for a while.
      expect(stepTicks(states.slice(-20))).toEqual([]);
      for (const alpha of ALPHAS) {
        expect(
          distance(last.maze, drawn(last, alpha).vermazer, last.vermazer),
        ).toBeLessThan(EXACT);
      }
    },
  );

  it.each([1, 2, 3, 4])(
    "matches the slide model for any keys held in a generated maze (seed %d)",
    (seed) => {
      const inputs = randomInputs(100 + seed, 900);
      const states = run(createGame(seed), inputs);
      expect(stepTicks(states).length).toBeGreaterThan(20);
      expect(vermazerDifferences(states, inputs)).toEqual([]);
    },
  );
});

describe("3 Presentation: Motion — across a maze edge the Vermazer slides the short way", () => {
  const open = field(40, 30);

  it.each(EIGHT)("holding %s across the edges", (_name, [dx, dy]) => {
    const inputs = times(100, hold(dx, dy));
    const states = run(game(open), inputs);
    // The test's own check that the Vermazer crossed an edge.
    const crossed = states.some(
      (s, k) =>
        k > 0 &&
        (Math.abs(s.vermazer.x - states[k - 1].vermazer.x) > 1 ||
          Math.abs(s.vermazer.y - states[k - 1].vermazer.y) > 1),
    );
    expect(crossed).toBe(true);
    expect(vermazerDifferences(states, inputs)).toEqual([]);
    // Drawn never more than one cell from its cell.
    for (const state of states) {
      for (const alpha of ALPHAS) {
        expect(
          distance(open, drawn(state, alpha).vermazer, state.vermazer),
        ).toBeLessThanOrEqual(1);
      }
    }
  });

  it("is drawn half a cell past the left edge halfway through a step from column 0 to the last column", () => {
    // Left from 14,10: column 0 is reached on tick 40 (the 14th step), the last column on
    // tick 43; halfway through that step is tick 44 plus half a tick.
    const states = run(game(open), times(45, hold(-1, 0)));
    expect(states[43].vermazer.x).toBe(39);
    expect(states[40].vermazer.x).toBe(0);
    const p = drawn(states[44], 0.5).vermazer;
    expect(mod(p.x, 40)).toBeCloseTo(39.5, 9);
    expect(mod(p.y, 30)).toBeCloseTo(10, 9);
  });

  it("is drawn half a cell past the bottom edge halfway through a step from the last row to row 0", () => {
    // Down from 14,10: row 29 is reached on tick 55 (the 19th step), row 0 on tick 58.
    const states = run(game(open), times(60, hold(0, 1)));
    expect(states[55].vermazer.y).toBe(29);
    expect(states[58].vermazer.y).toBe(0);
    const p = drawn(states[59], 0.5).vermazer;
    expect(mod(p.x, 40)).toBeCloseTo(14, 9);
    expect(mod(p.y, 30)).toBeCloseTo(29.5, 9);
  });
});

describe("3 Presentation: Motion — a respawned Vermazer appears in place without sliding", () => {
  interface Back {
    readonly died: GameState;
    readonly back: GameState;
  }

  // A generated maze with a nest just below the Vermazer's start, whose Mazerats kill the Vermazer
  // soon; the state on the tick of the death and on the tick it is back in play.
  function deathAndReturn(): Back {
    for (let seed = 1; seed <= 50; seed++) {
      const start = createGame(seed);
      // 14..17 x 14..17 is open in every generated maze: the start's block has open rows 7
      // to 17 and open columns 9 to 23 (2.10).
      let state: GameState = { ...start, nests: [nestAt({ x: 14, y: 14 })] };
      let died: GameState | undefined;
      for (let t = 0; t < PATIENCE && died === undefined; t++) {
        state = step(state, NO_INPUT);
        if (state.lives < start.lives) died = state;
      }
      if (died === undefined) continue;
      for (let t = 0; t < PATIENCE && state.respawn > 0; t++) {
        state = step(state, NO_INPUT);
      }
      if (state.respawn === 0) return { died, back: state };
    }
    throw new Error("No seed in which the Vermazer dies and comes back");
  }

  it("is drawn where it comes back, at every fraction of the tick it comes back on", () => {
    const { died, back } = deathAndReturn();
    // The test's own check: it comes back somewhere else than where it died.
    expect(distance(back.maze, back.vermazer, died.vermazer)).toBeGreaterThan(
      4,
    );
    for (const alpha of ALPHAS) {
      const p = drawn(back, alpha).vermazer;
      expect(distance(back.maze, p, back.vermazer), `at ${alpha}`).toBeLessThan(
        EXACT,
      );
    }
  });

  it("stays in place until it steps, then slides from where it came back", () => {
    const { back } = deathAndReturn();
    // From a block's start position there are 6 open cells to the right (2.10).
    const inputs = [...times(4, NO_INPUT), ...times(10, hold(1, 0))];
    const states = run(back, inputs);
    for (const state of states.slice(0, 5)) {
      for (const alpha of ALPHAS) {
        expect(
          distance(back.maze, drawn(state, alpha).vermazer, back.vermazer),
        ).toBeLessThan(EXACT);
      }
    }
    // The first step is on tick 5: drawn just then on the cell it came back to.
    expect(distance(back.maze, states[5].vermazer, back.vermazer)).toBe(1);
    expect(
      distance(back.maze, drawn(states[5], 0).vermazer, back.vermazer),
    ).toBeLessThan(EXACT);
    expect(vermazerDifferences(states, inputs)).toEqual([]);
  });
});

describe("3 Presentation: Motion — a Vermazer that dies mid-slide keeps sliding to its cell", () => {
  // An open field of 8 x 8 blocks (2.10), so that there are safe blocks to come back to.
  const open = field(128, 96);
  const RIGHT: InputState = hold(1, 0);

  // A Mazerat that has just appeared, from a nest in the field, copied to `p`. Only where the
  // Vermazer is drawn is checked, so what else the Mazerat holds does not matter.
  function mazeratAt(p: Point): GameState["mazerats"][number] {
    const found = firstMazerat(open, { x: 80, y: 60 }, 1, 0);
    if (found === undefined) throw new Error("No Mazerat appeared");
    return { ...found.states[0].mazerats[0], x: p.x, y: p.y };
  }

  interface Death {
    /** States from the start; the Vermazer steps from 14,10 to 15,10 on tick 1. */
    readonly states: GameState[];
    /** The tick it dies on. */
    readonly died: number;
    /** The ticks from the step to the next one being due. */
    readonly ticks: number;
  }

  // The Vermazer steps right on tick 1 and dies on that tick, touching a Mazerat after its move
  // (2.4): the Mazerat's footprint starts at column 18, next to the Vermazer's 14..17 before the
  // step and on its 15..18 after it.
  function diesOnItsStep(fast: boolean): Death {
    const start = { ...game(open), mazerats: [mazeratAt({ x: 18, y: 10 })] };
    const states = run(start, [hold(1, 0, fast)]);
    return { states, died: 1, ticks: fast ? FAST_STEP_TICKS : STEP_TICKS };
  }

  // The Vermazer steps right on tick 1, and a Mazerat's shot flying left hits it on tick 3: the
  // shot moves first in a tick (2.4), from columns 20..21 to 19..20 on tick 1, before the
  // Vermazer's step, and into its footprint at 18..19 with its next step, on tick 3 (2.5,
  // v0.25: a shot steps on ticks 1, 3, 5, 6, ... after it appears; one put into a state by
  // hand counts as one that appeared on the tick before).
  function diesAfterItsStep(): Death {
    const shot: GameState["mazeratShots"][number] = {
      x: 20,
      y: 11,
      dx: -1,
      dy: 0,
    };
    const start = { ...game(open), mazeratShots: [shot] };
    const states = run(start, [RIGHT, NO_INPUT, NO_INPUT]);
    return { states, died: 3, ticks: STEP_TICKS };
  }

  const deaths: [name: string, death: () => Death][] = [
    ["on the tick it steps, touching a Mazerat", () => diesOnItsStep(false)],
    [
      "on the tick it steps with Space held, touching a Mazerat",
      () => diesOnItsStep(true),
    ],
    ["two ticks after its step, hit by a Mazerat's shot", diesAfterItsStep],
  ];

  // Steps on with no key held from the death until the Vermazer is back in play.
  function untilBack(death: Death): GameState[] {
    const states = [...death.states];
    for (let t = 0; t < PATIENCE; t++) {
      const last = states[states.length - 1];
      if (t > 0 && last.respawn === 0) break;
      states.push(step(last, NO_INPUT));
    }
    return states;
  }

  it.each(deaths)(
    "dying %s, it is drawn sliding on evenly and arrives on its cell, while out of play",
    (_name, death) => {
      const { states, died, ticks } = death();
      // The test's own check of the setup: it stepped on tick 1 and died on tick `died`.
      expect(where(states[1].vermazer)).toEqual({ x: 15, y: 10 });
      expect(states[died - 1].respawn).toBe(0);
      expect(states[died].respawn).toBeGreaterThan(0);
      expect(states[died].lives).toBe(states[0].lives - 1);
      const all = untilBack(death());
      const problems: string[] = [];
      for (let k = 1; k < all.length && all[k].respawn > 0; k++) {
        for (const alpha of ALPHAS) {
          const progress = Math.min(1, (k - 1 + alpha) / ticks);
          const expected = { x: 14 + progress, y: 10 };
          const p = drawn(all[k], alpha).vermazer;
          if (distance(open, p, expected) > EXACT) {
            problems.push(
              `tick ${k} at ${alpha}: drawn at ${show(p)}, expected ${show(expected)}`,
            );
          }
        }
      }
      expect(problems.slice(0, 8)).toEqual([]);
    },
  );

  it.each(deaths)(
    "dying %s, the view keeps scrolling with the drawn position instead of jumping",
    (_name, death) => {
      const { ticks } = death();
      const all = untilBack(death());
      const at = (k: number, alpha: number) =>
        view.viewOrigin(open, drawn(all[k], alpha).vermazer);
      // From the step to its arrival, the view moves a little each quarter tick, never a
      // whole cell at once.
      let last = at(1, 0);
      for (let k = 1; k <= ticks + 1; k++) {
        for (const alpha of ALPHAS) {
          const now = at(k, alpha);
          const moved = apart(now.x, last.x, open.width);
          expect(moved, `tick ${k} at ${alpha}`).toBeGreaterThanOrEqual(-EXACT);
          expect(moved, `tick ${k} at ${alpha}`).toBeLessThan(1 / 3 + EXACT);
          last = now;
        }
      }
      expect(apart(at(ticks + 1, 0).x, at(1, 0).x, open.width)).toBeCloseTo(
        1,
        9,
      );
    },
  );

  it.each(deaths)(
    "dying %s, it is drawn in place on the tick it comes back",
    (_name, death) => {
      const all = untilBack(death());
      const back = all[all.length - 1];
      // The test's own check: it is back in play, somewhere else than where it died.
      expect(back.respawn).toBe(0);
      expect(distance(open, back.vermazer, { x: 15, y: 10 })).toBeGreaterThan(
        4,
      );
      const later = run(back, times(3, NO_INPUT));
      for (const state of later) {
        for (const alpha of ALPHAS) {
          const p = drawn(state, alpha).vermazer;
          expect(distance(open, p, back.vermazer), `at ${alpha}`).toBeLessThan(
            EXACT,
          );
        }
      }
    },
  );
});

describe("3 Presentation: Motion — Mazerats slide between cells", () => {
  const room = field(64, 48);
  const nest = { x: 40, y: 30 };

  it("a new Mazerat is drawn in place, at every fraction of the tick, until its first step", () => {
    const found = firstMazerat(room, nest, 1, 3);
    expect(found).toBeDefined();
    const [appeared, next] = found?.states ?? [];
    const mazerat = appeared.mazerats[0];
    for (const alpha of ALPHAS) {
      const p = drawn(appeared, alpha).mazerats[0];
      expect(distance(room, p, mazerat), `at ${alpha}`).toBeLessThan(EXACT);
    }
    // It takes its first step on the next tick (2.4), and is drawn then on the cell it
    // appeared on.
    expect(distance(room, next.mazerats[0], mazerat)).toBe(1);
    expect(distance(room, drawn(next, 0).mazerats[0], mazerat)).toBeLessThan(
      EXACT,
    );
  });

  // Spec 2.4 (v0.25, WP 16c): 13 ticks only after a diagonal step kept on the keep chance.
  it("slides evenly over the 13 ticks after a diagonal step kept on course and the 10 after any other", () => {
    const found = findMazerats(room, nest, 200, ({ states }) => {
      const steps = mazeratSteps(states);
      return (
        steps.some(([, d, kept]) => d && kept) &&
        steps.some(([, d, kept]) => d && !kept) &&
        steps.some(([, d]) => !d)
      );
    });
    const { states } = found;
    expect(
      differences(
        states,
        mazeratModel(states, 0),
        (d) => d.mazerats[0],
        "mazerat",
      ),
    ).toEqual([]);
  });

  it.each([
    ["straight", false, false, STRAIGHT_TICKS],
    ["diagonal kept on course", true, true, DIAGONAL_TICKS],
    ["diagonal taken in sub-step 2", true, false, STRAIGHT_TICKS],
  ] as const)(
    "after a %s step, is drawn halfway between its cells halfway to its next step",
    (_name, diagonal, kept, ticks) => {
      const later = (s: Mazerats) =>
        mazeratSteps(s.states).find(
          ([t, d, k]) =>
            d === diagonal && k === kept && t + ticks < s.states.length,
        );
      const found = findMazerats(
        room,
        nest,
        110,
        (s) => later(s) !== undefined,
      );
      const { states } = found;
      const [tick] = later(found) ?? [0];
      const from = states[tick - 1].mazerats[0];
      const to = states[tick].mazerats[0];
      const at = (k: number, alpha: number) =>
        drawn(states[k], alpha).mazerats[0];
      const half = Math.floor(ticks / 2);
      const rest = ticks / 2 - half;
      expect(distance(room, at(tick, 0), from)).toBeLessThan(EXACT);
      expect(
        distance(room, at(tick + half, rest), between(room, from, to, 0.5)),
      ).toBeLessThan(EXACT);
      expect(
        distance(room, at(tick + 1, 0), between(room, from, to, 1 / ticks)),
      ).toBeLessThan(EXACT);
      // It arrives just as its next step is due.
      expect(distance(room, at(tick + ticks, 0), to)).toBeLessThan(EXACT);
    },
  );

  it("across a maze edge slides the short way", () => {
    const small = field(32, 24);
    const { states } = findMazerats(small, { x: 22, y: 14 }, 110, (s) =>
      crossesEdge(s.states),
    );
    expect(
      differences(
        states,
        mazeratModel(states, 0),
        (d) => d.mazerats[0],
        "mazerat",
      ),
    ).toEqual([]);
    for (const state of states) {
      for (const alpha of ALPHAS) {
        const p = drawn(state, alpha).mazerats[0];
        expect(distance(small, p, state.mazerats[0])).toBeLessThanOrEqual(1);
      }
    }
  });

  it.each([1, 2, 3])(
    "each Mazerat in a busy generated game matches the slide model (seed %d)",
    (seed) => {
      const all = run(createGame(seed, "A9"), times(1500, NO_INPUT));
      const { maze } = all[0];
      // Until the first Mazerat dies, the list only grows at its end, and each Mazerat keeps its
      // place in it, moving at most one cell a tick.
      const dies = all.findIndex(
        (s, k) =>
          k > 0 &&
          all[k - 1].mazerats.some(
            (before, i) =>
              s.mazerats[i] === undefined ||
              distance(maze, before, s.mazerats[i]) > 1,
          ),
      );
      const states = dies < 0 ? all : all.slice(0, dies);
      const last = states[states.length - 1];
      // The test's own check that there are Mazerats to check.
      expect(last.mazerats.length).toBeGreaterThan(1);
      // Several Mazerats draw in a tick, so each slide is checked to last until that Mazerat's
      // next step.
      const models = last.mazerats.map((_, index) =>
        mazeratModel(states, index, false),
      );
      const problems: string[] = [];
      states.forEach((state, k) => {
        for (const alpha of [0, 0.5]) {
          const d = drawn(state, alpha);
          models.forEach((model, index) => {
            const expected = model[k](alpha);
            if (expected === undefined) return;
            const actual = d.mazerats[index];
            if (
              actual === undefined ||
              distance(maze, actual, expected) > EXACT
            ) {
              problems.push(
                `Mazerat ${index} on tick ${k} at ${alpha}: drawn at ${actual === undefined ? "nothing" : show(actual)}, expected ${show(expected)}`,
              );
            }
          });
        }
      });
      expect(problems.slice(0, 8)).toEqual([]);
    },
  );
});

// Spec 3 and 2.5 (v0.25, WP 16c): a shot steps on ticks 1, 3, 5, 6, 8, 10, 11, ... after it
// appears, and slides from the cell of its last step to its current cell, arriving when its
// next step is due.
describe("3 Presentation: Motion — shots slide between steps, arriving when the next is due", () => {
  const open = field(40, 30);

  it("a new shot is drawn where it appears, then slides evenly until each next step is due", () => {
    // Fired right on tick 1 from the start at 14,10: it appears at 18,11 (2.10) and steps on
    // ticks 2, 4, 6, 7, 9, ... (1, 3, 5, 6, 8, ... after it appears).
    const states = run(game(open), [
      hold(0, 0, false, 1, 0),
      ...times(8, NO_INPUT),
    ]);
    expect(states[1].shots.map(where)).toEqual([{ x: 18, y: 11 }]);
    expect(states[2].shots.map(where)).toEqual([{ x: 19, y: 11 }]);
    expect(states[3].shots.map(where)).toEqual([{ x: 19, y: 11 }]);
    expect(states[4].shots.map(where)).toEqual([{ x: 20, y: 11 }]);
    expect(states[6].shots.map(where)).toEqual([{ x: 21, y: 11 }]);
    expect(states[7].shots.map(where)).toEqual([{ x: 22, y: 11 }]);
    const cases: [tick: number, alpha: number, x: number][] = [
      [1, 0, 18],
      [1, 0.5, 18],
      [1, 0.96875, 18],
      // The step on tick 2 from 18 to 19 slides over the 2 ticks until the next is due.
      [2, 0, 18],
      [2, 0.5, 18.25],
      [3, 0, 18.5],
      [3, 0.5, 18.75],
      // The step on tick 4 to 20, over 2 ticks.
      [4, 0, 19],
      [4, 0.25, 19.125],
      [5, 0.5, 19.75],
      // The step on tick 6 to 21, over 1 tick.
      [6, 0, 20],
      [6, 0.5, 20.5],
      [6, 0.96875, 20.96875],
      // The step on tick 7 to 22, over 2 ticks.
      [7, 0, 21],
      [7, 0.5, 21.25],
      [8, 0.5, 21.75],
    ];
    for (const [tick, alpha, x] of cases) {
      const p = drawn(states[tick], alpha).shots[0];
      expect(p.x, `tick ${tick} at ${alpha}`).toBeCloseTo(x, 9);
      expect(p.y, `tick ${tick} at ${alpha}`).toBeCloseTo(11, 9);
    }
  });

  it.each(EIGHT)(
    "a shot fired %s slides the short way across the maze edges",
    (_name, [dx, dy]) => {
      const inputs = [hold(0, 0, false, dx, dy), ...times(70, NO_INPUT)];
      const states = run(game(open), inputs);
      expect(states.every((s, k) => k === 0 || s.shots.length === 1)).toBe(
        true,
      );
      // The test's own check that the shot crossed an edge.
      const crossed = states.some(
        (s, k) =>
          k > 1 &&
          (Math.abs(s.shots[0].x - states[k - 1].shots[0].x) > 1 ||
            Math.abs(s.shots[0].y - states[k - 1].shots[0].y) > 1),
      );
      expect(crossed).toBe(true);
      expect(
        differences(
          states,
          shotModel(states, "shots"),
          (d) => d.shots[0],
          "shot",
        ),
      ).toEqual([]);
    },
  );

  it("a Mazerat's shot is drawn where it appears, then slides evenly until each next step is due", () => {
    // A nest in the Vermazer's rows, so that a Mazerat it spawns may soon fire along them.
    const room = field(64, 48);
    let found: GameState[] | undefined;
    for (let seed = 0; seed < 20000 && found === undefined; seed++) {
      const mazerats = firstMazerat(room, { x: 40, y: 10 }, seed, 40);
      if (mazerats === undefined) continue;
      const { states } = mazerats;
      const first = states.findIndex((s) => s.mazeratShots.length === 1);
      if (first < 1 || states[first - 1].mazeratShots.length !== 0) continue;
      // While it is the only one, it is the same shot, at most one cell further on each tick.
      let last = first;
      while (
        last + 1 < states.length &&
        states[last + 1].mazeratShots.length === 1 &&
        distance(
          room,
          states[last + 1].mazeratShots[0],
          states[last].mazeratShots[0],
        ) <= 1
      ) {
        last++;
      }
      if (last - first >= 6) found = states.slice(first - 1, last + 1);
    }
    expect(found).toBeDefined();
    const states = found ?? [];
    const appeared = states[1];
    for (const alpha of ALPHAS) {
      const p = drawn(appeared, alpha).mazeratShots[0];
      expect(
        distance(room, p, appeared.mazeratShots[0]),
        `at ${alpha}`,
      ).toBeLessThan(EXACT);
    }
    expect(
      differences(
        states,
        shotModel(states, "mazeratShots"),
        (d) => d.mazeratShots[0],
        "Mazerat's shot",
      ),
    ).toEqual([]);
  });
});

describe("3 Presentation: Motion — the view follows the Vermazer's drawn position", () => {
  const open = field(256, 240);

  it("keeps the drawn footprint centred while the Vermazer slides, also across the edges", () => {
    // Up-left from 14,10 crosses both edges within 100 ticks.
    const states = run(game(open), times(100, hold(-1, -1)));
    const problems: string[] = [];
    for (const state of states) {
      for (const alpha of ALPHAS) {
        const p = drawn(state, alpha).vermazer;
        const origin = view.viewOrigin(open, p);
        const col = apart(p.x, origin.x, open.width);
        const row = apart(p.y, origin.y, open.height);
        if (
          Math.abs(col - SIGHT) > EXACT ||
          Math.abs(row - SIGHT_ROWS) > EXACT
        ) {
          problems.push(`drawn at ${show(p)}: view origin ${show(origin)}`);
        }
      }
    }
    expect(problems.slice(0, 5)).toEqual([]);
  });

  it("scrolls the view by part of a cell between two steps", () => {
    const states = run(game(open), times(3, hold(1, 0)));
    const at = (k: number, alpha: number) =>
      view.viewOrigin(open, drawn(states[k], alpha).vermazer);
    // Stepped on tick 1: a third of a cell later the view has scrolled a third of a cell.
    expect(apart(at(2, 0).x, at(1, 0).x, open.width)).toBeCloseTo(1 / 3, 9);
    expect(apart(at(1, 0.5).x, at(1, 0).x, open.width)).toBeCloseTo(1 / 6, 9);
    expect(apart(at(2, 0).y, at(1, 0).y, open.height)).toBeCloseTo(0, 9);
  });
});
