import { describe, expect, it } from "vitest";
import { createGrid, type Point } from "../../src/core/grid";
import { createRng, nextFloat, type Rng } from "../../src/core/rng";
import { levelBonus } from "../../src/core/score";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";
// A namespace import, so that a missing export fails these tests one by one.
import * as campaign from "../../src/core/campaign";

// Spec 2.6, 2.7, 2.11, 4.3 and 9.1 WP 26: the campaign's pure functions in `core/`.
//
// - `levelSkill(n)` in `src/core/campaign.ts`: level n's skill level, for n = 1 to 78: the
//   letter ⌊(n − 1) / 3⌋ places after A and the digit 1, 5 or 9 for (n − 1) mod 3 = 0, 1 or 2,
//   so A1, A5, A9, B1, …, Z9.
// - `createGame(seed, skill, score)` in `src/core/state.ts`: a level's new game, from its seed,
//   its skill level and the campaign score, which its score starts at. Apart from the score it
//   is the game `createGame(seed, skill)` gives (4.3: a game is described by its seed and its
//   options, in a campaign the score it starts with included), so it has its digit's lives
//   and counts its ticks from 1. `createGame(seed, skill)` still starts at score 0.
// - `levelStats(start, end)` in `src/core/campaign.ts`: the level statistics of one level's
//   game, `start` being the game as it started (as the page started it, so with `?won=1` its
//   nests already removed) and `end` the game after its last tick:
//   `{ enemiesKilled, nestsDestroyed, seconds, shotsFired, points }`:
//   - enemiesKilled: the Mazerats and ghosts killed by any shot, a Mazerat that leaves a ghost
//     included; a ghost that bursts is not counted;
//   - nestsDestroyed: the nests the game started with minus those standing at the end;
//   - seconds: ⌊T/60⌋, T the ticks the game ran (2.7);
//   - shotsFired: the Vermazer's shots fired;
//   - points: the score the game ended with minus the score it started with.
//
// The games here are built as in the WP 12 and 15 tests: an open field with only what a test
// names, the Mazerats copies of one that has just appeared, the ghosts copies of one that has
// just appeared from a Mazerat hit on its spear half, the nests copies of a new game's nest whose
// wait for the next spawn never runs out. Nothing has been stepped, so the first `step` is the
// level's tick 1.

type Axis = InputState["moveX"];
type Dir = readonly [dx: Axis, dy: Axis];
type Mazerat = GameState["mazerats"][number];
type Ghost = GameState["ghosts"][number];
type Shot = GameState["shots"][number];

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
// Spec 2.6, the digit table: lives for digits 1 to 9.
const LIVES = [5, 5, 5, 5, 5, 4, 4, 3, 2];
const SECOND = 60; // ticks in a second (4.3)
const PATIENCE = 10 * 60 * SECOND; // the longest a test waits for a spawn
const NEVER = Number.MAX_SAFE_INTEGER; // a nest's wait that never runs out
const HITS = 20; // the 20th hit destroys a nest (2.3)

const RIGHT: Dir = [1, 0];
const LEFT: Dir = [-1, 0];
const DOWN: Dir = [0, 1];

function hold(input: Partial<InputState>): InputState {
  return { ...NO_INPUT, ...input };
}

function run(state: GameState, ticks: number, input = NO_INPUT): GameState {
  let current = state;
  for (let t = 0; t < ticks; t++) current = step(current, input);
  return current;
}

// --- The PRNG ------------------------------------------------------------------------------

function values(rng: Rng, n: number): number[] {
  const result: number[] = [];
  let r = rng;
  for (let i = 0; i < n; i++) {
    let v: number;
    [v, r] = nextFloat(r);
    result.push(v);
  }
  return result;
}

const found = new Map<string, Rng>();

// A PRNG whose next values lie in the given ranges [from, to), one range per draw.
function rngIn(...ranges: (readonly [number, number])[]): Rng {
  const key = JSON.stringify(ranges);
  const known = found.get(key);
  if (known !== undefined) return known;
  for (let seed = 0; seed < 20_000_000; seed++) {
    const rng = createRng(seed);
    const v = values(rng, ranges.length);
    if (ranges.every(([from, to], i) => v[i] >= from && v[i] < to)) {
      found.set(key, rng);
      return rng;
    }
  }
  throw new Error(`No PRNG state for ${key}`);
}

// --- Games ---------------------------------------------------------------------------------

// An open field, wrapping at its edges.
const field = createGrid(320, 320, () => "open");
// Where Mazerats and ghosts are put, in the middle of the field.
const G = { x: 150, y: 150 };
// The Vermazer, far from everything near G.
const FAR = { x: 20, y: 20 };
// Nests, far from G and from the Vermazer.
const NEST_A = { x: 250, y: 250 };
const NEST_B = { x: 250, y: 60 };
const NEST_C = { x: 60, y: 250 };

let mazeratTemplate: Mazerat | undefined;

// A Mazerat that has just appeared, spawned by a lone nest in an open room.
function newMazerat(): Mazerat {
  if (mazeratTemplate !== undefined) return mazeratTemplate;
  const room = createGrid(64, 48, ({ x, y }) =>
    x === 0 || y === 0 ? "wall" : "open",
  );
  const game = createGame(1, "A9");
  let state: GameState = {
    ...game,
    maze: room,
    vermazer: { ...game.vermazer, x: 4, y: 4 },
    nests: [{ ...game.nests[0], x: 40, y: 30, hits: 0 }],
    mazerats: [],
    shots: [],
    mazeratShots: [],
  };
  for (let t = 0; t < PATIENCE && state.mazerats.length === 0; t++) {
    state = step({ ...state, cleared: false }, NO_INPUT);
  }
  if (state.mazerats.length === 0) throw new Error("No Mazerat appeared");
  mazeratTemplate = state.mazerats[0];
  return mazeratTemplate;
}

// A Mazerat at `p` going d, that takes its first step on the next tick.
function mazerat(p: Point, d: Dir): Mazerat {
  return { ...newMazerat(), x: p.x, y: p.y, dx: d[0], dy: d[1], turn: 1 };
}

function shot(p: Point, [dx, dy]: Dir): Shot {
  return { x: p.x, y: p.y, dx, dy };
}

interface Setup {
  readonly skill?: string;
  readonly score?: number;
  readonly vermazer?: Point;
  readonly nests?: readonly (Point & { readonly hits?: number })[];
  readonly mazerats?: readonly Mazerat[];
  readonly ghosts?: readonly Ghost[];
  readonly shots?: readonly Shot[];
  readonly mazeratShots?: readonly Shot[];
  readonly rng?: Rng;
}

// A level's game at `skill` (A1 if not given), started at the campaign score `score` (0 if not
// given), in the open field with only what the setup names.
function arena(setup: Setup): GameState {
  const game = campaignGame(1, setup.skill ?? "A1", setup.score ?? 0);
  return {
    ...game,
    maze: field,
    vermazer: { ...game.vermazer, ...(setup.vermazer ?? FAR) },
    nests: (setup.nests ?? []).map((h) => ({
      ...game.nests[0],
      x: h.x,
      y: h.y,
      hits: h.hits ?? 0,
      wait: NEVER,
    })),
    mazerats: setup.mazerats ?? [],
    ghosts: setup.ghosts ?? [],
    shots: setup.shots ?? [],
    mazeratShots: setup.mazeratShots ?? [],
    rng: setup.rng ?? game.rng,
  };
}

// Spec 2.11: a level's new game. Called through a function typed this way, so that the tests
// compile and fail one by one while `createGame` takes no campaign score.
function campaignGame(seed: number, skill: string, score: number): GameState {
  return (
    createGame as (seed: number, skill: string, score: number) => GameState
  )(seed, skill, score);
}

let ghostTemplate: Ghost | undefined;

// A ghost that has just appeared from a Mazerat at G going right, hit on its spear half (its
// right half) by a Vermazer's shot that already covers it, two ticks later: it steps on the
// next tick.
function ghost(p: Point, d: Dir): Ghost {
  if (ghostTemplate === undefined) {
    let state = step(
      arena({
        skill: "D1",
        nests: [NEST_A],
        mazerats: [mazerat(G, RIGHT)],
        shots: [shot({ x: G.x + 2, y: G.y }, DOWN)],
      }),
      NO_INPUT,
    );
    if (state.ghosts.length !== 1) {
      throw new Error("No ghost appeared from a hit on a Mazerat's spear half");
    }
    state = run(state, 2);
    ghostTemplate = state.ghosts[0];
  }
  return {
    ...ghostTemplate,
    x: p.x,
    y: p.y,
    dx: d[0],
    dy: d[1],
    turn: 1,
    straight: false,
  };
}

// ===========================================================================================

describe("2.11 Campaign: level n's skill level", () => {
  // Written out, not worked out by the 2.11 formula.
  // prettier-ignore
  const ORDER = [
    "A1", "A5", "A9", "B1", "B5", "B9", "C1", "C5", "C9", "D1", "D5", "D9",
    "E1", "E5", "E9", "F1", "F5", "F9", "G1", "G5", "G9", "H1", "H5", "H9",
    "I1", "I5", "I9", "J1", "J5", "J9", "K1", "K5", "K9", "L1", "L5", "L9",
    "M1", "M5", "M9", "N1", "N5", "N9", "O1", "O5", "O9", "P1", "P5", "P9",
    "Q1", "Q5", "Q9", "R1", "R5", "R9", "S1", "S5", "S9", "T1", "T5", "T9",
    "U1", "U5", "U9", "V1", "V5", "V9", "W1", "W5", "W9", "X1", "X5", "X9",
    "Y1", "Y5", "Y9", "Z1", "Z5", "Z9",
  ];

  it("is A1, A5, A9, B1 … Z9 for levels 1 to 78, in this order", () => {
    expect(ORDER).toHaveLength(78);
    const skills = ORDER.map((_, i) => campaign.levelSkill(i + 1));
    expect(skills).toEqual(ORDER);
  });

  it.each([
    [1, "A1"],
    [2, "A5"],
    [3, "A9"],
    [4, "B1"],
    [8, "C5"], // the HUD example of 3, "C5 8/78"
    [39, "M9"],
    [40, "N1"],
    [76, "Z1"],
    [77, "Z5"],
    [78, "Z9"],
  ])("level %d is %s", (n, skill) => {
    expect(campaign.levelSkill(n)).toBe(skill);
  });

  it("each letter A to Z comes with the digits 1, 5 and 9, letter by letter, and no skill level twice", () => {
    const skills = Array.from({ length: 78 }, (_, i) =>
      campaign.levelSkill(i + 1),
    );
    expect(new Set(skills).size).toBe(78);
    LETTERS.forEach((letter, i) => {
      expect(skills.slice(3 * i, 3 * i + 3)).toEqual([
        `${letter}1`,
        `${letter}5`,
        `${letter}9`,
      ]);
    });
  });
});

describe("2.11 Campaign: a level's new game", () => {
  it.each([
    ["A1", 0],
    ["A5", 2000],
    ["B9", 12_345],
    ["M5", 777],
    ["Z9", 98_765],
  ])(
    "at %s from the campaign score %d starts with that score, and is otherwise the game of its seed and skill level",
    (skill, score) => {
      const seed = 4242;
      const level = campaignGame(seed, skill, score);
      const single = createGame(seed, skill);
      expect(level.score).toBe(score);
      expect(level.skill).toBe(skill);
      expect(level.maze).toEqual(single.maze);
      expect(level.nests).toEqual(single.nests);
      expect(level.vermazer).toEqual(single.vermazer);
      expect(level.rng).toEqual(single.rng);
      expect(level.lives).toBe(single.lives);
      expect({ ...level, score: 0 }).toEqual(single);
    },
  );

  it("a game started without a campaign score still starts at 0", () => {
    expect(createGame(4242, "C3").score).toBe(0);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => [d, LIVES[d - 1]] as const))(
    "with the digit %d it starts with %d lives, whatever the campaign score",
    (digit, lives) => {
      for (const letter of ["A", "K", "Z"]) {
        for (const score of [0, 1, 4321, 250_000]) {
          const game = campaignGame(7, `${letter}${digit}`, score);
          expect(game.lives, `${letter}${digit} from ${score}`).toBe(lives);
          expect(game.score).toBe(score);
        }
      }
    },
  );

  it("starts with its digit's lives whatever was left at the end of the level before", () => {
    // Level 3, A9 (2 lives), from a campaign score of 4,000, played with a fire key held until
    // the Vermazer has lost a life, in the first seed in which that happens within two minutes.
    let a9: GameState | undefined;
    for (let seed = 1; seed <= 50 && a9 === undefined; seed++) {
      let state = campaignGame(seed, "A9", 4000);
      for (
        let t = 0;
        t < 2 * 60 * SECOND && state.lives === LIVES[8] && !state.cleared;
        t++
      ) {
        state = step(state, hold({ fireX: -1 }));
      }
      if (state.lives < LIVES[8]) a9 = state;
    }
    if (a9 === undefined) throw new Error("No life lost at A9");
    expect(a9.lives).toBe(1);
    // Level 4, B1, from the score A9's game reached: 5 lives, not the one left.
    const b1 = campaignGame(4, "B1", a9.score);
    expect(b1.lives).toBe(5);
    expect(b1.score).toBe(a9.score);
    // Level 6, B9: 2 lives, not the 5 B1 started with.
    const b9 = campaignGame(5, "B9", b1.score);
    expect(b9.lives).toBe(2);
  });

  it.each([
    ["A1", 0, 2000],
    ["A5", 2000, 2000],
    ["A9", 4000, 1700],
    ["F6", 10_000, 1900],
    ["Z8", 55_555, 1800],
    ["Z9", 123_456, 1700],
  ])(
    "at %s from %d, cleared on its first tick (as with ?won=1), adds the level's own bonus %d to the campaign score",
    (skill, score, bonus) => {
      const start = { ...campaignGame(9, skill, score), nests: [] };
      const end = step(start, NO_INPUT);
      expect(end.cleared).toBe(true);
      expect(end.score).toBe(score + bonus);
      // The bonus uses this level's lives and its tick 1.
      expect(end.score - score).toBe(
        levelBonus(LIVES[Number(skill[1]) - 1], 1),
      );
    },
  );

  it("its level bonus uses its own lives at the end and its own ticks, counted from its first tick", () => {
    // Level 2, A5, from a campaign score of 3,000, played with no key held for 700 ticks, and
    // then cleared on its 701st: the bonus is for its lives then and T = 701.
    let state = campaignGame(11, "A5", 3000);
    state = run(state, 700);
    expect(state.cleared || state.gameOver, "guard: still playing").toBe(false);
    const before = state.score;
    expect(before).toBeGreaterThanOrEqual(3000);
    const last = {
      ...state,
      nests: [],
      mazerats: [],
      ghosts: [],
      motion: { ...state.motion, mazerats: [], ghosts: [] },
    };
    const end = step(last, NO_INPUT);
    expect(end.cleared).toBe(true);
    expect(end.score).toBe(before + levelBonus(end.lives, 701));
  });

  it("is played by every rule for its skill level: the same seed, keys and score give the same game, apart from the score", () => {
    const keys = hold({ fireX: 1, moveY: 1 });
    let level = campaignGame(21, "D5", 5000);
    let single = createGame(21, "D5");
    for (let t = 0; t < 1200; t++) {
      level = step(level, keys);
      single = step(single, keys);
    }
    expect(level.score - 5000).toBe(single.score);
    expect({ ...level, score: single.score }).toEqual(single);
  });
});

// --- Level statistics -------------------------------------------------------------------------

describe("2.11 Campaign: level statistics, enemies killed", () => {
  it("a new game has killed none, and has all statistics at 0", () => {
    const game = campaignGame(5, "C5", 900);
    expect(campaign.levelStats(game, game)).toEqual({
      enemiesKilled: 0,
      nestsDestroyed: 0,
      seconds: 0,
      shotsFired: 0,
      points: 0,
    });
  });

  it("counts a Mazerat killed by a Vermazer's shot", () => {
    const start = arena({
      nests: [NEST_A],
      mazerats: [mazerat(G, RIGHT)],
      shots: [shot(G, DOWN)],
    });
    const end = step(start, NO_INPUT);
    expect(end.mazerats).toEqual([]);
    expect(campaign.levelStats(start, end).enemiesKilled).toBe(1);
  });

  it("counts a Mazerat killed by a Mazerat's shot, which scores nothing", () => {
    const start = arena({
      nests: [NEST_A],
      mazerats: [mazerat(G, RIGHT)],
      mazeratShots: [shot(G, DOWN)],
    });
    const end = step(start, NO_INPUT);
    expect(end.mazerats).toEqual([]);
    const stats = campaign.levelStats(start, end);
    expect(stats.enemiesKilled).toBe(1);
    expect(stats.points).toBe(0);
  });

  it("counts a ghost killed by a shot", () => {
    const start = arena({
      skill: "D1",
      nests: [NEST_A],
      ghosts: [ghost(G, LEFT)],
      shots: [shot(G, DOWN)],
    });
    const end = step(start, NO_INPUT);
    expect(end.ghosts).toEqual([]);
    expect(campaign.levelStats(start, end).enemiesKilled).toBe(1);
  });

  it("counts a Mazerat that leaves a ghost, hit on its spear half", () => {
    const start = arena({
      skill: "D1",
      nests: [NEST_A],
      mazerats: [mazerat(G, RIGHT)],
      // Going right, its spear half is its right half.
      shots: [shot({ x: G.x + 2, y: G.y }, DOWN)],
    });
    const end = step(start, NO_INPUT);
    expect(end.mazerats).toEqual([]);
    expect(end.ghosts, "guard: the Mazerat left a ghost").toHaveLength(1);
    expect(campaign.levelStats(start, end).enemiesKilled).toBe(1);
  });

  it("does not count a ghost that bursts", () => {
    // Spec 2.4 and 2.6 (as in the WP 15 tests): a ghost up-left of the Vermazer, whose step
    // toward it is blocked by it, bursts on a draw below F's chance of 1/64 and kills it.
    const chance = 1 / 64;
    const start = arena({
      skill: "F1",
      nests: [NEST_A],
      vermazer: { x: 100, y: 100 },
      ghosts: [ghost({ x: 98, y: 98 }, LEFT)],
      rng: rngIn([chance / 4, chance * 0.99], [0, 1]),
    });
    const end = step(start, NO_INPUT);
    expect(end.ghosts, "guard: the ghost burst").toEqual([]);
    expect(end.lives, "guard: the burst killed the Vermazer").toBe(
      start.lives - 1,
    );
    expect(campaign.levelStats(start, end).enemiesKilled).toBe(0);
  });

  it("counts every Mazerat and ghost killed, on one tick and over several", () => {
    const start = arena({
      skill: "D1",
      nests: [NEST_A],
      mazerats: [
        mazerat(G, RIGHT),
        mazerat({ x: G.x, y: G.y + 20 }, RIGHT),
        mazerat({ x: G.x, y: G.y + 40 }, RIGHT),
      ],
      ghosts: [ghost({ x: G.x + 40, y: G.y }, LEFT)],
      shots: [
        // The first Mazerat's face half: killed, no ghost.
        shot(G, DOWN),
        // The second's spear half: killed, leaving a ghost.
        shot({ x: G.x + 2, y: G.y + 20 }, DOWN),
        // The ghost.
        shot({ x: G.x + 40, y: G.y }, DOWN),
      ],
      // The third Mazerat, killed by a Mazerat's shot.
      mazeratShots: [shot({ x: G.x, y: G.y + 40 }, DOWN)],
    });
    const first = step(start, NO_INPUT);
    expect(first.mazerats).toEqual([]);
    expect(first.ghosts, "guard: one ghost left").toHaveLength(1);
    expect(campaign.levelStats(start, first).enemiesKilled).toBe(4);
    // On a later tick, the new ghost is shot too.
    const g = first.ghosts[0];
    const later = step(
      { ...first, shots: [...first.shots, shot(g, DOWN)] },
      NO_INPUT,
    );
    expect(later.ghosts).toEqual([]);
    expect(campaign.levelStats(start, later).enemiesKilled).toBe(5);
  });
});

describe("2.11 Campaign: level statistics, nests destroyed", () => {
  it("counts a nest destroyed by a Vermazer's shot", () => {
    const start = arena({
      nests: [{ ...NEST_A, hits: HITS - 1 }, NEST_B, NEST_C],
      shots: [shot(NEST_A, DOWN)],
    });
    const end = step(start, NO_INPUT);
    expect(end.nests, "guard: the nest was destroyed").toHaveLength(2);
    expect(campaign.levelStats(start, end).nestsDestroyed).toBe(1);
  });

  it("counts a nest destroyed by a Mazerat's shot", () => {
    const start = arena({
      nests: [NEST_A, { ...NEST_B, hits: HITS - 1 }, NEST_C],
      mazeratShots: [shot(NEST_B, DOWN)],
    });
    const end = step(start, NO_INPUT);
    expect(end.nests, "guard: the nest was destroyed").toHaveLength(2);
    expect(campaign.levelStats(start, end).nestsDestroyed).toBe(1);
  });

  it("does not count a nest that only took hits", () => {
    const start = arena({
      nests: [NEST_A, NEST_B, NEST_C],
      shots: [shot(NEST_A, DOWN), shot(NEST_B, DOWN)],
    });
    const end = step(start, NO_INPUT);
    expect(end.nests).toHaveLength(3);
    expect(campaign.levelStats(start, end).nestsDestroyed).toBe(0);
  });

  it("counts all the nests the game started with when the level is cleared", () => {
    const start = arena({
      nests: [
        { ...NEST_A, hits: HITS - 1 },
        { ...NEST_B, hits: HITS - 1 },
      ],
      shots: [shot(NEST_A, DOWN), shot(NEST_B, DOWN)],
    });
    const end = step(start, NO_INPUT);
    expect(end.cleared, "guard: the level was cleared").toBe(true);
    expect(campaign.levelStats(start, end).nestsDestroyed).toBe(2);
  });

  it.each(["A1", "C5", "Z9"])(
    "counts 0 for a game at %s that started with no nests, as with ?won=1, though it is cleared",
    (skill) => {
      const start = { ...campaignGame(13, skill, 500), nests: [] };
      const end = step(start, NO_INPUT);
      expect(end.cleared).toBe(true);
      expect(campaign.levelStats(start, end).nestsDestroyed).toBe(0);
    },
  );

  it("counts the nests a real game started with minus those standing, not the digit's number", () => {
    const start = campaignGame(13, "A9", 0);
    expect(start.nests).toHaveLength(10);
    const end = { ...start, nests: start.nests.slice(3) };
    expect(campaign.levelStats(start, end).nestsDestroyed).toBe(3);
  });
});

describe("2.11 Campaign: level statistics, time", () => {
  it.each([
    [1, 0],
    [59, 0],
    [60, 1],
    [61, 1],
    [119, 1],
    [120, 2],
    [3630, 60],
  ])(
    "after %d ticks is %d whole seconds, ⌊T/60⌋: a started second does not count",
    (ticks, seconds) => {
      const start = arena({ nests: [NEST_A] });
      const end = run(start, ticks);
      expect(end.cleared || end.gameOver).toBe(false);
      expect(campaign.levelStats(start, end).seconds).toBe(seconds);
    },
  );

  it("stops with the tick that clears the level", () => {
    const start = arena({
      nests: [{ ...NEST_A, hits: HITS - 1 }],
    });
    // 179 ticks with nothing happening, then a shot on the last nest, which clears the level on
    // tick 180.
    const before = run(start, 179);
    const end = step({ ...before, shots: [shot(NEST_A, DOWN)] }, NO_INPUT);
    expect(end.cleared).toBe(true);
    expect(campaign.levelStats(start, run(end, 600)).seconds).toBe(3);
  });
});

describe("2.11 Campaign: level statistics, shots fired", () => {
  it.each([
    [1, 1],
    [13, 1],
    [14, 2],
    [26, 2],
    [27, 3],
  ])(
    "with a fire key held for %d ticks, the Vermazer fires %d shots (one every 13 ticks, 2.5)",
    (ticks, shots) => {
      const start = arena({ nests: [NEST_A] });
      const end = run(start, ticks, hold({ fireX: 1 }));
      expect(campaign.levelStats(start, end).shotsFired).toBe(shots);
    },
  );

  it("counts shots that hit at once, and not the Mazerats' shots", () => {
    // The Vermazer next to a nest fires into it; a Mazerat's shot flies across the field.
    const start = arena({
      nests: [{ x: FAR.x + 5, y: FAR.y }],
      mazeratShots: [shot({ x: 200, y: 10 }, DOWN)],
    });
    const end = run(start, 27, hold({ fireX: 1 }));
    expect(campaign.levelStats(start, end).shotsFired).toBe(3);
  });

  it("counts none with Space held, when no shot is fired", () => {
    const start = arena({ nests: [NEST_A] });
    const end = run(start, 60, hold({ fireX: 1, fast: true }));
    expect(end.shots).toEqual([]);
    expect(campaign.levelStats(start, end).shotsFired).toBe(0);
  });
});

describe("2.11 Campaign: level statistics, level points", () => {
  it("are the score the game ended with minus the score it started with, the campaign score", () => {
    const start = arena({
      score: 500,
      nests: [NEST_A],
      mazerats: [mazerat(G, RIGHT)],
      shots: [shot(G, DOWN)],
    });
    expect(start.score).toBe(500);
    const end = step(start, NO_INPUT);
    expect(end.score).toBe(510);
    expect(campaign.levelStats(start, end).points).toBe(10);
  });

  it("include the level bonus", () => {
    const start = arena({
      score: 7000,
      nests: [{ ...NEST_A, hits: HITS - 1 }],
      shots: [shot(NEST_A, DOWN)],
    });
    const end = step(start, NO_INPUT);
    expect(end.cleared).toBe(true);
    expect(campaign.levelStats(start, end).points).toBe(
      100 + levelBonus(LIVES[0], 1),
    );
    expect(end.score).toBe(7000 + 100 + levelBonus(LIVES[0], 1));
  });

  it("of a level cleared on its first tick, as with ?won=1, are its bonus alone, and nothing else is counted", () => {
    const start = { ...campaignGame(17, "A9", 4000), nests: [] };
    const end = step(start, NO_INPUT);
    expect(campaign.levelStats(start, end)).toEqual({
      enemiesKilled: 0,
      nestsDestroyed: 0,
      seconds: 0,
      shotsFired: 0,
      points: levelBonus(2, 1),
    });
  });

  it("of a game played with a fire key held are what it scored, and its time is that of its ticks", () => {
    // Played at A9 until the game ends or ten minutes have passed.
    const start = campaignGame(2, "A9", 2500);
    let end = start;
    let ticks = 0;
    while (ticks < PATIENCE && !end.gameOver && !end.cleared) {
      end = step(end, hold({ fireX: -1 }));
      ticks++;
    }
    const stats = campaign.levelStats(start, end);
    expect(stats.points).toBe(end.score - 2500);
    expect(stats.points).toBeGreaterThanOrEqual(0);
    expect(stats.seconds).toBe(Math.floor(ticks / SECOND));
  }, 60_000);
});
