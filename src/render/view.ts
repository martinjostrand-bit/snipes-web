import { GHOST_SIZE } from "../core/ghosts";
import { cellAt, wrap, type Grid, type Point } from "../core/grid";
import { NEST_SIZE, type Nest } from "../core/nests";
import { VERMAZER_SIZE } from "../core/vermazer";
import { SHOT_SIZE } from "../core/shots";
import { MAZERAT_H, MAZERAT_W } from "../core/mazerats";
import type { GameState, Slide } from "../core/state";
import {
  drawGhost,
  drawVermazer,
  drawMazerat,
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
// A shot's glow: its white core fades through `glow` to nothing at its edge.
const VERMAZER_SHOT = { glow: "#7fe0ff", edge: "rgba(127, 224, 255, 0)" };
const MAZERAT_SHOT = { glow: "#ff5a8c", edge: "rgba(255, 90, 140, 0)" };
// Spec 2.3: a nest's colour for 0-4, 5-9, 10-14 and 15-19 hits taken.
const NEST_STAGES = ["#30d0d0", "#40c040", "#f08c20", "#f03c3c"];
const LABEL = "#ccc";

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
// drawn with their `looks` (sprites.ts), given the same `state`.
export function drawGame(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  alpha: number,
  looks: Looks,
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
  drawWalls(ctx, maze, origin);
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
  for (const nest of state.nests) {
    place(nest, NEST_SIZE, NEST_SIZE, () => drawNest(ctx, nest));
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
  for (const p of drawn.shots) {
    place(p, SHOT_SIZE, SHOT_SIZE, () => drawShot(ctx, VERMAZER_SHOT));
  }
  for (const p of drawn.mazeratShots) {
    place(p, SHOT_SIZE, SHOT_SIZE, () => drawShot(ctx, MAZERAT_SHOT));
  }
  // Spec 2.2: the Vermazer is not shown while it is out of play, between death and respawn.
  if (state.respawn === 0) {
    ctx.translate(VERMAZER_COL * CELL_PX, (VERMAZER_ROW + 1) * CELL_PX);
    drawVermazer(ctx, state.aim, vermazerLook(looks));
  }
  ctx.restore();
}

// Spec 4.3: the sprite preview, `?preview=sprites`: the sprites still on the dark background,
// each centred in a slot of 6 x 6 cells, in rows of 9 slots from the top-left corner: the
// Vermazer without and with eyebrows, each in the 8 directions and then before the first shot;
// a Mazerat with its mouth shut and open, in the 8 directions; and a ghost.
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
  ctx.lineCap = "square";
  ctx.strokeStyle = WALL;
  ctx.lineWidth = CELL_PX / 2;
  ctx.stroke();
  ctx.strokeStyle = FLOOR;
  ctx.lineWidth = CELL_PX / 4;
  ctx.stroke();
}

function disc(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  colour: string | CanvasGradient,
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

// Spec 3: a small round glowing shot, over its 2 x 2 cells (32 x 32 pixels).
function drawShot(
  ctx: CanvasRenderingContext2D,
  colours: { glow: string; edge: string },
): void {
  const glow = ctx.createRadialGradient(16, 16, 0, 16, 16, 12);
  glow.addColorStop(0, "#fff");
  glow.addColorStop(0.35, "#fff");
  glow.addColorStop(0.6, colours.glow);
  glow.addColorStop(1, colours.edge);
  disc(ctx, 16, 16, 12, glow);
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
