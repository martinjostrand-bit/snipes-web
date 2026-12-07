import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Point } from "../../src/core/grid";
import {
  describeShape,
  findRun,
  normalColour,
  recordingContext,
  sameShape,
  type Shape,
} from "../recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as start from "../../src/render/start";
import * as sprites from "../../src/render/sprites";

// Spec 3.1 and 9.1 WP 22: the start screen, drawn and animated as in 3.1.
//
// The start screen is drawn by plain functions in src/render/start.ts:
//
// - `startFrame(width, height)`: where the 680 x 460 reference frame goes in a window of
//   `width` x `height` (in any one unit, such as device pixels): `{ scale, x, y }`, the frame
//   scaled uniformly to the largest size that fits and centred, its top-left corner at (x, y).
// - `logoCells()`: the logo's filled cells, `{ x, y, arrow }` each, in reference pixels: the
//   top-left corner of the cell's 14 x 14 square before the slant, and whether it is an arrow
//   cell (else a head cell). Its order is the order of `StartLook.cells`.
// - `startTimes(random)`: the random times of one showing of the start screen, drawn from
//   `random`, a source of numbers from 0 (inclusive) to 1 (exclusive) that is never the game's
//   PRNG. A random time from a to b ms is a + r * (b - a) for the next number r it gives. Its
//   result is only passed to `startLook`, which may draw more numbers from it as time goes on.
// - `startLook(times, t)`: how the start screen looks at time `t` ms (from 0, when it is
//   shown), for times that do not go down from one call to the next:
//   `{ cells, text, brows, glance, arrow }`: each logo cell's opacity (0 to 1, in the order of
//   `logoCells()`), the opacity of "PRESS SPACE TO START", whether the Vermazer's eyebrows are
//   shown, whether its pupils glance right, and the turn of the left Mazerat's arrow in
//   degrees, positive clockwise on screen (the right Mazerat's is mirrored).
// - `drawStart(ctx, look)`: draws the start screen as it looks (`look`, as `startLook` gives
//   it) in the reference frame, at the context's current transform: x to the right and y down
//   from the frame's top-left corner, 1 unit a reference pixel. The page sets the transform
//   from `startFrame` and the device-pixel resolution.
//
// The drawing is checked with a recording 2D context (tests/recorder.ts) that lists every
// filled shape in canvas pixels, here extended to record the global alpha of each filled
// shape, the text drawn with `fillText`, and the rounded rectangles stroked. A logo cell is
// drawn at its opacity with the context's `globalAlpha`, as is the blinking text. Text lines
// are drawn with `fillText` in the given size of the generic `monospace` font, with
// `textBaseline` "middle" at the line's y. Letter spacing may be drawn character by character
// or with the context's `letterSpacing`; the recording context's monospace characters are 0.6
// of the font size wide, and `letterSpacing` adds its spacing after every character, as in the
// browsers.
//
// The Vermazer and the Mazerats' heads, in the scene and in the logo's head cells, are drawn
// by the game's own sprite code (src/render/sprites.ts): the tests compare them with
// `drawVermazer` and `drawGhost` (the Mazerat's head without the arrow, mouth shut), drawn
// with the scale and place 3.1 gives.

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as {
  version: string;
};

const DEPTH = "#123d1f";
const TILE = "#0b2614";
const ARROW = "#8dffa6";
const ACCENT = "#35e0ff";
const BORDER = "#3a5bd9";
const SUBTITLE = "#aebdcc";
const DIM = "#6b7a8f";
const HEAD = "#3ddc5a";

const CLOSE = 1e-6;

interface Look {
  readonly cells: readonly number[];
  readonly text: number;
  readonly brows: boolean;
  readonly glance: boolean;
  readonly arrow: number;
}

function radians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

// --- The logo, from the bitmaps of 3.1 ----------------------------------------------------

const BITMAPS: Record<string, readonly string[]> = {
  V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
};

interface Cell {
  readonly x: number;
  readonly y: number;
  readonly arrow: boolean;
}

// Spec 3.1: VERMAZE on a grid of 14 px cells, each letter 5 x 7 with one empty column between
// letters, left edge x 53 and top y 36. A filled cell in the top row, or below an empty cell,
// is an arrow cell; every other filled cell a head cell.
const CELLS: readonly Cell[] = [..."VERMAZE"].flatMap((letter, i) =>
  BITMAPS[letter].flatMap((row, r) =>
    [...row].flatMap((ch, c) =>
      ch === "#"
        ? [
            {
              x: 53 + 14 * (6 * i + c),
              y: 36 + 14 * r,
              arrow: r === 0 || BITMAPS[letter][r - 1][c] === ".",
            },
          ]
        : [],
    ),
  ),
);

// Spec 3.1: the slant, skewX(-12deg) about the line y 85.
const TAN = Math.tan(radians(12));

function slant(x: number, y: number): Point {
  return { x: x - TAN * (y - 85), y };
}

function slantedRect(
  colour: string,
  x: number,
  y: number,
  w: number,
  h: number,
): Shape {
  return {
    kind: "poly",
    colour,
    points: [
      slant(x, y),
      slant(x + w, y),
      slant(x + w, y + h),
      slant(x, y + h),
    ],
  };
}

function slantedPoly(
  colour: string,
  ...points: (readonly [number, number])[]
): Shape {
  return { kind: "poly", colour, points: points.map(([x, y]) => slant(x, y)) };
}

function depthBlock(cell: Cell): Shape {
  return slantedRect(DEPTH, cell.x + 3, cell.y + 3, 13, 13);
}

// Spec 3.1: an arrow cell's tile and its upward arrow, a shaft 2 x 8 at (6, 4) and the head
// (7, 2) (2, 7) (12, 7), from the cell's top-left corner.
function arrowCell(cell: Cell): { tile: Shape; shaft: Shape; head: Shape } {
  const { x, y } = cell;
  return {
    tile: slantedRect(TILE, x + 1, y + 1, 12, 12),
    shaft: slantedRect(ARROW, x + 6, y + 4, 2, 8),
    head: slantedPoly(ARROW, [x + 7, y + 2], [x + 2, y + 7], [x + 12, y + 7]),
  };
}

// The shapes the game's sprite code draws with `draw`, after `place` has set the transform.
function recorded(
  place: (ctx: CanvasRenderingContext2D) => void,
  draw: (ctx: CanvasRenderingContext2D) => void,
): Shape[] {
  const rec = recordingContext();
  place(rec.ctx);
  draw(rec.ctx);
  return rec.shapes;
}

// drawGhost draws the head's 100 x 90 reference box at scale 0.32 over 32 x 32 pixels,
// 1.6 pixels down from the top (3).
const GHOST_SCALE = 32 / 100;
const GHOST_TOP = (32 - 90 * GHOST_SCALE) / 2;

// Spec 3.1: a head cell's Mazerat head, 12 px wide (scale 0.12), centred on the cell, slanted,
// as the game draws a ghost's head (eyes open, mouth shut).
function headCell(cell: Cell): Shape[] {
  const k = 0.12 / GHOST_SCALE;
  return recorded(
    (ctx) => {
      ctx.translate(0, 85);
      ctx.transform(1, 0, -TAN, 1, 0, 0);
      ctx.translate(0, -85);
      ctx.translate(
        cell.x + 7 - 50 * 0.12,
        cell.y + 7 - 45 * 0.12 - k * GHOST_TOP,
      );
      ctx.scale(k, k);
    },
    (ctx) => sprites.drawGhost(ctx, { blinking: false }),
  );
}

// --- A recording context that also records alpha, text and strokes -----------------------

interface Text {
  readonly text: string;
  /** Left and right edge of what is drawn, without the spacing after the last character. */
  readonly left: number;
  readonly right: number;
  readonly y: number;
  readonly size: number;
  readonly font: string;
  readonly baseline: string;
  readonly colour: string;
  readonly alpha: number;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly r: number;
}

interface Stroke {
  readonly colour: string;
  readonly width: number;
  readonly rects: readonly Box[];
}

interface Drawing {
  readonly shapes: readonly Shape[];
  /** The global alpha each shape was filled with. */
  readonly alphas: readonly number[];
  readonly texts: readonly Text[];
  readonly strokes: readonly Stroke[];
  readonly problems: readonly string[];
}

function fontSize(font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  return match === null ? Number.NaN : Number(match[1]);
}

function radius(r: unknown): number {
  if (typeof r === "number") return r;
  if (Array.isArray(r) && typeof r[0] === "number") return r[0];
  return 0;
}

function record(draw: (ctx: CanvasRenderingContext2D) => void): Drawing {
  const rec = recordingContext();
  const base = rec.ctx;
  const alphas: number[] = [];
  const texts: Text[] = [];
  const strokes: Stroke[] = [];
  let spacing = "0px";
  const spacings: string[] = [];
  let rects: Box[] = [];
  const matrix = (): DOMMatrix2DInit => base.getTransform();
  const spacingPx = (): number => Number.parseFloat(spacing) || 0;
  const measure = (text: string): number =>
    [...text].length * (0.6 * fontSize(base.font) + spacingPx());
  const colour = (style: unknown): string =>
    typeof style === "string" ? normalColour(style) : "not a colour";
  const withAlpha = (fill: () => void): void => {
    const before = rec.shapes.length;
    fill();
    for (let i = before; i < rec.shapes.length; i++) {
      alphas.push(base.globalAlpha);
    }
  };
  const box = (x: number, y: number, w: number, h: number, r: number): Box => {
    const { a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 } = matrix();
    const x0 = a * x + c * y + e;
    const y0 = b * x + d * y + f;
    const x1 = a * (x + w) + c * (y + h) + e;
    const y1 = b * (x + w) + d * (y + h) + f;
    return {
      x: Math.min(x0, x1),
      y: Math.min(y0, y1),
      w: Math.abs(x1 - x0),
      h: Math.abs(y1 - y0),
      r: Math.abs(a) * r,
    };
  };
  const methods: Record<string, unknown> = {
    fill(rule?: CanvasFillRule) {
      withAlpha(() => base.fill(rule));
    },
    fillRect(x: number, y: number, w: number, h: number) {
      withAlpha(() => base.fillRect(x, y, w, h));
    },
    save() {
      spacings.push(spacing);
      base.save();
    },
    restore() {
      spacing = spacings.pop() ?? spacing;
      base.restore();
    },
    beginPath() {
      rects = [];
      base.beginPath();
    },
    rect(x: number, y: number, w: number, h: number) {
      rects.push(box(x, y, w, h, 0));
      base.rect(x, y, w, h);
    },
    roundRect(x: number, y: number, w: number, h: number, r?: unknown) {
      rects.push(box(x, y, w, h, radius(r)));
      base.roundRect(x, y, w, h, r as number);
    },
    stroke() {
      strokes.push({
        colour: colour(base.strokeStyle),
        width: base.lineWidth * Math.abs(matrix().a ?? 1),
        rects: [...rects],
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      strokes.push({
        colour: colour(base.strokeStyle),
        width: base.lineWidth * Math.abs(matrix().a ?? 1),
        rects: [box(x, y, w, h, 0)],
      });
    },
    fillText(text: string, x: number, y: number) {
      const { a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 } = matrix();
      const scale = Math.abs(a);
      const width = measure(text) * scale;
      const ax = a * x + c * y + e;
      const ay = b * x + d * y + f;
      const align = String(base.textAlign);
      const left =
        align === "center"
          ? ax - width / 2
          : align === "right" || align === "end"
            ? ax - width
            : ax;
      texts.push({
        text,
        left,
        right: left + width - spacingPx() * scale,
        y: ay,
        size: fontSize(base.font) * scale,
        font: base.font,
        baseline: String(base.textBaseline),
        colour: colour(base.fillStyle),
        alpha: base.globalAlpha,
      });
    },
    measureText(text: string) {
      const width = measure(text);
      const size = fontSize(base.font);
      return {
        width,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: width,
        actualBoundingBoxAscent: 0.7 * size,
        actualBoundingBoxDescent: 0.2 * size,
        fontBoundingBoxAscent: 0.8 * size,
        fontBoundingBoxDescent: 0.2 * size,
      };
    },
  };
  const ctx = new Proxy(
    {},
    {
      get(_, key) {
        if (typeof key === "string" && key in methods) return methods[key];
        if (key === "letterSpacing") return spacing;
        return Reflect.get(base, key) as unknown;
      },
      set(_, key, value: unknown) {
        if (key === "letterSpacing") spacing = String(value);
        else Reflect.set(base, key, value);
        return true;
      },
    },
  ) as CanvasRenderingContext2D;
  draw(ctx);
  return {
    shapes: rec.shapes,
    alphas,
    texts,
    strokes,
    problems: rec.problems,
  };
}

function look(over: Partial<Look> = {}): Look {
  return {
    cells: CELLS.map(() => 1),
    text: 1,
    brows: false,
    glance: false,
    arrow: 0,
    ...over,
  };
}

function drawn(over: Partial<Look> = {}): Drawing {
  return record((ctx) => start.drawStart(ctx, look(over)));
}

function indexOf(shapes: readonly Shape[], shape: Shape): number {
  return shapes.findIndex((s) => sameShape(s, shape));
}

function expectShape(d: Drawing, shape: Shape, what: string): number {
  const i = indexOf(d.shapes, shape);
  expect(
    i,
    `${what}: ${describeShape(shape)} not drawn`,
  ).toBeGreaterThanOrEqual(0);
  return i;
}

function expectRun(d: Drawing, run: readonly Shape[], what: string): number {
  const i = findRun(d.shapes, run);
  expect(
    i,
    `${what}: not drawn as the game draws it, starting with ${describeShape(run[0])}`,
  ).toBeGreaterThanOrEqual(0);
  return i;
}

// The text drawn in `colour` at `size` px, all of it in drawing order.
function textIn(d: Drawing, colour: string, size: number): Text[] {
  return d.texts.filter(
    (t) => t.colour === colour && Math.abs(t.size - size) < CLOSE,
  );
}

function joined(texts: readonly Text[]): string {
  return texts
    .map((t) => t.text)
    .join("")
    .replace(/\s/g, "");
}

// ===========================================================================================

describe("3.1 Start screen: the frame is scaled to fit the window and centred", () => {
  it.each([
    // window width, height → scale, x, y (written out, not worked out by the formula)
    [680, 460, 1, 0, 0],
    [1280, 720, 1.5652174, 107.826087, 0],
    [1000, 1000, 1.4705882, 0, 161.764706],
    [2560, 1440, 3.1304348, 215.652174, 0],
    [800, 1200, 1.1764706, 0, 329.411765],
    [1360, 460, 1, 340, 0],
    [340, 230, 0.5, 0, 0],
    [3000, 920, 2, 820, 0],
  ])(
    "a window of %d x %d gives scale %d at (%d, %d)",
    (width, height, scale, x, y) => {
      const frame = start.startFrame(width, height);
      expect(frame.scale).toBeCloseTo(scale, 6);
      expect(frame.x).toBeCloseTo(x, 4);
      expect(frame.y).toBeCloseTo(y, 4);
    },
  );
});

describe("3.1 Start screen: the logo's cells", () => {
  const byPlace = (a: Cell, b: Cell): number => a.y - b.y || a.x - b.x;

  it("are the filled cells of the bitmaps of VERMAZE, 118 of them, each an arrow or a head cell", () => {
    const cells = start
      .logoCells()
      .map(({ x, y, arrow }) => ({ x, y, arrow }))
      .sort(byPlace);
    expect(CELLS).toHaveLength(118);
    expect(cells).toEqual([...CELLS].sort(byPlace));
  });

  it.each([
    ["V, top left: top row", 53, 36, true],
    ["V, second row: below a filled cell", 53, 50, false],
    ["E, fourth row, second column: below an empty cell", 151, 78, true],
    ["E, fourth row, first column: below a filled cell", 137, 78, false],
    ["M, second row, second column: below an empty cell", 319, 50, true],
    ["A, top row", 403, 36, true],
    ["Z, last row, last column: below an empty cell", 529, 120, true],
    ["Z, last row, first column: below a filled cell", 473, 120, false],
    ["the last E, top right, ending at x 627", 613, 36, true],
  ] as const)("%s, at (%d, %d), arrow %s", (_, x, y, arrow) => {
    const cell = start.logoCells().find((c) => c.x === x && c.y === y);
    expect(cell).toBeDefined();
    expect(cell?.arrow).toBe(arrow);
  });

  it("make a logo 41 columns by 7 rows of 14 px cells, from x 53 to 627 and y 36 to 134", () => {
    const cells = start.logoCells();
    expect(Math.min(...cells.map((c) => c.x))).toBe(53);
    expect(Math.max(...cells.map((c) => c.x)) + 14).toBe(627);
    expect(Math.min(...cells.map((c) => c.y))).toBe(36);
    expect(Math.max(...cells.map((c) => c.y)) + 14).toBe(134);
  });
});

describe("3.1 Start screen: the logo as drawn, slanted by skewX(-12deg) about y 85", () => {
  it("every filled cell gets a #123d1f depth block 13 x 13 at 3 right and 3 down, slanted", () => {
    const d = drawn();
    for (const cell of CELLS) {
      expectShape(d, depthBlock(cell), `cell (${cell.x}, ${cell.y})`);
    }
    expect(d.shapes.filter((s) => s.colour === DEPTH)).toHaveLength(
      CELLS.length,
    );
  });

  it("the slant moves the top right and the bottom left, about y 85", () => {
    const d = drawn();
    // V's top-left cell: its depth block's top-left corner (56, 39) moves 46 tan 12° right.
    expectShape(
      d,
      {
        kind: "poly",
        colour: DEPTH,
        points: [
          { x: 56 + 46 * TAN, y: 39 },
          { x: 69 + 46 * TAN, y: 39 },
          { x: 69 + 33 * TAN, y: 52 },
          { x: 56 + 33 * TAN, y: 52 },
        ],
      },
      "V's top-left depth block",
    );
    // V's bottom cell (81, 120): its block's bottom edge, y 136, moves 51 tan 12° left.
    expectShape(
      d,
      {
        kind: "poly",
        colour: DEPTH,
        points: [
          { x: 84 - 38 * TAN, y: 123 },
          { x: 97 - 38 * TAN, y: 123 },
          { x: 97 - 51 * TAN, y: 136 },
          { x: 84 - 51 * TAN, y: 136 },
        ],
      },
      "V's bottom depth block",
    );
  });

  it("an arrow cell has a #0b2614 tile 12 x 12 at 1 right and 1 down, with a #8dffa6 upward arrow on it, slanted", () => {
    const d = drawn();
    const arrows = CELLS.filter((c) => c.arrow);
    for (const cell of arrows) {
      const what = `arrow cell (${cell.x}, ${cell.y})`;
      const { tile, shaft, head } = arrowCell(cell);
      const t = expectShape(d, tile, `${what}, tile`);
      expect(expectShape(d, shaft, `${what}, shaft`)).toBeGreaterThan(t);
      expect(expectShape(d, head, `${what}, head`)).toBeGreaterThan(t);
    }
    expect(d.shapes.filter((s) => s.colour === TILE)).toHaveLength(
      arrows.length,
    );
  });

  it("a head cell has a Mazerat's head without the arrow, 12 px wide, centred on the cell, eyes open and mouth shut, drawn by the game's sprite code and slanted", () => {
    const d = drawn();
    for (const cell of CELLS.filter((c) => !c.arrow)) {
      expectRun(d, headCell(cell), `head cell (${cell.x}, ${cell.y})`);
    }
  });

  it("the depth blocks are drawn first, before every tile and head", () => {
    const d = drawn();
    const lastDepth = Math.max(
      ...CELLS.map((cell) => indexOf(d.shapes, depthBlock(cell))),
    );
    for (const cell of CELLS) {
      const first = cell.arrow
        ? indexOf(d.shapes, arrowCell(cell).tile)
        : findRun(d.shapes, headCell(cell));
      expect(first, `cell (${cell.x}, ${cell.y})`).toBeGreaterThan(lastDepth);
    }
  });

  it("each cell, with its depth block, is drawn at its own opacity", () => {
    const cells = start.logoCells();
    const opacities = cells.map((_, i) => 0.2 + (0.6 * i) / cells.length);
    const d = drawn({ cells: opacities });
    cells.forEach((cell, i) => {
      const what = `cell (${cell.x}, ${cell.y}) at opacity ${opacities[i]}`;
      const parts = [depthBlock(cell)];
      if (cell.arrow) {
        const { tile, shaft, head } = arrowCell(cell);
        parts.push(tile, shaft, head);
      }
      for (const part of parts) {
        const at = expectShape(d, part, what);
        expect(d.alphas[at], what).toBeCloseTo(opacities[i], 9);
      }
      if (!cell.arrow) {
        const run = headCell(cell);
        const at = expectRun(d, run, what);
        for (let j = at; j < at + run.length; j++) {
          expect(d.alphas[j], what).toBeCloseTo(opacities[i], 9);
        }
      }
    });
  });

  it("cells at opacity 0 are not seen, while the rest of the screen is", () => {
    const d = drawn({ cells: CELLS.map(() => 0) });
    d.shapes.forEach((s, i) => {
      if (s.colour === DEPTH || s.colour === TILE) {
        expect(d.alphas[i], describeShape(s)).toBe(0);
      }
    });
    // The scene, the number and the text are shown from time 0.
    expect(
      d.shapes.some((s, i) => s.colour === "#e8eef5" && d.alphas[i] === 1),
    ).toBe(true);
    expect(d.texts.some((t) => t.text.includes("82") && t.alpha === 1)).toBe(
      true,
    );
  });
});

describe("3.1 Start screen: the number and the subtitle", () => {
  it('draws "82" in 32 px monospace #35e0ff, its last character ending at x 627, centred on y 151.5', () => {
    const d = drawn();
    const number = d.texts.filter((t) => t.text === "82");
    expect(number).toHaveLength(1);
    const [n] = number;
    expect(n.colour).toBe(ACCENT);
    expect(n.size).toBeCloseTo(32, 9);
    expect(n.font).toMatch(/\bmonospace\b/);
    expect(n.right).toBeCloseTo(627, 6);
    expect(n.baseline).toBe("middle");
    expect(n.y).toBeCloseTo(151.5, 6);
  });

  it('draws the #35e0ff bar from y 150 to 153 and from x 53 to 12 px left of the "82"', () => {
    const d = drawn();
    const [n] = d.texts.filter((t) => t.text === "82");
    expectShape(
      d,
      {
        kind: "rect",
        colour: ACCENT,
        x: 53,
        y: 150,
        w: n.left - 12 - 53,
        h: 3,
        r: 0,
      },
      "the bar",
    );
  });

  it("draws the subtitle and version in 13 px monospace #aebdcc from x 53, centred on y 176, with 4 px between characters and none after the last", () => {
    const d = drawn();
    const subtitle = `MUTANT SNIPER MAZE RATS · v${version}`;
    const texts = textIn(d, SUBTITLE, 13);
    expect(joined(texts)).toBe(subtitle.replace(/\s/g, ""));
    const left = Math.min(...texts.map((t) => t.left));
    const right = Math.max(...texts.map((t) => t.right));
    expect(left).toBeCloseTo(53, 6);
    // The recording context's characters are 0.6 x 13 px wide.
    const n = [...subtitle].length;
    expect(right - left).toBeCloseTo(n * 0.6 * 13 + (n - 1) * 4, 6);
    for (const t of texts) {
      expect(t.font).toMatch(/\bmonospace\b/);
      expect(t.baseline).toBe("middle");
      expect(t.y).toBeCloseTo(176, 6);
    }
  });
});

describe("3.1 Start screen: the text lines, each centred on x 340", () => {
  it.each([
    ["PRESS SPACE TO START", 355, 16, ACCENT, 4],
    [
      "© 2026 Martin Strand · Specification: Martin Strand · Code: Claude",
      392,
      12,
      SUBTITLE,
      0,
    ],
    ["Open source under the MIT License", 412, 12, DIM, 0],
    ["A tribute to Snipes (1982, SuperSet Software)", 430, 11, DIM, 0],
  ] as const)(
    '"%s" at y %d, %d px, %s, with %d px between characters',
    (line, y, size, colour, between) => {
      const d = drawn();
      const texts = textIn(d, colour, size).filter(
        (t) => Math.abs(t.y - y) < CLOSE,
      );
      expect(joined(texts)).toBe(line.replace(/\s/g, ""));
      const left = Math.min(...texts.map((t) => t.left));
      const right = Math.max(...texts.map((t) => t.right));
      const n = [...line].length;
      expect(right - left).toBeCloseTo(n * 0.6 * size + (n - 1) * between, 6);
      expect((left + right) / 2).toBeCloseTo(340, 6);
      for (const t of texts) {
        expect(t.font).toMatch(/\bmonospace\b/);
        expect(t.baseline).toBe("middle");
      }
    },
  );

  it.each([1, 0.575, 0.15])(
    '"PRESS SPACE TO START" is drawn at the text opacity %d',
    (opacity) => {
      const d = drawn({ text: opacity });
      const texts = textIn(d, ACCENT, 16);
      expect(joined(texts)).toBe("PRESSSPACETOSTART");
      for (const t of texts) expect(t.alpha).toBeCloseTo(opacity, 9);
    },
  );
});

describe("3.1 Start screen: the border", () => {
  it("is two rounded rectangles stroked in #3a5bd9, 2 px wide: 14 px in with radius 8 and 20 px in with radius 6", () => {
    const d = drawn();
    const stroked = d.strokes.flatMap((s) =>
      s.rects.map((r) => ({ ...r, colour: s.colour, width: s.width })),
    );
    for (const [inset, r] of [
      [14, 8],
      [20, 6],
    ]) {
      const found = stroked.find(
        (s) =>
          Math.abs(s.x - inset) < CLOSE &&
          Math.abs(s.y - inset) < CLOSE &&
          Math.abs(s.w - (680 - 2 * inset)) < CLOSE &&
          Math.abs(s.h - (460 - 2 * inset)) < CLOSE,
      );
      expect(found, `the border ${inset} px in`).toBeDefined();
      expect(found?.colour).toBe(BORDER);
      expect(found?.width).toBeCloseTo(2, 9);
      expect(found?.r).toBeCloseTo(r, 9);
    }
  });
});

// --- The scene ----------------------------------------------------------------------------

// drawVermazer draws the 132 x 134 reference box at scale 64 / 134 over 64 x 64 pixels,
// centred across (3).
const IN_GAME = 64 / 134;
const IN_GAME_LEFT = (64 - 132 * IN_GAME) / 2;

// Spec 3.1: the Vermazer 80 px wide, its reference box centred on (340, 268), as the game
// draws it with `aim` and `brows`.
function sceneVermazer(aim: Point, brows: boolean): Shape[] {
  const scale = 80 / 132;
  const k = scale / IN_GAME;
  return recorded(
    (ctx) => {
      ctx.translate(340 - 66 * scale - k * IN_GAME_LEFT, 268 - 67 * scale);
      ctx.scale(k, k);
    },
    (ctx) => sprites.drawVermazer(ctx, aim, { blinking: false, brows }),
  );
}

// Spec 3.1: a Mazerat's head 45 px wide, its reference box centred on (`cx`, 268), as the game
// draws a ghost's head.
function sceneHead(cx: number): Shape[] {
  const k = 0.45 / GHOST_SCALE;
  return recorded(
    (ctx) => {
      ctx.translate(cx - 50 * 0.45, 268 - 45 * 0.45 - k * GHOST_TOP);
      ctx.scale(k, k);
    },
    (ctx) => sprites.drawGhost(ctx, { blinking: false }),
  );
}

// Spec 3 and 3.1: a Mazerat's arrow pointing right in the head's frame (a shaft 20 x 6 at
// (104, 42) and a head (120, 32) (144, 45) (120, 58) (126, 45)), turned clockwise by
// `degrees` about the head's centre (50, 45), mirrored about x 50 for the right Mazerat, and
// drawn at the head's scale with its reference box centred on (`cx`, 268).
function sceneArrow(cx: number, degrees: number, mirrored: boolean): Shape[] {
  const turn = radians(degrees);
  const place = ([x, y]: readonly [number, number]): Point => {
    const u = x - 50;
    const v = y - 45;
    let rx = 50 + u * Math.cos(turn) - v * Math.sin(turn);
    const ry = 45 + u * Math.sin(turn) + v * Math.cos(turn);
    if (mirrored) rx = 100 - rx;
    return { x: cx - 50 * 0.45 + 0.45 * rx, y: 268 - 45 * 0.45 + 0.45 * ry };
  };
  const shape = (...points: (readonly [number, number])[]): Shape => ({
    kind: "poly",
    colour: ARROW,
    points: points.map(place),
  });
  return [
    shape([104, 42], [124, 42], [124, 48], [104, 48]),
    shape([120, 32], [144, 45], [120, 58], [126, 45]),
  ];
}

const LEFT: Point = { x: -1, y: 0 };
const RIGHT: Point = { x: 1, y: 0 };

describe("3.1 Start screen: the scene", () => {
  it.each([false, true])(
    "the Vermazer is drawn as in the game, 80 px wide, centred on (340, 268), its pupils looking left (eyebrows %s)",
    (brows) => {
      const d = drawn({ brows });
      expectRun(d, sceneVermazer(LEFT, brows), "the Vermazer");
    },
  );

  it("while it glances, its pupils look right", () => {
    const d = drawn({ glance: true });
    expectRun(d, sceneVermazer(RIGHT, false), "the Vermazer glancing");
    expect(findRun(d.shapes, sceneVermazer(LEFT, false))).toBe(-1);
  });

  it("its eyebrows are not drawn while hidden", () => {
    const shown = sceneVermazer(LEFT, true);
    const hidden = sceneVermazer(LEFT, false);
    const brows = shown.slice(hidden.length);
    expect(brows).toHaveLength(2);
    const d = drawn({ brows: false });
    for (const brow of brows) expect(indexOf(d.shapes, brow)).toBe(-1);
  });

  it("two Mazerats' heads, 45 px wide, centred on (150, 268) and (530, 268), are drawn as in the game with their mouths shut", () => {
    const d = drawn();
    expectRun(d, sceneHead(150), "the left Mazerat's head");
    expectRun(d, sceneHead(530), "the right Mazerat's head");
  });

  it.each([0, 10, -10, 4.5])(
    "each Mazerat's arrow points toward the Vermazer at the head's scale, turned about the head's centre by %d°, mirrored for the right Mazerat",
    (degrees) => {
      const d = drawn({ arrow: degrees });
      for (const [what, shape] of [
        ...sceneArrow(150, degrees, false).map(
          (s) => ["the left Mazerat's arrow", s] as const,
        ),
        ...sceneArrow(530, degrees, true).map(
          (s) => ["the right Mazerat's arrow", s] as const,
        ),
      ]) {
        expectShape(d, shape, what);
      }
    },
  );

  it("the left Mazerat's arrow is centred on (124, 45) of its head's frame and the right one's on (-24, 45)", () => {
    const d = drawn();
    // The arrows' heads' tips, (144, 45) and (-44, 45) in the heads' frames.
    const tip = (cx: number, x: number): Point => ({
      x: cx - 22.5 + 0.45 * x,
      y: 268,
    });
    const tips = d.shapes
      .filter((s) => s.colour === ARROW && s.kind === "poly")
      .flatMap((s) => (s.kind === "poly" ? s.points : []));
    for (const want of [tip(150, 144), tip(530, -44)]) {
      expect(
        tips.some(
          (p) =>
            Math.abs(p.x - want.x) < CLOSE && Math.abs(p.y - want.y) < CLOSE,
        ),
        `a tip at (${want.x}, ${want.y})`,
      ).toBe(true);
    }
  });

  it("uses flat colours only: no gradient, pattern, shadow, blur, filter or image", () => {
    const d = drawn({ brows: true });
    expect(
      d.problems.filter((p) =>
        /gradient|pattern|shadow|filter|drawImage|putImageData|Path2D|not a colour/.test(
          p,
        ),
      ),
    ).toEqual([]);
    expect(d.shapes.some((s) => s.colour === HEAD)).toBe(true);
  });
});

// --- Animation ----------------------------------------------------------------------------

function constant(r: number): () => number {
  return () => r;
}

// A source of numbers from 0 to 1 that also lists the numbers it gave.
function source(seed: number): { random: () => number; given: number[] } {
  let a = seed >>> 0;
  const given: number[] = [];
  return {
    given,
    random: () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      const v = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      given.push(v);
      return v;
    },
  };
}

function looks(random: () => number, times: readonly number[]): Look[] {
  const at = start.startTimes(random);
  return times.map((t) => start.startLook(at, t));
}

// The spans [from, until) of whole milliseconds from 0 to `end` in which `on` holds.
function spans(
  random: () => number,
  end: number,
  on: (l: Look) => boolean,
): [from: number, until: number][] {
  const at = start.startTimes(random);
  const result: [number, number][] = [];
  let from = -1;
  for (let t = 0; t <= end; t++) {
    const now = on(start.startLook(at, t));
    if (now && from < 0) from = t;
    if (!now && from >= 0) {
      result.push([from, t]);
      from = -1;
    }
  }
  if (from >= 0) result.push([from, end + 1]);
  return result;
}

describe("3.1 Start screen: the intro, each logo cell fading in", () => {
  it.each([
    // r → every cell starts at 1,500 r
    [0, 0],
    [0.5, 750],
    [0.2, 300],
    [0.999, 1498.5],
  ])(
    "with every random number %d, each cell starts at %d ms and fades in linearly from 0 to 1 over 250 ms",
    (r, from) => {
      const times = [
        0,
        Math.max(0, from - 100),
        from,
        from + 50,
        from + 125,
        from + 249,
        from + 250,
        1750,
        5000,
      ];
      const expected = [0, 0, 0, 0.2, 0.5, 0.996, 1, 1, 1];
      const seen = looks(constant(r), times);
      seen.forEach((l, i) => {
        expect(l.cells).toHaveLength(118);
        for (const opacity of l.cells) {
          expect(opacity, `at ${times[i]} ms`).toBeCloseTo(expected[i], 9);
        }
      });
    },
  );

  it("each cell starts at its own random time from 0 to 1,500 ms, and every cell is shown by 1,750 ms", () => {
    const { random, given } = source(2026);
    const at = start.startTimes(random);
    const samples: Look[] = [];
    for (let t = 0; t <= 1750; t += 10) samples.push(start.startLook(at, t));
    const starts: number[] = [];
    for (let i = 0; i < 118; i++) {
      const partial = samples.findIndex(
        (l) => l.cells[i] > 0 && l.cells[i] < 1,
      );
      expect(partial, `cell ${i} never partly shown`).toBeGreaterThanOrEqual(0);
      const from = partial * 10 - 250 * samples[partial].cells[i];
      expect(from).toBeGreaterThanOrEqual(0);
      expect(from).toBeLessThanOrEqual(1500);
      expect(
        given.some((r) => Math.abs(1500 * r - from) < 1e-6),
        `cell ${i}'s start ${from} ms is not 1,500 times a number drawn`,
      ).toBe(true);
      samples.forEach((l, s) => {
        const want = Math.min(1, Math.max(0, (s * 10 - from) / 250));
        expect(l.cells[i]).toBeCloseTo(want, 9);
      });
      starts.push(from);
    }
    expect(new Set(starts.map((s) => s.toFixed(6))).size).toBeGreaterThan(50);
    expect(samples.at(-1)?.cells.every((c) => c === 1)).toBe(true);
  });
});

describe("3.1 Start screen: the blinking text", () => {
  it.each([
    [0, 1],
    [200, 0.7875],
    [400, 0.575],
    [800, 0.15],
    [1200, 0.575],
    [1600, 1],
    [2400, 0.15],
    [16_200, 0.7875],
    [16_800, 0.15],
  ])(
    "at %d ms the opacity of PRESS SPACE TO START is %d (1 to 0.15 over 800 ms and back, from time 0)",
    (t, opacity) => {
      const [l] = looks(constant(0.5), [t]);
      expect(l.text).toBeCloseTo(opacity, 9);
    },
  );
});

describe("3.1 Start screen: the Vermazer's eyebrows", () => {
  it.each([
    // r → each gap is 3,000 + 3,000 r ms
    [
      0,
      [
        [0, true],
        [1000, true],
        [1749, true],
        [1751, false],
        [4749, false],
        [4751, true],
        [5349, true],
        [5351, false],
        [8349, false],
        [8351, true],
        [8949, true],
        [8951, false],
      ],
    ],
    [
      0.5,
      [
        [1749, true],
        [1751, false],
        [6249, false],
        [6251, true],
        [6849, true],
        [6851, false],
        [11_349, false],
        [11_351, true],
        [11_949, true],
        [11_951, false],
      ],
    ],
  ] as const)(
    "with every random number %d: shown until the intro ends at 1,750 ms, then for 600 ms each time, after a random gap",
    (r, expected) => {
      const seen = looks(
        constant(r),
        expected.map(([t]) => t),
      );
      expected.forEach(([t, brows], i) => {
        expect(seen[i].brows, `at ${t} ms`).toBe(brows);
      });
    },
  );

  it("each showing lasts 600 ms and begins a random 3,000 to 6,000 ms after the previous one ended, the first after the intro", () => {
    const shows = spans(source(7).random, 60_000, (l) => l.brows);
    expect(shows[0]).toEqual([0, 1750]);
    const later = shows.slice(1);
    expect(later.length).toBeGreaterThanOrEqual(6);
    let ended = 1750;
    const gaps: number[] = [];
    for (const [from, until] of later.slice(0, -1)) {
      expect(until - from).toBe(600);
      gaps.push(from - ended);
      ended = until;
    }
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(3000);
      expect(gap).toBeLessThanOrEqual(6001);
    }
    expect(new Set(gaps).size).toBeGreaterThan(1);
  });
});

describe("3.1 Start screen: the Vermazer's glances", () => {
  it.each([
    // r → each gap is 2,000 + 2,000 r ms
    [
      0,
      [
        [0, false],
        [1749, false],
        [1751, false],
        [3749, false],
        [3751, true],
        [4149, true],
        [4151, false],
        [6149, false],
        [6151, true],
        [6549, true],
        [6551, false],
      ],
    ],
    [
      0.5,
      [
        [1751, false],
        [4749, false],
        [4751, true],
        [5149, true],
        [5151, false],
        [8149, false],
        [8151, true],
        [8549, true],
        [8551, false],
      ],
    ],
  ] as const)(
    "with every random number %d: its pupils look left, and after the intro right for 400 ms each time, after a random gap",
    (r, expected) => {
      const seen = looks(
        constant(r),
        expected.map(([t]) => t),
      );
      expected.forEach(([t, glance], i) => {
        expect(seen[i].glance, `at ${t} ms`).toBe(glance);
      });
    },
  );

  it("each glance lasts 400 ms and begins a random 2,000 to 4,000 ms after the previous one ended, the first after the intro", () => {
    const glances = spans(source(11).random, 60_000, (l) => l.glance);
    expect(glances.length).toBeGreaterThanOrEqual(10);
    let ended = 1750;
    const gaps: number[] = [];
    for (const [from, until] of glances.slice(0, -1)) {
      expect(until - from).toBe(400);
      gaps.push(from - ended);
      ended = until;
    }
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(2000);
      expect(gap).toBeLessThanOrEqual(4001);
    }
    expect(new Set(gaps).size).toBeGreaterThan(1);
  });
});

describe("3.1 Start screen: the Mazerats' arrows", () => {
  it.each([
    [0, 0],
    [1000, 0],
    [1750, 0],
    [1850, 5],
    [2050, 10],
    [2350, 0],
    [2550, -8.660254],
    [2650, -10],
    [2950, 0],
    [1750 + 12_000 + 300, 10],
  ])(
    "at %d ms the left arrow is turned %d° (0 until the intro ends, then 10° sin(2π (t - 1,750) / 1,200))",
    (t, degrees) => {
      const [l] = looks(constant(0.5), [t]);
      expect(l.arrow).toBeCloseTo(degrees, 5);
    },
  );
});
