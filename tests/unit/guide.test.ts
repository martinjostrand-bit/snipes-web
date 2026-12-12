import { describe, expect, it } from "vitest";
import { cellAt, type Grid, type Point } from "../../src/core/grid";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";
import {
  BLOCK_H,
  BLOCK_W,
  HEIGHT,
  WIDTH,
  join,
  joinsAway,
  joinsOf,
  key,
  leftLine,
  mod,
  neighbour,
  nestIn,
  room,
  roomCell,
  roomOfCell,
  SIDES,
  sidesOf,
  startIn,
  topLine,
  treeMaze,
  type Join,
  type Room,
  type Side,
} from "../guide-maze";
import { normalColour, recordingContext } from "../recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as guide from "../../src/core/guide";
import * as sprites from "../../src/render/sprites";
import * as view from "../../src/render/view";

// Spec 2.10 (Rooms), 3.3 and 9.1 WP 25: the maze guide.
//
// The rooms and the guide come from plain functions in src/core/guide.ts, which read the maze
// or the game state and change nothing:
//
// - `type Side = "left" | "right" | "top" | "bottom"`: a side of a room.
// - `roomOf(maze, cell)`: the room the cell belongs to (2.10), named by the room's top-left
//   open cell, wrapped into the maze. The cell may be given outside the maze; it is wrapped.
// - `openSides(maze, room)`: the open sides of the room named by its top-left open cell
//   (2.10), in any order.
// - `mazeGuide(state)`: the guide of 3.3, or undefined when there is none (the Vermazer out of
//   play, no nest left, no branching room on the path before the target's room, or a letter
//   F to Z): `{ target, path, room, exit }`, the target's index in `state.nests`, the rooms
//   from the Vermazer's room to the target's room (both included, each named by its top-left
//   open cell), the guide room and the side through which the path leaves it.
//
// `drawGame(ctx, state, alpha, looks, explosions)` in src/render/view.ts draws the guide that
// `mazeGuide` finds for `state` right after the walls, before the nests and explosions (3.3).
//
// The block grid is the generated maze's: see tests/guide-maze.ts.

type Axis = InputState["moveX"];

const NEVER = Number.MAX_SAFE_INTEGER; // a nest's wait that never runs out
const CELL = 16;

function sorted(sides: readonly string[]): string[] {
  return [...sides].sort();
}

// A game at `skill` in `maze`, with the Vermazer at `at`, in play and with no step under way,
// nests that never spawn at `nests`, and nothing else.
function game(
  maze: Grid,
  at: Point,
  nests: readonly Point[],
  skill = "A1",
): GameState {
  const base = createGame(1, skill);
  return {
    ...base,
    maze,
    vermazer: { x: at.x, y: at.y, wait: 0 },
    nests: nests.map((p) => ({ x: p.x, y: p.y, hits: 0, wait: NEVER })),
    mazerats: [],
    ghosts: [],
    shots: [],
    mazeratShots: [],
  };
}

// The guide, with its rooms as block columns and rows.
function found(state: GameState) {
  const g = guide.mazeGuide(state);
  if (g === undefined) return undefined;
  const path: readonly Point[] = g.path;
  return {
    target: g.target,
    path: path.map((p) => key(roomOfCell(p))),
    room: key(roomOfCell(g.room)),
    exit: g.exit,
    // The API names a room by its top-left open cell.
    named: [...path, g.room].every((p: Point) => {
      const rm = roomOfCell(p);
      const cell = roomCell(rm);
      return p.x === cell.x && p.y === cell.y;
    }),
  };
}

function keys(...rooms: Room[]): string[] {
  return rooms.map(key);
}

// A maze whose room `rm` has exactly the open sides `sides`, and nothing else fixed.
function roomWith(rm: Room, sides: readonly Side[]): Grid {
  return treeMaze(
    sides.map((s) => ({ from: rm, side: s })),
    [rm],
  );
}

// ===========================================================================================

describe("2.10 Sizes: the room a cell belongs to", () => {
  const maze = createGame(3, "A1").maze;

  it("the wall lines lie where the tests expect them: every crossing is a wall", () => {
    for (let c = 0; c < 16; c++) {
      for (let r = 0; r < 20; r++) {
        const rm = room(c, r);
        expect(
          cellAt(maze, { x: leftLine(rm), y: topLine(rm) }),
          `crossing of room ${key(rm)}`,
        ).toBe("wall");
      }
    }
  });

  it("an open cell belongs to the room it is in", () => {
    const rm = room(5, 7);
    const at = roomCell(rm);
    for (const [dx, dy] of [
      [0, 0],
      [14, 0],
      [0, 10],
      [14, 10],
      [7, 5],
    ]) {
      expect(guide.roomOf(maze, { x: at.x + dx, y: at.y + dy })).toEqual(at);
    }
  });

  it("a cell on a room's left or top wall line, and the crossing at its top-left corner, belong to that room", () => {
    const rm = room(5, 7);
    const at = roomCell(rm);
    const x0 = leftLine(rm);
    const y0 = topLine(rm);
    expect(guide.roomOf(maze, { x: x0, y: y0 + 4 })).toEqual(at);
    expect(guide.roomOf(maze, { x: x0 + 9, y: y0 })).toEqual(at);
    expect(guide.roomOf(maze, { x: x0, y: y0 })).toEqual(at);
  });

  it("a cell on a room's right or bottom wall line belongs to the next room that way, and the crossing at its bottom-right corner to the room down and right", () => {
    const rm = room(5, 7);
    const x0 = leftLine(rm);
    const y0 = topLine(rm);
    expect(guide.roomOf(maze, { x: x0 + BLOCK_W, y: y0 + 4 })).toEqual(
      roomCell(room(6, 7)),
    );
    expect(guide.roomOf(maze, { x: x0 + 9, y: y0 + BLOCK_H })).toEqual(
      roomCell(room(5, 8)),
    );
    expect(guide.roomOf(maze, { x: x0 + BLOCK_W, y: y0 + BLOCK_H })).toEqual(
      roomCell(room(6, 8)),
    );
    // The crossing at the top-right corner is the right room's; at the bottom-left, the lower
    // room's.
    expect(guide.roomOf(maze, { x: x0 + BLOCK_W, y: y0 })).toEqual(
      roomCell(room(6, 7)),
    );
    expect(guide.roomOf(maze, { x: x0, y: y0 + BLOCK_H })).toEqual(
      roomCell(room(5, 8)),
    );
  });

  it("across the maze edges: a room whose cells wrap round is the same room on both sides of the edge, named by its wrapped top-left open cell", () => {
    // The last column and row of blocks wrap round both edges.
    const corner = room(15, 19);
    const at = roomCell(corner);
    const x0 = leftLine(corner);
    const y0 = topLine(corner);
    expect(at.x).toBeGreaterThan(WIDTH - BLOCK_W);
    expect(at.y).toBeGreaterThan(HEIGHT - BLOCK_H);
    for (const p of [
      { x: WIDTH - 1, y: HEIGHT - 1 },
      { x: 0, y: 0 },
      { x: (x0 + 15) % WIDTH, y: (y0 + 11) % HEIGHT },
      { x: x0, y: y0 },
    ]) {
      expect(guide.roomOf(maze, p), `cell (${p.x}, ${p.y})`).toEqual(at);
    }
    // The cell right of x = 255 is x = 0; below y = 239 is y = 0.
    expect(guide.roomOf(maze, { x: WIDTH, y: HEIGHT })).toEqual(at);
    expect(guide.roomOf(maze, { x: -1, y: -1 })).toEqual(at);
    // The cells on the right wall line of the last column, past the edge, are the first
    // column's; on the bottom wall line of the last row, the first row's.
    expect(guide.roomOf(maze, { x: (x0 + BLOCK_W) % WIDTH, y: 0 })).toEqual(
      roomCell(room(0, 19)),
    );
    expect(guide.roomOf(maze, { x: 0, y: (y0 + BLOCK_H) % HEIGHT })).toEqual(
      roomCell(room(15, 0)),
    );
  });

  it("every cell of the maze belongs to exactly one room, its block's, and each room has 16 x 12 cells", () => {
    const counts = new Map<string, number>();
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        const got = guide.roomOf(maze, { x, y });
        const want = roomCell(roomOfCell({ x, y }));
        if (got.x !== want.x || got.y !== want.y) {
          expect(got, `cell (${x}, ${y})`).toEqual(want);
        }
        const k = `${got.x},${got.y}`;
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    }
    expect(counts.size).toBe(320);
    for (const n of counts.values()) expect(n).toBe(BLOCK_W * BLOCK_H);
  });

  it("does not depend on the walls: the same cell is in the same room in any maze", () => {
    const other = createGame(11, "A1").maze;
    for (const p of [
      { x: 10, y: 10 },
      { x: 8, y: 6 },
      { x: 100, y: 200 },
      { x: 255, y: 5 },
    ]) {
      expect(guide.roomOf(other, p)).toEqual(guide.roomOf(maze, p));
    }
  });
});

describe("2.10 Sizes: a room's open sides", () => {
  it("a side is open when its whole wall segment is open, in hand-built rooms with 0 to 4 open sides", () => {
    const rm = room(6, 9);
    const choices: Side[][] = [
      ["left"],
      ["right"],
      ["top"],
      ["bottom"],
      ["left", "right"],
      ["top", "bottom"],
      ["left", "top"],
      ["right", "bottom", "top"],
      ["left", "right", "bottom"],
      ["left", "right", "top", "bottom"],
    ];
    for (const sides of choices) {
      const maze = roomWith(rm, sides);
      expect(
        sorted(guide.openSides(maze, roomCell(rm))),
        `room with ${sides.join(", ")} open`,
      ).toEqual(sorted(sides));
    }
  });

  it("across the maze edges, in a room whose cells wrap round and its neighbours past the edges", () => {
    const corner = room(15, 19);
    const maze = roomWith(corner, ["right", "bottom", "left"]);
    expect(sorted(guide.openSides(maze, roomCell(corner)))).toEqual(
      sorted(["right", "bottom", "left"]),
    );
    expect(guide.openSides(maze, roomCell(room(0, 19)))).toContain("left");
    expect(guide.openSides(maze, roomCell(room(15, 0)))).toContain("top");
  });

  it("agrees with the maze cells for every room of generated mazes", () => {
    for (const seed of [1, 2, 3, 99, 2026]) {
      const maze = createGame(seed, "A1").maze;
      for (let c = 0; c < 16; c++) {
        for (let r = 0; r < 20; r++) {
          const rm = room(c, r);
          const got = sorted(guide.openSides(maze, roomCell(rm)));
          const want = sorted(sidesOf(maze, rm));
          if (got.join() !== want.join()) {
            expect(got, `seed ${seed}, room ${key(rm)}`).toEqual(want);
          }
        }
      }
    }
  });
});

// ===========================================================================================

describe("3.3 Maze guide: the exit for each of the four sides", () => {
  const V = room(5, 5);

  it("in a room with 4 open sides, the target in the next room each way gives that exit, with the Vermazer's room as the guide room", () => {
    const maze = roomWith(V, SIDES);
    for (const side of SIDES) {
      const n = neighbour(V, side);
      const g = found(game(maze, startIn(V), [nestIn(n)]));
      expect(g, `target ${side}`).toEqual({
        target: 0,
        path: keys(V, n),
        room: key(V),
        exit: side,
        named: true,
      });
    }
  });

  it("in a room with 3 open sides, for each closed side, the target through each open side gives that exit", () => {
    for (const closed of SIDES) {
      const open = SIDES.filter((s) => s !== closed);
      const maze = roomWith(V, open);
      for (const side of open) {
        const n = neighbour(V, side);
        const g = found(game(maze, startIn(V), [nestIn(n)]));
        expect(g, `${closed} closed, target ${side}`).toEqual({
          target: 0,
          path: keys(V, n),
          room: key(V),
          exit: side,
          named: true,
        });
      }
    }
  });

  it("across the maze edges: from a room whose cells wrap round, with the Vermazer's footprint across both edges", () => {
    const corner = room(15, 19);
    const maze = roomWith(corner, ["right", "bottom", "left"]);
    const at = startIn(corner);
    // The cell 2 right and 2 down from the Vermazer is past both edges.
    expect(at.x + 2).toBeGreaterThanOrEqual(WIDTH);
    expect(at.y + 2).toBeGreaterThanOrEqual(HEIGHT);
    for (const side of ["right", "bottom", "left"] as const) {
      const n = neighbour(corner, side);
      expect(found(game(maze, at, [nestIn(n)])), `target ${side}`).toEqual({
        target: 0,
        path: keys(corner, n),
        room: key(corner),
        exit: side,
        named: true,
      });
    }
  });
});

describe("3.3 Maze guide: which nest is the target", () => {
  const V = room(5, 5);

  it("the nest the fewest joins away, not the nearest in cells", () => {
    // V has its bottom side closed, so the nest in the room just below is at least 3 joins
    // away; the nest two rooms to the right is 2 joins away.
    const maze = treeMaze(
      [
        join(5, 5, "left"),
        join(5, 5, "right"),
        join(5, 5, "top"),
        join(6, 5, "right"),
      ],
      [V, room(6, 5)],
    );
    const joins = joinsOf(maze);
    const below = room(5, 6);
    const right2 = room(7, 5);
    expect(joinsAway(joins, V).get(key(below))).toBeGreaterThan(2);
    expect(joinsAway(joins, V).get(key(right2))).toBe(2);
    const g = found(game(maze, startIn(V), [nestIn(below), nestIn(right2)]));
    expect(g?.target).toBe(1);
    expect(g?.path).toEqual(keys(V, room(6, 5), right2));
    expect(g?.exit).toBe("right");
  });

  it("on a tie, the first in the order the nests were placed", () => {
    const maze = roomWith(V, SIDES);
    const up = room(5, 4);
    const left = room(4, 5);
    const first = found(game(maze, startIn(V), [nestIn(up), nestIn(left)]));
    expect(first?.target).toBe(0);
    expect(first?.exit).toBe("top");
    const swapped = found(game(maze, startIn(V), [nestIn(left), nestIn(up)]));
    expect(swapped?.target).toBe(0);
    expect(swapped?.exit).toBe("left");
    // A third nest farther away changes nothing, wherever it is in the order.
    const far = room(5, 3);
    const three = found(
      game(maze, startIn(V), [nestIn(far), nestIn(left), nestIn(up)]),
    );
    expect(three?.target).toBe(1);
    expect(three?.exit).toBe("left");
  });

  it("only nests still standing count: with the nearest gone, the next is the target", () => {
    // V opens every way; the room above it opens only down and up, so room (5, 3) is 2 joins
    // away.
    const maze = treeMaze(
      [
        join(5, 5, "left"),
        join(5, 5, "right"),
        join(5, 5, "top"),
        join(5, 5, "bottom"),
        join(5, 4, "top"),
      ],
      [V, room(5, 4)],
    );
    expect(joinsAway(joinsOf(maze), V).get(key(room(5, 3)))).toBe(2);
    const near = nestIn(room(6, 5));
    const farther = nestIn(room(5, 3));
    expect(found(game(maze, startIn(V), [farther, near]))?.target).toBe(1);
    const gone = found(game(maze, startIn(V), [farther]));
    expect(gone?.target).toBe(0);
    expect(gone?.exit).toBe("top");
  });

  it("a nest's room is the room of the cell 2 right and 2 down from its position", () => {
    // A corridor along row 5: rooms 3 to 7 joined left to right; room 4 also opens up.
    const maze = corridor();
    const V4 = room(4, 5);
    const at = startIn(V4);
    const wall6 = leftLine(room(6, 5));
    const y = nestIn(room(6, 5)).y;
    // A nest across the doorway into room 6: its cell 2 right is on room 6's left wall line.
    const in6 = found(game(maze, at, [{ x: wall6 - 2, y }]));
    expect(in6?.path).toEqual(keys(V4, room(5, 5), room(6, 5)));
    // One cell further left, its cell 2 right is the last open column of room 5.
    const in5 = found(game(maze, at, [{ x: wall6 - 3, y }]));
    expect(in5?.path).toEqual(keys(V4, room(5, 5)));
    // A nest across the doorway between the Vermazer's room and room 5: in room 5 there is a
    // guide; in the Vermazer's room there is none.
    const wall5 = leftLine(room(5, 5));
    expect(found(game(maze, at, [{ x: wall5 - 2, y }]))?.path).toEqual(
      keys(V4, room(5, 5)),
    );
    expect(found(game(maze, at, [{ x: wall5 - 3, y }]))).toBeUndefined();
  });
});

// A corridor along row 5: rooms 2 to 6 each joined to the next, rooms 2 and 6 also joined to
// their outer neighbours, and room 4 opening up as well: rooms 2, 3, 5 and 6 have 2 open sides
// and room 4 has 3.
function corridor(extra: readonly Join[] = []): Grid {
  return treeMaze(
    [
      join(1, 5, "right"),
      join(2, 5, "right"),
      join(3, 5, "right"),
      join(4, 5, "right"),
      join(5, 5, "right"),
      join(6, 5, "right"),
      join(4, 5, "top"),
      ...extra,
    ],
    [room(2, 5), room(3, 5), room(4, 5), room(5, 5), room(6, 5)],
  );
}

describe("3.3 Maze guide: the guide room", () => {
  it("is the first room on the path with 3 or 4 open sides, before the target's room", () => {
    const maze = corridor();
    for (const n of [2, 3, 5, 6]) {
      expect(sidesOf(maze, room(n, 5)).length, `room ${n}`).toBe(2);
    }
    expect(sorted(sidesOf(maze, room(4, 5)))).toEqual(
      sorted(["left", "right", "top"]),
    );
    const V = room(2, 5);
    const g = found(game(maze, startIn(V), [nestIn(room(7, 5))]));
    expect(g).toEqual({
      target: 0,
      path: keys(V, room(3, 5), room(4, 5), room(5, 5), room(6, 5), room(7, 5)),
      room: key(room(4, 5)),
      exit: "right",
      named: true,
    });
  });

  it("a room with 4 open sides is a guide room too", () => {
    const maze = treeMaze(
      [
        join(1, 5, "right"),
        join(2, 5, "right"),
        join(3, 5, "right"),
        join(3, 5, "top"),
        join(3, 5, "bottom"),
        join(4, 5, "right"),
      ],
      [room(2, 5), room(3, 5), room(4, 5)],
    );
    expect(sidesOf(maze, room(3, 5))).toHaveLength(4);
    const g = found(game(maze, startIn(room(2, 5)), [nestIn(room(5, 5))]));
    expect(g?.room).toBe(key(room(3, 5)));
    expect(g?.exit).toBe("right");
  });

  it("includes the Vermazer's room: in a branching room the guide is that room", () => {
    const maze = corridor();
    const V = room(4, 5);
    const g = found(game(maze, startIn(V), [nestIn(room(7, 5))]));
    expect(g?.room).toBe(key(V));
    expect(g?.exit).toBe("right");
    expect(g?.path).toEqual(keys(V, room(5, 5), room(6, 5), room(7, 5)));
    // And the other way along the corridor.
    const back = found(game(maze, startIn(V), [nestIn(room(1, 5))]));
    expect(back?.room).toBe(key(V));
    expect(back?.exit).toBe("left");
  });

  it("a dead end (1 open side) is not a branching room", () => {
    const maze = treeMaze(
      [
        join(2, 5, "right"),
        join(3, 5, "right"),
        join(3, 5, "top"),
        join(4, 5, "right"),
      ],
      [room(2, 5), room(3, 5), room(4, 5)],
    );
    expect(sidesOf(maze, room(2, 5))).toEqual(["right"]);
    const g = found(game(maze, startIn(room(2, 5)), [nestIn(room(5, 5))]));
    expect(g?.room).toBe(key(room(3, 5)));
    expect(g?.exit).toBe("right");
  });

  it("excludes the target's room: a target in the first branching room gives no guide", () => {
    const maze = corridor();
    expect(
      found(game(maze, startIn(room(2, 5)), [nestIn(room(4, 5))])),
    ).toBeUndefined();
    // Nor does a target in a room before it.
    expect(
      found(game(maze, startIn(room(2, 5)), [nestIn(room(3, 5))])),
    ).toBeUndefined();
  });

  it("the Vermazer's room is the room of the cell 2 right and 2 down from its position", () => {
    const maze = corridor();
    const target = [nestIn(room(7, 5))];
    const y = startIn(room(3, 5)).y;
    const wall4 = leftLine(room(4, 5));
    // Across the doorway into room 4: the cell 2 right is on room 4's left wall line.
    expect(found(game(maze, { x: wall4 - 2, y }, target))?.path[0]).toBe(
      key(room(4, 5)),
    );
    expect(found(game(maze, { x: wall4 - 3, y }, target))?.path[0]).toBe(
      key(room(3, 5)),
    );
    // Across room 4's top doorway: the cell 2 down is on room 4's top wall line.
    const top4 = topLine(room(4, 5));
    const x = startIn(room(4, 5)).x;
    expect(found(game(maze, { x, y: top4 - 2 }, target))?.path[0]).toBe(
      key(room(4, 5)),
    );
    const above = found(game(maze, { x, y: top4 - 3 }, target));
    expect(above?.path.slice(0, 2)).toEqual(keys(room(4, 4), room(4, 5)));
  });
});

describe("3.3 Maze guide: no guide", () => {
  const maze = corridor();
  const V = room(4, 5);
  const nests = [nestIn(room(7, 5))];

  it("a guide is found in the game these cases start from", () => {
    expect(found(game(maze, startIn(V), nests))?.room).toBe(key(V));
  });

  it("while the Vermazer is out of play", () => {
    const base = game(maze, startIn(V), nests);
    for (const respawn of [1, 60, 120]) {
      expect(guide.mazeGuide({ ...base, respawn })).toBeUndefined();
      expect(guide.mazeGuide({ ...base, respawn, lives: 0 })).toBeUndefined();
    }
    expect(
      guide.mazeGuide({ ...base, respawn: 1, lives: 0, gameOver: true }),
    ).toBeUndefined();
  });

  it("when no nest is left", () => {
    expect(guide.mazeGuide(game(maze, startIn(V), []))).toBeUndefined();
  });

  it("when the target is in the Vermazer's room, also with other nests farther away", () => {
    const own = { x: startIn(V).x + 6, y: startIn(V).y };
    expect(roomOfCell({ x: own.x + 2, y: own.y + 2 })).toEqual(V);
    expect(guide.mazeGuide(game(maze, startIn(V), [own]))).toBeUndefined();
    expect(
      guide.mazeGuide(game(maze, startIn(V), [...nests, own])),
    ).toBeUndefined();
  });

  it("when the path has no branching room before the target's room", () => {
    // Room 4 opens only left and right here: every room on the path has 2 open sides.
    const straight = treeMaze(
      [
        join(1, 5, "right"),
        join(2, 5, "right"),
        join(3, 5, "right"),
        join(4, 5, "right"),
        join(5, 5, "right"),
        join(6, 5, "right"),
      ],
      [room(2, 5), room(3, 5), room(4, 5), room(5, 5), room(6, 5)],
    );
    expect(
      guide.mazeGuide(
        game(straight, startIn(room(2, 5)), [nestIn(room(6, 5))]),
      ),
    ).toBeUndefined();
  });
});

describe("3.3 Maze guide: at letters A to E only", () => {
  it("one at each of A to E and none at F to Z, at any digit", () => {
    const maze = corridor();
    const V = room(4, 5);
    for (let i = 0; i < 26; i++) {
      const letter = String.fromCharCode(65 + i);
      for (const digit of ["1", "5", "9"]) {
        const skill = letter + digit;
        const g = guide.mazeGuide(
          game(maze, startIn(V), [nestIn(room(7, 5))], skill),
        );
        if (i < 5) {
          expect(g, skill).toBeDefined();
          expect(g?.exit, skill).toBe("right");
        } else {
          expect(g, skill).toBeUndefined();
        }
      }
    }
  });
});

describe("3.3 Maze guide: a pure function", () => {
  it("reads the game state and changes nothing, and gives the same guide each time", () => {
    const state = game(corridor(), startIn(room(2, 5)), [nestIn(room(7, 5))]);
    const copy = structuredClone(state);
    const first = guide.mazeGuide(state);
    expect(state).toEqual(copy);
    expect(guide.mazeGuide(state)).toEqual(first);
    // A game played on from it is the same whether or not the guide was asked for.
    let a = state;
    let b = structuredClone(state);
    for (let k = 0; k < 30; k++) {
      a = step(a, { ...NO_INPUT, moveX: 1 });
      guide.mazeGuide(a);
      b = step(b, { ...NO_INPUT, moveX: 1 });
    }
    expect(a).toEqual(b);
  });
});

describe("3.3 Maze guide: the guide moves on once the Vermazer has left the guide room", () => {
  // Along row 5: room 2 (3 open sides: left, right, top), room 3 (2), room 4 (3: left, right,
  // bottom), room 5 (2), and the target in room 6. Above room 2, room (2, 4) opens left, right
  // and down.
  const maze = treeMaze(
    [
      join(1, 5, "right"),
      join(2, 5, "right"),
      join(2, 5, "top"),
      join(3, 5, "right"),
      join(4, 5, "right"),
      join(4, 5, "bottom"),
      join(5, 5, "right"),
      join(1, 4, "right"),
      join(2, 4, "right"),
    ],
    [room(2, 5), room(3, 5), room(4, 5), room(5, 5), room(2, 4)],
  );
  const start = game(maze, startIn(room(2, 5)), [nestIn(room(6, 5))]);

  function walk(dx: Axis, dy: Axis, until: (rm: Room) => boolean) {
    const seen: { room: string; guide: string | undefined }[] = [];
    let state = start;
    for (let k = 0; k < 600; k++) {
      const v = state.vermazer;
      const rm = roomOfCell({ x: v.x + 2, y: v.y + 2 });
      const g = found(state);
      seen.push({
        room: key(rm),
        guide: g === undefined ? undefined : `${g.room} ${g.exit}`,
      });
      if (until(rm)) return seen;
      state = step(state, { ...NO_INPUT, moveX: dx, moveY: dy });
      expect(state.respawn, "the Vermazer stays in play").toBe(0);
    }
    throw new Error("the Vermazer did not get there");
  }

  // Each room the Vermazer was in, with the guides seen while it was there.
  function byRoom(seen: { room: string; guide: string | undefined }[]) {
    const out = new Map<string, Set<string | undefined>>();
    for (const s of seen) {
      const set = out.get(s.room) ?? new Set();
      set.add(s.guide);
      out.set(s.room, set);
    }
    return [...out].map(([rm, g]) => [rm, [...g]]);
  }

  it("leaving through the exit, the guide moves to the next branching room on the path, and goes away after the last", () => {
    const seen = walk(1, 0, (rm) => rm.c === 5);
    expect(byRoom(seen)).toEqual([
      [key(room(2, 5)), [`${key(room(2, 5))} right`]],
      [key(room(3, 5)), [`${key(room(4, 5))} right`]],
      [key(room(4, 5)), [`${key(room(4, 5))} right`]],
      [key(room(5, 5)), [undefined]],
    ]);
  });

  it("taking another way, the path and the guide follow from where the Vermazer is", () => {
    const seen = walk(0, -1, (rm) => rm.r === 4);
    expect(byRoom(seen)).toEqual([
      [key(room(2, 5)), [`${key(room(2, 5))} right`]],
      [key(room(2, 4)), [`${key(room(2, 4))} bottom`]],
    ]);
  });
});

// ===========================================================================================
// Drawing the guide.

// --- A recording context for strokes and fills, with their style and clip -----------------

interface Rect {
  readonly l: number;
  readonly t: number;
  readonly r: number;
  readonly b: number;
}

interface Piece {
  /** The index of the fill or stroke that drew it. */
  readonly op: number;
  readonly kind: "fill" | "stroke";
  readonly colour: string;
  /** The global alpha times the colour's own alpha. */
  readonly alpha: number;
  /** For a stroke, the line width in canvas pixels. */
  readonly width: number;
  readonly shadowBlur: number;
  readonly shadowColour: string;
  readonly shadowAlpha: number;
  /** What of it is visible: the area it covers, cut to the clip region. */
  readonly rect: Rect;
}

interface Drawing {
  readonly ops: string[];
  readonly pieces: Piece[];
  /** Anything that is not an upright line or rectangle, or a clip that is not a rectangle,
   * with the index of the fill or stroke that drew it. */
  readonly odd: { op: number; text: string }[];
}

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
  if (s === "transparent") return { colour: "#000000", alpha: 0 };
  return { colour: normalColour(s), alpha: 1 };
}

const EPS = 1e-6;

function intersect(a: Rect, b: Rect): Rect | undefined {
  const r = {
    l: Math.max(a.l, b.l),
    t: Math.max(a.t, b.t),
    r: Math.min(a.r, b.r),
    b: Math.min(a.b, b.b),
  };
  return r.r - r.l > EPS && r.b - r.t > EPS ? r : undefined;
}

const EVERYWHERE: Rect = { l: -1e9, t: -1e9, r: 1e9, b: 1e9 };

// Everything `draw` fills and strokes, as the visible rectangles it covers, in canvas pixels.
function record(draw: (ctx: CanvasRenderingContext2D) => void): Drawing {
  const base = recordingContext().ctx;
  const ops: string[] = [];
  const pieces: Piece[] = [];
  const odd: { op: number; text: string }[] = [];
  type Sub =
    | { kind: "line"; points: Point[] }
    | { kind: "rect"; rect: Rect }
    | { kind: "other" };
  let path: Sub[] = [];
  let clip: Rect | undefined = EVERYWHERE;
  const clips: (Rect | undefined)[] = [];
  const matrix = () => {
    const { a = 1, b = 0, c = 0, d = 1, e = 0, f = 0 } = base.getTransform();
    return { a, b, c, d, e, f };
  };
  const at = (x: number, y: number): Point => {
    const { a, b, c, d, e, f } = matrix();
    return { x: a * x + c * y + e, y: b * x + d * y + f };
  };
  const scale = (): number => {
    const { a, b, c, d } = matrix();
    return Math.sqrt(Math.abs(a * d - b * c));
  };
  const upright = (): boolean => {
    const { b, c } = matrix();
    return Math.abs(b) < EPS && Math.abs(c) < EPS;
  };
  const rectOf = (x: number, y: number, w: number, h: number): Sub => {
    if (!upright()) return { kind: "other" };
    const p = at(x, y);
    const q = at(x + w, y + h);
    return {
      kind: "rect",
      rect: {
        l: Math.min(p.x, q.x),
        t: Math.min(p.y, q.y),
        r: Math.max(p.x, q.x),
        b: Math.max(p.y, q.y),
      },
    };
  };
  const op = (kind: "fill" | "stroke", subs: readonly Sub[]): void => {
    const index = ops.length;
    const style = parseColour(
      kind === "fill" ? base.fillStyle : base.strokeStyle,
    );
    ops.push(`${kind} ${style.colour}`);
    const strange = (text: string) => odd.push({ op: index, text });
    const shadow = parseColour(base.shadowColor);
    const offset = base.shadowOffsetX !== 0 || base.shadowOffsetY !== 0;
    const width = kind === "stroke" ? base.lineWidth * scale() : 0;
    const cap = base.lineCap === "butt" ? 0 : width / 2;
    const add = (r: Rect): void => {
      if (clip === undefined) {
        strange(`${kind} under a clip that is not a rectangle`);
        return;
      }
      const visible = intersect(r, clip);
      if (visible === undefined) return;
      pieces.push({
        op: index,
        kind,
        colour: style.colour,
        alpha: base.globalAlpha * style.alpha,
        width,
        shadowBlur: offset ? Number.NaN : base.shadowBlur,
        shadowColour: shadow.colour,
        shadowAlpha: shadow.alpha,
        rect: visible,
      });
    };
    for (const sub of subs) {
      if (sub.kind === "other") {
        strange(`${kind} of a curve or turned shape`);
      } else if (sub.kind === "rect") {
        if (kind === "fill") add(sub.rect);
        else strange("a stroked rectangle");
      } else if (kind === "stroke") {
        for (let i = 1; i < sub.points.length; i++) {
          const p = sub.points[i - 1];
          const q = sub.points[i];
          const horizontal = Math.abs(p.y - q.y) < EPS;
          const vertical = Math.abs(p.x - q.x) < EPS;
          if (!horizontal && !vertical) {
            strange("a slanted line");
            continue;
          }
          const half = width / 2;
          add(
            horizontal
              ? {
                  l: Math.min(p.x, q.x) - cap,
                  r: Math.max(p.x, q.x) + cap,
                  t: p.y - half,
                  b: p.y + half,
                }
              : {
                  l: p.x - half,
                  r: p.x + half,
                  t: Math.min(p.y, q.y) - cap,
                  b: Math.max(p.y, q.y) + cap,
                },
          );
        }
      } else if (sub.points.length > 2) {
        strange("a filled polygon");
      }
    }
  };
  const methods: Record<string, unknown> = {
    save() {
      base.save();
      clips.push(clip);
    },
    restore() {
      base.restore();
      if (clips.length > 0) clip = clips.pop();
    },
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
      const last = path.at(-1);
      if (last?.kind === "line" && last.points.length > 0) {
        last.points.push(last.points[0]);
      }
    },
    rect(x: number, y: number, w: number, h: number) {
      path.push(rectOf(x, y, w, h));
    },
    roundRect(x: number, y: number, w: number, h: number) {
      path.push(rectOf(x, y, w, h));
    },
    arc() {
      path.push({ kind: "other" });
    },
    ellipse() {
      path.push({ kind: "other" });
    },
    arcTo() {
      path.push({ kind: "other" });
    },
    bezierCurveTo() {
      path.push({ kind: "other" });
    },
    quadraticCurveTo() {
      path.push({ kind: "other" });
    },
    fill() {
      op("fill", path);
    },
    stroke() {
      op("stroke", path);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      op("fill", [rectOf(x, y, w, h)]);
    },
    strokeRect() {
      op("stroke", [{ kind: "other" }]);
    },
    clip() {
      const rects = path.filter((s) => s.kind === "rect");
      if (path.length !== 1 || rects.length !== 1 || clip === undefined) {
        clip = undefined;
        return;
      }
      clip = intersect(clip, rects[0].rect) ?? { l: 0, t: 0, r: 0, b: 0 };
    },
  };
  const ctx = new Proxy(
    {},
    {
      get(_, k) {
        if (typeof k === "string" && k in methods) return methods[k];
        return Reflect.get(base, k) as unknown;
      },
      set(_, k, value: unknown) {
        Reflect.set(base, k, value);
        return true;
      },
    },
  ) as CanvasRenderingContext2D;
  draw(ctx);
  return { ops, pieces, odd };
}

function drawGame(
  state: GameState,
  alpha = 0,
  explosions?: readonly { x: number; y: number; ms: number }[],
): Drawing {
  const looks = sprites.startLooks(1);
  return record((ctx) => {
    if (explosions === undefined) view.drawGame(ctx, state, alpha, looks);
    else view.drawGame(ctx, state, alpha, looks, explosions);
  });
}

// The ops of `a` from `from` on, with their pieces, as comparable data.
function opsData(d: Drawing, from = 0, to = d.ops.length) {
  return d.ops.slice(from, to).map((name, i) => ({
    name,
    pieces: d.pieces
      .filter((p) => p.op === from + i)
      .map((p) => ({ ...p, op: 0 })),
  }));
}

// The ops `drawGame` draws for `state` beyond those it draws for the same state at a letter
// without the guide: they must be one block, starting right after the floor and walls.
// Returns the block's pieces and where it starts.
function guideBlock(state: GameState, alpha = 0) {
  const withGuide = drawGame(state, alpha);
  const noGuide = drawGame({ ...state, skill: "F1" }, alpha);
  const walls = drawGame(
    { ...state, skill: "F1", nests: [], respawn: 60 },
    alpha,
  );
  const extra = withGuide.ops.length - noGuide.ops.length;
  const start = walls.ops.length;
  expect(
    opsData(noGuide, 0, start),
    "without the guide, the floor and the walls come first",
  ).toEqual(opsData(walls));
  expect(
    opsData(withGuide, 0, start),
    "with the guide, the floor and the walls still come first",
  ).toEqual(opsData(walls));
  expect(
    opsData(withGuide, start + extra),
    "after the guide, everything else is drawn as without it",
  ).toEqual(opsData(noGuide, start));
  return {
    pieces: withGuide.pieces
      .filter((p) => p.op >= start && p.op < start + extra)
      .map((p) => ({ ...p, op: p.op - start })),
    odd: withGuide.odd
      .filter((o) => o.op >= start && o.op < start + extra)
      .map((o) => o.text),
    extra,
    all: withGuide,
    start,
  };
}

type Dir = "left" | "right" | "up" | "down";
const STEPS: Record<Dir, Point> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
};

// The maze cell drawn at canvas pixel `p`, the view placed by the Vermazer's drawn position.
function mazeCellAt(state: GameState, drawnVermazer: Point, p: Point) {
  const origin = view.viewOrigin(state.maze, drawnVermazer);
  const col = Math.floor(p.x / CELL);
  const row = Math.floor(p.y / CELL) - 1;
  return {
    cell: {
      x: mod(Math.round(origin.x) + col, state.maze.width),
      y: mod(Math.round(origin.y) + row, state.maze.height),
    },
    box: {
      l: col * CELL,
      t: (row + 1) * CELL,
      r: (col + 1) * CELL,
      b: (row + 2) * CELL,
    },
  };
}

// The halves of bands `thickness` wide that the pieces show, as "x,y,dir" in maze cells, each
// with the ops that drew it; and the pieces that are not such halves within one cell.
function halvesOf(
  state: GameState,
  drawnVermazer: Point,
  pieces: readonly Piece[],
  thickness: number,
) {
  const halves = new Map<string, number[]>();
  const bad: string[] = [];
  for (const p of pieces) {
    const { rect } = p;
    const mid = { x: (rect.l + rect.r) / 2, y: (rect.t + rect.b) / 2 };
    const { cell, box } = mazeCellAt(state, drawnVermazer, mid);
    const inside =
      rect.l >= box.l - EPS &&
      rect.r <= box.r + EPS &&
      rect.t >= box.t - EPS &&
      rect.b <= box.b + EPS;
    const what = `piece (${rect.l}, ${rect.t})-(${rect.r}, ${rect.b}) in cell (${cell.x}, ${cell.y})`;
    if (!inside) {
      bad.push(`${what} is not inside one cell`);
      continue;
    }
    const cx = (box.l + box.r) / 2;
    const cy = (box.t + box.b) / 2;
    const across = (lo: number, hi: number, c: number) =>
      Math.abs(lo - (c - thickness / 2)) < EPS &&
      Math.abs(hi - (c + thickness / 2)) < EPS;
    const dirs: Dir[] = [];
    const horizontal = across(rect.t, rect.b, cy);
    const vertical = across(rect.l, rect.r, cx);
    if (horizontal) {
      if (rect.r >= box.r - EPS && rect.l <= cx + EPS) dirs.push("right");
      if (rect.l <= box.l + EPS && rect.r >= cx - EPS) dirs.push("left");
    }
    if (vertical) {
      if (rect.b >= box.b - EPS && rect.t <= cy + EPS) dirs.push("down");
      if (rect.t <= box.t + EPS && rect.b >= cy - EPS) dirs.push("up");
    }
    if (!horizontal && !vertical) {
      bad.push(
        `${what} is not a band ${thickness} px wide through the cell's middle`,
      );
      continue;
    }
    for (const d of dirs) {
      const k = `${cell.x},${cell.y},${d}`;
      halves.set(k, [...(halves.get(k) ?? []), p.op]);
    }
  }
  return { halves, bad };
}

// Spec 3.3: the cells that glow for the guide room `rm` and its exit, in maze cells.
function glowCells(maze: Grid, rm: Room, exit: Side): Point[] {
  const x0 = leftLine(rm);
  const y0 = topLine(rm);
  const cells: Point[] = [];
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (exit === "right" || exit === "left") {
    const xs = exit === "right" ? range(x0 + 13, x0 + 16) : range(x0, x0 + 3);
    for (const y of [y0, y0 + 12]) for (const x of xs) cells.push({ x, y });
  } else {
    const ys = exit === "bottom" ? range(y0 + 9, y0 + 12) : range(y0, y0 + 3);
    for (const x of [x0, x0 + 16]) for (const y of ys) cells.push({ x, y });
  }
  return cells
    .map((p) => ({ x: mod(p.x, WIDTH), y: mod(p.y, HEIGHT) }))
    .filter((p) => cellAt(maze, p) === "wall");
}

// The halves that glow: toward each neighbouring wall cell of each glowing cell.
function glowHalves(maze: Grid, cells: readonly Point[]): string[] {
  const out: string[] = [];
  for (const c of cells) {
    for (const [d, s] of Object.entries(STEPS)) {
      if (cellAt(maze, { x: c.x + s.x, y: c.y + s.y }) === "wall") {
        out.push(`${c.x},${c.y},${d}`);
      }
    }
  }
  return out.sort();
}

function canvasOf(state: GameState, drawnVermazer: Point, p: Point): Point {
  const origin = view.viewOrigin(state.maze, drawnVermazer);
  const col = mod(p.x - Math.round(origin.x), state.maze.width);
  const row = mod(p.y - Math.round(origin.y), state.maze.height);
  return { x: col * CELL, y: (row + 1) * CELL };
}

const GLOW = "#35e0ff";
const FLOOR = "#0b0e17";

// Checks everything drawGame draws for the guide of `state`, whose guide room is `rm` with
// `exit`: the glowing halves of the wall bands, their middles, the doorway line, their colours,
// opacities, blur and clipping, and that nothing else is drawn for it.
function expectGuideDrawn(
  state: GameState,
  rm: Room,
  exit: Side,
  alpha = 0,
): void {
  const g = guide.mazeGuide(state);
  expect(g, "a guide").toBeDefined();
  expect(key(roomOfCell(g?.room ?? { x: 0, y: 0 }))).toBe(key(rm));
  expect(g?.exit).toBe(exit);
  const drawnV = view.drawnPositions(state, alpha).vermazer;
  const block = guideBlock(state, alpha);
  expect(
    block.odd,
    "only upright lines and rectangles, clipped by rectangles",
  ).toEqual([]);
  const glow = block.pieces.filter(
    (p) => p.colour === GLOW && Math.abs(p.alpha - 0.6) < 1e-6,
  );
  const door = block.pieces.filter(
    (p) => p.colour === GLOW && Math.abs(p.alpha - 0.35) < 1e-6,
  );
  const middles = block.pieces.filter((p) => p.colour === FLOOR);
  const others = block.pieces.filter(
    (p) =>
      !glow.includes(p) &&
      !door.includes(p) &&
      !middles.includes(p) &&
      p.alpha > 0,
  );
  expect(
    others.map((p) => `${p.kind} ${p.colour} at opacity ${p.alpha}`),
    "the guide draws only the glowing bands (#35e0ff at 0.6), their middles in the floor colour and the doorway line (#35e0ff at 0.35)",
  ).toEqual([]);

  // The bands: #35e0ff at opacity 0.6, 8 px wide like the walls, with a 6 px #35e0ff blur.
  for (const p of glow) {
    expect(
      p.width === 0 || Math.abs(p.width - CELL / 2) < 1e-6,
      "band width",
    ).toBe(true);
    expect(p.shadowBlur, "the band's shadow blur").toBe(6);
    expect(p.shadowColour, "the band's shadow colour").toBe(GLOW);
    expect(p.shadowAlpha, "the band's shadow is seen").toBeGreaterThan(0);
  }
  const want = glowHalves(state.maze, glowCells(state.maze, rm, exit));
  expect(want.length, "some halves glow").toBeGreaterThan(0);
  const bands = halvesOf(state, drawnV, glow, CELL / 2);
  expect(
    bands.bad,
    "each glowing piece is half a band, clipped to its cell",
  ).toEqual([]);
  expect([...bands.halves.keys()].sort(), "the glowing halves").toEqual(want);

  // The middles, drawn again in the floor colour after the band, 4 px wide.
  const mids = halvesOf(state, drawnV, middles, CELL / 4);
  expect(
    mids.bad,
    "each middle is half a band's middle, clipped to its cell",
  ).toEqual([]);
  expect(
    [...mids.halves.keys()].sort(),
    "the middles of the glowing halves",
  ).toEqual(want);
  for (const k of want) {
    const firstBand = Math.min(...(bands.halves.get(k) ?? [Infinity]));
    const lastMiddle = Math.max(...(mids.halves.get(k) ?? [-Infinity]));
    expect(
      lastMiddle,
      `the middle of ${k} is drawn after its band`,
    ).toBeGreaterThan(firstBand);
  }

  // The doorway: a line 2 px wide along the middle of the exit's wall line, over its open
  // cells, #35e0ff at 0.35 with the same blur.
  expect(door.length, "the doorway line is drawn").toBeGreaterThan(0);
  for (const p of door) {
    expect(p.shadowBlur, "the doorway's shadow blur").toBe(6);
    expect(p.shadowColour, "the doorway's shadow colour").toBe(GLOW);
    expect(p.shadowAlpha).toBeGreaterThan(0);
  }
  const x0 = leftLine(rm);
  const y0 = topLine(rm);
  const vertical = exit === "left" || exit === "right";
  const first = vertical
    ? { x: exit === "right" ? x0 + 16 : x0, y: y0 + 1 }
    : { x: x0 + 1, y: exit === "bottom" ? y0 + 12 : y0 };
  const last = vertical
    ? { x: first.x, y: y0 + 11 }
    : { x: x0 + 15, y: first.y };
  for (const p of [first, last]) {
    expect(cellAt(state.maze, p), "the exit's cells are open").toBe("open");
  }
  const a = canvasOf(state, drawnV, {
    x: mod(first.x, WIDTH),
    y: mod(first.y, HEIGHT),
  });
  const middle = (vertical ? a.x : a.y) + CELL / 2;
  const startEdge = vertical ? a.y : a.x;
  const endEdge = startEdge + (vertical ? 11 : 15) * CELL;
  const spans = door
    .map((p) =>
      vertical
        ? { lo: p.rect.t, hi: p.rect.b, a: p.rect.l, b: p.rect.r }
        : { lo: p.rect.l, hi: p.rect.r, a: p.rect.t, b: p.rect.b },
    )
    .sort((p, q) => p.lo - q.lo);
  for (const s of spans) {
    expect(
      s.a,
      "the doorway line is 2 px wide along the middle of the wall line",
    ).toBeCloseTo(middle - 1, 6);
    expect(s.b).toBeCloseTo(middle + 1, 6);
  }
  const lo = spans[0].lo;
  const hi = Math.max(...spans.map((s) => s.hi));
  for (let i = 1; i < spans.length; i++) {
    expect(spans[i].lo, "the doorway line has no gap").toBeLessThanOrEqual(
      Math.max(...spans.slice(0, i).map((s) => s.hi)) + EPS,
    );
  }
  expect(
    Math.abs(lo - startEdge),
    `the doorway line starts at the first open cell (${lo}, want ${startEdge})`,
  ).toBeLessThanOrEqual(1 + EPS);
  expect(
    Math.abs(hi - endEdge),
    `the doorway line ends at the last open cell (${hi}, want ${endEdge})`,
  ).toBeLessThanOrEqual(1 + EPS);
}

describe("3.3 Maze guide: where the walls glow", () => {
  const V = room(5, 5);

  it("the glowing cells for a right exit: the 4 cells of the top and bottom wall lines nearest the exit, wall cells only, the crossings always", () => {
    // Top side closed, bottom side open: 4 cells on the top line and the bottom crossing.
    const maze = roomWith(V, ["left", "right", "bottom"]);
    const x0 = leftLine(V);
    const y0 = topLine(V);
    expect(glowCells(maze, V, "right")).toEqual([
      { x: x0 + 13, y: y0 },
      { x: x0 + 14, y: y0 },
      { x: x0 + 15, y: y0 },
      { x: x0 + 16, y: y0 },
      { x: x0 + 16, y: y0 + 12 },
    ]);
    const state = game(maze, startIn(V), [nestIn(neighbour(V, "right"))]);
    expectGuideDrawn(state, V, "right");
  });

  it("for each exit side, in a room with 3 open sides (each other side closed in turn) and with 4", () => {
    for (const exit of SIDES) {
      const configs: Side[][] = [
        ...SIDES.filter((s) => s !== exit).map((closed) =>
          SIDES.filter((s) => s !== closed),
        ),
        [...SIDES],
      ];
      for (const open of configs) {
        const maze = roomWith(V, open);
        const state = game(maze, startIn(V), [nestIn(neighbour(V, exit))]);
        try {
          expectGuideDrawn(state, V, exit);
        } catch (e) {
          throw new Error(
            `exit ${exit}, open ${open.join(" ")}: ${(e as Error).message}`,
            { cause: e },
          );
        }
      }
    }
  });

  it("with both sides beside the exit open, only the two crossings glow, and the doorway line shows the exit", () => {
    const maze = roomWith(V, SIDES);
    expect(glowCells(maze, V, "top")).toEqual([
      { x: leftLine(V), y: topLine(V) },
      { x: leftLine(V) + 16, y: topLine(V) },
    ]);
    expectGuideDrawn(
      game(maze, startIn(V), [nestIn(neighbour(V, "top"))]),
      V,
      "top",
    );
  });

  it("across the maze edges, in a room whose cells wrap round", () => {
    const corner = room(15, 19);
    const maze = roomWith(corner, ["right", "bottom", "left"]);
    for (const exit of ["right", "bottom", "left"] as const) {
      const state = game(maze, startIn(corner), [
        nestIn(neighbour(corner, exit)),
      ]);
      expectGuideDrawn(state, corner, exit);
    }
  });

  it("from the Vermazer's position in the logic, not its drawn one", () => {
    // The corridor: the Vermazer has just stepped from room 3 into room 4's left doorway, so
    // its logic position is in room 4 and its drawn position, at the start of the slide, in
    // room 3. The guide is room 4's (exit right); from room 3 it would be room 4 too, but the
    // path would differ, so the test also checks the guide's path.
    const maze = corridor();
    const wall4 = leftLine(room(4, 5));
    const y = startIn(room(3, 5)).y;
    const before = game(maze, { x: wall4 - 3, y }, [nestIn(room(7, 5))]);
    const moved = step(before, { ...NO_INPUT, moveX: 1 });
    expect(moved.vermazer.x).toBe(wall4 - 2);
    expect(found(moved)?.path[0]).toBe(key(room(4, 5)));
    const drawnV = view.drawnPositions(moved, 0).vermazer;
    expect(drawnV.x).toBeCloseTo(wall4 - 3, 6);
    expectGuideDrawn(moved, room(4, 5), "right", 0);
  });

  it("a room on a path where the guide room is not the Vermazer's", () => {
    const maze = corridor();
    const state = game(maze, startIn(room(3, 5)), [nestIn(room(7, 5))]);
    expectGuideDrawn(state, room(4, 5), "right");
  });
});

describe("3.3 Maze guide: drawing order, blur and when it is drawn", () => {
  const maze = corridor();
  const V = room(4, 5);
  const state = game(maze, startIn(V), [
    nestIn(room(7, 5)),
    nestIn(room(4, 6)),
  ]);

  it("drawn right after the walls, before the nests and explosions", () => {
    // guideBlock checks that the guide comes as one block right after the floor and the walls
    // and that the nests and everything after them are drawn as without it.
    const block = guideBlock(state);
    expect(block.extra).toBeGreaterThan(0);
    // With an explosion running, it still comes before the nests and the explosion.
    const centre = { x: startIn(V).x + 8, y: startIn(V).y + 2, ms: 100 };
    const withBoom = drawGame(state, 0, [centre]);
    const noGuide = drawGame({ ...state, skill: "F1" }, 0, [centre]);
    const extra = withBoom.ops.length - noGuide.ops.length;
    expect(extra).toBe(block.extra);
    expect(opsData(withBoom, block.start, block.start + extra)).toEqual(
      opsData(block.all, block.start, block.start + extra),
    );
    expect(opsData(withBoom, block.start + extra)).toEqual(
      opsData(noGuide, block.start),
    );
  });

  it("the blur is the guide's alone: nothing else drawGame draws has a shadow", () => {
    const block = guideBlock(state);
    const outside = block.all.pieces.filter(
      (p) =>
        (p.op < block.start || p.op >= block.start + block.extra) &&
        p.shadowBlur !== 0 &&
        p.shadowAlpha > 0,
    );
    expect(outside.map((p) => `${p.kind} ${p.colour}`)).toEqual([]);
  });

  it("nothing is drawn for it at F to Z, with the Vermazer out of play, or with no nest left", () => {
    const plain = drawGame({ ...state, skill: "F1" });
    for (const skill of ["F1", "M5", "Z9"]) {
      expect(opsData(drawGame({ ...state, skill }))).toEqual(opsData(plain));
    }
    const out = { ...state, respawn: 60 };
    expect(opsData(drawGame(out))).toEqual(
      opsData(drawGame({ ...out, skill: "F1" })),
    );
    const none = { ...state, nests: [] };
    expect(opsData(drawGame(none))).toEqual(
      opsData(drawGame({ ...none, skill: "F1" })),
    );
  });

  it("does not blink or move: the same on every tick and frame while the Vermazer stands still", () => {
    let current = state;
    const first = guideBlock(current).pieces;
    for (let k = 0; k < 40; k++) {
      current = step(current, NO_INPUT);
      for (const alpha of [0, 0.5, 0.99]) {
        expect(
          guideBlock(current, alpha).pieces,
          `tick ${k + 1}, alpha ${alpha}`,
        ).toEqual(first);
      }
    }
  }, 60_000);

  it("drawing it changes nothing in the game", () => {
    const copy = structuredClone(state);
    drawGame(state);
    expect(state).toEqual(copy);
  });
});
