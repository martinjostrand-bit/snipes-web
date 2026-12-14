import { afterEach, describe, expect, it, vi } from "vitest";
import { cellAt, fits, type Point } from "../../src/core/grid";
import { mazeGuide } from "../../src/core/guide";
import { advance, TICK_MS } from "../../src/core/loop";
import { WALL_X, WALL_Y } from "../../src/core/maze";
import { createRng, nextFloat } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";
import { normalColour, recordingContext } from "../recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as sprites from "../../src/render/sprites";
import * as view from "../../src/render/view";

// Spec 3 (Sparks on deadly walls; Design principles 3-6), 2.6, 3.2 and 9.1 WP 30: while deadly
// walls are on (M-Z), short electric sparks flicker on the walls in the view.
//
// The sparks are made and drawn through (src/render/view.ts):
//
// - `Spark`: one spark: `from`, the frame time in ms it began at; `x` and `y`, its wall cell in
//   the maze (compared here with wrap-around); `horizontal`, whether it lies along the
//   horizontal wall line through its cell (else along the vertical one); and `offsets`, three
//   numbers, how far the three middle points are moved across that line, in cells: positive
//   is down for a horizontal line and right for a vertical one, in order from left to right or
//   from top to bottom.
// - `sparksAt(sparks, state, alpha, now, random)`: the sparks of a game at the frame drawn at
//   frame time `now` (ms), `alpha` of a tick after `state` (as for `drawGame`), given what it
//   returned for the frame before, or `undefined` for a game's first frame (a new game has
//   none). It returns an object whose `running` holds the sparks begun at or before `now`
//   that have not ended (now - from < 100), in the order they began; whatever else it needs
//   to carry to the next frame (such as when the next spark begins) is its own. The first
//   spark begins at the frame time of the first call (`undefined` given), each next one a
//   random 20 to 60 ms after the one before began. A spark that began after the frame before
//   (or at this frame) gets its cell, line and offsets now: its cell drawn uniformly from the
//   wall cells that overlap, even partly and with wrap-around, the area drawn in this frame
//   (80 x 44 cells from `viewOrigin(maze, drawnPositions(state, alpha).vermazer)`, 3.2); a
//   crossing cell's line drawn at random; each offset a random -0.3 to 0.3. Every random
//   number comes from `random` (numbers from 0 up to 1), never from Math.random or the game's
//   PRNG, and the state is not changed. At letters without deadly walls (A-L) `running` is
//   always empty. It needs no tick: called again with the same state, as while paused or
//   after the game is won or over, the sparks keep coming.
// - `drawSpark(ctx, spark, ms)`: one spark (its `horizontal` and `offsets`) `ms` after it began,
//   centred on (0, 0) of the context's current transform, one unit of which is one cell, as
//   `drawExplosion` and `drawBurst` are. Shown for 0 <= ms < 40 and 60 <= ms < 100, the same
//   both times; nothing otherwise. The jagged line through its 5 points is stroked 0.125 cells
//   wide (2 px at 16 px per cell) in #9fdcff with round joins and caps, then again 0.0625
//   cells (1 px) wide in #e8eef5 on top, each as one path from the first point to the last.
// - `drawGame(ctx, state, alpha, looks, explosions, vermazer, bursts, sparks)`: as before
//   (tests/unit/ghost-burst.test.ts), with an optional eighth argument, the sparks to draw,
//   each `{ x, y, horizontal, offsets, ms }`: its cell (wrapped into the maze or not), its line,
//   offsets and its time in ms. It draws each, in the order given, with `drawSpark` at 16 px
//   per cell centred on its cell's centre in the view, with wrap-around, right after the walls
//   and the maze guide and before the nests, whatever the letter (`sparksAt` decides whether
//   there are any) and also when the game is won or over. Without sparks it draws what it drew
//   before.

const CELL = 16;
const CLOSE = 1e-6;
const SPARK_BLUE = "#9fdcff";
const SPARK_WHITE = "#e8eef5";
const WALL = "#3d6ee8";
const FLOOR = "#0b0e17";
const GLOW = "#35e0ff";
const NEST_FIRST_STAGE = "#30d0d0";
const BLOCK_W = 16;
const BLOCK_H = 12;
const VIEW_COLS = 80;
const VIEW_ROWS = 44;

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

function near(a: number, b: number, eps = CLOSE): boolean {
  return Math.abs(a - b) <= eps;
}

// --- A recording context for strokes and fills -----------------------------------------------

type Sub =
  | { kind: "line"; points: Point[] }
  | { kind: "arc"; x: number; y: number; r: number }
  | { kind: "box"; x: number; y: number; w: number; h: number }
  | { kind: "curve" };

interface Op {
  readonly op: "fill" | "stroke";
  readonly colour: string;
  /** The global alpha times the colour's own alpha. */
  readonly alpha: number;
  /** The line width in canvas pixels, for a stroke. */
  readonly width: number;
  readonly join: string;
  readonly cap: string;
  /** A plain colour, no shadow and no filter. */
  readonly flat: boolean;
  readonly subs: readonly Sub[];
}

function parseColour(style: unknown): { colour: string; alpha: number } {
  if (typeof style !== "string") return { colour: "not a colour", alpha: 1 };
  const s = style.trim().toLowerCase();
  const rgba =
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(
      s,
    );
  if (rgba) {
    const hex = rgba
      .slice(1, 4)
      .map((v) => Math.round(Number(v)).toString(16).padStart(2, "0"))
      .join("");
    return { colour: `#${hex}`, alpha: rgba[4] === undefined ? 1 : +rgba[4] };
  }
  if (/^#[0-9a-f]{8}$/.test(s)) {
    return {
      colour: s.slice(0, 7),
      alpha: Number.parseInt(s.slice(7), 16) / 255,
    };
  }
  return { colour: normalColour(s), alpha: 1 };
}

// Everything `draw` fills and strokes, in order, in canvas pixels.
function record(draw: (ctx: CanvasRenderingContext2D) => void): Op[] {
  const base = recordingContext().ctx;
  const ops: Op[] = [];
  let path: Sub[] = [];
  const matrix = () => {
    const { a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 } = base.getTransform();
    return { a, b, c, d, e, f };
  };
  const at = (x: number, y: number): Point => {
    const { a, b, c, d, e, f } = matrix();
    return { x: a * x + c * y + e, y: b * x + d * y + f };
  };
  const scale = (): number => {
    const { a, b, c, d } = matrix();
    return Math.sqrt(Math.abs(a * d - b * c));
  };
  const box = (x: number, y: number, w: number, h: number): Sub => {
    const p = at(x, y);
    const q = at(x + w, y + h);
    return { kind: "box", x: p.x, y: p.y, w: q.x - p.x, h: q.y - p.y };
  };
  const op = (kind: "fill" | "stroke", subs: readonly Sub[]): void => {
    const style = parseColour(
      kind === "fill" ? base.fillStyle : base.strokeStyle,
    );
    const shadow =
      base.shadowBlur !== 0 ||
      base.shadowOffsetX !== 0 ||
      base.shadowOffsetY !== 0;
    ops.push({
      op: kind,
      colour: style.colour,
      alpha: base.globalAlpha * style.alpha,
      width: kind === "stroke" ? base.lineWidth * scale() : 0,
      join: base.lineJoin,
      cap: base.lineCap,
      flat:
        style.colour !== "not a colour" &&
        (!shadow || parseColour(base.shadowColor).alpha === 0) &&
        (base.filter === "none" || base.filter === ""),
      subs: subs.map((s) => structuredClone(s)),
    });
  };
  const methods: Record<string, unknown> = {
    beginPath() {
      path = [];
    },
    moveTo(x: number, y: number) {
      path.push({ kind: "line", points: [at(x, y)] });
    },
    lineTo(x: number, y: number) {
      const last = path.at(-1);
      if (last?.kind === "line") last.points.push(at(x, y));
      else path.push({ kind: "line", points: [at(x, y)] });
    },
    closePath() {
      // Nothing to record.
    },
    rect(x: number, y: number, w: number, h: number) {
      path.push(box(x, y, w, h));
    },
    roundRect(x: number, y: number, w: number, h: number) {
      path.push(box(x, y, w, h));
    },
    arc(x: number, y: number, r: number) {
      const c = at(x, y);
      path.push({ kind: "arc", x: c.x, y: c.y, r: r * scale() });
    },
    ellipse() {
      path.push({ kind: "curve" });
    },
    arcTo() {
      path.push({ kind: "curve" });
    },
    bezierCurveTo() {
      path.push({ kind: "curve" });
    },
    quadraticCurveTo() {
      path.push({ kind: "curve" });
    },
    fill() {
      op("fill", path);
    },
    stroke() {
      op("stroke", path);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      op("fill", [box(x, y, w, h)]);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      op("stroke", [box(x, y, w, h)]);
    },
    clip() {
      // Clipping hides only what lies outside it.
    },
  };
  const ctx = new Proxy(
    {},
    {
      get(_, key) {
        if (typeof key === "string" && key in methods) return methods[key];
        return Reflect.get(base, key) as unknown;
      },
      set(_, key, value: unknown) {
        Reflect.set(base, key, value);
        return true;
      },
    },
  ) as CanvasRenderingContext2D;
  draw(ctx);
  return ops;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return (
      (Number.isNaN(a) && Number.isNaN(b)) ||
      Math.abs(a - b) <= CLOSE * Math.max(1, Math.abs(a), Math.abs(b))
    );
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (typeof a === "object" && typeof b === "object" && a && b) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return (
      ka.length === kb.length &&
      ka.every((k) =>
        sameValue(
          (a as Record<string, unknown>)[k],
          (b as Record<string, unknown>)[k],
        ),
      )
    );
  }
  return a === b;
}

// What is drawn with an opacity above 0.
function visible(ops: readonly Op[]): Op[] {
  return ops.filter((o) => o.alpha > 0);
}

// --- Sparks and how they look ----------------------------------------------------------------

interface Shape {
  readonly horizontal: boolean;
  readonly offsets: readonly number[];
}

const C: Point = { x: 500, y: 300 };

// One spark `ms` after it began, centred on `centre` (canvas pixels), at 16 px per cell.
function spark(shape: Shape, ms: number, centre: Point = C): Op[] {
  return record((ctx) => {
    ctx.translate(centre.x, centre.y);
    ctx.scale(CELL, CELL);
    view.drawSpark(ctx, shape, ms);
  });
}

// Its 5 points as 3 gives them, in canvas pixels, around `centre`.
function pointsOf(shape: Shape, centre: Point = C): Point[] {
  const along = [-0.75, -0.375, 0, 0.375, 0.75];
  const across = [0, ...shape.offsets, 0];
  return along.map((a, i) =>
    shape.horizontal
      ? { x: centre.x + a * CELL, y: centre.y + across[i] * CELL }
      : { x: centre.x + across[i] * CELL, y: centre.y + a * CELL },
  );
}

function samePoints(got: readonly Point[], want: readonly Point[]): boolean {
  const same = (a: readonly Point[]) =>
    a.length === want.length &&
    a.every((p, i) => near(p.x, want[i].x) && near(p.y, want[i].y));
  return same(got) || same([...got].reverse());
}

function describePoints(points: readonly Point[]): string {
  return points.map((p) => `(${p.x}, ${p.y})`).join(" ");
}

// The lines a stroke draws, leaving out lone points.
function lines(o: Op): Sub[] {
  return o.subs.filter((s) => !(s.kind === "line" && s.points.length < 2));
}

// Checks a spark drawn at `centre`: the jagged line through its 5 points, stroked 2 px wide in
// #9fdcff with round joins and caps, then 1 px wide in #e8eef5 on top, and nothing else.
function expectSpark(
  ops: readonly Op[],
  shape: Shape,
  centre: Point,
  what: string,
): void {
  const drawn = visible(ops);
  const want = pointsOf(shape, centre);
  expect(
    drawn.map((o) => `${o.op} ${o.colour}`),
    `${what}: a #9fdcff stroke, then a #e8eef5 stroke, and nothing else`,
  ).toEqual([`stroke ${SPARK_BLUE}`, `stroke ${SPARK_WHITE}`]);
  drawn.forEach((o, i) => {
    const which = `${what}, the ${i === 0 ? "#9fdcff" : "#e8eef5"} stroke`;
    const subs = lines(o);
    expect(
      subs.map((s) => s.kind),
      `${which}: one jagged line`,
    ).toEqual(["line"]);
    const [line] = subs;
    if (line.kind !== "line") return;
    expect(
      samePoints(line.points, want),
      `${which}: through ${describePoints(want)}, got ${describePoints(line.points)}`,
    ).toBe(true);
    expect(near(o.width, i === 0 ? 2 : 1), `${which}: width ${o.width}`).toBe(
      true,
    );
    expect(o.join, `${which}: round joins`).toBe("round");
    expect(o.cap, `${which}: round caps`).toBe("round");
    expect(near(o.alpha, 1), `${which}: opacity ${o.alpha}`).toBe(true);
    expect(o.flat, `${which}: a flat colour, no shadow or filter`).toBe(true);
  });
}

// ===========================================================================================

describe("3 Presentation: Sparks on deadly walls — the shape: 5 points along the cell's wall line", () => {
  it("a horizontal cell: points at -0.75, -0.375, 0, 0.375 and 0.75 cells along the line, the middle three moved down by their offsets", () => {
    for (const offsets of [
      [0.1, -0.2, 0.3],
      [-0.3, 0.3, -0.05],
      [0, 0, 0],
    ]) {
      const shape = { horizontal: true, offsets };
      expectSpark(spark(shape, 10), shape, C, `horizontal ${offsets.join()}`);
    }
  });

  it("worked out by hand: offsets 0.1, -0.2, 0.3 at 16 px per cell around (500, 300)", () => {
    const shape = { horizontal: true, offsets: [0.1, -0.2, 0.3] };
    const want = [
      { x: 488, y: 300 },
      { x: 494, y: 301.6 },
      { x: 500, y: 296.8 },
      { x: 506, y: 304.8 },
      { x: 512, y: 300 },
    ];
    expect(samePoints(pointsOf(shape), want), "guard").toBe(true);
    expectSpark(spark(shape, 0), shape, C, "by hand");
    const vertical = { horizontal: false, offsets: [0.1, -0.2, 0.3] };
    expect(
      samePoints(pointsOf(vertical), [
        { x: 500, y: 288 },
        { x: 501.6, y: 294 },
        { x: 496.8, y: 300 },
        { x: 504.8, y: 306 },
        { x: 500, y: 312 },
      ]),
      "guard",
    ).toBe(true);
    expectSpark(spark(vertical, 0), vertical, C, "by hand, vertical");
  });

  it("a vertical cell: the same points down the line, the middle three moved right by their offsets", () => {
    for (const offsets of [
      [0.1, -0.2, 0.3],
      [-0.3, 0.3, -0.05],
      [0, 0, 0],
    ]) {
      const shape = { horizontal: false, offsets };
      expectSpark(spark(shape, 10), shape, C, `vertical ${offsets.join()}`);
    }
  });

  it("the end points always stay on the line, whatever the offsets", () => {
    for (const horizontal of [true, false]) {
      const shape = { horizontal, offsets: [0.3, 0.3, 0.3] };
      const [line] = lines(visible(spark(shape, 20))[0]);
      expect(line?.kind).toBe("line");
      if (line?.kind !== "line") continue;
      const ends = [line.points[0], line.points[line.points.length - 1]];
      for (const p of ends) {
        expect(near(horizontal ? p.y : p.x, horizontal ? C.y : C.x)).toBe(true);
      }
    }
  });

  it("follows the context's transform: at 32 px per cell the line is twice as long and wide", () => {
    const shape = { horizontal: true, offsets: [0.2, -0.1, 0.25] };
    const ops = visible(
      record((ctx) => {
        ctx.translate(C.x, C.y);
        ctx.scale(2 * CELL, 2 * CELL);
        view.drawSpark(ctx, shape, 10);
      }),
    );
    expect(ops).toHaveLength(2);
    expect(near(ops[0].width, 4)).toBe(true);
    expect(near(ops[1].width, 2)).toBe(true);
    const [line] = lines(ops[0]);
    const want = pointsOf(shape).map((p) => ({
      x: C.x + 2 * (p.x - C.x),
      y: C.y + 2 * (p.y - C.y),
    }));
    expect(line?.kind === "line" && samePoints(line.points, want)).toBe(true);
  });
});

describe("3 Presentation: Sparks on deadly walls — the flicker", () => {
  const shape = { horizontal: true, offsets: [0.2, -0.25, 0.1] };

  it("shown for 0 <= t < 40 ms and 60 <= t < 100 ms only", () => {
    for (const ms of [0, 0.5, 10, 20, 39, 39.999, 60, 60.001, 75, 99, 99.999]) {
      expectSpark(spark(shape, ms), shape, C, `at ${ms} ms`);
    }
    for (const ms of [40, 40.001, 50, 59, 59.999, 100, 100.5, 150, 1000]) {
      expect(visible(spark(shape, ms)), `at ${ms} ms: nothing`).toEqual([]);
    }
  });

  it("the same shape both times", () => {
    const first = spark(shape, 10);
    for (const ms of [0, 39, 60, 70, 99]) {
      expect(sameValue(visible(spark(shape, ms)), visible(first))).toBe(true);
    }
  });
});

describe("3 Presentation: Sparks on deadly walls — the spark function depends only on its arguments", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("the same spark and time draw the same, whatever was drawn before, and the spark is not changed", () => {
    const shape = { horizontal: false, offsets: [0.05, 0.15, -0.3] };
    const copy = structuredClone(shape);
    const first = spark(shape, 70);
    for (const ms of [0, 45, 99, 200, 10]) spark(shape, ms);
    spark({ horizontal: true, offsets: [0.3, 0.3, 0.3] }, 70);
    expect(spark(shape, 70)).toEqual(first);
    expect(shape).toEqual(copy);
  });

  it("reads no clock and no random numbers", () => {
    const random = vi.spyOn(Math, "random");
    const now = vi.spyOn(Date, "now");
    const perf = vi.spyOn(performance, "now");
    for (const ms of [0, 20, 40, 60, 99, 100]) {
      spark({ horizontal: true, offsets: [0.1, 0.2, 0.3] }, ms);
    }
    const calls = {
      random: random.mock.calls.length,
      now: now.mock.calls.length,
      performance: perf.mock.calls.length,
    };
    vi.restoreAllMocks();
    expect(calls).toEqual({ random: 0, now: 0, performance: 0 });
  });
});

// ===========================================================================================
// Making sparks: sparksAt.

type Spark = view.Spark;

// A uniform source of numbers from 0 up to 1, from a seed; not the game's PRNG in any state.
function source(seed: number): () => number {
  let rng = createRng(seed ^ 0x5eed5);
  return () => {
    let v: number;
    [v, rng] = nextFloat(rng);
    return v;
  };
}

interface Frame {
  readonly now: number;
  readonly state: GameState;
  readonly alpha?: number;
}

interface Seen {
  /** The running sparks at each frame. */
  readonly frames: (readonly Spark[])[];
  /** Every spark seen, by its start time, as first seen, with the frame it was first seen at. */
  readonly sparks: { spark: Spark; frame: number }[];
}

// Runs sparksAt over `frames` from a game's first frame, and collects what it gives.
function run(frames: readonly Frame[], random: () => number): Seen {
  let sparks: view.Sparks | undefined;
  const seen: Seen = { frames: [], sparks: [] };
  let latest = Number.NEGATIVE_INFINITY;
  frames.forEach((f, i) => {
    sparks = view.sparksAt(sparks, f.state, f.alpha ?? 0, f.now, random);
    const running = sparks.running.map((s) => structuredClone(s));
    seen.frames.push(running);
    for (const s of running) {
      if (s.from > latest) {
        seen.sparks.push({ spark: s, frame: i });
        latest = s.from;
      }
    }
  });
  return seen;
}

// Frames every `gap` ms from `start` for `count` frames, all of `state`.
function steady(
  state: GameState,
  count: number,
  gap = 1000 / 60,
  start = 5000,
  alpha = 0,
): Frame[] {
  return Array.from({ length: count }, (_, i) => ({
    now: start + i * gap,
    state,
    alpha,
  }));
}

function key(p: Point): string {
  return `${mod(p.x, 256)},${mod(p.y, 240)}`;
}

// Spec 3.2: the wall cells overlapping, even partly and with wrap-around, the 80 x 44 cells of
// the view drawn `alpha` of a tick after `state`.
function wallsInView(state: GameState, alpha = 0): Map<string, Point> {
  const { maze } = state;
  const origin = view.viewOrigin(
    maze,
    view.drawnPositions(state, alpha).vermazer,
  );
  const cells = new Map<string, Point>();
  for (let y = Math.floor(origin.y); y < Math.ceil(origin.y + VIEW_ROWS); y++) {
    for (
      let x = Math.floor(origin.x);
      x < Math.ceil(origin.x + VIEW_COLS);
      x++
    ) {
      const p = { x: mod(x, maze.width), y: mod(y, maze.height) };
      if (cellAt(maze, p) === "wall") cells.set(key(p), p);
    }
  }
  return cells;
}

// Spec 2.10: the wall lines a cell lies on in a generated maze.
function onHorizontalLine(p: Point): boolean {
  return mod(p.y - WALL_Y, BLOCK_H) === 0;
}
function onVerticalLine(p: Point): boolean {
  return mod(p.x - WALL_X, BLOCK_W) === 0;
}

const M = createGame(21, "M1");

// The game M with the Vermazer standing at `at`.
function standingAt(at: Point, state: GameState = M): GameState {
  return { ...state, vermazer: { ...state.vermazer, x: at.x, y: at.y } };
}

// Three blocks right and three down from the start: a view that does not cross a maze edge.
const INSIDE = standingAt({ x: M.vermazer.x + 48, y: M.vermazer.y + 36 });

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

describe("3 Presentation: Sparks on deadly walls — only while deadly walls are on", () => {
  it.each(LETTERS.slice(0, 12))(
    "no sparks at %s (no deadly walls), on any frame",
    (letter) => {
      for (const digit of ["1", "9"]) {
        const game = createGame(3, `${letter}${digit}`);
        const seen = run(steady(game, 120), source(1));
        expect(
          seen.frames.every((r) => r.length === 0),
          `${letter}${digit}`,
        ).toBe(true);
      }
    },
  );

  it.each(LETTERS.slice(12))(
    "at %s (deadly walls): the first spark begins at the first frame",
    (letter) => {
      for (const digit of ["1", "9"]) {
        const game = createGame(3, `${letter}${digit}`);
        const seen = run(steady(game, 3, 1000 / 60, 7000), source(2));
        expect(seen.frames[0], `${letter}${digit}`).toHaveLength(1);
        expect(seen.frames[0][0].from, `${letter}${digit}`).toBe(7000);
      }
    },
  );
});

describe("3 Presentation: Sparks on deadly walls — spark times", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Checks the start times of every spark seen: the first at `first`, each next 20 to 60 ms
  // after the one before; and each running exactly on the frames from its start to 100 ms on.
  function expectTimes(frames: readonly Frame[], seen: Seen, first: number) {
    expect(seen.sparks.length, "sparks are made").toBeGreaterThan(0);
    expect(seen.sparks[0].spark.from, "the first at the first frame").toBe(
      first,
    );
    for (let i = 1; i < seen.sparks.length; i++) {
      const gap = seen.sparks[i].spark.from - seen.sparks[i - 1].spark.from;
      expect(
        gap,
        `spark ${i}: ${gap} ms after the one before`,
      ).toBeGreaterThanOrEqual(20);
      expect(
        gap,
        `spark ${i}: ${gap} ms after the one before`,
      ).toBeLessThanOrEqual(60);
    }
    frames.forEach((f, i) => {
      const running = seen.frames[i];
      const want = seen.sparks
        .map((s) => s.spark.from)
        .filter((from) => from <= f.now && f.now - from < 100);
      expect(
        running.map((s) => s.from),
        `the sparks running at ${f.now} ms, in the order they began`,
      ).toEqual(want);
    });
  }

  it("the first at the first frame, each next 20 to 60 ms after the one before; each runs from its start for 100 ms", () => {
    const frames = steady(M, 600);
    expectTimes(frames, run(frames, source(3)), 5000);
  });

  it("with uneven frames, 1 to 90 ms apart, also as frames of a long-running page", () => {
    const random = source(4);
    let now = 123_456.5;
    const frames: Frame[] = [];
    for (let i = 0; i < 800; i++) {
      frames.push({ now, state: M });
      now += [1, 7, 16.7, 33, 90, 3, 50][i % 7];
    }
    expectTimes(frames, run(frames, random), 123_456.5);
  });

  it("spread over 20 to 60 ms: the gaps take the whole range, about 40 ms on average", () => {
    const seen = run(steady(M, 5000, 50), source(5));
    const gaps = seen.sparks
      .slice(1)
      .map((s, i) => s.spark.from - seen.sparks[i].spark.from);
    expect(gaps.length).toBeGreaterThan(5000);
    expect(Math.min(...gaps)).toBeLessThan(21);
    expect(Math.max(...gaps)).toBeGreaterThan(59);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    expect(Math.abs(mean - 40), `mean ${mean}`).toBeLessThan(1.5);
  });

  it("after a long gap between frames (a hidden tab), the sparks go on: those running began in the last 100 ms, one in the last 60", () => {
    const frames: Frame[] = [
      ...steady(M, 30),
      ...steady(M, 30, 1000 / 60, 20_000),
    ];
    const seen = run(frames, source(6));
    const after = seen.frames[30];
    expect(after.length).toBeGreaterThan(0);
    for (const s of after) {
      expect(s.from).toBeLessThanOrEqual(20_000);
      expect(20_000 - s.from).toBeLessThan(100);
    }
    expect(20_000 - (after.at(-1)?.from ?? 0)).toBeLessThan(60);
    for (let i = 1; i < after.length; i++) {
      const gap = after[i].from - after[i - 1].from;
      expect(gap).toBeGreaterThanOrEqual(20);
      expect(gap).toBeLessThanOrEqual(60);
    }
    // And they keep coming 20 to 60 ms apart after it.
    const later = seen.sparks.filter((s) => s.frame >= 30).map((s) => s.spark);
    for (let i = 1; i < later.length; i++) {
      const gap = later[i].from - later[i - 1].from;
      expect(gap).toBeGreaterThanOrEqual(20);
      expect(gap).toBeLessThanOrEqual(60);
    }
  });

  it("keep coming with no tick (as while paused) and when the game is won, over, or the Vermazer is out of play", () => {
    const states: [string, GameState][] = [
      ["the same state, as while paused", M],
      ["won", { ...M, nests: [], cleared: true }],
      ["over", { ...M, lives: 0, respawn: 1, gameOver: true }],
      ["the Vermazer out of play", { ...M, respawn: 60 }],
    ];
    for (const [what, state] of states) {
      const frames = steady(state, 600);
      const seen = run(frames, source(7));
      expectTimes(frames, seen, 5000);
      // 10 s of frames: about 250 sparks, until the last frame.
      expect(seen.sparks.length, what).toBeGreaterThan(150);
      const last = frames[frames.length - 1].now;
      const latest = seen.sparks[seen.sparks.length - 1].spark.from;
      expect(last - latest, what).toBeLessThan(60);
    }
  });

  it("follow the source: constant numbers from it still give gaps of 20 to 60 ms", () => {
    for (const value of [0, 0.5, 0.999999]) {
      const frames = steady(M, 120);
      expectTimes(
        frames,
        run(frames, () => value),
        5000,
      );
    }
  });

  it("drawn only from the source given: not from Math.random, the clock or the game's PRNG, which is not changed", () => {
    const random = vi.spyOn(Math, "random");
    const now = vi.spyOn(Date, "now");
    const perf = vi.spyOn(performance, "now");
    const state = createGame(8, "Z9");
    const copy = structuredClone(state);
    let calls = 0;
    const own = source(8);
    const seen = run(steady(state, 120), () => {
      calls++;
      return own();
    });
    const counts = {
      random: random.mock.calls.length,
      now: now.mock.calls.length,
      performance: perf.mock.calls.length,
    };
    vi.restoreAllMocks();
    expect(seen.sparks.length).toBeGreaterThan(0);
    expect(calls, "the source given is drawn from").toBeGreaterThan(0);
    expect(counts).toEqual({ random: 0, now: 0, performance: 0 });
    expect(state, "the game state is not changed").toEqual(copy);
    expect(step(state, NO_INPUT)).toEqual(step(copy, NO_INPUT));
  });

  it("the same numbers give the same sparks; other numbers, other sparks", () => {
    const frames = steady(M, 120);
    expect(run(frames, source(9))).toEqual(run(frames, source(9)));
    expect(run(frames, source(9))).not.toEqual(run(frames, source(10)));
  });
});

// Every spark seen over many frames of `state` (at `alpha`), 90 ms apart.
function manySparks(
  state: GameState,
  count: number,
  alpha = 0,
  random = source(11),
): Spark[] {
  const frames = steady(
    state,
    Math.ceil((count * 40) / 90) + 50,
    90,
    5000,
    alpha,
  );
  return run(frames, random).sparks.map((s) => s.spark);
}

// Checks that every spark is on one of `cells`, that every one of them gets sparks, and that
// they get them evenly.
function expectUniform(sparks: readonly Spark[], cells: Map<string, Point>) {
  const counts = new Map<string, number>();
  for (const s of sparks) {
    const k = key(s);
    expect(
      cells.has(k),
      `the spark at (${s.x}, ${s.y}) is on a wall cell of the view`,
    ).toBe(true);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const missing = [...cells.keys()].filter((k) => !counts.has(k));
  expect(missing, "every wall cell of the view gets sparks").toEqual([]);
  const mean = sparks.length / cells.size;
  expect(mean, "guard: enough sparks").toBeGreaterThanOrEqual(20);
  const most = Math.max(...counts.values());
  expect(most, `no cell gets far more than ${mean}`).toBeLessThan(2.6 * mean);
  // The cells on horizontal lines and those on vertical lines get the same share each.
  const share = (on: (p: Point) => boolean): number => {
    const group = [...cells.entries()].filter(([, p]) => on(p));
    const total = group.reduce((a, [k]) => a + (counts.get(k) ?? 0), 0);
    return total / group.length / mean;
  };
  expect(Math.abs(share(onHorizontalLine) - 1)).toBeLessThan(0.15);
  expect(Math.abs(share(onVerticalLine) - 1)).toBeLessThan(0.15);
  // And so do the left and right halves of the maze cells.
  expect(Math.abs(share((p) => p.x % 2 === 0) - 1)).toBeLessThan(0.15);
}

describe("3 Presentation: Sparks on deadly walls — each spark's cell", () => {
  it("drawn uniformly from the wall cells in the view", () => {
    const cells = wallsInView(INSIDE);
    expect(cells.size, "guard: walls in the view").toBeGreaterThan(200);
    expectUniform(manySparks(INSIDE, 25 * cells.size), cells);
  });

  it("with wrap-around: the start view, across the maze's corner", () => {
    const origin = view.viewOrigin(M.maze, M.vermazer);
    expect(
      origin.x + VIEW_COLS > 256 && origin.y + VIEW_ROWS > 240,
      "guard: the view crosses both maze edges",
    ).toBe(true);
    const cells = wallsInView(M);
    expectUniform(manySparks(M, 25 * cells.size, 0, source(12)), cells);
  });

  it("partly visible cells too: a view that falls between cells has wall cells cut at all four edges", () => {
    // The Vermazer has just stepped down-right and is drawn sliding.
    const moving = step(INSIDE, { ...NO_INPUT, moveX: 1, moveY: 1 });
    const alpha = 0.5;
    const origin = view.viewOrigin(
      moving.maze,
      view.drawnPositions(moving, alpha).vermazer,
    );
    expect(
      Number.isInteger(origin.x) || Number.isInteger(origin.y),
      "guard: the view falls between cells both ways",
    ).toBe(false);
    const cells = wallsInView(moving, alpha);
    const left = Math.floor(origin.x);
    const top = Math.floor(origin.y);
    const cut = [...cells.values()].filter(
      (p) =>
        p.x === mod(left, 256) ||
        p.x === mod(left + VIEW_COLS, 256) ||
        p.y === mod(top, 240) ||
        p.y === mod(top + VIEW_ROWS, 240),
    );
    expect(cut.length, "guard: partly visible wall cells").toBeGreaterThan(4);
    expectUniform(
      manySparks(moving, 25 * cells.size, alpha, source(13)),
      cells,
    );
  });

  it("from the view of the first frame at or after its start, and it stays on its cell when the view moves", () => {
    // The view jumps between two places three blocks apart, 30 ms after the frame before.
    const there = standingAt({
      x: INSIDE.vermazer.x + 48,
      y: INSIDE.vermazer.y,
    });
    const frames: Frame[] = [];
    let now = 5000;
    for (let i = 0; i < 400; i++) {
      const state = Math.floor(i / 5) % 2 === 0 ? INSIDE : there;
      frames.push({ now, state });
      now += i % 5 === 4 ? 30 : 1000 / 60;
    }
    const seen = run(frames, source(14));
    const views = new Map([
      [INSIDE, wallsInView(INSIDE)],
      [there, wallsInView(there)],
    ]);
    let begunBeforeMove = 0;
    let keptAcrossMove = 0;
    for (const { spark: s, frame } of seen.sparks) {
      const f = frames[frame];
      expect(
        views.get(f.state)?.has(key(s)),
        `the spark of ${s.from} ms is in the view of its first frame`,
      ).toBe(true);
      if (frame > 0 && frames[frame - 1].state !== f.state && s.from < f.now) {
        begunBeforeMove++;
      }
    }
    // Every later frame keeps it as it was.
    seen.frames.forEach((running, i) => {
      for (const s of running) {
        const first = seen.sparks.find((x) => x.spark.from === s.from);
        expect(first, "a spark seen before").toBeDefined();
        expect(s).toEqual(first?.spark);
        if (
          first !== undefined &&
          frames[first.frame].state !== frames[i].state
        ) {
          keptAcrossMove++;
        }
      }
    });
    expect(
      begunBeforeMove,
      "guard: sparks that began before a move",
    ).toBeGreaterThan(0);
    expect(
      keptAcrossMove,
      "guard: sparks still running after a move",
    ).toBeGreaterThan(0);
  });
});

describe("3 Presentation: Sparks on deadly walls — each spark's wall line and offsets", () => {
  // Made once, when the first test here needs them.
  let made: Spark[] | undefined;
  const many = (): Spark[] =>
    (made ??= manySparks(INSIDE, 6000, 0, source(15)));

  it("a cell on one wall line sparks along it; a crossing cell along either, at random", () => {
    let crossing = 0;
    let crossingHorizontal = 0;
    const sparks = many();
    for (const s of sparks) {
      const h = onHorizontalLine(s);
      const v = onVerticalLine(s);
      expect(h || v, `guard: (${s.x}, ${s.y}) is on a wall line`).toBe(true);
      if (h && v) {
        crossing++;
        if (s.horizontal) crossingHorizontal++;
      } else {
        expect(s.horizontal, `(${s.x}, ${s.y})`).toBe(h);
      }
    }
    expect(crossing, "guard: sparks on crossing cells").toBeGreaterThan(100);
    const share = crossingHorizontal / crossing;
    expect(
      share,
      `${crossingHorizontal} of ${crossing} horizontal`,
    ).toBeGreaterThan(0.35);
    expect(share).toBeLessThan(0.65);
  });

  it("three offsets, each a random -0.3 to 0.3 cells, spread over that range", () => {
    const all: number[] = [];
    let differ = 0;
    const sparks = many();
    for (const s of sparks) {
      expect(s.offsets).toHaveLength(3);
      for (const o of s.offsets) {
        expect(Number.isFinite(o)).toBe(true);
        expect(o).toBeGreaterThanOrEqual(-0.3);
        expect(o).toBeLessThanOrEqual(0.3);
      }
      all.push(...s.offsets);
      if (new Set(s.offsets).size === 3) differ++;
    }
    expect(Math.min(...all)).toBeLessThan(-0.28);
    expect(Math.max(...all)).toBeGreaterThan(0.28);
    const mean = all.reduce((a, b) => a + b, 0) / all.length;
    expect(Math.abs(mean)).toBeLessThan(0.02);
    expect(differ / sparks.length, "each point has its own").toBeGreaterThan(
      0.95,
    );
  });

  it("constant numbers from the source still give wall cells of the view, their lines and offsets in range", () => {
    const cells = wallsInView(INSIDE);
    for (const value of [0, 0.999999]) {
      const seen = run(steady(INSIDE, 60), () => value);
      expect(seen.sparks.length).toBeGreaterThan(0);
      for (const { spark: s } of seen.sparks) {
        expect(cells.has(key(s)), `from ${value}`).toBe(true);
        const h = onHorizontalLine(s);
        const v = onVerticalLine(s);
        if (!(h && v)) expect(s.horizontal).toBe(h);
        for (const o of s.offsets) {
          expect(o).toBeGreaterThanOrEqual(-0.3);
          expect(o).toBeLessThanOrEqual(0.3);
        }
      }
    }
  });
});

describe("3 Presentation: Sparks on deadly walls — dropped on a new game", () => {
  it("a new game's sparks start from none: its first spark begins at its first frame, in its own view, with none of the last game's", () => {
    const old = run(steady(M, 60), source(16));
    expect(
      old.frames.at(-1)?.length,
      "guard: the last game had sparks running",
    ).toBeGreaterThan(0);
    const fresh = createGame(22, "M1");
    const first = view.sparksAt(undefined, fresh, 0, 6000, source(17));
    expect(first.running).toHaveLength(1);
    expect(first.running[0].from).toBe(6000);
    expect(wallsInView(fresh).has(key(first.running[0]))).toBe(true);
  });
});

// ===========================================================================================
// drawGame and sparks.

interface Given extends Shape {
  readonly x: number;
  readonly y: number;
  readonly ms: number;
}

const LOOKS = sprites.startLooks(1);

function drawGame(state: GameState, sparks?: readonly Given[]): Op[] {
  return record((ctx) => {
    if (sparks === undefined)
      view.drawGame(ctx, state, 0, LOOKS, [], undefined, []);
    else view.drawGame(ctx, state, 0, LOOKS, [], undefined, [], sparks);
  });
}

// Spec 3: with the Vermazer standing at `v`, the view's top-left cell is 38 columns left of
// and 20 rows above it, drawn below the HUD row: the canvas point of a cell's centre.
function centreOf(v: Point, cell: Point): Point {
  const col = mod(cell.x - (v.x - 38) + 10, 256) - 10;
  const row = mod(cell.y - (v.y - 20) + 10, 240) - 10;
  return { x: (col + 0.5) * CELL, y: (row + 1.5) * CELL };
}

// The ops that drawGame with `sparks` draws beyond those it draws without them: where they
// start, and that they are the sparks, each drawSpark at 16 px per cell on its cell's centre,
// in the order given; everything else as without them.
function sparksDrawn(
  state: GameState,
  sparks: readonly Given[],
  centres: readonly Point[],
): number {
  const without = drawGame(state, []);
  const withThem = drawGame(state, sparks);
  const want = sparks.flatMap((s, i) => spark(s, s.ms, centres[i]));
  expect(want.length, "guard: the sparks draw").toBeGreaterThan(0);
  expect(withThem.length - without.length, "drawGame draws the sparks").toBe(
    want.length,
  );
  let start = 0;
  while (start < without.length && sameValue(withThem[start], without[start])) {
    start++;
  }
  expect(
    sameValue(withThem.slice(start, start + want.length), want),
    "each spark is drawSpark on its cell's centre at 16 px per cell, in order",
  ).toBe(true);
  expect(
    sameValue(withThem.slice(start + want.length), without.slice(start)),
    "everything else is drawn as without the sparks",
  ).toBe(true);
  return start;
}

// A wall cell of the view of `state` that lies on one wall line only, horizontal or not, and
// a crossing cell.
function wallCell(
  state: GameState,
  kind: "horizontal" | "vertical" | "crossing",
): Point {
  const cells = [...wallsInView(state).values()];
  const found = cells.find((p) => {
    const h = onHorizontalLine(p);
    const v = onVerticalLine(p);
    return kind === "crossing"
      ? h && v
      : kind === "horizontal"
        ? h && !v
        : v && !h;
  });
  if (found === undefined) throw new Error(`No ${kind} wall cell in the view`);
  return found;
}

describe("3 Presentation: Sparks on deadly walls — drawGame draws the sparks running", () => {
  const v = INSIDE.vermazer;

  it("a spark on a horizontal, a vertical and a crossing cell is drawn centred on its cell, along the line given", () => {
    for (const [kind, horizontal] of [
      ["horizontal", true],
      ["vertical", false],
      ["crossing", true],
      ["crossing", false],
    ] as const) {
      const cell = wallCell(INSIDE, kind);
      const given = { ...cell, horizontal, offsets: [0.2, -0.3, 0.1], ms: 10 };
      sparksDrawn(INSIDE, [given], [centreOf(v, cell)]);
      const ops = drawGame(INSIDE, [given]);
      expect(
        ops.some(
          (o) =>
            o.colour === SPARK_BLUE &&
            lines(o).some(
              (s) =>
                s.kind === "line" &&
                samePoints(s.points, pointsOf(given, centreOf(v, cell))),
            ),
        ),
        `${kind} cell, ${horizontal ? "horizontal" : "vertical"}`,
      ).toBe(true);
    }
  });

  it("two sparks are both drawn, in the order given", () => {
    const a = wallCell(INSIDE, "horizontal");
    const b = wallCell(INSIDE, "vertical");
    sparksDrawn(
      INSIDE,
      [
        { ...a, horizontal: true, offsets: [0.1, 0.1, 0.1], ms: 5 },
        { ...b, horizontal: false, offsets: [-0.1, 0.2, 0], ms: 70 },
      ],
      [centreOf(v, a), centreOf(v, b)],
    );
  });

  it("at the view's edges and across a maze edge, given wrapped or not", () => {
    // The start view crosses the maze's corner.
    const start = M.vermazer;
    const origin = view.viewOrigin(M.maze, start);
    const edgeCells = [...wallsInView(M).values()].filter(
      (p) =>
        p.x === origin.x ||
        p.x === mod(origin.x + VIEW_COLS - 1, 256) ||
        p.y === origin.y ||
        p.y === mod(origin.y + VIEW_ROWS - 1, 240) ||
        p.x === 0 ||
        p.y === 0 ||
        p.x === 255 ||
        p.y === 239,
    );
    expect(edgeCells.length, "guard").toBeGreaterThan(4);
    for (const cell of edgeCells.slice(0, 12)) {
      const shape = {
        horizontal: onHorizontalLine(cell),
        offsets: [0, 0.3, -0.3],
      };
      for (const given of [cell, { x: cell.x + 256, y: cell.y - 240 }]) {
        sparksDrawn(
          M,
          [{ ...given, ...shape, ms: 70 }],
          [centreOf(start, cell)],
        );
      }
    }
  });

  it("stays on its cell when the view moves: drawn where its cell is in each view", () => {
    const cell = wallCell(INSIDE, "vertical");
    const given = {
      ...cell,
      horizontal: false,
      offsets: [0.3, 0, -0.3],
      ms: 20,
    };
    for (const dx of [0, 3, -5]) {
      const moved = standingAt({ x: v.x + dx, y: v.y + 2 });
      sparksDrawn(moved, [given], [centreOf(moved.vermazer, cell)]);
    }
  });

  it("in the 40 to 60 ms gap and from 100 ms nothing is drawn; with no sparks drawGame draws as before", () => {
    const cell = wallCell(INSIDE, "horizontal");
    const without = drawGame(INSIDE);
    // Guard: at 39 ms it is drawn.
    sparksDrawn(
      INSIDE,
      [{ ...cell, horizontal: true, offsets: [0.1, 0.2, 0.3], ms: 39 }],
      [centreOf(v, cell)],
    );
    for (const ms of [40, 50, 59.9, 100, 250]) {
      expect(
        sameValue(
          visible(
            drawGame(INSIDE, [
              { ...cell, horizontal: true, offsets: [0.1, 0.2, 0.3], ms },
            ]),
          ),
          visible(without),
        ),
        `at ${ms} ms`,
      ).toBe(true);
    }
    expect(sameValue(drawGame(INSIDE, []), without)).toBe(true);
  });

  it("drawn right after the walls and the maze guide (at A-E)", () => {
    let guided: GameState | undefined;
    for (let seed = 1; seed < 400 && guided === undefined; seed++) {
      const game = createGame(seed, "A1");
      if (mazeGuide(game) !== undefined) guided = game;
    }
    if (guided === undefined) throw new Error("No game with a guide");
    const without = drawGame(guided, []);
    const glow = without.filter((o) => o.op === "stroke" && o.colour === GLOW);
    expect(glow.length, "guard: the guide is drawn").toBeGreaterThan(0);
    const cell = wallCell(guided, "horizontal");
    const start = sparksDrawn(
      guided,
      [{ ...cell, horizontal: true, offsets: [0.1, -0.1, 0.2], ms: 10 }],
      [centreOf(guided.vermazer, cell)],
    );
    let lastWallOrGuide = -1;
    without.forEach((o, i) => {
      if (o.op === "stroke" && [WALL, FLOOR, GLOW].includes(o.colour)) {
        lastWallOrGuide = i;
      }
    });
    expect(start, "right after the last of the walls and the guide").toBe(
      lastWallOrGuide + 1,
    );
  });

  it("drawn before the nests", () => {
    // A nest in the Vermazer's room, below and right of it.
    const at = { x: v.x + 6, y: v.y + 4 };
    expect(fits(INSIDE.maze, { ...at, width: 4, height: 4 }), "guard").toBe(
      true,
    );
    const state: GameState = {
      ...INSIDE,
      nests: [{ ...INSIDE.nests[0], x: at.x, y: at.y, hits: 0 }],
    };
    const without = drawGame(state, []);
    const nest = without.findIndex((o) => o.colour === NEST_FIRST_STAGE);
    expect(nest, "guard: the nest is drawn").toBeGreaterThan(0);
    const cell = wallCell(state, "vertical");
    const start = sparksDrawn(
      state,
      [{ ...cell, horizontal: false, offsets: [0.1, -0.1, 0.2], ms: 10 }],
      [centreOf(v, cell)],
    );
    expect(start, "right before the nest").toBe(nest);
  });

  it("also when the game is won and when it is over", () => {
    const cell = wallCell(INSIDE, "horizontal");
    const given = {
      ...cell,
      horizontal: true,
      offsets: [0.2, 0.2, -0.2],
      ms: 65,
    };
    const won: GameState = { ...INSIDE, nests: [], cleared: true };
    const over: GameState = { ...INSIDE, lives: 0, respawn: 1, gameOver: true };
    sparksDrawn(won, [given], [centreOf(v, cell)]);
    sparksDrawn(over, [given], [centreOf(v, cell)]);
  });

  it("drawing changes nothing in the game or the sparks given", () => {
    const cell = wallCell(INSIDE, "horizontal");
    const sparks = [
      { ...cell, horizontal: true, offsets: [0.2, 0.2, -0.2], ms: 65 },
    ];
    const copies = structuredClone({ state: INSIDE, sparks });
    // Guard: the spark is drawn.
    sparksDrawn(INSIDE, sparks, [centreOf(v, cell)]);
    expect({ state: INSIDE, sparks }).toEqual(copies);
    expect(step(INSIDE, NO_INPUT)).toEqual(step(copies.state, NO_INPUT));
  });
});

describe("3 Presentation: Sparks on deadly walls — they never change what the rules read or a replay", () => {
  it("a game played with sparks made and drawn every frame ends as the same game played without them", () => {
    const inputs: InputState[] = [
      NO_INPUT,
      { ...NO_INPUT, moveX: 1 },
      { ...NO_INPUT, fireX: -1 },
      { ...NO_INPUT, moveY: 1, fireY: 1 },
    ];
    // The final state, and the PRNG and score after every frame.
    const play = (
      withSparks: boolean,
    ): { last: GameState; trail: [number, number][] } => {
      let state = createGame(31, "Z5");
      let carried = 0;
      let sparks: view.Sparks | undefined;
      const random = source(31);
      const trail: [number, number][] = [];
      for (let frame = 0; frame < 600; frame++) {
        const input = inputs[Math.floor(frame / 40) % inputs.length];
        const next = advance(state, input, carried, 1000 / 60);
        state = next.state;
        carried = next.carriedMs;
        if (withSparks) {
          const alpha = carried / TICK_MS;
          sparks = view.sparksAt(
            sparks,
            state,
            alpha,
            1000 + frame * (1000 / 60),
            random,
          );
          const now = 1000 + frame * (1000 / 60);
          const running = sparks.running.map((s) => ({
            ...s,
            ms: now - s.from,
          }));
          // Drawn on every 20th frame, which is slow to record.
          if (frame % 20 === 0) {
            record((ctx) =>
              view.drawGame(
                ctx,
                state,
                alpha,
                LOOKS,
                [],
                undefined,
                [],
                running,
              ),
            );
          }
        }
        trail.push([state.rng.state, state.score]);
      }
      return { last: state, trail };
    };
    const plain = play(false);
    const sparked = play(true);
    expect(sparked.trail).toEqual(plain.trail);
    expect(sparked.last).toEqual(plain.last);
  });
});
