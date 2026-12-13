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
import { recordScreen, type Drawing, type Text } from "../screen-recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as campaign from "../../src/core/campaign";
import * as celebration from "../../src/render/celebration";
import * as sprites from "../../src/render/sprites";
import * as view from "../../src/render/view";

// Spec 2.8, 2.11, 3, 3.1, 3.4 and 9.1 WP 27: the celebration screen, shown after Z9 is cleared,
// with the campaign's totals, drawn and animated as in 3.4, the start screen's way (3.1).
//
// The campaign's totals come from a plain function in src/core/campaign.ts:
//
// - `campaignTotals(levels)`: the sums of each statistic over `levels`, the statistics of the
//   levels cleared as `levelStats` gives them (`{ enemiesKilled, nestsDestroyed, seconds,
//   shotsFired, points }`), in the same shape. It does not change `levels`.
//
// The celebration screen is drawn by plain functions in src/render/celebration.ts:
//
// - `celebrationLines(screen)`: its text lines, in order, which joined by "; " are its
//   accessible name: "CAMPAIGN COMPLETE", each statistic row's label and value joined by a space
//   ("Levels cleared 78", "Enemies killed 12", …, "Total points 148200"), "New best!" when shown
//   and "PRESS SPACE TO CONTINUE". `screen` is `{ totals, total, best }`: the campaign's totals
//   (as `campaignTotals` gives them), the campaign score, and the best campaign score stored
//   before this campaign (0 with nothing stored). "New best!" is shown when `total` is strictly
//   higher than `best`.
// - `celebrationTimes(random)`: the random times and points of one showing of the celebration
//   screen, drawn from `random`, a source of numbers from 0 (inclusive) to 1 (exclusive) that is
//   never the game's PRNG. A random time from a to b ms is a + r * (b - a), and a firework's
//   point is (60 + 560 r, 60 + 340 r'), for the next numbers r and r' it gives. Its result is
//   only passed to `celebrationLook`, which may draw more numbers from it as time goes on.
// - `celebrationLook(times, t)`: how the screen looks at time `t` ms (from 0, when it is
//   shown), for times that do not go down from one call to the next:
//   `{ cells, rows, newBest, text, fireworks }`: each logo cell's opacity (0 to 1, in the order
//   of `logoCells()` in src/render/start.ts), the opacity of each of the 6 statistic rows from
//   the top, the opacity of "New best!", the opacity of "PRESS SPACE TO CONTINUE", and the
//   fireworks running: each firework that began at or before `t` and less than 600 ms before
//   it, as `{ x, y, ms }`, its centre in reference pixels and the time in ms since it began.
// - `drawCelebration(ctx, screen, look)`: draws the celebration screen for `screen` as it looks
//   (`look`, as `celebrationLook` gives it) in the 680 x 460 reference frame, at the context's
//   current transform, as `drawStart` does (3.1). The page sets the transform and fills the
//   window's background. Each firework is drawn first, with `drawExplosion` (src/render/view.ts,
//   3) at its time, at 12 px per cell (the context translated to its centre and scaled by 12),
//   so that everything else is drawn over the fireworks.
// - `celebrationKey(key, t)`: what a key press does on the celebration screen at time `t` ms,
//   by `KeyboardEvent.key`: "start" (go to the start screen) for Space (" ") or Enter from
//   500 ms on and for Escape at any time, "mute" for M in either case; anything else, and Space
//   or Enter before 500 ms, undefined.
//
// The drawing is checked with the recording context of tests/screen-recorder.ts, as the start
// and level screens' are (WP 22 and 26): the shapes filled, each with its global alpha, the text
// drawn with `fillText` and the rounded rectangles stroked. Text lines are drawn with `fillText`
// in the given size of the generic `monospace` font, with `textBaseline` "middle" at the line's
// y. A row's label and value are drawn at the row's opacity with the context's `globalAlpha`, as
// are "New best!", the blinking text and each logo cell with its depth block. The logo's head
// cells are drawn by the game's own sprite code, as on the start screen.

const ACCENT = "#35e0ff";
const LIGHT = "#aebdcc";
const WHITE = "#e8eef5";
const GOLD = "#ffd84a";
const BORDER = "#3a5bd9";
const DEPTH = "#123d1f";
const TILE = "#0b2614";
const ARROW = "#8dffa6";

const CLOSE = 1e-6;

interface Stats {
  readonly enemiesKilled: number;
  readonly nestsDestroyed: number;
  readonly seconds: number;
  readonly shotsFired: number;
  readonly points: number;
}

interface Screen {
  readonly totals: Stats;
  readonly total: number;
  readonly best: number;
}

interface Firework {
  readonly x: number;
  readonly y: number;
  readonly ms: number;
}

interface Look {
  readonly cells: readonly number[];
  readonly rows: readonly number[];
  readonly newBest: number;
  readonly text: number;
  readonly fireworks: readonly Firework[];
}

const ZERO: Stats = {
  enemiesKilled: 0,
  nestsDestroyed: 0,
  seconds: 0,
  shotsFired: 0,
  points: 0,
};

const TOTALS: Stats = {
  enemiesKilled: 1234,
  nestsDestroyed: 321,
  seconds: 7880,
  shotsFired: 5678,
  points: 148_200,
};

// A campaign completed with 148,200 points, more than the 100,000 stored before it.
const SCREEN: Screen = { totals: TOTALS, total: 148_200, best: 100_000 };

const ROW_Y = [205, 230, 255, 280, 305, 330];
const LABELS = [
  "Levels cleared",
  "Enemies killed",
  "Nests destroyed",
  "Time",
  "Shots fired",
  "Total points",
];
const VALUES = ["78", "1234", "321", "131:20", "5678", "148200"];

const LOGO_CELLS = 118;

function look(over: Partial<Look> = {}): Look {
  return {
    cells: Array.from({ length: LOGO_CELLS }, () => 1),
    rows: [1, 1, 1, 1, 1, 1],
    newBest: 1,
    text: 1,
    fireworks: [],
    ...over,
  };
}

function drawn(over: Partial<Look> = {}, screen: Screen = SCREEN): Drawing {
  return recordScreen((ctx) =>
    celebration.drawCelebration(ctx, screen, look(over)),
  );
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

// The text drawn centred vertically on `y`, in drawing order.
function textAt(d: Drawing, y: number): Text[] {
  return d.texts.filter((t) => Math.abs(t.y - y) < CLOSE);
}

function joined(texts: readonly Text[]): string {
  return texts
    .map((t) => t.text)
    .join("")
    .replace(/\s/g, "");
}

// A statistic row's label (the text left of the frame's middle) and value (right of it).
function row(d: Drawing, y: number): { label: Text[]; value: Text[] } {
  const texts = textAt(d, y);
  return {
    label: texts.filter((t) => t.left < 340),
    value: texts.filter((t) => t.left >= 340),
  };
}

function radians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

// ===========================================================================================

describe("2.11 Campaign: the campaign's totals", () => {
  it("are the sums of each statistic over the 78 levels", () => {
    const levels: Stats[] = Array.from({ length: 78 }, (_, i) => {
      const n = i + 1;
      return {
        enemiesKilled: n,
        nestsDestroyed: n % 4,
        seconds: 100 + n,
        shotsFired: 2 * n,
        points: 1000 * n,
      };
    });
    // 1 + 2 + … + 78 = 3,081; n mod 4 sums to 19 · 6 + 1 + 2 = 117.
    expect(campaign.campaignTotals(levels)).toEqual({
      enemiesKilled: 3081,
      nestsDestroyed: 117,
      seconds: 7800 + 3081,
      shotsFired: 6162,
      points: 3_081_000,
    });
  });

  it("of one level are its own statistics", () => {
    const one: Stats = {
      enemiesKilled: 7,
      nestsDestroyed: 3,
      seconds: 65,
      shotsFired: 40,
      points: 2310,
    };
    expect(campaign.campaignTotals([one])).toEqual(one);
  });

  it("of no levels are all 0", () => {
    expect(campaign.campaignTotals([])).toEqual(ZERO);
  });

  it("do not change the levels given", () => {
    const levels: Stats[] = [
      { ...TOTALS },
      {
        enemiesKilled: 1,
        nestsDestroyed: 2,
        seconds: 3,
        shotsFired: 4,
        points: 5,
      },
    ];
    const copy = structuredClone(levels);
    campaign.campaignTotals(levels);
    expect(levels).toEqual(copy);
  });
});

describe("3.4 Celebration screen: its text lines and accessible name", () => {
  it("are CAMPAIGN COMPLETE, each row's label and value joined by a space, New best! and PRESS SPACE TO CONTINUE", () => {
    expect(celebration.celebrationLines(SCREEN)).toEqual([
      "CAMPAIGN COMPLETE",
      "Levels cleared 78",
      "Enemies killed 1234",
      "Nests destroyed 321",
      "Time 131:20",
      "Shots fired 5678",
      "Total points 148200",
      "New best!",
      "PRESS SPACE TO CONTINUE",
    ]);
    expect(celebration.celebrationLines(SCREEN).join("; ")).toBe(
      "CAMPAIGN COMPLETE; Levels cleared 78; Enemies killed 1234; Nests destroyed 321; " +
        "Time 131:20; Shots fired 5678; Total points 148200; New best!; PRESS SPACE TO CONTINUE",
    );
  });

  it("leave out New best! when it is not shown", () => {
    expect(celebration.celebrationLines({ ...SCREEN, best: 148_200 })).toEqual([
      "CAMPAIGN COMPLETE",
      "Levels cleared 78",
      "Enemies killed 1234",
      "Nests destroyed 321",
      "Time 131:20",
      "Shots fired 5678",
      "Total points 148200",
      "PRESS SPACE TO CONTINUE",
    ]);
  });

  it.each([
    [0, "0:00"],
    [59, "0:59"],
    [60, "1:00"],
    [245, "4:05"],
    [3599, "59:59"],
    [3600, "60:00"],
    [3661, "61:01"],
    [7880, "131:20"],
    [10_881, "181:21"],
  ])(
    "show %d seconds in total as %s: minutes, a colon and two-digit seconds, with no hours",
    (seconds, time) => {
      const lines = celebration.celebrationLines({
        ...SCREEN,
        totals: { ...TOTALS, seconds },
      });
      expect(lines[4]).toBe(`Time ${time}`);
    },
  );

  it("show numbers as whole numbers in plain digits with no separators, the total points being the campaign score", () => {
    const lines = celebration.celebrationLines({
      totals: {
        enemiesKilled: 12_345,
        nestsDestroyed: 0,
        seconds: 0,
        shotsFired: 100_000,
        points: 1_234_567,
      },
      total: 1_234_567,
      best: 0,
    });
    expect(lines.slice(1, 7)).toEqual([
      "Levels cleared 78",
      "Enemies killed 12345",
      "Nests destroyed 0",
      "Time 0:00",
      "Shots fired 100000",
      "Total points 1234567",
    ]);
  });

  it("show the totals of the 78 levels as campaignTotals sums them", () => {
    const levels: Stats[] = Array.from({ length: 78 }, (_, i) => ({
      enemiesKilled: 10 + (i % 7),
      nestsDestroyed: 1 + (i % 3),
      seconds: 90 + i,
      shotsFired: 50 + 2 * i,
      points: 1900,
    }));
    const totals = campaign.campaignTotals(levels);
    const lines = celebration.celebrationLines({
      totals,
      total: 148_200,
      best: 0,
    });
    // Enemies: 11 runs of 10 … 16 (91 each) and 10; nests: 26 · (1 + 2 + 3);
    // time: 78 · 90 + 3,003 = 10,023 s; shots: 78 · 50 + 2 · 3,003.
    expect(lines.slice(1, 7)).toEqual([
      "Levels cleared 78",
      `Enemies killed ${11 * 91 + 10}`,
      `Nests destroyed ${26 * 6}`,
      "Time 167:03",
      `Shots fired ${78 * 50 + 2 * 3003}`,
      "Total points 148200",
    ]);
  });
});

describe('3.4 Celebration screen / 2.11 Campaign: "New best!"', () => {
  it.each([
    [148_200, 0, true],
    [148_200, 148_199, true],
    [148_200, 148_200, false],
    [148_200, 148_201, false],
    [148_200, 900_000, false],
    [1, 0, true],
    [0, 0, false],
  ])(
    "with a campaign score of %d and %d stored before: shown %s (only when strictly higher)",
    (total, best, shown) => {
      const screen: Screen = {
        totals: { ...TOTALS, points: total },
        total,
        best,
      };
      expect(celebration.celebrationLines(screen).includes("New best!")).toBe(
        shown,
      );
      const d = drawn({}, screen);
      expect(joined(textAt(d, 362))).toBe(shown ? "Newbest!" : "");
    },
  );

  it("comes before PRESS SPACE TO CONTINUE, after the rows, in the accessible name", () => {
    const lines = celebration.celebrationLines(SCREEN);
    expect(lines.indexOf("New best!")).toBe(7);
    expect(lines.at(-1)).toBe("PRESS SPACE TO CONTINUE");
  });

  it("is drawn at y 362, 16 px monospace #ffd84a, centred on x 340, with no extra spacing", () => {
    const d = drawn();
    const texts = textAt(d, 362);
    expect(joined(texts)).toBe("Newbest!");
    const left = Math.min(...texts.map((t) => t.left));
    const right = Math.max(...texts.map((t) => t.right));
    expect(right - left).toBeCloseTo(9 * 0.6 * 16, 6);
    expect((left + right) / 2).toBeCloseTo(340, 6);
    for (const t of texts) {
      expect(t.colour).toBe(GOLD);
      expect(t.size).toBeCloseTo(16, 9);
      expect(t.font).toMatch(/\bmonospace\b/);
      expect(t.baseline).toBe("middle");
    }
  });

  it.each([0.3, 0.75, 1])("is drawn at its own opacity %d", (opacity) => {
    const d = drawn({ newBest: opacity, rows: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5] });
    const texts = textAt(d, 362);
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) expect(t.alpha).toBeCloseTo(opacity, 9);
  });
});

describe("3.4 Celebration screen: CAMPAIGN COMPLETE", () => {
  it("is drawn at y 165, 28 px monospace #ffd84a, centred on x 340, with 4 px between characters and none after the last", () => {
    const d = drawn();
    const line = "CAMPAIGN COMPLETE";
    const texts = textAt(d, 165);
    expect(joined(texts)).toBe(line.replace(/\s/g, ""));
    const left = Math.min(...texts.map((t) => t.left));
    const right = Math.max(...texts.map((t) => t.right));
    const n = [...line].length;
    expect(right - left).toBeCloseTo(n * 0.6 * 28 + (n - 1) * 4, 6);
    expect((left + right) / 2).toBeCloseTo(340, 6);
    for (const t of texts) {
      expect(t.colour).toBe(GOLD);
      expect(t.size).toBeCloseTo(28, 9);
      expect(t.font).toMatch(/\bmonospace\b/);
      expect(t.baseline).toBe("middle");
    }
  });

  it("is shown from time 0, whatever the rows' and logo's opacities", () => {
    const d = drawn({
      cells: Array.from({ length: LOGO_CELLS }, () => 0),
      rows: [0, 0, 0, 0, 0, 0],
      newBest: 0,
      text: 0.15,
    });
    const texts = textAt(d, 165);
    expect(joined(texts)).toBe("CAMPAIGNCOMPLETE");
    for (const t of texts) expect(t.alpha).toBe(1);
  });
});

describe("3.4 Celebration screen: the statistic rows", () => {
  it.each(LABELS.map((label, k) => [label, ROW_Y[k], VALUES[k], k] as const))(
    '"%s" at y %d: the label left-aligned at x 190 and the value %s right-aligned to end at x 490, both 16 px monospace',
    (label, y, value, k) => {
      const d = drawn();
      const r = row(d, y);
      expect(joined(r.label)).toBe(label.replace(/\s/g, ""));
      expect(joined(r.value)).toBe(value);
      expect(Math.min(...r.label.map((t) => t.left))).toBeCloseTo(190, 6);
      expect(Math.max(...r.value.map((t) => t.right))).toBeCloseTo(490, 6);
      const total = k === 5;
      for (const t of r.label) {
        expect(t.colour, label).toBe(total ? ACCENT : LIGHT);
      }
      for (const t of r.value) {
        expect(t.colour, `${label}'s value`).toBe(total ? ACCENT : WHITE);
      }
      for (const t of [...r.label, ...r.value]) {
        expect(t.size).toBeCloseTo(16, 9);
        expect(t.font).toMatch(/\bmonospace\b/);
        expect(t.baseline).toBe("middle");
      }
    },
  );

  it("show the campaign's totals, each value ending at x 490 however long it is", () => {
    const d = drawn(
      {},
      {
        totals: {
          enemiesKilled: 7,
          nestsDestroyed: 0,
          seconds: 3600,
          shotsFired: 123_456,
          points: 9_876_543,
        },
        total: 9_876_543,
        best: 0,
      },
    );
    expect(ROW_Y.map((y) => joined(row(d, y).value))).toEqual([
      "78",
      "7",
      "0",
      "60:00",
      "123456",
      "9876543",
    ]);
    for (const y of ROW_Y) {
      expect(Math.max(...row(d, y).value.map((t) => t.right))).toBeCloseTo(
        490,
        6,
      );
    }
  });

  it("each row, label and value, is drawn at its own opacity", () => {
    const opacities = [0, 0.2, 0.4, 0.6, 0.8, 1];
    const d = drawn({ rows: opacities });
    ROW_Y.forEach((y, k) => {
      const r = row(d, y);
      expect(r.label.length + r.value.length).toBeGreaterThan(0);
      for (const t of [...r.label, ...r.value]) {
        expect(t.alpha, `${LABELS[k]} "${t.text}"`).toBeCloseTo(
          opacities[k],
          9,
        );
      }
    });
  });
});

describe("3.4 Celebration screen: PRESS SPACE TO CONTINUE", () => {
  it("is drawn at y 418, 16 px monospace #35e0ff, centred on x 340, with 4 px between characters and none after the last", () => {
    const d = drawn();
    const line = "PRESS SPACE TO CONTINUE";
    const texts = textAt(d, 418);
    expect(joined(texts)).toBe(line.replace(/\s/g, ""));
    const left = Math.min(...texts.map((t) => t.left));
    const right = Math.max(...texts.map((t) => t.right));
    const n = [...line].length;
    expect(right - left).toBeCloseTo(n * 0.6 * 16 + (n - 1) * 4, 6);
    expect((left + right) / 2).toBeCloseTo(340, 6);
    for (const t of texts) {
      expect(t.colour).toBe(ACCENT);
      expect(t.size).toBeCloseTo(16, 9);
      expect(t.font).toMatch(/\bmonospace\b/);
      expect(t.baseline).toBe("middle");
    }
  });

  it.each([1, 0.575, 0.15])("is drawn at the text opacity %d", (opacity) => {
    const d = drawn({ text: opacity });
    const texts = textAt(d, 418);
    expect(joined(texts)).toBe("PRESSSPACETOCONTINUE");
    for (const t of texts) expect(t.alpha).toBeCloseTo(opacity, 9);
  });
});

describe("3.4 Celebration screen: the border", () => {
  it("is the start screen's: two rounded rectangles stroked in #3a5bd9, 2 px wide, 14 px in with radius 8 and 20 px in with radius 6", () => {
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

  it("uses flat colours only: no gradient, pattern, shadow, blur, filter or image, fireworks included", () => {
    const d = drawn({
      cells: Array.from({ length: LOGO_CELLS }, (_, i) => (i % 3) / 2),
      rows: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
      newBest: 0.5,
      fireworks: [
        { x: 100, y: 100, ms: 50 },
        { x: 500, y: 300, ms: 450 },
      ],
    });
    expect(
      d.problems.filter((p) =>
        /gradient|pattern|shadow|filter|drawImage|putImageData|Path2D|not a colour/.test(
          p,
        ),
      ),
    ).toEqual([]);
  });
});

// --- The logo, the start screen's (3.1) ----------------------------------------------------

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
  BITMAPS[letter].flatMap((r, ri) =>
    [...r].flatMap((ch, c) =>
      ch === "#"
        ? [
            {
              x: 53 + 14 * (6 * i + c),
              y: 36 + 14 * ri,
              arrow: ri === 0 || BITMAPS[letter][ri - 1][c] === ".",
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

describe("3.4 Celebration screen: the logo, the start screen's in the same place with its slant", () => {
  it("every filled cell gets a #123d1f depth block 13 x 13 at 3 right and 3 down, slanted about y 85", () => {
    const d = drawn();
    for (const cell of CELLS) {
      expectShape(d, depthBlock(cell), `cell (${cell.x}, ${cell.y})`);
    }
    expect(d.shapes.filter((s) => s.colour === DEPTH)).toHaveLength(
      CELLS.length,
    );
  });

  it("an arrow cell has a #0b2614 tile with a #8dffa6 upward arrow on it, slanted", () => {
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

  it("a head cell has a Mazerat's head without the arrow, 12 px wide, drawn by the game's sprite code and slanted", () => {
    const d = drawn();
    for (const cell of CELLS.filter((c) => !c.arrow)) {
      expectRun(d, headCell(cell), `head cell (${cell.x}, ${cell.y})`);
    }
  });

  it("the depth blocks are drawn before every tile and head", () => {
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
    const opacities = CELLS.map((_, i) => 0.2 + (0.6 * i) / CELLS.length);
    const d = drawn({ cells: opacities });
    CELLS.forEach((cell, i) => {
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

  it('has no "82", bar or subtitle', () => {
    const d = drawn();
    // The start screen's "82" is centred on y 151.5, between the logo and CAMPAIGN COMPLETE.
    expect(d.texts.filter((t) => t.text.trim() === "82")).toEqual([]);
    expect(d.texts.filter((t) => Math.abs(t.y - 151.5) < 8)).toEqual([]);
    expect(
      d.texts.filter((t) => /MUTANT|SNIPER|MAZE RATS|\bv\d/.test(t.text)),
    ).toEqual([]);
    // The start screen's bar: #35e0ff from y 150 to 153.
    expect(
      d.shapes.filter((s) => {
        if (normalColour(s.colour) !== ACCENT) return false;
        const ys =
          s.kind === "poly"
            ? s.points.map((p) => p.y)
            : s.kind === "rect"
              ? [s.y, s.y + s.h]
              : [s.y - s.r, s.y + s.r];
        return Math.min(...ys) > 140 && Math.max(...ys) < 160;
      }),
    ).toEqual([]);
  });
});

// --- The fireworks ---------------------------------------------------------------------------

// A recording context that lists, in order, everything filled, stroked or written, as the nest
// explosion's tests do (tests/unit/nest-explosion.test.ts), with the text drawn as well.

type Sub =
  | { kind: "arc"; x: number; y: number; r: number; whole: boolean }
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

type Op =
  | {
      readonly op: "fill" | "stroke";
      readonly colour: string;
      readonly alpha: number;
      readonly width: number;
      readonly subs: readonly Sub[];
    }
  | {
      readonly op: "text";
      readonly text: string;
      readonly x: number;
      readonly y: number;
      readonly colour: string;
      readonly alpha: number;
    };

function boxRadius(r: unknown): number {
  if (typeof r === "number") return r;
  if (Array.isArray(r) && typeof r[0] === "number") return r[0];
  return Number.NaN;
}

function ops(draw: (ctx: CanvasRenderingContext2D) => void): Op[] {
  const base = recordingContext().ctx;
  const list: Op[] = [];
  let path: Sub[] = [];
  let spacing = "0px";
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
  const colourOf = (style: unknown): string =>
    typeof style === "string" ? normalColour(style) : "not a colour";
  const op = (kind: "fill" | "stroke", subs: readonly Sub[]): void => {
    list.push({
      op: kind,
      colour: colourOf(kind === "fill" ? base.fillStyle : base.strokeStyle),
      alpha: base.globalAlpha,
      width: kind === "stroke" ? base.lineWidth * scale() : 0,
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
      path.push(box(x, y, w, h, boxRadius(r ?? 0)));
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
    fillText(text: string, x: number, y: number) {
      const p = at(x, y);
      list.push({
        op: "text",
        text,
        x: p.x,
        y: p.y,
        colour: colourOf(base.fillStyle),
        alpha: base.globalAlpha,
      });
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
  return list;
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

// Spec 3 and 3.4: one firework, a nest explosion `ms` after it began, centred on (x, y) in
// reference pixels at 12 px per cell.
function firework(f: Firework): Op[] {
  return ops((ctx) => {
    ctx.translate(f.x, f.y);
    ctx.scale(12, 12);
    view.drawExplosion(ctx, f.ms);
  });
}

// Checks that drawCelebration with `fireworks` draws each of them first, as a nest explosion at
// 12 px per cell, in any order, and then everything it draws without them, unchanged.
function expectFireworksFirst(
  fireworks: readonly Firework[],
  over: Partial<Look> = {},
  screen: Screen = SCREEN,
): void {
  const without = ops((ctx) =>
    celebration.drawCelebration(ctx, screen, look({ ...over, fireworks: [] })),
  );
  const withThem = ops((ctx) =>
    celebration.drawCelebration(ctx, screen, look({ ...over, fireworks })),
  );
  const extra = withThem.length - without.length;
  expect(extra, "the fireworks draw something").toBeGreaterThan(0);
  expect(
    sameValue(withThem.slice(extra), without),
    "everything else is drawn after the fireworks, as without them",
  ).toBe(true);
  const block = withThem.slice(0, extra);
  const left = [...fireworks];
  let at = 0;
  while (at < block.length) {
    const i = left.findIndex((f) => {
      const one = firework(f);
      return sameValue(block.slice(at, at + one.length), one);
    });
    expect(
      i,
      `what is drawn first from op ${at} is not one of the fireworks given, drawn as a nest explosion at 12 px per cell`,
    ).toBeGreaterThanOrEqual(0);
    if (i < 0) return;
    at += firework(left[i]).length;
    left.splice(i, 1);
  }
  expect(left, "fireworks not drawn").toEqual([]);
}

describe("3.4 Celebration screen: the fireworks, drawn first", () => {
  it.each([0, 75, 149, 150, 320, 400, 599])(
    "one firework at %d ms is a nest explosion (3) at 12 px per cell centred on its point, under everything else",
    (ms) => {
      expectFireworksFirst([{ x: 200, y: 150, ms }]);
    },
  );

  it.each([
    [60, 60],
    [620, 400],
    [340, 230],
    [60, 400],
    [620, 60],
  ])("a firework centred on (%d, %d) is drawn there", (x, y) => {
    expectFireworksFirst([{ x, y, ms: 100 }]);
    const [ring] = firework({ x, y, ms: 100 });
    expect(ring.op).toBe("stroke");
    if (ring.op === "stroke") {
      const [arc] = ring.subs;
      expect(arc.kind).toBe("arc");
      if (arc.kind === "arc") {
        expect(arc.x).toBeCloseTo(x, 9);
        expect(arc.y).toBeCloseTo(y, 9);
        // Spec 3: the ring's radius, 1 + 3 (1 - (1 - u)^2) cells, at 12 px a cell.
        const u = 100 / 600;
        expect(arc.r).toBeCloseTo(12 * (1 + 3 * (1 - (1 - u) ** 2)), 9);
      }
    }
  });

  it("several fireworks at different times are each drawn, all before the logo, the text and the border", () => {
    const fireworks: Firework[] = [
      { x: 100, y: 80, ms: 550 },
      { x: 500, y: 350, ms: 250 },
      { x: 330, y: 200, ms: 10 },
      { x: 610, y: 70, ms: 120 },
    ];
    expectFireworksFirst(fireworks);
    // Whatever the rows' and logo's opacities.
    expectFireworksFirst(fireworks, {
      cells: Array.from({ length: LOGO_CELLS }, () => 0.5),
      rows: [0, 0.2, 0.4, 0.6, 0.8, 1],
      newBest: 0,
      text: 0.15,
    });
  });

  it("are drawn whether or not New best! is shown", () => {
    expectFireworksFirst(
      [{ x: 300, y: 300, ms: 300 }],
      {},
      {
        ...SCREEN,
        best: 999_999,
      },
    );
  });
});

// --- Animation ------------------------------------------------------------------------------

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
  const at = celebration.celebrationTimes(random);
  return times.map((t) => celebration.celebrationLook(at, t));
}

describe("3.4 Celebration screen: the logo's intro, as on the start screen", () => {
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
        expect(l.cells).toHaveLength(LOGO_CELLS);
        for (const opacity of l.cells) {
          expect(opacity, `at ${times[i]} ms`).toBeCloseTo(expected[i], 9);
        }
      });
    },
  );

  it("each cell starts at its own random time from 0 to 1,500 ms, and every cell is shown by 1,750 ms", () => {
    const { random, given } = source(2027);
    const at = celebration.celebrationTimes(random);
    const samples: Look[] = [];
    for (let t = 0; t <= 1750; t += 10) {
      samples.push(celebration.celebrationLook(at, t));
    }
    const starts: number[] = [];
    for (let i = 0; i < LOGO_CELLS; i++) {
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

describe("3.4 Celebration screen: the intro of the rows and New best!, after the logo's", () => {
  it.each([
    // t → the six rows' opacities and New best!'s: k fades in over 250 ms from 1,750 + 150 k
    [0, [0, 0, 0, 0, 0, 0], 0],
    [1000, [0, 0, 0, 0, 0, 0], 0],
    [1750, [0, 0, 0, 0, 0, 0], 0],
    [1800, [0.2, 0, 0, 0, 0, 0], 0],
    [1875, [0.5, 0, 0, 0, 0, 0], 0],
    [2000, [1, 0.4, 0, 0, 0, 0], 0],
    [2150, [1, 1, 0.4, 0, 0, 0], 0],
    [2350, [1, 1, 1, 0.6, 0, 0], 0],
    [2500, [1, 1, 1, 1, 0.6, 0], 0],
    [2650, [1, 1, 1, 1, 1, 0.6], 0],
    [2700, [1, 1, 1, 1, 1, 0.8], 0.2],
    [2775, [1, 1, 1, 1, 1, 1], 0.5],
    [2899, [1, 1, 1, 1, 1, 1], 0.996],
    [2900, [1, 1, 1, 1, 1, 1], 1],
    [60_000, [1, 1, 1, 1, 1, 1], 1],
  ] as const)(
    "at %d ms the rows' opacities are %j and New best!'s is %d",
    (t, rows, newBest) => {
      for (const r of [0, 0.5, 0.999]) {
        const [l] = looks(constant(r), [t]);
        expect(l.rows).toHaveLength(6);
        l.rows.forEach((opacity, k) => {
          expect(opacity, `row ${k} at ${t} ms`).toBeCloseTo(rows[k], 9);
        });
        expect(l.newBest, `New best! at ${t} ms`).toBeCloseTo(newBest, 9);
      }
    },
  );
});

describe("3.4 Celebration screen: the blinking text, as on the start screen", () => {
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
    "at %d ms the opacity of PRESS SPACE TO CONTINUE is %d (1 to 0.15 over 800 ms and back, from time 0)",
    (t, opacity) => {
      const [l] = looks(constant(0.5), [t]);
      expect(l.text).toBeCloseTo(opacity, 9);
    },
  );
});

// The fireworks of a look in a fixed order, for comparing.
function sorted(fireworks: readonly Firework[]): Firework[] {
  return [...fireworks].sort((a, b) => b.ms - a.ms || a.x - b.x || a.y - b.y);
}

function expectFireworks(
  seen: readonly Firework[],
  want: readonly Firework[],
  what: string,
): void {
  expect(seen.length, `${what}: ${JSON.stringify(seen)}`).toBe(want.length);
  sorted(seen).forEach((f, i) => {
    const w = sorted(want)[i];
    expect(f.x, what).toBeCloseTo(w.x, 6);
    expect(f.y, what).toBeCloseTo(w.y, 6);
    expect(f.ms, what).toBeCloseTo(w.ms, 6);
  });
}

describe("3.4 Celebration screen: when and where the fireworks go off", () => {
  it.each([
    // r = 0: every firework at (60, 60), each 150 ms after the one before.
    [
      0,
      [
        [0, [0]],
        [149, [149]],
        [150, [150, 0]],
        [599, [599, 449, 299, 149]],
        [600, [450, 300, 150, 0]],
        [1000, [550, 400, 250, 100]],
      ],
    ],
    // r = 0.5: every firework at (340, 230), each 300 ms after the one before.
    [
      0.5,
      [
        [0, [0]],
        [299, [299]],
        [300, [300, 0]],
        [599, [599, 299]],
        [600, [300, 0]],
        [1000, [400, 100]],
        [10_000, [400, 100]],
      ],
    ],
  ] as const)(
    "with every random number %d, the fireworks running at chosen times and their ms",
    (r, expected) => {
      const point = { x: 60 + 560 * r, y: 60 + 340 * r };
      const seen = looks(
        constant(r),
        expected.map(([t]) => t),
      );
      expected.forEach(([t, running], i) => {
        expectFireworks(
          seen[i].fireworks,
          running.map((ms) => ({ ...point, ms })),
          `at ${t} ms`,
        );
      });
    },
  );

  it("with every random number 0.999, the fireworks are 449.7 ms apart at (619.44, 399.66)", () => {
    const point = { x: 60 + 560 * 0.999, y: 60 + 340 * 0.999 };
    const seen = looks(constant(0.999), [0, 449, 450, 599, 600, 1000]);
    const want = [
      [0],
      [449],
      [450, 0.3],
      [599, 149.3],
      [150.3],
      [550.3, 100.6],
    ];
    want.forEach((running, i) => {
      expectFireworks(
        seen[i].fireworks,
        running.map((ms) => ({ ...point, ms })),
        `case ${i}`,
      );
    });
  });

  it("the first begins at time 0, each next a random 150 to 450 ms after the one before began, each at a random point with x from 60 to 620 and y from 60 to 400, each running for 600 ms", () => {
    const { random, given } = source(82);
    const at = celebration.celebrationTimes(random);
    const END = 60_000;
    // Each firework seen, by its point: when it began and in how many whole ms it was seen.
    const seen = new Map<
      string,
      { x: number; y: number; from: number; n: number }
    >();
    for (let t = 0; t <= END; t++) {
      const l = celebration.celebrationLook(at, t);
      for (const f of l.fireworks) {
        expect(f.ms, `at ${t} ms`).toBeGreaterThanOrEqual(0);
        expect(f.ms, `at ${t} ms`).toBeLessThan(600);
        const key = `${f.x},${f.y}`;
        const from = t - f.ms;
        const known = seen.get(key);
        if (known === undefined) {
          seen.set(key, { x: f.x, y: f.y, from, n: 1 });
        } else {
          expect(from, `the firework at ${key}`).toBeCloseTo(known.from, 6);
          known.n++;
        }
      }
    }
    const all = [...seen.values()].sort((a, b) => a.from - b.from);
    expect(all.length).toBeGreaterThan(130);
    expect(all.length).toBeLessThan(400);
    expect(all[0].from).toBeCloseTo(0, 9);
    const near = (v: number): boolean =>
      given.some((r) => Math.abs(r - v) < 1e-9);
    const gaps: number[] = [];
    all.forEach((f, i) => {
      const what = `firework ${i} at (${f.x}, ${f.y}) from ${f.from} ms`;
      expect(f.x, what).toBeGreaterThanOrEqual(60);
      expect(f.x, what).toBeLessThanOrEqual(620);
      expect(f.y, what).toBeGreaterThanOrEqual(60);
      expect(f.y, what).toBeLessThanOrEqual(400);
      expect(near((f.x - 60) / 560), `${what}: x is not 60 + 560 r`).toBe(true);
      expect(near((f.y - 60) / 340), `${what}: y is not 60 + 340 r`).toBe(true);
      // Each runs for 600 ms: seen in 600 whole ms, unless the end cuts it short.
      if (f.from + 600 <= END) expect(f.n, what).toBe(600);
      if (i > 0) {
        const gap = f.from - all[i - 1].from;
        expect(gap, what).toBeGreaterThanOrEqual(150 - 1e-6);
        expect(gap, what).toBeLessThanOrEqual(450 + 1e-6);
        expect(
          near((gap - 150) / 300),
          `${what}: its gap is not 150 + 300 r`,
        ).toBe(true);
        gaps.push(gap);
      }
    });
    // For as long as the screen is shown: the last began less than 450 ms before the end.
    expect(END - (all.at(-1)?.from ?? 0)).toBeLessThanOrEqual(450);
    // Random: spread over the range and over the area, x and y drawn apart.
    expect(Math.min(...gaps)).toBeLessThan(200);
    expect(Math.max(...gaps)).toBeGreaterThan(400);
    expect(Math.min(...all.map((f) => f.x))).toBeLessThan(100);
    expect(Math.max(...all.map((f) => f.x))).toBeGreaterThan(580);
    expect(Math.min(...all.map((f) => f.y))).toBeLessThan(100);
    expect(Math.max(...all.map((f) => f.y))).toBeGreaterThan(360);
    expect(
      all.some((f) => Math.abs((f.x - 60) / 560 - (f.y - 60) / 340) > 0.1),
    ).toBe(true);
  }, 60_000);

  it("two showings with different sources go off at different times and points", () => {
    const a = looks(source(1).random, [0, 1000, 2000, 3000]);
    const b = looks(source(2).random, [0, 1000, 2000, 3000]);
    expect(
      sameValue(
        a.map((l) => l.fireworks),
        b.map((l) => l.fireworks),
      ),
    ).toBe(false);
  });
});

describe("3.4 Celebration screen / 2.8 Controls: its keys", () => {
  it.each([" ", "Enter"])(
    "%j does nothing before 500 ms, so that a key pressed in the last moments of play does not skip the screen",
    (key) => {
      for (const t of [0, 1, 100, 250, 499, 499.9]) {
        expect(
          celebration.celebrationKey(key, t),
          `at ${t} ms`,
        ).toBeUndefined();
      }
    },
  );

  it.each([" ", "Enter"])(
    "%j goes to the start screen from 500 ms on",
    (key) => {
      for (const t of [500, 500.1, 501, 1750, 3000, 60_000]) {
        expect(celebration.celebrationKey(key, t), `at ${t} ms`).toBe("start");
      }
    },
  );

  it("Esc goes to the start screen at any time", () => {
    for (const t of [0, 100, 499, 500, 60_000]) {
      expect(celebration.celebrationKey("Escape", t), `at ${t} ms`).toBe(
        "start",
      );
    }
  });

  it("M, in either case, toggles mute at any time", () => {
    for (const key of ["m", "M"]) {
      for (const t of [0, 499, 500, 60_000]) {
        expect(celebration.celebrationKey(key, t), `${key} at ${t} ms`).toBe(
          "mute",
        );
      }
    }
  });

  it.each([
    "a",
    "p",
    "P",
    "q",
    "Q",
    "r",
    "R",
    "x",
    "1",
    "5",
    "ArrowUp",
    "Tab",
    "Spacebar",
  ])("%j does nothing", (key) => {
    for (const t of [0, 499, 500, 60_000]) {
      expect(celebration.celebrationKey(key, t), `at ${t} ms`).toBeUndefined();
    }
  });
});
