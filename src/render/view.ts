import { GHOST_SIZE } from "../core/ghosts";
import { cellAt, wrap, type Grid, type Point } from "../core/grid";
import { mazeGuide, type Side } from "../core/guide";
import { BLOCK_H, BLOCK_W, WALL_X, WALL_Y } from "../core/maze";
import { NEST_SIZE, type Nest } from "../core/nests";
import { features } from "../core/skill";
import { VERMAZER_SIZE } from "../core/vermazer";
import { SHOT_SIZE } from "../core/shots";
import { MAZERAT_H, MAZERAT_W } from "../core/mazerats";
import type { GameState, Slide } from "../core/state";
import {
  drawGhost,
  drawVermazer,
  drawMazerat,
  drawMazeratShot,
  drawVermazerShot,
  ghostLook,
  vermazerLook,
  mazeratLook,
  type Looks,
} from "./sprites";

// Spec 2.10 and 3: the view shows VIEW_COLS x VIEW_ROWS square cells of the maze, each CELL_PX
// canvas pixels wide and high, below one HUD row of the same height.
export const VIEW_COLS = 80;
export const VIEW_ROWS = 44;
export const CELL_PX = 16;

// The view cell of the Vermazer's top-left cell: as many columns left of the footprint as right
// of it, and as many rows above as below.
const VERMAZER_COL = (VIEW_COLS - VERMAZER_SIZE) / 2;
const VERMAZER_ROW = (VIEW_ROWS - VERMAZER_SIZE) / 2;

const FLOOR = "#0b0e17";
const WALL = "#3d6ee8";
// Spec 2.3: a nest's colour for 0-4, 5-9, 10-14 and 15-19 hits taken.
const NEST_STAGES = ["#30d0d0", "#40c040", "#f08c20", "#f03c3c"];
const LABEL = "#ccc";
// Spec 3.3: the maze guide's colour, its opacity and its blur.
const GLOW = "#35e0ff";
const GLOW_ALPHA = 0.6;
const GLOW_BLUR = 6;

// Spec 2.1 and 3: the maze cell, wrapped into the grid, drawn at the top-left of the view
// that has the Vermazer's footprint in its middle. It may be fractional.
export function viewOrigin(maze: Grid, vermazer: Point): Point {
  return wrap(maze, {
    x: vermazer.x - VERMAZER_COL,
    y: vermazer.y - VERMAZER_ROW,
  });
}

// Spec 3: where the Vermazer and each Mazerat, ghost, Vermazer's shot and Mazerat's shot of `state`
// are drawn, `alpha` (0 to 1) of a tick after `step` made it, in maze cells that may be
// fractional and are not wrapped. A step slides at an even speed from the cell it left,
// arriving when the next step is due; for a shot that bounced on its second step, that is
// from its old position to its first step's position (2.5). A new shot, and one that bounced
// on its first step, is drawn where it is. Edges are crossed the short way.
export function drawnPositions(
  state: GameState,
  alpha: number,
): {
  vermazer: Point;
  mazerats: Point[];
  ghosts: Point[];
  shots: Point[];
  mazeratShots: Point[];
} {
  const { maze, motion } = state;
  const slid = (at: Point, slide: Slide | undefined): Point => {
    if (slide === undefined) return { x: at.x, y: at.y };
    const progress = Math.min(1, (slide.age + alpha) / slide.ticks);
    const short = (to: number, from: number, size: number): number => {
      const d = (((to - from) % size) + size) % size;
      return from + (d > size / 2 ? d - size : d) * progress;
    };
    return {
      x: short(at.x, slide.from.x, maze.width),
      y: short(at.y, slide.from.y, maze.height),
    };
  };
  return {
    vermazer: slid(state.vermazer, motion.vermazer),
    mazerats: state.mazerats.map((s, i) => slid(s, motion.mazerats[i])),
    ghosts: state.ghosts.map((g, i) => slid(g, motion.ghosts[i])),
    shots: state.shots.map((s, i) => slid(s, motion.shots[i])),
    mazeratShots: state.mazeratShots.map((s, i) =>
      slid(s, motion.mazeratShots[i]),
    ),
  };
}

// Spec 3: draws the part of the maze around the Vermazer's drawn position, below the HUD row,
// with the Vermazer in the middle, `alpha` of a tick after `state` (see drawnPositions). One
// maze cell is one square character cell on the canvas. The Vermazer, Mazerats and ghosts are
// drawn with their `looks` (sprites.ts), given the same `state`. Each of the nest `explosions`
// running, its centre in maze cells and its time in ms, is drawn over the nests, and each of the
// ghosts' `bursts` running, given the same way, over the explosions. The Vermazer's dissolve or
// build-up running, if any, is drawn in its place (see VermazerEffect). Each of the `sparks`
// given, on its wall cell with its time in ms (see Spark), is drawn over the walls and the guide,
// and each of the `puffs` given, its centre in maze cells and its time in ms, over the sparks.
export function drawGame(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  alpha: number,
  looks: Looks,
  explosions: readonly { x: number; y: number; ms: number }[] = [],
  vermazer?: VermazerEffect,
  bursts: readonly { x: number; y: number; ms: number }[] = [],
  sparks: readonly (Omit<Spark, "from"> & { ms: number })[] = [],
  puffs: readonly { x: number; y: number; ms: number }[] = [],
): void {
  const { maze } = state;
  const drawn = drawnPositions(state, alpha);
  const origin = viewOrigin(maze, drawn.vermazer);
  ctx.save();
  // Everything is cut at the view's edge, so that nothing covers the HUD row.
  ctx.beginPath();
  ctx.rect(0, CELL_PX, VIEW_COLS * CELL_PX, VIEW_ROWS * CELL_PX);
  ctx.clip();
  ctx.fillStyle = FLOOR;
  ctx.fillRect(0, CELL_PX, VIEW_COLS * CELL_PX, VIEW_ROWS * CELL_PX);
  // Draws a footprint of `width` x `height` cells at `p` with `draw`, in its own pixels.
  const place = (
    p: Point,
    width: number,
    height: number,
    draw: () => void,
  ): void => {
    const at = onCanvas(maze, origin, p, width, height);
    if (at === undefined) return;
    ctx.save();
    ctx.translate(at.x, at.y);
    draw();
    ctx.restore();
  };
  drawWalls(ctx, maze, origin);
  const guide = mazeGuide(state);
  if (guide !== undefined) drawGuide(ctx, maze, origin, guide.room, guide.exit);
  for (const spark of sparks) {
    const corner = { x: spark.x - SPARK_REACH, y: spark.y - SPARK_REACH };
    const size = 2 * SPARK_REACH + 1;
    place(corner, size, size, () => {
      ctx.translate(size * (CELL_PX / 2), size * (CELL_PX / 2));
      ctx.scale(CELL_PX, CELL_PX);
      drawSpark(ctx, spark, spark.ms);
    });
  }
  for (const { x, y, ms } of puffs) {
    const corner = { x: x - PUFF_REACH, y: y - PUFF_REACH };
    place(corner, 2 * PUFF_REACH, 2 * PUFF_REACH, () => {
      ctx.translate(PUFF_REACH * CELL_PX, PUFF_REACH * CELL_PX);
      ctx.scale(CELL_PX, CELL_PX);
      drawPuff(ctx, ms);
    });
  }
  for (const nest of state.nests) {
    place(nest, NEST_SIZE, NEST_SIZE, () => drawNest(ctx, nest));
  }
  for (const { x, y, ms } of explosions) {
    const corner = { x: x - EXPLOSION_REACH, y: y - EXPLOSION_REACH };
    place(corner, 2 * EXPLOSION_REACH, 2 * EXPLOSION_REACH, () => {
      ctx.translate(EXPLOSION_REACH * CELL_PX, EXPLOSION_REACH * CELL_PX);
      ctx.scale(CELL_PX, CELL_PX);
      drawExplosion(ctx, ms);
    });
  }
  for (const { x, y, ms } of bursts) {
    const corner = { x: x - BURST_REACH, y: y - BURST_REACH };
    place(corner, 2 * BURST_REACH, 2 * BURST_REACH, () => {
      ctx.translate(BURST_REACH * CELL_PX, BURST_REACH * CELL_PX);
      ctx.scale(CELL_PX, CELL_PX);
      drawBurst(ctx, ms);
    });
  }
  state.mazerats.forEach((mazerat, i) => {
    place(drawn.mazerats[i], MAZERAT_W, MAZERAT_H, () =>
      drawMazerat(ctx, mazerat, mazeratLook(looks, state, i)),
    );
  });
  drawn.ghosts.forEach((p, i) => {
    place(p, GHOST_SIZE, GHOST_SIZE, () =>
      drawGhost(ctx, ghostLook(looks, state, i)),
    );
  });
  state.shots.forEach((shot, i) => {
    place(drawn.shots[i], SHOT_SIZE, SHOT_SIZE, () =>
      drawVermazerShot(ctx, shot.number ?? 1),
    );
  });
  state.mazeratShots.forEach((shot, i) => {
    place(drawn.mazeratShots[i], SHOT_SIZE, SHOT_SIZE, () =>
      drawMazeratShot(ctx, shot),
    );
  });
  // Spec 2.2 and 3: the Vermazer is not shown while it is out of play, between death and
  // respawn, apart from its dissolve; in play it is drawn whole, or building up for 400 ms.
  ctx.translate(VERMAZER_COL * CELL_PX, (VERMAZER_ROW + 1) * CELL_PX);
  if (state.respawn > 0) {
    if (vermazer?.kind === "dissolve") {
      drawSquares(
        ctx,
        state.aim,
        { blinking: false, brows: false },
        dissolveLook(vermazer.starts, vermazer.ms, vermazer.shown),
      );
    }
  } else if (vermazer?.kind === "buildUp" && vermazer.ms < BUILD_UP_MS) {
    drawSquares(
      ctx,
      state.aim,
      { blinking: vermazerLook(looks).blinking, brows: false },
      buildUpLook(vermazer.starts, vermazer.ms),
    );
  } else {
    drawVermazer(ctx, state.aim, vermazerLook(looks));
  }
  ctx.restore();
}

// Spec 3: the Vermazer's dissolve or build-up running: its squares' start times, its time in ms
// and, for a dissolve begun during a build-up, which squares were shown then.
export interface VermazerEffect {
  readonly kind: "dissolve" | "buildUp";
  readonly starts: readonly number[];
  readonly ms: number;
  readonly shown?: readonly boolean[];
}

// Spec 3: the Vermazer's 4 x 4 cells are split into 8 x 8 squares, numbered row by row from the
// top-left. A dissolve's squares start a random 0 to 400 ms in and take 200 ms; a build-up's a
// random 0 to 250 ms in and take 150 ms.
const SQUARES = 8;
const SQUARE_PX = (VERMAZER_SIZE * CELL_PX) / SQUARES;
const DISSOLVE_SPREAD = 400;
const DISSOLVE_FADE = 200;
const BUILD_UP_SPREAD = 250;
const BUILD_UP_GROW = 150;
const BUILD_UP_MS = 400;

type SquareLook = { scale: number; opacity: number } | undefined;

// Spec 3: the start times of the squares of a dissolve and of a build-up, from `random`.
export function dissolveTimes(random: () => number): number[] {
  return Array.from(
    { length: SQUARES * SQUARES },
    () => random() * DISSOLVE_SPREAD,
  );
}

export function buildUpTimes(random: () => number): number[] {
  return Array.from(
    { length: SQUARES * SQUARES },
    () => random() * BUILD_UP_SPREAD,
  );
}

// Spec 3: each square of a dissolve `ms` after it began, its start times `starts`: whole before
// its start, shrinking and fading for 200 ms, then not drawn (undefined). A square not `shown`
// when the dissolve began is never drawn.
export function dissolveLook(
  starts: readonly number[],
  ms: number,
  shown?: readonly boolean[],
): SquareLook[] {
  return starts.map((s, k) => {
    if (shown !== undefined && !shown[k]) return undefined;
    if (ms < s) return { scale: 1, opacity: 1 };
    if (ms >= s + DISSOLVE_FADE) return undefined;
    const v = 1 - (ms - s) / DISSOLVE_FADE;
    return { scale: v, opacity: v };
  });
}

// Spec 3: each square of a build-up `ms` after it began: not drawn (undefined) before its start,
// growing and appearing for 150 ms, then whole.
export function buildUpLook(
  starts: readonly number[],
  ms: number,
): SquareLook[] {
  return starts.map((s) => {
    if (ms < s) return undefined;
    if (ms >= s + BUILD_UP_GROW) return { scale: 1, opacity: 1 };
    const v = (ms - s) / BUILD_UP_GROW;
    return { scale: v, opacity: v };
  });
}

// Spec 3: the Vermazer's sprite over its 4 x 4 cells in `squares`, each showing the part of the
// sprite inside it, scaled about its own centre and drawn with its opacity.
function drawSquares(
  ctx: CanvasRenderingContext2D,
  aim: Point,
  look: { blinking: boolean; brows: boolean },
  squares: readonly SquareLook[],
): void {
  squares.forEach((square, k) => {
    if (square === undefined || square.scale <= 0 || square.opacity <= 0) {
      return;
    }
    const x = (k % SQUARES) * SQUARE_PX;
    const y = Math.floor(k / SQUARES) * SQUARE_PX;
    const centre = SQUARE_PX / 2;
    ctx.save();
    ctx.translate(x + centre, y + centre);
    ctx.scale(square.scale, square.scale);
    ctx.translate(-x - centre, -y - centre);
    ctx.beginPath();
    ctx.rect(x, y, SQUARE_PX, SQUARE_PX);
    ctx.clip();
    ctx.globalAlpha *= square.opacity;
    drawVermazer(ctx, aim, look);
    ctx.restore();
  });
}

// Spec 4.3: the sprite preview, `?preview=sprites`: the sprites still on the dark background,
// each centred in a slot of 6 x 6 cells, in rows of 9 slots from the top-left corner: the
// Vermazer without and with eyebrows, each in the 8 directions and then before the first shot;
// a Mazerat with its mouth shut and open, in the 8 directions; a ghost; the Vermazer's
// snowflake and circle shots; and a Mazerat's shot in the 8 directions.
export function drawPreview(ctx: CanvasRenderingContext2D): void {
  const slot = 6 * CELL_PX;
  const directions = [
    { dx: 1, dy: 0 },
    { dx: 1, dy: 1 },
    { dx: 0, dy: 1 },
    { dx: -1, dy: 1 },
    { dx: -1, dy: 0 },
    { dx: -1, dy: -1 },
    { dx: 0, dy: -1 },
    { dx: 1, dy: -1 },
  ];
  // Draws a footprint of `width` x `height` cells with `draw`, centred in a slot.
  const inSlot = (
    col: number,
    row: number,
    width: number,
    height: number,
    draw: () => void,
  ): void => {
    ctx.save();
    ctx.translate(
      col * slot + (slot - width * CELL_PX) / 2,
      row * slot + (slot - height * CELL_PX) / 2,
    );
    draw();
    ctx.restore();
  };
  ctx.fillStyle = FLOOR;
  ctx.fillRect(0, 0, VIEW_COLS * CELL_PX, (VIEW_ROWS + 1) * CELL_PX);
  [false, true].forEach((brows, row) => {
    [...directions, { dx: 0, dy: 0 }].forEach(({ dx, dy }, col) => {
      inSlot(col, row, VERMAZER_SIZE, VERMAZER_SIZE, () =>
        drawVermazer(ctx, { x: dx, y: dy }, { blinking: false, brows }),
      );
    });
  });
  [false, true].forEach((mouthOpen, i) => {
    directions.forEach((dir, col) => {
      inSlot(col, 2 + i, MAZERAT_W, MAZERAT_H, () =>
        drawMazerat(ctx, dir, { blinking: false, mouthOpen }),
      );
    });
  });
  inSlot(0, 4, GHOST_SIZE, GHOST_SIZE, () =>
    drawGhost(ctx, { blinking: false }),
  );
  [1, 2].forEach((n, col) => {
    inSlot(col, 5, SHOT_SIZE, SHOT_SIZE, () => drawVermazerShot(ctx, n));
  });
  directions.forEach((dir, col) => {
    inSlot(col, 6, SHOT_SIZE, SHOT_SIZE, () => drawMazeratShot(ctx, dir));
  });
}

// Where a footprint of `width` x `height` cells at `p` is drawn, in canvas pixels, or undefined
// when no part of it is in the view. The view column and row are counted from -width and
// -height, so that a footprint is also drawn when only its right or lower part is in the view.
function onCanvas(
  maze: Grid,
  origin: Point,
  p: Point,
  width: number,
  height: number,
): Point | undefined {
  const at = wrap(maze, {
    x: p.x - origin.x + width,
    y: p.y - origin.y + height,
  });
  if (at.x >= VIEW_COLS + width || at.y >= VIEW_ROWS + height) {
    return undefined;
  }
  return { x: (at.x - width) * CELL_PX, y: (at.y - height + 1) * CELL_PX };
}

// Spec 3: walls are double solid lines, joined to the wall cells next to them. Each line runs
// along the edge of a band through the middle of the wall cells: the band is drawn in the
// wall's colour and its middle in the floor's again, so that corners and crossings join.
function drawWalls(
  ctx: CanvasRenderingContext2D,
  maze: Grid,
  origin: Point,
): void {
  const base = { x: Math.floor(origin.x), y: Math.floor(origin.y) };
  const left = (base.x - origin.x) * CELL_PX;
  const top = (base.y - origin.y + 1) * CELL_PX;
  const wall = (x: number, y: number): boolean =>
    cellAt(maze, { x, y }) === "wall";
  ctx.beginPath();
  // One cell more on every side, for the lines that come into the view from outside it.
  for (let row = -1; row <= VIEW_ROWS; row++) {
    for (let col = -1; col <= VIEW_COLS; col++) {
      const x = base.x + col;
      const y = base.y + row;
      if (!wall(x, y)) continue;
      const cx = left + (col + 0.5) * CELL_PX;
      const cy = top + (row + 0.5) * CELL_PX;
      if (wall(x + 1, y)) {
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + CELL_PX, cy);
      }
      if (wall(x, y + 1)) {
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx, cy + CELL_PX);
      }
    }
  }
  strokeWalls(ctx);
}

// Spec 3: strokes the path of wall lines as double lines: a band in the wall's colour with its
// middle in the floor's again.
function strokeWalls(ctx: CanvasRenderingContext2D): void {
  ctx.lineCap = "square";
  ctx.strokeStyle = WALL;
  ctx.lineWidth = CELL_PX / 2;
  ctx.stroke();
  ctx.strokeStyle = FLOOR;
  ctx.lineWidth = CELL_PX / 4;
  ctx.stroke();
}

// Spec 3.3: the maze guide for the guide room named by its top-left open cell, `room`, and its
// `exit`: a line along the middle of the exit's wall line, over its open cells.
function drawGuide(
  ctx: CanvasRenderingContext2D,
  maze: Grid,
  origin: Point,
  room: Point,
  exit: Side,
): void {
  const base = { x: Math.floor(origin.x), y: Math.floor(origin.y) };
  // The room's left and top wall lines.
  const x0 = room.x - 1;
  const y0 = room.y - 1;
  const across = exit === "left" || exit === "right";
  // The exit's first open cell, placed on the canvas as drawWalls places it; a cell up to a
  // block left of or above the view is placed there, so that a doorway coming into the view
  // shows.
  const first = across
    ? { x: exit === "right" ? x0 + BLOCK_W : x0, y: y0 + 1 }
    : { x: x0 + 1, y: exit === "bottom" ? y0 + BLOCK_H : y0 };
  const cell = wrap(maze, {
    x: first.x - base.x + BLOCK_W,
    y: first.y - base.y + BLOCK_H,
  });
  const at = {
    x: (cell.x - BLOCK_W + base.x - origin.x) * CELL_PX,
    y: (cell.y - BLOCK_H + base.y - origin.y + 1) * CELL_PX,
  };
  // From the edge of the first open cell to the far edge of the last.
  ctx.save();
  ctx.beginPath();
  if (across) {
    ctx.moveTo(at.x + CELL_PX / 2, at.y);
    ctx.lineTo(at.x + CELL_PX / 2, at.y + (BLOCK_H - 1) * CELL_PX);
  } else {
    ctx.moveTo(at.x, at.y + CELL_PX / 2);
    ctx.lineTo(at.x + (BLOCK_W - 1) * CELL_PX, at.y + CELL_PX / 2);
  }
  ctx.lineCap = "butt";
  ctx.globalAlpha = GLOW_ALPHA;
  ctx.shadowColor = GLOW;
  ctx.shadowBlur = GLOW_BLUR;
  ctx.strokeStyle = GLOW;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function disc(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  colour: string,
): void {
  ctx.fillStyle = colour;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fill();
}

// Spec 2.3: the colour a nest that has taken `hits` hits is drawn in. It changes every 5 hits,
// from cyan through green and orange to red, so the player can see how close it is to
// breaking.
export function nestColour(hits: number): string {
  return NEST_STAGES[Math.min(Math.floor(hits / 5), NEST_STAGES.length - 1)];
}

// Spec 2.3 and 3: our own nest, over its 4 x 4 cells: a rounded frame in the colour of its
// stage around a centre that flashes, bright and dim every 8 ticks.
function drawNest(ctx: CanvasRenderingContext2D, nest: Nest): void {
  const colour = nestColour(nest.hits);
  ctx.strokeStyle = colour;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(6, 6, 52, 52, 8);
  ctx.stroke();
  if (Math.floor(nest.wait / 8) % 2 !== 0) ctx.globalAlpha = 0.35;
  disc(ctx, 32, 32, 12, colour);
}

// Spec 3: how far from its centre, in cells, an explosion reaches at most: its shards, 4.5 cells
// out, with half their diagonal.
const EXPLOSION_REACH = 5;
const EXPLOSION_MS = 600;
const FLASH_MS = 150;
const FLASH = "#e8eef5";

// Spec 3: the centres, in maze cells, of the nests of `before` that are gone in `after`: the
// explosions that the ticks from one to the other start. Nests do not move, so a nest is known
// by its place.
export function nestExplosions(before: GameState, after: GameState): Point[] {
  return before.nests
    .filter((a) => !after.nests.some((b) => b.x === a.x && b.y === a.y))
    .map((nest) => ({ x: nest.x + NEST_SIZE / 2, y: nest.y + NEST_SIZE / 2 }));
}

// Spec 3: a nest explosion `ms` milliseconds after it began, centred on (0, 0), one unit a
// cell: a ring, 8 shards heading out and, for the first 150 ms, a flash. Nothing from 600 ms.
export function drawExplosion(ctx: CanvasRenderingContext2D, ms: number): void {
  if (ms >= EXPLOSION_MS) return;
  const u = ms / EXPLOSION_MS;
  const out = 1 - (1 - u) ** 2;
  ctx.save();
  ctx.globalAlpha = 1 - u;
  ctx.strokeStyle = NEST_STAGES[3];
  ctx.lineWidth = 0.25;
  ctx.beginPath();
  ctx.arc(0, 0, 1 + 3 * out, 0, 2 * Math.PI);
  ctx.stroke();
  // The shards take the nest colour stages backwards, one every 100 ms.
  ctx.globalAlpha = ms < 400 ? 1 : (EXPLOSION_MS - ms) / 200;
  ctx.fillStyle = NEST_STAGES[3 - (Math.floor(ms / 100) % 4)];
  const distance = 1 + 3.5 * out;
  ctx.beginPath();
  for (let k = 0; k < 8; k++) {
    const heading = (k * Math.PI) / 4;
    // Clockwise on screen for the straight directions, anticlockwise for the diagonals.
    const turn = 2 * Math.PI * u * (k % 2 === 0 ? 1 : -1);
    ctx.save();
    ctx.translate(distance * Math.cos(heading), distance * Math.sin(heading));
    ctx.rotate(turn);
    ctx.roundRect(-0.25, -0.25, 0.5, 0.5, 0.08);
    ctx.restore();
  }
  ctx.fill();
  if (ms < FLASH_MS) {
    ctx.globalAlpha = 1;
    disc(ctx, 0, 0, 1.5 * (1 - ms / FLASH_MS), FLASH);
  }
  ctx.restore();
}

// Spec 3: how far from its centre, in cells, a ghost's burst reaches at most: its drops, 2.4
// cells out, with their radius. The swell lasts 120 ms and the ring and drops until 450 ms.
const BURST_REACH = 3;
const SWELL_MS = 120;
const BURST_MS = 450;
const RING = "#b8ffc8";
const DROP = "#3ddc5a";

// Spec 3: the centres, in maze cells, of the 2 x 2 cells of the ghosts that burst on the ticks
// in `ticked`, the game states after each tick of a frame, in tick order.
export function ghostBursts(ticked: readonly GameState[]): Point[] {
  return ticked.flatMap((state) =>
    state.bursts.map((p) => ({
      x: p.x + GHOST_SIZE / 2,
      y: p.y + GHOST_SIZE / 2,
    })),
  );
}

// Spec 3: a ghost's burst `ms` milliseconds after it began, centred on (0, 0), one unit a cell:
// for 120 ms the ghost's head swelling, then a ring and 10 drops heading out and fading. Nothing
// from 450 ms.
export function drawBurst(ctx: CanvasRenderingContext2D, ms: number): void {
  if (ms >= BURST_MS) return;
  ctx.save();
  if (ms < SWELL_MS) {
    const swell = 1 + 0.4 * (ms / SWELL_MS);
    ctx.scale(swell / CELL_PX, swell / CELL_PX);
    ctx.translate((-GHOST_SIZE * CELL_PX) / 2, (-GHOST_SIZE * CELL_PX) / 2);
    drawGhost(ctx, { blinking: false });
  } else {
    const v = (ms - SWELL_MS) / (BURST_MS - SWELL_MS);
    const out = 1 - (1 - v) ** 2;
    ctx.globalAlpha = 1 - v;
    ctx.strokeStyle = RING;
    ctx.lineWidth = 0.15;
    ctx.beginPath();
    ctx.arc(0, 0, 0.6 + 1.6 * out, 0, 2 * Math.PI);
    ctx.stroke();
    const distance = 0.6 + 1.8 * out;
    for (let k = 0; k < 10; k++) {
      const angle = (k * Math.PI) / 5;
      disc(
        ctx,
        distance * Math.cos(angle),
        distance * Math.sin(angle),
        0.18,
        DROP,
      );
    }
  }
  ctx.restore();
}

// Spec 3: a spark on a deadly wall: the frame time in ms it began at, its wall cell in the maze,
// whether it lies along the horizontal wall line through the cell (else the vertical one), and
// how far its three middle points are moved across that line, in cells: down for a horizontal
// line and right for a vertical one, from left to right or from top to bottom.
export interface Spark {
  readonly from: number;
  readonly x: number;
  readonly y: number;
  readonly horizontal: boolean;
  readonly offsets: readonly number[];
}

// The sparks of a game at a frame: those running, in the order they began, and the frame time
// the next one begins at.
export interface Sparks {
  readonly running: readonly Spark[];
  readonly next: number;
}

// Spec 3: a spark is shown for 0 <= t < 40 ms and 60 <= t < 100 ms; each next one begins a random
// 20 to 60 ms after the one before. Its line reaches 0.75 cells, and its round caps a little
// more, from its cell's centre.
const SPARK_MS = 100;
const SPARK_OFF_FROM = 40;
const SPARK_OFF_TO = 60;
const SPARK_EVERY_MIN = 20;
const SPARK_EVERY_MAX = 60;
const SPARK_ALONG = [-0.75, -0.375, 0, 0.375, 0.75];
const SPARK_OFFSET = 0.3;
const SPARK_REACH = 1;
const SPARK = "#9fdcff";
const SPARK_LIGHT = "#e8eef5";

// Spec 3: the sparks at the frame drawn at frame time `now`, given those of the frame before
// (undefined for a game's first frame): the first begins at the first frame, each next one a
// random 20 to 60 ms after the one before. A spark begun since the frame before gets its cell
// and line from `cell` and its offsets now. Every random number comes from `random`.
function nextSparks(
  sparks: Sparks | undefined,
  now: number,
  random: () => number,
  cell: () => { x: number; y: number; horizontal: boolean },
): Sparks {
  const running = (sparks?.running ?? []).filter(
    (s) => now - s.from < SPARK_MS,
  );
  let next = sparks?.next ?? now;
  while (next <= now) {
    // After a long gap between frames, the sparks that have already ended are skipped.
    if (now - next < SPARK_MS) {
      running.push({
        from: next,
        ...cell(),
        offsets: [0, 1, 2].map(() => (2 * random() - 1) * SPARK_OFFSET),
      });
    }
    next += SPARK_EVERY_MIN + (SPARK_EVERY_MAX - SPARK_EVERY_MIN) * random();
  }
  return { running, next };
}

// Spec 3, 2.6 and 3.2: the sparks of the game `state` at the frame drawn at frame time `now`,
// `alpha` of a tick after it (see nextSparks). While deadly walls are on, a new spark's cell is
// drawn uniformly from the wall cells that overlap, even partly, the view of this frame, and a
// crossing cell's line at random; otherwise there are none. The state is not changed.
export function sparksAt(
  sparks: Sparks | undefined,
  state: GameState,
  alpha: number,
  now: number,
  random: () => number,
): Sparks {
  if (!features(state.skill).deadlyWalls) return { running: [], next: now };
  const { maze } = state;
  let cells: Point[] | undefined;
  return nextSparks(sparks, now, random, () => {
    cells ??= wallsInView(
      maze,
      viewOrigin(maze, drawnPositions(state, alpha).vermazer),
    );
    const p = cells[Math.floor(random() * cells.length)];
    const horizontal = p.y % BLOCK_H === WALL_Y;
    const vertical = p.x % BLOCK_W === WALL_X;
    return {
      ...p,
      horizontal: horizontal && vertical ? random() < 0.5 : horizontal,
    };
  });
}

// Spec 3.2: the wall cells, wrapped into the maze, that overlap, even partly, the view drawn from
// `origin` (as viewOrigin gives it). Run on many frames, so it reads the cells directly.
function wallsInView(maze: Grid, origin: Point): Point[] {
  const { width, height, cells } = maze;
  const walls: Point[] = [];
  for (let row = Math.floor(origin.y); row < origin.y + VIEW_ROWS; row++) {
    const y = row % height;
    for (let col = Math.floor(origin.x); col < origin.x + VIEW_COLS; col++) {
      const x = col % width;
      if (cells[y * width + x] === "wall") walls.push({ x, y });
    }
  }
  return walls;
}

// Spec 3: a spark `ms` milliseconds after it began, centred on (0, 0), one unit a cell: a jagged
// line through 5 points along its wall line, stroked in two widths and colours, shown for
// 0 <= ms < 40 and 60 <= ms < 100.
export function drawSpark(
  ctx: CanvasRenderingContext2D,
  spark: { readonly horizontal: boolean; readonly offsets: readonly number[] },
  ms: number,
): void {
  if (ms < 0 || ms >= SPARK_MS || (ms >= SPARK_OFF_FROM && ms < SPARK_OFF_TO)) {
    return;
  }
  const across = [0, ...spark.offsets, 0];
  ctx.save();
  ctx.beginPath();
  SPARK_ALONG.forEach((along, i) => {
    const [x, y] = spark.horizontal ? [along, across[i]] : [across[i], along];
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = SPARK;
  ctx.lineWidth = 2 / CELL_PX;
  ctx.stroke();
  ctx.strokeStyle = SPARK_LIGHT;
  ctx.lineWidth = 1 / CELL_PX;
  ctx.stroke();
  ctx.restore();
}

// Spec 3: an air puff behind a Mazerat's shot: the frame time in ms it began at and its centre in
// maze cells.
export interface Puff {
  readonly from: number;
  readonly x: number;
  readonly y: number;
}

// The puffs of a game at a frame: those running, in the order they began, and the frame time of
// the next 40 ms mark.
export interface Puffs {
  readonly running: readonly Puff[];
  readonly next: number;
}

// Spec 3: a puff runs for 150 ms and lies 0.5 cells behind its shot's centre; the marks are 40 ms
// apart. Its disc reaches 0.35 cells from its centre.
const PUFF_MS = 150;
const PUFF_EVERY = 40;
const PUFF_BEHIND = 0.5;
const PUFF_REACH = 1;
const PUFF = "#b8ffc8";

// Spec 3: the centre of the puff that the Mazerat's shot `shot`, drawn with its top-left cell at
// `at`, leaves: 0.5 cells from the centre of its 2 x 2 cells, back along its line.
function puffPlace(at: Point, shot: { dx: number; dy: number }): Point {
  const length = Math.hypot(shot.dx, shot.dy);
  return {
    x: at.x + SHOT_SIZE / 2 - (PUFF_BEHIND * shot.dx) / length,
    y: at.y + SHOT_SIZE / 2 - (PUFF_BEHIND * shot.dy) / length,
  };
}

// Spec 3: the puffs of the game `state`, the state after the frame's ticks, at the frame drawn at
// frame time `now`, `alpha` of a tick after it, given those of the frame before (undefined for a
// game's first frame). The marks lie every 40 ms from the first frame; the first frame at or after
// one or more of them gives one puff to each of the Mazerats' shots, unless the game is `paused`,
// won or over. The state is not changed.
export function puffsAt(
  puffs: Puffs | undefined,
  state: GameState,
  alpha: number,
  now: number,
  paused: boolean,
): Puffs {
  const running = (puffs?.running ?? []).filter((p) => now - p.from < PUFF_MS);
  let next = puffs?.next ?? now;
  if (next <= now) {
    if (!paused && !state.cleared && !state.gameOver) {
      const drawn = drawnPositions(state, alpha).mazeratShots;
      state.mazeratShots.forEach((shot, i) => {
        running.push({ from: now, ...puffPlace(drawn[i], shot) });
      });
    }
    // A mark passed is not carried over.
    next += PUFF_EVERY * (Math.floor((now - next) / PUFF_EVERY) + 1);
  }
  return { running, next };
}

// Spec 3: a puff `ms` milliseconds after it began, centred on (0, 0), one unit a cell: a disc
// growing and fading for 150 ms. Nothing from 150 ms.
export function drawPuff(ctx: CanvasRenderingContext2D, ms: number): void {
  if (ms >= PUFF_MS) return;
  const w = ms / PUFF_MS;
  ctx.save();
  ctx.globalAlpha = 0.7 * (1 - w);
  disc(ctx, 0, 0, 0.15 + 0.2 * w, PUFF);
  ctx.restore();
}

// Spec 4.3: the effects preview, `?preview=effects`: its five slots' labels, and how often the
// dissolve, the build-up, the burst and the shot's run begin again. The slots, each 16 x 12
// cells, lie side by side in the middle of the canvas, labelled underneath; the fourth has a wall
// line 12 cells long, and in the fifth a Mazerat's shot slides right at 36 cells/s.
export const EFFECT_LABELS = [
  "dissolve",
  "build-up",
  "burst",
  "sparks",
  "puffs",
];
export const EFFECTS_REPEAT_MS = 1500;
const SLOT_W = 16;
const SLOT_H = 12;
const SPARK_LINE = 12;
const SHOT_SPEED = 36 / 1000;
const SHADE = "#aebdcc";

// Spec 4.3: the sparks on the effects preview's wall line at frame time `now`, given those of the
// frame before (see nextSparks); a spark's x is its cell on the line, 0 to 11.
export function previewSparks(
  sparks: Sparks | undefined,
  now: number,
  random: () => number,
): Sparks {
  return nextSparks(sparks, now, random, () => ({
    x: Math.floor(random() * SPARK_LINE),
    y: 0,
    horizontal: true,
  }));
}

// Spec 4.3: the effects preview on the dark background: the Vermazer's dissolve, its squares'
// start times `dissolve`, its build-up, with `buildUp`, and a ghost's burst, each `ms` after it
// began, the wall line with its `sparks` at frame time `now`, and a Mazerat's shot `ms` into its
// run, with the puffs it gave at 0, 40, 80 ... ms while it moved.
export function drawEffectsPreview(
  ctx: CanvasRenderingContext2D,
  dissolve: readonly number[],
  buildUp: readonly number[],
  ms: number,
  sparks: Sparks,
  now: number,
): void {
  ctx.fillStyle = FLOOR;
  ctx.fillRect(0, 0, VIEW_COLS * CELL_PX, (VIEW_ROWS + 1) * CELL_PX);
  const left = ((VIEW_COLS - EFFECT_LABELS.length * SLOT_W) / 2) * CELL_PX;
  const top = Math.floor((VIEW_ROWS + 1 - SLOT_H) / 2) * CELL_PX;
  // Draws with `draw` from the centre of slot `i`.
  const inSlot = (i: number, draw: () => void): void => {
    ctx.save();
    ctx.translate(
      left + (i + 0.5) * SLOT_W * CELL_PX,
      top + (SLOT_H / 2) * CELL_PX,
    );
    draw();
    ctx.restore();
  };
  const corner = -(VERMAZER_SIZE * CELL_PX) / 2;
  const still = { blinking: false, brows: false };
  inSlot(0, () => {
    ctx.translate(corner, corner);
    drawSquares(ctx, { x: 0, y: 0 }, still, dissolveLook(dissolve, ms));
  });
  inSlot(1, () => {
    ctx.translate(corner, corner);
    drawSquares(ctx, { x: 0, y: 0 }, still, buildUpLook(buildUp, ms));
  });
  inSlot(2, () => {
    ctx.scale(CELL_PX, CELL_PX);
    drawBurst(ctx, ms);
  });
  inSlot(3, () => {
    // The wall line from the centre of its first cell to the centre of its last, as drawWalls
    // draws it.
    const first = (0.5 - SPARK_LINE / 2) * CELL_PX;
    ctx.beginPath();
    ctx.moveTo(first, 0);
    ctx.lineTo(-first, 0);
    strokeWalls(ctx);
    for (const spark of sparks.running) {
      ctx.save();
      ctx.translate(first + spark.x * CELL_PX, 0);
      ctx.scale(CELL_PX, CELL_PX);
      drawSpark(ctx, spark, now - spark.from);
      ctx.restore();
    }
  });
  inSlot(4, () => {
    ctx.beginPath();
    ctx.rect(
      (-SLOT_W / 2) * CELL_PX,
      (-SLOT_H / 2) * CELL_PX,
      SLOT_W * CELL_PX,
      SLOT_H * CELL_PX,
    );
    ctx.clip();
    ctx.scale(CELL_PX, CELL_PX);
    // The shot's top-left cell, from the slot's centre, `t` ms into the run, while it moves.
    const right = { dx: 1, dy: 0 };
    const shotAt = (t: number): Point | undefined => {
      const x = t * SHOT_SPEED;
      if (x > SLOT_W - SHOT_SIZE) return undefined;
      return { x: x - SLOT_W / 2, y: -SHOT_SIZE / 2 };
    };
    for (let t = 0; t <= ms; t += PUFF_EVERY) {
      const at = shotAt(t);
      if (at === undefined) break;
      const p = puffPlace(at, right);
      ctx.save();
      ctx.translate(p.x, p.y);
      drawPuff(ctx, ms - t);
      ctx.restore();
    }
    const at = shotAt(ms);
    if (at !== undefined) {
      ctx.translate(at.x, at.y);
      ctx.scale(1 / CELL_PX, 1 / CELL_PX);
      drawMazeratShot(ctx, right);
    }
  });
  ctx.font = `${CELL_PX}px monospace`;
  ctx.fillStyle = SHADE;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  EFFECT_LABELS.forEach((label, i) => {
    ctx.fillText(
      label,
      left + (i + 0.5) * SLOT_W * CELL_PX,
      top + (SLOT_H + 1) * CELL_PX,
    );
  });
}

// Spec 3: the HUD, one line of `text` in the row above the view.
export function drawHud(ctx: CanvasRenderingContext2D, text: string): void {
  ctx.fillStyle = FLOOR;
  ctx.fillRect(0, 0, VIEW_COLS * CELL_PX, CELL_PX);
  ctx.font = `${CELL_PX}px monospace`;
  ctx.fillStyle = LABEL;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, CELL_PX, CELL_PX / 2);
}

// Spec 3: the title screen, its `lines` in the middle of an empty canvas.
export function drawTitle(
  ctx: CanvasRenderingContext2D,
  lines: readonly string[],
): void {
  ctx.fillStyle = FLOOR;
  ctx.fillRect(0, 0, VIEW_COLS * CELL_PX, (VIEW_ROWS + 1) * CELL_PX);
  drawPanel(ctx, lines);
}

// Spec 3: the paused, won and game-over screens, their `lines` on a panel in the middle of the
// view, over the game as it was.
export function drawPanel(
  ctx: CanvasRenderingContext2D,
  lines: readonly string[],
): void {
  const lineHeight = 2 * CELL_PX;
  const width = 40 * CELL_PX;
  const height = (lines.length + 1) * lineHeight;
  const left = (VIEW_COLS * CELL_PX - width) / 2;
  const top = ((VIEW_ROWS + 2) * CELL_PX - height) / 2;
  ctx.fillStyle = FLOOR;
  ctx.strokeStyle = WALL;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(left, top, width, height, CELL_PX / 2);
  ctx.fill();
  ctx.stroke();
  ctx.font = `${CELL_PX}px monospace`;
  ctx.fillStyle = LABEL;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((line, i) => {
    ctx.fillText(line, (VIEW_COLS * CELL_PX) / 2, top + (i + 1) * lineHeight);
  });
}
