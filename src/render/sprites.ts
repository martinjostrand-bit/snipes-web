import type { Point } from "../core/grid";
import { createRng, nextFloat, type Rng } from "../core/rng";
import type { GameState } from "../core/state";

// Spec 3: the Vermazer, Mazerat, ghost and shot sprites, flat-vector redraws of the original's
// characters, and the looks they are drawn with: blinks, eyebrows and open mouths. Each sprite
// is drawn over its footprint, whose top-left corner is the context's origin, at 16 pixels per
// cell; its shapes are given in a reference frame, scaled uniformly to fit and centred.

const CELL_PX = 16;

// Spec 3 (Vermazer) colours.
const BODY = "#e8eef5";
const SHADE = "#aebdcc";
const PUPIL = "#05070d";
const ACCENT = "#35e0ff";

// Spec 3 (Mazerat) colours.
const HEAD = "#3ddc5a";
const HEAD_SHADE = "#24a844";
const DARK = "#05070d";
const GLINT = "#b8ffc8";
const TEETH = "#e8eef5";
const ARROW = "#8dffa6";

// Spec 3 (Shots) colours.
const SNOWFLAKE = "#9fdcff";
const CIRCLE = "#ffd84a";

// Spec 3: an open mouth's bottom edge and lower teeth are drawn this much lower.
const MOUTH_DROP = 6;

// Spec 3: how long a blink, a showing of the eyebrows and an open mouth last, and the random
// gaps before a blink and a random showing of the eyebrows, in ticks.
const BLINK_TICKS = 7;
const BLINK_GAP = [120, 300] as const;
const BROWS_TICKS = 36;
const BROWS_GAP = [180, 360] as const;
const MOUTH_TICKS = 9;

type Pair = readonly [number, number];

// A rectangle filled in `colour`, with rounded corners of radius `r`.
export function box(
  ctx: CanvasRenderingContext2D,
  colour: string,
  x: number,
  y: number,
  w: number,
  h: number,
  r = 0,
): void {
  ctx.fillStyle = colour;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

// A polygon filled in `colour`.
export function polygon(
  ctx: CanvasRenderingContext2D,
  colour: string,
  [x0, y0]: Pair,
  ...points: Pair[]
): void {
  ctx.fillStyle = colour;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

// Draws with `draw` in a reference frame of `width` x `height` scaled uniformly to fit a box of
// `boxW` x `boxH` pixels at (`boxX`, 0) and centred on it.
function inFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  boxX: number,
  boxW: number,
  boxH: number,
  draw: () => void,
): void {
  const scale = Math.min(boxW / width, boxH / height);
  ctx.save();
  ctx.translate(boxX + (boxW - width * scale) / 2, (boxH - height * scale) / 2);
  ctx.scale(scale, scale);
  draw();
  ctx.restore();
}

// Spec 3: the Vermazer over its 4 x 4 cells: two square eyes above two outward-pointing
// triangles. The pupils look in the last firing direction `aim` ((0, 0) before the first
// shot); while blinking each eye is only its shade strip; the eyebrows are drawn last.
export function drawVermazer(
  ctx: CanvasRenderingContext2D,
  aim: Point,
  look: { blinking: boolean; brows: boolean },
): void {
  inFrame(ctx, 132, 134, 0, 4 * CELL_PX, 4 * CELL_PX, () => {
    for (const x of [0, 72]) {
      if (!look.blinking) box(ctx, BODY, x, 0, 60, 50, 8);
      box(ctx, SHADE, x, 36, 60, 14, 4);
    }
    if (!look.blinking) {
      // The left eye's slit; a diagonal takes the x of its horizontal part and the y and
      // height of its vertical part.
      const x = aim.x > 0 ? 38 : aim.x < 0 ? 10 : 24;
      const [y, h] = aim.y < 0 ? [2, 30] : aim.y > 0 ? [14, 30] : [8, 34];
      for (const dx of [0, 72]) {
        box(ctx, PUPIL, x + dx, y, 12, h, 3);
        box(ctx, ACCENT, x + dx + 2, y + 3, 4, 8);
      }
    }
    polygon(ctx, BODY, [0, 98], [62, 62], [62, 134]);
    polygon(ctx, SHADE, [0, 98], [62, 98], [62, 134]);
    polygon(ctx, BODY, [132, 98], [70, 62], [70, 134]);
    polygon(ctx, SHADE, [132, 98], [70, 98], [70, 134]);
    box(ctx, ACCENT, 63, 74, 6, 48, 2);
    if (look.brows) {
      polygon(ctx, ACCENT, [-6, -20], [62, -8], [60, 0], [-4, -10]);
      polygon(ctx, ACCENT, [138, -20], [70, -8], [72, 0], [136, -10]);
    }
  });
}

// Spec 3: the Mazerat's head, upright, over the 2 x 2 cells whose left edge is `x` pixels from
// the context's origin.
function drawHead(
  ctx: CanvasRenderingContext2D,
  x: number,
  look: { blinking: boolean; mouthOpen: boolean },
): void {
  inFrame(ctx, 100, 90, x, 2 * CELL_PX, 2 * CELL_PX, () => {
    box(ctx, HEAD, 0, 0, 100, 90, 8);
    box(ctx, HEAD_SHADE, 0, 66, 100, 24, 6);
    if (!look.blinking) {
      polygon(ctx, DARK, [16, 28], [44, 37], [44, 50], [16, 45]);
      polygon(ctx, DARK, [84, 28], [56, 37], [56, 50], [84, 45]);
      box(ctx, GLINT, 37, 40, 4, 6);
      box(ctx, GLINT, 59, 40, 4, 6);
    }
    const drop = look.mouthOpen ? MOUTH_DROP : 0;
    box(ctx, DARK, 24, 58, 52, 16 + drop, 2);
    for (const left of [27, 39, 53, 65]) {
      polygon(ctx, TEETH, [left, 58], [left + 8, 58], [left + 4, 66]);
    }
    for (const left of [33, 55]) {
      polygon(
        ctx,
        TEETH,
        [left, 74 + drop],
        [left + 6, 67 + drop],
        [left + 12, 74 + drop],
      );
    }
  });
}

// Spec 2.4 and 3: a Mazerat over its 4 x 2 cells: the upright head on its face half (the right
// half when it goes down-left, left or up-left) and, in its spear half, the arrow at the
// head's scale, centred on the half and turned to its direction `dir`.
export function drawMazerat(
  ctx: CanvasRenderingContext2D,
  dir: { readonly dx: number; readonly dy: number },
  look: { blinking: boolean; mouthOpen: boolean },
): void {
  const facesRight = dir.dx < 0;
  drawHead(ctx, facesRight ? 2 * CELL_PX : 0, look);
  drawArrow(ctx, facesRight ? CELL_PX : 3 * CELL_PX, dir);
}

// Spec 3: the Mazerat's arrow at the head's scale, its centre (124, 45) on (`x`, CELL_PX)
// pixels from the context's origin, turned to the direction `dir`.
function drawArrow(
  ctx: CanvasRenderingContext2D,
  x: number,
  dir: { readonly dx: number; readonly dy: number },
): void {
  ctx.save();
  ctx.translate(x, CELL_PX);
  ctx.rotate(Math.atan2(dir.dy, dir.dx));
  // The head's scale: its 100 reference units across fill 2 cells.
  ctx.scale((2 * CELL_PX) / 100, (2 * CELL_PX) / 100);
  ctx.translate(-124, -45);
  drawArrowShapes(ctx);
  ctx.restore();
}

// Spec 3: the Mazerat's arrow pointing right, in the head's reference frame, centred on
// (124, 45).
export function drawArrowShapes(ctx: CanvasRenderingContext2D): void {
  box(ctx, ARROW, 104, 42, 20, 6);
  polygon(ctx, ARROW, [120, 32], [144, 45], [120, 58], [126, 45]);
}

// Spec 3: a ghost over its 2 x 2 cells: the Mazerat's head without the arrow, its mouth shut.
export function drawGhost(
  ctx: CanvasRenderingContext2D,
  look: { blinking: boolean },
): void {
  drawHead(ctx, 0, { ...look, mouthOpen: false });
}

// Spec 3: the Vermazer's `n`-th shot in its game over its 2 x 2 cells, in a reference frame in
// which they span 0-100: the 1st, 3rd, 5th ... a snowflake of three bars with two branches on
// each of its six arms, the 2nd, 4th ... a disc.
export function drawVermazerShot(
  ctx: CanvasRenderingContext2D,
  n: number,
): void {
  inFrame(ctx, 100, 100, 0, 2 * CELL_PX, 2 * CELL_PX, () => {
    if (n % 2 === 0) {
      ctx.fillStyle = CIRCLE;
      ctx.beginPath();
      ctx.arc(50, 50, 30, 0, 2 * Math.PI);
      ctx.fill();
      return;
    }
    // Each arm along the x axis of its own frame, turned clockwise on screen.
    const turned = (degrees: number, draw: () => void): void => {
      ctx.save();
      ctx.rotate((degrees * Math.PI) / 180);
      draw();
      ctx.restore();
    };
    ctx.translate(50, 50);
    for (const degrees of [90, 30, 150]) {
      turned(degrees, () => box(ctx, SNOWFLAKE, -44, -5, 88, 10));
    }
    for (let arm = 30; arm < 360; arm += 60) {
      turned(arm, () => {
        ctx.translate(26, 0);
        for (const side of [60, -60]) {
          turned(side, () => box(ctx, SNOWFLAKE, 0, -4, 20, 8));
        }
      });
    }
  });
}

// Spec 3: a Mazerat's shot over its 2 x 2 cells: the Mazerat's arrow, centred on them and
// turned to the shot's direction `dir`.
export function drawMazeratShot(
  ctx: CanvasRenderingContext2D,
  dir: { readonly dx: number; readonly dy: number },
): void {
  drawArrow(ctx, CELL_PX, dir);
}

// --- Looks -----------------------------------------------------------------------------------

// Spec 3: when a Mazerat or ghost blinks next, and until when a Mazerat's mouth is open, in ticks.
interface FaceTimes {
  readonly blinkFrom: number;
  readonly mouthUntil: number;
}

// Spec 3 and 4.3: what the sprites look like, which changes only with the ticks that run. The
// random gaps come from the view's own generator, never from the game's PRNG. Something shown
// from tick `from` until tick `until` is shown after the ticks from `from` to `until` - 1.
export interface Looks {
  /** The ticks run since the game started. */
  readonly tick: number;
  readonly rng: Rng;
  /** When the Vermazer's blink begins; it lasts BLINK_TICKS. */
  readonly blinkFrom: number;
  /** When the Vermazer's eyebrows are shown from and until. */
  readonly browsFrom: number;
  readonly browsUntil: number;
  /** Each Mazerat's and ghost's, by its identity. */
  readonly faces: ReadonlyMap<number, FaceTimes>;
}

// Spec 3: a random whole number of ticks from `gap[0]` to `gap[1]`.
function draw(rng: Rng, [low, high]: Pair): [ticks: number, next: Rng] {
  const [v, next] = nextFloat(rng);
  return [low + Math.floor(v * (high - low + 1)), next];
}

// Spec 3: the looks when a game starts, from the view's generator seeded with `seed`: the
// Vermazer does not blink and its eyebrows are hidden. Its first blink begins a random 120 to
// 300 ticks after the game started, and the first showing of its eyebrows 180 to 360 after
// its first tick.
export function startLooks(seed: number): Looks {
  const [blink, rng] = draw(createRng(seed), BLINK_GAP);
  const [brows, next] = draw(rng, BROWS_GAP);
  return {
    tick: 0,
    rng: next,
    blinkFrom: blink,
    browsFrom: 1 + brows,
    browsUntil: 1 + brows + BROWS_TICKS,
    faces: new Map(),
  };
}

// Spec 3: the looks after one more tick has run, `state` being the state `step` returned for
// it. A shot fired by the Vermazer on it shows the eyebrows for 36 ticks from it and cancels a
// random showing not yet begun; when a showing or a blink ends, the next begins a random gap
// later. A Mazerat or ghost new on it first blinks a random 120 to 300 ticks later, and a Mazerat
// whose shot appeared on it opens its mouth for 9 ticks.
export function tickLooks(looks: Looks, state: GameState): Looks {
  const tick = looks.tick + 1;
  let { rng, blinkFrom, browsFrom, browsUntil } = looks;
  let gap: number;
  // The Vermazer's shots fired on this tick follow the ones that were in flight before it.
  if (state.shots.length > state.motion.movedShots) {
    browsFrom = tick;
    browsUntil = tick + BROWS_TICKS;
  }
  if (tick === browsUntil) {
    [gap, rng] = draw(rng, BROWS_GAP);
    browsFrom = tick + gap;
    browsUntil = browsFrom + BROWS_TICKS;
  }
  if (tick === blinkFrom + BLINK_TICKS) {
    [gap, rng] = draw(rng, BLINK_GAP);
    blinkFrom = tick + gap;
  }
  const faces = new Map<number, FaceTimes>();
  for (const { id } of [...state.mazerats, ...state.ghosts]) {
    let face = looks.faces.get(id);
    if (face === undefined || tick === face.blinkFrom + BLINK_TICKS) {
      [gap, rng] = draw(rng, BLINK_GAP);
      face = { blinkFrom: tick + gap, mouthUntil: face?.mouthUntil ?? 0 };
    }
    if (state.fired.includes(id)) {
      face = { ...face, mouthUntil: tick + MOUTH_TICKS };
    }
    faces.set(id, face);
  }
  return { tick, rng, blinkFrom, browsFrom, browsUntil, faces };
}

function blinks(tick: number, from: number): boolean {
  return from <= tick && tick < from + BLINK_TICKS;
}

// Spec 3: how the Vermazer is drawn.
export function vermazerLook(looks: Looks): {
  blinking: boolean;
  brows: boolean;
} {
  const { tick } = looks;
  return {
    blinking: blinks(tick, looks.blinkFrom),
    brows: looks.browsFrom <= tick && tick < looks.browsUntil,
  };
}

// Spec 3: how `state.mazerats[i]` is drawn, `state` being the state given to the last tickLooks.
export function mazeratLook(
  looks: Looks,
  state: GameState,
  i: number,
): { blinking: boolean; mouthOpen: boolean } {
  const face = looks.faces.get(state.mazerats[i].id);
  return {
    blinking: face !== undefined && blinks(looks.tick, face.blinkFrom),
    mouthOpen: face !== undefined && looks.tick < face.mouthUntil,
  };
}

// Spec 3: how `state.ghosts[i]` is drawn, as for mazeratLook.
export function ghostLook(
  looks: Looks,
  state: GameState,
  i: number,
): { blinking: boolean } {
  const face = looks.faces.get(state.ghosts[i].id);
  return {
    blinking: face !== undefined && blinks(looks.tick, face.blinkFrom),
  };
}
