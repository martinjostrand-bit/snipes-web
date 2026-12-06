import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import {
  createGame,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";

// Spec 4.3, 6.2 and 9.1 WP 18: the determinism check over recorded games.
//
// - A game is fully described by its seed, its options (the skill level, 2.6) and its input
//   log (4.3). The recorded games are stored in `recorded-games.json` next to this file, each as
//   `{ seed, skill, inputs }`, the input log as run-length pairs [ticks held, input]. They were
//   generated once and are only read here. (They were made from the game's own PRNG seeded with
//   seed * 7919 + 1: keys held for 5 to 40 ticks at a time, one spell in 8 with no keys, Space
//   one time in 4.) WP 16b, when shots began to step as in the original (2.5), re-recorded
//   the G3 game, whose shots no longer hit a nest, from seed 19 in the same way: for each
//   spell, one `nextFloat` draw v each, in this order, the ticks 5 + floor(36v) (the last cut
//   to end at 3,600), no keys when v < 1/8, and otherwise moveX and moveY ([-1, 0, 1] at
//   floor(3v)), Space when v < 1/4, fireX and fireY.
// - Between them there is a game at a letter from A to C and, for each of the four letter
//   features of 2.6, a game with that feature on. Each log is at most 3,600 ticks.
// - Each game is replayed twice from `createGame(seed, skill)`, one `step(state, input)` per
//   tick, and the two `GameState`s are deep-equal after every tick (6.2).
// - All randomness is in the state and `step` is the only way to change it (4.3), so the first
//   replay freezes every state and input it steps: a change to one throws.
// - Together the games reach a Vermazer death, a nest hit, a ghost appearing, a bounce of the
//   Vermazer's shot, and a game that is won or over by the end of its log. A bounce is seen in
//   the shots themselves (2.5): a diagonal shot of the Vermazer's whose first straight step
//   (horizontal heading up, vertical heading down) is blocked stays where it is with that
//   step's direction reversed; one whose second step is blocked moves to the first step's
//   position with the other direction reversed.
//
// Determinism already holds, so these tests may pass before any code change
// (9.2 step 1).

type Run = readonly [ticks: number, input: InputState];

interface Recording {
  readonly seed: number;
  readonly skill: string;
  readonly inputs: readonly Run[];
}

const MOST_TICKS = 3600; // 9.1 WP 18: a recorded log is at most a minute at 60 ticks/s
const SLOW = 120_000;

// Spec 2.6: the letters that enable each feature.
const FEATURES = {
  ghosts: "DEFIJKLOPSTUVWXYZ",
  bouncing: "GHIJKLQRSTUVWXYZ",
  deadlyWalls: "MNOPQRSTUVWXYZ",
  nestsResist: "WXYZ",
} as const;
const NO_FEATURES = "ABC";

const RECORDINGS = JSON.parse(
  readFileSync(new URL("recorded-games.json", import.meta.url), "utf8"),
) as Recording[];

// The input log, one input per tick.
function ticksOf(recording: Recording): InputState[] {
  return recording.inputs.flatMap(([ticks, input]) =>
    new Array<InputState>(ticks).fill(input),
  );
}

// Freezes a value and everything in it, so that changing any of it throws (modules run in
// strict mode). Parts already frozen, such as a maze shared by every state of a game, are not
// walked again.
function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

const label = (r: Recording): string => `${r.skill} seed ${r.seed}`;

function mod(n: number, size: number): number {
  return ((n % size) + size) % size;
}

// Spec 2.5: whether one of the Vermazer's shots bounced on the tick from `before` to `after`:
// a shot in `after` that a diagonal shot in `before` became by a bounce on its first or its
// second straight step. A shot fired on this tick, just outside the Vermazer's footprint in the
// direction of the fire keys (2.10), does not count.
function vermazerShotBounced(
  before: GameState,
  after: GameState,
  input: InputState,
): boolean {
  const { width, height } = after.maze;
  const fresh = (s: GameState["shots"][number]): boolean =>
    s.dx === input.fireX &&
    s.dy === input.fireY &&
    s.x === mod(after.vermazer.x + (s.dx < 0 ? -2 : s.dx > 0 ? 4 : 1), width) &&
    s.y === mod(after.vermazer.y + (s.dy < 0 ? -2 : s.dy > 0 ? 4 : 1), height);
  return after.shots.some(
    (a) =>
      !fresh(a) &&
      before.shots.some((b) => {
        if (b.dx === 0 || b.dy === 0) return false;
        const horizontalFirst = b.dy < 0;
        const sameX = a.dx === b.dx;
        const sameY = a.dy === b.dy;
        // Blocked on the first step: where it was, that step's direction reversed.
        if (
          a.x === b.x &&
          a.y === b.y &&
          (horizontalFirst ? !sameX && sameY : sameX && !sameY)
        ) {
          return true;
        }
        // Blocked on the second: at the first step's position, the other reversed.
        const firstX = mod(b.x + (horizontalFirst ? b.dx : 0), width);
        const firstY = mod(b.y + (horizontalFirst ? 0 : b.dy), height);
        return (
          a.x === firstX &&
          a.y === firstY &&
          (horizontalFirst ? sameX && !sameY : !sameX && sameY)
        );
      }),
  );
}
const EACH = RECORDINGS.map((r) => [label(r), r] as const);

describe("6.2 Determinism: the recorded games", () => {
  it("are stored as a seed, a skill level and run-length input pairs of at most 3,600 ticks", () => {
    expect(RECORDINGS.length).toBeGreaterThan(0);
    const axis = [-1, 0, 1];
    for (const recording of RECORDINGS) {
      expect(Object.keys(recording).sort(), label(recording)).toEqual([
        "inputs",
        "seed",
        "skill",
      ]);
      expect(Number.isInteger(recording.seed), label(recording)).toBe(true);
      expect(recording.seed, label(recording)).toBeGreaterThanOrEqual(0);
      expect(recording.seed, label(recording)).toBeLessThan(2 ** 32);
      expect(recording.skill, label(recording)).toMatch(/^[A-Z][1-9]$/);
      let total = 0;
      for (const [ticks, input] of recording.inputs) {
        expect(Number.isInteger(ticks) && ticks > 0, label(recording)).toBe(
          true,
        );
        expect(Object.keys(input).sort(), label(recording)).toEqual([
          "fast",
          "fireX",
          "fireY",
          "moveX",
          "moveY",
        ]);
        expect(axis).toContain(input.moveX);
        expect(axis).toContain(input.moveY);
        expect(axis).toContain(input.fireX);
        expect(axis).toContain(input.fireY);
        expect(typeof input.fast).toBe("boolean");
        total += ticks;
      }
      expect(total, label(recording)).toBeGreaterThan(0);
      expect(total, label(recording)).toBeLessThanOrEqual(MOST_TICKS);
    }
  });

  it("include a game at A to C and, for each letter feature, a game with it on", () => {
    const letters = RECORDINGS.map((r) => r.skill[0]);
    expect(letters.some((l) => NO_FEATURES.includes(l))).toBe(true);
    for (const [feature, on] of Object.entries(FEATURES)) {
      expect(
        letters.some((l) => on.includes(l)),
        feature,
      ).toBe(true);
    }
  });

  it.each(EACH)(
    "%s, replayed twice, gives deep-equal states after every tick",
    (_, recording) => {
      // The first replay freezes everything it steps; the second runs as the page does.
      let frozen = deepFreeze(createGame(recording.seed, recording.skill));
      let plain = createGame(recording.seed, recording.skill);
      expect(plain).toEqual(frozen);
      // The two new games' mazes are deep-equal, so the second takes the first's frozen maze:
      // as long as neither replay replaces it, comparing the states need not walk its 61,440
      // cells every tick, and neither can change it in place.
      plain = { ...plain, maze: frozen.maze };
      ticksOf(recording).forEach((input, tick) => {
        frozen = deepFreeze(step(frozen, deepFreeze({ ...input })));
        plain = step(plain, input);
        if (!isDeepStrictEqual(plain, frozen)) {
          expect(plain, `after tick ${tick + 1}`).toEqual(frozen);
          expect.fail(`the states differ after tick ${tick + 1}`);
        }
      });
    },
    SLOW,
  );

  it(
    "together reach a death, a nest hit, a ghost, a bounce and an ended game",
    () => {
      const reached = {
        death: false,
        nestHit: false,
        ghostAppears: false,
        vermazerShotBounces: false,
        wonOrOver: false,
      };
      for (const recording of RECORDINGS) {
        let state: GameState = createGame(recording.seed, recording.skill);
        for (const input of ticksOf(recording)) {
          const before = state;
          state = step(state, input);
          if (state.lives < before.lives) reached.death = true;
          // A nest is hit when it takes a hit or is destroyed (its 20th hit, 2.3).
          const hit = before.nests.some((was) => {
            const now = state.nests.find((h) => h.x === was.x && h.y === was.y);
            return now === undefined || now.hits > was.hits;
          });
          if (hit) reached.nestHit = true;
          if (state.ghosts.length > before.ghosts.length) {
            reached.ghostAppears = true;
          }
          if (vermazerShotBounced(before, state, input)) {
            reached.vermazerShotBounces = true;
          }
        }
        if (state.cleared || state.gameOver) reached.wonOrOver = true;
      }
      expect(reached).toEqual({
        death: true,
        nestHit: true,
        ghostAppears: true,
        vermazerShotBounces: true,
        wonOrOver: true,
      });
    },
    SLOW,
  );
});

// Spec 1.1 and 9.1 WP 19: the new names come with no change in behaviour. Each recorded game
// ends as it did with the code before WP 19: the values below were taken from that code, by
// replaying each log from `createGame(seed, skill)`, and are written here, not computed. The
// tick count is `ticks`, the ticks stepped since the new game (2.7), which stops when the game
// is over (6.2). These may pass before any code change (9.2 step 1).
interface Ending {
  readonly score: number;
  readonly lives: number;
  readonly ticks: number;
  readonly won: boolean;
  readonly over: boolean;
}

const ENDINGS: Readonly<Record<string, Ending>> = {
  "A1 seed 11": { score: 0, lives: 5, ticks: 3600, won: false, over: false },
  "D5 seed 12": { score: 0, lives: 5, ticks: 3600, won: false, over: false },
  "G3 seed 19": { score: 0, lives: 0, ticks: 1430, won: false, over: true },
  "M2 seed 14": { score: 0, lives: 0, ticks: 680, won: false, over: true },
  "Z9 seed 16": { score: 0, lives: 0, ticks: 285, won: false, over: true },
};

// More of each game's last state, from the same code before WP 19: the enemies killed, the
// hits taken by each nest still alive, the Mazerats and the ghosts on the map, and where the
// Vermazer is.
interface Rest {
  readonly enemiesKilled: number;
  readonly nestHits: readonly number[];
  readonly mazerats: number;
  readonly ghosts: number;
  readonly vermazer: { readonly x: number; readonly y: number };
}

const RESTS: Readonly<Record<string, Rest>> = {
  "A1 seed 11": {
    enemiesKilled: 0,
    nestHits: [0, 0, 0],
    mazerats: 10,
    ghosts: 0,
    vermazer: { x: 4, y: 14 },
  },
  "D5 seed 12": {
    enemiesKilled: 22,
    nestHits: [0, 0, 0, 0, 0],
    mazerats: 58,
    ghosts: 2,
    vermazer: { x: 3, y: 35 },
  },
  "G3 seed 19": {
    enemiesKilled: 7,
    nestHits: [3, 0, 0, 0],
    mazerats: 30,
    ghosts: 0,
    vermazer: { x: 13, y: 14 },
  },
  "M2 seed 14": {
    enemiesKilled: 0,
    nestHits: [0, 0, 0],
    mazerats: 15,
    ghosts: 0,
    vermazer: { x: 20, y: 10 },
  },
  "Z9 seed 16": {
    enemiesKilled: 1,
    nestHits: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    mazerats: 19,
    ghosts: 1,
    vermazer: { x: 146, y: 146 },
  },
};

// The state after the last tick of a recording's log.
function lastState(recording: Recording): GameState {
  let state = createGame(recording.seed, recording.skill);
  for (const input of ticksOf(recording)) state = step(state, input);
  return state;
}

describe("1.1 Naming: the recorded games end as they did before the new names", () => {
  it("has an expected ending for each recorded game, and a recorded game for each ending", () => {
    expect(RECORDINGS.map(label).sort()).toEqual(Object.keys(ENDINGS).sort());
    expect(Object.keys(RESTS).sort()).toEqual(Object.keys(ENDINGS).sort());
  });

  it.each(EACH)(
    "%s: the score, lives, tick count and whether it is won or over after its last tick",
    (name, recording) => {
      const state = lastState(recording);
      expect({
        score: state.score,
        lives: state.lives,
        ticks: state.ticks,
        won: state.cleared,
        over: state.gameOver,
      }).toEqual(ENDINGS[name]);
    },
    SLOW,
  );

  it.each(EACH)(
    "%s: the enemies killed, the nests, the Mazerats, the ghosts and the Vermazer after its last tick",
    (name, recording) => {
      const state = lastState(recording);
      expect({
        enemiesKilled: state.enemiesKilled,
        nestHits: state.nests.map((n) => n.hits),
        mazerats: state.mazerats.length,
        ghosts: state.ghosts.length,
        vermazer: { x: state.vermazer.x, y: state.vermazer.y },
      }).toEqual(RESTS[name]);
    },
    SLOW,
  );
});
