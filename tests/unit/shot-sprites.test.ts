import { describe, expect, it } from "vitest";
import { createGrid, type Grid, type Point } from "../../src/core/grid";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";
import {
  describeShape,
  recordingContext,
  sameShape,
  type Shape,
} from "../recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as sprites from "../../src/render/sprites";
import * as view from "../../src/render/view";

// Spec 3 (Nest, ghost and shots; Motion) and 9.1 WP 21: the shots drawn as in 3, checked with a
// recording 2D context (tests/recorder.ts) that lists every filled shape in canvas pixels.
//
// Shots are drawn over their 2 x 2 cells (32 x 32 pixels at 16 pixels per cell) in flat
// colours, in a reference frame in which the cells span 0-100 both ways, by plain functions in
// src/render/sprites.ts, each over a shot's cells whose top-left corner is the context's
// current origin, like the other sprites:
//
// - `drawVermazerShot(ctx, n)`: the Vermazer's n-th shot fired in its game (n = 1, 2, 3, ...).
//   The 1st, 3rd, 5th ... are the #9fdcff snowflake: three bars 88 x 10 centred on (50, 50)
//   with their long sides at 90, 30 and 150 degrees to the x axis, making six arms, and on each
//   arm two branches, rectangles 20 x 8 whose short side's midpoint lies on the arm's centre
//   line 26 from (50, 50), pointing outward at 60 degrees to the arm, one on each side. The
//   2nd, 4th ... are the #ffd84a circle: a filled disc of radius 30 centred on (50, 50).
// - `drawMazeratShot(ctx, dir)`: a Mazerat's shot going `dir` (`{ dx, dy }`, a shot will do):
//   the Mazerat's arrow (3), #8dffa6, at the Mazerat head's scale (its 100 reference units
//   across fill 2 cells), with the arrow's centre (124, 45) on the centre of the shot's cells
//   and turned to the shot's direction as a Mazerat's arrow is turned to the Mazerat's: right
//   0, down-right 45, down 90, down-left 135, left 180, up-left 225, up 270, up-right 315
//   degrees, clockwise on screen.
//
// `drawGame(ctx, state, alpha, looks)` (src/render/view.ts) draws each shot over its drawn
// position (3, Motion). Which of the Vermazer's shots is which in its game is view-only data
// the game state may keep (3); these tests find it only through what drawGame draws, so they
// do not depend on where it is kept. The count starts again with every new game, and a shot
// keeps its shape for its whole flight, bounces included.
//
// A full circle may be drawn with `arc` or `ellipse` over a whole turn, or as a rounded square
// whose radius is half its side; rectangles and polygons as in tests/unit/sprites.test.ts.

const CELL = 16;
const VIEW_COLS = 80;
const VIEW_ROWS = 44;

const NEVER = Number.MAX_SAFE_INTEGER; // a nest's wait that never runs out

const SNOWFLAKE = "#9fdcff";
const CIRCLE = "#ffd84a";
const ARROW = "#8dffa6";

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Kind = "snowflake" | "circle";

// The 8 directions, with the arrow's turn (3).
const DIRECTIONS: readonly [name: string, dir: Dir, degrees: number][] = [
  ["right", [1, 0], 0],
  ["down-right", [1, 1], 45],
  ["down", [0, 1], 90],
  ["down-left", [-1, 1], 135],
  ["left", [-1, 0], 180],
  ["up-left", [-1, -1], 225],
  ["up", [0, -1], 270],
  ["up-right", [1, -1], 315],
];

const FIRE_TICKS = 13; // 2.5: ticks from one shot to the next while a fire key is held

function fire([fireX, fireY]: Dir, fast = false): InputState {
  return { ...NO_INPUT, fireX, fireY, fast };
}

function kindOf(n: number): Kind {
  return n % 2 === 1 ? "snowflake" : "circle";
}

// --- Expected shapes ---------------------------------------------------------------------

// Spec 3: the shot's reference frame, 0-100 both ways, over its 32 x 32 pixels at `at`.
const SHOT_SCALE = (2 * CELL) / 100;

function inShot(at: Point, x: number, y: number): Point {
  return { x: at.x + SHOT_SCALE * x, y: at.y + SHOT_SCALE * y };
}

function radians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

// A rectangle in the shot's frame whose middle of one short side is `from`, `length` long in
// the direction `degrees` (clockwise on screen) and `width` wide, as a polygon.
function bar(
  at: Point,
  from: readonly [number, number],
  degrees: number,
  length: number,
  width: number,
): Shape {
  const ux = Math.cos(radians(degrees));
  const uy = Math.sin(radians(degrees));
  const nx = -uy * (width / 2);
  const ny = ux * (width / 2);
  const [x, y] = from;
  const corners: (readonly [number, number])[] = [
    [x + nx, y + ny],
    [x + length * ux + nx, y + length * uy + ny],
    [x + length * ux - nx, y + length * uy - ny],
    [x - nx, y - ny],
  ];
  return {
    kind: "poly",
    colour: SNOWFLAKE,
    points: corners.map(([px, py]) => inShot(at, px, py)),
  };
}

// Spec 3: the snowflake over the shot's cells at `at`: three bars 88 x 10 centred on (50, 50)
// at 90, 30 and 150 degrees, and on each of the six arms two branches 20 x 8, starting on the
// arm's centre line 26 from the centre and pointing outward at 60 degrees to the arm.
function snowflake(at: Point): { name: string; shape: Shape }[] {
  const parts: { name: string; shape: Shape }[] = [];
  for (const degrees of [90, 30, 150]) {
    // A bar from one end to the other: its short side's middle 44 from the centre.
    const back = radians(degrees + 180);
    parts.push({
      name: `bar at ${degrees} degrees`,
      shape: bar(
        at,
        [50 + 44 * Math.cos(back), 50 + 44 * Math.sin(back)],
        degrees,
        88,
        10,
      ),
    });
  }
  for (const arm of [30, 90, 150, 210, 270, 330]) {
    const base = [
      50 + 26 * Math.cos(radians(arm)),
      50 + 26 * Math.sin(radians(arm)),
    ] as const;
    for (const side of [60, -60]) {
      parts.push({
        name: `branch on the arm at ${arm} degrees, ${side > 0 ? "one" : "other"} side`,
        shape: bar(at, base, arm + side, 20, 8),
      });
    }
  }
  return parts;
}

// Spec 3: the circle over the shot's cells at `at`: a disc of radius 30 on (50, 50).
function circle(at: Point): Shape {
  const c = inShot(at, 50, 50);
  return { kind: "circle", colour: CIRCLE, x: c.x, y: c.y, r: SHOT_SCALE * 30 };
}

// Spec 3: the Mazerat's arrow, pointing right in the head's frame (a shaft 20 x 6 at (104, 42)
// and a head (120, 32) (144, 45) (120, 58) (126, 45)), drawn at the head's scale with its
// centre (124, 45) on `centre` and turned clockwise on screen by `degrees`.
function arrow(
  centre: Point,
  degrees: number,
): { name: string; shape: Shape }[] {
  const turn = radians(degrees);
  const place = ([x, y]: readonly [number, number]): Point => {
    const u = SHOT_SCALE * (x - 124);
    const v = SHOT_SCALE * (y - 45);
    return {
      x: centre.x + u * Math.cos(turn) - v * Math.sin(turn),
      y: centre.y + u * Math.sin(turn) + v * Math.cos(turn),
    };
  };
  const shape = (...points: (readonly [number, number])[]): Shape => ({
    kind: "poly",
    colour: ARROW,
    points: points.map(place),
  });
  return [
    {
      name: "arrow shaft",
      shape: shape([104, 42], [124, 42], [124, 48], [104, 48]),
    },
    {
      name: "arrow head",
      shape: shape([120, 32], [144, 45], [120, 58], [126, 45]),
    },
  ];
}

// Checks that `shapes` are exactly `parts`, each once and nothing else, in any order, all flat
// fills.
function expectExactly(
  rec: { shapes: readonly Shape[]; problems: readonly string[] },
  parts: readonly { name: string; shape: Shape }[],
): void {
  expect(rec.problems, "not flat fills").toEqual([]);
  const used = new Set<string>();
  const extra: string[] = [];
  rec.shapes.forEach((shape, i) => {
    const part = parts.find(
      (p) => !used.has(p.name) && sameShape(p.shape, shape),
    );
    if (part === undefined) extra.push(`#${i}: ${describeShape(shape)}`);
    else used.add(part.name);
  });
  const missing = parts
    .filter((p) => !used.has(p.name))
    .map((p) => `${p.name}: ${describeShape(p.shape)}`);
  expect({ missing, extra }).toEqual({ missing: [], extra: [] });
}

function recorded(draw: (ctx: CanvasRenderingContext2D) => void) {
  const rec = recordingContext();
  draw(rec.ctx);
  return rec;
}

function bounds(shapes: readonly Shape[]) {
  const points = shapes.flatMap((s) =>
    s.kind === "rect"
      ? [
          { x: s.x, y: s.y },
          { x: s.x + s.w, y: s.y + s.h },
        ]
      : s.kind === "circle"
        ? [
            { x: s.x - s.r, y: s.y - s.r },
            { x: s.x + s.r, y: s.y + s.r },
          ]
        : s.points,
  );
  return {
    left: Math.min(...points.map((p) => p.x)),
    top: Math.min(...points.map((p) => p.y)),
    right: Math.max(...points.map((p) => p.x)),
    bottom: Math.max(...points.map((p) => p.y)),
  };
}

// The test's own check of its expected snowflake: six arms of 44 from the centre, made of three
// bars, and twelve branches whose far ends lie outside the bars.
describe("3 Presentation: Shots — the test's own snowflake", () => {
  it("has three bars through (50, 50) and twelve branches inside the shot's cells", () => {
    const parts = snowflake({ x: 0, y: 0 });
    expect(parts).toHaveLength(15);
    // The 90-degree bar is upright: 10 wide and 88 high, from (45, 6) to (55, 94).
    const upright = parts[0].shape;
    expect(
      sameShape(upright, {
        kind: "rect",
        colour: SNOWFLAKE,
        x: 45 * SHOT_SCALE,
        y: 6 * SHOT_SCALE,
        w: 10 * SHOT_SCALE,
        h: 88 * SHOT_SCALE,
        r: 0,
      }),
    ).toBe(true);
    const b = bounds(parts.map((p) => p.shape));
    expect(b.left).toBeGreaterThan(0);
    expect(b.top).toBeGreaterThan(0);
    expect(b.right).toBeLessThan(2 * CELL);
    expect(b.bottom).toBeLessThan(2 * CELL);
  });
});

// ===========================================================================================

describe("3 Presentation: Shots — the Vermazer's snowflake and circle", () => {
  it.each([1, 3, 5, 7, 9])(
    "its shot number %d is the #9fdcff snowflake: three bars and twelve branches, scaled to its 2 x 2 cells, as flat fills",
    (n) => {
      expectExactly(
        recorded((ctx) => sprites.drawVermazerShot(ctx, n)),
        snowflake({ x: 0, y: 0 }),
      );
    },
  );

  it.each([2, 4, 6, 8, 10])(
    "its shot number %d is the #ffd84a circle: a disc of radius 30 on (50, 50), scaled to its 2 x 2 cells, as a flat fill",
    (n) => {
      expectExactly(
        recorded((ctx) => sprites.drawVermazerShot(ctx, n)),
        [{ name: "circle", shape: circle({ x: 0, y: 0 }) }],
      );
    },
  );

  it("stays inside the shot's 2 x 2 cells, centred on them", () => {
    for (const n of [1, 2]) {
      const { shapes } = recorded((ctx) => sprites.drawVermazerShot(ctx, n));
      expect(shapes.length, `shot ${n}`).toBeGreaterThan(0);
      const b = bounds(shapes);
      expect(b.left, `shot ${n}`).toBeGreaterThanOrEqual(0);
      expect(b.top, `shot ${n}`).toBeGreaterThanOrEqual(0);
      expect(b.right, `shot ${n}`).toBeLessThanOrEqual(2 * CELL);
      expect(b.bottom, `shot ${n}`).toBeLessThanOrEqual(2 * CELL);
      expect((b.left + b.right) / 2, `shot ${n}`).toBeCloseTo(CELL, 6);
      expect((b.top + b.bottom) / 2, `shot ${n}`).toBeCloseTo(CELL, 6);
    }
  });
});

describe("3 Presentation: Shots — a Mazerat's shot is the Mazerat's arrow", () => {
  it.each(DIRECTIONS)(
    "going %s: the #8dffa6 arrow at the head's scale, its centre on the shot's cells' centre, turned to the shot's direction, as flat fills",
    (_name, [dx, dy], degrees) => {
      expectExactly(
        recorded((ctx) => sprites.drawMazeratShot(ctx, { dx, dy })),
        arrow({ x: CELL, y: CELL }, degrees),
      );
    },
  );

  it.each(DIRECTIONS)(
    "going %s, the arrow's tip points the shot's way, turned clockwise on screen from the right",
    (name, [dx, dy], degrees) => {
      const { shapes } = recorded((ctx) =>
        sprites.drawMazeratShot(ctx, { dx, dy }),
      );
      // The arrow head; its tip, (144, 45), is the corner farthest from the centre, 20
      // reference units away.
      const expectedHead = arrow({ x: CELL, y: CELL }, degrees)[1].shape;
      const found = shapes.find((s) => sameShape(expectedHead, s));
      expect(found, `${name}: the arrow head`).toBeDefined();
      const points = (found as Extract<Shape, { kind: "poly" }>).points;
      const far = points.reduce((a, p) =>
        Math.hypot(p.x - CELL, p.y - CELL) > Math.hypot(a.x - CELL, a.y - CELL)
          ? p
          : a,
      );
      expect(Math.hypot(far.x - CELL, far.y - CELL)).toBeCloseTo(
        20 * SHOT_SCALE,
        6,
      );
      const angle =
        ((Math.atan2(far.y - CELL, far.x - CELL) * 180) / Math.PI + 360) % 360;
      expect(((angle - degrees + 540) % 360) - 180, name).toBeCloseTo(0, 6);
      // Along the shot's direction on screen (y down).
      expect(Math.sign(Math.round(far.x - CELL)) + 0, name).toBe(dx);
      expect(Math.sign(Math.round(far.y - CELL)) + 0, name).toBe(dy);
    },
  );

  it.each(DIRECTIONS)(
    "going %s, it is the same arrow a Mazerat going that way has in its spear half, moved to the shot's cells",
    (name, [dx, dy]) => {
      const mazerat = recorded((ctx) =>
        sprites.drawMazerat(
          ctx,
          { dx, dy },
          { blinking: false, mouthOpen: false },
        ),
      );
      // Spec 2.4: the spear half is the left half going down-left, left or up-left; its centre
      // is the arrow's centre.
      const spear = { x: dx < 0 ? CELL : 3 * CELL, y: CELL };
      const moved = mazerat.shapes
        .filter((s) => s.colour === ARROW)
        .map((s): Shape => {
          const shift = (p: Point) => ({
            x: p.x - spear.x + CELL,
            y: p.y - spear.y + CELL,
          });
          if (s.kind === "poly") return { ...s, points: s.points.map(shift) };
          if (s.kind === "rect") return { ...s, ...shift(s) };
          return { ...s, ...shift(s) };
        });
      expect(moved, `${name}: the Mazerat's arrow`).toHaveLength(2);
      expectExactly(
        recorded((ctx) => sprites.drawMazeratShot(ctx, { dx, dy })),
        moved.map((shape, i) => ({ name: `arrow part ${i}`, shape })),
      );
    },
  );
});

// --- Games ---------------------------------------------------------------------------------

// A room with walls along its left and top edges, which wrap round to close it.
function room(width: number, height: number): Grid {
  return createGrid(width, height, ({ x, y }) =>
    x === 0 || y === 0 ? "wall" : "open",
  );
}

const ROOM = room(160, 120);

// The Vermazer alone at `at` in a 160 x 120 room at `skill`, with a nest that never spawns far
// from it, so that the level goes on.
function arena(at: Point, skill = "A1", seed = 1): GameState {
  const game = createGame(seed, skill);
  return {
    ...game,
    maze: ROOM,
    vermazer: { ...game.vermazer, x: at.x, y: at.y },
    nests: [{ ...game.nests[0], x: 20, y: 20, hits: 0, wait: NEVER }],
    mazerats: [],
    ghosts: [],
    shots: [],
    mazeratShots: [],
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

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

// Where `drawGame` draws a footprint of `w` x `h` cells whose drawn top-left cell is `p`, in
// canvas pixels, if all of it is in the view: the view's top-left cell is placed by the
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

// What drawGame draws for `state`, `alpha` of a tick after it.
function drawn(state: GameState, alpha: number) {
  const rec = recordingContext();
  view.drawGame(rec.ctx, state, alpha, sprites.startLooks(1));
  return rec;
}

// Checks that drawGame, drawing `state` `alpha` of a tick after it, draws the Vermazer's shot
// `state.shots[i]` as `kind` over its drawn position: all of that shape there and nothing of the
// other. Returns false when the shot is not wholly in the view, so not checked.
function expectShotDrawn(
  state: GameState,
  alpha: number,
  i: number,
  kind: Kind,
  what: string,
  rec = drawn(state, alpha),
): boolean {
  const positions = view.drawnPositions(state, alpha);
  const at = onCanvas(state, positions.vermazer, positions.shots[i], 2, 2);
  if (at === undefined) return false;
  const flake = snowflake(at).map((p) => p.shape);
  const disc = circle(at);
  const has = (s: Shape) => rec.shapes.some((r) => sameShape(s, r));
  if (kind === "snowflake") {
    const missing = flake.filter((s) => !has(s)).map(describeShape);
    expect(missing, `${what}: the snowflake's parts not drawn`).toEqual([]);
    expect(has(disc), `${what}: a circle drawn there`).toBe(false);
  } else {
    expect(has(disc), `${what}: the circle`).toBe(true);
    expect(
      flake.filter(has).map(describeShape),
      `${what}: snowflake parts drawn there`,
    ).toEqual([]);
  }
  return true;
}

// The index of the shot in `state.shots` at `p`, which must be there.
function shotAt(state: GameState, p: Point): number {
  const i = state.shots.findIndex((s) => s.x === p.x && s.y === p.y);
  expect(i, `a shot at (${p.x}, ${p.y})`).toBeGreaterThanOrEqual(0);
  return i;
}

const MIDDLE = { x: 80, y: 60 };

describe("3 Presentation: Shots — the Vermazer's shots alternate, counted per game", () => {
  it("its 1st, 3rd and 5th shots in a game are snowflakes and its 2nd and 4th circles, in flight together", () => {
    // Firing right every 13 ticks: shots on ticks 1, 14, 27, 40 and 53, the first the farthest
    // right.
    const fired = [1, 14, 27, 40, 53];
    const states = play(arena(MIDDLE), 58, () => fire([1, 0]));
    for (const t of fired) {
      expect(states[t].shots.length, `a shot fired on tick ${t}`).toBe(
        states[t - 1].shots.length + 1,
      );
    }
    let checked = 0;
    for (let k = 53; k <= 58; k++) {
      const state = states[k];
      expect(state.shots, `tick ${k}`).toHaveLength(5);
      const byOrder = state.shots
        .map((s, i) => ({ x: s.x, i }))
        .sort((a, b) => b.x - a.x);
      for (const alpha of [0, 0.5]) {
        const rec = drawn(state, alpha);
        byOrder.forEach(({ i }, order) => {
          const n = order + 1;
          if (
            expectShotDrawn(
              state,
              alpha,
              i,
              kindOf(n),
              `tick ${k}, shot ${n}`,
              rec,
            )
          ) {
            checked++;
          }
        });
      }
    }
    // The test's own check: every shot was seen on the first of these ticks.
    expect(checked).toBeGreaterThanOrEqual(5 * 2);
  });

  it("counts the shots fired in the game, not the shots in flight: each shot alone in flight still alternates", () => {
    // Just below the room's top wall, a shot fired up is gone 3 ticks after it appears, long
    // before the next.
    const at = { x: 80, y: 4 };
    const start = { x: at.x + 1, y: at.y - 2 };
    const states = play(arena(at), 70, () => fire([0, -1]));
    [1, 14, 27, 40, 53].forEach((t, i) => {
      const state = states[t];
      expect(state.shots, `tick ${t}: the shot alone in flight`).toHaveLength(
        1,
      );
      expect(states[t - 1].shots, `tick ${t - 1}`).toEqual([]);
      expect(
        expectShotDrawn(
          state,
          0,
          shotAt(state, start),
          kindOf(i + 1),
          `shot ${i + 1}`,
        ),
      ).toBe(true);
    });
  });

  it("a fire key held without a shot fired does not count: start position on a wall, Space held, or reloading", () => {
    // The Vermazer's top row just below the top wall: a shot up would start on it (2.5).
    const at = { x: 80, y: 1 };
    const input = (k: number): InputState => {
      if (k <= 20) return fire([0, -1]);
      if (k <= 25) return fire([1, 0], true);
      return fire([1, 0]);
    };
    const states = play(arena(at), 40, input);
    for (let k = 1; k <= 25; k++) {
      expect(states[k].shots, `tick ${k}: no shot`).toEqual([]);
    }
    // The first shot fired, on tick 26, then none until the reload is over on tick 39.
    const start = { x: at.x + 4, y: at.y + 1 };
    expect(states[26].shots).toHaveLength(1);
    for (let k = 27; k < 39; k++) {
      expect(states[k].shots, `tick ${k}: reloading`).toHaveLength(1);
    }
    expect(states[39].shots).toHaveLength(2);
    expect(
      expectShotDrawn(
        states[26],
        0,
        shotAt(states[26], start),
        "snowflake",
        "tick 26",
      ),
    ).toBe(true);
    expect(
      expectShotDrawn(
        states[39],
        0,
        shotAt(states[39], start),
        "circle",
        "tick 39",
      ),
    ).toBe(true);
    // And the first is still a snowflake.
    const other = states[39].shots.findIndex(
      (s) => s.x !== start.x || s.y !== start.y,
    );
    expect(
      expectShotDrawn(states[39], 0, other, "snowflake", "tick 39, shot 1"),
    ).toBe(true);
  });

  it.each([
    ["the 1st, a snowflake", 1, "snowflake"],
    ["the 2nd, a circle", 2, "circle"],
  ] as const)(
    "a bounced shot keeps its shape for its whole flight: %s",
    (_what, n, kind) => {
      // Letter G: bouncing diagonal shots (2.6). Near the room's bottom wall, a shot fired
      // down-right bounces off it and flies on up-right. For the 2nd, a straight shot is
      // fired up first.
      const at = { x: 80, y: 100 };
      const diagonalOn = n === 1 ? 1 : 1 + FIRE_TICKS;
      const states = play(arena(at, "G1"), diagonalOn + 80, (k) => {
        if (k === diagonalOn) return fire([1, 1]);
        if (n === 2 && k === 1) return fire([0, -1]);
        return NO_INPUT;
      });
      const isDiagonal = (s: GameState["shots"][number]) =>
        s.dx !== 0 && s.dy !== 0;
      let afterBounce = 0;
      let bounced = false;
      for (let k = diagonalOn; k < states.length; k++) {
        const state = states[k];
        const i = state.shots.findIndex(isDiagonal);
        if (i < 0) break;
        const s = state.shots[i];
        if (s.dx !== 1 || s.dy !== 1) bounced = true;
        for (const alpha of [0, 0.5]) {
          if (expectShotDrawn(state, alpha, i, kind, `tick ${k}`) && bounced) {
            afterBounce++;
          }
        }
        // The straight shot fired first is the 1st, a snowflake.
        const straight = state.shots.findIndex((t) => !isDiagonal(t));
        if (straight >= 0) {
          expectShotDrawn(
            state,
            0,
            straight,
            "snowflake",
            `tick ${k}, the 1st`,
          );
        }
      }
      // The test's own check: the shot bounced and was seen for a while after.
      expect(bounced).toBe(true);
      expect(afterBounce).toBeGreaterThanOrEqual(10);
    },
  );

  it("the count goes on when the Vermazer dies and comes back: its next shot after that is the 2nd", () => {
    // In the game's own maze, where the Vermazer starts and comes back near the middle of a
    // block (2.10), with its nests idle. The 1st shot, up, on tick 1 soon stops at the block's
    // top wall; on tick 20 a Mazerat's shot on the Vermazer kills it.
    const game = createGame(1, "A1");
    const start: GameState = {
      ...game,
      nests: game.nests.map((n) => ({ ...n, wait: NEVER })),
    };
    const states = play(start, 19, (k) => (k === 1 ? fire([0, -1]) : NO_INPUT));
    expect(states[1].shots, "the 1st shot").toHaveLength(1);
    expect(states[19].shots, "the 1st shot has stopped").toEqual([]);
    const { x, y } = game.vermazer;
    const shot = { x: x + 1, y: y + 1, dx: 0, dy: 1 } as const;
    let state = step({ ...states[19], mazeratShots: [shot] }, NO_INPUT);
    expect(state.respawn, "the Vermazer died").toBeGreaterThan(0);
    // Fire up from then on, until a shot of the Vermazer's is fired: after it came back.
    let k = 20;
    while (k < 400 && state.shots.length === 0) {
      k++;
      state = step(state, fire([0, -1]));
    }
    expect(state.respawn).toBe(0);
    expect(
      state.shots,
      "a shot fired after the Vermazer came back",
    ).toHaveLength(1);
    expect(expectShotDrawn(state, 0, 0, "circle", `tick ${k}`)).toBe(true);
  });

  it("the count starts again in a new game", () => {
    // A first game in which one shot is fired, drawn on every tick.
    const first = play(arena(MIDDLE), 20, (k) =>
      k === 1 ? fire([0, -1]) : NO_INPUT,
    );
    for (const state of first) drawn(state, 0.5);
    expect(expectShotDrawn(first[1], 0, 0, "snowflake", "first game")).toBe(
      true,
    );
    // A new game: its first shot is a snowflake and its second a circle.
    for (const game of [arena(MIDDLE), arena(MIDDLE, "A1", 2)]) {
      const states = play(game, 14, () => fire([1, 0]));
      const start = { x: MIDDLE.x + 4, y: MIDDLE.y + 1 };
      expect(states[1].shots).toHaveLength(1);
      expect(states[14].shots).toHaveLength(2);
      expect(
        expectShotDrawn(
          states[1],
          0,
          shotAt(states[1], start),
          "snowflake",
          "new game, tick 1",
        ),
      ).toBe(true);
      expect(
        expectShotDrawn(
          states[14],
          0,
          shotAt(states[14], start),
          "circle",
          "new game, tick 14",
        ),
      ).toBe(true);
    }
  });
});

describe("3 Presentation: Shots — drawGame draws a Mazerat's shot as its arrow, in flat colours", () => {
  it("draws each Mazerat's shot in the view as the arrow turned to its direction, over its drawn position", () => {
    // Eight Mazerats' shots round the Vermazer, one going each way, none on it.
    const base = arena(MIDDLE);
    const places: Point[] = [
      { x: 70, y: 50 },
      { x: 80, y: 50 },
      { x: 90, y: 50 },
      { x: 70, y: 60 },
      { x: 90, y: 60 },
      { x: 70, y: 70 },
      { x: 80, y: 70 },
      { x: 90, y: 70 },
    ];
    const start: GameState = {
      ...base,
      mazeratShots: DIRECTIONS.map(([, [dx, dy]], i) => ({
        ...places[i],
        dx,
        dy,
      })),
    };
    // As placed, and after a tick and a half of flight.
    const states = play(start, 2);
    for (const [k, state] of states.entries()) {
      for (const alpha of [0, 0.5]) {
        const rec = drawn(state, alpha);
        const positions = view.drawnPositions(state, alpha);
        expect(state.mazeratShots, `tick ${k}`).toHaveLength(8);
        state.mazeratShots.forEach((s, i) => {
          const at = onCanvas(
            state,
            positions.vermazer,
            positions.mazeratShots[i],
            2,
            2,
          );
          expect(at, `tick ${k}, shot ${i}`).toBeDefined();
          const p = at as Point;
          const degrees = DIRECTIONS.find(
            ([, [dx, dy]]) => dx === s.dx && dy === s.dy,
          )?.[2] as number;
          for (const part of arrow({ x: p.x + CELL, y: p.y + CELL }, degrees)) {
            expect(
              rec.shapes.some((r) => sameShape(part.shape, r)),
              `tick ${k}, alpha ${alpha}, shot ${i} going ${s.dx}, ${s.dy}: ${part.name}`,
            ).toBe(true);
          }
        });
        // Mazerat shots are never snowflakes or circles.
        expect(
          rec.shapes
            .filter((s) => s.colour === SNOWFLAKE || s.colour === CIRCLE)
            .map(describeShape),
          `tick ${k}`,
        ).toEqual([]);
      }
    }
  });

  it("draws shots with no gradient, glow, shadow or filter", () => {
    // A Vermazer's straight and diagonal shots and Mazerats' shots in flight.
    const base = arena(MIDDLE);
    const start: GameState = {
      ...base,
      mazeratShots: [
        { x: 70, y: 50, dx: 1, dy: 0 },
        { x: 90, y: 70, dx: 1, dy: 1 },
      ],
    };
    const states = play(start, 16, (k) =>
      k === 1 ? fire([1, 0]) : k === 14 ? fire([-1, 1]) : NO_INPUT,
    );
    expect(states[16].shots).toHaveLength(2);
    expect(states[16].mazeratShots).toHaveLength(2);
    for (const [k, state] of states.entries()) {
      const rec = drawn(state, 0.5);
      expect(
        rec.problems.filter((p) =>
          /gradient|pattern|shadow|filter|fill style/.test(p),
        ),
        `tick ${k}`,
      ).toEqual([]);
    }
  });
});

describe("3 Presentation: Shots — the view changes nothing in the game", () => {
  it("game states with the view drawing every tick equal those without it, with the Vermazer's and Mazerats' shots in flight", () => {
    // Games at D5 in the room, two nests near the Vermazer, the Vermazer firing now and then in
    // turning directions, tried until one has Mazerats' shots too.
    for (let seed = 1; seed <= 20; seed++) {
      const game = createGame(seed, "D5");
      const start: GameState = {
        ...game,
        maze: ROOM,
        vermazer: { ...game.vermazer, ...MIDDLE },
        nests: [
          { ...game.nests[0], x: 96, y: 52, hits: 0, wait: 0 },
          { ...game.nests[0], x: 62, y: 72, hits: 0, wait: 0 },
        ],
        mazerats: [],
        ghosts: [],
        shots: [],
        mazeratShots: [],
      };
      const input = (k: number): InputState =>
        k % 120 < 40 ? fire(DIRECTIONS[Math.floor(k / 120) % 8][1]) : NO_INPUT;
      const without = play(start, 400, input);
      // The same game, the view drawing it on every tick at several points between ticks.
      const withView = [start];
      let looks = sprites.startLooks(seed);
      let vermazerShots = 0;
      let mazeratShots = 0;
      // The colours the view drew, to check that it drew the shots as in 3.
      const colours = new Set<string>();
      for (let k = 1; k <= 400; k++) {
        const state = step(withView[k - 1], input(k));
        const before = structuredClone({ ...state, maze: null });
        looks = sprites.tickLooks(looks, state);
        for (const alpha of [0, 0.5, 0.99]) {
          const rec = recordingContext();
          view.drawGame(rec.ctx, state, alpha, looks);
          for (const shape of rec.shapes) colours.add(shape.colour);
        }
        expect({ ...state, maze: null }, `tick ${k}`).toEqual(before);
        withView.push(state);
        vermazerShots = Math.max(vermazerShots, state.shots.length);
        mazeratShots = Math.max(mazeratShots, state.mazeratShots.length);
      }
      for (let k = 0; k <= 400; k++) {
        expect(withView[k], `tick ${k}`).toEqual(without[k]);
      }
      if (vermazerShots >= 2 && mazeratShots >= 1) {
        // The view that ran is the one of 3: snowflakes and circles were drawn.
        expect([...colours]).toEqual(
          expect.arrayContaining([SNOWFLAKE, CIRCLE]),
        );
        return;
      }
    }
    throw new Error("No game had the Vermazer's and Mazerats' shots in flight");
  }, 120_000);
});
