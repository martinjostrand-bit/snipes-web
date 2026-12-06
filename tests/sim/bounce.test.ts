import { describe, expect, it } from "vitest";
import { cellAt, type Grid, type Point } from "../../src/core/grid";
import { createRng, nextFloat, type Rng } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";

// Spec 2.4, 2.5, 2.6, 2.10, 4.3, 6.2 and 9.1 WP 16: bouncing diagonal shots in whole games,
// run headless from a seed, a skill level and scripted input.
//
// Every tick, every shot in flight is accounted for. Spec 2.5 (v0.25, WP 16c): a shot steps on
// ticks 1, 3, 5, 6, 8, 10, 11, ... after the tick it appears, bounces included, and on the
// other ticks it is where it was. On a tick its step is due, a Vermazer's shot (`state.shots`)
// either moved one cell along its direction (`dx`, `dy`) from where it was, its next step
// being open (2.10); or bounced as 2.5 says (v0.24, WP 16b): it is diagonal, and its first
// straight step (horizontal heading up, vertical heading down) was blocked, so it is where it
// was with that step's direction reversed, or its second was, so it is at the first step's
// position with the other direction reversed. Otherwise it is new, just outside the Vermazer's
// footprint in its direction (2.10). No shot bounces more than 8 times. A Mazerat's shot
// (`state.mazeratShots`) either stepped on along its direction or stayed put, as the cycle
// says, or is new, just outside a Mazerat's footprint in the Mazerat's direction or one-eighth of
// a turn from it (2.4, 6.2, v0.25): it never bounces. No cell covered by a shot is a wall
// (6.2). At letters without bouncing, no shot bounces. The same seed and input log give the
// same game.

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];

const VERMAZER = 4;
const SHOT = 2;
const MAZERAT_W = 4;
const MAZERAT_H = 2;
const MOST = 8; // 2.5: N is at most 8
const MINUTE = 60 * 60;
const SLOW = 120_000;

const UP: Dir = [0, -1];
const UP_RIGHT: Dir = [1, -1];
const RIGHT: Dir = [1, 0];
const DOWN_RIGHT: Dir = [1, 1];
const DOWN: Dir = [0, 1];
const DOWN_LEFT: Dir = [-1, 1];
const LEFT: Dir = [-1, 0];
const UP_LEFT: Dir = [-1, -1];
const DIAGONALS: readonly Dir[] = [UP_RIGHT, DOWN_RIGHT, DOWN_LEFT, UP_LEFT];
const STRAIGHTS: readonly Dir[] = [UP, RIGHT, DOWN, LEFT];
const AXES: Axis[] = [-1, 0, 1];

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

function wrapped(maze: Grid, p: Point): Point {
  return { x: mod(p.x, maze.width), y: mod(p.y, maze.height) };
}

function plus(p: Point, [dx, dy]: Dir): Point {
  return { x: p.x + dx, y: p.y + dy };
}

function at(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

// The 8 directions clockwise on the screen, and the one k eighths of a turn from d.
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

function rotate(d: Dir, k: number): Dir {
  const i = CLOCKWISE.findIndex((c) => c[0] === d[0] && c[1] === d[1]);
  return CLOCKWISE[(((i + k) % 8) + 8) % 8];
}

// Spec 2.5 (v0.25): whether a shot steps on the t-th tick after the tick it appeared on.
function stepsOn(t: number): boolean {
  return t > 0 && [0, 1, 3].includes(t % 5);
}

function dirOf(s: { readonly dx: number; readonly dy: number }): Dir {
  return [(s.dx + 0) as Axis, (s.dy + 0) as Axis];
}

function same(a: Dir, b: Dir): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function diagonal([dx, dy]: Dir): boolean {
  return dx !== 0 && dy !== 0;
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

// Spec 2.10: whether a shot's footprint at p covers no wall, with wrap-around.
function fits(maze: Grid, p: Point): boolean {
  for (let dy = 0; dy < SHOT; dy++) {
    for (let dx = 0; dx < SHOT; dx++) {
      if (cellAt(maze, { x: p.x + dx, y: p.y + dy }) === "wall") return false;
    }
  }
  return true;
}

// Spec 2.5: the position after a diagonal shot's first straight step from p: horizontal
// heading up, vertical heading down.
function firstStep(p: Point, [dx, dy]: Dir): Point {
  return dy < 0 ? { x: p.x + dx, y: p.y } : { x: p.x, y: p.y + dy };
}

// Spec 2.5 and 2.10: whether a shot at p going d may not move on.
function blockedAt(maze: Grid, p: Point, d: Dir): { blocked: boolean } {
  const blocked =
    !fits(maze, plus(p, d)) || (diagonal(d) && !fits(maze, firstStep(p, d)));
  return { blocked };
}

// Spec 2.5: where a blocked diagonal shot at p going d is after a bounce, its new direction,
// and what kind of bounce it was: on the first step it stays and that step's direction
// reverses; on the second it ends at the first step's position and the other reverses.
function bounce(
  maze: Grid,
  p: Point,
  [dx, dy]: Dir,
): { at: Point; dir: Dir; kind: string } {
  const flipX: Dir = [(0 - dx) as Axis, dy];
  const flipY: Dir = [dx, (0 - dy) as Axis];
  if (!fits(maze, firstStep(p, [dx, dy]))) {
    return dy < 0
      ? { at: wrapped(maze, p), dir: flipX, kind: "first step, dx" }
      : { at: wrapped(maze, p), dir: flipY, kind: "first step, dy" };
  }
  const at = wrapped(maze, firstStep(p, [dx, dy]));
  return dy < 0
    ? { at, dir: flipY, kind: "second step, dy" }
    : { at, dir: flipX, kind: "second step, dx" };
}

// Spec 2.10: where a shot fired d appears, next to a footprint of width x height at p.
function spawnNext(p: Point, width: number, height: number, [dx, dy]: Dir) {
  return {
    x: dx < 0 ? p.x - SHOT : dx > 0 ? p.x + width : p.x + (width - SHOT) / 2,
    y: dy < 0 ? p.y - SHOT : dy > 0 ? p.y + height : p.y + (height - SHOT) / 2,
  };
}

function drawer(seed: number): (n: number) => number {
  let rng: Rng = createRng(seed);
  return (n) => {
    const [value, next] = nextFloat(rng);
    rng = next;
    return Math.floor(value * n);
  };
}

// A scripted input log: new movement and fire keys every 20 ticks, three times in four a
// diagonal fire key; Space now and then.
function inputLog(seed: number, ticks: number): InputState[] {
  const draw = drawer(seed);
  const log: InputState[] = [];
  let keys = NO_INPUT;
  for (let t = 0; t < ticks; t++) {
    if (t % 20 === 0) {
      const fire = draw(4) === 0 ? STRAIGHTS[draw(4)] : DIAGONALS[draw(4)];
      keys = {
        moveX: AXES[draw(3)],
        moveY: AXES[draw(3)],
        fast: draw(8) === 0,
        fireX: fire[0],
        fireY: fire[1],
      };
    }
    log.push(keys);
  }
  return log;
}

interface Watch {
  readonly problems: string[];
  readonly kinds: Map<string, number>;
  /** The bounces of each Vermazer's shot in flight, in the order of `state.shots`. */
  counts: number[];
  /** The ticks since each shot in flight appeared, in the order of `state.shots` and of
   * `state.mazeratShots`. */
  ages: number[];
  mazeratAges: number[];
  /** Shots that stayed put on a tick their step was not due. */
  stayed: number;
  most: number;
  diagonalShots: number;
}

// Spec 2.4, 2.5, 2.10 and 6.2: every shot after the tick from `before` to `after`, accounted
// for.
function check(
  watch: Watch,
  before: GameState,
  after: GameState,
  tick: number,
): void {
  const { maze } = after;
  const report = (what: string): void => {
    if (watch.problems.length < 10) {
      watch.problems.push(`tick ${tick}: ${what}`);
    }
  };
  const counts: number[] = [];
  const ages: number[] = [];
  // Each shot before is matched to at most one shot after: two shots may share a place, one
  // that stayed put and one that stepped onto it.
  const used = new Set<number>();
  for (const a of after.shots) {
    const d = dirOf(a);
    if (!inside(maze, a) || !fits(maze, a)) {
      report(`a Vermazer's shot at ${a.x},${a.y} covers a wall`);
    }
    let count: number | undefined;
    let age = 0;
    for (const [i, b] of before.shots.entries()) {
      if (used.has(i)) continue;
      const bd = dirOf(b);
      const now = watch.ages[i] + 1;
      age = now;
      if (!stepsOn(now)) {
        if (same(bd, d) && at(b, a)) {
          count = watch.counts[i];
          watch.stayed++;
          used.add(i);
          break;
        }
        continue;
      }
      const { blocked } = blockedAt(maze, b, bd);
      if (!blocked && same(bd, d) && at(wrapped(maze, plus(b, bd)), a)) {
        count = watch.counts[i];
        used.add(i);
        break;
      }
      if (blocked && diagonal(bd)) {
        const turn = bounce(maze, b, bd);
        if (at(turn.at, a) && same(turn.dir, d)) {
          count = watch.counts[i] + 1;
          used.add(i);
          watch.kinds.set(turn.kind, (watch.kinds.get(turn.kind) ?? 0) + 1);
          break;
        }
      }
    }
    if (count === undefined) {
      age = 0;
      if (
        at(wrapped(maze, spawnNext(after.vermazer, VERMAZER, VERMAZER, d)), a)
      ) {
        count = 0;
        if (diagonal(d)) watch.diagonalShots++;
      } else {
        report(
          `a Vermazer's shot at ${a.x},${a.y} going ${d.join(",")} came from nowhere`,
        );
        count = 0;
      }
    }
    if (count > MOST) report(`a shot bounced ${count} times`);
    watch.most = Math.max(watch.most, count);
    counts.push(count);
    ages.push(age);
  }
  watch.counts = counts;
  watch.ages = ages;

  const mazeratAges: number[] = [];
  const usedMazerat = new Set<number>();
  for (const a of after.mazeratShots) {
    const d = dirOf(a);
    if (!inside(maze, a) || !fits(maze, a)) {
      report(`a Mazerat's shot at ${a.x},${a.y} covers a wall`);
    }
    const flown = before.mazeratShots.findIndex((b, i) => {
      if (usedMazerat.has(i) || !same(dirOf(b), d)) return false;
      if (!stepsOn(watch.mazeratAges[i] + 1)) return at(b, a);
      return !blockedAt(maze, b, d).blocked && at(wrapped(maze, plus(b, d)), a);
    });
    const fired = after.mazerats.some((s) =>
      [0, 1, -1].some((k) => {
        const F = rotate(dirOf(s), k);
        return (
          same(F, d) &&
          at(wrapped(maze, spawnNext(s, MAZERAT_W, MAZERAT_H, F)), a)
        );
      }),
    );
    if (flown < 0 && !fired) {
      report(
        `a Mazerat's shot at ${a.x},${a.y} going ${d.join(",")} came from nowhere`,
      );
    }
    if (flown >= 0) usedMazerat.add(flown);
    mazeratAges.push(flown < 0 ? 0 : watch.mazeratAges[flown] + 1);
  }
  watch.mazeratAges = mazeratAges;
}

function play(seed: number, skill: string, ticks: number): Watch {
  let state: GameState = { ...createGame(seed, skill), lives: 1000 };
  const watch: Watch = {
    problems: [],
    kinds: new Map(),
    counts: [],
    ages: [],
    mazeratAges: [],
    stayed: 0,
    most: 0,
    diagonalShots: 0,
  };
  for (const [i, keys] of inputLog(seed + 1, ticks).entries()) {
    const before = state;
    state = step(state, keys);
    check(watch, before, state, i + 1);
    if (state.cleared || state.gameOver) break;
  }
  return watch;
}

// ===========================================================================================

describe("6.2 Invariants: shots in whole games at letters with bouncing (2.5, 2.10)", () => {
  const cases = [
    [31, "G5"],
    [32, "L9"],
    [33, "R3"],
    [34, "W7"],
    [35, "Z9"],
  ] as const;
  const seen = new Map<string, Watch>();
  const watchOf = (seed: number, skill: string): Watch => {
    const key = `${seed} ${skill}`;
    let w = seen.get(key);
    if (w === undefined) {
      w = play(seed, skill, 2 * MINUTE);
      seen.set(key, w);
    }
    return w;
  };

  it.each(cases)(
    "seed %d at %s, two minutes of moving and firing: every shot moves, bounces or is new as 2.5 says",
    (seed, skill) => {
      expect(watchOf(seed, skill).problems).toEqual([]);
    },
    SLOW,
  );

  it(
    "the Vermazer's diagonal shots bounce in these games, each kind of bounce, more than once",
    () => {
      // Guard: the checks above saw bounces, so they checked something.
      const kinds = new Map<string, number>();
      let most = 0;
      let diagonalShots = 0;
      for (const [seed, skill] of cases) {
        const w = watchOf(seed, skill);
        for (const [k, n] of w.kinds) kinds.set(k, (kinds.get(k) ?? 0) + n);
        most = Math.max(most, w.most);
        diagonalShots += w.diagonalShots;
      }
      expect(diagonalShots).toBeGreaterThan(50);
      // And shots stayed put between their steps (2.5, v0.25).
      expect(
        cases.some(([seed, skill]) => watchOf(seed, skill).stayed > 0),
      ).toBe(true);
      for (const kind of [
        "first step, dx",
        "first step, dy",
        "second step, dx",
        "second step, dy",
      ]) {
        expect(kinds.get(kind) ?? 0, kind).toBeGreaterThan(0);
      }
      expect(most).toBeGreaterThan(1);
    },
    SLOW,
  );
});

describe("6.2 Invariants: no shot bounces at letters without bouncing (2.5, 2.6)", () => {
  it.each([
    [41, "A5"],
    [42, "F9"],
    [43, "P3"],
  ] as const)(
    "seed %d at %s, two minutes of moving and firing",
    (seed, skill) => {
      const w = play(seed, skill, 2 * MINUTE);
      expect(w.problems).toEqual([]);
      expect([...w.kinds.values()].reduce((a, b) => a + b, 0)).toBe(0);
      // Guard: diagonal shots were fired, so they could have bounced.
      expect(w.diagonalShots).toBeGreaterThan(10);
    },
    SLOW,
  );
});

describe("6.2 Determinism with bouncing shots", () => {
  it.each([0, 7, 2 ** 32 - 1])(
    "seed %d at L9 and the same input log give the same game",
    (seed) => {
      const log = inputLog(seed + 5, MINUTE);
      let a = createGame(seed, "L9");
      let b = createGame(seed, "L9");
      for (const keys of log) {
        a = step(a, keys);
        b = step(b, keys);
      }
      expect(a).toEqual(b);
    },
    SLOW,
  );
});
