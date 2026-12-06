import { describe, expect, it } from "vitest";
import { cellAt, wrap, type Grid, type Point } from "../../src/core/grid";
import { createRng, nextFloat, type Rng } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";

// Spec 2.3, 2.5, 2.6, 2.10, 4.3, 6.2 and 9.1 WP 09: whole games with nests, run headless from
// a seed, a skill level and scripted input. `createGame(seed, skill)` starts a game at a skill
// level such as "A1"; `state.nests` are the live nests (4 x 4 footprints with `hits`, the hits
// taken) and `state.mazerats` the Mazerats on the map (4 x 2 footprints). Every tick:
//
// - no cell covered by a nest or a Mazerat is a wall (2.10, 6.2);
// - the number of enemies is at most the digit's maximum (2.6, 6.2);
// - nests never move or appear, their hits only grow, one per shot that hits, and a nest
//   disappears only on its 20th hit (2.3, 6.2);
// - each live nest spawns at most one Mazerat a tick, and a destroyed nest spawns no more.
//
// Ghosts come with WP 15, so the games here use letters without ghosts (A to C).
//
// Spec 2.4 and 9.1 WP 10: Mazerats move and fire, and their shots (`state.mazeratShots`) also
// hit nests and kill Mazerats. A hit may come from a Vermazer's shot or a Mazerat's. Where a test
// counts the Mazerats the nests spawn, it removes the Mazerats' shots as they appear, before they
// first move (2.4: a shot first moves on the tick after it appears); the hunt removes the
// Mazerats too, so that none gets in the way of the Vermazer's shots.

type Axis = InputState["moveX"];
type Nest = GameState["nests"][number];

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const VERMAZER = 4;
const SHOT = 2;
const NEST = 4;
const MAZERAT_W = 4;
const MAZERAT_H = 2;
const HITS = 20;
const FIRE_TICKS = 13;
const MINUTE = 60 * 60; // ticks in a minute at 60 ticks/s (4.3)
const PATIENCE = 10 * MINUTE; // the longest the tests wait for spawning to fill the map
const NESTS = [3, 3, 4, 4, 5, 5, 6, 8, 10]; // 2.6, digits 1 to 9
const MAX_ENEMIES = [10, 20, 30, 40, 60, 80, 100, 120, 150]; // 2.6, digits 1 to 9
const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const AXES: Axis[] = [-1, 0, 1];
const STRAIGHT: [Axis, Axis][] = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
];
const SLOW = 120_000;

// Draws whole numbers in [0, n) from the seeded PRNG, so a script is the same on every run.
function drawer(seed: number): (n: number) => number {
  let rng: Rng = createRng(seed);
  return (n) => {
    const [value, next] = nextFloat(rng);
    rng = next;
    return Math.floor(value * n);
  };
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

function clear(maze: Grid, box: Box): boolean {
  return cells(box).every((c) => cellAt(maze, c) === "open");
}

function overlaps(maze: Grid, a: Box, b: Box): boolean {
  const keys = new Set(
    cells(a).map((c) => `${mod(c.x, maze.width)},${mod(c.y, maze.height)}`),
  );
  return cells(b).some((c) =>
    keys.has(`${mod(c.x, maze.width)},${mod(c.y, maze.height)}`),
  );
}

function inside(maze: Grid, { x, y }: Point): boolean {
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 &&
    x < maze.width &&
    y >= 0 &&
    y < maze.height
  );
}

function box(p: Point, width: number, height: number): Box {
  return { x: p.x, y: p.y, width, height };
}

function same(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

function key(p: Point): string {
  return `${p.x},${p.y}`;
}

function digitOf(skill: string): number {
  return Number(skill[1]);
}

function input(
  moveX: Axis,
  moveY: Axis,
  fireX: Axis,
  fireY: Axis,
  fast = false,
): InputState {
  return { ...NO_INPUT, moveX, moveY, fireX, fireY, fast };
}

// A fixed input log: random movement, Space and fire keys every 5 to 40 ticks.
function inputLog(seed: number, ticks: number): InputState[] {
  const draw = drawer(seed);
  const log: InputState[] = [];
  while (log.length < ticks) {
    const keys = input(
      AXES[draw(3)],
      AXES[draw(3)],
      AXES[draw(3)],
      AXES[draw(3)],
      draw(4) === 0,
    );
    for (let i = 5 + draw(36); i > 0 && log.length < ticks; i--) {
      log.push(keys);
    }
  }
  return log;
}

interface Watch {
  readonly problems: string[];
  /** Checks one tick, from `before` to `after`. */
  readonly tick: (before: GameState, after: GameState, tick: number) => void;
}

// Checks every tick against the invariants above, in a game in `maze` whose digit allows at
// most `max` enemies. Each Mazerat is checked against the walls once per place it stands on.
function watch(maze: Grid, max: number): Watch {
  const problems: string[] = [];
  const seen = new Set<string>();
  const tick = (before: GameState, after: GameState, n: number): void => {
    const report = (what: string): void => {
      if (problems.length < 20) problems.push(`tick ${n}: ${what}`);
    };

    if (after.mazerats.length > max) {
      report(`${after.mazerats.length} enemies, more than ${max}`);
    }
    for (const s of after.mazerats) {
      const k = key(s);
      if (seen.has(k)) continue;
      seen.add(k);
      if (!inside(maze, s)) report(`Mazerat outside at ${k}`);
      else if (!clear(maze, box(s, MAZERAT_W, MAZERAT_H))) {
        report(`Mazerat on a wall at ${k}`);
      }
    }

    const was = new Map(before.nests.map((h) => [key(h), h]));
    let hitsTaken = 0;
    for (const h of after.nests) {
      const k = key(h);
      const old = was.get(k);
      if (!inside(maze, h)) report(`nest outside at ${k}`);
      else if (!clear(maze, box(h, NEST, NEST))) {
        report(`nest on a wall at ${k}`);
      }
      if (!Number.isInteger(h.hits) || h.hits < 0 || h.hits >= HITS) {
        report(`a live nest at ${k} with ${h.hits} hits`);
      }
      if (old === undefined) {
        report(`a nest appeared at ${k}`);
        continue;
      }
      if (h.hits < old.hits) report(`nest at ${k} lost hits`);
      hitsTaken += Math.max(0, h.hits - old.hits);
      was.delete(k);
    }
    // The nests left in `was` were destroyed this tick, each by its 20th hit; every hit is a
    // shot that was in flight, the Vermazer's or a Mazerat's, so a nest is never destroyed early.
    for (const old of was.values()) hitsTaken += HITS - old.hits;
    const inFlight = before.shots.length + before.mazeratShots.length;
    if (hitsTaken > inFlight) {
      report(
        `${hitsTaken} hits needed (${was.size} nests destroyed) from ${inFlight} shots in flight`,
      );
    }
    // Each live nest spawns at most one Mazerat a tick; with no nest, none appears.
    const added = after.mazerats.length - before.mazerats.length;
    if (added > before.nests.length) {
      report(`${added} Mazerats spawned by ${before.nests.length} nests`);
    }
  };
  return { problems, tick };
}

// --- A Vermazer that hunts the nests down ----------------------------------------------------

// Whether the Vermazer's footprint fits at each position, row-major.
function vermazerFits(maze: Grid): Uint8Array {
  const fits = new Uint8Array(maze.width * maze.height);
  for (let y = 0; y < maze.height; y++) {
    for (let x = 0; x < maze.width; x++) {
      fits[y * maze.width + x] = clear(maze, box({ x, y }, VERMAZER, VERMAZER))
        ? 1
        : 0;
    }
  }
  return fits;
}

// The positions where the Vermazer fits and touches no nest.
function walkable(maze: Grid, fits: Uint8Array, nests: readonly Nest[]) {
  const ok = Uint8Array.from(fits);
  for (const h of nests) {
    for (let dy = -VERMAZER + 1; dy < NEST; dy++) {
      for (let dx = -VERMAZER + 1; dx < NEST; dx++) {
        const p = wrap(maze, { x: h.x + dx, y: h.y + dy });
        ok[p.y * maze.width + p.x] = 0;
      }
    }
  }
  return ok;
}

// Distances by straight steps from `from` over walkable positions; -1 where unreachable.
function distances(maze: Grid, ok: Uint8Array, from: Point): Int32Array {
  const dist = new Int32Array(maze.width * maze.height).fill(-1);
  const start = from.y * maze.width + from.x;
  if (ok[start] === 0) return dist;
  dist[start] = 0;
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    const x = i % maze.width;
    const y = Math.floor(i / maze.width);
    for (const [dx, dy] of STRAIGHT) {
      const p = wrap(maze, { x: x + dx, y: y + dy });
      const j = p.y * maze.width + p.x;
      if (ok[j] === 1 && dist[j] === -1) {
        dist[j] = dist[i] + 1;
        queue.push(j);
      }
    }
  }
  return dist;
}

// Spec 2.5 and 2.10, the test's own model of a straight shot from `start`: one cell at a time
// until its footprint would cover a wall. Returns the index of the first nest it enters, or -1.
function shotHits(
  maze: Grid,
  start: Point,
  dx: number,
  dy: number,
  nests: readonly Nest[],
): number {
  let p = start;
  for (let n = 0; n < 1000; n++) {
    const next = { x: p.x + dx, y: p.y + dy };
    if (!clear(maze, box(next, SHOT, SHOT))) return -1;
    const hit = nests.findIndex((h) =>
      overlaps(maze, box(next, SHOT, SHOT), box(h, NEST, NEST)),
    );
    if (hit >= 0) return hit;
    p = next;
  }
  return -1;
}

interface Spot {
  readonly at: Point;
  readonly dx: Axis;
  readonly dy: Axis;
}

// A walkable position from which a straight shot hits nest `target` first, and its firing
// direction; the reachable one nearest the Vermazer, or undefined.
function firingSpot(
  maze: Grid,
  ok: Uint8Array,
  nests: readonly Nest[],
  target: number,
  fromVermazer: Int32Array,
): Spot | undefined {
  const h = nests[target];
  let best: Spot | undefined;
  let bestDistance = Infinity;
  for (const [dx, dy] of STRAIGHT) {
    for (let gap = 0; gap <= 8; gap++) {
      for (let side = -2; side <= 2; side++) {
        // The Vermazer beyond the nest's side opposite (dx, dy), `gap` cells from the place where
        // the shot appears, and `side` cells along that side.
        const at = wrap(maze, {
          x:
            dx > 0
              ? h.x - VERMAZER - SHOT - gap
              : dx < 0
                ? h.x + NEST + SHOT + gap
                : h.x + side,
          y:
            dy > 0
              ? h.y - VERMAZER - SHOT - gap
              : dy < 0
                ? h.y + NEST + SHOT + gap
                : h.y + side,
        });
        const i = at.y * maze.width + at.x;
        if (
          ok[i] === 0 ||
          fromVermazer[i] < 0 ||
          fromVermazer[i] >= bestDistance
        ) {
          continue;
        }
        const spawn = {
          x: dx < 0 ? at.x - SHOT : dx > 0 ? at.x + VERMAZER : at.x + 1,
          y: dy < 0 ? at.y - SHOT : dy > 0 ? at.y + VERMAZER : at.y + 1,
        };
        if (!clear(maze, box(spawn, SHOT, SHOT))) continue;
        if (
          nests.some((o) =>
            overlaps(maze, box(spawn, SHOT, SHOT), box(o, NEST, NEST)),
          )
        ) {
          continue;
        }
        if (shotHits(maze, spawn, dx, dy, nests) !== target) continue;
        best = { at, dx, dy };
        bestDistance = fromVermazer[i];
      }
    }
  }
  return best;
}

interface Hunt {
  readonly problems: string[];
  readonly nests: number;
  readonly destroyed: number;
  /** For each destroyed nest, the hits it was seen to take, in order, before it went. */
  readonly hitRuns: number[][];
  /** For each destroyed nest, the shots fired at it until it went. */
  readonly shotsFired: number[];
  /** For each destroyed nest, the Vermazer's shots still in flight when it went. */
  readonly inFlight: number[];
  /** Mazerats spawned by the end of the hunt, and after another minute with no nest. */
  readonly mazeratsAtEnd: number;
  readonly mazeratsLater: number;
  readonly spawnedDuringHunt: number;
}

// Walks to each nest in turn, along the shortest way that touches no nest, and fires at it
// from a spot where every shot hits it, until it is destroyed. Then waits a minute. The
// Mazerats are removed as they appear, before their first step, so none gets in the way.
// How many of the Vermazer's shots `after` has that are not a shot of `before` moved on by one
// cell or left where it was: the shots fired this tick. Spec 2.5 (v0.25, WP 16c): a shot steps
// on ticks 1, 3, 5, 6, 8, 10, 11, ... after it appears, so not on every tick.
function newShots(
  maze: Grid,
  before: GameState["shots"],
  after: GameState["shots"],
): number {
  const flown = new Set(
    before.flatMap((s) => [
      key(wrap(maze, { x: s.x + s.dx, y: s.y + s.dy })) + `,${s.dx},${s.dy}`,
      key(s) + `,${s.dx},${s.dy}`,
    ]),
  );
  return after.filter((s) => !flown.has(key(s) + `,${s.dx},${s.dy}`)).length;
}

function hunt(seed: number, skill: string): Hunt {
  let state = createGame(seed, skill);
  const { maze } = state;
  const checks = watch(maze, MAX_ENEMIES[digitOf(skill) - 1]);
  const fits = vermazerFits(maze);
  const hitRuns: number[][] = [];
  const shotsFired: number[] = [];
  const inFlight: number[] = [];
  const nests = state.nests.length;
  let tick = 0;
  let spawned = 0;
  const advance = (keys: InputState): void => {
    const before = state;
    const after = step(state, keys);
    tick++;
    checks.tick(before, after, tick);
    spawned += Math.max(0, after.mazerats.length - before.mazerats.length);
    state = { ...after, mazerats: [], mazeratShots: [] };
  };

  while (state.nests.length > 0 && checks.problems.length === 0) {
    const ok = walkable(maze, fits, state.nests);
    const here = { x: state.vermazer.x, y: state.vermazer.y };
    const fromVermazer = distances(maze, ok, here);
    let target = -1;
    let spot: Spot | undefined;
    for (let i = 0; i < state.nests.length && spot === undefined; i++) {
      spot = firingSpot(maze, ok, state.nests, i, fromVermazer);
      target = i;
    }
    if (spot === undefined) {
      checks.problems.push(`seed ${seed}: the test found no spot to fire from`);
      break;
    }
    const aim = { x: state.nests[target].x, y: state.nests[target].y };

    // Walk there.
    const toSpot = distances(maze, ok, spot.at);
    const limit =
      tick + 3 * fromVermazer[spot.at.y * maze.width + spot.at.x] + 30;
    while (!same(state.vermazer, spot.at) && tick < limit) {
      const { x, y } = state.vermazer;
      const d = toSpot[y * maze.width + x];
      const [mx, my]: [Axis, Axis] = STRAIGHT.find(([dx, dy]) => {
        const p = wrap(maze, { x: x + dx, y: y + dy });
        return toSpot[p.y * maze.width + p.x] === d - 1;
      }) ?? [0, 0];
      advance(input(mx, my, 0, 0));
    }
    if (!same(state.vermazer, spot.at)) {
      checks.problems.push(
        `seed ${seed}: the Vermazer did not get to the spot`,
      );
      break;
    }

    // Fire until the nest is gone.
    const run: number[] = [];
    let fired = 0;
    const stop = tick + (HITS + 10) * FIRE_TICKS;
    while (tick < stop) {
      const before = state;
      advance(input(0, 0, spot.dx, spot.dy));
      fired += newShots(maze, before.shots, state.shots);
      const now = state.nests.find((h) => same(h, aim));
      if (now === undefined) {
        inFlight.push(state.shots.length);
        break;
      }
      const was = before.nests.find((h) => same(h, aim));
      if (was !== undefined && now.hits !== was.hits) run.push(now.hits);
      // The other nests take no hits.
      for (const h of state.nests) {
        const old = before.nests.find((o) => same(o, h));
        if (!same(h, aim) && old !== undefined && old.hits !== h.hits) {
          checks.problems.push(`tick ${tick}: nest at ${key(h)} was hit`);
        }
      }
    }
    if (state.nests.some((h) => same(h, aim))) {
      checks.problems.push(`seed ${seed}: nest at ${key(aim)} not destroyed`);
      break;
    }
    hitRuns.push(run);
    shotsFired.push(fired);
  }

  const mazeratsAtEnd = state.mazerats.length;
  const spawnedDuringHunt = spawned;
  for (let t = 0; t < MINUTE && checks.problems.length === 0; t++) {
    const before = spawned;
    advance(NO_INPUT);
    if (spawned > before) {
      checks.problems.push(`tick ${tick}: a Mazerat spawned with no nest left`);
    }
  }
  return {
    problems: checks.problems,
    nests,
    destroyed: hitRuns.length,
    hitRuns,
    shotsFired,
    inFlight,
    mazeratsAtEnd,
    mazeratsLater: state.mazerats.length,
    spawnedDuringHunt,
  };
}

// ===========================================================================================

describe("2.6 Skill level / 6.2 Invariants: the enemies fill the map up to the digit's maximum and no further", () => {
  it.each(DIGITS)(
    "digit %d, standing still",
    (digit) => {
      const skill = `${"ABC"[digit % 3]}${digit}`;
      const max = MAX_ENEMIES[digit - 1];
      const game = createGame(101 * digit, skill);
      expect(game.nests).toHaveLength(NESTS[digit - 1]);
      const checks = watch(game.maze, max);
      let state = game;
      let reached = -1;
      for (let tick = 1; tick <= PATIENCE; tick++) {
        const before = state;
        state = { ...step(state, NO_INPUT), mazeratShots: [] };
        checks.tick(before, state, tick);
        if (state.mazerats.length === max) {
          reached = tick;
          break;
        }
      }
      expect(checks.problems).toEqual([]);
      expect(reached, `${skill} never reached ${max} enemies`).toBeGreaterThan(
        0,
      );
      // It stays full: nothing is spawned beyond the maximum.
      for (let tick = 1; tick <= MINUTE; tick++) {
        const before = state;
        state = { ...step(state, NO_INPUT), mazeratShots: [] };
        checks.tick(before, state, reached + tick);
      }
      expect(checks.problems).toEqual([]);
      expect(state.mazerats).toHaveLength(max);
      expect(state.nests).toHaveLength(NESTS[digit - 1]);
    },
    SLOW,
  );
});

describe("6.2 Invariants: nests and Mazerats every tick of a game with random moving and firing (2.3, 2.10)", () => {
  const cases = [3, 4, 5].flatMap((seed) =>
    ["A1", "B5", "C9"].map((skill) => [seed * 7919, skill] as const),
  );

  it.each(cases)(
    "seed %d at %s, for two minutes",
    (seed, skill) => {
      let state = createGame(seed, skill);
      const checks = watch(state.maze, MAX_ENEMIES[digitOf(skill) - 1]);
      let shotTicks = 0;
      for (const [tick, keys] of inputLog(seed + 1, 2 * MINUTE).entries()) {
        const before = state;
        state = step(state, keys);
        checks.tick(before, state, tick + 1);
        if (state.shots.length > 0) shotTicks++;
      }
      expect(checks.problems).toEqual([]);
      // Guards: shots flew and Mazerats spawned.
      expect(shotTicks).toBeGreaterThan(100);
      expect(state.mazerats.length).toBeGreaterThan(0);
    },
    SLOW,
  );
});

describe("2.3 Nests / 6.2 Invariants: hunting down every nest", () => {
  it.each([
    [1, "A1"],
    [2, "B3"],
    [3, "C9"],
  ] as const)(
    "seed %d at %s: each nest takes exactly 20 hits, then no more Mazerats spawn",
    (seed, skill) => {
      const result = hunt(seed, skill);
      expect(result.problems).toEqual([]);
      expect(result.nests).toBe(NESTS[digitOf(skill) - 1]);
      expect(result.destroyed).toBe(result.nests);
      // Every nest survived 19 hits, taken one shot at a time, and the 20th shot destroyed it.
      // Spec 2.5 (v0.25, WP 16c): shots fly at 36 cells/s, so more shots than 20 may have been
      // fired when the 20th hits; those are still in flight.
      const nineteen = Array.from({ length: HITS - 1 }, (_, i) => i + 1);
      for (const run of result.hitRuns) expect(run).toEqual(nineteen);
      expect(result.shotsFired).toEqual(result.inFlight.map((n) => HITS + n));
      // The nests spawned while they lived; no nest is left to spawn more.
      expect(result.spawnedDuringHunt).toBeGreaterThan(0);
      expect(result.mazeratsLater).toBe(result.mazeratsAtEnd);
    },
    SLOW,
  );
});

describe("6.2 Determinism with nests", () => {
  it.each([0, 1, 42, 2 ** 32 - 1])(
    "seed %d and the same input log give the same nests and Mazerats",
    (seed) => {
      const log = inputLog(seed + 9, 2 * MINUTE);
      let a = createGame(seed, "C7");
      let b = createGame(seed, "C7");
      for (const keys of log) {
        a = step(a, keys);
        b = step(b, keys);
        expect(a.nests).toEqual(b.nests);
        expect(a.mazerats).toEqual(b.mazerats);
      }
      expect(a).toEqual(b);
      expect(a.mazerats.length).toBeGreaterThan(0);
    },
    SLOW,
  );

  it("different skill levels give different games for the same seed", () => {
    expect(createGame(1, "A1")).not.toEqual(createGame(1, "A9"));
    expect(createGame(1, "A1").nests).toHaveLength(3);
    expect(createGame(1, "A9").nests).toHaveLength(10);
  });
});
