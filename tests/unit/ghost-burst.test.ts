import { afterEach, describe, expect, it, vi } from "vitest";
import { createGrid, type Grid, type Point } from "../../src/core/grid";
import { advance, TICK_MS } from "../../src/core/loop";
import { createRng, nextFloat, type Rng } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";
// Spec 2.7 (WP 13): the templates for Mazerats and ghosts are made in games that go on after a
// level would be cleared; see play-on.ts.
import { playOn } from "../play-on";
import { normalColour, recordingContext } from "../recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as sprites from "../../src/render/sprites";
import * as view from "../../src/render/view";

// Spec 3 (A ghost's burst; Design principles 4-6), 2.4 and 9.1 WP 29: a ghost that bursts is
// drawn bursting over its 2 x 2 cells for 450 ms: a swell, then a ring and drops.
//
// The burst is kept, found and drawn through:
//
// - `state.bursts` (src/core/state.ts): view-only data the rules never read: the positions
//   (top-left cells, `{ x, y }`) of the ghosts that burst on the latest tick, in the maze as
//   the ghosts were; empty on a tick with no burst and in a new game. The tests compare only
//   `x` and `y` of each.
// - `ghostBursts(ticked)` (src/render/view.ts): the bursts that the ticks the page ran for a
//   frame start: for each state in `ticked`, the game state after each tick of the frame in
//   order (as `advance` in src/core/loop.ts gives them), the centre of each burst ghost's
//   2 x 2 cells, in maze cells (its position plus 1 both ways), in tick order. A centre is
//   compared here with wrap-around, so it may be given wrapped into the maze or not. It does
//   not change the states.
// - `drawBurst(ctx, ms)` (src/render/view.ts): one burst as it looks `ms` milliseconds after it
//   began, centred on (0, 0) of the context's current transform, one unit of which is one
//   cell, as `drawExplosion` is (tests/unit/nest-explosion.test.ts). It draws nothing from
//   450 ms on. How it looks depends only on `ms`.
// - `drawGame(ctx, state, alpha, looks, explosions, vermazer, bursts)`: as before
//   (tests/unit/nest-explosion.test.ts, tests/unit/vermazer-effects.test.ts), with an optional
//   seventh argument, the bursts running, each `{ x, y, ms }`: its centre in maze cells, as
//   `ghostBursts` gives it (wrapped into the maze or not), and its time in ms. Each is drawn
//   with `drawBurst` at 16 px per cell, centred on its place in the view, with wrap-around,
//   right after the explosions and before the Mazerats, ghosts, shots and the Vermazer, also
//   when the game is won or over. Without bursts it draws what it drew before.
//
// The burst, sizes in cells, in drawing order:
//
// - Swell, for 0 <= ms < 120: the ghost's head (3), eyes open, scaled about its centre by
//   1 + 0.4 (ms / 120): what `drawGhost(ctx, { blinking: false })` draws over the ghost's
//   2 x 2 cells (32 x 32 px at 16 px per cell), scaled about their centre.
// - Ring, for 120 <= ms < 450, with v = (ms - 120) / 330: a circle stroked 0.15 cells wide in
//   #b8ffc8, radius 0.6 + 1.6 (1 - (1 - v)^2), opacity 1 - v.
// - Drops, for 120 <= ms < 450: 10 discs of radius 0.18, #3ddc5a, one at each angle 36 k
//   degrees, k = 0 to 9, clockwise from the right, 0.6 + 1.8 (1 - (1 - v)^2) from the centre,
//   opacity 1 - v.
//
// How it is drawn, as the recording context below sees it: the ring with `arc` (or `ellipse`
// with equal radii) over a whole turn and `stroke`; each drop with `arc` over a whole turn and
// `fill`, one fill for all ten or one each; the swell as the ghost's head is drawn. A part's
// opacity is the context's `globalAlpha` times the alpha of its colour. Flat colours only: no
// gradient, pattern, shadow or filter.

const CELL = 16;
const CLOSE = 1e-6;
const RING = "#b8ffc8";
const DROP = "#3ddc5a";
const SWELL_MS = 120;
const BURST_MS = 450;

// --- A recording context for fills and strokes, with their opacity --------------------------

type Sub =
  /** A full circle (or part of one), centre and radius in canvas pixels. */
  | { kind: "arc"; x: number; y: number; r: number; whole: boolean }
  /** A rectangle, possibly rounded and turned: its centre, its sides, its corner radius, all in
   * canvas pixels, and the angle of its first side in degrees, clockwise on screen. */
  | {
      kind: "box";
      x: number;
      y: number;
      w: number;
      h: number;
      r: number;
      angle: number;
    }
  | { kind: "line"; points: Point[] }
  | { kind: "curve" };

interface Op {
  readonly op: "fill" | "stroke";
  readonly colour: string;
  /** The global alpha times the colour's own alpha. */
  readonly alpha: number;
  /** The line width in canvas pixels, for a stroke. */
  readonly width: number;
  /** A plain colour, no shadow and no filter. */
  readonly flat: boolean;
  readonly subs: readonly Sub[];
}

// A CSS colour as #rrggbb and its alpha.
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

function radius(r: unknown): number {
  if (typeof r === "number") return r;
  if (Array.isArray(r) && typeof r[0] === "number") return r[0];
  return Number.NaN;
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
  const linear = (x: number, y: number): Point => {
    const { a, b, c, d } = matrix();
    return { x: a * x + c * y, y: b * x + d * y };
  };
  const scale = (): number => {
    const { a, b, c, d } = matrix();
    return Math.sqrt(Math.abs(a * d - b * c));
  };
  const box = (x: number, y: number, w: number, h: number, r: number): Sub => {
    const centre = at(x + w / 2, y + h / 2);
    const side = linear(w, 0);
    return {
      kind: "box",
      x: centre.x,
      y: centre.y,
      w: Math.hypot(side.x, side.y),
      h: Math.hypot(linear(0, h).x, linear(0, h).y),
      r: r * scale(),
      angle: (Math.atan2(side.y, side.x) * 180) / Math.PI,
    };
  };
  const arc = (x: number, y: number, r: number, a0: number, a1: number) => {
    const centre = at(x, y);
    // A full circle after a moveTo to its centre or its start replaces that point.
    const last = path.at(-1);
    if (last?.kind === "line" && last.points.length === 1) path.pop();
    path.push({
      kind: "arc",
      x: centre.x,
      y: centre.y,
      r: r * scale(),
      whole: Math.abs(a1 - a0) >= 2 * Math.PI - 1e-9,
    });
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
      // The sub-path is closed; nothing to record.
    },
    rect(x: number, y: number, w: number, h: number) {
      path.push(box(x, y, w, h, 0));
    },
    roundRect(x: number, y: number, w: number, h: number, r?: unknown) {
      path.push(box(x, y, w, h, radius(r ?? 0)));
    },
    arc,
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      _rotation: number,
      a0: number,
      a1: number,
    ) {
      if (Math.abs(rx - ry) < 1e-9) arc(x, y, rx, a0, a1);
      else path.push({ kind: "curve" });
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
      op("fill", [box(x, y, w, h, 0)]);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      op("stroke", [box(x, y, w, h, 0)]);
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

// --- Comparing drawings ---------------------------------------------------------------------

function sameNumber(a: number, b: number): boolean {
  return (
    (Number.isNaN(a) && Number.isNaN(b)) ||
    Math.abs(a - b) <= CLOSE * Math.max(1, Math.abs(a), Math.abs(b))
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return sameNumber(a, b);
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

function sameOps(a: readonly Op[], b: readonly Op[]): boolean {
  return sameValue(a, b);
}

// What is drawn with an opacity above 0.
function visible(ops: readonly Op[]): Op[] {
  return ops.filter((op) => op.alpha > 0);
}

function near(a: number, b: number, eps = CLOSE): boolean {
  return Math.abs(a - b) <= eps;
}

function expectNear(got: number, want: number, what: string): void {
  expect(near(got, want), `${what}: ${got}, want ${want}`).toBe(true);
}

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

// --- The burst and its parts ----------------------------------------------------------------

const C: Point = { x: 500, y: 300 };

// One burst `ms` after it began, centred on `centre` (canvas pixels), at 16 px per cell.
function burst(ms: number, centre: Point = C): Op[] {
  return record((ctx) => {
    ctx.translate(centre.x, centre.y);
    ctx.scale(CELL, CELL);
    view.drawBurst(ctx, ms);
  });
}

// The ghost's head with its eyes open, as drawn over 2 x 2 cells at 16 px per cell whose centre
// is `centre`, scaled by `s` about that centre.
function head(s: number, centre: Point = C): Op[] {
  return record((ctx) => {
    ctx.translate(centre.x, centre.y);
    ctx.scale(s, s);
    ctx.translate(-CELL, -CELL);
    sprites.drawGhost(ctx, { blinking: false });
  });
}

interface Part<S extends Sub["kind"]> {
  readonly op: Op;
  readonly index: number;
  readonly sub: Extract<Sub, { kind: S }>;
}

interface Parts {
  readonly ring: Part<"arc">[];
  readonly drops: Part<"arc">[];
  /** Anything else visible. */
  readonly other: string[];
}

// The visible parts of a drawing from 120 ms on.
function partsOf(ops: readonly Op[]): Parts {
  const parts: Parts = { ring: [], drops: [], other: [] };
  ops.forEach((op, index) => {
    if (!(op.alpha > 0)) return;
    for (const sub of op.subs) {
      if (sub.kind === "line" && sub.points.length < 2) continue;
      if (op.op === "stroke" && sub.kind === "arc") {
        parts.ring.push({ op, index, sub });
      } else if (op.op === "fill" && sub.kind === "arc") {
        if (sub.r > 0) parts.drops.push({ op, index, sub });
      } else {
        parts.other.push(`${op.op} of a ${sub.kind} in ${op.colour}`);
      }
    }
  });
  return parts;
}

interface Look {
  /** The swell's scale, before 120 ms. */
  readonly swell?: number;
  /** From 120 ms: the ring's radius and the drops' distance, in cells, and their opacity. */
  readonly ringRadius?: number;
  readonly dropDistance?: number;
  readonly opacity?: number;
}

// What 3 gives at `ms`, in cells and opacities.
function expected(ms: number): Look {
  if (ms < SWELL_MS) return { swell: 1 + 0.4 * (ms / 120) };
  const v = (ms - 120) / 330;
  const out = 1 - (1 - v) ** 2;
  return {
    ringRadius: 0.6 + 1.6 * out,
    dropDistance: 0.6 + 1.8 * out,
    opacity: 1 - v,
  };
}

// Checks the burst drawn `ms` after it began, centred on C, against the values given.
function expectBurst(ms: number, want: Look): void {
  const at = `at ${ms} ms`;
  const drawn = visible(burst(ms));
  if (want.swell !== undefined) {
    const reference = visible(head(want.swell));
    expect(
      reference.length,
      "guard: the ghost's head draws something",
    ).toBeGreaterThan(0);
    expect(
      sameOps(drawn, reference),
      `${at}: the ghost's head, eyes open, scaled by ${want.swell} about its centre, and nothing else`,
    ).toBe(true);
    return;
  }
  const parts = partsOf(drawn);
  expect(parts.other, `${at}: nothing but the ring and the drops`).toEqual([]);
  const opacity = want.opacity ?? Number.NaN;

  // The ring.
  expect(parts.ring, `${at}: one ring`).toHaveLength(1);
  const [ring] = parts.ring;
  expect(ring.sub.whole, `${at}: the ring is a whole circle`).toBe(true);
  expectNear(ring.sub.x, C.x, `${at}: ring centre x`);
  expectNear(ring.sub.y, C.y, `${at}: ring centre y`);
  expectNear(
    ring.sub.r,
    (want.ringRadius ?? Number.NaN) * CELL,
    `${at}: ring radius`,
  );
  expectNear(ring.op.width, 0.15 * CELL, `${at}: ring width`);
  expect(ring.op.colour, `${at}: ring colour`).toBe(RING);
  expectNear(ring.op.alpha, opacity, `${at}: ring opacity`);

  // The drops, one at each angle 36 k degrees clockwise from the right.
  expect(parts.drops, `${at}: 10 drops`).toHaveLength(10);
  const unmatched = [...parts.drops];
  for (let k = 0; k < 10; k++) {
    const angle = (36 * k * Math.PI) / 180;
    const distance = (want.dropDistance ?? Number.NaN) * CELL;
    const centre = {
      x: C.x + distance * Math.cos(angle),
      y: C.y + distance * Math.sin(angle),
    };
    const what = `${at}: the drop at ${36 * k} degrees`;
    const i = unmatched.findIndex(
      (d) => near(d.sub.x, centre.x) && near(d.sub.y, centre.y),
    );
    expect(
      i,
      `${what}: none centred on (${centre.x}, ${centre.y}); drops at ${parts.drops
        .map((d) => `(${d.sub.x}, ${d.sub.y})`)
        .join(" ")}`,
    ).toBeGreaterThanOrEqual(0);
    const [drop] = unmatched.splice(i, 1);
    expect(drop.sub.whole, `${what}: a whole disc`).toBe(true);
    expectNear(drop.sub.r, 0.18 * CELL, `${what}: radius`);
    expect(drop.op.colour, `${what}: colour`).toBe(DROP);
    expectNear(drop.op.alpha, opacity, `${what}: opacity`);
  }
}

// ===========================================================================================

describe("3 Presentation: A ghost's burst — the look at 0, 60, 119, 120, 285, 449 and 450 ms", () => {
  // Values worked out by hand from the formulas in 3.
  it("at 0 ms: the ghost's head with its eyes open, not yet scaled (swell 1)", () => {
    expectBurst(0, { swell: 1 });
  });

  it("at 60 ms: the head swelled to 1.2 about its centre", () => {
    expectBurst(60, { swell: 1.2 });
  });

  it("at 119 ms: the head swelled to 1 + 0.4 x 119 / 120, about 1.397", () => {
    expectBurst(119, { swell: 1 + (0.4 * 119) / 120 });
  });

  it("at 120 ms (v = 0): no head; the ring at radius 0.6 and the drops 0.6 out, opacity 1", () => {
    expectBurst(120, { ringRadius: 0.6, dropDistance: 0.6, opacity: 1 });
  });

  it("at 285 ms (v = 0.5): the ring at radius 1.8 and the drops 1.95 out, opacity 0.5", () => {
    expectBurst(285, { ringRadius: 1.8, dropDistance: 1.95, opacity: 0.5 });
  });

  it("at 449 ms (v = 329 / 330): the ring at nearly 2.2 and the drops nearly 2.4 out, opacity 1 / 330", () => {
    const left = (1 / 330) ** 2;
    expectBurst(449, {
      ringRadius: 0.6 + 1.6 * (1 - left),
      dropDistance: 0.6 + 1.8 * (1 - left),
      opacity: 1 / 330,
    });
  });

  it("at 450 ms and later: nothing is drawn", () => {
    for (const ms of [
      BURST_MS,
      BURST_MS + 0.001,
      451,
      500,
      600,
      1000,
      60_000,
    ]) {
      expect(visible(burst(ms)), `at ${ms} ms`).toEqual([]);
    }
  });

  it("at every 7.5 ms from 0 to 442.5 ms, and at fractions of a ms, as the formulas in 3 give", () => {
    const times = [
      ...Array.from({ length: 60 }, (_, i) => i * 7.5),
      0.25,
      16.6667,
      119.999,
      120.001,
      333.3333,
      449.999,
    ];
    for (const ms of times) expectBurst(ms, expected(ms));
  });
});

describe("3 Presentation: A ghost's burst — the swell, then the ring and the drops", () => {
  it("the swell is the ghost's head with its eyes open, never blinking, until 120 ms only", () => {
    // Guard: open and blinking eyes draw differently, so the comparison tells them apart.
    const blinking = record((ctx) => {
      ctx.translate(C.x, C.y);
      ctx.translate(-CELL, -CELL);
      sprites.drawGhost(ctx, { blinking: true });
    });
    expect(sameOps(visible(blinking), visible(head(1)))).toBe(false);
    for (const ms of [0, 30, 90, 119.9]) {
      expect(
        sameOps(visible(burst(ms)), visible(head(expected(ms).swell ?? 0))),
        `at ${ms} ms`,
      ).toBe(true);
    }
    // From 120 ms nothing of the head is left: only the ring and the drops.
    for (const ms of [120, 200, 449]) {
      expect(partsOf(visible(burst(ms))).other, `at ${ms} ms`).toEqual([]);
    }
  });

  it("the swell grows about the head's centre, the centre of the ghost's 2 x 2 cells", () => {
    // The head's shapes at 60 ms are those at 0 ms moved 1.2 times as far from C.
    const still = visible(burst(0));
    const swelled = visible(burst(60));
    expect(swelled).toHaveLength(still.length);
    const reference = visible(head(1.2));
    expect(sameOps(swelled, reference)).toBe(true);
    expect(sameOps(swelled, still)).toBe(false);
  });

  it("the ring is drawn before the drops", () => {
    for (const ms of [120, 200, 285, 449]) {
      const parts = partsOf(visible(burst(ms)));
      expect(parts.ring.length, `at ${ms} ms`).toBe(1);
      expect(parts.drops.length, `at ${ms} ms`).toBe(10);
      const ring = Math.max(...parts.ring.map((p) => p.index));
      const drops = Math.min(...parts.drops.map((p) => p.index));
      expect(ring, `at ${ms} ms`).toBeLessThan(drops);
    }
  });

  it("the ring and the drops fade together, linearly from 1 at 120 ms to 0 at 450 ms", () => {
    for (const [ms, opacity] of [
      [120, 1],
      [153, 0.9],
      [219, 0.7],
      [285, 0.5],
      [384, 0.2],
      [417, 0.1],
    ] as const) {
      const parts = partsOf(visible(burst(ms)));
      for (const p of [...parts.ring, ...parts.drops]) {
        expectNear(p.op.alpha, opacity, `at ${ms} ms`);
      }
    }
  });

  it("flat colours only: no gradient, pattern, shadow or filter", () => {
    for (const ms of [0, 60, 119, 120, 285, 449]) {
      const ops = burst(ms);
      expect(ops.length, `at ${ms} ms`).toBeGreaterThan(0);
      for (const op of ops) expect(op.flat, `at ${ms} ms`).toBe(true);
    }
  });
});

describe("3 Presentation: A ghost's burst — the burst function depends only on the time given to it", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("the same time draws the same, whatever was drawn before and in whatever order", () => {
    const first = burst(260);
    for (const ms of [0, 440, 100, 700, 30]) burst(ms);
    expect(burst(260)).toEqual(first);
    const backwards = [400, 300, 200, 100, 0].map((ms) => burst(ms));
    const forwards = [0, 100, 200, 300, 400].map((ms) => burst(ms));
    expect(backwards.reverse()).toEqual(forwards);
  });

  it("reads no clock and no random numbers", () => {
    const random = vi.spyOn(Math, "random");
    const now = vi.spyOn(Date, "now");
    const perf = vi.spyOn(performance, "now");
    for (const ms of [0, 60, 120, 285, 449, 450]) burst(ms);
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
// Games with ghosts that burst, made as in tests/unit/ghosts.test.ts.

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Mazerat = GameState["mazerats"][number];
type Ghost = GameState["ghosts"][number];
type Shot = GameState["shots"][number];
type Turn = Mazerat["turn"];

const SIZE = 320;
const NEVER = Number.MAX_SAFE_INTEGER; // a nest's wait that never runs out
const PATIENCE = 10 * 60 * 60; // the longest a template waits for a Mazerat to appear
const F = 1 / 64; // 2.6: the burst chance at F

const UP: Dir = [0, -1];
const RIGHT: Dir = [1, 0];
const DOWN: Dir = [0, 1];
const LEFT: Dir = [-1, 0];

const field: Grid = createGrid(SIZE, SIZE, () => "open");

function where(p: Point): Point {
  return { x: p.x, y: p.y };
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

const ANY = [0, 1] as const;
// A draw below F, which bursts a ghost at F, and one above it, which does not.
const BURSTS = [F / 4, F * 0.99] as const;
const HOLDS = [F * 1.01, F * 1.5] as const;
// A random direction of up (2.4: item floor(v * 8) of the 8 clockwise from up).
const TO_UP = [1e-6, 1 / 8 - 1e-6] as const;

// --- Mazerats, ghosts and games -------------------------------------------------------------

let mazeratTemplate: Mazerat | undefined;

// A Mazerat that has just appeared, spawned by a lone nest in an open room.
function newMazerat(): Mazerat {
  if (mazeratTemplate !== undefined) return mazeratTemplate;
  const room = createGrid(64, 48, ({ x, y }) =>
    x === 0 || y === 0 ? "wall" : "open",
  );
  const game = createGame(1, "A9");
  let state: GameState = {
    ...game,
    maze: room,
    vermazer: { ...game.vermazer, x: 4, y: 4 },
    nests: [{ ...game.nests[0], x: 40, y: 30, hits: 0 }],
    mazerats: [],
    shots: [],
    mazeratShots: [],
  };
  for (let t = 0; t < PATIENCE && state.mazerats.length === 0; t++) {
    state = playOn(state, NO_INPUT);
  }
  if (state.mazerats.length === 0) throw new Error("No Mazerat appeared");
  mazeratTemplate = state.mazerats[0];
  return mazeratTemplate;
}

// A Mazerat at `p` going d, that takes its first step on the next tick.
function mazerat(p: Point, d: Dir, turn: Turn = 1): Mazerat {
  return { ...newMazerat(), x: p.x, y: p.y, dx: d[0], dy: d[1], turn };
}

function shot(p: Point, [dx, dy]: Dir): Shot {
  return { x: p.x, y: p.y, dx, dy };
}

interface Setup {
  readonly skill?: string;
  readonly vermazer?: Point;
  readonly nests?: readonly Point[];
  readonly mazerats?: readonly Mazerat[];
  readonly ghosts?: readonly Ghost[];
  readonly shots?: readonly Shot[];
  readonly mazeratShots?: readonly Shot[];
  readonly rng?: Rng;
  readonly lives?: number;
  readonly respawn?: number;
}

// The Vermazer, standing where the ghosts below burst next to it.
const PL: Point = { x: 100, y: 100 };
// A nest far from everything, that never spawns, so the level goes on.
const FAR_NEST: Point = { x: 250, y: 250 };

// A game at `skill` (F1 if not given: ghosts, burst chance 1/64, no other feature) on an open
// 320 x 320 field with only what the setup names. Nothing has been stepped yet.
function arena(setup: Setup = {}): GameState {
  const game = createGame(1, setup.skill ?? "F1");
  return {
    ...game,
    maze: field,
    vermazer: { ...game.vermazer, ...(setup.vermazer ?? PL), wait: 0 },
    nests: (setup.nests ?? [FAR_NEST]).map((h) => ({
      ...game.nests[0],
      x: h.x,
      y: h.y,
      hits: 0,
      wait: NEVER,
    })),
    mazerats: setup.mazerats ?? [],
    ghosts: setup.ghosts ?? [],
    shots: setup.shots ?? [],
    mazeratShots: setup.mazeratShots ?? [],
    rng: setup.rng ?? game.rng,
    lives: setup.lives ?? game.lives,
    respawn: setup.respawn ?? 0,
    nextId: 100_000,
  };
}

let ghostTemplates: { fresh: Ghost; ready: Ghost } | undefined;

// A ghost that has just appeared from a Mazerat going right, hit on its spear half (its right
// half) by a Vermazer's shot that already covers it, and the same ghost two ticks later.
function templates(): { fresh: Ghost; ready: Ghost } {
  if (ghostTemplates !== undefined) return ghostTemplates;
  const at = { x: 150, y: 150 };
  let state = playOn(
    arena({
      skill: "D1",
      vermazer: { x: 20, y: 20 },
      mazerats: [mazerat(at, RIGHT)],
      shots: [shot({ x: at.x + 2, y: at.y }, DOWN)],
    }),
    NO_INPUT,
  );
  if (state.ghosts.length !== 1) {
    throw new Error("No ghost appeared from a hit on a Mazerat's spear half");
  }
  const fresh = state.ghosts[0];
  state = playOn(playOn(state, NO_INPUT), NO_INPUT);
  ghostTemplates = { fresh, ready: state.ghosts[0] };
  return ghostTemplates;
}

// A ghost at `p` going d, not in straight mode. A fresh ghost takes its first step on the 3rd
// tick; otherwise it steps on the next.
function ghost(p: Point, d: Dir, fresh = false): Ghost {
  const t = templates();
  return {
    ...(fresh ? t.fresh : t.ready),
    x: p.x,
    y: p.y,
    dx: d[0],
    dy: d[1],
    turn: 1,
    straight: false,
  };
}

// The bursts a state keeps, as positions.
function burstsOf(state: GameState): Point[] {
  return state.bursts.map(where);
}

// From each of these spots next to the Vermazer at PL, X = Y = 1, the direction to the Vermazer
// is the diagonal named and one step that way overlaps its footprint (2.4): the ghost draws its
// burst chance. From up-left it overlaps the Vermazer already.
const SPOTS: [string, Point][] = [
  ["down-right", { x: 98, y: 98 }],
  ["up-right", { x: 98, y: 102 }],
  ["down-left", { x: 102, y: 98 }],
  ["up-left, overlapping the Vermazer", { x: 102, y: 102 }],
];

// A game in which the ghost at `at` bursts on the next tick, killing the Vermazer at `vermazer`.
function aboutToBurst(
  at: Point,
  vermazer: Point = PL,
  setup: Setup = {},
): GameState {
  return arena({
    vermazer,
    ghosts: [ghost(at, LEFT)],
    rng: rngIn(BURSTS, ANY),
    ...setup,
  });
}

describe("3 Presentation: A ghost's burst — the positions of the ghosts that burst, kept in the game state", () => {
  it.each([
    [0, "A1"],
    [1, "D1"],
    [42, "F5"],
    [7, "Z9"],
    [2 ** 32 - 1, "Z1"],
  ] as const)(
    "a new game has none (seed %d, %s): bursts belong to their game",
    (seed, skill) => {
      expect(createGame(seed, skill).bursts).toEqual([]);
    },
  );

  it.each(SPOTS)(
    "a ghost toward the Vermazer %s that bursts: its position on the burst tick, none on the next",
    (_, at) => {
      const before = aboutToBurst(at);
      expect(before.bursts).toEqual([]);
      const after = step(before, NO_INPUT);
      // Guard: it burst, killing the Vermazer.
      expect(after.ghosts).toEqual([]);
      expect(after.respawn).toBeGreaterThan(0);
      expect(burstsOf(after)).toEqual([at]);
      const next = step(after, NO_INPUT);
      expect(next.bursts).toEqual([]);
      expect(step(next, NO_INPUT).bursts).toEqual([]);
    },
  );

  it("across a maze edge: the position of a ghost whose cells wrap round, or that bursts into the Vermazer across the edge", () => {
    for (const [at, vermazer] of [
      // Its cells are columns 319 and 0; one step down-right overlaps the Vermazer at (1, 100).
      [
        { x: 319, y: 98 },
        { x: 1, y: 100 },
      ],
      // Its cells are rows 319 and 0.
      [
        { x: 98, y: 319 },
        { x: 100, y: 1 },
      ],
      // Next to the Vermazer at (0, 0) across both edges.
      [
        { x: 318, y: 318 },
        { x: 0, y: 0 },
      ],
    ] as const) {
      const what = `a ghost at (${at.x}, ${at.y}), the Vermazer at (${vermazer.x}, ${vermazer.y})`;
      const after = step(aboutToBurst(at, vermazer), NO_INPUT);
      expect(after.ghosts, `${what}: guard, it burst`).toEqual([]);
      expect(after.respawn, `${what}: guard, it burst`).toBeGreaterThan(0);
      expect(
        burstsOf(after).map((p) => ({ x: mod(p.x, SIZE), y: mod(p.y, SIZE) })),
        what,
      ).toEqual([at]);
      expect(step(after, NO_INPUT).bursts, what).toEqual([]);
    }
  });

  it("a ghost whose burst draw fails does not burst and leaves none", () => {
    const before = arena({
      ghosts: [ghost({ x: 98, y: 98 }, LEFT)],
      rng: rngIn(HOLDS, TO_UP),
    });
    const after = step(before, NO_INPUT);
    expect(after.ghosts).toHaveLength(1);
    expect(after.respawn).toBe(0);
    expect(after.bursts).toEqual([]);
  });

  it("a ghost killed by the Vermazer's shot has no burst", () => {
    const at = { x: 150, y: 150 };
    const before = arena({
      ghosts: [ghost(at, LEFT, true)],
      shots: [shot(at, DOWN)],
    });
    const after = step(before, NO_INPUT);
    // Guard: the shot killed it.
    expect(after.ghosts).toEqual([]);
    expect(after.enemiesKilled).toBe(before.enemiesKilled + 1);
    expect(after.bursts).toEqual([]);
    expect(step(after, NO_INPUT).bursts).toEqual([]);
  });

  it("nor does a ghost killed by a Mazerat's shot", () => {
    const at = { x: 150, y: 150 };
    const before = arena({
      ghosts: [ghost(at, LEFT, true)],
      mazeratShots: [shot(at, DOWN)],
    });
    const after = step(before, NO_INPUT);
    expect(after.ghosts).toEqual([]);
    expect(after.bursts).toEqual([]);
  });

  it("when one ghost bursts and another is shot on the same tick, only the one that burst is kept", () => {
    // The first ghost bursts; the second is killed by the Vermazer's shot on the same tick.
    const shotAt = { x: 150, y: 150 };
    const before = arena({
      ghosts: [ghost({ x: 98, y: 98 }, LEFT), ghost(shotAt, LEFT, true)],
      shots: [shot(shotAt, DOWN)],
      rng: rngIn(BURSTS, ANY),
    });
    const after = step(before, NO_INPUT);
    expect(after.ghosts).toEqual([]);
    expect(after.respawn).toBeGreaterThan(0);
    expect(burstsOf(after)).toEqual([{ x: 98, y: 98 }]);
  });

  it("no ghost bursts while the Vermazer is out of play, and none is kept", () => {
    const before = arena({
      ghosts: [ghost({ x: 98, y: 98 }, LEFT)],
      rng: rngIn(BURSTS, ANY),
      respawn: 60,
    });
    const after = step(before, NO_INPUT);
    expect(after.ghosts).toHaveLength(1);
    expect(after.bursts).toEqual([]);
  });

  it("a burst that removes the last enemy wins the game, and the won game keeps its position", () => {
    const before = aboutToBurst({ x: 98, y: 98 }, PL, { nests: [], lives: 1 });
    const after = step(before, NO_INPUT);
    expect(after.cleared).toBe(true);
    expect(burstsOf(after)).toEqual([{ x: 98, y: 98 }]);
  });

  it("the positions are plain data that can be copied, and step leaves the state it is given as it was", () => {
    const before = aboutToBurst({ x: 98, y: 98 });
    const copy = structuredClone(before);
    const after = step(before, NO_INPUT);
    expect(burstsOf(after)).toEqual([{ x: 98, y: 98 }]);
    expect(before).toEqual(copy);
    expect(structuredClone(after)).toEqual(after);
    expect(step(copy, NO_INPUT)).toEqual(after);
  });
});

// ===========================================================================================
// Which bursts a frame's ticks start.

// The centres `ghostBursts` gives, wrapped into the maze.
function centres(ticked: readonly GameState[]): Point[] {
  return view
    .ghostBursts(ticked)
    .map((p) => ({ x: mod(p.x, SIZE), y: mod(p.y, SIZE) }));
}

// A frame that runs exactly 3 ticks.
const THREE_TICKS = 3.5 * TICK_MS;

describe("3 Presentation: A ghost's burst — a burst on any of a frame's ticks is found", () => {
  it("on the first of a frame's three ticks: found, centred on the ghost's 2 x 2 cells, though the last tick's state has none", () => {
    const frame = advance(
      aboutToBurst({ x: 98, y: 98 }),
      NO_INPUT,
      0,
      THREE_TICKS,
    );
    expect(frame.ticked).toHaveLength(3);
    expect(burstsOf(frame.ticked[0])).toEqual([{ x: 98, y: 98 }]);
    expect(frame.state.bursts).toEqual([]);
    expect(centres(frame.ticked)).toEqual([{ x: 99, y: 99 }]);
  });

  it("on the last of them", () => {
    // A ghost that has just appeared steps first on the 3rd tick; nothing draws before it.
    const before = arena({
      ghosts: [ghost({ x: 98, y: 102 }, LEFT, true)],
      rng: rngIn(BURSTS, ANY),
    });
    const frame = advance(before, NO_INPUT, 0, THREE_TICKS);
    expect(frame.ticked).toHaveLength(3);
    expect(frame.ticked[1].ghosts).toHaveLength(1);
    expect(frame.state.ghosts).toEqual([]);
    expect(centres(frame.ticked)).toEqual([{ x: 99, y: 103 }]);
  });

  it("in the middle of a frame of six ticks, and in no later frame", () => {
    const before = arena({
      ghosts: [ghost({ x: 102, y: 98 }, LEFT, true)],
      rng: rngIn(BURSTS, ANY),
    });
    const frame = advance(before, NO_INPUT, 0, 6.5 * TICK_MS);
    expect(frame.ticked).toHaveLength(6);
    expect(centres(frame.ticked)).toEqual([{ x: 103, y: 99 }]);
    const later = advance(frame.state, NO_INPUT, 0, THREE_TICKS);
    expect(later.ticked).toHaveLength(3);
    expect(centres(later.ticked)).toEqual([]);
  });

  it("across a maze edge: centred on the ghost's cells with wrap-around", () => {
    for (const [at, vermazer, centre] of [
      [
        { x: 319, y: 98 },
        { x: 1, y: 100 },
        { x: 0, y: 99 },
      ],
      [
        { x: 98, y: 319 },
        { x: 100, y: 1 },
        { x: 99, y: 0 },
      ],
      [
        { x: 318, y: 318 },
        { x: 0, y: 0 },
        { x: 319, y: 319 },
      ],
    ] as const) {
      const frame = advance(
        aboutToBurst(at, vermazer),
        NO_INPUT,
        0,
        THREE_TICKS,
      );
      expect(centres(frame.ticked), `a ghost at (${at.x}, ${at.y})`).toEqual([
        centre,
      ]);
    }
  });

  it("the bursts of every tick of a frame, in tick order", () => {
    // Game states that keep a burst on their first and third ticks.
    const state = arena();
    const ticked: GameState[] = [
      { ...state, bursts: [{ x: 40, y: 30 }] },
      { ...state, bursts: [] },
      { ...state, bursts: [{ x: 200, y: 10 }] },
      { ...state, bursts: [] },
    ];
    expect(centres(ticked)).toEqual([
      { x: 41, y: 31 },
      { x: 201, y: 11 },
    ]);
  });

  it("a frame with no burst, or with no tick, finds none", () => {
    expect(centres([])).toEqual([]);
    const quiet = advance(
      arena({ ghosts: [ghost({ x: 150, y: 150 }, LEFT)] }),
      NO_INPUT,
      0,
      THREE_TICKS,
    );
    expect(quiet.ticked).toHaveLength(3);
    expect(centres(quiet.ticked)).toEqual([]);
  });

  it("a ghost killed by a shot in a frame's ticks starts no burst", () => {
    const at = { x: 150, y: 150 };
    const frame = advance(
      arena({ ghosts: [ghost(at, LEFT, true)], shots: [shot(at, DOWN)] }),
      NO_INPUT,
      0,
      THREE_TICKS,
    );
    expect(frame.state.ghosts).toEqual([]);
    expect(centres(frame.ticked)).toEqual([]);
  });

  it("the burst that wins the game is found", () => {
    const frame = advance(
      aboutToBurst({ x: 98, y: 98 }, PL, { nests: [], lives: 1 }),
      NO_INPUT,
      0,
      THREE_TICKS,
    );
    expect(frame.state.cleared).toBe(true);
    expect(centres(frame.ticked)).toEqual([{ x: 99, y: 99 }]);
  });

  it("does not change the game states", () => {
    const frame = advance(
      aboutToBurst({ x: 98, y: 98 }),
      NO_INPUT,
      0,
      THREE_TICKS,
    );
    const copies = structuredClone(frame.ticked);
    view.ghostBursts(frame.ticked);
    expect(frame.ticked).toEqual(copies);
  });
});

// ===========================================================================================
// drawGame and bursts.

interface Running {
  readonly x: number;
  readonly y: number;
  readonly ms: number;
}

const LOOKS = sprites.startLooks(1);

function drawGame(
  state: GameState,
  bursts?: readonly Running[],
  explosions: readonly Running[] = [],
  vermazer?: view.VermazerEffect,
): Op[] {
  return record((ctx) => {
    if (bursts === undefined) {
      view.drawGame(ctx, state, 0, LOOKS, explosions, vermazer);
    } else {
      view.drawGame(ctx, state, 0, LOOKS, explosions, vermazer, bursts);
    }
  });
}

// The ring's centre in a run of ops that draw one burst from 120 ms on.
function ringCentre(ops: readonly Op[]): Point | undefined {
  for (const op of ops) {
    if (op.op !== "stroke" || op.colour !== RING) continue;
    const arc = op.subs.find((s) => s.kind === "arc");
    if (arc?.kind === "arc") return { x: arc.x, y: arc.y };
  }
  return undefined;
}

// Splits the ops that `drawGame` with `bursts` (all at the same `ms`, from 120 ms on) draws
// beyond those it draws without them into the bursts drawn, checking that they come as one
// block and that each is `drawBurst` at 16 px per cell. Returns where the block starts and each
// burst's centre on the canvas.
function burstsDrawn(
  state: GameState,
  bursts: readonly Running[],
  explosions: readonly Running[] = [],
  vermazer?: view.VermazerEffect,
): { start: number; centres: Point[] } {
  const ms = bursts[0].ms;
  const without = drawGame(state, [], explosions, vermazer);
  const withThem = drawGame(state, bursts, explosions, vermazer);
  const extra = withThem.length - without.length;
  const one = burst(ms, { x: 0, y: 0 }).length;
  expect(one, `a burst at ${ms} ms draws something`).toBeGreaterThan(0);
  expect(extra, "drawGame draws the bursts").toBeGreaterThan(0);
  expect(
    extra % one,
    `drawGame draws ${extra} more ops with the bursts, not a whole number of bursts of ${one}`,
  ).toBe(0);
  let start = 0;
  while (start < without.length && sameValue(withThem[start], without[start])) {
    start++;
  }
  expect(
    sameOps(withThem.slice(start + extra), without.slice(start)),
    "everything else is drawn as without the bursts",
  ).toBe(true);
  const block = withThem.slice(start, start + extra);
  const found: Point[] = [];
  for (let i = 0; i < block.length; i += one) {
    const chunk = block.slice(i, i + one);
    const centre = ringCentre(chunk);
    expect(centre, "each burst has its ring").toBeDefined();
    if (centre === undefined) continue;
    expect(
      sameOps(chunk, burst(ms, centre)),
      `the burst at (${centre.x}, ${centre.y}) is drawBurst at ${ms} ms, 16 px per cell`,
    ).toBe(true);
    found.push(centre);
  }
  return { start, centres: found };
}

// Checks that each of `want` (canvas pixels) is among the bursts drawn, and that every other one
// drawn is one of them shifted by whole maze widths or heights (wrap-around).
function expectCentres(found: readonly Point[], want: readonly Point[]): void {
  for (const w of want) {
    expect(
      found.some((f) => near(f.x, w.x) && near(f.y, w.y)),
      `a burst centred on (${w.x}, ${w.y}); drawn at ${found
        .map((f) => `(${f.x}, ${f.y})`)
        .join(" ")}`,
    ).toBe(true);
  }
  for (const f of found) {
    expect(
      want.some(
        (w) =>
          near(mod(f.x - w.x, SIZE * CELL), 0) &&
          near(mod(f.y - w.y, SIZE * CELL), 0),
      ),
      `the burst at (${f.x}, ${f.y}) is one of those given, with wrap-around`,
    ).toBe(true);
  }
}

// Spec 3: with the Vermazer standing at `v`, the view's top-left cell is 38 columns left of
// and 20 rows above it, drawn below the HUD row: a maze point's canvas pixel, for a point
// within a few cells of the view.
function canvasPoint(v: Point, p: Point): Point {
  const col = mod(p.x - (v.x - 38) + 10, SIZE) - 10;
  const row = mod(p.y - (v.y - 20) + 10, SIZE) - 10;
  return { x: col * CELL, y: (row + 1) * CELL };
}

// A game with the Vermazer standing at `v` and nothing near it.
function standing(v: Point = PL, setup: Setup = {}): GameState {
  return arena({ vermazer: v, ...setup });
}

describe("3 Presentation: A ghost's burst — drawGame draws the bursts running", () => {
  it("a burst in the view is drawn centred on its ghost's 2 x 2 cells", () => {
    const state = standing();
    for (const centre of [
      { x: 99, y: 99 },
      { x: 121, y: 111 },
      { x: 70, y: 85 },
    ]) {
      const { centres: drawn } = burstsDrawn(state, [{ ...centre, ms: 285 }]);
      expectCentres(drawn, [canvasPoint(PL, centre)]);
    }
  });

  it("the swell, too, is drawBurst centred on the ghost's cells", () => {
    const state = standing();
    const centre = { x: 99, y: 99 };
    for (const ms of [0, 60, 119]) {
      const without = drawGame(state, []);
      const withIt = drawGame(state, [{ ...centre, ms }]);
      const one = burst(ms, canvasPoint(PL, centre));
      expect(withIt.length - without.length, `at ${ms} ms`).toBe(one.length);
      let start = 0;
      while (
        start < without.length &&
        sameValue(withIt[start], without[start])
      ) {
        start++;
      }
      expect(
        sameOps(withIt.slice(start, start + one.length), one),
        `at ${ms} ms: the swell at the ghost's cells`,
      ).toBe(true);
      expect(
        sameOps(withIt.slice(start + one.length), without.slice(start)),
        `at ${ms} ms: everything else as without it`,
      ).toBe(true);
    }
  });

  it("across a maze edge: a burst centred on the edge is drawn where its ghost's cells are, given wrapped or not", () => {
    // The view's top-left cell is (284, 302), so the maze's corner (0, 0) is in the view.
    const v = { x: 2, y: 2 };
    const state = standing(v);
    for (const [given, centre] of [
      [
        { x: 0, y: 0 },
        { x: 0, y: 0 },
      ],
      [
        { x: 320, y: 320 },
        { x: 0, y: 0 },
      ],
      [
        { x: 320, y: 5 },
        { x: 0, y: 5 },
      ],
      [
        { x: 319, y: 319 },
        { x: 319, y: 319 },
      ],
      [
        { x: -1, y: 10 },
        { x: 319, y: 10 },
      ],
    ] as const) {
      const { centres: drawn } = burstsDrawn(state, [{ ...given, ms: 285 }]);
      expectCentres(drawn, [canvasPoint(v, centre)]);
    }
  });

  it("a burst centred just outside the view, on any side and across a maze edge, is drawn where it is, partly in the view", () => {
    // The view shows columns 62 to 141 and rows 80 to 123 around the Vermazer at PL.
    const state = standing();
    for (const centre of [
      { x: 61, y: 100 },
      { x: 142, y: 100 },
      { x: 100, y: 79 },
      { x: 100, y: 124 },
    ]) {
      const { centres: drawn } = burstsDrawn(state, [{ ...centre, ms: 285 }]);
      expectCentres(drawn, [canvasPoint(PL, centre)]);
    }
    // The Vermazer at (37, 100): the view's left column is 319, so column 318 is just left of it.
    const v = { x: 37, y: 100 };
    const { centres: drawn } = burstsDrawn(standing(v), [
      { x: 318, y: 100, ms: 285 },
    ]);
    expectCentres(drawn, [canvasPoint(v, { x: 318, y: 100 })]);
  });

  it("two bursts are both drawn", () => {
    const state = standing();
    const a = { x: 99, y: 99 };
    const b = { x: 120, y: 110 };
    const { centres: drawn } = burstsDrawn(state, [
      { ...a, ms: 200 },
      { ...b, ms: 200 },
    ]);
    expect(drawn.length).toBeGreaterThanOrEqual(2);
    expectCentres(drawn, [canvasPoint(PL, a), canvasPoint(PL, b)]);
  });

  it("a burst at 449 ms is still drawn; at 450 ms or later it draws nothing, and with no bursts drawGame draws as before", () => {
    const state = standing();
    const centre = { x: 99, y: 99 };
    const { centres: drawn } = burstsDrawn(state, [{ ...centre, ms: 449 }]);
    expectCentres(drawn, [canvasPoint(PL, centre)]);
    const without = drawGame(state);
    for (const ms of [450, 451, 600, 10_000]) {
      expect(
        sameOps(
          visible(drawGame(state, [{ ...centre, ms }])),
          visible(without),
        ),
        `at ${ms} ms`,
      ).toBe(true);
    }
    expect(sameOps(drawGame(state, []), without)).toBe(true);
  });

  it("bursts are drawn right after the explosions, before the Mazerats, ghosts, shots and the Vermazer", () => {
    // The Vermazer has just died, as it does when a ghost bursts, and is dissolving; around it a
    // nest, an explosion, a Mazerat, a ghost and a shot of each kind.
    const movers: Setup = {
      mazerats: [mazerat({ x: 90, y: 104 }, RIGHT)],
      ghosts: [ghost({ x: 110, y: 92 }, LEFT)],
      shots: [shot({ x: 108, y: 108 }, RIGHT)],
      mazeratShots: [shot({ x: 92, y: 96 }, UP)],
    };
    const base: Setup = {
      nests: [FAR_NEST, { x: 112, y: 104 }],
      respawn: 60,
    };
    const state = standing(PL, { ...base, ...movers });
    const still = standing(PL, base);
    const explosions = [{ x: 114, y: 106, ms: 100 }];
    const dissolve: view.VermazerEffect = {
      kind: "dissolve",
      starts: new Array<number>(64).fill(300),
      ms: 0,
    };
    // Everything drawn before the movers and the Vermazer: the walls, the nests and the
    // explosion. The Vermazer out of play without its dissolve draws nothing.
    const prefix = drawGame(still, [], explosions);
    const all = drawGame(state, [], explosions, dissolve);
    expect(
      all.length,
      "guard: the movers and the Vermazer draw",
    ).toBeGreaterThan(prefix.length);
    expect(
      sameOps(all.slice(0, prefix.length), prefix),
      "guard: the walls, nests and explosion come first",
    ).toBe(true);
    expect(
      prefix.some((op) => op.op === "stroke" && op.colour === "#f03c3c"),
      "guard: the explosion's ring is among them",
    ).toBe(true);
    for (const ms of [200, 285, 400]) {
      const { start, centres: drawn } = burstsDrawn(
        state,
        [{ x: 99, y: 99, ms }],
        explosions,
        dissolve,
      );
      expect(start, `at ${ms} ms: right after the explosion`).toBe(
        prefix.length,
      );
      expectCentres(drawn, [canvasPoint(PL, { x: 99, y: 99 })]);
    }
  });

  it("also when the game is won: the burst that removed the last enemy is drawn", () => {
    const won = step(
      aboutToBurst({ x: 98, y: 98 }, PL, { nests: [], lives: 1 }),
      NO_INPUT,
    );
    expect(won.cleared).toBe(true);
    const [centre] = view.ghostBursts([won]);
    const { centres: drawn } = burstsDrawn(won, [{ ...centre, ms: 285 }]);
    expectCentres(drawn, [canvasPoint(PL, { x: 99, y: 99 })]);
  });

  it("also when the game is over", () => {
    const over: GameState = {
      ...standing(PL, { lives: 0, respawn: 1 }),
      gameOver: true,
    };
    const { centres: drawn } = burstsDrawn(over, [{ x: 99, y: 99, ms: 285 }]);
    expectCentres(drawn, [canvasPoint(PL, { x: 99, y: 99 })]);
  });

  it("drawing changes nothing in the game or the bursts given", () => {
    const state = step(aboutToBurst({ x: 98, y: 98 }), NO_INPUT);
    const bursts = [{ x: 99, y: 99, ms: 100 }];
    const copies = structuredClone({ state, bursts });
    // Guard: the burst is drawn.
    expect(drawGame(state, bursts).length).toBe(
      drawGame(state, []).length + burst(100).length,
    );
    expect({ state, bursts }).toEqual(copies);
    expect(step(state, NO_INPUT)).toEqual(step(copies.state, NO_INPUT));
  });
});
