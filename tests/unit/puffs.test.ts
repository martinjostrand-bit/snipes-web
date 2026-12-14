import { afterEach, describe, expect, it, vi } from "vitest";
import { fits, type Point } from "../../src/core/grid";
import { mazeGuide } from "../../src/core/guide";
import { advance, TICK_MS } from "../../src/core/loop";
import type { Shot } from "../../src/core/shots";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
  type Slide,
} from "../../src/core/state";
import { normalColour, recordingContext } from "../recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as sprites from "../../src/render/sprites";
import * as view from "../../src/render/view";

// Spec 3 (Air puffs behind a Mazerat's shot; Design principles 3-6), 4.3 and 9.1 WP 32: a
// Mazerat's shot is drawn propelled by small puffs of air left behind its tail.
//
// The puffs are made and drawn through (src/render/view.ts):
//
// - `Puff`: one puff: `from`, the frame time in ms it began at, and `x` and `y`, its centre in
//   maze cells, fractional, compared here with wrap-around (so wrapped into the maze or not).
// - `puffsAt(puffs, state, alpha, now, paused)`: the puffs of a game at the frame drawn at frame
//   time `now` (ms), `alpha` of a tick after `state` (as for `drawGame`), `state` being the game
//   state after the frame's ticks, given what it returned for the frame before, or `undefined`
//   for a game's first frame (a new game has none). `paused` is whether the game is paused in
//   this frame (the game state does not know it, 3). It is called for every frame the game is
//   drawn, paused or not. It returns an object whose `running` holds the puffs begun at or
//   before `now` that have not ended (now - from < 150), in the order they began; whatever else
//   it needs to carry to the next frame (such as when the next 40 ms mark is) is its own.
//   The 40 ms marks lie at 0, 40, 80 ... ms after the frame time of the game's first frame
//   (the one given `undefined`). A frame that is the first at or after one or more marks
//   gives one puff, beginning at `now`, to each of the Mazerats' shots of `state`, unless the
//   game is paused, won (`state.cleared`, also in a campaign's 600 ms after a clear) or over
//   (`state.gameOver`); a mark passed then is not carried over. A puff's centre is 0.5 cells
//   from the centre of its shot's 2 x 2 cells at the shot's drawn position
//   (`drawnPositions(state, alpha).mazeratShots`), back along the shot's line. It uses no
//   random numbers and does not change the state.
// - `drawPuff(ctx, ms)`: one puff `ms` after it began, centred on (0, 0) of the context's
//   current transform, one unit of which is one cell, as `drawSpark` and `drawBurst` are: with
//   w = ms / 150, a filled disc #b8ffc8 with radius 0.15 + 0.2 w and opacity 0.7 (1 - w), for
//   0 <= ms < 150; nothing from 150 ms on.
// - `drawGame(ctx, state, alpha, looks, explosions, vermazer, bursts, sparks, puffs)`: as
//   before (tests/unit/sparks.test.ts), with an optional ninth argument, the puffs to draw,
//   each `{ x, y, ms }`: its centre in maze cells (wrapped into the maze or not) and its time
//   in ms. It draws each, in the order given, with `drawPuff` at 16 px per cell centred on its
//   place in the view, with wrap-around, right after the sparks and before the nests, also
//   when the game is won or over. Without puffs it draws what it drew before.
//
// How a disc is drawn, as the recording context below sees it: `arc` (or `ellipse` with equal
// radii) over a whole turn and `fill`. Its opacity is the context's `globalAlpha` times the
// alpha of its colour. Flat colours only: no gradient, pattern, shadow or filter.

const CELL = 16;
const CLOSE = 1e-6;
const PUFF = "#b8ffc8";
const PUFF_MS = 150;
const MARK_MS = 40;
const WALL = "#3d6ee8";
const FLOOR = "#0b0e17";
const GLOW = "#35e0ff";
const NEST_FIRST_STAGE = "#30d0d0";
const SPARK_WHITE = "#e8eef5";
const WIDTH = 256;
const HEIGHT = 240;

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

function near(a: number, b: number, eps = CLOSE): boolean {
  return Math.abs(a - b) <= eps;
}

// Whether two points of the maze are the same, with wrap-around.
function samePlace(a: Point, b: Point): boolean {
  return (
    near(mod(a.x - b.x + WIDTH / 2, WIDTH) - WIDTH / 2, 0) &&
    near(mod(a.y - b.y + HEIGHT / 2, HEIGHT) - HEIGHT / 2, 0)
  );
}

function show(p: Point): string {
  return `(${p.x}, ${p.y})`;
}

// --- A recording context for fills and strokes -----------------------------------------------

type Sub =
  | { kind: "line"; points: Point[] }
  | { kind: "arc"; x: number; y: number; r: number; whole: boolean }
  | { kind: "box"; x: number; y: number; w: number; h: number }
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
      // Nothing to record.
    },
    rect(x: number, y: number, w: number, h: number) {
      path.push(box(x, y, w, h));
    },
    roundRect(x: number, y: number, w: number, h: number) {
      path.push(box(x, y, w, h));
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

// The shapes of a fill, leaving out lone points.
function shapes(o: Op): Sub[] {
  return o.subs.filter((s) => !(s.kind === "line" && s.points.length < 2));
}

// ===========================================================================================
// How a puff looks: drawPuff.

const C: Point = { x: 500, y: 300 };

// One puff `ms` after it began, centred on `centre` (canvas pixels), at 16 px per cell.
function puff(ms: number, centre: Point = C): Op[] {
  return record((ctx) => {
    ctx.translate(centre.x, centre.y);
    ctx.scale(CELL, CELL);
    view.drawPuff(ctx, ms);
  });
}

// Checks a puff drawn at `centre`, `ms` after it began, at `cell` px per cell: one filled disc
// #b8ffc8 of radius 0.15 + 0.2 w cells and opacity 0.7 (1 - w), and nothing else.
function expectPuff(
  ops: readonly Op[],
  ms: number,
  centre: Point,
  what: string,
  cell = CELL,
): void {
  const w = ms / PUFF_MS;
  const drawn = visible(ops);
  expect(
    drawn.map((o) => `${o.op} ${o.colour}`),
    `${what}: one #b8ffc8 fill and nothing else`,
  ).toEqual([`fill ${PUFF}`]);
  const [o] = drawn;
  const subs = shapes(o);
  expect(
    subs.map((s) => s.kind),
    `${what}: one disc`,
  ).toEqual(["arc"]);
  const [disc] = subs;
  if (disc.kind !== "arc") return;
  expect(disc.whole, `${what}: a whole circle`).toBe(true);
  expect(
    near(disc.x, centre.x) && near(disc.y, centre.y),
    `${what}: centred on ${show(centre)}, got (${disc.x}, ${disc.y})`,
  ).toBe(true);
  const r = (0.15 + 0.2 * w) * cell;
  expect(near(disc.r, r), `${what}: radius ${r} px, got ${disc.r}`).toBe(true);
  const alpha = 0.7 * (1 - w);
  expect(
    near(o.alpha, alpha),
    `${what}: opacity ${alpha}, got ${o.alpha}`,
  ).toBe(true);
  expect(o.flat, `${what}: a flat colour, no shadow or filter`).toBe(true);
}

describe("3 Presentation: Air puffs behind a Mazerat's shot — the look", () => {
  it("at 0 ms: a filled disc #b8ffc8 of radius 0.15 cells (2.4 px) at opacity 0.7", () => {
    expectPuff(puff(0), 0, C, "at 0 ms");
    const [o] = visible(puff(0));
    const [disc] = shapes(o);
    expect(disc.kind === "arc" && near(disc.r, 2.4)).toBe(true);
    expect(near(o.alpha, 0.7)).toBe(true);
  });

  it("at 75 ms: radius 0.25 cells (4 px) at opacity 0.35", () => {
    expectPuff(puff(75), 75, C, "at 75 ms");
    const [o] = visible(puff(75));
    const [disc] = shapes(o);
    expect(disc.kind === "arc" && near(disc.r, 4)).toBe(true);
    expect(near(o.alpha, 0.35)).toBe(true);
  });

  it("at 149 ms: radius 0.15 + 0.2 * 149/150 cells at opacity 0.7/150, still drawn", () => {
    expectPuff(puff(149), 149, C, "at 149 ms");
    const [o] = visible(puff(149));
    const [disc] = shapes(o);
    expect(
      disc.kind === "arc" && near(disc.r, (0.15 + (0.2 * 149) / 150) * CELL),
    ).toBe(true);
    expect(near(o.alpha, 0.7 / 150)).toBe(true);
  });

  it("grows and fades evenly over its 150 ms", () => {
    for (const ms of [1, 10, 20, 39.5, 40, 60, 100, 120, 140, 149.9]) {
      expectPuff(puff(ms), ms, C, `at ${ms} ms`);
    }
  });

  it("from 150 ms on, nothing", () => {
    for (const ms of [150, 150.001, 151, 200, 1000, 1e6]) {
      expect(visible(puff(ms)), `at ${ms} ms: nothing`).toEqual([]);
    }
  });

  it("follows the context's transform: at 32 px per cell the disc is twice as large, centred the same", () => {
    const ops = record((ctx) => {
      ctx.translate(C.x, C.y);
      ctx.scale(2 * CELL, 2 * CELL);
      view.drawPuff(ctx, 75);
    });
    expectPuff(ops, 75, C, "at 32 px per cell", 2 * CELL);
  });

  it("depends only on its time: the same time draws the same, whatever was drawn before", () => {
    const first = puff(60);
    for (const ms of [0, 149, 10, 200]) puff(ms);
    expect(puff(60)).toEqual(first);
  });

  it("reads no clock and no random numbers", () => {
    const random = vi.spyOn(Math, "random");
    const now = vi.spyOn(Date, "now");
    const perf = vi.spyOn(performance, "now");
    for (const ms of [0, 40, 75, 149, 150]) puff(ms);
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
// Making puffs: puffsAt.

type Puff = view.Puff;

const M = createGame(21, "M1");

const DIRECTIONS: readonly { dx: -1 | 0 | 1; dy: -1 | 0 | 1 }[] = [
  { dx: 1, dy: 0 },
  { dx: 1, dy: 1 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 1 },
  { dx: -1, dy: 0 },
  { dx: -1, dy: -1 },
  { dx: 0, dy: -1 },
  { dx: 1, dy: -1 },
];

function shot(x: number, y: number, dx: -1 | 0 | 1, dy: -1 | 0 | 1): Shot {
  return { x, y, dx, dy };
}

// The game M with `shots` as its Mazerats' shots, each drawn sliding as `slides` says (none:
// drawn where it is), and no Vermazer's shots.
function withShots(
  shots: readonly Shot[],
  slides: readonly (Slide | undefined)[] = [],
  base: GameState = M,
): GameState {
  return {
    ...base,
    shots: [],
    mazeratShots: shots,
    motion: {
      ...base.motion,
      movedShots: 0,
      shots: [],
      mazeratShots: slides,
    },
  };
}

// Two shots in the middle of the maze.
const A = shot(100, 50, 1, 0);
const B = shot(30, 120, 0, -1);
const TWO = withShots([A, B]);

// Spec 3: where the puff of shot `i` of `state` begins, `alpha` of a tick after it: 0.5 cells
// from the centre of its 2 x 2 cells at its drawn position, back along its line.
function placeOf(state: GameState, alpha: number, i: number): Point {
  const p = view.drawnPositions(state, alpha).mazeratShots[i];
  const { dx, dy } = state.mazeratShots[i];
  const n = Math.hypot(dx, dy);
  return { x: p.x + 1 - (0.5 * dx) / n, y: p.y + 1 - (0.5 * dy) / n };
}

// The same, worked out from the shot alone, for a shot drawn where it is.
function behind(s: Shot): Point {
  const n = Math.hypot(s.dx, s.dy);
  return { x: s.x + 1 - (0.5 * s.dx) / n, y: s.y + 1 - (0.5 * s.dy) / n };
}

interface Frame {
  readonly now: number;
  readonly state: GameState;
  readonly alpha?: number;
  readonly paused?: boolean;
}

interface Seen {
  /** The running puffs at each frame. */
  readonly frames: (readonly Puff[])[];
  /** The puffs that began at each frame (those running whose `from` is its time). */
  readonly begun: (readonly Puff[])[];
}

// Runs puffsAt over `frames` from a game's first frame, and collects what it gives. Checks on
// the way that every running puff began at one of the frames so far, is the same as when it
// began (it stays where it began), has not ended, and that they are in the order they began.
function run(frames: readonly Frame[]): Seen {
  let puffs: view.Puffs | undefined;
  const seen: { frames: Puff[][]; begun: Puff[][] } = {
    frames: [],
    begun: [],
  };
  frames.forEach((f, i) => {
    puffs = view.puffsAt(
      puffs,
      f.state,
      f.alpha ?? 0,
      f.now,
      f.paused ?? false,
    );
    const running = puffs.running.map((p) => structuredClone(p));
    for (let k = 1; k < running.length; k++) {
      expect(
        running[k].from,
        `frame ${f.now}: running puffs in the order they began`,
      ).toBeGreaterThanOrEqual(running[k - 1].from);
    }
    for (const p of running) {
      expect(
        f.now - p.from,
        `frame ${f.now}: the puff of ${p.from} ms has not ended`,
      ).toBeLessThan(PUFF_MS);
      expect(
        f.now - p.from,
        `frame ${f.now}: the puff of ${p.from} ms has begun`,
      ).toBeGreaterThanOrEqual(0);
      if (p.from === f.now) continue;
      const j = frames.findIndex((g) => g.now === p.from);
      expect(
        j,
        `the puff of ${p.from} ms began at a frame`,
      ).toBeGreaterThanOrEqual(0);
      expect(j).toBeLessThan(i);
      expect(
        seen.begun[j].some(
          (q) => q.x === p.x && q.y === p.y && q.from === p.from,
        ),
        `frame ${f.now}: the puff of ${p.from} ms at ${show(p)} is as it began`,
      ).toBe(true);
    }
    seen.frames.push(running);
    seen.begun.push(running.filter((p) => p.from === f.now));
  });
  return seen;
}

// Frames every `gap` ms from `start`, `count` of them, all of `state`.
function steady(
  state: GameState,
  count: number,
  gap = 16,
  start = 5000,
): Frame[] {
  return Array.from({ length: count }, (_, i) => ({
    now: start + i * gap,
    state,
  }));
}

// Spec 3: whether the frame at `now`, after the frame at `prev`, is the first at or after a
// 40 ms mark counted from `first`, the game's first frame (which is always one).
function passesMark(first: number, prev: number | undefined, now: number) {
  if (prev === undefined) return true;
  const k0 = Math.max(0, Math.floor((prev - first) / MARK_MS) - 1);
  for (let m = first + MARK_MS * k0; m <= now; m += MARK_MS) {
    if (m > prev) return true;
  }
  return false;
}

// Checks that `got` holds one puff at each of `want`, in any order, and nothing else.
function expectPlaces(
  got: readonly Point[],
  want: readonly Point[],
  what: string,
) {
  expect(got.length, `${what}: ${want.length} puffs`).toBe(want.length);
  const left = [...got];
  for (const p of want) {
    const i = left.findIndex((q) => samePlace(q, p));
    expect(
      i,
      `${what}: a puff at ${show(p)}; got ${left.map(show).join(" ")}`,
    ).toBeGreaterThanOrEqual(0);
    left.splice(i, 1);
  }
}

describe("3 Presentation: Air puffs behind a Mazerat's shot — when puffs begin", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("worked out by hand, frames every 16 ms: one puff per shot at the first frame and at the first frame at or after each 40 ms mark, none at the others", () => {
    const frames = steady(TWO, 14);
    const seen = run(frames);
    // Marks at 5000, 5040, 5080, 5120, 5160, 5200: frames 5000, 5048, 5080, 5128, 5160, 5208.
    expect(seen.begun.map((b) => b.length)).toEqual([
      2, 0, 0, 2, 0, 2, 0, 0, 2, 0, 2, 0, 0, 2,
    ]);
    for (const [i, b] of seen.begun.entries()) {
      if (b.length === 0) continue;
      expect(b.every((p) => p.from === frames[i].now)).toBe(true);
      expectPlaces(b, [behind(A), behind(B)], `frame ${frames[i].now}`);
    }
  });

  it("frames every 8 ms: puffs exactly at the marks, 40 ms apart", () => {
    const frames = steady(TWO, 60, 8);
    const seen = run(frames);
    frames.forEach((f, i) => {
      const atMark = (f.now - 5000) % MARK_MS === 0;
      expect(seen.begun[i].length, `frame ${f.now}`).toBe(atMark ? 2 : 0);
    });
  });

  it("frames 40 ms apart and 20 ms apart: every frame on a mark gives puffs, those between none", () => {
    expect(run(steady(TWO, 20, 40)).begun.every((b) => b.length === 2)).toBe(
      true,
    );
    expect(run(steady(TWO, 20, 20)).begun.map((b) => b.length)).toEqual(
      Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 2 : 0)),
    );
  });

  it("with uneven frames, 1 to 90 ms apart, also as frames of a long-running page", () => {
    let now = 123_456.5;
    const frames: Frame[] = [];
    for (let i = 0; i < 400; i++) {
      frames.push({ now, state: TWO });
      now += [1, 7, 16.5, 33, 90, 3, 50, 39.5, 40.5][i % 9];
    }
    const seen = run(frames);
    let giving = 0;
    frames.forEach((f, i) => {
      const gives = passesMark(frames[0].now, frames[i - 1]?.now, f.now);
      if (gives) giving++;
      expect(seen.begun[i].length, `frame ${f.now}`).toBe(gives ? 2 : 0);
      // Each runs for 150 ms: those running are all the puffs begun in the last 150 ms.
      const want = seen.begun
        .slice(0, i + 1)
        .flat()
        .filter((p) => f.now - p.from < PUFF_MS);
      expect(seen.frames[i]).toEqual(want);
    });
    expect(giving, "guard: frames that give puffs").toBeGreaterThan(100);
    expect(giving, "guard: frames that do not").toBeLessThan(380);
  });

  it("at most one puff per shot in a frame, also after a long frame; the marks stay 40 ms apart from the first frame", () => {
    const frames = [5000, 5200, 5210, 5240, 5241, 7000, 7016, 7040, 7079].map(
      (now) => ({ now, state: TWO }),
    );
    const seen = run(frames);
    expect(seen.begun.map((b) => b.length)).toEqual([
      2, 2, 0, 2, 0, 2, 0, 2, 0,
    ]);
  });

  it("each puff runs for 150 ms: running from the frame it began at while now - from < 150", () => {
    const frames = [5000, 5016, 5100, 5149, 5149.5, 5150, 5160].map((now) => ({
      now,
      state: withShots([A]),
    }));
    const seen = run(frames);
    // Puffs begin at 5000, 5100 (after 5080), 5149 (after 5120) and 5160.
    expect(seen.frames.map((r) => r.map((p) => p.from))).toEqual([
      [5000],
      [5000],
      [5000, 5100],
      [5000, 5100, 5149],
      [5000, 5100, 5149],
      [5100, 5149],
      [5100, 5149, 5160],
    ]);
  });

  it("only while the game is being played: none while paused, and a mark passed while paused is not carried over; the puffs running go on to their end", () => {
    const frames: Frame[] = [
      { now: 5000, state: TWO },
      { now: 5016, state: TWO, paused: true },
      { now: 5032, state: TWO, paused: true },
      { now: 5048, state: TWO, paused: true }, // passes 5040
      { now: 5064, state: TWO }, // passes none
      { now: 5080, state: TWO }, // 5080
      { now: 5096, state: TWO, paused: true },
      { now: 5112, state: TWO },
      { now: 5128, state: TWO }, // passes 5120
      { now: 5150, state: TWO, paused: true },
      { now: 5166, state: TWO, paused: true }, // passes 5160
      { now: 5176, state: TWO }, // passes none
      { now: 5200, state: TWO }, // 5200
    ];
    const seen = run(frames);
    expect(seen.begun.map((b) => b.length)).toEqual([
      2, 0, 0, 0, 0, 2, 0, 0, 2, 0, 0, 0, 2,
    ]);
    // While paused the puffs running go on, and end at 150 ms.
    expect(seen.frames[3].map((p) => p.from)).toEqual([5000, 5000]);
    expect(seen.frames[6].map((p) => p.from)).toEqual([5000, 5000, 5080, 5080]);
    expect(seen.frames[9].map((p) => p.from)).toEqual([5080, 5080, 5128, 5128]);
  });

  it("a long pause: no puffs begin during it, those from before end, and the marks go on from the first frame afterwards", () => {
    const frames: Frame[] = [
      ...steady(TWO, 5),
      ...steady(TWO, 60, 16, 5100).map((f) => ({ ...f, paused: true })),
      ...steady(TWO, 10, 16, 6060),
    ];
    const seen = run(frames);
    seen.begun.slice(5, 65).forEach((b, i) => {
      expect(b, `paused frame ${frames[5 + i].now}`).toEqual([]);
    });
    expect(seen.frames[64], "all ended by the end of the pause").toEqual([]);
    // The mark of 6040 was passed while paused (at 6044). After the pause, frames 6060, 6076,
    // 6092 ... give puffs at 6092 (6080), 6124 (6120), 6172 (6160) and 6204 (6200).
    expect(seen.begun.slice(65).map((b) => b.length)).toEqual([
      0, 0, 2, 0, 2, 0, 0, 2, 0, 2,
    ]);
  });

  it("none while the game is won or over, also with Mazerats' shots in flight; the puffs running go on to their end", () => {
    const won: GameState = { ...TWO, nests: [], mazerats: [], cleared: true };
    const over: GameState = { ...TWO, lives: 0, respawn: 1, gameOver: true };
    for (const [what, ended] of [
      ["won", won],
      ["over", over],
    ] as const) {
      const frames: Frame[] = [
        { now: 5000, state: TWO },
        ...steady(ended, 20, 16, 5016),
      ];
      const seen = run(frames);
      expect(seen.begun[0], what).toHaveLength(2);
      seen.begun.slice(1).forEach((b, i) => {
        expect(b, `${what}, frame ${frames[i + 1].now}`).toEqual([]);
      });
      // The two puffs of 5000 run until 5150: frames up to 5144 show them.
      frames.forEach((f, i) => {
        expect(seen.frames[i].length, `${what}, frame ${f.now}`).toBe(
          f.now < 5150 ? 2 : 0,
        );
      });
    }
  });

  it("go on while the Vermazer is out of play, between a death and its respawn", () => {
    const out: GameState = { ...TWO, respawn: 60 };
    const seen = run(steady(out, 14));
    expect(seen.begun.map((b) => b.length)).toEqual([
      2, 0, 0, 2, 0, 2, 0, 0, 2, 0, 2, 0, 0, 2,
    ]);
  });

  it("one puff for each of the Mazerats' shots in the state given, whatever their number; none with no shots", () => {
    const states = [0, 1, 2, 5, 0, 3].map((n) =>
      withShots(
        Array.from({ length: n }, (_, k) =>
          shot(20 + 10 * k, 30 + 7 * k, DIRECTIONS[k].dx, DIRECTIONS[k].dy),
        ),
      ),
    );
    // A frame on each mark, each with its own state.
    const frames = states.map((state, i) => ({ now: 5000 + 40 * i, state }));
    const seen = run(frames);
    expect(seen.begun.map((b) => b.length)).toEqual([0, 1, 2, 5, 0, 3]);
    seen.begun.forEach((b, i) => {
      expectPlaces(
        b,
        states[i].mazeratShots.map(behind),
        `frame ${frames[i].now}`,
      );
    });
  });

  it("none from a Vermazer's shot", () => {
    const vermazerShots: Shot[] = DIRECTIONS.map((d, k) =>
      shot(40 + 6 * k, 60, d.dx, d.dy),
    );
    const only: GameState = {
      ...withShots([]),
      shots: vermazerShots,
      motion: { ...M.motion, movedShots: 0, shots: [], mazeratShots: [] },
    };
    const seen = run(steady(only, 30, 8));
    expect(seen.frames.every((r) => r.length === 0)).toBe(true);
    // With one Mazerat's shot too: one puff per mark, behind that shot.
    const mixed: GameState = { ...only, mazeratShots: [A] };
    const both = run(steady(mixed, 30, 8));
    both.begun.forEach((b, i) => {
      if (i % 5 === 0) expectPlaces(b, [behind(A)], `frame ${i}`);
      else expect(b).toEqual([]);
    });
  });

  it("need no random numbers and no clock, and do not change the game state", () => {
    const random = vi.spyOn(Math, "random");
    const now = vi.spyOn(Date, "now");
    const perf = vi.spyOn(performance, "now");
    const state = withShots([A, B], [], createGame(8, "Z9"));
    const copy = structuredClone(state);
    const seen = run(steady(state, 60));
    const counts = {
      random: random.mock.calls.length,
      now: now.mock.calls.length,
      performance: perf.mock.calls.length,
    };
    vi.restoreAllMocks();
    expect(seen.begun.flat().length).toBeGreaterThan(0);
    expect(counts).toEqual({ random: 0, now: 0, performance: 0 });
    expect(state, "the game state is not changed").toEqual(copy);
    expect(step(state, NO_INPUT)).toEqual(step(copy, NO_INPUT));
  });

  it("the same frames give the same puffs", () => {
    const frames = steady(TWO, 40, 13);
    expect(run(frames)).toEqual(run(frames));
  });
});

describe("3 Presentation: Air puffs behind a Mazerat's shot — where a puff begins", () => {
  it("in each of the 8 directions: 0.5 cells behind the centre of the shot's 2 x 2 cells, along its line", () => {
    for (const { dx, dy } of DIRECTIONS) {
      const s = shot(100, 50, dx, dy);
      const seen = run([{ now: 5000, state: withShots([s]) }]);
      expectPlaces(seen.begun[0], [behind(s)], `direction (${dx}, ${dy})`);
    }
  });

  it("worked out by hand: a shot at (100, 50) going right puffs at (100.5, 51); going down-left, at (101 + 0.5/√2, 51 - 0.5/√2)", () => {
    const d = 0.5 / Math.SQRT2;
    for (const [s, want] of [
      [shot(100, 50, 1, 0), { x: 100.5, y: 51 }],
      [shot(100, 50, -1, 1), { x: 101 + d, y: 51 - d }],
      [shot(100, 50, 0, -1), { x: 101, y: 51.5 }],
      [shot(100, 50, 1, 1), { x: 101 - d, y: 51 - d }],
    ] as const) {
      expect(samePlace(behind(s), want), "guard").toBe(true);
      const seen = run([{ now: 5000, state: withShots([s]) }]);
      expectPlaces(seen.begun[0], [want], `shot (${s.dx}, ${s.dy})`);
    }
  });

  it("at the shot's drawn position: a shot sliding between steps puffs behind where it is drawn", () => {
    // Drawn 0.3 of the way from (97, 50) to (100, 50): at (97.9, 50).
    const sliding = withShots(
      [shot(100, 50, 1, 0)],
      [{ from: { x: 97, y: 50 }, ticks: 5, age: 1 }],
    );
    expect(
      samePlace(view.drawnPositions(sliding, 0.5).mazeratShots[0], {
        x: 97.9,
        y: 50,
      }),
      "guard",
    ).toBe(true);
    const seen = run([{ now: 5000, state: sliding, alpha: 0.5 }]);
    expectPlaces(seen.begun[0], [{ x: 98.4, y: 51 }], "sliding");
    // And for every direction, at several fractions of a tick.
    for (const { dx, dy } of DIRECTIONS) {
      for (const alpha of [0, 0.25, 0.9]) {
        const state = withShots(
          [shot(120, 80, dx, dy)],
          [{ from: { x: 120 - 3 * dx, y: 80 - 3 * dy }, ticks: 5, age: 2 }],
        );
        const got = run([{ now: 5000, state, alpha }]).begun[0];
        expectPlaces(
          got,
          [placeOf(state, alpha, 0)],
          `(${dx}, ${dy}) at alpha ${alpha}`,
        );
      }
    }
  });

  it("with wrap-around: shots at and across the maze's edges, standing and sliding", () => {
    const edges: Point[] = [
      { x: 255, y: 100 },
      { x: 0, y: 100 },
      { x: 100, y: 239 },
      { x: 100, y: 0 },
      { x: 255, y: 239 },
      { x: 0, y: 0 },
    ];
    for (const at of edges) {
      for (const { dx, dy } of DIRECTIONS) {
        const s = shot(at.x, at.y, dx, dy);
        const got = run([{ now: 5000, state: withShots([s]) }]).begun[0];
        expectPlaces(got, [behind(s)], `${show(at)} (${dx}, ${dy})`);
        // Sliding across the edge from 3 cells back, the short way.
        const from = {
          x: mod(at.x - 3 * dx, WIDTH),
          y: mod(at.y - 3 * dy, HEIGHT),
        };
        const state = withShots([s], [{ from, ticks: 5, age: 1 }]);
        const slid = run([{ now: 5000, state, alpha: 0.5 }]).begun[0];
        const want = placeOf(state, 0.5, 0);
        // Guard: drawn between the two places, not across the whole maze.
        const p = view.drawnPositions(state, 0.5).mazeratShots[0];
        expect(
          samePlace(p, { x: at.x - 2.1 * dx, y: at.y - 2.1 * dy }),
          "guard: slides the short way",
        ).toBe(true);
        expectPlaces(slid, [want], `${show(at)} (${dx}, ${dy}) sliding`);
      }
    }
  });

  it("stays where it began: as the shot moves on, its puffs keep their places", () => {
    const frames: Frame[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({
      now: 5000 + 16 * i,
      state: withShots(
        [shot(100 + i, 50, 1, 0)],
        [{ from: { x: 99 + i, y: 50 }, ticks: 2, age: 0 }],
      ),
      alpha: 0.5,
    }));
    const seen = run(frames);
    // Puffs at 5000, 5048, 5080, 5128: each where the shot was drawn then.
    const begun = seen.begun.flat();
    expect(begun.map((p) => p.from)).toEqual([5000, 5048, 5080, 5128]);
    for (const p of begun) {
      const i = frames.findIndex((f) => f.now === p.from);
      expectPlaces([p], [placeOf(frames[i].state, 0.5, 0)], `${p.from}`);
    }
    // The first, begun with the shot drawn at (99.25, 50), is still at (99.75, 51) at the last
    // frame, with the shot drawn at (108.25, 50).
    expect(seen.frames[9][0].from).toBe(5000);
    expect(samePlace(seen.frames[9][0], { x: 99.75, y: 51 })).toBe(true);
  });

  it("a shot that appeared in the frame's ticks gets a puff, at the place it appeared", () => {
    const appeared = shot(140, 90, -1, -1);
    const frames: Frame[] = [
      { now: 5000, state: withShots([]) },
      { now: 5020, state: withShots([]) },
      // Fired in this frame's ticks: drawn where it is.
      {
        now: 5040,
        state: withShots(
          [A, appeared],
          [{ from: { x: 97, y: 50 }, ticks: 5, age: 1 }],
        ),
      },
    ];
    const seen = run(frames);
    expect(seen.begun[0]).toEqual([]);
    expect(seen.begun[1]).toEqual([]);
    expectPlaces(
      seen.begun[2],
      [placeOf(frames[2].state, 0, 0), behind(appeared)],
      "frame 5040",
    );
  });

  it("a shot that is gone gives no more puffs, and the puffs it left run on to their end", () => {
    const frames: Frame[] = [
      { now: 5000, state: TWO },
      { now: 5040, state: withShots([B]) },
      { now: 5080, state: withShots([B]) },
      { now: 5120, state: withShots([]) },
      { now: 5149, state: withShots([]) },
      { now: 5150, state: withShots([]) },
      { now: 5160, state: withShots([]) },
    ];
    const seen = run(frames);
    expectPlaces(seen.begun[0], [behind(A), behind(B)], "5000");
    expectPlaces(seen.begun[1], [behind(B)], "5040");
    expectPlaces(seen.begun[2], [behind(B)], "5080");
    expect(seen.begun.slice(3).every((b) => b.length === 0)).toBe(true);
    // A's puff of 5000 runs until 5150.
    const hasA = (r: readonly Puff[]) =>
      r.some((p) => p.from === 5000 && samePlace(p, behind(A)));
    expect(seen.frames.map(hasA)).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
    // At 5160 only B's puffs of 5040 and 5080 are left.
    expect(seen.frames[6].map((p) => p.from)).toEqual([5040, 5080]);
  });
});

describe("3 Presentation: Air puffs behind a Mazerat's shot — in a whole game", () => {
  it("at each frame that passes a mark, one puff per Mazerat's shot after the frame's ticks, behind where it is drawn; none at the other frames", () => {
    let state = createGame(31, "Z9");
    let carried = 0;
    let puffs: view.Puffs | undefined;
    let prev: number | undefined;
    let now = 1000;
    const first = now;
    let given = 0;
    let fresh = 0;
    const byFrom = new Map<number, Puff[]>();
    for (let frame = 0; frame < 1200; frame++) {
      const gap = [16, 17, 17][frame % 3];
      const before = state;
      const next = advance(state, NO_INPUT, carried, frame === 0 ? 0 : gap);
      state = next.state;
      carried = next.carriedMs;
      if (frame > 0) now += gap;
      const alpha = carried / TICK_MS;
      puffs = view.puffsAt(puffs, state, alpha, now, false);
      const begun = puffs.running.filter((p) => p.from === now);
      const gives = passesMark(first, prev, now);
      if (gives) {
        expectPlaces(
          begun,
          state.mazeratShots.map((_, i) => placeOf(state, alpha, i)),
          `frame ${frame}`,
        );
        given += begun.length;
        // Shots that appeared in this frame's ticks get puffs too.
        fresh +=
          state.mazeratShots.length - before.mazeratShots.length > 0 ? 1 : 0;
      } else {
        expect(begun, `frame ${frame}: passes no mark`).toEqual([]);
      }
      byFrom.set(now, begun);
      // Every puff running is as it began.
      for (const p of puffs.running) {
        expect(
          byFrom.get(p.from)?.some((q) => q.x === p.x && q.y === p.y),
          `frame ${frame}: the puff of ${p.from} stays where it began`,
        ).toBe(true);
        expect(now - p.from).toBeLessThan(PUFF_MS);
      }
      prev = now;
    }
    expect(given, "guard: puffs given").toBeGreaterThan(300);
    expect(
      fresh,
      "guard: frames with new shots that pass a mark",
    ).toBeGreaterThan(5);
  });
});

describe("3 Presentation: Air puffs behind a Mazerat's shot — dropped on a new game", () => {
  it("a new game's puffs start from none: its first frame has only its own puffs, at its own time", () => {
    const old = run(steady(TWO, 8));
    expect(old.frames.at(-1)?.length, "guard: puffs running").toBeGreaterThan(
      0,
    );
    const fresh = withShots([shot(10, 20, 0, 1)], [], createGame(22, "M1"));
    const first = view.puffsAt(undefined, fresh, 0, 6000, false);
    expect(first.running.map((p) => p.from)).toEqual([6000]);
    expectPlaces(first.running, [{ x: 11, y: 20.5 }], "the new game's");
    // A new game with no shots: none at all.
    expect(
      view.puffsAt(undefined, createGame(22, "M1"), 0, 6000, false).running,
    ).toEqual([]);
  });
});

// ===========================================================================================
// drawGame and puffs.

interface Given {
  readonly x: number;
  readonly y: number;
  readonly ms: number;
}

interface GivenSpark extends Given {
  readonly horizontal: boolean;
  readonly offsets: readonly number[];
}

const LOOKS = sprites.startLooks(1);

function drawGame(
  state: GameState,
  puffs?: readonly Given[],
  sparks: readonly GivenSpark[] = [],
): Op[] {
  return record((ctx) => {
    if (puffs === undefined)
      view.drawGame(ctx, state, 0, LOOKS, [], undefined, [], sparks);
    else view.drawGame(ctx, state, 0, LOOKS, [], undefined, [], sparks, puffs);
  });
}

// Spec 3: with the Vermazer standing at `v`, the view's top-left cell is 38 columns left of
// and 20 rows above it, drawn below the HUD row: the canvas point of the maze point `p`.
function canvasAt(v: Point, p: Point): Point {
  const col = mod(p.x - (v.x - 38) + 10, WIDTH) - 10;
  const row = mod(p.y - (v.y - 20) + 10, HEIGHT) - 10;
  return { x: col * CELL, y: (row + 1) * CELL };
}

// The game M with the Vermazer standing at `at`.
function standingAt(at: Point, state: GameState = M): GameState {
  return { ...state, vermazer: { ...state.vermazer, x: at.x, y: at.y } };
}

// Three blocks right and three down from the start: a view that does not cross a maze edge.
const INSIDE = standingAt({ x: M.vermazer.x + 48, y: M.vermazer.y + 36 });
const V = INSIDE.vermazer;

// The ops that drawGame with `puffs` draws beyond those it draws without them: where they
// start, and that they are the puffs, each drawPuff at 16 px per cell on its place, in the
// order given; everything else as without them.
function puffsDrawn(
  state: GameState,
  puffs: readonly Given[],
  centres: readonly Point[],
  sparks: readonly GivenSpark[] = [],
): number {
  const without = drawGame(state, [], sparks);
  const withThem = drawGame(state, puffs, sparks);
  const want = puffs.flatMap((p, i) => puff(p.ms, centres[i]));
  expect(want.length, "guard: the puffs draw").toBeGreaterThan(0);
  expect(withThem.length - without.length, "drawGame draws the puffs").toBe(
    want.length,
  );
  let start = 0;
  while (start < without.length && sameValue(withThem[start], without[start])) {
    start++;
  }
  expect(
    sameValue(withThem.slice(start, start + want.length), want),
    "each puff is drawPuff on its place at 16 px per cell, in order",
  ).toBe(true);
  expect(
    sameValue(withThem.slice(start + want.length), without.slice(start)),
    "everything else is drawn as without the puffs",
  ).toBe(true);
  return start;
}

describe("3 Presentation: Air puffs behind a Mazerat's shot — drawGame draws the puffs running", () => {
  it("a puff is drawn centred on its place in the view, at its time", () => {
    for (const [dx, dy, ms] of [
      [0, 0, 0],
      [5.5, 3, 75],
      [-10.25, -7.75, 149],
      [20.354, 9.646, 40],
    ]) {
      const p = { x: V.x + dx, y: V.y + dy };
      puffsDrawn(INSIDE, [{ ...p, ms }], [canvasAt(V, p)]);
    }
  });

  it("two puffs are both drawn, in the order given", () => {
    const a = { x: V.x + 3.5, y: V.y + 1 };
    const b = { x: V.x - 4, y: V.y + 2.25 };
    puffsDrawn(
      INSIDE,
      [
        { ...a, ms: 10 },
        { ...b, ms: 120 },
      ],
      [canvasAt(V, a), canvasAt(V, b)],
    );
  });

  it("across a maze edge, given wrapped or not", () => {
    // The start view crosses the maze's corner.
    const start = M.vermazer;
    const origin = view.viewOrigin(M.maze, start);
    expect(
      origin.x + 80 > WIDTH && origin.y + 44 > HEIGHT,
      "guard: the view crosses both maze edges",
    ).toBe(true);
    for (const p of [
      { x: 0.25, y: 0.5 },
      { x: 255.75, y: 239.5 },
      { x: 0.5, y: 239.75 },
      { x: 255.5, y: 0.25 },
    ]) {
      for (const given of [
        p,
        { x: p.x + WIDTH, y: p.y - HEIGHT },
        { x: p.x - WIDTH, y: p.y + HEIGHT },
      ]) {
        puffsDrawn(M, [{ ...given, ms: 30 }], [canvasAt(start, p)]);
      }
    }
  });

  it("from 150 ms nothing is drawn; with no puffs drawGame draws as before", () => {
    const p = { x: V.x + 6, y: V.y - 3 };
    const without = drawGame(INSIDE);
    puffsDrawn(INSIDE, [{ ...p, ms: 149 }], [canvasAt(V, p)]);
    for (const ms of [150, 151, 400]) {
      expect(
        sameValue(visible(drawGame(INSIDE, [{ ...p, ms }])), visible(without)),
        `at ${ms} ms`,
      ).toBe(true);
    }
    expect(sameValue(drawGame(INSIDE, []), without)).toBe(true);
  });

  it("drawn right after the sparks and before the nests", () => {
    // A nest in the Vermazer's room, below and right of it.
    const at = { x: V.x + 6, y: V.y + 4 };
    expect(fits(INSIDE.maze, { ...at, width: 4, height: 4 }), "guard").toBe(
      true,
    );
    const state: GameState = {
      ...INSIDE,
      nests: [{ ...INSIDE.nests[0], x: at.x, y: at.y, hits: 0 }],
    };
    // A spark on a wall cell of the view: the view's walls are found from the maze.
    const origin = view.viewOrigin(state.maze, V);
    let wallCell: Point | undefined;
    for (let row = 2; row < 40 && wallCell === undefined; row++) {
      for (let col = 2; col < 76; col++) {
        const p = { x: origin.x + col, y: origin.y + row };
        if (state.maze.cells[p.y * WIDTH + p.x] === "wall") {
          wallCell = p;
          break;
        }
      }
    }
    if (wallCell === undefined) throw new Error("No wall cell in the view");
    const sparks: GivenSpark[] = [
      { ...wallCell, horizontal: true, offsets: [0.1, -0.1, 0.2], ms: 10 },
    ];
    const withSparks = drawGame(state, [], sparks);
    const nest = withSparks.findIndex((o) => o.colour === NEST_FIRST_STAGE);
    expect(nest, "guard: the nest is drawn").toBeGreaterThan(0);
    expect(
      withSparks[nest - 1]?.colour,
      "guard: the spark is drawn right before the nest",
    ).toBe(SPARK_WHITE);
    const p = { x: V.x + 2.5, y: V.y + 5 };
    const start = puffsDrawn(
      state,
      [{ ...p, ms: 20 }],
      [canvasAt(V, p)],
      sparks,
    );
    expect(start, "right after the sparks, right before the nest").toBe(nest);
  });

  it("with no sparks, right after the walls and the maze guide (at A-E)", () => {
    let guided: GameState | undefined;
    for (let seed = 1; seed < 400 && guided === undefined; seed++) {
      const game = createGame(seed, "A1");
      if (mazeGuide(game) !== undefined) guided = game;
    }
    if (guided === undefined) throw new Error("No game with a guide");
    const without = drawGame(guided, []);
    const glow = without.filter((o) => o.op === "stroke" && o.colour === GLOW);
    expect(glow.length, "guard: the guide is drawn").toBeGreaterThan(0);
    const v = guided.vermazer;
    const p = { x: v.x + 7, y: v.y + 1.5 };
    const start = puffsDrawn(guided, [{ ...p, ms: 10 }], [canvasAt(v, p)]);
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

  it("under a Mazerat's shot: the shot is drawn after its puffs", () => {
    const s = shot(V.x + 10, V.y + 2, 1, 0);
    const state = withShots([s], [], INSIDE);
    const p = behind(s);
    const start = puffsDrawn(state, [{ ...p, ms: 0 }], [canvasAt(V, p)]);
    const ops = drawGame(state, [{ ...p, ms: 0 }]);
    const arrow = ops.findIndex((o) => o.colour === "#8dffa6");
    expect(arrow, "guard: the shot is drawn").toBeGreaterThan(-1);
    expect(start).toBeLessThan(arrow);
  });

  it("also when the game is won and when it is over", () => {
    const p = { x: V.x + 6.5, y: V.y + 2 };
    const won: GameState = { ...INSIDE, nests: [], cleared: true };
    const over: GameState = { ...INSIDE, lives: 0, respawn: 1, gameOver: true };
    puffsDrawn(won, [{ ...p, ms: 60 }], [canvasAt(V, p)]);
    puffsDrawn(over, [{ ...p, ms: 60 }], [canvasAt(V, p)]);
  });

  it("drawing changes nothing in the game or the puffs given", () => {
    const p = { x: V.x + 6.5, y: V.y + 2 };
    const puffs = [{ ...p, ms: 60 }];
    const copies = structuredClone({ state: INSIDE, puffs });
    puffsDrawn(INSIDE, puffs, [canvasAt(V, p)]);
    expect({ state: INSIDE, puffs }).toEqual(copies);
    expect(step(INSIDE, NO_INPUT)).toEqual(step(copies.state, NO_INPUT));
  });
});

describe("3 Presentation: Air puffs behind a Mazerat's shot — they never change what the rules read or a replay", () => {
  it("a game played with puffs made and drawn every frame ends as the same game played without them", () => {
    const inputs: InputState[] = [
      NO_INPUT,
      { ...NO_INPUT, moveX: 1 },
      { ...NO_INPUT, fireX: -1 },
      { ...NO_INPUT, moveY: 1, fireY: 1 },
    ];
    const play = (
      withPuffs: boolean,
    ): { last: GameState; trail: [number, number][] } => {
      let state = createGame(31, "Z9");
      let carried = 0;
      let puffs: view.Puffs | undefined;
      const trail: [number, number][] = [];
      for (let frame = 0; frame < 900; frame++) {
        const input = inputs[Math.floor(frame / 40) % inputs.length];
        const next = advance(state, input, carried, 1000 / 60);
        state = next.state;
        carried = next.carriedMs;
        if (withPuffs) {
          const alpha = carried / TICK_MS;
          const now = 1000 + frame * (1000 / 60);
          puffs = view.puffsAt(puffs, state, alpha, now, frame % 200 > 180);
          const running = puffs.running.map((p) => ({
            x: p.x,
            y: p.y,
            ms: now - p.from,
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
    const puffed = play(true);
    expect(puffed.trail).toEqual(plain.trail);
    expect(puffed.last).toEqual(plain.last);
  });
});
