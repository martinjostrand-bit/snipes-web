import { afterEach, describe, expect, it, vi } from "vitest";
import { createGrid, type Grid, type Point } from "../../src/core/grid";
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

// Spec 2.3, 3 (Nest explosion) and 9.1 WP 24: a destroyed nest is drawn exploding for 600 ms.
//
// The explosion is drawn and found by plain functions in src/render/view.ts:
//
// - `drawExplosion(ctx, ms)`: draws one explosion as it looks `ms` milliseconds after it began
//   (3), centred on (0, 0) of the context's current transform, one unit of which is one cell.
//   The caller translates to the explosion's centre and scales by the pixels per cell (16 in
//   the game, 12 on the celebration screen, 3.4). It draws nothing from 600 ms on. How it looks
//   depends only on `ms`: the page calls it with each explosion's time.
// - `nestExplosions(before, after)`: the explosions that the ticks the page ran for a frame
//   start (3): for each nest in `before`, the state before the frame's ticks, that is no longer
//   in `after`, the state after the last of them, the centre of its 4 x 4 cells, in maze cells
//   (a nest's position is its top-left cell, so the centre is 2 cells right and 2 down from
//   it). The centre is compared here with wrap-around, so it may be given wrapped into the
//   maze or not. The order of the centres does not matter. It does not change the states.
// - `drawGame(ctx, state, alpha, looks, explosions)`: as before (tests/unit/looks.test.ts),
//   with an optional fifth argument, the explosions running, each `{ x, y, ms }`: its centre
//   in maze cells, as `nestExplosions` gives it, and its time in ms. Each is drawn with
//   `drawExplosion`, at 16 px per cell, centred on its place in the view, with wrap-around,
//   after the walls and the nests and before the Mazerats, ghosts, Vermazer and shots, also
//   when the game is won or over (the won and game-over panels are drawn over the game).
//   Without explosions it draws what it drew before.
//
// The explosion, with u = ms / 600 and sizes in cells, in drawing order:
//
// - Ring: a circle stroked 0.25 cells wide in #f03c3c, radius 1 + 3 (1 - (1 - u)^2), opacity
//   1 - u.
// - Shards: 8 squares 0.5 x 0.5 cells, corner radius 0.08 cells, one heading out in each of the
//   8 directions, its centre 1 + 3.5 (1 - (1 - u)^2) cells from the explosion's centre, turned
//   about its own centre by 360 u degrees, clockwise (on screen) for the straight directions
//   and anticlockwise for the diagonals. Colour, by 100 ms: #f03c3c, #f08c20, #40c040,
//   #30d0d0, #f03c3c, #f08c20. Opacity 1 until 400 ms, then falling linearly to 0 at 600 ms.
// - Flash, for the first 150 ms only: a filled disc #e8eef5 at the centre, radius
//   1.5 (1 - ms / 150) cells.
//
// How it is drawn, as the recording context below sees it: the ring with `arc` (or `ellipse`
// with equal radii) over a whole turn and `stroke`; each shard with `roundRect` (one radius)
// or, for a radius of 0, `rect`, under whatever rotation, and `fill`; the flash with `arc` and
// `fill`. A part's opacity is the context's `globalAlpha` times the alpha of its colour (a
// colour may be #rrggbb, #rrggbbaa, rgb() or rgba()). Flat colours only: no gradient,
// pattern, shadow or filter. A square turned by a whole quarter turn is the same square, so a
// shard's turn is compared modulo 90 degrees.

const CELL = 16;
const CLOSE = 1e-6;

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

// --- The explosion's parts ------------------------------------------------------------------

interface Part<S extends Sub["kind"]> {
  readonly op: Op;
  readonly index: number;
  readonly sub: Extract<Sub, { kind: S }>;
}

interface Parts {
  readonly ring: Part<"arc">[];
  readonly shards: Part<"box">[];
  readonly flash: Part<"arc">[];
  /** Anything else visible. */
  readonly other: string[];
}

// The visible parts of a drawing: what is drawn with an opacity above 0.
function partsOf(ops: readonly Op[]): Parts {
  const parts: Parts = { ring: [], shards: [], flash: [], other: [] };
  ops.forEach((op, index) => {
    if (!(op.alpha > 0)) return;
    for (const sub of op.subs) {
      if (sub.kind === "line" && sub.points.length < 2) continue;
      if (op.op === "stroke" && sub.kind === "arc") {
        parts.ring.push({ op, index, sub });
      } else if (op.op === "fill" && sub.kind === "box") {
        parts.shards.push({ op, index, sub });
      } else if (op.op === "fill" && sub.kind === "arc") {
        if (sub.r > 0) parts.flash.push({ op, index, sub });
      } else {
        parts.other.push(`${op.op} of a ${sub.kind} in ${op.colour}`);
      }
    }
  });
  return parts;
}

// One explosion `ms` after it began, centred on `centre` (canvas pixels), at `px` per cell.
function explosion(ms: number, centre: Point = C, px = CELL): Op[] {
  return record((ctx) => {
    ctx.translate(centre.x, centre.y);
    ctx.scale(px, px);
    view.drawExplosion(ctx, ms);
  });
}

const C: Point = { x: 500, y: 300 };

// Spec 3: the shards' colours, by 100 ms.
const SHARD_COLOURS = [
  "#f03c3c",
  "#f08c20",
  "#40c040",
  "#30d0d0",
  "#f03c3c",
  "#f08c20",
];

// The 8 directions, clockwise from up; the diagonals are the odd ones.
const DIRECTIONS: readonly Point[] = [
  { x: 0, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: 0 },
  { x: -1, y: -1 },
];

function near(a: number, b: number, eps = CLOSE): boolean {
  return Math.abs(a - b) <= eps;
}

function expectNear(got: number, want: number, what: string): void {
  expect(near(got, want), `${what}: ${got}, want ${want}`).toBe(true);
}

// The difference of two angles in degrees, modulo a quarter turn, from 0 to 45.
function quarterTurnApart(a: number, b: number): number {
  const d = (((a - b) % 90) + 90) % 90;
  return Math.min(d, 90 - d);
}

// What 3 gives at `ms`, in cells and degrees.
function expected(ms: number) {
  const u = ms / 600;
  const out = 1 - (1 - u) ** 2;
  return {
    ringRadius: 1 + 3 * out,
    ringOpacity: 1 - u,
    shardDistance: 1 + 3.5 * out,
    shardTurn: 360 * u,
    shardColour: SHARD_COLOURS[Math.floor(ms / 100)],
    shardOpacity: ms < 400 ? 1 : (600 - ms) / 200,
    flashRadius: ms < 150 ? 1.5 * (1 - ms / 150) : undefined,
  };
}

// Checks every part of the explosion drawn `ms` after it began, centred on C, at `px` per cell,
// against the values given (in cells, degrees and opacities).
function expectExplosion(
  ms: number,
  want: {
    ringRadius: number;
    ringOpacity: number;
    shardDistance: number;
    shardTurn: number;
    shardColour: string;
    shardOpacity: number;
    flashRadius: number | undefined;
  },
  px = CELL,
): void {
  const at = `at ${ms} ms`;
  const parts = partsOf(explosion(ms, C, px));
  expect(parts.other, `${at}: nothing else is drawn`).toEqual([]);

  // The ring.
  expect(parts.ring, `${at}: one ring`).toHaveLength(1);
  const [ring] = parts.ring;
  expect(ring.sub.whole, `${at}: the ring is a whole circle`).toBe(true);
  expectNear(ring.sub.x, C.x, `${at}: ring centre x`);
  expectNear(ring.sub.y, C.y, `${at}: ring centre y`);
  expectNear(ring.sub.r, want.ringRadius * px, `${at}: ring radius`);
  expectNear(ring.op.width, 0.25 * px, `${at}: ring width`);
  expect(ring.op.colour, `${at}: ring colour`).toBe("#f03c3c");
  expectNear(ring.op.alpha, want.ringOpacity, `${at}: ring opacity`);

  // The shards, one heading out in each direction.
  expect(parts.shards, `${at}: 8 shards`).toHaveLength(8);
  const unmatched = [...parts.shards];
  DIRECTIONS.forEach((dir, k) => {
    const diagonal = k % 2 === 1;
    const length = Math.hypot(dir.x, dir.y);
    const centre = {
      x: C.x + (dir.x / length) * want.shardDistance * px,
      y: C.y + (dir.y / length) * want.shardDistance * px,
    };
    const what = `${at}: the shard heading (${dir.x}, ${dir.y})`;
    const i = unmatched.findIndex(
      (s) => near(s.sub.x, centre.x) && near(s.sub.y, centre.y),
    );
    expect(
      i,
      `${what}: none centred on (${centre.x}, ${centre.y}); shards at ${parts.shards
        .map((s) => `(${s.sub.x}, ${s.sub.y})`)
        .join(" ")}`,
    ).toBeGreaterThanOrEqual(0);
    const [shard] = unmatched.splice(i, 1);
    expectNear(shard.sub.w, 0.5 * px, `${what}: width`);
    expectNear(shard.sub.h, 0.5 * px, `${what}: height`);
    expectNear(shard.sub.r, 0.08 * px, `${what}: corner radius`);
    const turn = diagonal ? -want.shardTurn : want.shardTurn;
    expect(
      quarterTurnApart(shard.sub.angle, turn),
      `${what}: turned ${shard.sub.angle} degrees, want ${turn} (${diagonal ? "anticlockwise" : "clockwise"})`,
    ).toBeLessThan(1e-6);
    expect(shard.op.colour, `${what}: colour`).toBe(want.shardColour);
    expectNear(shard.op.alpha, want.shardOpacity, `${what}: opacity`);
  });

  // The flash.
  if (want.flashRadius === undefined || want.flashRadius === 0) {
    expect(parts.flash, `${at}: no flash`).toEqual([]);
  } else {
    expect(parts.flash, `${at}: one flash`).toHaveLength(1);
    const [flash] = parts.flash;
    expect(flash.sub.whole, `${at}: the flash is a whole disc`).toBe(true);
    expectNear(flash.sub.x, C.x, `${at}: flash centre x`);
    expectNear(flash.sub.y, C.y, `${at}: flash centre y`);
    expectNear(flash.sub.r, want.flashRadius * px, `${at}: flash radius`);
    expect(flash.op.colour, `${at}: flash colour`).toBe("#e8eef5");
    expectNear(flash.op.alpha, 1, `${at}: flash opacity`);
  }
}

// ===========================================================================================

describe("3 Presentation: Nest explosion — its parts at chosen times", () => {
  // Values worked out by hand from the formulas in 3, in cells, degrees and opacities.
  it("at 0 ms: ring radius 1, opacity 1; shards 1 cell out, not turned, #f03c3c; flash radius 1.5", () => {
    expectExplosion(0, {
      ringRadius: 1,
      ringOpacity: 1,
      shardDistance: 1,
      shardTurn: 0,
      shardColour: "#f03c3c",
      shardOpacity: 1,
      flashRadius: 1.5,
    });
  });

  it("at 60 ms (u = 0.1): ring radius 1.57, opacity 0.9; shards 1.665 out, turned 36 degrees each way; flash radius 0.9", () => {
    expectExplosion(60, {
      ringRadius: 1.57,
      ringOpacity: 0.9,
      shardDistance: 1.665,
      shardTurn: 36,
      shardColour: "#f03c3c",
      shardOpacity: 1,
      flashRadius: 0.9,
    });
  });

  it("at 120 ms (u = 0.2): ring radius 2.08; shards 2.26 out, turned 72 degrees, #f08c20; flash radius 0.3", () => {
    expectExplosion(120, {
      ringRadius: 2.08,
      ringOpacity: 0.8,
      shardDistance: 2.26,
      shardTurn: 72,
      shardColour: "#f08c20",
      shardOpacity: 1,
      flashRadius: 0.3,
    });
  });

  it("at 300 ms (u = 0.5): ring radius 3.25, opacity 0.5; shards 3.625 out, #30d0d0; no flash", () => {
    expectExplosion(300, {
      ringRadius: 3.25,
      ringOpacity: 0.5,
      shardDistance: 3.625,
      shardTurn: 180,
      shardColour: "#30d0d0",
      shardOpacity: 1,
      flashRadius: undefined,
    });
  });

  it("at 450 ms (u = 0.75): ring radius 3.8125, opacity 0.25; shards 4.28125 out, #f03c3c, opacity 0.75", () => {
    expectExplosion(450, {
      ringRadius: 3.8125,
      ringOpacity: 0.25,
      shardDistance: 4.28125,
      shardTurn: 270,
      shardColour: "#f03c3c",
      shardOpacity: 0.75,
      flashRadius: undefined,
    });
  });

  it("at 540 ms (u = 0.9): ring radius 3.97, opacity 0.1; shards 4.465 out, turned 324 degrees each way, #f08c20, opacity 0.3", () => {
    expectExplosion(540, {
      ringRadius: 3.97,
      ringOpacity: 0.1,
      shardDistance: 4.465,
      shardTurn: 324,
      shardColour: "#f08c20",
      shardOpacity: 0.3,
      flashRadius: undefined,
    });
  });

  it("at every 7.5 ms from 0 to 597.5 ms, and at fractions of a ms, as the formulas in 3 give", () => {
    const times = [
      ...Array.from({ length: 80 }, (_, i) => i * 7.5),
      0.25,
      16.6667,
      149.999,
      333.3333,
      599.999,
    ];
    for (const ms of times) expectExplosion(ms, expected(ms));
  });

  it("follows the context's transform: at 12 px per cell (3.4) every size is 12 px per cell", () => {
    for (const ms of [0, 60, 300, 540]) {
      expectExplosion(ms, expected(ms), 12);
    }
  });
});

describe("3 Presentation: Nest explosion — the shards' colour for each 100 ms and their opacity", () => {
  const shards = (ms: number) => partsOf(explosion(ms)).shards;

  it("take the nest colour stages backwards, changing every 100 ms: #f03c3c, #f08c20, #40c040, #30d0d0, #f03c3c, #f08c20", () => {
    for (const [ms, colour] of [
      [0, "#f03c3c"],
      [50, "#f03c3c"],
      [99.99, "#f03c3c"],
      [100, "#f08c20"],
      [199.99, "#f08c20"],
      [200, "#40c040"],
      [299.99, "#40c040"],
      [300, "#30d0d0"],
      [399.99, "#30d0d0"],
      [400, "#f03c3c"],
      [499.99, "#f03c3c"],
      [500, "#f08c20"],
      [599.99, "#f08c20"],
    ] as const) {
      const all = shards(ms);
      expect(all, `at ${ms} ms`).toHaveLength(8);
      for (const s of all) expect(s.op.colour, `at ${ms} ms`).toBe(colour);
    }
  });

  it("all 8 have opacity 1 until 400 ms, then falling linearly to 0 at 600 ms", () => {
    for (const [ms, opacity] of [
      [0, 1],
      [250, 1],
      [399.99, 1],
      [400, 1],
      [450, 0.75],
      [500, 0.5],
      [550, 0.25],
      [590, 0.05],
    ] as const) {
      const all = shards(ms);
      expect(all, `at ${ms} ms`).toHaveLength(8);
      for (const s of all) expectNear(s.op.alpha, opacity, `at ${ms} ms`);
    }
  });

  it("the straight shards turn clockwise and the diagonal ones anticlockwise, by 360 u degrees", () => {
    // At 60 ms the straight ones are turned 36 degrees clockwise and the diagonal ones 36
    // anticlockwise, which modulo a quarter turn is 54 clockwise: the two senses differ.
    const all = shards(60);
    expect(all).toHaveLength(8);
    const straight = all.filter(
      (s) => near(s.sub.x, C.x) || near(s.sub.y, C.y),
    );
    const diagonal = all.filter(
      (s) => !near(s.sub.x, C.x) && !near(s.sub.y, C.y),
    );
    expect(straight).toHaveLength(4);
    expect(diagonal).toHaveLength(4);
    for (const s of straight) {
      expect(quarterTurnApart(s.sub.angle, 36)).toBeLessThan(1e-6);
    }
    for (const s of diagonal) {
      expect(quarterTurnApart(s.sub.angle, 54)).toBeLessThan(1e-6);
    }
  });
});

describe("3 Presentation: Nest explosion — the flash and the end", () => {
  it("the flash shrinks linearly from radius 1.5 cells and ends at 150 ms", () => {
    for (const [ms, cells] of [
      [0, 1.5],
      [30, 1.2],
      [75, 0.75],
      [140, 0.1],
      [149, 0.01],
    ] as const) {
      const flash = partsOf(explosion(ms)).flash;
      expect(flash, `at ${ms} ms`).toHaveLength(1);
      expectNear(flash[0].sub.r, cells * CELL, `flash radius at ${ms} ms`);
    }
    for (const ms of [150, 150.5, 200, 400]) {
      expect(partsOf(explosion(ms)).flash, `at ${ms} ms`).toEqual([]);
    }
  });

  it("nothing is drawn from 600 ms on", () => {
    for (const ms of [600, 600.001, 601, 650, 1000, 60_000]) {
      const visible = explosion(ms).filter((op) => op.alpha > 0);
      expect(visible, `at ${ms} ms`).toEqual([]);
    }
  });

  it("the parts are drawn in order: the ring, then the shards, then the flash", () => {
    for (const ms of [0, 60, 149]) {
      const parts = partsOf(explosion(ms));
      const ring = Math.max(...parts.ring.map((p) => p.index));
      const shardsFrom = Math.min(...parts.shards.map((p) => p.index));
      const shardsTo = Math.max(...parts.shards.map((p) => p.index));
      const flash = Math.min(...parts.flash.map((p) => p.index));
      expect(ring, `at ${ms} ms`).toBeLessThan(shardsFrom);
      expect(shardsTo, `at ${ms} ms`).toBeLessThan(flash);
    }
  });

  it("flat colours only: no gradient, pattern, shadow or filter", () => {
    for (const ms of [0, 60, 120, 300, 450, 599]) {
      const ops = explosion(ms);
      expect(ops.length, `at ${ms} ms`).toBeGreaterThan(0);
      for (const op of ops) expect(op.flat, `at ${ms} ms`).toBe(true);
    }
  });
});

describe("3 Presentation: Nest explosion — the explosion function depends only on the time given to it", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("the same time draws the same, whatever was drawn before and in whatever order", () => {
    const first = explosion(260);
    for (const ms of [0, 590, 100, 700, 30]) explosion(ms);
    expect(explosion(260)).toEqual(first);
    const backwards = [500, 400, 300, 200, 100, 0].map((ms) => explosion(ms));
    const forwards = [0, 100, 200, 300, 400, 500].map((ms) => explosion(ms));
    expect(backwards.reverse()).toEqual(forwards);
  });

  it("reads no clock and no random numbers", () => {
    const random = vi.spyOn(Math, "random");
    const now = vi.spyOn(Date, "now");
    const perf = vi.spyOn(performance, "now");
    for (const ms of [0, 60, 150, 300, 599, 600]) explosion(ms);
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
// Which explosions a frame's ticks start.

type Nest = GameState["nests"][number];
type Shot = GameState["shots"][number];
type Mazerat = GameState["mazerats"][number];
type Ghost = GameState["ghosts"][number];
type Axis = InputState["moveX"];

const NEVER = Number.MAX_SAFE_INTEGER; // a wait that never runs out
const SIZE = 320;

const field: Grid = createGrid(SIZE, SIZE, () => "open");

function nest(x: number, y: number, hits = 0): Nest {
  return { x, y, hits, wait: NEVER };
}

function shot(x: number, y: number, dx: Axis = 0, dy: Axis = 1): Shot {
  return { x, y, dx, dy };
}

// Two nests far from everything that never spawn, so the level goes on.
const FAR_NESTS = [nest(280, 280), nest(280, 200)];

interface Setup {
  readonly skill?: string;
  readonly vermazer?: Point;
  readonly nests?: readonly Nest[];
  readonly mazerats?: readonly Mazerat[];
  readonly ghosts?: readonly Ghost[];
  readonly shots?: readonly Shot[];
  readonly mazeratShots?: readonly Shot[];
}

// A game on an open 320 x 320 field, with the Vermazer at (100, 100) (or where given) and only
// the entities given.
function arena(setup: Setup = {}): GameState {
  const game = createGame(1, setup.skill ?? "A1");
  return {
    ...game,
    maze: field,
    vermazer: {
      ...game.vermazer,
      ...(setup.vermazer ?? { x: 100, y: 100 }),
      wait: 0,
    },
    nests: setup.nests ?? FAR_NESTS,
    mazerats: setup.mazerats ?? [],
    ghosts: setup.ghosts ?? [],
    shots: setup.shots ?? [],
    mazeratShots: setup.mazeratShots ?? [],
    nextId: 100_000,
  };
}

function run(state: GameState, ticks: number, input = NO_INPUT): GameState[] {
  const states: GameState[] = [];
  let current = state;
  for (let i = 0; i < ticks; i++) {
    current = step(current, input);
    states.push(current);
  }
  return states;
}

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

// The centres `nestExplosions` gives, wrapped into the maze and sorted.
function centres(before: GameState, after: GameState): Point[] {
  return view
    .nestExplosions(before, after)
    .map((p) => ({ x: mod(p.x, SIZE), y: mod(p.y, SIZE) }))
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

describe("3 Presentation: Nest explosion — a nest destroyed in a frame's ticks starts one explosion", () => {
  it("a nest destroyed by the Vermazer's shot starts one, centred on its 4 x 4 cells", () => {
    const before = arena({
      nests: [...FAR_NESTS, nest(120, 110, 19)],
      shots: [shot(120, 110)],
    });
    const [after] = run(before, 1);
    expect(after.nests).toHaveLength(2);
    expect(centres(before, after)).toEqual([{ x: 122, y: 112 }]);
  });

  it("so does one destroyed by a Mazerat's shot, and one outside the view", () => {
    const before = arena({
      nests: [...FAR_NESTS, nest(200, 40, 19)],
      mazeratShots: [shot(200, 40)],
    });
    const [after] = run(before, 1);
    expect(after.nests).toHaveLength(2);
    expect(centres(before, after)).toEqual([{ x: 202, y: 42 }]);
  });

  it("across a maze edge: a nest whose cells wrap round is centred on its cells, with wrap-around", () => {
    for (const [at, hitAt, centre] of [
      // Its cells are columns 318, 319, 0 and 1: the centre is on the edge.
      [
        { x: 318, y: 100 },
        { x: 0, y: 100 },
        { x: 0, y: 102 },
      ],
      [
        { x: 100, y: 318 },
        { x: 100, y: 0 },
        { x: 102, y: 0 },
      ],
      [
        { x: 318, y: 318 },
        { x: 0, y: 0 },
        { x: 0, y: 0 },
      ],
      // Columns 317 to 0: the centre is left of the edge.
      [
        { x: 317, y: 50 },
        { x: 0, y: 50 },
        { x: 319, y: 52 },
      ],
      // Rows 319 to 2: the centre is below the edge.
      [
        { x: 50, y: 319 },
        { x: 50, y: 1 },
        { x: 52, y: 1 },
      ],
    ] as const) {
      const before = arena({
        nests: [...FAR_NESTS, nest(at.x, at.y, 19)],
        shots: [shot(hitAt.x, hitAt.y)],
      });
      const [after] = run(before, 1);
      expect(after.nests, `nest at (${at.x}, ${at.y})`).toHaveLength(2);
      expect(centres(before, after), `nest at (${at.x}, ${at.y})`).toEqual([
        centre,
      ]);
    }
  });

  it("two nests destroyed on the same tick start two", () => {
    const before = arena({
      nests: [...FAR_NESTS, nest(120, 110, 19), nest(40, 30, 19)],
      shots: [shot(120, 110), shot(40, 30)],
    });
    const [after] = run(before, 1);
    expect(after.nests).toHaveLength(2);
    expect(centres(before, after)).toEqual([
      { x: 42, y: 32 },
      { x: 122, y: 112 },
    ]);
  });

  it("two nests destroyed on different ticks of the frame start two, and each frame its own", () => {
    // One nest is hit on the first tick; the other by a shot that reaches it on a later step.
    const before = arena({
      nests: [...FAR_NESTS, nest(200, 40, 19), nest(120, 110, 19)],
      shots: [shot(200, 40), shot(117, 110, 1, 0)],
    });
    const ticked = run(before, 3);
    expect(ticked[0].nests).toHaveLength(3);
    expect(ticked[2].nests).toHaveLength(2);
    expect(centres(before, ticked[2])).toEqual([
      { x: 202, y: 42 },
      { x: 122, y: 112 },
    ]);
    expect(centres(before, ticked[0])).toEqual([{ x: 202, y: 42 }]);
    expect(centres(ticked[0], ticked[2])).toEqual([{ x: 122, y: 112 }]);
    // A nest destroyed in an earlier frame starts nothing more.
    expect(centres(ticked[2], run(ticked[2], 3)[2])).toEqual([]);
  });

  it("a nest that only took hits starts none", () => {
    for (const hits of [0, 5, 18]) {
      const before = arena({
        nests: [...FAR_NESTS, nest(120, 110, hits)],
        shots: [shot(120, 110)],
      });
      const [after] = run(before, 1);
      expect(after.nests[2].hits, `${hits} hits before`).toBe(hits + 1);
      expect(centres(before, after), `${hits} hits before`).toEqual([]);
    }
  });

  it("a frame with no destroyed nest, or with no tick, starts none", () => {
    const before = arena({ nests: [...FAR_NESTS, nest(120, 110, 19)] });
    expect(centres(before, before)).toEqual([]);
    expect(centres(before, run(before, 6)[5])).toEqual([]);
  });

  it("the last nest, destroyed on the tick that clears the level, starts one", () => {
    const before = arena({
      nests: [nest(120, 110, 19)],
      shots: [shot(120, 110)],
    });
    const [after] = run(before, 1);
    expect(after.cleared).toBe(true);
    expect(centres(before, after)).toEqual([{ x: 122, y: 112 }]);
  });

  it("does not change the game states", () => {
    const before = arena({
      nests: [...FAR_NESTS, nest(120, 110, 19)],
      shots: [shot(120, 110)],
    });
    const [after] = run(before, 1);
    const copies = structuredClone({ before, after });
    view.nestExplosions(before, after);
    expect({ before, after }).toEqual(copies);
  });
});

// ===========================================================================================
// drawGame and explosions.

interface Running {
  readonly x: number;
  readonly y: number;
  readonly ms: number;
}

function drawGame(
  state: GameState,
  explosions?: readonly Running[],
  alpha = 0,
): Op[] {
  const looks = sprites.startLooks(1);
  return record((ctx) => {
    if (explosions === undefined) view.drawGame(ctx, state, alpha, looks);
    else view.drawGame(ctx, state, alpha, looks, explosions);
  });
}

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

// The ring's centre in a run of ops that draw one explosion.
function ringCentre(ops: readonly Op[]): Point | undefined {
  for (const op of ops) {
    if (op.op !== "stroke") continue;
    const arc = op.subs.find((s) => s.kind === "arc");
    if (arc?.kind === "arc") return { x: arc.x, y: arc.y };
  }
  return undefined;
}

// Splits the ops that `drawGame` with `explosions` (all at the same `ms`) draws beyond those it
// draws without them into the explosions drawn, checking that they come as one block right
// after the first `prefix` ops, and that each is `drawExplosion` at 16 px per cell. Returns
// each one's centre on the canvas.
function explosionsDrawn(
  state: GameState,
  explosions: readonly Running[],
  prefix?: number,
): Point[] {
  const ms = explosions[0].ms;
  const without = drawGame(state);
  const withThem = drawGame(state, explosions);
  const extra = withThem.length - without.length;
  const one = explosion(ms, { x: 0, y: 0 }).length;
  expect(one, `an explosion at ${ms} ms draws something`).toBeGreaterThan(0);
  expect(
    extra % one,
    `drawGame draws ${extra} more ops with the explosions, not a whole number of explosions of ${one}`,
  ).toBe(0);
  // Where the block of explosions starts: the first op that differs.
  let start = 0;
  while (start < without.length && sameValue(withThem[start], without[start])) {
    start++;
  }
  if (prefix !== undefined) {
    expect(start, "the explosions start right after the walls and nests").toBe(
      prefix,
    );
  }
  expect(
    sameOps(withThem.slice(start + extra), without.slice(start)),
    "everything else is drawn as without the explosions",
  ).toBe(true);
  const block = withThem.slice(start, start + extra);
  const found: Point[] = [];
  for (let i = 0; i < block.length; i += one) {
    const chunk = block.slice(i, i + one);
    const centre = ringCentre(chunk);
    expect(centre, "each explosion has its ring").toBeDefined();
    if (centre === undefined) continue;
    expect(
      sameOps(chunk, explosion(ms, centre)),
      `the explosion at (${centre.x}, ${centre.y}) is drawExplosion at ${ms} ms, 16 px per cell`,
    ).toBe(true);
    found.push(centre);
  }
  return found;
}

// Checks that each of `want` (canvas pixels) is among the explosions drawn, and that every
// other one drawn is one of them shifted by whole maze widths or heights (wrap-around).
function expectCentres(
  found: readonly Point[],
  want: readonly Point[],
  maze: Grid,
): void {
  for (const w of want) {
    expect(
      found.some((f) => near(f.x, w.x) && near(f.y, w.y)),
      `an explosion centred on (${w.x}, ${w.y}); drawn at ${found
        .map((f) => `(${f.x}, ${f.y})`)
        .join(" ")}`,
    ).toBe(true);
  }
  for (const f of found) {
    expect(
      want.some(
        (w) =>
          near(mod(f.x - w.x, maze.width * CELL), 0) &&
          near(mod(f.y - w.y, maze.height * CELL), 0),
      ),
      `the explosion at (${f.x}, ${f.y}) is one of those given, with wrap-around`,
    ).toBe(true);
  }
}

// Spec 3: with the Vermazer standing at `v`, the view's top-left cell is 38 columns left of
// and 20 rows above it, drawn below the HUD row: a maze point's canvas pixel, for a point
// within a few cells of the view.
function canvasPoint(v: Point, p: Point, maze: Grid = field): Point {
  const col = mod(p.x - (v.x - 38) + 10, maze.width) - 10;
  const row = mod(p.y - (v.y - 20) + 10, maze.height) - 10;
  return { x: col * CELL, y: (row + 1) * CELL };
}

describe("3 Presentation: Nest explosion — drawGame draws the explosions running", () => {
  it("a nest destroyed in the view explodes centred on its 4 x 4 cells", () => {
    const before = arena({
      nests: [...FAR_NESTS, nest(120, 110, 19)],
      shots: [shot(120, 110)],
    });
    const [after] = run(before, 1);
    const [centre] = view.nestExplosions(before, after);
    const found = explosionsDrawn(after, [{ ...centre, ms: 120 }]);
    // (122, 112) is 60 columns and 32 rows into the view, which starts at (62, 80).
    expect(canvasPoint({ x: 100, y: 100 }, { x: 122, y: 112 })).toEqual({
      x: 960,
      y: 528,
    });
    expectCentres(found, [{ x: 960, y: 528 }], after.maze);
  });

  it("across a maze edge: the nest at the right edge explodes where its cells are drawn, near the left edge of the maze", () => {
    // The Vermazer at (10, 10): the view starts at (292, 310). The nest at (318, 2) covers
    // columns 318 to 1, its centre on the edge at x 0 (or 320), 28 columns into the view.
    const before = arena({
      vermazer: { x: 10, y: 10 },
      nests: [...FAR_NESTS, nest(318, 2, 19)],
      shots: [shot(0, 2)],
    });
    const [after] = run(before, 1);
    expect(after.nests).toHaveLength(2);
    const [centre] = view.nestExplosions(before, after);
    const found = explosionsDrawn(after, [{ ...centre, ms: 120 }]);
    expectCentres(found, [{ x: 28 * CELL, y: 15 * CELL }], after.maze);
  });

  it("an explosion centred just outside the view, on any side and across a maze edge, is drawn where it is, partly in the view", () => {
    for (const [v, centre, want] of [
      // Two columns left of the view, which starts at x 62.
      [
        { x: 100, y: 100 },
        { x: 60, y: 110 },
        { x: -2 * CELL, y: 31 * CELL },
      ],
      // Two columns right of it: the view is 80 wide.
      [
        { x: 100, y: 100 },
        { x: 144, y: 110 },
        { x: 82 * CELL, y: 31 * CELL },
      ],
      // Two rows above and below it: the view starts at y 80 and is 44 high.
      [
        { x: 100, y: 100 },
        { x: 110, y: 78 },
        { x: 48 * CELL, y: -1 * CELL },
      ],
      [
        { x: 100, y: 100 },
        { x: 110, y: 126 },
        { x: 48 * CELL, y: 47 * CELL },
      ],
      // The Vermazer at (10, 10): the view starts at (292, 310), across both edges.
      [
        { x: 10, y: 10 },
        { x: 290, y: 4 },
        { x: -2 * CELL, y: 15 * CELL },
      ],
      [
        { x: 10, y: 10 },
        { x: 20, y: 308 },
        { x: 48 * CELL, y: -1 * CELL },
      ],
      [
        { x: 10, y: 10 },
        { x: 319, y: 319 },
        { x: 27 * CELL, y: 10 * CELL },
      ],
    ] as const) {
      const state = arena({ vermazer: v });
      const found = explosionsDrawn(state, [{ ...centre, ms: 60 }]);
      expect(
        canvasPoint(v, centre),
        `centre (${centre.x}, ${centre.y})`,
      ).toEqual(want);
      expectCentres(found, [want], state.maze);
    }
  });

  it("two explosions are both drawn", () => {
    const before = arena({
      nests: [...FAR_NESTS, nest(120, 110, 19), nest(70, 90, 19)],
      shots: [shot(120, 110), shot(70, 90)],
    });
    const [after] = run(before, 1);
    const running = view
      .nestExplosions(before, after)
      .map((c) => ({ ...c, ms: 200 }));
    expect(running).toHaveLength(2);
    const found = explosionsDrawn(after, running);
    expectCentres(
      found,
      [
        { x: 60 * CELL, y: 33 * CELL },
        { x: 10 * CELL, y: 13 * CELL },
      ],
      after.maze,
    );
  });

  it("an explosion at 599 ms is still drawn; at 600 ms or later it draws nothing, and with no explosions drawGame draws as before", () => {
    const state = arena({ nests: [...FAR_NESTS, nest(120, 110, 3)] });
    const without = drawGame(state);
    expectCentres(
      explosionsDrawn(state, [{ x: 122, y: 112, ms: 599 }]),
      [{ x: 960, y: 528 }],
      state.maze,
    );
    expect(sameOps(drawGame(state, []), without)).toBe(true);
    for (const ms of [600, 750, 5000]) {
      const drawn = drawGame(state, [{ x: 122, y: 112, ms }]);
      const visible = (ops: Op[]) => ops.filter((op) => op.alpha > 0);
      expect(
        sameOps(visible(drawn), visible(without)),
        `an explosion at ${ms} ms`,
      ).toBe(true);
    }
  });

  it("explosions are drawn after the walls and the nests and before the Mazerats, ghosts, Vermazer and shots", () => {
    // A real maze at F1 (ghosts on, no maze guide, 3.3), with a nest, a Mazerat, a ghost, a
    // shot of each kind and the Vermazer in the view.
    const game = createGame(7, "F1");
    const v = game.vermazer;
    const full: GameState = {
      ...game,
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
      shots: [{ ...shot(v.x + 5, v.y + 1, 1, 0), number: 1 }],
      mazeratShots: [shot(v.x, v.y + 8, 0, 1)],
      nextId: 3,
    };
    // The same view with only the walls and the nests: no Mazerat, ghost or shot, and the
    // Vermazer out of play.
    const walls = drawGame({
      ...full,
      mazerats: [],
      ghosts: [],
      shots: [],
      mazeratShots: [],
      respawn: 60,
    });
    const strokes = (colour: string) =>
      walls.filter((op) => op.op === "stroke" && op.colour === colour).length;
    expect(strokes("#3d6ee8"), "the walls are drawn").toBeGreaterThan(0);
    expect(
      walls.some(
        (op) =>
          op.op === "stroke" &&
          op.colour === "#30d0d0" &&
          op.subs.some((s) => s.kind === "box"),
      ),
      "the nest is drawn",
    ).toBe(true);
    const without = drawGame(full);
    expect(
      sameOps(without.slice(0, walls.length), walls),
      "drawGame draws the floor, the walls and the nests first",
    ).toBe(true);
    const rest = without.slice(walls.length);
    for (const colour of ["#3ddc5a", "#35e0ff", "#9fdcff", "#8dffa6"]) {
      expect(
        rest.some((op) => op.colour === colour),
        `${colour} is drawn after the walls and nests`,
      ).toBe(true);
    }
    const centre = { x: v.x + 14, y: v.y - 6 };
    const found = explosionsDrawn(full, [{ ...centre, ms: 120 }], walls.length);
    expect(canvasPoint(v, centre, full.maze)).toEqual({
      x: 52 * CELL,
      y: 15 * CELL,
    });
    expectCentres(found, [{ x: 52 * CELL, y: 15 * CELL }], full.maze);
  });

  it("also when the game is won: the last nest, destroyed on the clearing tick, is drawn exploding", () => {
    const before = arena({
      nests: [nest(120, 110, 19)],
      shots: [shot(120, 110)],
    });
    const [after] = run(before, 1);
    expect(after.cleared).toBe(true);
    const [centre] = view.nestExplosions(before, after);
    for (const ms of [0, 300, 599]) {
      const found = explosionsDrawn(after, [{ ...centre, ms }]);
      expectCentres(found, [{ x: 960, y: 528 }], after.maze);
    }
  });

  it("also when the game is over", () => {
    const before = arena({
      nests: [...FAR_NESTS, nest(120, 110, 19)],
      shots: [shot(120, 110)],
    });
    const [after] = run(before, 1);
    const over: GameState = { ...after, lives: 0, respawn: 0, gameOver: true };
    const [centre] = view.nestExplosions(before, after);
    const found = explosionsDrawn(over, [{ ...centre, ms: 450 }]);
    expectCentres(found, [{ x: 960, y: 528 }], over.maze);
  });
});
