import { describe, expect, it } from "vitest";
import { createGrid, type Grid, type Point } from "../../src/core/grid";
import { createRng } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";
import {
  RecordedBiquad,
  RecordedBufferSource,
  RecordedGain,
  RecordedOscillator,
  RecordingAudioContext,
  type RecordedNode,
  type RecordedSource,
} from "../audio-recorder";
// Namespace imports, so that a missing export fails these tests one by one, not the file.
import * as sound from "../../src/render/sound";
import * as view from "../../src/render/view";

// Spec 3.2 and 9.1 WP 23 and WP 24: which sounds play, and how they are made.
//
// The sounds are chosen and made by plain functions in src/render/sound.ts:
//
// - `soundsFor(before, ticked, alpha)`: the sounds the page plays after the ticks it ran for a
//   frame (4.3). `before` is the game state before the frame's ticks, `ticked` the state after
//   each of them, in order (as `advance` in src/core/loop.ts gives them; none when no tick
//   ran), and `alpha` the fraction of a tick after the last of them at which the frame is drawn
//   (`carriedMs / TICK_MS`), which places the view by the Vermazer's drawn position (3,
//   `drawnPositions`). It returns the names of the sounds to play, one entry for each sound,
//   in any order: "vermazerShot", "mazeratShot", "mazeratHit" and "nestExplosion", and at most
//   one of the beeps kept from version 1.0, "death" and "hit" (WP 24: the nest-destroyed beep
//   is gone, and nestExplosion plays in its place). It does not change the states.
// - `createSounds(audio, random)`: the sounds of the page's one audio context `audio`;
//   returns `play(name)`, which plays the sound of that name at once (a name as `soundsFor`
//   gives it). `random` is a source of numbers from 0 (inclusive) to 1 (exclusive), never the
//   game's PRNG: each time one of the four sounds plays, its pitch factor (3.2) is
//   0.95 + 0.1 * u for a number u that `random` gives then. (It may also use `random` for
//   other things, such as the noise.) The nodes are made with the context's factory
//   methods (`createOscillator`, `createBufferSource`, `createBuffer`, `createGain`,
//   `createBiquadFilter`), and parameters change with `setValueAtTime` and linear or
//   exponential ramps.
//
// The view (3, 3.2): 80 x 44 cells from its top-left corner, which is 38 columns left of and 20
// rows above the Vermazer's drawn position, so that its footprint is in the middle. A footprint
// overlaps the view when it overlaps that area, even partly and with wrap-around.
//
// What is made is checked with a recording audio context (tests/audio-recorder.ts).

type Mazerat = GameState["mazerats"][number];
type Ghost = GameState["ghosts"][number];
type Shot = GameState["shots"][number];
type Nest = GameState["nests"][number];
type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];

const LEFT: Dir = [-1, 0];
const RIGHT: Dir = [1, 0];
const DOWN: Dir = [0, 1];

const NEVER = Number.MAX_SAFE_INTEGER; // a wait that never runs out
const VIEW_COLS = 80;
const VERMAZER_COL = 38; // (80 - 4) / 2
const SEEDS = 50_000;

const FIRE_RIGHT: InputState = { ...NO_INPUT, fireX: 1 };

function grid(width: number, height: number): Grid {
  return createGrid(width, height, () => "open");
}

const field = grid(320, 320);

// The Vermazer, and with it the view: x 62 to 142 and y 80 to 124 while it stands still.
const V = { x: 100, y: 100 };

let ids = 1;

function mazerat(x: number, y: number, [dx, dy]: Dir = LEFT, wait = NEVER) {
  const m: Mazerat = { x, y, dx, dy, turn: 1, wait, id: ids++ };
  return m;
}

function ghost(x: number, y: number): Ghost {
  return {
    x,
    y,
    dx: 1,
    dy: 0,
    turn: 1,
    straight: false,
    wait: NEVER,
    id: ids++,
  };
}

function shot(x: number, y: number, [dx, dy]: Dir = DOWN): Shot {
  return { x, y, dx, dy };
}

function nest(x: number, y: number, hits = 0): Nest {
  return { x, y, hits, wait: NEVER };
}

// Two nests far from the view that never spawn, so the level goes on.
const FAR_NESTS = [nest(280, 280), nest(280, 200)];

interface Setup {
  readonly skill?: string;
  readonly vermazer?: Point;
  readonly lives?: number;
  readonly nests?: readonly Nest[];
  readonly mazerats?: readonly Mazerat[];
  readonly ghosts?: readonly Ghost[];
  readonly shots?: readonly Shot[];
  readonly mazeratShots?: readonly Shot[];
}

// A game at `skill` (A1 if not given) on an open 320 x 320 field, with the Vermazer at V (or
// where given) and only the entities given.
function arena(setup: Setup = {}): GameState {
  const game = createGame(1, setup.skill ?? "A1");
  return {
    ...game,
    maze: field,
    vermazer: { ...game.vermazer, ...(setup.vermazer ?? V), wait: 0 },
    lives: setup.lives ?? game.lives,
    nests: setup.nests ?? FAR_NESTS,
    mazerats: setup.mazerats ?? [],
    ghosts: setup.ghosts ?? [],
    shots: setup.shots ?? [],
    mazeratShots: setup.mazeratShots ?? [],
    nextId: 100_000,
  };
}

// The states after each of `ticks` ticks from `state` with `input` held.
function run(state: GameState, ticks: number, input = NO_INPUT): GameState[] {
  const states: GameState[] = [];
  let current = state;
  for (let i = 0; i < ticks; i++) {
    current = step(current, input);
    states.push(current);
  }
  return states;
}

// The first PRNG seed with which `ticks` ticks from `state` give what `wanted` asks for.
function seeded(
  state: GameState,
  ticks: number,
  wanted: (ticked: GameState[], before: GameState) => boolean,
  what: string,
  input = NO_INPUT,
): { before: GameState; ticked: GameState[] } {
  for (let seed = 0; seed < SEEDS; seed++) {
    const before = { ...state, rng: createRng(seed) };
    const ticked = run(before, ticks, input);
    if (wanted(ticked, before)) return { before, ticked };
  }
  throw new Error(`No PRNG seed gives ${what}`);
}

// How many of each sound `soundsFor` gives for the frame.
function tally(
  before: GameState,
  ticked: readonly GameState[],
  alpha = 0,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const name of sound.soundsFor(before, ticked, alpha)) {
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

// One tick from `state` with `input` held: the frame `[before, [after]]`.
function oneTick(state: GameState, input = NO_INPUT) {
  return { before: state, ticked: [step(state, input)] };
}

// ===========================================================================================

describe("3.2 Sound: when sounds play — no tick, no sound", () => {
  it("a frame that runs no tick plays nothing", () => {
    expect(sound.soundsFor(arena(), [], 0)).toEqual([]);
  });

  it("a tick in which nothing happens plays nothing", () => {
    const { before, ticked } = oneTick(
      arena({ mazerats: [mazerat(120, 110)] }),
    );
    expect(tally(before, ticked)).toEqual({});
  });

  it("does not change the game states", () => {
    const { before, ticked } = oneTick(
      arena({
        mazerats: [mazerat(120, 110)],
        shots: [shot(120, 110)],
      }),
      FIRE_RIGHT,
    );
    const copies = structuredClone({ before, ticked });
    sound.soundsFor(before, ticked, 0.5);
    expect({ before, ticked }).toEqual(copies);
  });
});

describe("3.2 Sound: vermazerShot when the Vermazer fired a shot", () => {
  it("one vermazerShot in each frame with a shot, and none in the others, with a fire key held", () => {
    // Spec 2.5: with the key held from the first tick, shots are fired on ticks 1, 14 and 27.
    const states = run(arena(), 39, FIRE_RIGHT);
    const fired = states.flatMap((s, i) =>
      s.shots.length > (i === 0 ? 0 : states[i - 1].shots.length)
        ? [i + 1]
        : [],
    );
    expect(fired).toEqual([1, 14, 27]);
    for (let first = 0; first < 39; first += 3) {
      const before = first === 0 ? arena() : states[first - 1];
      const frame = states.slice(first, first + 3);
      const shots = fired.filter((t) => t > first && t <= first + 3).length;
      expect(tally(before, frame), `ticks ${first + 1}-${first + 3}`).toEqual(
        shots > 0 ? { vermazerShot: 1 } : {},
      );
    }
  });

  it("no vermazerShot while a fire key is held with Space, which fires nothing", () => {
    const before = arena();
    const ticked = run(before, 6, { ...FIRE_RIGHT, fast: true });
    expect(ticked.every((s) => s.shots.length === 0)).toBe(true);
    expect(tally(before, ticked)).toEqual({});
  });

  it("a shot fired on the last tick of a frame plays too", () => {
    const states = run(arena(), 14, FIRE_RIGHT);
    expect(tally(states[10], states.slice(11, 14))).toEqual({
      vermazerShot: 1,
    });
  });
});

describe("3.2 Sound: mazeratShot for each Mazerat's shot appearing in the view", () => {
  // At L (accuracy 5) a Mazerat in line with the Vermazer fires on a step with a fire chance
  // of 1/2 within 64 cells and 1/8 at 128 to 191 cells (2.4, 2.6). A Mazerat going left at
  // y 101, right of the Vermazer at (100, 100), fires left: its shot appears just left of its
  // footprint, over its two rows.
  const SKILL = "L1";
  const newShots = (ticked: GameState[]) => ticked[0].mazeratShots;

  it("one mazeratShot for a Mazerat's shot that appears in the view", () => {
    const { before, ticked } = seeded(
      arena({ skill: SKILL, mazerats: [mazerat(130, 101, LEFT, 0)] }),
      1,
      (t) => newShots(t).length === 1,
      "a Mazerat's shot",
    );
    expect(newShots(ticked)[0].x).toBeLessThan(142);
    expect(tally(before, ticked)).toEqual({ mazeratShot: 1 });
  });

  it("none for a Mazerat's shot that appears outside the view", () => {
    const { before, ticked } = seeded(
      arena({ skill: SKILL, mazerats: [mazerat(250, 101, LEFT, 0)] }),
      1,
      (t) => newShots(t).length === 1,
      "a Mazerat's shot",
    );
    expect(newShots(ticked)[0].x).toBeGreaterThan(200);
    expect(tally(before, ticked)).toEqual({});
  });

  it("one for each of two shots appearing in the view on the same tick", () => {
    const { before, ticked } = seeded(
      arena({
        skill: SKILL,
        mazerats: [mazerat(130, 101, LEFT, 0), mazerat(130, 99, LEFT, 0)],
      }),
      1,
      (t) => newShots(t).length === 2,
      "two Mazerats' shots",
    );
    expect(tally(before, ticked)).toEqual({ mazeratShot: 2 });
  });

  it("one for the shot in the view and none for the shot outside it on the same tick", () => {
    const { before, ticked } = seeded(
      arena({
        skill: SKILL,
        mazerats: [mazerat(130, 101, LEFT, 0), mazerat(250, 101, LEFT, 0)],
      }),
      1,
      (t) => newShots(t).length === 2,
      "two Mazerats' shots",
    );
    expect(tally(before, ticked)).toEqual({ mazeratShot: 1 });
  });

  it("a shot whose footprint overlaps the view's right edge by one column plays; one just past it does not", () => {
    // The view ends at x 142: a shot at x 141 covers columns 141 and 142, one at 142 none of it.
    const inside = seeded(
      arena({ skill: SKILL, mazerats: [mazerat(144, 101, LEFT, 0)] }),
      1,
      (t) => newShots(t).length === 1 && newShots(t)[0].x === 141,
      "a Mazerat's shot at x 141",
    );
    expect(tally(inside.before, inside.ticked)).toEqual({ mazeratShot: 1 });
    const outside = seeded(
      arena({ skill: SKILL, mazerats: [mazerat(145, 101, LEFT, 0)] }),
      1,
      (t) => newShots(t).length === 1 && newShots(t)[0].x === 142,
      "a Mazerat's shot at x 142",
    );
    expect(tally(outside.before, outside.ticked)).toEqual({});
  });

  it("a shot appearing on a tick before the frame's last plays once", () => {
    // The Mazerat steps on the second tick, and its shot is still in flight on the third.
    const { before, ticked } = seeded(
      arena({ skill: SKILL, mazerats: [mazerat(130, 101, LEFT, 1)] }),
      3,
      (t) =>
        t[0].mazeratShots.length === 0 &&
        t[1].mazeratShots.length === 1 &&
        t[2].mazeratShots.length === 1,
      "a Mazerat's shot on the second tick",
    );
    expect(tally(before, ticked)).toEqual({ mazeratShot: 1 });
    expect(tally(before, ticked.slice(0, 1))).toEqual({});
    expect(tally(ticked[0], ticked.slice(1))).toEqual({ mazeratShot: 1 });
    expect(tally(ticked[1], ticked.slice(2))).toEqual({});
  });

  it("a shot that appears and is gone by the frame's last tick still plays, with the death it caused", () => {
    // A Mazerat right next to the Vermazer fires; on the next tick its shot kills the Vermazer
    // and disappears.
    const { before, ticked } = seeded(
      arena({ skill: SKILL, mazerats: [mazerat(106, 101, LEFT, 0)] }),
      2,
      (t, b) =>
        t[0].mazeratShots.length === 1 &&
        t[0].lives === b.lives &&
        t[1].lives === b.lives - 1 &&
        t[1].mazeratShots.length === 0,
      "a Mazerat's shot that kills the Vermazer on the next tick",
    );
    expect(tally(before, ticked)).toEqual({ mazeratShot: 1, death: 1 });
  });

  it("a shot in flight from an earlier tick plays nothing more", () => {
    const before = arena({ mazeratShots: [shot(120, 110, LEFT)] });
    const ticked = run(before, 6);
    expect(ticked[5].mazeratShots).toHaveLength(1);
    expect(tally(before, ticked)).toEqual({});
  });
});

describe("3.2 Sound: mazeratHit for each Mazerat or ghost killed in the view", () => {
  it("one mazeratHit for a Mazerat killed by the Vermazer's shot in the view, and no hit beep", () => {
    const { before, ticked } = oneTick(
      arena({ mazerats: [mazerat(120, 110)], shots: [shot(120, 110)] }),
    );
    expect(ticked[0].mazerats).toEqual([]);
    expect(tally(before, ticked)).toEqual({ mazeratHit: 1 });
  });

  it("one for a Mazerat killed by a Mazerat's shot in the view", () => {
    const { before, ticked } = oneTick(
      arena({ mazerats: [mazerat(120, 110)], mazeratShots: [shot(120, 110)] }),
    );
    expect(ticked[0].mazerats).toEqual([]);
    expect(tally(before, ticked)).toEqual({ mazeratHit: 1 });
  });

  it("nothing for a Mazerat killed outside the view, by either kind of shot", () => {
    for (const setup of [
      { mazerats: [mazerat(200, 200)], shots: [shot(200, 200)] },
      { mazerats: [mazerat(200, 200)], mazeratShots: [shot(200, 200)] },
    ]) {
      const { before, ticked } = oneTick(arena(setup));
      expect(ticked[0].mazerats).toEqual([]);
      expect(tally(before, ticked)).toEqual({});
    }
  });

  it("one for a ghost killed in the view, by either kind of shot, and nothing outside it", () => {
    for (const byVermazer of [true, false]) {
      const kind = byVermazer ? "the Vermazer's shot" : "a Mazerat's shot";
      const shotAt = (x: number, y: number) =>
        byVermazer ? { shots: [shot(x, y)] } : { mazeratShots: [shot(x, y)] };
      const inside = oneTick(
        arena({ skill: "D1", ghosts: [ghost(120, 110)], ...shotAt(120, 110) }),
      );
      expect(inside.ticked[0].ghosts).toEqual([]);
      expect(tally(inside.before, inside.ticked), kind).toEqual({
        mazeratHit: 1,
      });
      const outside = oneTick(
        arena({ skill: "D1", ghosts: [ghost(200, 200)], ...shotAt(200, 200) }),
      );
      expect(outside.ticked[0].ghosts).toEqual([]);
      expect(tally(outside.before, outside.ticked), kind).toEqual({});
    }
  });

  it("one for a Mazerat that leaves a ghost", () => {
    // With ghosts on (D), a Mazerat going right hit on its right (spear) half leaves a ghost.
    const { before, ticked } = oneTick(
      arena({
        skill: "D1",
        mazerats: [mazerat(120, 110, RIGHT)],
        shots: [shot(122, 110)],
      }),
    );
    expect(ticked[0].mazerats).toEqual([]);
    expect(ticked[0].ghosts).toHaveLength(1);
    expect(tally(before, ticked)).toEqual({ mazeratHit: 1 });
  });

  it("one for a Mazerat hit on both halves by two shots", () => {
    const { before, ticked } = oneTick(
      arena({
        mazerats: [mazerat(120, 110)],
        shots: [shot(120, 110), shot(122, 110)],
      }),
    );
    expect(ticked[0].mazerats).toEqual([]);
    expect(tally(before, ticked)).toEqual({ mazeratHit: 1 });
  });

  it("one for each Mazerat and ghost killed in the view on the same tick, and none for those outside it", () => {
    // The Mazerats go left, so their face half is their right half: hit there, they leave no
    // ghost (2.4).
    const { before, ticked } = oneTick(
      arena({
        skill: "D1",
        mazerats: [mazerat(70, 90), mazerat(120, 110), mazerat(200, 110)],
        ghosts: [ghost(90, 85), ghost(100, 200)],
        shots: [shot(72, 90), shot(202, 110), shot(90, 85)],
        mazeratShots: [shot(122, 110), shot(100, 200)],
      }),
    );
    expect(ticked[0].mazerats).toEqual([]);
    expect(ticked[0].ghosts).toEqual([]);
    expect(tally(before, ticked)).toEqual({ mazeratHit: 3 });
  });

  it("kills on different ticks of a frame each play once", () => {
    // One Mazerat is killed on the first tick by a shot on it; the other by a shot that
    // reaches it on its second step, on a later tick.
    const before = arena({
      mazerats: [mazerat(80, 90), mazerat(120, 110)],
      shots: [shot(80, 90), shot(117, 110, RIGHT)],
    });
    const ticked = run(before, 3);
    expect(ticked[0].mazerats).toHaveLength(1);
    expect(ticked[2].mazerats).toEqual([]);
    expect(tally(before, ticked)).toEqual({ mazeratHit: 2 });
    expect(tally(before, ticked.slice(0, 1))).toEqual({ mazeratHit: 1 });
    expect(tally(ticked[0], ticked.slice(1))).toEqual({ mazeratHit: 1 });
  });

  it("the tick that kills the last enemy and wins the game still plays its mazeratHit", () => {
    const { before, ticked } = oneTick(
      arena({
        nests: [],
        mazerats: [mazerat(120, 110)],
        shots: [shot(120, 110)],
      }),
    );
    expect(ticked[0].cleared).toBe(true);
    expect(tally(before, ticked)).toEqual({ mazeratHit: 1 });
  });
});

describe("3.2 Sound: a footprint overlaps the view even partly and with wrap-around", () => {
  // The view while the Vermazer stands at V: x 62 to 142, y 80 to 124.
  const killed = (
    x: number,
    y: number,
    kind: "mazerat" | "ghost" = "mazerat",
  ) => {
    const { before, ticked } = oneTick(
      kind === "mazerat"
        ? arena({ mazerats: [mazerat(x, y)], shots: [shot(x, y)] })
        : arena({ skill: "D1", ghosts: [ghost(x, y)], shots: [shot(x, y)] }),
    );
    expect(ticked[0].mazerats.length + ticked[0].ghosts.length).toBe(0);
    return tally(before, ticked).mazeratHit ?? 0;
  };

  it("a Mazerat (4 x 2) killed overlapping an edge of the view by one cell plays; one touching it from outside does not", () => {
    expect(killed(59, 110), "left edge, columns 59-62").toBe(1);
    expect(killed(58, 110), "left of the view, columns 58-61").toBe(0);
    expect(killed(141, 110), "right edge, column 141").toBe(1);
    expect(killed(142, 110), "right of the view, from column 142").toBe(0);
    expect(killed(120, 79), "top edge, rows 79-80").toBe(1);
    expect(killed(120, 78), "above the view, rows 78-79").toBe(0);
    expect(killed(120, 123), "bottom edge, row 123").toBe(1);
    expect(killed(120, 124), "below the view, from row 124").toBe(0);
  });

  it("a ghost (2 x 2) killed overlapping an edge of the view by one cell plays; one touching it from outside does not", () => {
    expect(killed(61, 110, "ghost")).toBe(1);
    expect(killed(60, 110, "ghost")).toBe(0);
    expect(killed(141, 110, "ghost")).toBe(1);
    expect(killed(142, 110, "ghost")).toBe(0);
    expect(killed(120, 79, "ghost")).toBe(1);
    expect(killed(120, 78, "ghost")).toBe(0);
  });

  it("across the maze's edges: with the Vermazer near the top-left corner, the view wraps to the far side", () => {
    // The Vermazer at (10, 10): the view is x 292 to 320 and 0 to 52, y 310 to 320 and 0 to 34.
    const at = (x: number, y: number) => {
      const { before, ticked } = oneTick(
        arena({
          vermazer: { x: 10, y: 10 },
          mazerats: [mazerat(x, y)],
          shots: [shot(x, y)],
        }),
      );
      expect(ticked[0].mazerats).toEqual([]);
      return tally(before, ticked).mazeratHit ?? 0;
    };
    expect(at(300, 315), "beyond both edges").toBe(1);
    expect(at(300, 20), "beyond the left edge").toBe(1);
    expect(at(20, 312), "beyond the top edge").toBe(1);
    expect(at(318, 20), "across the left edge").toBe(1);
    expect(at(20, 319), "across the top edge").toBe(1);
    expect(at(289, 20), "left of the view, overlapping x 292").toBe(1);
    expect(at(288, 20), "left of the view, touching x 292").toBe(0);
    expect(at(20, 308), "above the view, touching y 310").toBe(0);
    expect(at(52, 20), "right of the view").toBe(0);
    expect(at(20, 34), "below the view").toBe(0);
    expect(at(200, 200), "far away").toBe(0);
  });

  it("the view is placed by the Vermazer's drawn position in the frame, between cells", () => {
    // The Vermazer steps right on the tick and is drawn sliding from x 100 toward 101 (3), so
    // the view's right edge falls between two columns.
    for (const alpha of [0, 0.5, 0.96875]) {
      const frame = (x: number) => {
        const { before, ticked } = oneTick(
          arena({ mazerats: [mazerat(x, 110)], shots: [shot(x, 110)] }),
          { ...NO_INPUT, moveX: 1 },
        );
        expect(ticked[0].vermazer.x).toBe(101);
        expect(ticked[0].mazerats).toEqual([]);
        return { before, ticked };
      };
      const probe = frame(120);
      const drawn = view.drawnPositions(probe.ticked[0], alpha).vermazer;
      const left = drawn.x - VERMAZER_COL;
      const right = left + VIEW_COLS;
      // The last column a footprint may start at and still overlap the view, and the first
      // column of a 4-wide footprint that overlaps it from the left.
      const lastIn = Math.ceil(right) - 1;
      const firstIn = Math.floor(left) - 3;
      for (const [x, plays] of [
        [lastIn, 1],
        [lastIn + 1, 0],
        [firstIn, 1],
        [firstIn - 1, 0],
      ] as const) {
        const { before, ticked } = frame(x);
        expect(
          tally(before, ticked, alpha).mazeratHit ?? 0,
          `alpha ${alpha}, x ${x}`,
        ).toBe(plays);
      }
    }
  });

  it("with the view between columns, a footprint covering the view's last fraction of a column plays", () => {
    // Half a tick after a step right, the Vermazer is drawn strictly between x 100 and 101, so
    // the view ends strictly between x 142 and 143: a Mazerat from x 142 is partly in it.
    const { before, ticked } = oneTick(
      arena({ mazerats: [mazerat(142, 110)], shots: [shot(142, 110)] }),
      { ...NO_INPUT, moveX: 1 },
    );
    const drawn = view.drawnPositions(ticked[0], 0.5).vermazer.x;
    expect(drawn).toBeGreaterThan(100);
    expect(drawn).toBeLessThan(101);
    expect(tally(before, ticked, 0.5)).toEqual({ mazeratHit: 1 });
  });

  it("the view is the frame's, not the one before it: a kill the Vermazer has moved toward plays", () => {
    // Over a frame of 6 ticks the Vermazer steps right twice (every 3 ticks, 2.2); the kill on
    // the first tick is at x 142, outside the view before the frame but inside it after.
    const before = arena({
      mazerats: [mazerat(143, 110)],
      shots: [shot(143, 110)],
    });
    const ticked = run(before, 6, { ...NO_INPUT, moveX: 1 });
    expect(ticked[0].mazerats).toEqual([]);
    expect(ticked[5].vermazer.x).toBe(102);
    expect(tally(before, ticked)).toEqual({ mazeratHit: 1 });
    // Standing still, the same kill is outside the view.
    const still = oneTick(before);
    expect(tally(still.before, still.ticked)).toEqual({});
  });
});

describe("3.2 Sound: the beeps kept from version 1.0, in their order", () => {
  it("the hit beep when a nest took damage, also outside the view", () => {
    for (const kind of ["shots", "mazeratShots"] as const) {
      const { before, ticked } = oneTick(
        arena({
          nests: [...FAR_NESTS, nest(200, 200)],
          [kind]: [shot(200, 200)],
        }),
      );
      expect(ticked[0].nests[2].hits, kind).toBe(1);
      expect(tally(before, ticked), kind).toEqual({ hit: 1 });
    }
  });

  it("nestExplosion, and no beep, when a nest was destroyed, also with another nest hit (WP 24: no nest-destroyed beep, and the hit beep only when no nest was destroyed)", () => {
    const destroyed = oneTick(
      arena({
        nests: [...FAR_NESTS, nest(200, 200, 19)],
        mazeratShots: [shot(200, 200)],
      }),
    );
    expect(destroyed.ticked[0].nests).toHaveLength(2);
    expect(tally(destroyed.before, destroyed.ticked)).toEqual({
      nestExplosion: 1,
    });
    const both = oneTick(
      arena({
        nests: [...FAR_NESTS, nest(200, 200, 19), nest(120, 110)],
        shots: [shot(200, 200), shot(120, 110)],
      }),
    );
    expect(both.ticked[0].nests).toHaveLength(3);
    expect(tally(both.before, both.ticked)).toEqual({ nestExplosion: 1 });
  });

  it("the death beep, not the hit beep, when the Vermazer died, also with a nest destroyed and another hit; the destroyed nest still plays nestExplosion (WP 24)", () => {
    const { before, ticked } = oneTick(
      arena({
        nests: [...FAR_NESTS, nest(200, 200, 19), nest(120, 110)],
        mazeratShots: [shot(101, 101), shot(200, 200), shot(120, 110)],
      }),
    );
    expect(ticked[0].lives).toBe(before.lives - 1);
    expect(ticked[0].nests).toHaveLength(3);
    expect(tally(before, ticked)).toEqual({ death: 1, nestExplosion: 1 });
  });

  it("the death beep for the last life too", () => {
    const { before, ticked } = oneTick(
      arena({ lives: 1, mazeratShots: [shot(101, 101)] }),
    );
    expect(ticked[0].lives).toBe(0);
    expect(tally(before, ticked)).toEqual({ death: 1 });
  });

  it("one beep for the frame: a nest hit on its first tick and a death on a later tick play only the death beep", () => {
    // A Mazerat's shot right of the Vermazer reaches it on its third step.
    const before = arena({
      nests: [...FAR_NESTS, nest(200, 200)],
      mazeratShots: [shot(200, 200), shot(106, 101, LEFT)],
    });
    const ticked = run(before, 6);
    const died = ticked.findIndex((s) => s.lives < before.lives);
    expect(died).toBeGreaterThan(0);
    const frame = ticked.slice(0, died + 1);
    expect(tally(before, frame)).toEqual({ death: 1 });
    expect(tally(before, ticked.slice(0, 1))).toEqual({ hit: 1 });
  });

  it("the beep plays alongside the other sounds: a shot fired and a nest hit; a Mazerat killed and a nest destroyed play mazeratHit and nestExplosion (WP 24)", () => {
    const hit = oneTick(
      arena({
        nests: [...FAR_NESTS, nest(200, 200)],
        mazeratShots: [shot(200, 200)],
      }),
      FIRE_RIGHT,
    );
    expect(tally(hit.before, hit.ticked)).toEqual({ vermazerShot: 1, hit: 1 });
    const destroyed = oneTick(
      arena({
        nests: [...FAR_NESTS, nest(200, 200, 19)],
        mazerats: [mazerat(120, 110)],
        shots: [shot(200, 200), shot(120, 110)],
      }),
    );
    expect(tally(destroyed.before, destroyed.ticked)).toEqual({
      mazeratHit: 1,
      nestExplosion: 1,
    });
  });
});

// ===========================================================================================
// How the sounds are made.

interface Layer {
  /** The oscillator's wave, or "noise". */
  readonly source: "square" | "sine" | "sawtooth" | "triangle" | "noise";
  readonly f0: number;
  readonly f1: number;
  /** Its length, in seconds. */
  readonly length: number;
  readonly volume: number;
  /** A low-pass filter's frequency. */
  readonly lowpass?: number;
  /** A noise layer's band-pass Q. */
  readonly q?: number;
  /** When it starts after the sound, in seconds. */
  readonly delay?: number;
}

// Spec 3.2, the table of the four sounds.
const SOUNDS: Record<
  "vermazerShot" | "mazeratShot" | "mazeratHit" | "nestExplosion",
  Layer[]
> = {
  vermazerShot: [
    { source: "square", f0: 1400, f1: 500, length: 0.09, volume: 0.22 },
    { source: "sine", f0: 700, f1: 250, length: 0.09, volume: 0.2 },
  ],
  mazeratShot: [
    {
      source: "sawtooth",
      f0: 520,
      f1: 220,
      length: 0.13,
      volume: 0.22,
      lowpass: 1800,
    },
  ],
  mazeratHit: [
    { source: "triangle", f0: 1800, f1: 1200, length: 0.03, volume: 0.2 },
    {
      source: "noise",
      f0: 2500,
      f1: 600,
      q: 1.5,
      length: 0.14,
      volume: 0.6,
    },
    {
      source: "square",
      f0: 320,
      f1: 60,
      length: 0.16,
      volume: 0.2,
      delay: 0.02,
    },
  ],
  nestExplosion: [
    {
      source: "noise",
      f0: 1800,
      f1: 120,
      q: 0.9,
      length: 0.65,
      volume: 0.7,
    },
    { source: "sine", f0: 110, f1: 38, length: 0.6, volume: 0.35 },
    {
      source: "square",
      f0: 240,
      f1: 55,
      length: 0.38,
      volume: 0.12,
      lowpass: 1200,
      delay: 0.03,
    },
  ],
};

const NAMES = ["vermazerShot", "mazeratShot", "mazeratHit"] as const;

// Spec 3.2: the beeps kept from version 1.0. The nest-destroyed beep is gone (WP 24).
const BEEPS = {
  death: { hz: 160, length: 0.6 },
  hit: { hz: 440, length: 0.08 },
} as const;

const MASTER = 0.6;
const FLOOR_GAIN = 0.0001;
const ATTACK = 0.004;
const TAIL = 0.02;
const TIME = 1e-9;

// A seeded source of numbers from 0 to 1 (mulberry32), standing in for the page's own.
function uniform(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectClose(got: number, want: number, what: string): void {
  expect(
    Math.abs(got - want) <= 1e-6 * Math.abs(want),
    `${what}: ${got}, want ${want}`,
  ).toBe(true);
}

// The nodes from `source` along its connections to the context's destination. Every node on
// the way is connected to exactly one other.
function path(
  audio: RecordingAudioContext,
  source: RecordedSource,
): RecordedNode[] {
  const nodes: RecordedNode[] = [source];
  let node: RecordedNode = source;
  while (node !== audio.destination) {
    expect(
      node.outputs,
      `${node.kind} node should be connected to exactly one node`,
    ).toHaveLength(1);
    node = node.outputs[0] as RecordedNode;
    nodes.push(node);
    if (nodes.length > 10) throw new Error("No way to the destination");
  }
  return nodes;
}

// Plays `name` with `play` on `audio` and returns the sources started for it.
function played(
  audio: RecordingAudioContext,
  play: (name: string) => void,
  name: string,
): RecordedSource[] {
  const from = audio.sources.length;
  play(name);
  return audio.sources.slice(from).filter((s) => s.started !== undefined);
}

function makeSounds(
  audio: RecordingAudioContext,
  random: () => number,
): (name: string) => void {
  const play = sound.createSounds(audio.audio, random);
  return (name: string) => play(name as Parameters<typeof play>[0]);
}

function sourceOf(s: RecordedSource): Layer["source"] {
  if (s instanceof RecordedOscillator) return s.type as Layer["source"];
  if (s instanceof RecordedBufferSource) return "noise";
  throw new Error(`Unknown source ${s.kind}`);
}

// The sources of one sound, matched to its layers by their wave or noise.
function layersOf(
  name: keyof typeof SOUNDS,
  sources: readonly RecordedSource[],
): { layer: Layer; source: RecordedSource }[] {
  const layers = SOUNDS[name];
  expect(sources.map(sourceOf).sort()).toEqual(
    layers.map((l) => l.source).sort(),
  );
  return layers.map((layer) => ({
    layer,
    source: sources.find((s) => sourceOf(s) === layer.source) as RecordedSource,
  }));
}

// The pitch factor of a sound: its first layer's starting frequency over the table's.
function pitchOf(
  name: keyof typeof SOUNDS,
  sources: readonly RecordedSource[],
) {
  const [{ layer, source }] = layersOf(name, sources);
  const start = source.started ?? 0;
  const frequency =
    source instanceof RecordedOscillator
      ? source.frequency.at(start)
      : (filterOf(source)?.frequency.at(start) ?? NaN);
  return frequency / layer.f0;
}

function filterOf(source: RecordedSource): RecordedBiquad | undefined {
  let node: unknown = source;
  for (let i = 0; i < 10 && node !== undefined; i++) {
    if (node instanceof RecordedBiquad) return node;
    node = (node as RecordedNode).outputs[0];
  }
  return undefined;
}

// Checks each layer of `name`, played at several times with several sources of random numbers,
// against the 3.2 table: its source, filter, frequency ramp, gain envelope and stop time, the
// master gain, and one pitch factor for every frequency.
function expectLayers(name: keyof typeof SOUNDS): void {
  for (const [seed, now] of [
    [1, 0],
    [2, 2.5],
    [3, 7.125],
  ] as const) {
    const audio = new RecordingAudioContext();
    audio.advance(now);
    const play = makeSounds(audio, uniform(seed));
    const sources = played(audio, play, name);
    const r = pitchOf(name, sources);
    expect(r).toBeGreaterThanOrEqual(0.95);
    expect(r).toBeLessThanOrEqual(1.05);
    for (const { layer, source } of layersOf(name, sources)) {
      const what = `${name} ${layer.source} at ${now}`;
      const start = now + (layer.delay ?? 0);
      const end = start + layer.length;
      expect(
        Math.abs((source.started ?? NaN) - start),
        `${what}: start`,
      ).toBeLessThan(TIME);
      expect(
        Math.abs((source.stopped ?? NaN) - (end + TAIL)),
        `${what}: stop`,
      ).toBeLessThan(TIME);

      // The way to the output: the source, its filter if it has one, its own gain, then the
      // master gain.
      const nodes = path(audio, source);
      const between = nodes.slice(1, -2);
      const gains = between.filter((n) => n instanceof RecordedGain);
      const filters = between.filter((n) => n instanceof RecordedBiquad);
      expect(gains, `${what}: gains`).toHaveLength(1);
      expect(gains.length + filters.length, `${what}: nodes`).toBe(
        between.length,
      );
      const gain = gains[0].gain;
      const master = nodes.at(-2);
      expect(master, `${what}: master`).toBeInstanceOf(RecordedGain);
      expectClose(
        (master as RecordedGain).gain.at(start),
        MASTER,
        `${what}: master gain`,
      );
      expectClose(
        (master as RecordedGain).gain.at(end),
        MASTER,
        `${what}: master gain`,
      );

      const mid = (start + end) / 2;
      const geometric = (a: number, b: number) => Math.sqrt(a * b);
      if (layer.source === "noise") {
        // White noise as long as the layer, through a band-pass filter.
        expect(source).toBeInstanceOf(RecordedBufferSource);
        const buffer = (source as RecordedBufferSource).buffer;
        expect(buffer, `${what}: buffer`).not.toBeNull();
        if (buffer === null) return;
        expect(
          Math.abs(buffer.duration - layer.length),
          `${what}: buffer length`,
        ).toBeLessThanOrEqual(1.0001 / buffer.sampleRate);
        const data = [...buffer.getChannelData(0)];
        expect(data.every((v) => v >= -1 && v <= 1)).toBe(true);
        expect(Math.min(...data)).toBeLessThan(-0.5);
        expect(Math.max(...data)).toBeGreaterThan(0.5);
        const mean = data.reduce((a, b) => a + b, 0) / data.length;
        expect(Math.abs(mean)).toBeLessThan(0.1);
        expect(filters, `${what}: filters`).toHaveLength(1);
        const filter = filters[0];
        expect(filter.type).toBe("bandpass");
        expectClose(filter.Q.at(start), layer.q ?? NaN, `${what}: Q`);
        expectClose(filter.frequency.at(start), layer.f0 * r, `${what}: f0`);
        expectClose(filter.frequency.at(end), layer.f1 * r, `${what}: f1`);
        expectClose(
          filter.frequency.at(mid),
          geometric(layer.f0, layer.f1) * r,
          `${what}: exponential frequency ramp`,
        );
        // Its gain starts at the volume and decays exponentially to 0.0001 at the end.
        expectClose(gain.at(start), layer.volume, `${what}: gain at start`);
        expectClose(gain.at(end), FLOOR_GAIN, `${what}: gain at end`);
        expectClose(
          gain.at(mid),
          geometric(layer.volume, FLOOR_GAIN),
          `${what}: exponential decay`,
        );
        continue;
      }

      // A tone: an oscillator with the wave, its frequency ramping exponentially.
      expect(source).toBeInstanceOf(RecordedOscillator);
      const frequency = (source as RecordedOscillator).frequency;
      expectClose(frequency.at(start), layer.f0 * r, `${what}: f0`);
      expectClose(frequency.at(end), layer.f1 * r, `${what}: f1`);
      expectClose(
        frequency.at(mid),
        geometric(layer.f0, layer.f1) * r,
        `${what}: exponential frequency ramp`,
      );
      if (layer.lowpass === undefined) {
        expect(filters, `${what}: filters`).toHaveLength(0);
      } else {
        expect(filters, `${what}: filters`).toHaveLength(1);
        const filter = filters[0];
        expect(filter.type).toBe("lowpass");
        expectClose(
          filter.frequency.at(start),
          layer.lowpass * r,
          `${what}: low-pass`,
        );
        expectClose(
          filter.frequency.at(end),
          layer.lowpass * r,
          `${what}: low-pass`,
        );
      }
      // Its gain: 0.0001, up exponentially to the volume in 4 ms, then down exponentially to
      // 0.0001 at the layer's end.
      const peak = start + ATTACK;
      expectClose(gain.at(start), FLOOR_GAIN, `${what}: gain at start`);
      expectClose(
        gain.at(start + ATTACK / 2),
        geometric(FLOOR_GAIN, layer.volume),
        `${what}: exponential attack`,
      );
      expectClose(gain.at(peak), layer.volume, `${what}: gain after 4 ms`);
      expectClose(
        gain.at((peak + end) / 2),
        geometric(layer.volume, FLOOR_GAIN),
        `${what}: exponential decay`,
      );
      expectClose(gain.at(end), FLOOR_GAIN, `${what}: gain at end`);
    }
  }
}

describe("3.2 Sound: how the three sounds are made", () => {
  for (const name of NAMES) {
    it(`${name}: each layer's source, filter, frequency ramp, gain envelope and stop time, as in the 3.2 table`, () => {
      expectLayers(name);
    });
  }

  it("the three sounds go through one master gain of 0.6, connected to the output", () => {
    const audio = new RecordingAudioContext();
    const play = makeSounds(audio, uniform(9));
    const masters = new Set<RecordedNode>();
    for (const name of [...NAMES, ...NAMES]) {
      for (const source of played(audio, play, name)) {
        const nodes = path(audio, source);
        masters.add(nodes[nodes.length - 2]);
      }
      audio.advance(audio.currentTime + 1);
    }
    expect(masters.size).toBe(1);
    const [master] = [...masters];
    expect(master).toBeInstanceOf(RecordedGain);
    expectClose(
      (master as RecordedGain).gain.at(audio.currentTime),
      MASTER,
      "master gain",
    );
    expect(master.outputs).toEqual([audio.destination]);
  });

  it("one pitch factor for every frequency in a sound, filters included, and its own for each sound played", () => {
    // The layer test above checks every frequency against the first layer's factor; here each
    // play gets the lowest or the highest factor in turn.
    for (const name of NAMES) {
      const audio = new RecordingAudioContext();
      let value = 0;
      const play = makeSounds(audio, () => value);
      const low = pitchOf(name, played(audio, play, name));
      audio.advance(1);
      value = 0.999999;
      const high = pitchOf(name, played(audio, play, name));
      expect(Math.min(low, high), name).toBeLessThan(0.9501);
      expect(Math.max(low, high), name).toBeGreaterThan(1.0499);
    }
  });
});

describe("3.2 Sound: the pitch factor stays from 0.95 to 1.05", () => {
  it("is 0.95 + 0.1 u for the number u the random source gives, at both ends of the source and in between, for each sound", () => {
    for (const name of NAMES) {
      for (const value of [0, 1e-12, 0.25, 0.5, 0.75, 0.999999, 1 - 2 ** -53]) {
        const audio = new RecordingAudioContext();
        const r = pitchOf(
          name,
          played(
            audio,
            makeSounds(audio, () => value),
            name,
          ),
        );
        expect(r, `${name} with ${value}`).toBeGreaterThanOrEqual(0.95);
        expect(r, `${name} with ${value}`).toBeLessThanOrEqual(1.05);
        expect(
          Math.abs(r - (0.95 + 0.1 * value)),
          `${name} with ${value}`,
        ).toBeLessThan(1e-9);
      }
    }
  });

  it("over many plays from a uniform source, every factor is in range and they spread over it", () => {
    const audio = new RecordingAudioContext();
    const play = makeSounds(audio, uniform(23));
    const factors: number[] = [];
    for (let i = 0; i < 300; i++) {
      const name = NAMES[i % NAMES.length];
      factors.push(pitchOf(name, played(audio, play, name)));
      audio.advance(audio.currentTime + 1);
    }
    expect(factors.every((r) => r >= 0.95 && r <= 1.05)).toBe(true);
    expect(Math.min(...factors)).toBeLessThan(0.96);
    expect(Math.max(...factors)).toBeGreaterThan(1.04);
  });
});

describe("3.2 Sound: at most 4 mazeratShot and 6 mazeratHit sounds play at once", () => {
  const plays = (sources: readonly RecordedSource[]) => sources.length > 0;

  it("a 5th mazeratShot is skipped while the others play, and vermazerShot and mazeratHit still play", () => {
    const audio = new RecordingAudioContext();
    audio.advance(1);
    const play = makeSounds(audio, uniform(5));
    const results = [1, 2, 3, 4, 5].map(() =>
      plays(played(audio, play, "mazeratShot")),
    );
    expect(results).toEqual([true, true, true, true, false]);
    expect(plays(played(audio, play, "vermazerShot"))).toBe(true);
    expect(plays(played(audio, play, "mazeratHit"))).toBe(true);
    expect(plays(played(audio, play, "mazeratShot"))).toBe(false);
  });

  it("a 7th mazeratHit is skipped while the others play, and vermazerShot and mazeratShot still play", () => {
    const audio = new RecordingAudioContext();
    audio.advance(1);
    const play = makeSounds(audio, uniform(6));
    const results = [1, 2, 3, 4, 5, 6, 7].map(() =>
      plays(played(audio, play, "mazeratHit")),
    );
    expect(results).toEqual([true, true, true, true, true, true, false]);
    expect(plays(played(audio, play, "vermazerShot"))).toBe(true);
    expect(plays(played(audio, play, "mazeratShot"))).toBe(true);
    expect(plays(played(audio, play, "mazeratHit"))).toBe(false);
  });

  it("a mazeratShot plays again once others have stopped, 150 ms after they started", () => {
    const audio = new RecordingAudioContext();
    audio.advance(1);
    const play = makeSounds(audio, uniform(7));
    expect(plays(played(audio, play, "mazeratShot"))).toBe(true);
    expect(plays(played(audio, play, "mazeratShot"))).toBe(true);
    audio.advance(1.1);
    expect(plays(played(audio, play, "mazeratShot"))).toBe(true);
    expect(plays(played(audio, play, "mazeratShot"))).toBe(true);
    expect(plays(played(audio, play, "mazeratShot"))).toBe(false);
    // The first two are still playing until their source stops at 1.15.
    audio.advance(1.149);
    expect(plays(played(audio, play, "mazeratShot"))).toBe(false);
    // Then two may play again, but not a third: the last two play until 1.25.
    audio.advance(1.151);
    expect(plays(played(audio, play, "mazeratShot"))).toBe(true);
    expect(plays(played(audio, play, "mazeratShot"))).toBe(true);
    expect(plays(played(audio, play, "mazeratShot"))).toBe(false);
  });

  it("a mazeratHit is playing until its last source stops, 200 ms after it started", () => {
    const audio = new RecordingAudioContext();
    audio.advance(1);
    const play = makeSounds(audio, uniform(8));
    for (let i = 0; i < 6; i++) {
      expect(plays(played(audio, play, "mazeratHit"))).toBe(true);
    }
    // At 1.19 the first two layers have stopped, the third not yet.
    audio.advance(1.19);
    expect(plays(played(audio, play, "mazeratHit"))).toBe(false);
    audio.advance(1.201);
    for (let i = 0; i < 6; i++) {
      expect(plays(played(audio, play, "mazeratHit"))).toBe(true);
    }
    expect(plays(played(audio, play, "mazeratHit"))).toBe(false);
  });

  it("vermazerShot and the beeps have no limit", () => {
    const audio = new RecordingAudioContext();
    audio.advance(1);
    const play = makeSounds(audio, uniform(10));
    for (const name of ["vermazerShot", "death", "hit"]) {
      for (let i = 0; i < 10; i++) {
        expect(plays(played(audio, play, name)), `${name} ${i + 1}`).toBe(true);
      }
    }
  });
});

describe("3.2 Sound: the beeps kept from version 1.0", () => {
  for (const [name, { hz, length }] of Object.entries(BEEPS)) {
    it(`${name}: a square wave from ${hz} Hz falling to half over ${length * 1000} ms, its gain from 0.1 to 0.001, straight to the output, with no pitch factor`, () => {
      for (const value of [0, 0.999999]) {
        const audio = new RecordingAudioContext();
        audio.advance(3.5);
        const play = makeSounds(audio, () => value);
        const sources = played(audio, play, name);
        expect(sources).toHaveLength(1);
        const [tone] = sources;
        expect(tone).toBeInstanceOf(RecordedOscillator);
        const osc = tone as RecordedOscillator;
        const start = 3.5;
        const end = start + length;
        expect(osc.type).toBe("square");
        expect(Math.abs((osc.started ?? NaN) - start)).toBeLessThan(TIME);
        expect(osc.stopped).toBeDefined();
        expect(osc.stopped ?? 0).toBeGreaterThanOrEqual(end - TIME);
        expectClose(osc.frequency.at(start), hz, `${name}: start`);
        expectClose(osc.frequency.at(end), hz / 2, `${name}: end`);
        expectClose(
          osc.frequency.at((start + end) / 2),
          hz / Math.SQRT2,
          `${name}: exponential fall`,
        );
        // Straight to the output: through its own gain only, not the master gain.
        const nodes = path(audio, osc);
        expect(nodes).toHaveLength(3);
        const gain = (nodes[1] as RecordedGain).gain;
        expect(nodes[1]).toBeInstanceOf(RecordedGain);
        expectClose(gain.at(start), 0.1, `${name}: gain at start`);
        expectClose(gain.at(end), 0.001, `${name}: gain at end`);
        expectClose(
          gain.at((start + end) / 2),
          0.01,
          `${name}: exponential gain`,
        );
      }
    });
  }
});

// ===========================================================================================
// WP 24: nestExplosion.

describe("3.2 Sound: nestExplosion once for each nest destroyed, wherever it is", () => {
  it("one for a nest destroyed by the Vermazer's shot in the view", () => {
    const { before, ticked } = oneTick(
      arena({
        nests: [...FAR_NESTS, nest(120, 110, 19)],
        shots: [shot(120, 110)],
      }),
    );
    expect(ticked[0].nests).toHaveLength(2);
    expect(tally(before, ticked)).toEqual({ nestExplosion: 1 });
  });

  it("one for a nest destroyed outside the view, by either kind of shot", () => {
    for (const kind of ["shots", "mazeratShots"] as const) {
      const { before, ticked } = oneTick(
        arena({
          nests: [...FAR_NESTS, nest(200, 200, 19)],
          [kind]: [shot(200, 200)],
        }),
      );
      expect(ticked[0].nests, kind).toHaveLength(2);
      expect(tally(before, ticked), kind).toEqual({ nestExplosion: 1 });
    }
  });

  it("one for a nest destroyed across a maze edge, far from the view", () => {
    // Its cells are columns 318 to 1 and rows 318 to 1.
    const { before, ticked } = oneTick(
      arena({
        nests: [...FAR_NESTS, nest(318, 318, 19)],
        shots: [shot(0, 0)],
      }),
    );
    expect(ticked[0].nests).toHaveLength(2);
    expect(tally(before, ticked)).toEqual({ nestExplosion: 1 });
  });

  it("two for two nests destroyed on the same tick, one in the view and one outside it", () => {
    const { before, ticked } = oneTick(
      arena({
        nests: [...FAR_NESTS, nest(120, 110, 19), nest(200, 200, 19)],
        shots: [shot(120, 110), shot(200, 200)],
      }),
    );
    expect(ticked[0].nests).toHaveLength(2);
    expect(tally(before, ticked)).toEqual({ nestExplosion: 2 });
  });

  it("nests destroyed on different ticks of a frame each play once, and in each frame of their own", () => {
    // One nest is destroyed on the first tick; the other by a shot that reaches it on a later
    // step.
    const before = arena({
      nests: [...FAR_NESTS, nest(200, 200, 19), nest(120, 110, 19)],
      shots: [shot(200, 200), shot(117, 110, RIGHT)],
    });
    const ticked = run(before, 3);
    expect(ticked[0].nests).toHaveLength(3);
    expect(ticked[2].nests).toHaveLength(2);
    expect(tally(before, ticked)).toEqual({ nestExplosion: 2 });
    expect(tally(before, ticked.slice(0, 1))).toEqual({ nestExplosion: 1 });
    expect(tally(ticked[0], ticked.slice(1))).toEqual({ nestExplosion: 1 });
    // A nest destroyed in an earlier frame plays nothing more.
    expect(tally(ticked[2], run(ticked[2], 3))).toEqual({});
  });

  it("one for the last nest, destroyed on the tick that clears the level", () => {
    const { before, ticked } = oneTick(
      arena({ nests: [nest(120, 110, 19)], shots: [shot(120, 110)] }),
    );
    expect(ticked[0].cleared).toBe(true);
    expect(tally(before, ticked)).toEqual({ nestExplosion: 1 });
  });

  it("none for a nest that only took hits: the hit beep plays instead", () => {
    for (const hits of [0, 18]) {
      const { before, ticked } = oneTick(
        arena({
          nests: [...FAR_NESTS, nest(200, 200, hits)],
          shots: [shot(200, 200)],
        }),
      );
      expect(ticked[0].nests[2].hits, `${hits} hits before`).toBe(hits + 1);
      expect(tally(before, ticked), `${hits} hits before`).toEqual({ hit: 1 });
    }
  });

  it("no hit beep in a frame in which a nest was destroyed, also when another nest was hit on an earlier tick of it", () => {
    // A nest is hit on the first tick; another is destroyed by a shot that reaches it later.
    const before = arena({
      nests: [...FAR_NESTS, nest(200, 200), nest(120, 110, 19)],
      shots: [shot(200, 200), shot(117, 110, RIGHT)],
    });
    const ticked = run(before, 3);
    expect(ticked[0].nests[2].hits).toBe(1);
    expect(ticked[2].nests).toHaveLength(3);
    expect(tally(before, ticked)).toEqual({ nestExplosion: 1 });
    expect(tally(before, ticked.slice(0, 1))).toEqual({ hit: 1 });
  });

  it("the death beep and nestExplosion both play when the Vermazer dies on the tick a nest is destroyed, and no hit beep", () => {
    const { before, ticked } = oneTick(
      arena({
        nests: [...FAR_NESTS, nest(200, 200, 19)],
        mazeratShots: [shot(101, 101), shot(200, 200)],
      }),
    );
    expect(ticked[0].lives).toBe(before.lives - 1);
    expect(ticked[0].nests).toHaveLength(2);
    expect(tally(before, ticked)).toEqual({ death: 1, nestExplosion: 1 });
  });

  it("never the nest-destroyed beep", () => {
    const frames = [
      oneTick(
        arena({
          nests: [...FAR_NESTS, nest(200, 200, 19)],
          shots: [shot(200, 200)],
        }),
      ),
      oneTick(arena({ nests: [nest(120, 110, 19)], shots: [shot(120, 110)] })),
    ];
    for (const { before, ticked } of frames) {
      const names: string[] = sound.soundsFor(before, ticked, 0);
      expect(names).toContain("nestExplosion");
      expect(names).not.toContain("nestDestroyed");
    }
  });
});

describe("3.2 Sound: how nestExplosion is made", () => {
  it("nestExplosion: each layer's source, filter, frequency ramp, gain envelope and stop time, as in the 3.2 table", () => {
    expectLayers("nestExplosion");
  });

  it("goes through the same master gain of 0.6 as the other three sounds", () => {
    const audio = new RecordingAudioContext();
    const play = makeSounds(audio, uniform(19));
    const masters = new Set<RecordedNode>();
    for (const name of [...NAMES, "nestExplosion", "nestExplosion"]) {
      for (const source of played(audio, play, name)) {
        const nodes = path(audio, source);
        masters.add(nodes[nodes.length - 2]);
      }
      audio.advance(audio.currentTime + 1);
    }
    expect(masters.size).toBe(1);
    const [master] = [...masters];
    expect(master).toBeInstanceOf(RecordedGain);
    expectClose(
      (master as RecordedGain).gain.at(audio.currentTime),
      MASTER,
      "master gain",
    );
    expect(master.outputs).toEqual([audio.destination]);
  });

  it("has one pitch factor, 0.95 + 0.1 u for the number u the random source gives, for every frequency, filters included", () => {
    // The layer test above checks every frequency against the first layer's factor.
    for (const value of [0, 0.25, 0.5, 0.999999]) {
      const audio = new RecordingAudioContext();
      const sources = played(
        audio,
        makeSounds(audio, () => value),
        "nestExplosion",
      );
      const r = pitchOf("nestExplosion", sources);
      expect(Math.abs(r - (0.95 + 0.1 * value)), `with ${value}`).toBeLessThan(
        1e-9,
      );
      // The sine and the square tone, and the square's low-pass, carry the same factor.
      for (const { layer, source } of layersOf("nestExplosion", sources)) {
        const start = source.started ?? NaN;
        if (source instanceof RecordedOscillator) {
          expectClose(
            source.frequency.at(start),
            layer.f0 * r,
            `${layer.source} with ${value}`,
          );
        }
        if (layer.lowpass !== undefined) {
          expectClose(
            filterOf(source)?.frequency.at(start) ?? NaN,
            layer.lowpass * r,
            `low-pass with ${value}`,
          );
        }
      }
    }
  });

  it("over many plays from a uniform source, every factor is from 0.95 to 1.05 and they spread over it", () => {
    const audio = new RecordingAudioContext();
    const play = makeSounds(audio, uniform(29));
    const factors: number[] = [];
    for (let i = 0; i < 100; i++) {
      factors.push(
        pitchOf("nestExplosion", played(audio, play, "nestExplosion")),
      );
      audio.advance(audio.currentTime + 1);
    }
    expect(factors.every((r) => r >= 0.95 && r <= 1.05)).toBe(true);
    expect(Math.min(...factors)).toBeLessThan(0.96);
    expect(Math.max(...factors)).toBeGreaterThan(1.04);
  });
});

describe("3.2 Sound: at most 2 nestExplosion sounds play at once", () => {
  const plays = (sources: readonly RecordedSource[]) => sources.length > 0;

  it("a 3rd nestExplosion is skipped while two play, and the other sounds still play", () => {
    const audio = new RecordingAudioContext();
    audio.advance(1);
    const play = makeSounds(audio, uniform(31));
    const results = [1, 2, 3].map(() =>
      plays(played(audio, play, "nestExplosion")),
    );
    expect(results).toEqual([true, true, false]);
    for (const name of [...NAMES, "death", "hit"]) {
      expect(plays(played(audio, play, name)), name).toBe(true);
    }
    expect(plays(played(audio, play, "nestExplosion"))).toBe(false);
  });

  it("its limit is its own: two play while 4 mazeratShot and 6 mazeratHit sounds play", () => {
    const audio = new RecordingAudioContext();
    audio.advance(1);
    const play = makeSounds(audio, uniform(37));
    for (let i = 0; i < 4; i++) played(audio, play, "mazeratShot");
    for (let i = 0; i < 6; i++) played(audio, play, "mazeratHit");
    expect(plays(played(audio, play, "nestExplosion"))).toBe(true);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(true);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(false);
  });

  it("a nestExplosion is playing until its last source, the noise, stops 670 ms after it started", () => {
    const audio = new RecordingAudioContext();
    audio.advance(1);
    const play = makeSounds(audio, uniform(41));
    expect(plays(played(audio, play, "nestExplosion"))).toBe(true);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(true);
    // At 1.669 the tones have stopped (the square at 1.43, the sine at 1.62), the noise not yet.
    audio.advance(1.669);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(false);
    // From 1.67 two may play again, but not a third.
    audio.advance(1.671);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(true);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(true);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(false);
  });

  it("when one of two stops, one more may play, and while the other plays not two", () => {
    const audio = new RecordingAudioContext();
    audio.advance(1);
    const play = makeSounds(audio, uniform(43));
    expect(plays(played(audio, play, "nestExplosion"))).toBe(true);
    audio.advance(1.5);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(true);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(false);
    // The first stops at 1.67; the second plays until 2.17.
    audio.advance(1.68);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(true);
    expect(plays(played(audio, play, "nestExplosion"))).toBe(false);
  });
});
