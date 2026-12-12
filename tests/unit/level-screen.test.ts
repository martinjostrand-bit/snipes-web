import { describe, expect, it } from "vitest";
import type { Point } from "../../src/core/grid";
import {
  describeShape,
  findRun,
  recordingContext,
  sameShape,
  type Shape,
} from "../recorder";
import { recordScreen, type Drawing, type Text } from "../screen-recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as level from "../../src/render/level";
import * as sprites from "../../src/render/sprites";

// Spec 2.8, 2.11, 3, 3.1, 3.4 and 9.1 WP 26: the level screen, shown after each campaign level
// but the last, drawn and animated as in 3.4, the start screen's way (3.1).
//
// The level screen is drawn by plain functions in src/render/level.ts:
//
// - `levelLines(screen)`: its text lines, in order, which joined by "; " are its accessible
//   name: "LEVEL C5 CLEARED", "LEVEL 8 OF 78", each statistic row's label and value joined by a
//   space ("Enemies killed 12", …, "Total points 9000") and "PRESS SPACE TO CONTINUE".
//   `screen` is `{ level, stats, total }`: the number n (1 to 78) of the level just cleared,
//   its statistics as `levelStats` gives them (src/core/campaign.ts: `{ enemiesKilled,
//   nestsDestroyed, seconds, shotsFired, points }`) and the campaign score.
// - `levelTimes(random)`: the random times of one showing of the level screen, drawn from
//   `random`, a source of numbers from 0 (inclusive) to 1 (exclusive) that is never the game's
//   PRNG. A random time from a to b ms is a + r * (b - a) for the next number r it gives. Its
//   result is only passed to `levelLook`, which may draw more numbers from it as time goes on.
// - `levelLook(times, t)`: how the screen looks at time `t` ms (from 0, when it is shown), for
//   times that do not go down from one call to the next: `{ rows, text, brows, glance, arrow }`:
//   the opacity of each of the 6 statistic rows from the top (0 to 1), the opacity of
//   "PRESS SPACE TO CONTINUE", whether the Vermazer's eyebrows are shown, whether its pupils
//   glance right, and the turn of the left Mazerat's arrow in degrees, positive clockwise on
//   screen (the right Mazerat's is mirrored).
// - `drawLevel(ctx, screen, look)`: draws the level screen for `screen` as it looks (`look`, as
//   `levelLook` gives it) in the 680 x 460 reference frame, at the context's current
//   transform, as `drawStart` does (3.1). The page sets the transform and fills the window's
//   background.
// - `levelKey(key, t)`: what a key press does on the level screen at time `t` ms, by
//   `KeyboardEvent.key`: "next" (start the next level) for Space (" ") or Enter from 500 ms on,
//   "start" (end the campaign and go to the start screen) for Escape at any time, "mute" for M
//   in either case; anything else, and Space or Enter before 500 ms, undefined.
//
// The drawing is checked with the recording context of tests/screen-recorder.ts, as the start
// screen's is (WP 22): the shapes filled, each with its global alpha, the text drawn with
// `fillText` and the rounded rectangles stroked. Text lines are drawn with `fillText` in the
// given size of the generic `monospace` font, with `textBaseline` "middle" at the line's y. A
// row's label and value are drawn at the row's opacity with the context's `globalAlpha`, as is
// the blinking text. The Vermazer and the Mazerats' heads of the scene are drawn by the game's
// own sprite code, as on the start screen.

const ACCENT = "#35e0ff";
const LIGHT = "#aebdcc";
const WHITE = "#e8eef5";
const BORDER = "#3a5bd9";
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
  readonly level: number;
  readonly stats: Stats;
  readonly total: number;
}

interface Look {
  readonly rows: readonly number[];
  readonly text: number;
  readonly brows: boolean;
  readonly glance: boolean;
  readonly arrow: number;
}

const STATS: Stats = {
  enemiesKilled: 12,
  nestsDestroyed: 5,
  seconds: 245,
  shotsFired: 30,
  points: 1500,
};

// Level 8, C5, the example of 3 and 3.4.
const C5: Screen = { level: 8, stats: STATS, total: 9000 };

const ROW_Y = [245, 270, 295, 320, 345, 370];
const LABELS = [
  "Enemies killed",
  "Nests destroyed",
  "Time",
  "Shots fired",
  "Level points",
  "Total points",
];

function radians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function look(over: Partial<Look> = {}): Look {
  return {
    rows: [1, 1, 1, 1, 1, 1],
    text: 1,
    brows: false,
    glance: false,
    arrow: 0,
    ...over,
  };
}

function drawn(over: Partial<Look> = {}, screen: Screen = C5): Drawing {
  return recordScreen((ctx) => level.drawLevel(ctx, screen, look(over)));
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

// ===========================================================================================

describe("3.4 Level screen: its text lines and accessible name", () => {
  it("are the heading, the level of 78, each row's label and value joined by a space, and PRESS SPACE TO CONTINUE", () => {
    expect(level.levelLines(C5)).toEqual([
      "LEVEL C5 CLEARED",
      "LEVEL 8 OF 78",
      "Enemies killed 12",
      "Nests destroyed 5",
      "Time 4:05",
      "Shots fired 30",
      "Level points 1500",
      "Total points 9000",
      "PRESS SPACE TO CONTINUE",
    ]);
    expect(level.levelLines(C5).join("; ")).toBe(
      "LEVEL C5 CLEARED; LEVEL 8 OF 78; Enemies killed 12; Nests destroyed 5; Time 4:05; " +
        "Shots fired 30; Level points 1500; Total points 9000; PRESS SPACE TO CONTINUE",
    );
  });

  it.each([
    [1, "A1"],
    [2, "A5"],
    [3, "A9"],
    [40, "N1"],
    [77, "Z5"],
  ])("name level %d by its skill level %s", (n, skill) => {
    const lines = level.levelLines({ ...C5, level: n });
    expect(lines[0]).toBe(`LEVEL ${skill} CLEARED`);
    expect(lines[1]).toBe(`LEVEL ${n} OF 78`);
  });

  it.each([
    [0, "0:00"],
    [5, "0:05"],
    [59, "0:59"],
    [60, "1:00"],
    [245, "4:05"],
    [599, "9:59"],
    [3599, "59:59"],
    [3600, "60:00"],
    [7880, "131:20"],
  ])(
    "show %d seconds as %s: minutes, a colon and two-digit seconds, with no hours",
    (seconds, time) => {
      const lines = level.levelLines({
        ...C5,
        stats: { ...STATS, seconds },
      });
      expect(lines[4]).toBe(`Time ${time}`);
    },
  );

  it("show numbers as whole numbers in plain digits with no separators", () => {
    const lines = level.levelLines({
      level: 77,
      stats: {
        enemiesKilled: 1234,
        nestsDestroyed: 0,
        seconds: 0,
        shotsFired: 10_000,
        points: 98_765,
      },
      total: 1_234_567,
    });
    expect(lines.slice(2, 8)).toEqual([
      "Enemies killed 1234",
      "Nests destroyed 0",
      "Time 0:00",
      "Shots fired 10000",
      "Level points 98765",
      "Total points 1234567",
    ]);
  });
});

describe("3.4 Level screen: the heading and the level number", () => {
  it.each([
    ["LEVEL C5 CLEARED", 64, 28, ACCENT],
    ["LEVEL 8 OF 78", 98, 13, LIGHT],
  ] as const)(
    '"%s" at y %d, %d px monospace, %s, centred on x 340, with 4 px between characters and none after the last',
    (line, y, size, colour) => {
      const d = drawn();
      const texts = textAt(d, y);
      expect(joined(texts)).toBe(line.replace(/\s/g, ""));
      const left = Math.min(...texts.map((t) => t.left));
      const right = Math.max(...texts.map((t) => t.right));
      const n = [...line].length;
      // The recording context's characters are 0.6 of the font size wide.
      expect(right - left).toBeCloseTo(n * 0.6 * size + (n - 1) * 4, 6);
      expect((left + right) / 2).toBeCloseTo(340, 6);
      for (const t of texts) {
        expect(t.colour).toBe(colour);
        expect(t.size).toBeCloseTo(size, 9);
        expect(t.font).toMatch(/\bmonospace\b/);
        expect(t.baseline).toBe("middle");
        expect(t.alpha).toBe(1);
      }
    },
  );

  it("name the level drawn", () => {
    const d = drawn({}, { ...C5, level: 77 });
    expect(joined(textAt(d, 64))).toBe("LEVELZ5CLEARED");
    expect(joined(textAt(d, 98))).toBe("LEVEL77OF78");
  });
});

describe("3.4 Level screen: the statistic rows", () => {
  const VALUES = ["12", "5", "4:05", "30", "1500", "9000"];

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

  it("show the level's statistics and the campaign score", () => {
    const d = drawn(
      {},
      {
        level: 30,
        stats: {
          enemiesKilled: 207,
          nestsDestroyed: 10,
          seconds: 7880,
          shotsFired: 1234,
          points: 4321,
        },
        total: 65_432,
      },
    );
    expect(ROW_Y.map((y) => joined(row(d, y).value))).toEqual([
      "207",
      "10",
      "131:20",
      "1234",
      "4321",
      "65432",
    ]);
    // A value's right edge stays at x 490 however long it is.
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

  it("the rows' opacities leave the rest of the screen shown from time 0", () => {
    const d = drawn({ rows: [0, 0, 0, 0, 0, 0] });
    for (const y of [64, 98]) {
      for (const t of textAt(d, y)) expect(t.alpha).toBe(1);
    }
    expect(
      d.shapes.some((s, i) => s.colour === WHITE && d.alphas[i] === 1),
      "the Vermazer",
    ).toBe(true);
  });
});

describe("3.4 Level screen: PRESS SPACE TO CONTINUE", () => {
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

describe("3.4 Level screen: the border", () => {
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

  it("uses flat colours only: no gradient, pattern, shadow, blur, filter or image", () => {
    const d = drawn({ brows: true, rows: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5] });
    expect(
      d.problems.filter((p) =>
        /gradient|pattern|shadow|filter|drawImage|putImageData|Path2D|not a colour/.test(
          p,
        ),
      ),
    ).toEqual([]);
  });
});

// --- The scene ----------------------------------------------------------------------------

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

// drawVermazer draws the 132 x 134 reference box at scale 64 / 134 over 64 x 64 pixels,
// centred across (3).
const IN_GAME = 64 / 134;
const IN_GAME_LEFT = (64 - 132 * IN_GAME) / 2;
// drawGhost draws the head's 100 x 90 reference box at scale 0.32 over 32 x 32 pixels,
// 1.6 pixels down from the top (3).
const GHOST_SCALE = 32 / 100;
const GHOST_TOP = (32 - 90 * GHOST_SCALE) / 2;

// Spec 3.4: the scene is the start screen's, 98 px higher, centred on y 170.
const SCENE_Y = 170;

// Spec 3.1 and 3.4: the Vermazer 80 px wide, its reference box centred on (340, 170), as the
// game draws it with `aim` and `brows`.
function sceneVermazer(aim: Point, brows: boolean): Shape[] {
  const scale = 80 / 132;
  const k = scale / IN_GAME;
  return recorded(
    (ctx) => {
      ctx.translate(340 - 66 * scale - k * IN_GAME_LEFT, SCENE_Y - 67 * scale);
      ctx.scale(k, k);
    },
    (ctx) => sprites.drawVermazer(ctx, aim, { blinking: false, brows }),
  );
}

// Spec 3.1 and 3.4: a Mazerat's head 45 px wide, its reference box centred on (`cx`, 170), as
// the game draws a ghost's head.
function sceneHead(cx: number): Shape[] {
  const k = 0.45 / GHOST_SCALE;
  return recorded(
    (ctx) => {
      ctx.translate(cx - 50 * 0.45, SCENE_Y - 45 * 0.45 - k * GHOST_TOP);
      ctx.scale(k, k);
    },
    (ctx) => sprites.drawGhost(ctx, { blinking: false }),
  );
}

// Spec 3, 3.1 and 3.4: a Mazerat's arrow pointing right in the head's frame (a shaft 20 x 6 at
// (104, 42) and a head (120, 32) (144, 45) (120, 58) (126, 45)), turned clockwise by `degrees`
// about the head's centre (50, 45), mirrored about x 50 for the right Mazerat, and drawn at the
// head's scale with its reference box centred on (`cx`, 170).
function sceneArrow(cx: number, degrees: number, mirrored: boolean): Shape[] {
  const turn = radians(degrees);
  const place = ([x, y]: readonly [number, number]): Point => {
    const u = x - 50;
    const v = y - 45;
    let rx = 50 + u * Math.cos(turn) - v * Math.sin(turn);
    const ry = 45 + u * Math.sin(turn) + v * Math.cos(turn);
    if (mirrored) rx = 100 - rx;
    return {
      x: cx - 50 * 0.45 + 0.45 * rx,
      y: SCENE_Y - 45 * 0.45 + 0.45 * ry,
    };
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

describe("3.4 Level screen: the scene, the start screen's 98 px higher", () => {
  it.each([false, true])(
    "the Vermazer is drawn as in the game, 80 px wide, centred on (340, 170), its pupils looking left (eyebrows %s)",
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

  it("two Mazerats' heads, 45 px wide, centred on (150, 170) and (530, 170), are drawn as in the game with their mouths shut", () => {
    const d = drawn();
    expectRun(d, sceneHead(150), "the left Mazerat's head");
    expectRun(d, sceneHead(530), "the right Mazerat's head");
  });

  it.each([0, 10, -10, 4.5])(
    "each Mazerat's arrow points toward the Vermazer, turned about the head's centre by %d°, mirrored for the right Mazerat",
    (degrees) => {
      const d = drawn({ arrow: degrees });
      for (const shape of sceneArrow(150, degrees, false)) {
        expectShape(d, shape, "the left Mazerat's arrow");
      }
      for (const shape of sceneArrow(530, degrees, true)) {
        expectShape(d, shape, "the right Mazerat's arrow");
      }
    },
  );

  it("the scene is drawn at full opacity", () => {
    const d = drawn({ rows: [0, 0, 0, 0, 0, 0], text: 0.15 });
    const at = expectRun(d, sceneVermazer(LEFT, false), "the Vermazer");
    for (let i = at; i < at + sceneVermazer(LEFT, false).length; i++) {
      expect(d.alphas[i]).toBe(1);
    }
  });
});

// --- Animation ----------------------------------------------------------------------------

function constant(r: number): () => number {
  return () => r;
}

// A source of numbers from 0 to 1.
function source(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function looks(random: () => number, times: readonly number[]): Look[] {
  const at = level.levelTimes(random);
  return times.map((t) => level.levelLook(at, t));
}

// The spans [from, until) of whole milliseconds from 0 to `end` in which `on` holds.
function spans(
  random: () => number,
  end: number,
  on: (l: Look) => boolean,
): [from: number, until: number][] {
  const at = level.levelTimes(random);
  const result: [number, number][] = [];
  let from = -1;
  for (let t = 0; t <= end; t++) {
    const now = on(level.levelLook(at, t));
    if (now && from < 0) from = t;
    if (!now && from >= 0) {
      result.push([from, t]);
      from = -1;
    }
  }
  if (from >= 0) result.push([from, end + 1]);
  return result;
}

describe("3.4 Level screen: the intro, each row fading in", () => {
  it.each([
    // t → the six rows' opacities: row k fades in linearly over 250 ms from 200 + 150 k ms
    [0, [0, 0, 0, 0, 0, 0]],
    [200, [0, 0, 0, 0, 0, 0]],
    [250, [0.2, 0, 0, 0, 0, 0]],
    [325, [0.5, 0, 0, 0, 0, 0]],
    [350, [0.6, 0, 0, 0, 0, 0]],
    [450, [1, 0.4, 0, 0, 0, 0]],
    [600, [1, 1, 0.4, 0, 0, 0]],
    [800, [1, 1, 1, 0.6, 0, 0]],
    [950, [1, 1, 1, 1, 0.6, 0]],
    [1075, [1, 1, 1, 1, 1, 0.5]],
    [1199, [1, 1, 1, 1, 1, 0.996]],
    [1200, [1, 1, 1, 1, 1, 1]],
    [60_000, [1, 1, 1, 1, 1, 1]],
  ] as const)("at %d ms the rows' opacities are %j", (t, rows) => {
    for (const r of [0, 0.5, 0.999]) {
      const [l] = looks(constant(r), [t]);
      expect(l.rows).toHaveLength(6);
      l.rows.forEach((opacity, k) => {
        expect(opacity, `row ${k} at ${t} ms`).toBeCloseTo(rows[k], 9);
      });
    }
  });
});

describe("3.4 Level screen: the blinking text, as on the start screen", () => {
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

describe("3.4 Level screen: the Vermazer's eyebrows", () => {
  it.each([
    // r → each gap is 3,000 + 3,000 r ms
    [
      0,
      [
        [0, false],
        [1000, false],
        [2999, false],
        [3001, true],
        [3599, true],
        [3601, false],
        [6599, false],
        [6601, true],
        [7199, true],
        [7201, false],
      ],
    ],
    [
      0.5,
      [
        [0, false],
        [4499, false],
        [4501, true],
        [5099, true],
        [5101, false],
        [9599, false],
        [9601, true],
        [10_199, true],
        [10_201, false],
      ],
    ],
  ] as const)(
    "with every random number %d: hidden at first, then shown for 600 ms each time, after a random gap from time 0 or from the last showing",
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

  it("each showing lasts 600 ms and begins a random 3,000 to 6,000 ms after the previous one ended, the first after time 0", () => {
    const shows = spans(source(7), 60_000, (l) => l.brows);
    expect(shows.length).toBeGreaterThanOrEqual(7);
    let ended = 0;
    const gaps: number[] = [];
    for (const [from, until] of shows.slice(0, -1)) {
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

describe("3.4 Level screen: the Vermazer's glances", () => {
  it.each([
    // r → each gap is 2,000 + 2,000 r ms
    [
      0,
      [
        [0, false],
        [1999, false],
        [2001, true],
        [2399, true],
        [2401, false],
        [4399, false],
        [4401, true],
        [4799, true],
        [4801, false],
      ],
    ],
    [
      0.5,
      [
        [0, false],
        [2999, false],
        [3001, true],
        [3399, true],
        [3401, false],
        [6399, false],
        [6401, true],
        [6799, true],
        [6801, false],
      ],
    ],
  ] as const)(
    "with every random number %d: its pupils look left, and right for 400 ms each time, after a random gap from time 0 or from the last glance",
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

  it("each glance lasts 400 ms and begins a random 2,000 to 4,000 ms after the previous one ended, the first after time 0", () => {
    const glances = spans(source(11), 60_000, (l) => l.glance);
    expect(glances.length).toBeGreaterThanOrEqual(10);
    let ended = 0;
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

describe("3.4 Level screen: the Mazerats' arrows", () => {
  it.each([
    [0, 0],
    [100, 5],
    [300, 10],
    [600, 0],
    [800, -8.660254],
    [900, -10],
    [1200, 0],
    [12_300, 10],
  ])(
    "at %d ms the left arrow is turned %d° (10° sin(2π t / 1,200) from time 0)",
    (t, degrees) => {
      const [l] = looks(constant(0.5), [t]);
      expect(l.arrow).toBeCloseTo(degrees, 5);
    },
  );
});

describe("3.4 Level screen / 2.8 Controls: its keys", () => {
  it.each([" ", "Enter"])(
    "%j does nothing before 500 ms, so that a key pressed in the last moments of play does not skip the screen",
    (key) => {
      for (const t of [0, 1, 100, 250, 499, 499.9]) {
        expect(level.levelKey(key, t), `at ${t} ms`).toBeUndefined();
      }
    },
  );

  it.each([" ", "Enter"])("%j starts the next level from 500 ms on", (key) => {
    for (const t of [500, 500.1, 501, 1200, 60_000]) {
      expect(level.levelKey(key, t), `at ${t} ms`).toBe("next");
    }
  });

  it("Esc ends the campaign and goes to the start screen at any time", () => {
    for (const t of [0, 100, 499, 500, 60_000]) {
      expect(level.levelKey("Escape", t), `at ${t} ms`).toBe("start");
    }
  });

  it("M, in either case, toggles mute at any time", () => {
    for (const key of ["m", "M"]) {
      for (const t of [0, 499, 500, 60_000]) {
        expect(level.levelKey(key, t), `${key} at ${t} ms`).toBe("mute");
      }
    }
  });

  it.each(["a", "p", "P", "q", "Q", "r", "R", "x", "1", "5", "ArrowUp", "Tab"])(
    "%j does nothing",
    (key) => {
      for (const t of [0, 499, 500, 60_000]) {
        expect(level.levelKey(key, t), `at ${t} ms`).toBeUndefined();
      }
    },
  );
});
