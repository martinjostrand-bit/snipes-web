import { cellAt, createGrid, type Grid, type Point } from "../src/core/grid";
import { WALL_X, WALL_Y } from "../src/core/maze";

// Spec 2.10 and 3.3: helpers for the maze guide's tests. The maze is 16 x 20 blocks of
// 16 x 12 cells; each block is a room's 15 x 11 open cells with the wall lines along its left
// and top sides and the crossing at its top-left corner. The block grid starts where the
// generated maze has it: vertical wall lines at x = WALL_X (mod 16), horizontal ones at
// y = WALL_Y (mod 12), as src/core/maze.ts exports them.
//
// Rooms are named here by their block column and row, (c, r), c from 0 to 15 and r from 0 to
// 19, block (0, 0) being the one whose left wall line is at x = WALL_X and top wall line at
// y = WALL_Y. The guide's API names a room by its top-left open cell (`roomCell`).

export const WIDTH = 256;
export const HEIGHT = 240;
export const BLOCK_W = 16;
export const BLOCK_H = 12;
export const COLS = WIDTH / BLOCK_W; // 16
export const ROWS = HEIGHT / BLOCK_H; // 20

export type Side = "left" | "right" | "top" | "bottom";
export const SIDES: readonly Side[] = ["left", "right", "top", "bottom"];

export interface Room {
  readonly c: number;
  readonly r: number;
}

export function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

export function room(c: number, r: number): Room {
  return { c: mod(c, COLS), r: mod(r, ROWS) };
}

export function key(rm: Room): string {
  return `${rm.c},${rm.r}`;
}

// The x of a room's left wall line and the y of its top wall line, wrapped into the maze.
export function leftLine(rm: Room): number {
  return mod(WALL_X + rm.c * BLOCK_W, WIDTH);
}

export function topLine(rm: Room): number {
  return mod(WALL_Y + rm.r * BLOCK_H, HEIGHT);
}

// The room's top-left open cell, wrapped into the maze: how the guide's API names a room.
export function roomCell(rm: Room): Point {
  return { x: mod(leftLine(rm) + 1, WIDTH), y: mod(topLine(rm) + 1, HEIGHT) };
}

// The room a cell belongs to (2.10), worked out here from the lattice.
export function roomOfCell(p: Point): Room {
  return room(
    Math.floor(mod(p.x - WALL_X, WIDTH) / BLOCK_W),
    Math.floor(mod(p.y - WALL_Y, HEIGHT) / BLOCK_H),
  );
}

export function neighbour(rm: Room, side: Side): Room {
  switch (side) {
    case "left":
      return room(rm.c - 1, rm.r);
    case "right":
      return room(rm.c + 1, rm.r);
    case "top":
      return room(rm.c, rm.r - 1);
    case "bottom":
      return room(rm.c, rm.r + 1);
  }
}

export function opposite(side: Side): Side {
  return (
    { left: "right", right: "left", top: "bottom", bottom: "top" } as const
  )[side];
}

// The cells of the wall segment on a room's side, not counting the crossings at its ends.
export function segmentCells(rm: Room, side: Side): Point[] {
  const x0 = leftLine(rm);
  const y0 = topLine(rm);
  const cells: Point[] = [];
  if (side === "left" || side === "right") {
    const x = side === "left" ? x0 : x0 + BLOCK_W;
    for (let i = 1; i < BLOCK_H; i++) cells.push({ x, y: y0 + i });
  } else {
    const y = side === "top" ? y0 : y0 + BLOCK_H;
    for (let i = 1; i < BLOCK_W; i++) cells.push({ x: x0 + i, y });
  }
  return cells;
}

// The open sides of a room, read from the maze cells: a side is open when its whole wall
// segment is open (2.10).
export function sidesOf(maze: Grid, rm: Room): Side[] {
  return SIDES.filter((side) =>
    segmentCells(rm, side).every((p) => cellAt(maze, p) === "open"),
  );
}

// An edge between two rooms, given as a room and the side it is joined on.
export interface Join {
  readonly from: Room;
  readonly side: Side;
}

export function join(c: number, r: number, side: Side): Join {
  return { from: room(c, r), side };
}

function joinKey(j: Join): string {
  // Each join stored once, as a right or bottom join.
  const flip = j.side === "left" || j.side === "top";
  const from = flip ? neighbour(j.from, j.side) : j.from;
  const side = flip ? opposite(j.side) : j.side;
  return `${key(from)}>${side}`;
}

// A 256 x 240 maze in the 2.10 shape whose rooms form a tree, with exactly the joins given
// touching the rooms in `fixed`, and the other rooms joined to them in a fixed order (union by
// union) until every room is in one tree. Throws when the joins given make a cycle or the result
// is not a single tree.
export function treeMaze(
  joins: readonly Join[],
  fixed: readonly Room[] = [],
): Grid {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let at = k;
    while (parent.get(at) !== at) at = parent.get(at) as string;
    return at;
  };
  for (let c = 0; c < COLS; c++) {
    for (let r = 0; r < ROWS; r++) parent.set(key(room(c, r)), key(room(c, r)));
  }
  const open = new Set<string>();
  const add = (j: Join): boolean => {
    const a = find(key(j.from));
    const b = find(key(neighbour(j.from, j.side)));
    if (a === b) return false;
    parent.set(a, b);
    open.add(joinKey(j));
    return true;
  };
  for (const j of joins) {
    if (!add(j)) throw new Error(`the join ${joinKey(j)} makes a cycle`);
  }
  const isFixed = new Set(fixed.map(key));
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      for (const side of ["right", "bottom"] as const) {
        const a = room(c, r);
        const b = neighbour(a, side);
        if (isFixed.has(key(a)) || isFixed.has(key(b))) continue;
        add({ from: a, side });
      }
    }
  }
  if (open.size !== COLS * ROWS - 1) {
    throw new Error(`not one tree: ${open.size} joins`);
  }
  const lineX = (x: number) => mod(x - WALL_X, BLOCK_W) === 0;
  const lineY = (y: number) => mod(y - WALL_Y, BLOCK_H) === 0;
  return createGrid(WIDTH, HEIGHT, (p) => {
    const onX = lineX(p.x);
    const onY = lineY(p.y);
    if (onX && onY) return "wall";
    if (!onX && !onY) return "open";
    const rm = roomOfCell(p);
    // A cell on a left wall line is the room's left segment, on a top one its top segment.
    const side: Side = onX ? "left" : "top";
    return open.has(joinKey({ from: rm, side })) ? "open" : "wall";
  });
}

// The joins of a maze, as a map from each room to its joined neighbours.
export function joinsOf(maze: Grid): Map<string, Room[]> {
  const out = new Map<string, Room[]>();
  for (let c = 0; c < COLS; c++) {
    for (let r = 0; r < ROWS; r++) {
      const rm = room(c, r);
      out.set(
        key(rm),
        sidesOf(maze, rm).map((s) => neighbour(rm, s)),
      );
    }
  }
  return out;
}

// The number of joins from `from` to every room reached, by a breadth-first search.
export function joinsAway(
  joins: Map<string, Room[]>,
  from: Room,
): Map<string, number> {
  const dist = new Map<string, number>([[key(from), 0]]);
  const queue = [from];
  while (queue.length > 0) {
    const at = queue.shift() as Room;
    const d = dist.get(key(at)) as number;
    for (const next of joins.get(key(at)) ?? []) {
      if (dist.has(key(next))) continue;
      dist.set(key(next), d + 1);
      queue.push(next);
    }
  }
  return dist;
}

// The rooms from `from` to `to` along the joins (the one path in a tree), both included.
export function pathBetween(
  joins: Map<string, Room[]>,
  from: Room,
  to: Room,
): Room[] {
  const dist = joinsAway(joins, to);
  const path = [from];
  let at = from;
  while (key(at) !== key(to)) {
    const d = dist.get(key(at));
    if (d === undefined) throw new Error("no path");
    const next = (joins.get(key(at)) ?? []).find(
      (n) => dist.get(key(n)) === d - 1,
    );
    if (next === undefined) throw new Error("no path");
    path.push(next);
    at = next;
  }
  return path;
}

// The side of `a` on which `b` is its neighbour.
export function sideToward(a: Room, b: Room): Side {
  const side = SIDES.find((s) => key(neighbour(a, s)) === key(b));
  if (side === undefined) throw new Error("not neighbours");
  return side;
}

// The Vermazer's start position in a room (2.10): 5 cells from the left wall, 3 from the top.
export function startIn(rm: Room): Point {
  const at = roomCell(rm);
  return { x: at.x + 5, y: at.y + 3 };
}

// A nest's position in the middle of a room.
export function nestIn(rm: Room, dx = 0): Point {
  const at = roomCell(rm);
  return { x: mod(at.x + 6 + dx, WIDTH), y: at.y + 4 };
}
