import { afterEach, describe, expect, it, vi } from "vitest";
import { createGrid, type Grid, type Point } from "../../src/core/grid";
import { createRng, nextFloat } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
} from "../../src/core/state";
import { normalColour, recordingContext } from "../recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as sprites from "../../src/render/sprites";
import * as view from "../../src/render/view";

// Spec 3 (Design principles 4-6; The Vermazer's dissolve and build-up), 2.2 and 9.1 WP 28: when
// the Vermazer dies it is drawn dissolving, and when it respawns it is drawn building up again,
// in 8 x 8 squares of 0.5 x 0.5 cells.
//
// The effects are drawn only, by plain functions in src/render/view.ts:
//
// - `dissolveTimes(random)` and `buildUpTimes(random)`: the 64 squares' start times in ms, a
//   random 0 to 400 ms each for the dissolve and 0 to 250 ms for the build-up, drawn from
//   `random`, a source like `Math.random` (numbers from 0 up to 1). The page passes a source
//   other than the game's PRNG and the generator for blinks and eyebrows (3, principle 5).
//   The squares are numbered row by row from the top-left of the Vermazer's 4 x 4 cells:
//   square k is in column k % 8 and row floor(k / 8).
// - `dissolveLook(starts, ms, shown?)` and `buildUpLook(starts, ms)`: how each of the 64 squares
//   looks `ms` after the effect began, given its start times: `{ scale, opacity }`, or
//   undefined when the square is not drawn. A dissolve's `shown`, when given, says which
//   squares were shown when it began (a death during a build-up, below); a square not shown
//   is never drawn. Without it every square was shown.
//   - Dissolve: for ms < s the square is whole, { 1, 1 }; for s <= ms < s + 200 both its scale
//     and opacity are 1 - (ms - s) / 200; from s + 200 on it is undefined.
//   - Build-up: for ms < s the square is undefined; for s <= ms < s + 150 both are
//     (ms - s) / 150, so at ms = s it is { 0, 0 }: started, though nothing of it shows yet;
//     from s + 150 on it is whole.
//   A death during a build-up starts a dissolve from the squares shown at that moment: the
//   page gives the dissolve `shown` = which squares `buildUpLook` gives a look for at that
//   moment (not undefined). A square the build-up had not yet started stays hidden, and one
//   still growing starts the dissolve whole.
// - `drawGame(ctx, state, alpha, looks, explosions, vermazer)`: as before
//   (tests/unit/looks.test.ts, tests/unit/nest-explosion.test.ts), with an optional sixth
//   argument, the Vermazer's effect running: `{ kind: "dissolve" | "buildUp", starts, ms,
//   shown? }`, its start times, its time in ms and, for a dissolve, `shown` as above.
//   - A dissolve is given while the Vermazer is out of play (`state.respawn > 0`, also when the
//     game is over or won). Each square shows the part of the Vermazer's sprite inside it, as
//     `drawVermazer(ctx, state.aim, { blinking: false, brows: false })` draws it over the
//     Vermazer's 4 x 4 cells at its drawn position, scaled about the square's own centre by
//     its scale and drawn with its opacity: eyes open and the pupils as they were when it died,
//     whatever its looks say. From 600 ms on, nothing is drawn; without a dissolve, nothing is
//     drawn while out of play (as before).
//   - A build-up is given while the Vermazer is in play. Before 400 ms its squares show the
//     sprite as `drawVermazer(ctx, state.aim, { blinking, brows: false })` draws it, blinking as
//     its looks say, without the eyebrows; from 400 ms on the Vermazer is drawn whole, with its
//     eyebrows when its looks show them, as without a build-up.
//   - Either is drawn in the Vermazer's place in the drawing order: last, after the walls, the
//     nests, the explosions, the Mazerats, the ghosts and the shots, which are drawn as without
//     it. Without the sixth argument drawGame draws what it drew before: a Vermazer in play
//     whole, as at a new game's start.
//
// How it is checked: a recording context (below) keeps every fill with its region in canvas
// pixels, its colour, its opacity (the global alpha times the colour's own alpha) and the clip
// regions it was drawn under; the picture is then sampled at points well inside the squares:
// what is seen at a point is the colour and opacity of the last fill that covers it. The
// squares must be drawn with paths, clips and transforms (`rect`, `roundRect`, `moveTo`,
// `lineTo`, `arc`, `fill`, `clip`, `translate`, `scale`, ...), as the sprites are, not with
// images. Flat colours only: no gradient, pattern, shadow or filter.

const CELL = 16;
const CLOSE = 1e-6;

// --- A recording context that keeps regions and clips --------------------------------------

interface Matrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface BBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

type Region =
  /** A rectangle, possibly rounded, in its own coordinates, with the inverse of the transform
   * it was drawn under. */
  | {
      readonly kind: "box";
      readonly inv: Matrix | undefined;
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly r: number;
      readonly bbox: BBox;
    }
  /** A full circle, likewise. */
  | {
      readonly kind: "disc";
      readonly inv: Matrix | undefined;
      readonly x: number;
      readonly y: number;
      readonly r: number;
      readonly bbox: BBox;
    }
  /** A polygon in canvas pixels. */
  | { readonly kind: "poly"; readonly points: Point[]; readonly bbox: BBox }
  /** Anything else: a part of a circle or a curve. */
  | { readonly kind: "curve" };

interface Op {
  readonly op: "fill" | "stroke";
  readonly colour: string;
  /** The global alpha times the colour's alpha. */
  readonly alpha: number;
  /** No gradient, pattern, shadow or filter. */
  readonly flat: boolean;
  readonly subs: readonly Region[];
  /** The clips it was drawn under, each the union of its regions. */
  readonly clips: readonly (readonly Region[])[];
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
  return 0;
}

function inverse(m: Matrix): Matrix | undefined {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) return undefined;
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

function apply(m: Matrix, x: number, y: number): Point {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

function bboxOf(points: readonly Point[]): BBox {
  return {
    x0: Math.min(...points.map((p) => p.x)),
    y0: Math.min(...points.map((p) => p.y)),
    x1: Math.max(...points.map((p) => p.x)),
    y1: Math.max(...points.map((p) => p.y)),
  };
}

// Everything `draw` fills and strokes, in order.
function record(draw: (ctx: CanvasRenderingContext2D) => void): Op[] {
  const base = recordingContext().ctx;
  const ops: Op[] = [];
  let path: Region[] = [];
  let clips: (readonly Region[])[] = [];
  const clipStack: (readonly Region[])[][] = [];
  const matrix = (): Matrix => {
    const { a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 } = base.getTransform();
    return { a, b, c, d, e, f };
  };
  const box = (x: number, y: number, w: number, h: number, r: number) => {
    const m = matrix();
    const x0 = Math.min(x, x + w);
    const y0 = Math.min(y, y + h);
    const region: Region = {
      kind: "box",
      inv: inverse(m),
      x: x0,
      y: y0,
      w: Math.abs(w),
      h: Math.abs(h),
      r: Math.max(0, r),
      bbox: bboxOf([
        apply(m, x, y),
        apply(m, x + w, y),
        apply(m, x + w, y + h),
        apply(m, x, y + h),
      ]),
    };
    return region;
  };
  const arc = (x: number, y: number, r: number, a0: number, a1: number) => {
    if (Math.abs(a1 - a0) < 2 * Math.PI - 1e-9) {
      path.push({ kind: "curve" });
      return;
    }
    const m = matrix();
    const centre = apply(m, x, y);
    const rx = Math.hypot(m.a, m.c) * r;
    const ry = Math.hypot(m.b, m.d) * r;
    // A full circle after a moveTo to its centre or its start replaces that point.
    const last = path.at(-1);
    if (last?.kind === "poly" && last.points.length === 1) path.pop();
    path.push({
      kind: "disc",
      inv: inverse(m),
      x,
      y,
      r: Math.abs(r),
      bbox: {
        x0: centre.x - rx,
        y0: centre.y - ry,
        x1: centre.x + rx,
        y1: centre.y + ry,
      },
    });
  };
  const op = (kind: "fill" | "stroke", subs: readonly Region[]): void => {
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
      flat:
        style.colour !== "not a colour" &&
        (!shadow || parseColour(base.shadowColor).alpha === 0) &&
        (base.filter === "none" || base.filter === ""),
      subs: [...subs],
      clips: [...clips],
    });
  };
  const methods: Record<string, unknown> = {
    save() {
      base.save();
      clipStack.push([...clips]);
    },
    restore() {
      base.restore();
      clips = clipStack.pop() ?? [];
    },
    beginPath() {
      path = [];
    },
    moveTo(x: number, y: number) {
      const p = apply(matrix(), x, y);
      path.push({ kind: "poly", points: [p], bbox: bboxOf([p]) });
    },
    lineTo(x: number, y: number) {
      const p = apply(matrix(), x, y);
      const last = path.at(-1);
      if (last?.kind === "poly") {
        const points = [...last.points, p];
        path[path.length - 1] = { kind: "poly", points, bbox: bboxOf(points) };
      } else {
        path.push({ kind: "poly", points: [p], bbox: bboxOf([p]) });
      }
    },
    closePath() {
      // The sub-path is closed; a fill closes it anyway.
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
      clips = [...clips, [...path]];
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

// --- Sampling a picture ---------------------------------------------------------------------

function inBBox(b: BBox, p: Point): boolean {
  return (
    p.x >= b.x0 - CLOSE &&
    p.x <= b.x1 + CLOSE &&
    p.y >= b.y0 - CLOSE &&
    p.y <= b.y1 + CLOSE
  );
}

function contains(region: Region, p: Point): boolean {
  if (region.kind === "curve") return false;
  if (!inBBox(region.bbox, p)) return false;
  if (region.kind === "poly") {
    // Non-zero winding.
    const pts = region.points;
    if (pts.length < 3) return false;
    let winding = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const side = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
      if (a.y <= p.y) {
        if (b.y > p.y && side > 0) winding++;
      } else if (b.y <= p.y && side < 0) {
        winding--;
      }
    }
    return winding !== 0;
  }
  if (region.inv === undefined) return false;
  const q = apply(region.inv, p.x, p.y);
  if (region.kind === "disc") {
    return Math.hypot(q.x - region.x, q.y - region.y) <= region.r;
  }
  const { x, y, w, h } = region;
  if (q.x < x || q.x > x + w || q.y < y || q.y > y + h) return false;
  const r = Math.min(region.r, w / 2, h / 2);
  if (r <= 0) return true;
  const cx = Math.min(Math.max(q.x, x + r), x + w - r);
  const cy = Math.min(Math.max(q.y, y + r), y + h - r);
  return Math.hypot(q.x - cx, q.y - cy) <= r;
}

interface Seen {
  readonly colour: string;
  readonly alpha: number;
}

const FLOOR = "#0b0e17";

// What is seen at `p`: the colour and opacity of the last visible fill that covers it, inside
// all its clips; undefined where nothing but the floor is.
function seenAt(ops: readonly Op[], p: Point): Seen | undefined {
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    if (op.op !== "fill" || !(op.alpha > 1e-9)) continue;
    if (!op.subs.some((s) => contains(s, p))) continue;
    if (!op.clips.every((clip) => clip.some((s) => contains(s, p)))) continue;
    if (op.colour === FLOOR) return undefined;
    return { colour: op.colour, alpha: op.alpha };
  }
  return undefined;
}

const SKIP = "skip";
type Want = Seen | undefined | typeof SKIP;

// Checks the picture `ops` against `want` at each of `points`.
function expectPicture(
  ops: readonly Op[],
  want: (p: Point) => Want,
  points: readonly Point[],
  what: string,
): void {
  const wrong: string[] = [];
  let compared = 0;
  for (const p of points) {
    const w = want(p);
    if (w === SKIP) continue;
    compared++;
    const got = seenAt(ops, p);
    const same =
      w === undefined
        ? got === undefined
        : got !== undefined &&
          got.colour === w.colour &&
          Math.abs(got.alpha - w.alpha) <= CLOSE;
    if (!same && wrong.length < 8) {
      const show = (s: Seen | undefined) =>
        s === undefined ? "nothing" : `${s.colour} at ${s.alpha}`;
      wrong.push(
        `(${p.x.toFixed(2)}, ${p.y.toFixed(2)}): ${show(got)}, want ${show(w)}`,
      );
    }
  }
  expect(compared, `${what}: points compared`).toBeGreaterThan(0);
  expect(wrong, what).toEqual([]);
}

// --- The Vermazer's place and its squares ---------------------------------------------------

// Spec 3: the view's Vermazer footprint, in canvas pixels: the view cell (38, 20), below the HUD
// row. The view follows the Vermazer's drawn position, so it is always drawn here.
const O: Point = { x: 38 * CELL, y: 21 * CELL };
const SIDE = 4 * CELL;
const SQUARE = CELL / 2;

// Points well inside each square, as offsets from its centre, and the square's centre.
const OFFSETS = [-3.41, -1.87, -0.23, 1.39, 3.07];

function squareCentre(k: number): Point {
  return {
    x: O.x + (k % 8) * SQUARE + SQUARE / 2,
    y: O.y + Math.floor(k / 8) * SQUARE + SQUARE / 2,
  };
}

const INSIDE: Point[] = Array.from({ length: 64 }, (_, k) => k).flatMap((k) => {
  const c = squareCentre(k);
  return OFFSETS.flatMap((dx) =>
    OFFSETS.map((dy) => ({ x: c.x + dx, y: c.y + dy })),
  );
});

// Points around the footprint: the band above it where the eyebrows are (3: they reach up to
// y -20 of the sprite's 134, about 9.6 pixels) and a few pixels to the left, right and below.
const AROUND: Point[] = [
  ...Array.from({ length: 34 }, (_, i) => O.x - 2.63 + 2.1 * i).flatMap((x) =>
    [-8.71, -6.93, -5.17, -3.39, -1.61].map((dy) => ({ x, y: O.y + dy })),
  ),
  ...Array.from({ length: 20 }, (_, i) => O.y + 0.37 + 3.3 * i).flatMap((y) => [
    { x: O.x - 2.61, y },
    { x: O.x - 1.13, y },
    { x: O.x + SIDE + 1.17, y },
    { x: O.x + SIDE + 2.71, y },
  ]),
  ...Array.from({ length: 20 }, (_, i) => O.x + 0.43 + 3.2 * i).flatMap((x) => [
    { x, y: O.y + SIDE + 1.21 },
    { x, y: O.y + SIDE + 2.67 },
  ]),
];

const ALL_POINTS = [...INSIDE, ...AROUND];

type Aim = Point;
type Look = { blinking: boolean; brows: boolean };

// The Vermazer's sprite over its footprint at O, as drawVermazer draws it.
function sprite(aim: Aim, look: Look): Op[] {
  return record((ctx) => {
    ctx.translate(O.x, O.y);
    sprites.drawVermazer(ctx, aim, look);
  });
}

// The Vermazer whole: what the sprite shows at each point, and nothing elsewhere.
function whole(aim: Aim, look: Look): (p: Point) => Want {
  const ops = sprite(aim, look);
  return (p) => seenAt(ops, p);
}

type SquareLook = { readonly scale: number; readonly opacity: number };

// The squares of the sprite `aim`, `look` (no eyebrows), each with its look, as 3 gives them:
// each shows the part of the sprite inside it, scaled about its own centre and with its
// opacity; nothing outside the footprint.
function squaresOf(
  aim: Aim,
  look: Look,
  squares: readonly (SquareLook | undefined)[],
): (p: Point) => Want {
  const ops = sprite(aim, { ...look, brows: false });
  return (p) => {
    const lx = p.x - O.x;
    const ly = p.y - O.y;
    if (lx <= 0 || ly <= 0 || lx >= SIDE || ly >= SIDE) return undefined;
    const k = Math.floor(ly / SQUARE) * 8 + Math.floor(lx / SQUARE);
    const sq = squares[k];
    if (sq === undefined || sq.scale <= 0 || sq.opacity <= 0) return undefined;
    const c = squareCentre(k);
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    const half = (SQUARE / 2) * sq.scale;
    // Too near the edge of the shrunken square to tell.
    if (
      Math.abs(Math.abs(dx) - half) < 1e-6 ||
      Math.abs(Math.abs(dy) - half) < 1e-6
    ) {
      return SKIP;
    }
    if (Math.abs(dx) > half || Math.abs(dy) > half) return undefined;
    const seen = seenAt(ops, {
      x: c.x + dx / sq.scale,
      y: c.y + dy / sq.scale,
    });
    return seen && { colour: seen.colour, alpha: seen.alpha * sq.opacity };
  };
}

// --- The looks 3 gives, worked out here from the spec --------------------------------------

function dissolveSquare(s: number, ms: number): SquareLook | undefined {
  if (ms < s) return { scale: 1, opacity: 1 };
  if (ms < s + 200) {
    const v = 1 - (ms - s) / 200;
    return { scale: v, opacity: v };
  }
  return undefined;
}

function buildUpSquare(s: number, ms: number): SquareLook | undefined {
  if (ms < s) return undefined;
  if (ms < s + 150) {
    const v = (ms - s) / 150;
    return { scale: v, opacity: v };
  }
  return { scale: 1, opacity: 1 };
}

// Start times chosen so that the times 3 names fall on squares' boundaries: the first ones by
// hand, the rest spread over the range.
const DISSOLVE_SPECIAL = [
  0, 100, 300, 400, 200, 50, 399, 1, 150, 250, 350, 0.5, 99.5, 299.5, 399.5,
  199.5, 99, 101, 301, 380,
];
const DISSOLVE_STARTS: number[] = Array.from(
  { length: 64 },
  (_, k) => DISSOLVE_SPECIAL[k] ?? ((k * 173) % 397) + 0.25,
);

const BUILD_SPECIAL = [
  0, 150, 250, 75, 100, 175, 249, 1, 125, 200, 0.5, 149.5, 249.5, 99.5, 50, 225,
  10, 240, 160, 30,
];
const BUILD_STARTS: number[] = Array.from(
  { length: 64 },
  (_, k) => BUILD_SPECIAL[k] ?? ((k * 97) % 247) + 0.5,
);

type Squares = readonly (SquareLook | undefined)[];

function dissolveLook(
  starts: readonly number[],
  ms: number,
  shown?: readonly boolean[],
): Squares {
  return shown === undefined
    ? view.dissolveLook(starts, ms)
    : view.dissolveLook(starts, ms, shown);
}

function buildUpLook(starts: readonly number[], ms: number): Squares {
  return view.buildUpLook(starts, ms);
}

function expectSquare(
  got: SquareLook | undefined,
  want: SquareLook | undefined,
  what: string,
): void {
  if (want === undefined) {
    expect(got, `${what}: not drawn`).toBeUndefined();
    return;
  }
  expect(got, `${what}: drawn`).toBeDefined();
  if (got === undefined) return;
  expect(
    Math.abs(got.scale - want.scale),
    `${what}: scale ${got.scale}, want ${want.scale}`,
  ).toBeLessThanOrEqual(CLOSE);
  expect(
    Math.abs(got.opacity - want.opacity),
    `${what}: opacity ${got.opacity}, want ${want.opacity}`,
  ).toBeLessThanOrEqual(CLOSE);
}

function expectSquares(got: Squares, want: Squares, what: string): void {
  expect(got, `${what}: 64 squares`).toHaveLength(64);
  want.forEach((w, k) => expectSquare(got[k], w, `${what}, square ${k}`));
}

// ===========================================================================================

describe("3 Presentation: The Vermazer's dissolve and build-up — start times", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // A uniform source of numbers from 0 up to 1, from a seed.
  function source(seed: number): () => number {
    let rng = createRng(seed);
    return () => {
      let v: number;
      [v, rng] = nextFloat(rng);
      return v;
    };
  }

  const times = (
    which: "dissolveTimes" | "buildUpTimes",
    random: () => number,
  ): readonly number[] =>
    which === "dissolveTimes"
      ? view.dissolveTimes(random)
      : view.buildUpTimes(random);

  for (const [which, most] of [
    ["dissolveTimes", 400],
    ["buildUpTimes", 250],
  ] as const) {
    it(`${which}: 64 start times, each a random 0 to ${most} ms, from the source given`, () => {
      const all: number[] = [];
      for (let seed = 1; seed <= 20; seed++) {
        const starts = times(which, source(seed));
        expect(starts, `seed ${seed}`).toHaveLength(64);
        for (const s of starts) {
          expect(Number.isFinite(s), `${s} is a number`).toBe(true);
          expect(s, `${s} is at least 0`).toBeGreaterThanOrEqual(0);
          expect(s, `${s} is at most ${most}`).toBeLessThanOrEqual(most);
        }
        all.push(...starts);
      }
      // Spread over the whole range, uniformly.
      expect(Math.min(...all)).toBeLessThan(most * 0.02);
      expect(Math.max(...all)).toBeGreaterThan(most * 0.98);
      const mean = all.reduce((a, b) => a + b, 0) / all.length;
      expect(Math.abs(mean - most / 2)).toBeLessThan(most * 0.05);
      // Each square has its own.
      expect(new Set(times(which, source(99))).size).toBeGreaterThan(40);
    });

    it(`${which}: follow the source: 0 gives 0, 0.5 gives about ${most / 2} and nearly 1 gives nearly ${most}`, () => {
      for (const [value, low, high] of [
        [0, 0, 1],
        [0.5, most / 2 - 1, most / 2 + 1],
        [0.999999, most - 1, most],
      ] as const) {
        const starts = times(which, () => value);
        expect(starts).toHaveLength(64);
        for (const s of starts) {
          expect(s, `from ${value}`).toBeGreaterThanOrEqual(low);
          expect(s, `from ${value}`).toBeLessThanOrEqual(high);
        }
      }
      // The same numbers give the same times; different ones, different times.
      expect(times(which, source(5))).toEqual(times(which, source(5)));
      expect(times(which, source(5))).not.toEqual(times(which, source(6)));
    });

    it(`${which}: draws only from the source given, not from Math.random, the game's PRNG or the looks`, () => {
      const random = vi.spyOn(Math, "random");
      const game = createGame(3, "A1");
      const looks = sprites.startLooks(3);
      const copies = structuredClone({ game, looks });
      let calls = 0;
      const own = source(11);
      const starts = times(which, () => {
        calls++;
        return own();
      });
      expect(starts).toHaveLength(64);
      expect(calls, "the source given is drawn from").toBeGreaterThan(0);
      expect(random.mock.calls.length, "Math.random is not called").toBe(0);
      expect({ game, looks }).toEqual(copies);
    });
  }
});

describe("3 Presentation: The Vermazer's dissolve — each square at 0, 100, 300, 400, 599 and 600 ms", () => {
  it("at the times 3 names, every square is as the formulas give: whole before s, shrinking and fading from s to s + 200, then gone", () => {
    for (const ms of [0, 100, 300, 400, 599, 600]) {
      expectSquares(
        dissolveLook(DISSOLVE_STARTS, ms),
        DISSOLVE_STARTS.map((s) => dissolveSquare(s, ms)),
        `dissolve at ${ms} ms`,
      );
    }
  });

  it("worked out by hand: squares starting at 0, 100, 200, 300, 400 and 399 ms", () => {
    // Squares 0 to 6 start at 0, 100, 300, 400, 200, 50 and 399 ms.
    const at = (ms: number) => dissolveLook(DISSOLVE_STARTS, ms);
    const one = { scale: 1, opacity: 1 };
    // At 0 ms every square is whole, also the one starting at 0.
    for (let k = 0; k < 64; k++) expectSquare(at(0)[k], one, `0 ms, ${k}`);
    // At 100 ms: s = 0 is half way; s = 100 just starts, whole; s = 50 a quarter way.
    expectSquare(at(100)[0], { scale: 0.5, opacity: 0.5 }, "100 ms, s 0");
    expectSquare(at(100)[1], one, "100 ms, s 100");
    expectSquare(at(100)[5], { scale: 0.75, opacity: 0.75 }, "100 ms, s 50");
    expectSquare(at(100)[2], one, "100 ms, s 300");
    // At 300 ms: s = 100 has just gone; s = 200 is half way; s = 300 just starts.
    expectSquare(at(300)[1], undefined, "300 ms, s 100");
    expectSquare(at(300)[4], { scale: 0.5, opacity: 0.5 }, "300 ms, s 200");
    expectSquare(at(300)[2], one, "300 ms, s 300");
    // At 400 ms: s = 200 has gone; s = 300 is half way; s = 400 just starts.
    expectSquare(at(400)[4], undefined, "400 ms, s 200");
    expectSquare(at(400)[2], { scale: 0.5, opacity: 0.5 }, "400 ms, s 300");
    expectSquare(at(400)[3], one, "400 ms, s 400");
    // At 599 ms only the squares starting after 399 ms are left, nearly gone.
    expectSquare(at(599)[3], { scale: 0.005, opacity: 0.005 }, "599 ms, s 400");
    expectSquare(at(599)[6], undefined, "599 ms, s 399");
    expectSquare(at(599)[2], undefined, "599 ms, s 300");
    // At 600 ms nothing is left.
    for (let k = 0; k < 64; k++)
      expectSquare(at(600)[k], undefined, `600 ms, ${k}`);
  });

  it("each square's boundaries: whole just before s and at s, half at s + 100, nearly gone just before s + 200, gone at s + 200", () => {
    DISSOLVE_STARTS.forEach((s, k) => {
      const look = (ms: number) => dissolveLook(DISSOLVE_STARTS, ms)[k];
      const what = `square ${k}, s ${s}`;
      if (s > 0) expectSquare(look(s - 0.001), { scale: 1, opacity: 1 }, what);
      expectSquare(look(s), { scale: 1, opacity: 1 }, `${what}, at s`);
      expectSquare(
        look(s + 100),
        { scale: 0.5, opacity: 0.5 },
        `${what}, s + 100`,
      );
      expectSquare(
        look(s + 199.99),
        { scale: 0.00005, opacity: 0.00005 },
        `${what}, s + 199.99`,
      );
      expectSquare(look(s + 200), undefined, `${what}, at s + 200`);
      expectSquare(look(s + 1000), undefined, `${what}, s + 1000`);
    });
  });

  it("nothing is drawn from 600 ms on, whatever the start times", () => {
    const latest = Array.from({ length: 64 }, () => 400);
    for (const ms of [600, 600.5, 1000, 60_000]) {
      for (const starts of [DISSOLVE_STARTS, latest]) {
        expect(dissolveLook(starts, ms).every((s) => s === undefined)).toBe(
          true,
        );
      }
    }
    expectSquare(
      dissolveLook(latest, 599.9)[0],
      { scale: 0.0005, opacity: 0.0005 },
      "599.9 ms",
    );
  });

  it("depends only on its arguments and changes none of them", () => {
    const starts = [...DISSOLVE_STARTS];
    const first = dissolveLook(starts, 260);
    for (const ms of [0, 590, 100, 700]) dissolveLook(starts, ms);
    expect(dissolveLook(starts, 260)).toEqual(first);
    expect(starts).toEqual(DISSOLVE_STARTS);
  });
});

describe("3 Presentation: The Vermazer's build-up — each square at 0, 150, 250, 399 and 400 ms", () => {
  it("at the times 3 names, every square is as the formulas give: hidden before s, growing and appearing from s to s + 150, then whole", () => {
    for (const ms of [0, 150, 250, 399, 400]) {
      expectSquares(
        buildUpLook(BUILD_STARTS, ms),
        BUILD_STARTS.map((s) => buildUpSquare(s, ms)),
        `build-up at ${ms} ms`,
      );
    }
  });

  it("worked out by hand: squares starting at 0, 75, 100, 150, 175, 249 and 250 ms", () => {
    // Squares 0 to 6 start at 0, 150, 250, 75, 100, 175 and 249 ms.
    const at = (ms: number) => buildUpLook(BUILD_STARTS, ms);
    const one = { scale: 1, opacity: 1 };
    const zero = { scale: 0, opacity: 0 };
    // At 0 ms only the square starting at 0 has started, at scale and opacity 0.
    expectSquare(at(0)[0], zero, "0 ms, s 0");
    for (const k of [1, 2, 3, 4, 5, 6])
      expectSquare(at(0)[k], undefined, `0 ms, ${k}`);
    // At 150 ms: s = 0 is whole; s = 75 half grown; s = 150 just starts; s = 175 not yet.
    expectSquare(at(150)[0], one, "150 ms, s 0");
    expectSquare(at(150)[3], { scale: 0.5, opacity: 0.5 }, "150 ms, s 75");
    expectSquare(at(150)[1], zero, "150 ms, s 150");
    expectSquare(at(150)[5], undefined, "150 ms, s 175");
    // At 250 ms: s = 100 is whole; s = 175 half grown; s = 250 just starts; s = 249 has 1 ms.
    expectSquare(at(250)[4], one, "250 ms, s 100");
    expectSquare(at(250)[5], { scale: 0.5, opacity: 0.5 }, "250 ms, s 175");
    expectSquare(at(250)[2], zero, "250 ms, s 250");
    expectSquare(
      at(250)[6],
      { scale: 1 / 150, opacity: 1 / 150 },
      "250 ms, s 249",
    );
    // At 399 ms: s = 250 is nearly whole; s = 249 is whole.
    expectSquare(
      at(399)[2],
      { scale: 149 / 150, opacity: 149 / 150 },
      "399 ms, s 250",
    );
    expectSquare(at(399)[6], one, "399 ms, s 249");
    // At 400 ms every square is whole.
    for (let k = 0; k < 64; k++) expectSquare(at(400)[k], one, `400 ms, ${k}`);
  });

  it("each square's boundaries: hidden just before s, started at s, half at s + 75, whole at s + 150", () => {
    BUILD_STARTS.forEach((s, k) => {
      const look = (ms: number) => buildUpLook(BUILD_STARTS, ms)[k];
      const what = `square ${k}, s ${s}`;
      if (s > 0)
        expectSquare(look(s - 0.001), undefined, `${what}, just before s`);
      expectSquare(look(s), { scale: 0, opacity: 0 }, `${what}, at s`);
      expectSquare(
        look(s + 75),
        { scale: 0.5, opacity: 0.5 },
        `${what}, s + 75`,
      );
      expectSquare(
        look(s + 149.99),
        { scale: 149.99 / 150, opacity: 149.99 / 150 },
        `${what}, s + 149.99`,
      );
      expectSquare(
        look(s + 150),
        { scale: 1, opacity: 1 },
        `${what}, at s + 150`,
      );
      expectSquare(
        look(s + 1000),
        { scale: 1, opacity: 1 },
        `${what}, s + 1000`,
      );
    });
  });

  it("every square is whole from 400 ms on, whatever the start times", () => {
    const latest = Array.from({ length: 64 }, () => 250);
    for (const ms of [400, 401, 1000, 60_000]) {
      for (const starts of [BUILD_STARTS, latest]) {
        for (const sq of buildUpLook(starts, ms)) {
          expectSquare(sq, { scale: 1, opacity: 1 }, `${ms} ms`);
        }
      }
    }
  });

  it("depends only on its arguments and changes none of them", () => {
    const starts = [...BUILD_STARTS];
    const first = buildUpLook(starts, 180);
    for (const ms of [0, 390, 100, 700]) buildUpLook(starts, ms);
    expect(buildUpLook(starts, 180)).toEqual(first);
    expect(starts).toEqual(BUILD_STARTS);
  });
});

describe("3 Presentation: The Vermazer's dissolve and build-up — a death during a build-up", () => {
  // The build-up 100 ms in, when the Vermazer dies: the squares starting after 100 ms have not
  // started, those starting at 100 ms or before have.
  const AT_DEATH = 100;
  const shownAtDeath = (): boolean[] =>
    buildUpLook(BUILD_STARTS, AT_DEATH).map((s) => s !== undefined);

  it("the squares shown at that moment are those the build-up had started, including one starting just then", () => {
    const shown = shownAtDeath();
    expect(shown).toEqual(BUILD_STARTS.map((s) => s <= AT_DEATH));
    // Square 4 starts at 100 ms: at scale 0, but started.
    expect(shown[4]).toBe(true);
    expect(shown.filter(Boolean).length).toBeGreaterThan(5);
    expect(shown.filter((s) => !s).length).toBeGreaterThan(5);
  });

  it("a square the build-up had not yet started stays hidden through the dissolve; a square still growing starts the dissolve whole", () => {
    const shown = shownAtDeath();
    for (const ms of [0, 50, 100, 300, 400, 599, 600]) {
      expectSquares(
        dissolveLook(DISSOLVE_STARTS, ms, shown),
        DISSOLVE_STARTS.map((s, k) =>
          shown[k] ? dissolveSquare(s, ms) : undefined,
        ),
        `dissolve at ${ms} ms after a death 100 ms into a build-up`,
      );
    }
    // Square 3 starts the build-up at 75 ms and is a sixth grown at the death; it starts the
    // dissolve whole (its dissolve starts at 400 ms).
    expectSquare(
      buildUpLook(BUILD_STARTS, AT_DEATH)[3],
      { scale: 1 / 6, opacity: 1 / 6 },
      "growing",
    );
    expectSquare(
      dissolveLook(DISSOLVE_STARTS, 0, shown)[3],
      { scale: 1, opacity: 1 },
      "whole",
    );
    // Square 1 starts the build-up at 150 ms: hidden at the death, and so all through.
    expect(shown[1]).toBe(false);
    for (const ms of [0, 10, 99, 200]) {
      expect(
        dissolveLook(DISSOLVE_STARTS, ms, shown)[1],
        `${ms} ms`,
      ).toBeUndefined();
    }
  });

  it("with every square shown, it is the dissolve without `shown`", () => {
    const all = Array.from({ length: 64 }, () => true);
    for (const ms of [0, 100, 300, 599]) {
      expect(dissolveLook(DISSOLVE_STARTS, ms, all)).toEqual(
        dissolveLook(DISSOLVE_STARTS, ms),
      );
    }
  });

  it("drawGame draws only the squares shown, whole at 0 ms", () => {
    const shown = shownAtDeath();
    const state = dead();
    const ops = drawGame(state, PLAIN, {
      kind: "dissolve",
      starts: DISSOLVE_STARTS,
      ms: 0,
      shown,
    });
    expectPicture(
      ops,
      squaresOf(
        state.aim,
        { blinking: false, brows: false },
        DISSOLVE_STARTS.map((s, k) =>
          shown[k] ? dissolveSquare(s, 0) : undefined,
        ),
      ),
      ALL_POINTS,
      "a dissolve begun 100 ms into a build-up, at 0 ms",
    );
  });
});

// ===========================================================================================
// drawGame.

type Nest = GameState["nests"][number];
type Effect = {
  readonly kind: "dissolve" | "buildUp";
  readonly starts: readonly number[];
  readonly ms: number;
  readonly shown?: readonly boolean[];
};

const NEVER = Number.MAX_SAFE_INTEGER;
const SIZE = 320;
const field: Grid = createGrid(SIZE, SIZE, () => "open");

function nest(x: number, y: number, hits = 0): Nest {
  return { x, y, hits, wait: NEVER };
}

// Two nests far from the view, so the level goes on.
const FAR_NESTS = [nest(280, 280), nest(280, 200)];

// A game at F1 (no maze guide, no deadly walls) on an open 320 x 320 field, with the Vermazer
// at (100, 100), its eyes turned up-right by its last shot, and nothing else in the view.
function inPlay(over: Partial<GameState> = {}): GameState {
  const game = createGame(1, "F1");
  return {
    ...game,
    maze: field,
    vermazer: { ...game.vermazer, x: 100, y: 100, wait: 0 },
    aim: { x: 1, y: -1 },
    nests: FAR_NESTS,
    mazerats: [],
    ghosts: [],
    shots: [],
    mazeratShots: [],
    ...over,
  };
}

// The same, the Vermazer out of play since it died.
function dead(over: Partial<GameState> = {}): GameState {
  return inPlay({ lives: 2, respawn: 100, ...over });
}

type Looks = ReturnType<typeof sprites.startLooks>;

// Looks that show nothing: eyes open, no eyebrows.
const PLAIN: Looks = sprites.startLooks(1);
// Looks with the Vermazer blinking and its eyebrows shown.
const BLINK_BROWS: Looks = {
  ...sprites.startLooks(1),
  tick: 50,
  blinkFrom: 48,
  browsFrom: 40,
  browsUntil: 76,
};
// Looks with the eyebrows shown and the eyes open.
const BROWS: Looks = { ...BLINK_BROWS, blinkFrom: 300 };

function drawGame(
  state: GameState,
  looks: Looks,
  effect?: Effect,
  alpha = 0,
  explosions: readonly { x: number; y: number; ms: number }[] = [],
): Op[] {
  return record((ctx) => {
    if (effect === undefined) {
      view.drawGame(ctx, state, alpha, looks, explosions);
    } else {
      view.drawGame(ctx, state, alpha, looks, explosions, effect);
    }
  });
}

describe("3 Presentation: The Vermazer's dissolve — drawn by drawGame", () => {
  it("at 0, 100, 300, 400 and 599 ms: the squares of the Vermazer with eyes open and its pupils as it died, no eyebrows, at its place in the view", () => {
    // The looks used here are what they say.
    expect(sprites.vermazerLook(PLAIN)).toEqual({
      blinking: false,
      brows: false,
    });
    expect(sprites.vermazerLook(BLINK_BROWS)).toEqual({
      blinking: true,
      brows: true,
    });
    expect(sprites.vermazerLook(BROWS)).toEqual({
      blinking: false,
      brows: true,
    });
    const state = dead();
    for (const looks of [PLAIN, BLINK_BROWS]) {
      for (const ms of [0, 100, 300, 400, 599]) {
        const ops = drawGame(state, looks, {
          kind: "dissolve",
          starts: DISSOLVE_STARTS,
          ms,
        });
        expectPicture(
          ops,
          squaresOf(
            state.aim,
            { blinking: false, brows: false },
            DISSOLVE_STARTS.map((s) => dissolveSquare(s, ms)),
          ),
          ALL_POINTS,
          `dissolve at ${ms} ms, looks ${looks === PLAIN ? "plain" : "blinking with eyebrows"}`,
        );
      }
    }
  });

  it("with the pupils of any last shot: left, down-left, down and before the first shot", () => {
    for (const aim of [
      { x: -1, y: 0 },
      { x: -1, y: 1 },
      { x: 0, y: 1 },
      { x: 0, y: 0 },
    ]) {
      const state = dead({ aim });
      const ops = drawGame(state, PLAIN, {
        kind: "dissolve",
        starts: DISSOLVE_STARTS,
        ms: 120,
      });
      expectPicture(
        ops,
        squaresOf(
          aim,
          { blinking: false, brows: false },
          DISSOLVE_STARTS.map((s) => dissolveSquare(s, 120)),
        ),
        ALL_POINTS,
        `dissolve at 120 ms, aim (${aim.x}, ${aim.y})`,
      );
    }
  });

  it("nothing of the Vermazer is drawn from 600 ms on, nor while out of play with no dissolve", () => {
    const state = dead();
    const nothing = () => undefined;
    // While it runs, something is drawn.
    const running = drawGame(state, PLAIN, {
      kind: "dissolve",
      starts: DISSOLVE_STARTS,
      ms: 10,
    });
    expect(INSIDE.some((p) => seenAt(running, p) !== undefined)).toBe(true);
    for (const ms of [600, 601, 2000]) {
      const ops = drawGame(state, BLINK_BROWS, {
        kind: "dissolve",
        starts: DISSOLVE_STARTS,
        ms,
      });
      expectPicture(ops, nothing, ALL_POINTS, `dissolve at ${ms} ms`);
    }
    expectPicture(
      drawGame(state, BLINK_BROWS),
      nothing,
      ALL_POINTS,
      "no dissolve",
    );
  });

  it("at the Vermazer's drawn position while it is still sliding to where it died", () => {
    // It died on a step from (98, 101) to (100, 100) that slides over 4 ticks, one tick ago:
    // half a tick later it is drawn at (98.75, 100.625), and the view, which follows it,
    // keeps its footprint at the view's middle.
    const state = dead({
      respawn: 119,
      motion: {
        ...inPlay().motion,
        vermazer: { from: { x: 98, y: 101 }, ticks: 4, age: 1 },
      },
    });
    expect(view.drawnPositions(state, 0.5).vermazer).toEqual({
      x: 98.75,
      y: 100.625,
    });
    const ops = drawGame(
      state,
      PLAIN,
      { kind: "dissolve", starts: DISSOLVE_STARTS, ms: 150 },
      0.5,
    );
    expectPicture(
      ops,
      squaresOf(
        state.aim,
        { blinking: false, brows: false },
        DISSOLVE_STARTS.map((s) => dissolveSquare(s, 150)),
      ),
      ALL_POINTS,
      "dissolve while sliding",
    );
  });

  it("also when the game is over and when it is won", () => {
    for (const [what, state] of [
      ["over", dead({ lives: 0, respawn: 1, gameOver: true })],
      ["won", dead({ nests: [], cleared: true })],
    ] as const) {
      const ops = drawGame(state, PLAIN, {
        kind: "dissolve",
        starts: DISSOLVE_STARTS,
        ms: 300,
      });
      expectPicture(
        ops,
        squaresOf(
          state.aim,
          { blinking: false, brows: false },
          DISSOLVE_STARTS.map((s) => dissolveSquare(s, 300)),
        ),
        ALL_POINTS,
        `dissolve at 300 ms, game ${what}`,
      );
    }
  });
});

describe("3 Presentation: The Vermazer's build-up — drawn by drawGame", () => {
  it("at 0, 150, 250 and 399 ms: the squares of the Vermazer as its looks say, with its pupils, without eyebrows", () => {
    for (const [looks, blinking] of [
      [PLAIN, false],
      [BROWS, false],
      [BLINK_BROWS, true],
    ] as const) {
      for (const ms of [0, 150, 250, 399]) {
        const state = inPlay();
        const ops = drawGame(state, looks, {
          kind: "buildUp",
          starts: BUILD_STARTS,
          ms,
        });
        expectPicture(
          ops,
          squaresOf(
            state.aim,
            { blinking, brows: false },
            BUILD_STARTS.map((s) => buildUpSquare(s, ms)),
          ),
          ALL_POINTS,
          `build-up at ${ms} ms, ${blinking ? "blinking" : "eyes open"}, looks with${looks === PLAIN ? "out" : ""} eyebrows`,
        );
      }
    }
  });

  it("the pupils turn with the Vermazer's shots: the build-up shows the pupils of its last shot", () => {
    for (const aim of [
      { x: 1, y: 0 },
      { x: -1, y: -1 },
      { x: 0, y: -1 },
    ]) {
      const state = inPlay({ aim });
      const ops = drawGame(state, PLAIN, {
        kind: "buildUp",
        starts: BUILD_STARTS,
        ms: 200,
      });
      expectPicture(
        ops,
        squaresOf(
          aim,
          { blinking: false, brows: false },
          BUILD_STARTS.map((s) => buildUpSquare(s, 200)),
        ),
        ALL_POINTS,
        `build-up at 200 ms, aim (${aim.x}, ${aim.y})`,
      );
    }
  });

  it("no eyebrows before 400 ms even with every square whole; from 400 ms the Vermazer is drawn whole with its eyebrows", () => {
    // Every square starts by 200 ms, so all are whole from 350 ms.
    const early = BUILD_STARTS.map((s) => Math.min(s, 200));
    const state = inPlay();
    for (const ms of [350, 399, 399.9]) {
      const ops = drawGame(state, BROWS, {
        kind: "buildUp",
        starts: early,
        ms,
      });
      expectPicture(
        ops,
        squaresOf(
          state.aim,
          { blinking: false, brows: false },
          early.map(() => ({ scale: 1, opacity: 1 })),
        ),
        ALL_POINTS,
        `build-up at ${ms} ms: whole, without eyebrows`,
      );
    }
    for (const ms of [400, 401, 5000]) {
      for (const [looks, look] of [
        [BROWS, { blinking: false, brows: true }],
        [BLINK_BROWS, { blinking: true, brows: true }],
        [PLAIN, { blinking: false, brows: false }],
      ] as const) {
        const ops = drawGame(state, looks, {
          kind: "buildUp",
          starts: early,
          ms,
        });
        expectPicture(
          ops,
          whole(state.aim, look),
          ALL_POINTS,
          `build-up at ${ms} ms, ${JSON.stringify(look)}`,
        );
      }
    }
  });

  it("follows the Vermazer's drawn position as it moves during the build-up", () => {
    // It moved on its last tick from (99, 100) to (100, 100), sliding over 4 ticks: at alpha
    // 0.5 it is drawn at (99.125, 100), in the middle of the view.
    const state = inPlay({
      motion: {
        ...inPlay().motion,
        vermazer: { from: { x: 99, y: 100 }, ticks: 4, age: 0 },
      },
    });
    expect(view.drawnPositions(state, 0.5).vermazer).toEqual({
      x: 99.125,
      y: 100,
    });
    for (const ms of [100, 300]) {
      const ops = drawGame(
        state,
        PLAIN,
        { kind: "buildUp", starts: BUILD_STARTS, ms },
        0.5,
      );
      expectPicture(
        ops,
        squaresOf(
          state.aim,
          { blinking: false, brows: false },
          BUILD_STARTS.map((s) => buildUpSquare(s, ms)),
        ),
        ALL_POINTS,
        `build-up at ${ms} ms while sliding`,
      );
    }
  });

  it("a Vermazer in play with no build-up is drawn whole, as at a new game's start; with a build-up at 0 ms only the squares started show", () => {
    const game = createGame(5, "F1");
    // A new game's Vermazer, in the middle of its view, eyes ahead, no eyebrows.
    const fresh = record((ctx) =>
      view.drawGame(ctx, game, 0, sprites.startLooks(5)),
    );
    const sprite0 = sprite(game.aim, { blinking: false, brows: false });
    const ahead = (p: Point): Want => seenAt(sprite0, p);
    expectPicture(fresh, ahead, INSIDE, "a new game's Vermazer");
    // On the open field, a build-up at 0 ms in which no square has started shows nothing.
    const late = BUILD_STARTS.map((s) => Math.max(s, 1));
    const ops = drawGame(inPlay(), PLAIN, {
      kind: "buildUp",
      starts: late,
      ms: 0,
    });
    expectPicture(
      ops,
      () => undefined,
      ALL_POINTS,
      "build-up at 0 ms, no square started",
    );
  });
});

describe("3 Presentation: The Vermazer's dissolve and build-up — in the Vermazer's place in the drawing order", () => {
  // A real maze at F1 with a nest, a Mazerat, a ghost, a shot of each kind and an explosion in
  // the view, none on the Vermazer's footprint.
  const game = createGame(7, "F1");
  const v = game.vermazer;
  const full: GameState = {
    ...game,
    aim: { x: 0, y: 1 },
    nests: [...game.nests, nest(v.x + 12, v.y - 8, 2)],
    mazerats: [
      { x: v.x + 8, y: v.y, dx: -1, dy: 0, turn: 1, wait: NEVER, id: 1 },
    ],
    ghosts: [
      {
        x: v.x - 6,
        y: v.y + 6,
        dx: 1,
        dy: 0,
        turn: 1,
        straight: false,
        wait: NEVER,
        id: 2,
      },
    ],
    shots: [{ x: v.x + 5, y: v.y + 1, dx: 1, dy: 0, number: 1 }],
    mazeratShots: [{ x: v.x, y: v.y + 8, dx: 0, dy: 1 }],
    nextId: 3,
  };
  const explosions = [{ x: v.x + 14, y: v.y - 6, ms: 120 }];
  const PALETTE = ["#e8eef5", "#aebdcc", "#05070d", "#35e0ff"];

  // What drawGame draws with the Vermazer out of play and no effect: everything but it.
  const rest = drawGame(
    { ...full, respawn: 60 },
    PLAIN,
    undefined,
    0,
    explosions,
  );

  function expectLast(ops: readonly Op[], what: string): void {
    // The walls, the Mazerat, the ghost, the shots and the explosion are in the scene.
    for (const colour of [
      "#3d6ee8",
      "#3ddc5a",
      "#9fdcff",
      "#8dffa6",
      "#f03c3c",
    ]) {
      expect(
        rest.some((op) => op.colour === colour),
        `${colour} is drawn`,
      ).toBe(true);
    }
    expect(
      sameValue(ops.slice(0, rest.length), rest),
      `${what}: everything else is drawn first, as without the Vermazer`,
    ).toBe(true);
    const own = ops.slice(rest.length);
    const visible = own.filter((op) => op.alpha > 1e-9 && op.subs.length > 0);
    expect(
      visible.length,
      `${what}: the Vermazer's squares are drawn last`,
    ).toBeGreaterThan(0);
    for (const op of visible) {
      expect(PALETTE, `${what}: drawn in the Vermazer's colours`).toContain(
        op.colour,
      );
      expect(op.flat, `${what}: flat colours only`).toBe(true);
    }
  }

  it("a dissolve is drawn last, after the walls, nests, explosions, Mazerats, ghosts and shots", () => {
    for (const ms of [0, 150, 450]) {
      expectLast(
        drawGame(
          { ...full, respawn: 60 },
          BLINK_BROWS,
          { kind: "dissolve", starts: DISSOLVE_STARTS, ms },
          0,
          explosions,
        ),
        `dissolve at ${ms} ms`,
      );
    }
  });

  it("a build-up is drawn last too, its squares as at the same time on the open field", () => {
    for (const ms of [100, 250, 399]) {
      const ops = drawGame(
        full,
        BLINK_BROWS,
        { kind: "buildUp", starts: BUILD_STARTS, ms },
        0,
        explosions,
      );
      expectLast(ops, `build-up at ${ms} ms`);
      expectPicture(
        ops,
        squaresOf(
          full.aim,
          { blinking: true, brows: false },
          BUILD_STARTS.map((s) => buildUpSquare(s, ms)),
        ),
        INSIDE,
        `build-up at ${ms} ms in the maze`,
      );
    }
  });
});

describe("3 Presentation: The Vermazer's dissolve and build-up — drawing changes nothing in the game", () => {
  it("drawGame with either effect leaves the state, the looks and the effect as they were, and the game steps on as without it", () => {
    const shown = buildUpLook(BUILD_STARTS, 120).map((s) => s !== undefined);
    const cases: [GameState, Effect][] = [
      [dead(), { kind: "dissolve", starts: DISSOLVE_STARTS, ms: 200 }],
      [dead(), { kind: "dissolve", starts: DISSOLVE_STARTS, ms: 50, shown }],
      [inPlay(), { kind: "buildUp", starts: BUILD_STARTS, ms: 200 }],
    ];
    for (const [state, effect] of cases) {
      const copies = structuredClone({ state, effect, looks: BLINK_BROWS });
      const ops = drawGame(state, BLINK_BROWS, effect, 0.5);
      expect(
        INSIDE.some((p) => seenAt(ops, p) !== undefined),
        `${effect.kind} drawn`,
      ).toBe(effect.kind === "buildUp" || effect.ms < 600);
      expect({ state, effect, looks: BLINK_BROWS }).toEqual(copies);
      expect(step(state, NO_INPUT)).toEqual(step(copies.state, NO_INPUT));
    }
  });
});

// --- Comparing recorded ops ----------------------------------------------------------------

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
