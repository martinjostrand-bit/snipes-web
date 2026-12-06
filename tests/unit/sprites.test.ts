import { describe, expect, it } from "vitest";
import type { Point } from "../../src/core/grid";
import {
  describeShape,
  recordingContext,
  sameShape,
  type Shape,
} from "../recorder";
// Namespace import, so that a missing export fails these tests one by one.
import * as sprites from "../../src/render/sprites";

// Spec 3 (Vermazer, Mazerat, Nest, ghost and shots; v0.25) and 9.1 WP 11c: the Vermazer, Mazerat and
// ghost sprites, checked with a recording 2D context (tests/recorder.ts) that lists every
// filled shape in canvas pixels, in the order it is filled.
//
// The sprites are drawn by plain functions in src/render/sprites.ts, each over its footprint
// whose top-left corner is the context's current origin, at 16 pixels per cell (3):
//
// - `drawVermazer(ctx, aim, look)` over the Vermazer's 4 x 4 cells (64 x 64 pixels). `aim` is the
//   last firing direction (`state.aim`: x and y each -1, 0 or 1, y down; (0, 0) before the
//   first shot); `look` is `{ blinking, brows }`: whether the eyes blink and whether the
//   eyebrows are shown.
// - `drawMazerat(ctx, dir, look)` over a Mazerat's 4 x 2 cells (64 x 32 pixels). `dir` is its
//   direction `{ dx, dy }` (a Mazerat will do); `look` is `{ blinking, mouthOpen }`.
// - `drawGhost(ctx, look)` over a ghost's 2 x 2 cells (32 x 32 pixels); `look` is
//   `{ blinking }`.
//
// Each shape of section 3 is given in a reference frame and drawn scaled uniformly to fit the
// footprint (or the Mazerat's face half) and centred on it, so the tests work out each shape's
// place, size and radius in pixels from the reference values. Rectangles are drawn with
// `rect`, `fillRect` or `roundRect` (one radius), polygons with `moveTo` and `lineTo`, all
// with flat colour fills only: no strokes, curves, gradients, alpha, shadows or filters
// (3: flat colours only).

const CELL = 16;

type Axis = -1 | 0 | 1;
type Dir = readonly [dx: Axis, dy: Axis];

// The 8 directions in the order of the sprite preview (4.3), with the arrow's turn (3).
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

const AIMS: readonly [name: string, aim: Point][] = [
  ...DIRECTIONS.map(([name, [x, y]]) => [name, { x, y }] as [string, Point]),
  ["before the first shot", { x: 0, y: 0 }],
];

// --- Reference frames --------------------------------------------------------------------

interface Frame {
  readonly scale: number;
  readonly left: number;
  readonly top: number;
}

// A reference frame `width` x `height` scaled uniformly to fit a box of `boxW` x `boxH`
// pixels at (`boxX`, `boxY`) and centred on it.
function fit(
  width: number,
  height: number,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
): Frame {
  const scale = Math.min(boxW / width, boxH / height);
  return {
    scale,
    left: boxX + (boxW - width * scale) / 2,
    top: boxY + (boxH - height * scale) / 2,
  };
}

function at(f: Frame, x: number, y: number): Point {
  return { x: f.left + f.scale * x, y: f.top + f.scale * y };
}

function rect(
  f: Frame,
  colour: string,
  x: number,
  y: number,
  w: number,
  h: number,
  r = 0,
): Shape {
  const p = at(f, x, y);
  return {
    kind: "rect",
    colour,
    x: p.x,
    y: p.y,
    w: f.scale * w,
    h: f.scale * h,
    r: f.scale * r,
  };
}

function poly(
  f: Frame,
  colour: string,
  ...points: (readonly [number, number])[]
): Shape {
  return { kind: "poly", colour, points: points.map(([x, y]) => at(f, x, y)) };
}

// --- Expected shapes -----------------------------------------------------------------------

// A shape the sprite must draw, by name. `group` is its bullet in the list of section 3, in
// drawing order; `after` names a shape of the same bullet it is drawn on top of.
interface Part {
  readonly name: string;
  readonly group: number;
  readonly after?: string;
  readonly shape: Shape;
}

// Spec 3 (Vermazer) colours.
const BODY = "#e8eef5";
const SHADE = "#aebdcc";
const PUPIL = "#05070d";
const ACCENT = "#35e0ff";

// Spec 3: the Vermazer's reference frame spans x 0-132 and y 0-134, fitted to its 4 x 4 cells.
const VERMAZER = fit(132, 134, 0, 0, 4 * CELL, 4 * CELL);

// Spec 3: the left eye's slit by the last firing direction; a diagonal takes the x of its
// horizontal part and the y and height of its vertical part.
function slit(aim: Point): { x: number; y: number; h: number } {
  const x = aim.x > 0 ? 38 : aim.x < 0 ? 10 : 24;
  if (aim.y < 0) return { x, y: 2, h: 30 };
  if (aim.y > 0) return { x, y: 14, h: 30 };
  return { x, y: 8, h: 34 };
}

function vermazerParts(
  aim: Point,
  look: { blinking: boolean; brows: boolean },
): Part[] {
  const f = VERMAZER;
  const parts: Part[] = [];
  const EYES = 0;
  const PUPILS = 1;
  const BODY_GROUP = 2;
  const BROWS = 3;
  for (const [side, dx] of [
    ["left", 0],
    ["right", 72],
  ] as const) {
    // Eyes: a white with a lower shade strip; while blinking only the strip.
    if (!look.blinking) {
      parts.push({
        name: `${side} eye white`,
        group: EYES,
        shape: rect(f, BODY, dx, 0, 60, 50, 8),
      });
    }
    parts.push({
      name: `${side} eye shade strip`,
      group: EYES,
      after: look.blinking ? undefined : `${side} eye white`,
      shape: rect(f, SHADE, dx, 36, 60, 14, 4),
    });
    // Pupils: a slit with a glint 2 in from its left edge and 3 down from its top.
    if (!look.blinking) {
      const s = slit(aim);
      parts.push({
        name: `${side} slit`,
        group: PUPILS,
        shape: rect(f, PUPIL, s.x + dx, s.y, 12, s.h, 3),
      });
      parts.push({
        name: `${side} glint`,
        group: PUPILS,
        after: `${side} slit`,
        shape: rect(f, ACCENT, s.x + dx + 2, s.y + 3, 4, 8),
      });
    }
  }
  // Body: two triangles, each with its lower half as a shade facet, and a core between them.
  parts.push(
    {
      name: "left triangle",
      group: BODY_GROUP,
      shape: poly(f, BODY, [0, 98], [62, 62], [62, 134]),
    },
    {
      name: "left facet",
      group: BODY_GROUP,
      after: "left triangle",
      shape: poly(f, SHADE, [0, 98], [62, 98], [62, 134]),
    },
    {
      name: "right triangle",
      group: BODY_GROUP,
      shape: poly(f, BODY, [132, 98], [70, 62], [70, 134]),
    },
    {
      name: "right facet",
      group: BODY_GROUP,
      after: "right triangle",
      shape: poly(f, SHADE, [132, 98], [70, 98], [70, 134]),
    },
    {
      name: "core",
      group: BODY_GROUP,
      shape: rect(f, ACCENT, 63, 74, 6, 48, 2),
    },
  );
  // Eyebrows, drawn last and only while shown.
  if (look.brows) {
    parts.push(
      {
        name: "left eyebrow",
        group: BROWS,
        shape: poly(f, ACCENT, [-6, -20], [62, -8], [60, 0], [-4, -10]),
      },
      {
        name: "right eyebrow",
        group: BROWS,
        shape: poly(f, ACCENT, [138, -20], [70, -8], [72, 0], [136, -10]),
      },
    );
  }
  return parts;
}

// Spec 3 (Mazerat) colours.
const HEAD = "#3ddc5a";
const HEAD_SHADE = "#24a844";
const DARK = "#05070d";
const GLINT = "#b8ffc8";
const TEETH = "#e8eef5";
const ARROW = "#8dffa6";

// Spec 3: the head's reference frame spans x 0-100 and y 0-90, fitted to the 2 x 2 cells
// whose left edge is `x` pixels from the footprint's.
function headFrame(x: number): Frame {
  return fit(100, 90, x, 0, 2 * CELL, 2 * CELL);
}

// The head's scale: its 100 x 90 frame fitted to 2 x 2 cells.
const HEAD_SCALE = (2 * CELL) / 100;

const OPEN_DROP = 6; // 3: an open mouth's bottom edge and lower teeth are drawn 6 lower

function headParts(
  f: Frame,
  look: { blinking: boolean; mouthOpen: boolean },
): Part[] {
  const HEAD_GROUP = 0;
  const EYES = 1;
  const MOUTH = 2;
  const drop = look.mouthOpen ? OPEN_DROP : 0;
  const parts: Part[] = [
    { name: "head", group: HEAD_GROUP, shape: rect(f, HEAD, 0, 0, 100, 90, 8) },
    {
      name: "head shade facet",
      group: HEAD_GROUP,
      after: "head",
      shape: rect(f, HEAD_SHADE, 0, 66, 100, 24, 6),
    },
  ];
  if (!look.blinking) {
    parts.push(
      {
        name: "left eye",
        group: EYES,
        shape: poly(f, DARK, [16, 28], [44, 37], [44, 50], [16, 45]),
      },
      {
        name: "right eye",
        group: EYES,
        shape: poly(f, DARK, [84, 28], [56, 37], [56, 50], [84, 45]),
      },
      {
        name: "left eye glint",
        group: EYES,
        after: "left eye",
        shape: rect(f, GLINT, 37, 40, 4, 6),
      },
      {
        name: "right eye glint",
        group: EYES,
        after: "right eye",
        shape: rect(f, GLINT, 59, 40, 4, 6),
      },
    );
  }
  parts.push({
    name: "mouth",
    group: MOUTH,
    shape: rect(f, DARK, 24, 58, 52, 16 + drop, 2),
  });
  const upper: [number, number][] = [
    [27, 31],
    [39, 43],
    [53, 57],
    [65, 69],
  ];
  upper.forEach(([x, tip], i) => {
    parts.push({
      name: `upper tooth ${i + 1}`,
      group: MOUTH,
      after: "mouth",
      shape: poly(f, TEETH, [x, 58], [x + 8, 58], [tip, 66]),
    });
  });
  [33, 55].forEach((x, i) => {
    parts.push({
      name: `lower tooth ${i + 1}`,
      group: MOUTH,
      after: "mouth",
      shape: poly(
        f,
        TEETH,
        [x, 74 + drop],
        [x + 6, 67 + drop],
        [x + 12, 74 + drop],
      ),
    });
  });
  return parts;
}

// Spec 2.4: a Mazerat's face half is its right half when it goes down-left, left or up-left.
function facesRight([dx]: Dir): boolean {
  return dx < 0;
}

// Spec 3: the arrow, pointing right in the head's frame, drawn at the head's scale with its
// centre (124, 45) on the spear half's centre and turned clockwise on screen by `degrees`.
function arrowParts(dir: Dir, degrees: number): Part[] {
  const ARROW_GROUP = 3;
  const scale = HEAD_SCALE;
  const centre = { x: facesRight(dir) ? CELL : 3 * CELL, y: CELL };
  const turn = (degrees * Math.PI) / 180;
  const place = ([x, y]: readonly [number, number]): Point => {
    const u = scale * (x - 124);
    const v = scale * (y - 45);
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
      group: ARROW_GROUP,
      shape: shape([104, 42], [124, 42], [124, 48], [104, 48]),
    },
    {
      name: "arrow head",
      group: ARROW_GROUP,
      shape: shape([120, 32], [144, 45], [120, 58], [126, 45]),
    },
  ];
}

function mazeratParts(
  dir: Dir,
  degrees: number,
  look: { blinking: boolean; mouthOpen: boolean },
): Part[] {
  const face = headFrame(facesRight(dir) ? 2 * CELL : 0);
  return [...headParts(face, look), ...arrowParts(dir, degrees)];
}

function ghostParts(look: { blinking: boolean }): Part[] {
  return headParts(headFrame(0), { ...look, mouthOpen: false });
}

// --- Checking a recording ------------------------------------------------------------------

// Checks that `shapes` are exactly the `parts`, each once and nothing else, in an order that
// keeps every part's bullet (group) after the earlier bullets and each part after the one it
// is drawn on.
function expectParts(
  shapes: readonly Shape[],
  problems: readonly string[],
  parts: readonly Part[],
): void {
  expect(problems, "not flat fills of rectangles and polygons").toEqual([]);
  const index = new Map<string, number>();
  const extra: string[] = [];
  shapes.forEach((shape, i) => {
    const part = parts.find(
      (p) => !index.has(p.name) && sameShape(p.shape, shape),
    );
    if (part === undefined) extra.push(`#${i}: ${describeShape(shape)}`);
    else index.set(part.name, i);
  });
  const missing = parts
    .filter((p) => !index.has(p.name))
    .map((p) => `${p.name}: ${describeShape(p.shape)}`);
  expect({ missing, extra }).toEqual({ missing: [], extra: [] });
  const order: string[] = [];
  for (const p of parts) {
    const i = index.get(p.name) ?? -1;
    for (const q of parts) {
      const j = index.get(q.name) ?? -1;
      if (q.group < p.group && j > i) {
        order.push(`${p.name} (#${i}) is drawn before ${q.name} (#${j})`);
      }
    }
    if (p.after !== undefined && (index.get(p.after) ?? -1) > i) {
      order.push(`${p.name} (#${i}) is drawn before ${p.after}`);
    }
  }
  expect(order).toEqual([]);
}

function drawnVermazer(
  aim: Point,
  look: { blinking: boolean; brows: boolean },
): { shapes: Shape[]; problems: string[] } {
  const rec = recordingContext();
  sprites.drawVermazer(rec.ctx, aim, look);
  return rec;
}

function drawnMazerat(
  [dx, dy]: Dir,
  look: { blinking: boolean; mouthOpen: boolean },
): { shapes: Shape[]; problems: string[] } {
  const rec = recordingContext();
  sprites.drawMazerat(rec.ctx, { dx, dy }, look);
  return rec;
}

function drawnGhost(look: { blinking: boolean }): {
  shapes: Shape[];
  problems: string[];
} {
  const rec = recordingContext();
  sprites.drawGhost(rec.ctx, look);
  return rec;
}

function bounds(shapes: readonly Shape[]): {
  left: number;
  top: number;
  right: number;
  bottom: number;
} {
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

// ===========================================================================================

describe("3 Presentation: Vermazer — the sprite's shapes, sizes, radii and colours", () => {
  it.each(AIMS)(
    "looking %s, eyebrows hidden: eyes, pupils and body, scaled to its 4 x 4 cells and centred, in drawing order",
    (_name, aim) => {
      const look = { blinking: false, brows: false };
      const { shapes, problems } = drawnVermazer(aim, look);
      expectParts(shapes, problems, vermazerParts(aim, look));
    },
  );

  it.each(AIMS)(
    "looking %s, eyebrows shown: the same, and both eyebrows drawn last",
    (_name, aim) => {
      const look = { blinking: false, brows: true };
      const { shapes, problems } = drawnVermazer(aim, look);
      expectParts(shapes, problems, vermazerParts(aim, look));
      // Both eyebrows are the last two shapes.
      const brows = vermazerParts(aim, look).filter((p) => p.group === 3);
      expect(brows).toHaveLength(2);
      for (const brow of brows) {
        const i = shapes.findIndex((s) => sameShape(brow.shape, s));
        expect(i, brow.name).toBeGreaterThanOrEqual(shapes.length - 2);
      }
    },
  );

  it("fills its 4 x 4 cells across their height and is centred across their width; only the eyebrows reach above them", () => {
    // 134 reference units high fill 64 pixels; 132 wide leave 64 - 132 * 64 / 134 pixels,
    // half on each side.
    const side = (64 - (132 * 64) / 134) / 2;
    const without = drawnVermazer(
      { x: 1, y: 0 },
      { blinking: false, brows: false },
    );
    const b = bounds(without.shapes);
    expect(b.left).toBeCloseTo(side, 6);
    expect(b.right).toBeCloseTo(64 - side, 6);
    expect(b.top).toBeCloseTo(0, 6);
    expect(b.bottom).toBeCloseTo(64, 6);
    const shown = bounds(
      drawnVermazer({ x: 1, y: 0 }, { blinking: false, brows: true }).shapes,
    );
    // Up to y -20 in the reference frame.
    expect(shown.top).toBeCloseTo((-20 * 64) / 134, 6);
    expect(shown.bottom).toBeCloseTo(64, 6);
  });

  it("does not depend on the aim except for the pupils", () => {
    const look = { blinking: false, brows: true };
    const pupils = new Set([
      "left slit",
      "left glint",
      "right slit",
      "right glint",
    ]);
    const fixed = vermazerParts({ x: 0, y: 0 }, look).filter(
      (p) => !pupils.has(p.name),
    );
    for (const [name, aim] of AIMS) {
      const { shapes } = drawnVermazer(aim, look);
      for (const part of fixed) {
        expect(
          shapes.some((s) => sameShape(part.shape, s)),
          `${part.name} looking ${name}`,
        ).toBe(true);
      }
    }
  });
});

describe("3 Presentation: Vermazer — blinking", () => {
  it.each(AIMS)(
    "looking %s, each eye is drawn as its shade strip only: no eye white above it and no pupil",
    (_name, aim) => {
      for (const brows of [false, true]) {
        const look = { blinking: true, brows };
        const { shapes, problems } = drawnVermazer(aim, look);
        expectParts(shapes, problems, vermazerParts(aim, look));
        // No eye white (60 x 50) and nothing in the pupils' colour.
        expect(
          shapes.filter((s) => s.colour === PUPIL).map(describeShape),
        ).toEqual([]);
        const white = vermazerParts(aim, { blinking: false, brows })[0];
        expect(white.name).toBe("left eye white");
        expect(shapes.some((s) => sameShape(white.shape, s))).toBe(false);
      }
    },
  );
});

describe("3 Presentation: Mazerat — the sprite's shapes, sizes, radii and colours", () => {
  it.each(DIRECTIONS)(
    "going %s, mouth shut: the upright head on its face half and the arrow turned to its direction in its spear half",
    (_name, dir, degrees) => {
      const look = { blinking: false, mouthOpen: false };
      const { shapes, problems } = drawnMazerat(dir, look);
      expectParts(shapes, problems, mazeratParts(dir, degrees, look));
    },
  );

  it.each(DIRECTIONS)(
    "going %s, mouth open: the mouth's bottom edge and the lower teeth 6 lower",
    (_name, dir, degrees) => {
      const look = { blinking: false, mouthOpen: true };
      const { shapes, problems } = drawnMazerat(dir, look);
      expectParts(shapes, problems, mazeratParts(dir, degrees, look));
    },
  );

  it.each(DIRECTIONS)(
    "going %s, blinking: its eyes and glints are hidden, with the mouth shut or open",
    (_name, dir, degrees) => {
      for (const mouthOpen of [false, true]) {
        const look = { blinking: true, mouthOpen };
        const { shapes, problems } = drawnMazerat(dir, look);
        expectParts(shapes, problems, mazeratParts(dir, degrees, look));
        expect(shapes.filter((s) => s.colour === GLINT)).toEqual([]);
      }
    },
  );

  it("draws the head on the right half going down-left, left or up-left and on the left half otherwise, never turned", () => {
    const look = { blinking: false, mouthOpen: false };
    for (const [name, dir] of DIRECTIONS) {
      const { shapes } = drawnMazerat(dir, look);
      const head = shapes.filter((s) => s.colour !== ARROW);
      const b = bounds(head);
      const left = facesRight(dir) ? 2 * CELL : 0;
      // The head's 100 x 90 frame fills the face half's 32 pixels across, centred down it.
      expect(b.left, name).toBeCloseTo(left, 6);
      expect(b.right, name).toBeCloseTo(left + 2 * CELL, 6);
      expect(b.top, name).toBeCloseTo(1.6, 6);
      expect(b.bottom, name).toBeCloseTo(30.4, 6);
      // The same head, moved to the face half, for every direction.
      const upright = headParts(headFrame(left), look);
      expect(head).toHaveLength(upright.length);
      head.forEach((s, i) => {
        expect(
          upright.some((p) => sameShape(p.shape, s)),
          `${name}: shape #${i} ${describeShape(s)}`,
        ).toBe(true);
      });
    }
  });

  it("keeps the arrow inside its spear half for every direction", () => {
    for (const [name, dir] of DIRECTIONS) {
      const { shapes } = drawnMazerat(dir, {
        blinking: false,
        mouthOpen: false,
      });
      const arrow = shapes.filter((s) => s.colour === ARROW);
      expect(arrow, name).toHaveLength(2);
      const b = bounds(arrow);
      const left = facesRight(dir) ? 0 : 2 * CELL;
      expect(b.left, name).toBeGreaterThanOrEqual(left - 1e-6);
      expect(b.right, name).toBeLessThanOrEqual(left + 2 * CELL + 1e-6);
      expect(b.top, name).toBeGreaterThanOrEqual(-1e-6);
      expect(b.bottom, name).toBeLessThanOrEqual(2 * CELL + 1e-6);
    }
  });
});

describe("3 Presentation: Ghost — the Mazerat's head without the arrow", () => {
  it("draws the head over its 2 x 2 cells with its mouth shut, and no arrow", () => {
    const look = { blinking: false };
    const { shapes, problems } = drawnGhost(look);
    expectParts(shapes, problems, ghostParts(look));
    expect(shapes.filter((s) => s.colour === ARROW)).toEqual([]);
  });

  it("while blinking hides its eyes and glints", () => {
    const look = { blinking: true };
    const { shapes, problems } = drawnGhost(look);
    expectParts(shapes, problems, ghostParts(look));
  });
});
