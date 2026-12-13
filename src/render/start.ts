import type { Point } from "../core/grid";
import { GHOST_SIZE } from "../core/ghosts";
import { VERMAZER_SIZE } from "../core/vermazer";
import {
  box,
  drawArrowShapes,
  drawGhost,
  drawVermazer,
  polygon,
} from "./sprites";
import { CELL_PX } from "./view";

// Spec 3.1: the start screen, drawn in a reference frame of 680 x 460 px and animated by the
// time in ms since it was shown.

const WIDTH = 680;
const HEIGHT = 460;

const BORDER = "#3a5bd9";
const DEPTH = "#123d1f";
const TILE = "#0b2614";
const ARROW = "#8dffa6";
const ACCENT = "#35e0ff";
const LIGHT = "#aebdcc";
const DIM = "#6b7a8f";

// Spec 3.1: the logo's letters, 5 x 7 bitmaps, top row first.
const BITMAPS: Record<string, readonly string[]> = {
  V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
};
const LOGO_CELL = 14;
const LOGO_LEFT = 53;
const LOGO_TOP = 36;
// The slant's line: the logo's vertical centre.
const LOGO_MIDDLE = 85;
const SLANT = Math.tan((12 * Math.PI) / 180);

// Spec 3.1: the logo's filled cells: the top-left corner of each cell before the slant, and
// whether it is an arrow cell (in the top row or below an empty cell) or a head cell.
const CELLS = [..."VERMAZE"].flatMap((letter, i) =>
  BITMAPS[letter].flatMap((row, r) =>
    [...row].flatMap((ch, c) =>
      ch === "#"
        ? [
            {
              x: LOGO_LEFT + LOGO_CELL * (6 * i + c),
              y: LOGO_TOP + LOGO_CELL * r,
              arrow: r === 0 || BITMAPS[letter][r - 1][c] === ".",
            },
          ]
        : [],
    ),
  ),
);

// The logo's filled cells, in the order of StartLook.cells.
export function logoCells(): readonly {
  x: number;
  y: number;
  arrow: boolean;
}[] {
  return CELLS;
}

// Spec 3.1: where the frame goes in a window of `width` x `height`: scaled uniformly to the
// largest size that fits and centred, its top-left corner at (x, y).
export function startFrame(
  width: number,
  height: number,
): { scale: number; x: number; y: number } {
  const scale = Math.min(width / WIDTH, height / HEIGHT);
  return {
    scale,
    x: (width - WIDTH * scale) / 2,
    y: (height - HEIGHT * scale) / 2,
  };
}

// --- Animation -------------------------------------------------------------------------------

export const INTRO_MS = 1750;
const FADE_MS = 250;
const FADE_FROM = [0, 1500] as const;
const BLINK_MS = 1600;
const BROWS_MS = 600;
const BROWS_GAP = [3000, 6000] as const;
const GLANCE_MS = 400;
const GLANCE_GAP = [2000, 4000] as const;
const TURN_DEGREES = 10;
const TURN_MS = 1200;

// Spec 3.1 and 3.4: the random times of the scene in one showing of a screen. `brows` and
// `glance` are when the current or next showing of the eyebrows and glance begins; sceneLook
// moves them on as time goes on, with new random gaps from `random`.
export interface SceneTimes {
  readonly random: () => number;
  brows: number;
  glance: number;
}

// Spec 3.1: the random times of one showing of the start screen, with when each logo cell
// starts to fade in.
export interface StartTimes extends SceneTimes {
  readonly cells: readonly number[];
}

// Spec 3.1: a random time from `a` to `b` ms.
function between(random: () => number, [a, b]: readonly [number, number]) {
  return a + random() * (b - a);
}

// Spec 3.1 and 3.4: the scene's random times, its eyebrows and glances first showing a random
// gap after `from` ms. `random` gives numbers from 0 to 1 and is never the game's PRNG.
export function sceneTimes(random: () => number, from: number): SceneTimes {
  return {
    random,
    brows: from + between(random, BROWS_GAP),
    glance: from + between(random, GLANCE_GAP),
  };
}

// Spec 3.1: when each logo cell starts to fade in, a random time from 0 to 1,500 ms.
export function logoTimes(random: () => number): number[] {
  return CELLS.map(() => between(random, FADE_FROM));
}

// Spec 3.1: each logo cell's opacity at `t` ms, for the times it starts to fade in.
export function logoLook(cells: readonly number[], t: number): number[] {
  return cells.map((from) => Math.min(1, Math.max(0, (t - from) / FADE_MS)));
}

// Spec 3.1: the random times of a new showing: when each logo cell starts to fade in, and when
// the eyebrows and the glance first show after the intro.
export function startTimes(random: () => number): StartTimes {
  const cells = logoTimes(random);
  return { ...sceneTimes(random, INTRO_MS), cells };
}

// Spec 3.1 and 3.4: how the scene looks.
export interface SceneLook {
  readonly brows: boolean;
  /** Whether the Vermazer's pupils look right. */
  readonly glance: boolean;
  /** The turn of the left Mazerat's arrow in degrees, clockwise on screen. */
  readonly arrow: number;
}

// Spec 3.1: how the start screen looks at time `t` ms since it was shown.
export interface StartLook extends SceneLook {
  /** Each logo cell's opacity, in the order of logoCells(). */
  readonly cells: readonly number[];
  /** The opacity of "PRESS SPACE TO START". */
  readonly text: number;
}

// Spec 3.1 and 3.4: the scene at `t` ms, its arrows turning from `from` ms on. `t` must not go
// down from one call to the next for the same `times`.
export function sceneLook(
  times: SceneTimes,
  t: number,
  from: number,
): SceneLook {
  while (t >= times.brows + BROWS_MS) {
    times.brows += BROWS_MS + between(times.random, BROWS_GAP);
  }
  while (t >= times.glance + GLANCE_MS) {
    times.glance += GLANCE_MS + between(times.random, GLANCE_GAP);
  }
  return {
    brows: t >= times.brows,
    glance: t >= times.glance,
    arrow:
      t <= from
        ? 0
        : TURN_DEGREES * Math.sin((2 * Math.PI * (t - from)) / TURN_MS),
  };
}

// Spec 3.1: the opacity of blinking text at `t` ms: from 1 to 0.15 and back in each cycle.
export function blink(t: number): number {
  // How far the text has faded, from 0 to 1 in the first half of each blink and back to 0 in
  // the second.
  const half = (t % BLINK_MS) / (BLINK_MS / 2);
  const faded = half <= 1 ? half : 2 - half;
  return 1 - 0.85 * faded;
}

// Spec 3.1: the look at `t` ms, which must not go down from one call to the next for the same
// `times`.
export function startLook(times: StartTimes, t: number): StartLook {
  const scene = sceneLook(times, t, INTRO_MS);
  return {
    ...scene,
    cells: logoLook(times.cells, t),
    text: blink(t),
    brows: t < INTRO_MS || scene.brows,
  };
}

// --- Drawing ---------------------------------------------------------------------------------

// Spec 3.1 and 3.4: draws `text` in `size` px monospace and `colour`, centred vertically on `y`, with
// `spacing` px between characters, its left edge, centre or right edge at `x` by `align`.
// Returns its left edge.
export function write(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  colour: string,
  spacing: number,
  align: "left" | "center" | "right",
): number {
  ctx.font = `${size}px monospace`;
  ctx.fillStyle = colour;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  // With spacing, character by character, which every browser can do.
  const pieces = spacing === 0 ? [text] : [...text];
  const widths = pieces.map((piece) => ctx.measureText(piece).width);
  const width =
    widths.reduce((sum, w) => sum + w, 0) + spacing * (pieces.length - 1);
  const left =
    align === "left" ? x : align === "center" ? x - width / 2 : x - width;
  let at = left;
  pieces.forEach((piece, i) => {
    ctx.fillText(piece, at, y);
    at += widths[i] + spacing;
  });
  return left;
}

// Draws a sprite with `draw`, which draws it over a `footprint` px square as the game does,
// `scale` times the game's size, the footprint's centre on (x, y).
function sprite(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  footprint: number,
  draw: () => void,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.translate(-footprint / 2, -footprint / 2);
  draw();
  ctx.restore();
}

// The game draws the Mazerat's 100 x 90 head over its 2 x 2 cells and the Vermazer's
// 132 x 134 reference box over its 4 x 4 cells, each scaled to fit and centred (3).
const HEAD_PX = GHOST_SIZE * CELL_PX;
const HEAD_GAME_SCALE = HEAD_PX / 100;
const VERMAZER_PX = VERMAZER_SIZE * CELL_PX;
const VERMAZER_GAME_SCALE = VERMAZER_PX / 134;

// Spec 3.1: a Mazerat's head without the arrow, eyes open and mouth shut, `width` px wide and
// centred on (x, y).
function head(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
): void {
  sprite(ctx, x, y, width / 100 / HEAD_GAME_SCALE, HEAD_PX, () =>
    drawGhost(ctx, { blinking: false }),
  );
}

// Spec 3.1 and 3.4: the logo, slanted, each cell at its opacity in `cells`.
export function drawLogo(
  ctx: CanvasRenderingContext2D,
  cells: readonly number[],
) {
  ctx.save();
  ctx.translate(0, LOGO_MIDDLE);
  ctx.transform(1, 0, -SLANT, 1, 0, 0);
  ctx.translate(0, -LOGO_MIDDLE);
  CELLS.forEach(({ x, y }, i) => {
    ctx.globalAlpha = cells[i];
    box(ctx, DEPTH, x + 3, y + 3, 13, 13, 2);
  });
  CELLS.forEach(({ x, y, arrow }, i) => {
    ctx.globalAlpha = cells[i];
    if (arrow) {
      box(ctx, TILE, x + 1, y + 1, 12, 12, 2);
      box(ctx, ARROW, x + 6, y + 4, 2, 8);
      polygon(ctx, ARROW, [x + 7, y + 2], [x + 2, y + 7], [x + 12, y + 7]);
    } else {
      head(ctx, x + LOGO_CELL / 2, y + LOGO_CELL / 2, 12);
    }
  });
  ctx.restore();
}

// Spec 3.1: a Mazerat of the scene, its head 45 px wide and centred on (x, y), its arrow
// turned `degrees` clockwise about the head's centre, and mirrored when `mirrored`.
function drawSceneMazerat(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  degrees: number,
  mirrored: boolean,
): void {
  head(ctx, x, y, 45);
  ctx.save();
  // The head's reference frame, at 0.45 px per unit.
  ctx.translate(x - 50 * 0.45, y - 45 * 0.45);
  ctx.scale(0.45, 0.45);
  ctx.translate(50, 45);
  if (mirrored) ctx.scale(-1, 1);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.translate(-50, -45);
  drawArrowShapes(ctx);
  ctx.restore();
}

// Spec 3.1 and 3.4: the scene, centred on y: the Vermazer and the two Mazerats as they look.
export function drawScene(
  ctx: CanvasRenderingContext2D,
  y: number,
  look: SceneLook,
): void {
  const aim: Point = { x: look.glance ? 1 : -1, y: 0 };
  sprite(ctx, 340, y, 80 / 132 / VERMAZER_GAME_SCALE, VERMAZER_PX, () =>
    drawVermazer(ctx, aim, { blinking: false, brows: look.brows }),
  );
  drawSceneMazerat(ctx, 150, y, look.arrow, false);
  drawSceneMazerat(ctx, 530, y, look.arrow, true);
}

// Spec 3.1 and 3.4: the double border.
export function drawBorder(ctx: CanvasRenderingContext2D): void {
  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(14, 14, WIDTH - 28, HEIGHT - 28, 8);
  ctx.roundRect(20, 20, WIDTH - 40, HEIGHT - 40, 6);
  ctx.stroke();
}

const SUBTITLE = `MUTANT SNIPER MAZE RATS · v${__APP_VERSION__}`;

// Spec 3.1: the start screen's text lines, which are also its accessible name.
export const START_LINES = [
  SUBTITLE,
  "PRESS SPACE TO START",
  "© 2026 Martin Strand · Specification: Martin Strand · Code: Claude",
  "Open source under the MIT License",
  "A tribute to Snipes (1982, SuperSet Software)",
] as const;

// Spec 3.1: draws the start screen as it looks (`look`) in the reference frame, at the
// context's current transform: the border, the logo, the "82", the bar, the subtitle, the
// scene and the text. The background is left to the page.
export function drawStart(
  ctx: CanvasRenderingContext2D,
  look: StartLook,
): void {
  ctx.save();
  drawBorder(ctx);

  drawLogo(ctx, look.cells);

  const left = write(ctx, "82", 627, 151.5, 32, ACCENT, 0, "right");
  box(ctx, ACCENT, LOGO_LEFT, 150, left - 12 - LOGO_LEFT, 3);
  write(ctx, SUBTITLE, LOGO_LEFT, 176, 13, LIGHT, 4, "left");

  drawScene(ctx, 268, look);

  ctx.globalAlpha = look.text;
  write(ctx, START_LINES[1], 340, 355, 16, ACCENT, 4, "center");
  ctx.globalAlpha = 1;
  write(ctx, START_LINES[2], 340, 392, 12, LIGHT, 0, "center");
  write(ctx, START_LINES[3], 340, 412, 12, DIM, 0, "center");
  write(ctx, START_LINES[4], 340, 430, 11, DIM, 0, "center");
  ctx.restore();
}
