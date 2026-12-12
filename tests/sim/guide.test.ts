import { describe, expect, it } from "vitest";
import { cellAt, type Grid, type Point } from "../../src/core/grid";
import { createRng, nextFloat, type Rng } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";
import {
  COLS,
  ROWS,
  HEIGHT,
  WIDTH,
  joinsAway,
  joinsOf,
  key,
  neighbour,
  opposite,
  room,
  roomCell,
  roomOfCell,
  SIDES,
  sidesOf,
  startIn,
  type Room,
} from "../guide-maze";
// Namespace import, so that a missing export fails these tests one by one.
import * as guide from "../../src/core/guide";

// Spec 2.10 (Rooms), 3.3, 6.2 and 9.1 WP 25: over many seeds and positions, the 6.2 guide
// invariant holds: whenever a maze guide is found, the guide room has 3 or 4 open sides, its exit
// is one of them, and the room beyond the exit is one join closer to the target's room than the
// guide room is. And the rooms form a tree. See tests/unit/guide.test.ts for the API.
//
// Besides the invariant, each guide found (or not found) is checked against the rules of 3.3
// worked out here from the maze cells: the target, the path, the guide room and when there is
// none.

type Axis = InputState["moveX"];

function draw(rng: Rng, n: number): [number, Rng] {
  const [f, next] = nextFloat(rng);
  return [Math.floor(f * n), next];
}

function fits(maze: Grid, p: Point): boolean {
  for (let dy = 0; dy < 4; dy++) {
    for (let dx = 0; dx < 4; dx++) {
      if (cellAt(maze, { x: p.x + dx, y: p.y + dy }) === "wall") return false;
    }
  }
  return true;
}

// The room of the cell 2 right and 2 down from a position (3.3).
function roomAt(p: Point): Room {
  return roomOfCell({ x: p.x + 2, y: p.y + 2 });
}

// The joins of a maze, and the number of joins to each room from a room, kept once worked out.
interface Rooms {
  readonly joins: Map<string, Room[]>;
  readonly from: (rm: Room) => Map<string, number>;
}

function roomsOf(maze: Grid): Rooms {
  const joins = joinsOf(maze);
  const cache = new Map<string, Map<string, number>>();
  return {
    joins,
    from(rm) {
      let d = cache.get(key(rm));
      if (d === undefined) {
        d = joinsAway(joins, rm);
        cache.set(key(rm), d);
      }
      return d;
    },
  };
}

// The rooms from `from` to `to` (the one path in a tree), both included.
function pathTo(rooms: Rooms, from: Room, to: Room): Room[] {
  const dist = rooms.from(to);
  const path = [from];
  let at = from;
  while (key(at) !== key(to)) {
    const d = dist.get(key(at)) as number;
    const next = (rooms.joins.get(key(at)) ?? []).find(
      (n) => dist.get(key(n)) === d - 1,
    );
    if (next === undefined) throw new Error("no path");
    path.push(next);
    at = next;
  }
  return path;
}

// Checks the guide of `state` against 6.2 and 3.3. Returns whether one was found.
function checkGuide(state: GameState, rooms: Rooms, what: string): boolean {
  const g = guide.mazeGuide(state);
  const letterOn = "ABCDE".includes(state.skill[0]);
  if (!letterOn || state.respawn > 0 || state.nests.length === 0) {
    expect(g, `${what}: no guide`).toBeUndefined();
    return false;
  }
  const from = roomAt(state.vermazer);
  const distances = state.nests.map(
    (n) => rooms.from(roomAt(n)).get(key(from)) as number,
  );
  const best = Math.min(...distances);
  const target = distances.indexOf(best);
  const targetRoom = roomAt(state.nests[target]);
  const path = pathTo(rooms, from, targetRoom);
  const branching = path
    .slice(0, -1)
    .findIndex((rm) => sidesOf(state.maze, rm).length >= 3);
  if (branching < 0) {
    expect(g, `${what}: no branching room before the target's`).toBeUndefined();
    return false;
  }
  expect(g, `${what}: a guide`).toBeDefined();
  if (g === undefined) return false;

  // Spec 6.2: the invariant.
  const guideRoom = roomOfCell(g.room);
  expect(
    g.room,
    `${what}: the guide room named by its top-left open cell`,
  ).toEqual(roomCell(guideRoom));
  const sides = sidesOf(state.maze, guideRoom);
  expect(
    sides.length,
    `${what}: the guide room's open sides`,
  ).toBeGreaterThanOrEqual(3);
  expect(sides, `${what}: the exit is an open side`).toContain(g.exit);
  const toTarget = rooms.from(roomAt(state.nests[g.target]));
  expect(
    toTarget.get(key(neighbour(guideRoom, g.exit))),
    `${what}: the room beyond the exit is one join closer to the target's room`,
  ).toBe((toTarget.get(key(guideRoom)) as number) - 1);

  // Spec 3.3: the rules behind it.
  expect(g.target, `${what}: the target`).toBe(target);
  expect(
    g.path.map((p) => key(roomOfCell(p))),
    `${what}: the path`,
  ).toEqual(path.map(key));
  expect(key(guideRoom), `${what}: the guide room`).toBe(key(path[branching]));
  expect(
    key(neighbour(guideRoom, g.exit)),
    `${what}: the exit leads along the path`,
  ).toBe(key(path[branching + 1]));
  return true;
}

describe("2.10 Sizes: the rooms form a tree", () => {
  it("for 100 seeds: open sides match on both rooms of each join, 319 joins join all 320 rooms", () => {
    let rng = createRng(20261211);
    for (let i = 0; i < 100; i++) {
      let seed: number;
      [seed, rng] = draw(rng, 2 ** 32);
      const { maze } = createGame(seed, "A1");
      let joins = 0;
      const graph = new Map<string, Room[]>();
      for (let c = 0; c < COLS; c++) {
        for (let r = 0; r < ROWS; r++) {
          const rm = room(c, r);
          const open = guide.openSides(maze, roomCell(rm));
          graph.set(
            key(rm),
            open.map((s) => neighbour(rm, s)),
          );
          for (const side of SIDES) {
            const other = guide.openSides(maze, roomCell(neighbour(rm, side)));
            expect(
              other.includes(opposite(side)),
              `seed ${seed}, room ${key(rm)} ${side}`,
            ).toBe(open.includes(side));
          }
          joins += open.filter((s) => s === "right" || s === "bottom").length;
        }
      }
      expect(joins, `seed ${seed}`).toBe(COLS * ROWS - 1);
      expect(joinsAway(graph, room(0, 0)).size, `seed ${seed}`).toBe(
        COLS * ROWS,
      );
    }
  }, 60_000);
});

describe("6.2 Invariants: the maze guide", () => {
  it("over many seeds and positions of the Vermazer and the nests, at A to E", () => {
    let rng = createRng(25);
    let guides = 0;
    let none = 0;
    for (let i = 0; i < 20; i++) {
      let seed: number;
      [seed, rng] = draw(rng, 2 ** 32);
      const skill = `${"ABCDE"[i % 5]}${1 + (i % 9)}`;
      const start = createGame(seed, skill);
      const rooms = roomsOf(start.maze);
      // Every other room's start position, then random positions where the footprint fits,
      // which also fall in doorways.
      const positions: Point[] = [];
      for (let c = 0; c < COLS; c++) {
        for (let r = (c + i) % 2; r < ROWS; r += 2) {
          positions.push(startIn(room(c, r)));
        }
      }
      while (positions.length < (COLS * ROWS) / 2 + 60) {
        let x: number;
        let y: number;
        [x, rng] = draw(rng, WIDTH);
        [y, rng] = draw(rng, HEIGHT);
        if (fits(start.maze, { x, y })) positions.push({ x, y });
      }
      // The game's nests, and on every other seed only the last one or two of them.
      const nests =
        i % 2 === 0
          ? start.nests
          : start.nests.slice(-1 - (i % 4 === 1 ? 1 : 0));
      for (const p of positions) {
        const state: GameState = {
          ...start,
          nests,
          vermazer: { ...start.vermazer, x: p.x, y: p.y },
        };
        if (
          checkGuide(state, rooms, `seed ${seed} ${skill} at (${p.x}, ${p.y})`)
        ) {
          guides++;
        } else {
          none++;
        }
      }
    }
    // Both happen often.
    expect(guides).toBeGreaterThan(500);
    expect(none).toBeGreaterThan(50);
  }, 60_000);

  it("on every tick of games played at A to E, and never at F to Z", () => {
    const dirs: [Axis, Axis][] = [
      [1, 0],
      [1, 1],
      [0, 1],
      [-1, 1],
      [-1, 0],
      [-1, -1],
      [0, -1],
      [1, -1],
    ];
    let guides = 0;
    for (const [seed, skill] of [
      [1, "A1"],
      [2, "B5"],
      [3, "C9"],
      [4, "D3"],
      [5, "E7"],
      [6, "F1"],
      [7, "M5"],
      [8, "Z9"],
    ] as const) {
      let state = createGame(seed, skill);
      const rooms = roomsOf(state.maze);
      let rng = createRng(seed * 7919);
      let dir = dirs[0];
      for (
        let tick = 1;
        tick <= 900 && !state.cleared && !state.gameOver;
        tick++
      ) {
        if (tick % 40 === 1) {
          let d: number;
          [d, rng] = draw(rng, 8);
          dir = dirs[d];
        }
        const input: InputState = {
          ...NO_INPUT,
          moveX: dir[0],
          moveY: dir[1],
          fireX: dir[1],
          fireY: dir[0],
        };
        state = step(state, tick % 300 < 200 ? input : NO_INPUT);
        if (checkGuide(state, rooms, `seed ${seed} ${skill} tick ${tick}`)) {
          guides++;
        }
      }
    }
    expect(guides).toBeGreaterThan(300);
  }, 60_000);
});
