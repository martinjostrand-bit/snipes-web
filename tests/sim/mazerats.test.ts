import { describe, expect, it } from "vitest";
import { cellAt, createGrid, type Grid, type Point } from "../../src/core/grid";
import { createRng, nextFloat, type Rng } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";

// Spec 2.4, 2.5, 2.6, 2.10, 4.3, 6.2 and 9.1 WP 10: Mazerats in whole games and in rough grids,
// run headless. `state.mazerats` are the Mazerats in the order they appeared, each a 4 x 2
// footprint (`x`, `y` its top-left cell) with its direction (`dx`, `dy`) and turning sense
// `turn` (1 clockwise on the screen, -1 anticlockwise); `state.mazeratShots` are their shots in
// flight, 2 x 2 footprints with a direction, like the Vermazer's in `state.shots`.
//
// - Every step of a Mazerat is checked against the test's own model of 2.4: where it goes, the
//   direction it ends with, the PRNG draws it uses (one `nextFloat` each, in the order 2.4
//   gives, nothing else), the shot it fires and when it steps next. Nests count like walls
//   in the corner-gap test for a Mazerat (2.4, spec v0.11).
// - In whole games, every tick: no cell covered by a Mazerat or a Mazerat's shot is a wall, no
//   Mazerat covers a nest, the enemies stay within the digit's maximum, and every Mazerat shot
//   either has just been fired by a Mazerat, appearing just outside its footprint in its
//   direction or one-eighth of a turn from it, or steps on the 2.5 cycle: one cell along its
//   line on ticks 1, 3, 5, 6, 8, 10, 11, ... after it appeared, and not at all on the others
//   (6.2, v0.25).
// - Spec 2.4 (v0.25, WP 16c): the model fires by rules 1 to 3 of Firing, a Mazerat with all 8
//   directions blocked ends with the direction it started trying from, and only a diagonal
//   step kept on the keep chance is followed by 13 ticks. A Mazerat's shot may hold more than
//   `{ x, y, dx, dy }` (its place in its step cycle); the tests compare only these four.
//
// 2.4 does not fix the order of the list a random direction is taken from, only that it is
// fixed, so the tests learn it from the game first. Ghosts come with WP 15, so whole games use
// letters without ghosts (A to C).
//
// Spec 2.2 and 9.1 WP 11: a Mazerat's shot that reaches the Vermazer and a Mazerat that touches it
// kill the Vermazer: `state.lives` goes down by one, and `state.respawn` is above 0 while the
// Vermazer is out of play, waiting to come back somewhere else. Where a test follows a Mazerat's
// steps, or measures how it closes in, it stops at the Vermazer's death.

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

const VERMAZER = 4;
const SHOT = 2;
const NEST = 4;
const MAZERAT_W = 4;
const MAZERAT_H = 2;
const KEEP = 3 / 4;
const RANDOM_TURN = 1 / 4;
const STRAIGHT_WAIT = 10;
const DIAGONAL_WAIT = 13;
const MINUTE = 60 * 60;
const MAX_ENEMIES = [10, 20, 30, 40, 60, 80, 100, 120, 150]; // 2.6, digits 1 to 9
const ACCURACY = [
  2, 3, 4, 3, 4, 4, 3, 4, 3, 4, 4, 5, 3, 4, 3, 4, 3, 4, 3, 4, 4, 5, 4, 4, 5, 5,
]; // 2.6, letters A to Z
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const AXES: Axis[] = [-1, 0, 1];
const SLOW = 120_000;

// The 8 directions clockwise on the screen.
const CLOCKWISE: readonly Dir[] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

function same(a: Dir, b: Dir): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function index(d: Dir): number {
  return CLOCKWISE.findIndex((c) => same(c, d));
}

function rotate(d: Dir, k: number): Dir {
  return CLOCKWISE[(((index(d) + k) % 8) + 8) % 8];
}

function dirOf(s: { readonly dx: number; readonly dy: number }): Dir {
  return [s.dx as Axis, s.dy as Axis];
}

function diagonal([dx, dy]: Dir): boolean {
  return dx !== 0 && dy !== 0;
}

// Spec 2.5 (v0.25): whether a shot steps on the t-th tick after the tick it appeared on: on
// ticks 1, 3, 5, 6, 8, 10, 11, ..., 3 steps every 5 ticks.
function stepsOn(t: number): boolean {
  return t > 0 && [0, 1, 3].includes(t % 5);
}

function bare(s: Shot): Shot {
  return { x: s.x, y: s.y, dx: s.dx, dy: s.dy };
}

// Spec 2.4 (v0.25): the firing direction F of a Mazerat going d with the direction P to the
// Vermazer and the distances dx, dy to it, or undefined when there is none. Rule 1: F = d when
// P = d, for a diagonal only when |(|dx| - |dy|)| < 4. Rules 2 and 3 apply only when P != d:
// with Y <= 2, F is right when P and d both point right, left when both point left; otherwise,
// with X <= 2, up when both point up, down when both point down.
function firing(
  d: Dir,
  aim: { readonly d: Dir; readonly dx: number; readonly dy: number },
): { F: Dir | undefined; rule: string } {
  const p = aim.d;
  if (same(p, d)) {
    const ok =
      !diagonal(d) || Math.abs(Math.abs(aim.dx) - Math.abs(aim.dy)) < 4;
    return { F: ok ? d : undefined, rule: ok ? "rule 1" : "off the diagonal" };
  }
  const X = Math.floor(Math.abs(aim.dx) / 2);
  const Y = Math.floor(Math.abs(aim.dy) / 2);
  if (Y <= 2 && p[0] !== 0 && p[0] === d[0]) {
    return { F: [p[0], 0], rule: "rule 2" };
  }
  if (X <= 2 && p[1] !== 0 && p[1] === d[1]) {
    return { F: [0, p[1]], rule: "rule 3" };
  }
  return { F: undefined, rule: "no F" };
}

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

function wrapped(maze: Grid, p: Point): Point {
  return { x: mod(p.x, maze.width), y: mod(p.y, maze.height) };
}

function drawer(seed: number): (n: number) => number {
  let rng: Rng = createRng(seed);
  return (n) => {
    const [value, next] = nextFloat(rng);
    rng = next;
    return Math.floor(value * n);
  };
}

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

function skip(rng: Rng, n: number): Rng {
  let r = rng;
  for (let i = 0; i < n; i++) r = nextFloat(r)[1];
  return r;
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

// Whether two boxes share a cell, with wrap-around.
function overlaps(maze: Grid, a: Box, b: Box): boolean {
  return (
    spans(a.x, a.width, b.x, b.width, maze.width) &&
    spans(a.y, a.height, b.y, b.height, maze.height)
  );
}

// Whether [a, a + aLength) and [b, b + bLength) meet on an axis that wraps after `size`.
function spans(
  a: number,
  aLength: number,
  b: number,
  bLength: number,
  size: number,
): boolean {
  const offset = mod(a - b, size);
  return offset < bLength || offset > size - aLength;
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

function mazeratBox(p: Point): Box {
  return { x: p.x, y: p.y, width: MAZERAT_W, height: MAZERAT_H };
}

function shotBox(p: Point): Box {
  return { x: p.x, y: p.y, width: SHOT, height: SHOT };
}

function nestBox(p: Point): Box {
  return { x: p.x, y: p.y, width: NEST, height: NEST };
}

function where(p: Point): Point {
  return { x: p.x, y: p.y };
}

function vermazerBox(p: Point): Box {
  return { x: p.x, y: p.y, width: VERMAZER, height: VERMAZER };
}

// Spec 2.4: where a Mazerat at `p` firing d puts its shot, wrapped.
function shotStart(maze: Grid, p: Point, [dx, dy]: Dir): Point {
  return wrapped(maze, {
    x: dx < 0 ? p.x - SHOT : dx > 0 ? p.x + MAZERAT_W : p.x + 1,
    y: dy < 0 ? p.y - SHOT : dy > 0 ? p.y + MAZERAT_H : p.y,
  });
}

// --- The test's own model of a Mazerat's step (2.4) ------------------------------------------

// The shortest signed distance from a to b on an axis of `size` cells; exactly half the
// axis counts as positive.
function signed(a: number, b: number, size: number): number {
  const d = mod(b - a, size);
  return d > size / 2 ? d - size : d;
}

function toward(maze: Grid, from: Point, vermazer: Point) {
  const dx = signed(from.x, vermazer.x, maze.width);
  const dy = signed(from.y, vermazer.y, maze.height);
  let d: Dir;
  if (Math.abs(dx) < 2) d = [0, dy < 0 ? -1 : 1];
  else if (Math.abs(dy) < 2) d = [dx < 0 ? -1 : 1, 0];
  else d = [dx < 0 ? -1 : 1, dy < 0 ? -1 : 1];
  return { d, dx, dy };
}

function mazeratOpen(maze: Grid, nests: readonly Point[], p: Point): boolean {
  const box = mazeratBox(p);
  return (
    clear(maze, box) && !nests.some((h) => overlaps(maze, box, nestBox(h)))
  );
}

// Spec 2.4 (v0.11): a step is open for a Mazerat when its footprint there covers no wall and
// no nest cell and it is not a diagonal through a corner gap. For a Mazerat, a straight position
// on the way of a diagonal counts as blocked when it covers a wall or a nest cell, so it cannot
// squeeze between a nest and a wall or between two nests.
function canStep(
  maze: Grid,
  nests: readonly Point[],
  p: Point,
  d: Dir,
): boolean {
  const to = { x: p.x + d[0], y: p.y + d[1] };
  if (!mazeratOpen(maze, nests, to)) return false;
  if (!diagonal(d)) return true;
  const across = { x: to.x, y: p.y };
  const down = { x: p.x, y: to.y };
  return mazeratOpen(maze, nests, across) || mazeratOpen(maze, nests, down);
}

// Whether a diagonal step is refused only because a nest blocks a straight position on the
// way: with walls alone it would be allowed.
function nestGap(
  maze: Grid,
  nests: readonly Point[],
  p: Point,
  d: Dir,
): boolean {
  const to = { x: p.x + d[0], y: p.y + d[1] };
  if (!diagonal(d) || !mazeratOpen(maze, nests, to)) return false;
  if (canStep(maze, nests, p, d)) return false;
  const across = { x: to.x, y: p.y };
  const down = { x: p.x, y: to.y };
  return clear(maze, mazeratBox(across)) || clear(maze, mazeratBox(down));
}

interface Prediction {
  readonly at: Point;
  readonly dir: Dir;
  readonly draws: number;
  readonly shot: Shot | undefined;
  /** Ticks to the next step. */
  readonly wait: number;
  readonly kind: string[];
}

function predict(
  maze: Grid,
  nests: readonly Point[],
  vermazer: Point,
  mazerat: Mazerat,
  rng: Rng,
  accuracy: number,
  randomList: readonly Dir[],
): Prediction {
  const vs = values(rng, 8);
  let n = 0;
  const draw = (): number => vs[n++];
  const kind: string[] = [];
  const from = { x: mazerat.x, y: mazerat.y };
  let dir = dirOf(mazerat);
  let moved = false;
  let kept = false;
  const tried = (c: Dir): boolean => {
    if (nestGap(maze, nests, from, c) && !kind.includes("nest gap")) {
      kind.push("nest gap");
    }
    return canStep(maze, nests, from, c);
  };
  if (draw() < KEEP) {
    if (tried(dir)) {
      moved = true;
      kept = true;
      kind.push("kept");
    } else {
      kind.push("blocked");
    }
  }
  if (!moved) {
    let d: Dir;
    if (draw() < RANDOM_TURN) {
      d = randomList[Math.floor(draw() * 8)];
      kind.push("random");
    } else {
      d = toward(maze, from, vermazer).d;
      kind.push("toward");
    }
    for (let k = 0; k < 8; k++) {
      dir = rotate(d, k * mazerat.turn);
      if (tried(dir)) {
        moved = true;
        if (k > 0) kind.push("turned");
        break;
      }
    }
    if (!moved) {
      // WP 16c: it ends with the direction it started trying from.
      dir = d;
      kind.push("stuck");
      if (diagonal(d)) kind.push("stuck diagonal");
    }
  }
  const at = moved
    ? wrapped(maze, { x: from.x + dir[0], y: from.y + dir[1] })
    : from;
  // WP 16c: 13 ticks only after a diagonal step kept on the keep chance (sub-step 1).
  const wait = kept && diagonal(dir) ? DIAGONAL_WAIT : STRAIGHT_WAIT;
  if (moved && !kept && diagonal(dir)) kind.push("turned diagonal");
  let shot: Shot | undefined;
  const aim = toward(maze, at, vermazer);
  const { F, rule } = firing(dir, aim);
  kind.push(rule);
  if (F !== undefined) {
    if (!same(F, dir)) kind.push(`${rule} sideways`);
    const s = Math.floor(
      (Math.abs(aim.dx) + Math.abs(aim.dy)) / 2 ** (accuracy + 1),
    );
    if (s > 10) {
      kind.push("too far");
    } else if (draw() < 1 / 2 ** (s + 1)) {
      const start = shotStart(maze, at, F);
      if (clear(maze, shotBox(start))) {
        shot = { x: start.x, y: start.y, dx: F[0], dy: F[1] };
        kind.push("fired");
        if (!same(F, dir)) kind.push("fired sideways");
      } else {
        kind.push("start on a wall");
      }
    } else {
      kind.push("held fire");
    }
  }
  return { at, dir, draws: n, shot, wait, kind };
}

// --- Games ---------------------------------------------------------------------------------

const open = createGrid(320, 320, () => "open");

let template: Mazerat | undefined;

// A Mazerat that has just appeared, spawned by a lone nest in the open.
function newMazerat(): Mazerat {
  if (template !== undefined) return template;
  const game = createGame(1, "A9");
  let state: GameState = {
    ...game,
    maze: open,
    vermazer: { ...game.vermazer, x: 4, y: 4 },
    nests: [{ ...game.nests[0], x: 40, y: 30, hits: 0 }],
    mazerats: [],
    shots: [],
    mazeratShots: [],
  };
  for (let t = 0; t < 10 * MINUTE && state.mazerats.length === 0; t++) {
    state = step(state, NO_INPUT);
  }
  if (state.mazerats.length === 0) throw new Error("No Mazerat appeared");
  template = state.mazerats[0];
  return template;
}

function mazerat(p: Point, d: Dir, turn: Turn): Mazerat {
  return { ...newMazerat(), x: p.x, y: p.y, dx: d[0], dy: d[1], turn };
}

function arena(
  maze: Grid,
  vermazer: Point,
  mazerats: readonly Mazerat[],
  nests: readonly Point[],
  skill: string,
  rng: Rng,
): GameState {
  const game = createGame(1, skill);
  return {
    ...game,
    maze,
    vermazer: { ...game.vermazer, x: vermazer.x, y: vermazer.y },
    nests: nests.map((h) => ({ ...game.nests[0], x: h.x, y: h.y, hits: 0 })),
    mazerats,
    shots: [],
    mazeratShots: [],
    rng,
  };
}

function rngIn(...ranges: (readonly [number, number])[]): Rng {
  for (let seed = 0; seed < 10_000_000; seed++) {
    const rng = createRng(seed);
    const v = values(rng, ranges.length);
    if (ranges.every(([from, to], i) => v[i] >= from && v[i] < to)) return rng;
  }
  throw new Error("No PRNG state found");
}

let learned: Dir[] | undefined;

// The fixed list a random direction is taken from, learned from the game: the direction a
// Mazerat in the open turns to when the keep chance fails, the random-turn chance succeeds and
// the third value is in bucket b.
function randomList(): Dir[] {
  if (learned !== undefined) return learned;
  learned = Array.from({ length: 8 }, (_, b) => {
    const state = arena(
      open,
      { x: 150, y: 300 },
      [mazerat({ x: 150, y: 150 }, [-1, -1], 1)],
      [],
      "A1",
      rngIn([KEEP, 1], [0, RANDOM_TURN], [b / 8 + 1e-6, (b + 1) / 8 - 1e-6]),
    );
    return dirOf(step(state, NO_INPUT).mazerats[0]);
  });
  return learned;
}

// A rough, seeded grid: scattered wall cells at one of three densities, and here and there
// two wall cells that make a corner gap for a Mazerat.
function roughGrid(draw: (n: number) => number, width: number, height: number) {
  const density = [14, 7, 3][draw(3)];
  const walls = new Set<string>();
  const add = (x: number, y: number): void => {
    walls.add(`${mod(x, width)},${mod(y, height)}`);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (draw(density) === 0) add(x, y);
      if (draw(60) === 0) {
        add(x + MAZERAT_W, y);
        add(x, y + MAZERAT_H);
      }
    }
  }
  return createGrid(width, height, ({ x, y }) =>
    walls.has(`${x},${y}`) ? "wall" : "open",
  );
}

function randomSpot(
  draw: (n: number) => number,
  maze: Grid,
  ok: (p: Point) => boolean,
): Point | undefined {
  for (let tries = 0; tries < 500; tries++) {
    const p = { x: draw(maze.width), y: draw(maze.height) };
    if (ok(p)) return p;
  }
  return undefined;
}

// For a Mazerat at `p` going diagonally d, two nests: one on the cell that only the horizontal
// straight position on the way covers, the other on the cell that only the vertical one
// covers, neither on the Mazerat nor on the diagonal position (2.4, 2.10). Not wrapped.
function gapNests(p: Point, [dx, dy]: Dir): Point[] {
  const across = {
    x: dx > 0 ? p.x + MAZERAT_W : p.x - 1,
    y: dy > 0 ? p.y : p.y + MAZERAT_H - 1,
  };
  const down = {
    x: dx > 0 ? p.x : p.x + MAZERAT_W - 1,
    y: dy > 0 ? p.y + MAZERAT_H : p.y - 1,
  };
  return [
    {
      x: dx > 0 ? across.x : across.x - NEST + 1,
      y: dy > 0 ? across.y - NEST + 1 : across.y,
    },
    {
      x: dx > 0 ? down.x - NEST + 1 : down.x,
      y: dy > 0 ? down.y : down.y - NEST + 1,
    },
  ];
}

// An open spot for a Mazerat within a cell or two of the nest at `h`, or undefined.
function nearSpot(
  draw: (n: number) => number,
  maze: Grid,
  h: Point,
  ok: (p: Point) => boolean,
): Point | undefined {
  for (let tries = 0; tries < 100; tries++) {
    const p = wrapped(maze, {
      x: h.x - MAZERAT_W - 1 + draw(NEST + MAZERAT_W + 3),
      y: h.y - MAZERAT_H - 1 + draw(NEST + MAZERAT_H + 3),
    });
    if (ok(p)) return p;
  }
  return undefined;
}

// ===========================================================================================

describe("2.4 Mazerats: every step follows the rules, in rough grids with nests", () => {
  it(
    "matches the test's model in place, direction, PRNG draws, shot and next step",
    () => {
      const list = randomList();
      expect(new Set(list.map(index)).size).toBe(8);
      const problems: string[] = [];
      const kinds = new Map<string, number>();
      let checked = 0;
      for (let n = 0; n < 1500 && problems.length < 10; n++) {
        const draw = drawer(1000 + n);
        // In the long lane the Vermazer is on the Mazerat's rows, often far off.
        const [width, height] = [
          [48, 40],
          [64, 48],
          [200, 160],
          [800, 12],
        ][draw(4)];
        const lane = width === 800;
        const maze = roughGrid(draw, width, height);
        const nests: Point[] = [];
        for (let h = draw(4); h > 0; h--) {
          const p = randomSpot(draw, maze, (q) => clear(maze, nestBox(q)));
          if (p) nests.push(p);
        }
        // Half the time the Mazerat starts next to a nest, where the nest can block the way of
        // a diagonal step (2.4).
        const by = nests.length > 0 && draw(2) === 0 ? nests[0] : undefined;
        const at =
          by === undefined
            ? randomSpot(draw, maze, (q) => mazeratOpen(maze, nests, q))
            : nearSpot(draw, maze, by, (q) => mazeratOpen(maze, nests, q));
        if (!at) continue;
        // A third of the time nests are put on the way of a diagonal step, where they can make
        // a corner gap with each other or with a wall, and the Mazerat heads that way.
        let heading = CLOCKWISE[draw(8)];
        if (draw(3) === 0) {
          heading = CLOCKWISE[1 + 2 * draw(4)];
          for (const h of gapNests(at, heading)) {
            if (
              draw(3) > 0 &&
              clear(maze, nestBox(h)) &&
              !overlaps(maze, nestBox(h), mazeratBox(at)) &&
              nests.every((o) => !overlaps(maze, nestBox(h), nestBox(o)))
            ) {
              nests.push(wrapped(maze, h));
            }
          }
        }
        const vermazer = randomSpot(
          draw,
          maze,
          (q) =>
            clear(maze, vermazerBox(q)) && (!lane || Math.abs(q.y - at.y) < 2),
        );
        if (!vermazer) continue;
        const letter = LETTERS[draw(26)];
        const s = mazerat(at, heading, draw(2) === 0 ? 1 : -1);
        const rng = createRng(draw(2 ** 30));
        const accuracy = ACCURACY[LETTERS.indexOf(letter)];
        const a = predict(maze, nests, vermazer, s, rng, accuracy, list);

        const state = arena(maze, vermazer, [s], nests, `${letter}1`, rng);
        const after = step(state, NO_INPUT);
        const what = `case ${n}: ${letter}, Mazerat at ${at.x},${at.y} going ${s.dx},${s.dy} sense ${s.turn}, Vermazer at ${vermazer.x},${vermazer.y}, ${a.kind.join(" ")}`;
        if (after.mazerats.length !== 1) {
          // A nest spawned; its draws would mix with the Mazerat's.
          continue;
        }
        if (after.lives !== state.lives) {
          // The Mazerat killed the Vermazer; where the Vermazer comes back is WP 11's.
          continue;
        }
        const got = after.mazerats[0];
        if (got.x !== a.at.x || got.y !== a.at.y) {
          problems.push(
            `${what}: at ${got.x},${got.y}, want ${a.at.x},${a.at.y}`,
          );
          continue;
        }
        if (!same(dirOf(got), a.dir)) {
          problems.push(
            `${what}: going ${got.dx},${got.dy}, want ${a.dir.join(",")}`,
          );
          continue;
        }
        if (got.turn !== s.turn) problems.push(`${what}: sense changed`);
        if (after.rng.state !== skip(rng, a.draws).state) {
          problems.push(`${what}: not ${a.draws} draws`);
          continue;
        }
        const want = a.shot === undefined ? [] : [a.shot];
        const gotShots = after.mazeratShots.map(bare);
        if (JSON.stringify(gotShots) !== JSON.stringify(want)) {
          problems.push(
            `${what}: shots ${JSON.stringify(gotShots)}, want ${JSON.stringify(want)}`,
          );
          continue;
        }
        // It next draws exactly when its wait is over, and not before.
        let later = after;
        let next = -1;
        for (let t = 1; t <= DIAGONAL_WAIT + 1 && next < 0; t++) {
          const before = later;
          later = step(later, NO_INPUT);
          if (later.mazerats.length !== 1 || later.lives !== state.lives) break;
          if (later.rng.state !== before.rng.state) next = t;
        }
        if (
          later.mazerats.length === 1 &&
          later.lives === state.lives &&
          next !== a.wait
        ) {
          problems.push(
            `${what}: next step after ${next} ticks, want ${a.wait}`,
          );
          continue;
        }
        checked++;
        for (const k of a.kind) kinds.set(k, (kinds.get(k) ?? 0) + 1);
      }
      expect(problems).toEqual([]);
      expect(checked).toBeGreaterThan(1000);
      // Guards: every part of 2.4 was met.
      for (const k of [
        "kept",
        "blocked",
        "random",
        "toward",
        "turned",
        "stuck",
        "stuck diagonal",
        "turned diagonal",
        "fired",
        "held fire",
        "too far",
        "start on a wall",
        "off the diagonal",
        "nest gap",
        "rule 1",
        "rule 2",
        "rule 3",
        "rule 2 sideways",
        "rule 3 sideways",
        "fired sideways",
        "no F",
      ]) {
        expect(kinds.get(k) ?? 0, k).toBeGreaterThan(2);
      }
    },
    SLOW,
  );
});

// --- Whole games ---------------------------------------------------------------------------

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
  /** Mazerat shots fired, and those that reached the Vermazer in play and disappeared. */
  fired: number;
  reachedVermazer: number;
  /** Mazerat shots fired one-eighth of a turn from the Mazerat's direction (2.4 rules 2, 3). */
  firedSideways: number;
  /** Ticks on which a Mazerat shot in flight stayed put, and on which one stepped (2.5). */
  stayed: number;
  stepped: number;
  readonly tick: (before: GameState, after: GameState, n: number) => void;
}

// Checks every tick of a game in `maze` whose digit allows `max` enemies. The game must start
// with no Mazerat shots, so that the watch knows how long ago each one appeared.
function watch(maze: Grid, max: number): Watch {
  // The ticks since each Mazerat shot in flight appeared, in the order of `mazeratShots`.
  let ages: number[] = [];
  const w: Watch = {
    problems: [],
    fired: 0,
    reachedVermazer: 0,
    firedSideways: 0,
    stayed: 0,
    stepped: 0,
    tick: (before, after, n) => {
      const report = (what: string): void => {
        if (w.problems.length < 20) w.problems.push(`tick ${n}: ${what}`);
      };
      // Spec 2.7: no tick runs after the game is won or over; the state stays as it was.
      if (before.cleared || before.gameOver) return;
      if (after.mazerats.length > max)
        report(`${after.mazerats.length} enemies`);
      const key = (p: Shot | Mazerat): string =>
        `${p.x},${p.y},${p.dx},${p.dy}`;
      const was = new Set(before.mazerats.map(key));
      // Where each Mazerat on the map now would put a shot fired in its direction or
      // one-eighth of a turn from it (6.2, v0.25), and whether that is sideways.
      const starts = new Map<string, boolean>();
      for (const p of after.mazerats) {
        for (const k of [0, 1, -1]) {
          const F = rotate(dirOf(p), k);
          const start = shotStart(maze, p, F);
          const at = `${start.x},${start.y},${F[0]},${F[1]}`;
          starts.set(at, (starts.get(at) ?? false) || k !== 0);
        }
      }
      for (const [i, s] of after.mazerats.entries()) {
        const k = `Mazerat at ${s.x},${s.y}`;
        if (!inside(maze, s)) report(`${k} outside`);
        else if (!clear(maze, mazeratBox(s))) report(`${k} on a wall`);
        // A Mazerat never steps onto a nest (2.4). One that is on a nest has not moved since
        // the tick before, or has just appeared: where nests spawn is WP 09's.
        const onNest = after.nests.some((h) =>
          overlaps(maze, mazeratBox(s), nestBox(h)),
        );
        const stayed = was.has(key(s));
        if (
          onNest &&
          !stayed &&
          i < after.mazerats.length - before.nests.length
        ) {
          report(`${k} on a nest`);
        }
        if (index(dirOf(s)) < 0) report(`${k} going ${s.dx},${s.dy}`);
        if (s.turn !== 1 && s.turn !== -1) {
          report(`${k} with sense ${String(s.turn)}`);
        }
      }
      // Each shot in flight that was there before is where the 2.5 cycle puts it: one cell
      // along its line if its step was due on this tick, else where it was. Any other shot
      // was fired this tick by a Mazerat from where that Mazerat now is, in its direction or
      // one-eighth of a turn from it.
      if (before.mazeratShots.length !== ages.length) {
        report("the watch lost count of the shots");
        return;
      }
      // Where each shot before would be now, if it is still there: its index and age.
      const expected = new Map<string, { i: number; age: number }[]>();
      before.mazeratShots.forEach((s, i) => {
        const age = ages[i] + 1;
        const to = stepsOn(age)
          ? wrapped(maze, { x: s.x + s.dx, y: s.y + s.dy })
          : where(s);
        const k = `${to.x},${to.y},${s.dx},${s.dy}`;
        expected.set(k, [...(expected.get(k) ?? []), { i, age }]);
      });
      const kept = new Set<number>();
      const next: number[] = [];
      for (const s of after.mazeratShots) {
        const k = `Mazerat shot at ${s.x},${s.y} going ${s.dx},${s.dy}`;
        if (!inside(maze, s)) report(`${k} outside`);
        else if (!clear(maze, shotBox(s))) report(`${k} on a wall`);
        const flown = expected.get(key(s))?.shift();
        if (flown !== undefined) {
          const { i, age } = flown;
          next.push(age);
          kept.add(i);
          if (stepsOn(age)) w.stepped++;
          else w.stayed++;
          if (
            before.respawn === 0 &&
            overlaps(maze, shotBox(s), vermazerBox(before.vermazer))
          ) {
            report(`${k} flew on through the Vermazer`);
          }
          continue;
        }
        next.push(0);
        const sideways = starts.get(key(s));
        if (sideways === undefined) {
          report(`${k} came from nowhere, or is off the 2.5 cycle`);
        } else {
          w.fired++;
          if (sideways) w.firedSideways++;
        }
      }
      ages = next;
      for (const [i, s] of before.mazeratShots.entries()) {
        if (before.respawn !== 0 || kept.has(i)) continue;
        const next = { x: s.x + s.dx, y: s.y + s.dy };
        if (
          overlaps(maze, shotBox(s), vermazerBox(before.vermazer)) ||
          overlaps(maze, shotBox(next), vermazerBox(before.vermazer))
        ) {
          w.reachedVermazer++;
        }
      }
    },
  };
  return w;
}

describe("6.2 Invariants: Mazerats and their shots every tick of a whole game (2.4, 2.10)", () => {
  const cases = [11, 12, 13].flatMap((seed) =>
    ["A9", "B5", "C9"].map((skill) => [seed * 7919, skill] as const),
  );

  it.each(cases)(
    "seed %d at %s, a minute of random moving and firing",
    (seed, skill) => {
      let state = createGame(seed, skill);
      const checks = watch(state.maze, MAX_ENEMIES[Number(skill[1]) - 1]);
      const places = new Set<string>();
      for (const [tick, keys] of inputLog(seed + 1, MINUTE).entries()) {
        const before = state;
        state = step(state, keys);
        checks.tick(before, state, tick + 1);
        for (const s of state.mazerats) places.add(`${s.x},${s.y}`);
      }
      expect(checks.problems).toEqual([]);
      // Guards: the Mazerats went places and fired, also one-eighth of a turn from their
      // direction (2.4 rules 2 and 3), and shots in flight both stepped and stayed put (2.5).
      expect(places.size).toBeGreaterThan(100);
      expect(checks.fired).toBeGreaterThan(0);
      expect(checks.firedSideways).toBeGreaterThan(0);
      expect(checks.stepped).toBeGreaterThan(0);
      expect(checks.stayed).toBeGreaterThan(0);
    },
    SLOW,
  );

  it.each(["A1", "B1", "C1"])(
    "the Vermazer standing still in a room with a nest, at %s: the Mazerats kill it (WP 11)",
    (skill) => {
      // A room of 64 x 48 cells whose walls are its top row and left column.
      const room = createGrid(64, 48, ({ x, y }) =>
        x === 0 || y === 0 ? "wall" : "open",
      );
      const vermazer = { x: 8, y: 8 };
      let state = arena(
        room,
        vermazer,
        [],
        [{ x: 40, y: 30 }],
        skill,
        createRng(3),
      );
      const checks = watch(room, MAX_ENEMIES[0]);
      const lives = state.lives;
      let died = -1;
      for (let tick = 1; tick <= 2 * MINUTE && died < 0; tick++) {
        const before = state;
        state = step(state, NO_INPUT);
        checks.tick(before, state, tick);
        if (state.lives !== lives) died = tick;
        else expect(where(state.vermazer)).toEqual(vermazer);
      }
      expect(checks.problems).toEqual([]);
      expect(checks.fired).toBeGreaterThan(0);
      // Within two minutes a Mazerat's shot or a Mazerat reached it, and it lost one life.
      expect(died).toBeGreaterThan(0);
      expect(state.lives).toBe(lives - 1);
      expect(state.respawn).toBeGreaterThan(0);
    },
    SLOW,
  );
});

describe("2.4 Mazerats: chase the Vermazer with some randomness", () => {
  it.each([1, 2, 3, 4, 5])(
    "in the open, a Mazerat far away closes in on a Vermazer standing still and kills it (PRNG seed %d)",
    (seed) => {
      // A room of 128 x 128 cells whose walls are its top row and left column, so that its
      // shots stop at a wall. The Mazerat starts in a far corner from the Vermazer.
      const field = createGrid(128, 128, ({ x, y }) =>
        x === 0 || y === 0 ? "wall" : "open",
      );
      let state = arena(
        field,
        { x: 64, y: 64 },
        [mazerat({ x: 1, y: 1 }, [0, -1], 1)],
        [],
        "A1",
        createRng(seed),
      );
      const distance = (s: GameState): number => {
        const a = s.mazerats[0];
        return (
          Math.abs(signed(a.x, s.vermazer.x, 128)) +
          Math.abs(signed(a.y, s.vermazer.y, 128))
        );
      };
      expect(distance(state)).toBe(126);
      const lives = state.lives;
      let near = -1;
      let died = -1;
      for (let tick = 1; tick <= MINUTE && died < 0; tick++) {
        state = step(state, NO_INPUT);
        if (state.lives !== lives) died = tick;
        else if (near < 0 && distance(state) < 24) near = tick;
      }
      // Within half a minute it is near the Vermazer, and within a minute it has killed it,
      // with a shot or by touching it (WP 11).
      expect(near).toBeGreaterThan(0);
      expect(near).toBeLessThanOrEqual(MINUTE / 2);
      expect(died).toBeGreaterThan(near);
      expect(state.lives).toBe(lives - 1);
    },
  );
});

describe("6.2 Determinism with Mazerats", () => {
  it.each([0, 1, 42, 2 ** 32 - 1])(
    "seed %d and the same input log give the same Mazerats and shots",
    (seed) => {
      const log = inputLog(seed + 17, 2 * MINUTE);
      let a = createGame(seed, "B7");
      let b = createGame(seed, "B7");
      let fired = 0;
      for (const keys of log) {
        a = step(a, keys);
        b = step(b, keys);
        expect(a.mazerats).toEqual(b.mazerats);
        expect(a.mazeratShots).toEqual(b.mazeratShots);
        fired += a.mazeratShots.length;
      }
      expect(a).toEqual(b);
      expect(fired).toBeGreaterThan(0);
    },
    SLOW,
  );
});
