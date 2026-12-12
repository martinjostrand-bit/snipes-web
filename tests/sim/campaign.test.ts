import { describe, expect, it } from "vitest";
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

// Spec 2.6, 2.7, 2.11, 4.3, 6.2 and 9.1 WP 26: whole campaigns run headless with the core's
// campaign functions (see tests/unit/campaign.test.ts for their API), as the page plays them:
// level n is a new game at `levelSkill(n)`, from its own seed and the campaign score, made by
// `createGame(seed, skill, score)`; a cleared level leads to the next one, with the score its
// game ended with as the new campaign score; a game over ends the campaign. With `?won=1` (4.3)
// every level starts with no nests and no Mazerats, so it is cleared on its first tick.
//
// The 6.2 campaign invariant: A1 starts with score 0 and each later level with the score the
// level before ended with, every level with its digit's lives, and the levels come in the order
// of 2.11. Within each level, as in every game (6.2): the score never goes down, the bonus is
// added at most once, and no tick runs after the game is won or over.

type Axis = InputState["moveX"];

// Spec 2.6, the digit table: lives for digits 1 to 9.
const LIVES = [5, 5, 5, 5, 5, 4, 4, 3, 2];
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const AXES: Axis[] = [-1, 0, 1];
const MINUTE = 60 * 60; // ticks in a minute (4.3)
const SLOW = 300_000;

// Spec 2.11: the levels in order, worked out here letter by letter: A1, A5, A9, B1, …, Z9.
const ORDER = LETTERS.flatMap((l) => [`${l}1`, `${l}5`, `${l}9`]);

function campaignGame(seed: number, skill: string, score: number): GameState {
  return (
    createGame as (seed: number, skill: string, score: number) => GameState
  )(seed, skill, score);
}

function drawer(seed: number): (n: number) => number {
  let rng: Rng = createRng(seed);
  return (n) => {
    const [value, next] = nextFloat(rng);
    rng = next;
    return Math.floor(value * n);
  };
}

// A fixed input log: random movement, Space and fire keys every 5 to 40 ticks.
function inputLog(seed: number, ticks: number): InputState[] {
  const draw = drawer(seed);
  const log: InputState[] = [];
  while (log.length < ticks) {
    const keys: InputState = {
      ...NO_INPUT,
      moveX: AXES[draw(3)],
      moveY: AXES[draw(3)],
      fireX: AXES[draw(3)],
      fireY: AXES[draw(3)],
      fast: draw(4) === 0,
    };
    for (let i = 5 + draw(36); i > 0 && log.length < ticks; i--) {
      log.push(keys);
    }
  }
  return log;
}

interface Level {
  readonly n: number;
  readonly skill: string;
  readonly start: GameState;
  readonly end: GameState;
}

interface Played {
  readonly levels: readonly Level[];
  /** How the campaign ended: "complete" after Z9, "over" at a game over, "left" when a level
   * neither ended nor was cleared in the time the simulation gave it. */
  readonly ending: "complete" | "over" | "left";
  readonly score: number;
}

// Plays a campaign headless. Level n gets the seed `seedOf(n)`; `won(n)` says whether it starts
// as with `?won=1`, with no nests (a new game has no Mazerats); otherwise it is played with
// `input` for up to `limit` ticks. Checks the per-tick invariants on the way.
function playCampaign(
  seedOf: (n: number) => number,
  won: (n: number) => boolean,
  input: (n: number) => readonly InputState[],
  limit: number,
): Played {
  const levels: Level[] = [];
  let score = 0;
  for (let n = 1; n <= 78; n++) {
    const skill = campaign.levelSkill(n);
    const game = campaignGame(seedOf(n), skill, score);
    const start = won(n) ? { ...game, nests: [] } : game;
    let state = start;
    let bonuses = 0;
    const log = input(n);
    for (let t = 0; t < limit && !state.cleared && !state.gameOver; t++) {
      const next = step(state, log[t % log.length]);
      expect(next.score, `level ${n}, tick ${t + 1}`).toBeGreaterThanOrEqual(
        state.score,
      );
      if (next.cleared && !state.cleared) bonuses++;
      state = next;
    }
    expect(bonuses).toBeLessThanOrEqual(1);
    // No tick runs after the game is won or over.
    if (state.cleared || state.gameOver) {
      const after = step(state, log[0]);
      expect(after).toEqual(state);
    }
    levels.push({ n, skill, start, end: state });
    if (state.gameOver) return { levels, ending: "over", score: state.score };
    if (!state.cleared) return { levels, ending: "left", score: state.score };
    score = state.score;
  }
  return { levels, ending: "complete", score };
}

// Spec 6.2: the campaign invariant over the levels played.
function expectCampaignInvariant(played: Played): void {
  played.levels.forEach((level, i) => {
    const what = `level ${level.n}`;
    expect(level.n, what).toBe(i + 1);
    expect(level.skill, what).toBe(ORDER[i]);
    expect(level.start.skill, what).toBe(ORDER[i]);
    expect(level.start.lives, what).toBe(LIVES[Number(ORDER[i][1]) - 1]);
    const before = i === 0 ? 0 : played.levels[i - 1].end.score;
    expect(level.start.score, what).toBe(before);
    expect(level.end.score, what).toBeGreaterThanOrEqual(level.start.score);
  });
  expect(played.score).toBe(played.levels.at(-1)?.end.score);
}

describe("6.2 Invariants / 2.11 Campaign: a campaign with ?won=1", () => {
  it(
    "plays all 78 levels in order, each with its digit's lives, from the score the level before ended with, to the sum of their bonuses",
    () => {
      const played = playCampaign(
        (n) => 1000 + n,
        () => true,
        () => [NO_INPUT],
        10,
      );
      expect(played.ending).toBe("complete");
      expect(played.levels).toHaveLength(78);
      expectCampaignInvariant(played);
      let total = 0;
      for (const level of played.levels) {
        const bonus = levelBonus(LIVES[Number(level.skill[1]) - 1], 1);
        total += bonus;
        expect(level.end.cleared).toBe(true);
        expect(level.end.score, `level ${level.n}`).toBe(total);
        expect(
          campaign.levelStats(level.start, level.end),
          `level ${level.n}`,
        ).toEqual({
          enemiesKilled: 0,
          nestsDestroyed: 0,
          seconds: 0,
          shotsFired: 0,
          points: bonus,
        });
      }
      expect(played.score).toBe(total);
      // 26 letters, each with 5, 5 and 2 lives for the digits 1, 5 and 9: 2,000, 2,000 and 1,700.
      expect(total).toBe(26 * (2000 + 2000 + 1700));
    },
    SLOW,
  );

  it("is the same with every level from one seed, as with ?seed=N", () => {
    const played = playCampaign(
      () => 7,
      () => true,
      () => [NO_INPUT],
      10,
    );
    expect(played.ending).toBe("complete");
    expectCampaignInvariant(played);
  });
});

describe("6.2 Invariants / 2.11 Campaign: campaigns with levels played", () => {
  // Levels won at once up to a level played for real with a random input log, for up to five
  // minutes, at a few points in the campaign and with a few seeds. The level played carries the
  // campaign score from the levels before; if it is cleared the campaign goes on, and if it is
  // over the campaign ends there.
  const CASES: [played: number, seed: number][] = [
    [1, 1],
    [3, 2], // A9: 2 lives
    [9, 3], // C9
    [14, 4], // E5, ghosts on
    [42, 5], // N9, deadly walls on
    [70, 6], // X1, every feature on
    [78, 7], // Z9, the last level
  ];

  it.each(CASES)(
    "with level %d played for real (seed %d), the levels come in order, each from the score the one before ended with, with its digit's lives",
    (playedLevel, seed) => {
      const played = playCampaign(
        (n) => seed * 100 + n,
        (n) => n !== playedLevel,
        (n) => inputLog(seed * 100 + n, 5 * MINUTE),
        5 * MINUTE,
      );
      expectCampaignInvariant(played);
      expect(played.levels.length).toBeGreaterThanOrEqual(playedLevel);
      const real = played.levels[playedLevel - 1];
      expect(real.start.nests.length).toBeGreaterThan(0);
      if (real.end.gameOver) {
        expect(played.ending).toBe("over");
        expect(played.levels).toHaveLength(playedLevel);
        expect(played.score).toBe(real.end.score);
      } else if (real.end.cleared && playedLevel < 78) {
        expect(played.levels.length).toBeGreaterThan(playedLevel);
        expect(played.levels[playedLevel].start.score).toBe(real.end.score);
      }
      // The level's statistics add up with the game it was.
      const stats = campaign.levelStats(real.start, real.end);
      expect(stats.points).toBe(real.end.score - real.start.score);
      expect(stats.nestsDestroyed).toBe(
        real.start.nests.length - real.end.nests.length,
      );
      expect(stats.enemiesKilled).toBeGreaterThanOrEqual(0);
      expect(stats.shotsFired).toBeGreaterThanOrEqual(0);
    },
    SLOW,
  );
});

// Spec 2.11, 3.4 and 9.1 WP 27: the campaign's totals, shown on the celebration screen, are the
// sums of each statistic over the levels cleared, as `campaignTotals(levels)` in
// src/core/campaign.ts gives them from each level's `levelStats` (see
// tests/unit/celebration.test.ts), and its total points are the campaign score.
describe("2.11 Campaign: the campaign's totals over a completed campaign", () => {
  it(
    "with ?won=1, over the 78 levels: no enemies, nests, time or shots, and the campaign score as the points",
    () => {
      const played = playCampaign(
        (n) => 2000 + n,
        () => true,
        () => [NO_INPUT],
        10,
      );
      expect(played.ending).toBe("complete");
      const totals = campaign.campaignTotals(
        played.levels.map((level) =>
          campaign.levelStats(level.start, level.end),
        ),
      );
      expect(totals).toEqual({
        enemiesKilled: 0,
        nestsDestroyed: 0,
        seconds: 0,
        shotsFired: 0,
        points: 26 * (2000 + 2000 + 1700),
      });
      expect(totals.points).toBe(played.score);
    },
    SLOW,
  );

  it(
    "with a level played for real after levels won at once, the sums of the levels' statistics",
    () => {
      // Levels 1 to 4 won at once, level 5 (B5) played for five minutes.
      const played = playCampaign(
        (n) => 300 + n,
        (n) => n !== 5,
        (n) => inputLog(300 + n, 5 * MINUTE),
        5 * MINUTE,
      );
      expect(played.levels.length).toBeGreaterThanOrEqual(5);
      const stats = played.levels.map((level) =>
        campaign.levelStats(level.start, level.end),
      );
      const sum = (pick: (s: (typeof stats)[number]) => number): number =>
        stats.reduce((total, s) => total + pick(s), 0);
      // The level played for real fired shots and took time.
      expect(sum((s) => s.shotsFired)).toBeGreaterThan(0);
      expect(sum((s) => s.seconds)).toBeGreaterThan(0);
      expect(campaign.campaignTotals(stats)).toEqual({
        enemiesKilled: sum((s) => s.enemiesKilled),
        nestsDestroyed: sum((s) => s.nestsDestroyed),
        seconds: sum((s) => s.seconds),
        shotsFired: sum((s) => s.shotsFired),
        points: sum((s) => s.points),
      });
      // The levels' points add up to the score the last of them ended with.
      expect(sum((s) => s.points)).toBe(played.score);
    },
    SLOW,
  );
});
