import { expect, test, type Page } from "@playwright/test";
import { levelBonus } from "../../src/core/score";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";
import { collectErrors, leaveStartOnClock, openTitleWithClock } from "./canvas";
import { TICKS_PER_SECOND } from "./game";
import { nestShotDown, shown, type Shown } from "./screens";

// Spec 2.8, 2.11, 3, 3.1, 3.4, 4.3 and 9.1 WP 26: the campaign and its level screen, read
// through the canvas's accessible name (screens.ts).
//
// - Title: after its existing lines, its last line is "Space: campaign A1 to Z9, best N", N the
//   best campaign score stored, or 0. Space there starts a campaign at A1, whatever skill level
//   is shown, and the skill level shown does not change. Space on the start screen goes to the
//   title only.
// - A campaign plays 78 levels, A1, A5, A9, B1 … Z9, each a new game with its digit's lives,
//   starting from the campaign score. The HUD shows the skill level followed by the level's
//   number and the number of levels, such as "A5 2/78". A cleared level shows no won screen:
//   the game stays drawn as it was on the clearing tick for 600 ms of frame time from the first
//   frame drawn after it, during which no key does anything but M, and then the level screen
//   shows: "LEVEL A1 CLEARED", "LEVEL 1 OF 78", the rows "Enemies killed", "Nests destroyed",
//   "Time", "Shots fired", "Level points" and "Total points" with their values, and "PRESS
//   SPACE TO CONTINUE", joined by "; " in its accessible name. From 500 ms on its screen time,
//   Space or Enter starts the next level; Esc ends the campaign and goes to the start screen.
// - P or Esc pauses; the paused panel's lines are "Paused" and "P or Esc to resume, Q to quit".
//   Q while paused quits to the start screen: a single game stores nothing for its skill level;
//   a campaign stores a new best campaign score. Q does nothing while playing.
// - The best campaign score is stored locally apart from the per-skill bests, only when
//   strictly higher than the stored one: at a game over, at the end of the campaign, and when
//   the player leaves it with Esc on the level screen or Q while paused. A campaign never
//   changes the best for a skill level, and starting one does not change the last skill level
//   started, which the title shows after a reload.
// - With `?won=1` every level starts with no nests and no Mazerats, so it is cleared on its
//   first tick with the bonus for its digit's lives after 1 tick, and its statistics are all 0
//   but the level points. With `?seed=N` every level uses N, so level 1 is `createGame(N, "A1")`
//   (game.ts) played from a score of 0.
//
// The tests run the page on Playwright's fake clock (canvas.ts): a frame every 16 ms of page
// time, each running about one tick. Each test starts with empty storage (a new browser
// context).

// Spec 2.6: the lives for digits 1 to 9.
const LIVES = [5, 5, 5, 5, 5, 4, 4, 3, 2];

// The score of a game won on its first tick (`?won=1`) at a skill level with digit `digit`.
function wonScore(digit: number): number {
  return levelBonus(LIVES[digit - 1], 1);
}

// Page time, in ms, for `ticks` ticks of the game.
function ms(ticks: number): number {
  return (1000 * ticks) / TICKS_PER_SECOND;
}

const FRAME_MS = 16;

// Presses a key and lets the page draw a few frames on the fake clock.
async function pressOnClock(page: Page, key: string): Promise<Shown> {
  await page.keyboard.press(key);
  await page.clock.runFor(50);
  return shown(page);
}

// The title's lines, as its accessible name lists them.
function lines(label: string): string[] {
  return label.split("; ");
}

function campaignLine(best: number): string {
  return `Space: campaign A1 to Z9, best ${best}`;
}

// The HUD's skill level and campaign level, such as "A5 2/78".
function hudLevel(skill: string, n: number): RegExp {
  return new RegExp(`\\b${skill} ${n}/78\\b`);
}

// The level screen's accessible name for level `n` at `skill` cleared on its first tick with
// `?won=1`: no enemies, nests, time or shots, its bonus as its points.
function wonLevelLabel(n: number, skill: string, total: number): string {
  return [
    `LEVEL ${skill} CLEARED`,
    `LEVEL ${n} OF 78`,
    "Enemies killed 0",
    "Nests destroyed 0",
    "Time 0:00",
    "Shots fired 0",
    `Level points ${wonScore(Number(skill[1]))}`,
    `Total points ${total}`,
    "PRESS SPACE TO CONTINUE",
  ].join("; ");
}

// On a page on the fake clock, with `?won=1`, just after the key that started a level: runs
// frame by frame until the HUD shows the level cleared with the campaign score `score`, and
// returns what it shows then.
async function untilCleared(page: Page, score: number): Promise<Shown> {
  for (let frame = 0; frame < 20; frame++) {
    const now = await shown(page);
    if (now.score === score) return now;
    await page.clock.runFor(FRAME_MS);
  }
  const now = await shown(page);
  expect(now.score, `the level was not cleared: ${now.label}`).toBe(score);
  return now;
}

// ===========================================================================================

test.describe("3 Presentation / 2.11 Campaign: the title", () => {
  test("Space on the start screen shows the title, with its campaign line, and does not start a campaign", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    // With ?won=1 a campaign started by mistake would show its level screen within a second.
    await page.goto("/?won=1");
    await page.clock.runFor(100);
    expect((await shown(page)).screen).toBe("start");
    const title = await pressOnClock(page, "Space");
    expect(title.screen, title.label).toBe("title");
    await page.clock.runFor(2000);
    const still = await shown(page);
    expect(still.screen, still.label).toBe("title");
    expect(still.skill).toBe("A1");
    // The title with its campaign line, nothing stored yet.
    expect(lines(still.label).at(-1)).toBe(campaignLine(0));
    expect(errors).toEqual([]);
  });

  test('its last line is "Space: campaign A1 to Z9, best 0" with nothing stored, after its existing lines', async ({
    page,
  }) => {
    const errors = await openTitleWithClock(page, "/");
    const title = await shown(page);
    expect(title.screen).toBe("title");
    expect(title.skill).toBe("A1");
    expect(title.best).toBe(0);
    const all = lines(title.label);
    expect(all.at(-1)).toBe(campaignLine(0));
    expect(all.length).toBeGreaterThan(1);
    expect(all[0]).toMatch(/^Vermaze 82 v/);
    expect(errors).toEqual([]);
  });

  test("Space starts a campaign at A1 whatever skill level is shown, and the skill level shown does not change", async ({
    page,
  }) => {
    const errors = await openTitleWithClock(page, "/?won=1");
    for (const key of ["m", "7"]) await page.keyboard.press(key);
    await page.clock.runFor(50);
    expect((await shown(page)).skill).toBe("M7");
    await page.keyboard.press("Space");
    const playing = await untilCleared(page, wonScore(1));
    expect(playing.label).toMatch(hudLevel("A1", 1));
    expect(playing.lives).toBe(5);
    await page.clock.runFor(1000);
    expect((await shown(page)).screen).toBe("level");
    expect((await pressOnClock(page, "Escape")).screen).toBe("start");
    const title = await pressOnClock(page, "Space");
    expect(title.screen).toBe("title");
    expect(title.skill).toBe("M7");
    expect(errors).toEqual([]);
  });
});

test.describe("2.11 Campaign / 3.4 Level screen: with ?won=1", () => {
  test("Space on the title starts A1; the level screen shows LEVEL A1 CLEARED 600 ms after the clear and not before; Space starts A5, whose HUD shows A5 2/78", async ({
    page,
  }) => {
    const errors = await openTitleWithClock(page, "/?won=1");
    await page.keyboard.press("Space");
    // A1 is cleared on its first tick, with 5 lives: no won screen, the game stays drawn with
    // its HUD, which shows the campaign level.
    const cleared = await untilCleared(page, wonScore(1));
    expect(cleared.screen, cleared.label).toBe("playing");
    expect(cleared.label).toMatch(hudLevel("A1", 1));
    expect(cleared.lives).toBe(5);
    expect(cleared.nests).toBe(0);
    // Not before 600 ms: during them no key does anything (but M).
    await page.clock.runFor(300);
    const keys = ["p", "Escape", "Enter", "Space", "r"];
    for (const key of keys) {
      await page.keyboard.press(key);
      await page.clock.runFor(FRAME_MS);
      const now = await shown(page);
      expect(now.screen, `${key}: ${now.label}`).toBe("playing");
      expect(now.label).toMatch(hudLevel("A1", 1));
    }
    await page.clock.runFor(560 - 300 - keys.length * FRAME_MS);
    const before = await shown(page);
    expect(before.screen, before.label).toBe("playing");
    expect(before.label).toMatch(hudLevel("A1", 1));
    // After the 600 ms, the level screen.
    await page.clock.runFor(80);
    const screen = await shown(page);
    expect(screen.screen, screen.label).toBe("level");
    expect(screen.label).toBe(wonLevelLabel(1, "A1", wonScore(1)));

    // Space starts A5, level 2, from the campaign score, with its digit's lives.
    await page.clock.runFor(600);
    await page.keyboard.press("Space");
    const a5 = await untilCleared(page, 2 * wonScore(5));
    expect(a5.screen, a5.label).toBe("playing");
    expect(a5.label).toMatch(hudLevel("A5", 2));
    expect(a5.lives).toBe(5);
    await page.clock.runFor(700);
    expect(await shown(page)).toMatchObject({
      screen: "level",
      label: wonLevelLabel(2, "A5", wonScore(1) + wonScore(5)),
    });

    // Enter starts A9, level 3, with 2 lives.
    await page.clock.runFor(600);
    await page.keyboard.press("Enter");
    const a9 = await untilCleared(page, 2 * wonScore(5) + wonScore(9));
    expect(a9.label).toMatch(hudLevel("A9", 3));
    expect(a9.lives).toBe(2);
    await page.clock.runFor(700);
    expect(await shown(page)).toMatchObject({
      screen: "level",
      label: wonLevelLabel(3, "A9", 2 * wonScore(5) + wonScore(9)),
    });
    expect(errors).toEqual([]);
  });

  test("on the level screen, Space and Enter do nothing before 500 ms and start the next level from then; other keys do nothing", async ({
    page,
  }) => {
    const errors = await openTitleWithClock(page, "/?won=1");
    await page.keyboard.press("Space");
    await untilCleared(page, wonScore(1));
    // Frame by frame until the level screen shows.
    let now = await shown(page);
    for (let frame = 0; frame < 60 && now.screen !== "level"; frame++) {
      await page.clock.runFor(FRAME_MS);
      now = await shown(page);
    }
    expect(now.screen, now.label).toBe("level");
    for (const key of ["Space", "Enter", "p", "r", "q", "a", "5", "ArrowUp"]) {
      await page.keyboard.press(key);
      const after = await shown(page);
      expect(after.screen, `${key}: ${after.label}`).toBe("level");
    }
    await page.clock.runFor(300);
    for (const key of ["Space", "Enter"]) {
      await page.keyboard.press(key);
      expect((await shown(page)).screen, key).toBe("level");
    }
    await page.clock.runFor(250);
    for (const key of ["p", "r", "q", "a", "5", "ArrowUp"]) {
      expect((await pressOnClock(page, key)).screen, key).toBe("level");
    }
    await page.keyboard.press("Enter");
    const a5 = await untilCleared(page, 2 * wonScore(5));
    expect(a5.label).toMatch(hudLevel("A5", 2));
    expect(errors).toEqual([]);
  });

  test("Esc on the level screen goes to the start screen; the best campaign score survives a reload, while the best for A1 and the last skill level started are unchanged", async ({
    page,
  }) => {
    const errors = await openTitleWithClock(page, "/?won=1");
    // First a single game at K4, so that K4 is the last skill level started.
    for (const key of ["k", "4"]) await page.keyboard.press(key);
    const won = await pressOnClock(page, "Enter");
    expect(won.screen, won.label).toBe("won");
    expect(won.best).toBe(wonScore(4));
    expect((await pressOnClock(page, "Escape")).screen).toBe("start");
    let title = await pressOnClock(page, "Space");
    expect(title.skill).toBe("K4");
    expect(lines(title.label).at(-1)).toBe(campaignLine(0));

    // A campaign: A1 cleared, then Esc on its level screen.
    await page.keyboard.press("Space");
    await untilCleared(page, wonScore(1));
    await page.clock.runFor(700);
    expect((await shown(page)).screen).toBe("level");
    const start = await pressOnClock(page, "Escape");
    expect(start.screen, start.label).toBe("start");
    title = await pressOnClock(page, "Space");
    expect(title.screen).toBe("title");
    expect(title.skill).toBe("K4");
    expect(title.best).toBe(wonScore(4));
    expect(lines(title.label).at(-1)).toBe(campaignLine(wonScore(1)));

    // After a reload: the best campaign score is kept; the last skill level started is still
    // K4, with its best; A1 has no best.
    await page.reload();
    await leaveStartOnClock(page);
    title = await shown(page);
    expect(title.screen).toBe("title");
    expect(title.skill).toBe("K4");
    expect(title.best).toBe(wonScore(4));
    expect(lines(title.label).at(-1)).toBe(campaignLine(wonScore(1)));
    for (const key of ["a", "1"]) await page.keyboard.press(key);
    title = await pressOnClock(page, "ArrowUp");
    expect(title.skill).toBe("A1");
    expect(title.best).toBe(0);
    expect(errors).toEqual([]);
  });

  test("a lower campaign score is not stored over a higher one", async ({
    page,
  }) => {
    const errors = await openTitleWithClock(page, "/?won=1");
    // A1 and A5: 4,000.
    await page.keyboard.press("Space");
    await untilCleared(page, wonScore(1));
    // The level screen, from 500 ms on its time.
    await page.clock.runFor(1300);
    expect((await shown(page)).screen).toBe("level");
    await page.keyboard.press("Space");
    await untilCleared(page, wonScore(1) + wonScore(5));
    await page.clock.runFor(700);
    expect((await shown(page)).screen).toBe("level");
    expect((await pressOnClock(page, "Escape")).screen).toBe("start");
    let title = await pressOnClock(page, "Space");
    expect(lines(title.label).at(-1)).toBe(
      campaignLine(wonScore(1) + wonScore(5)),
    );
    // A1 only: 2,000, lower.
    await page.keyboard.press("Space");
    await untilCleared(page, wonScore(1));
    await page.clock.runFor(700);
    expect((await pressOnClock(page, "Escape")).screen).toBe("start");
    title = await pressOnClock(page, "Space");
    expect(lines(title.label).at(-1)).toBe(
      campaignLine(wonScore(1) + wonScore(5)),
    );
    expect(errors).toEqual([]);
  });
});

test.describe("2.11 Campaign: the best campaign score stored", () => {
  for (const bad of ["{not json", "12.5", "-3", "abc", ""]) {
    test(`is 0 when what is stored is not a whole number (${JSON.stringify(bad)})`, async ({
      page,
    }) => {
      const errors = await openTitleWithClock(page, "/?won=1");
      // A campaign left after A1 stores its score.
      await page.keyboard.press("Space");
      await untilCleared(page, wonScore(1));
      await page.clock.runFor(700);
      expect((await pressOnClock(page, "Escape")).screen).toBe("start");
      let title = await pressOnClock(page, "Space");
      expect(lines(title.label).at(-1)).toBe(campaignLine(wonScore(1)));
      const changed = await page.evaluate(
        ([value, best]) => {
          const keys: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key !== null && localStorage.getItem(key) === best) {
              keys.push(key);
              localStorage.setItem(key, value);
            }
          }
          return keys;
        },
        [bad, String(wonScore(1))] as const,
      );
      expect(changed, "the best campaign score was not stored").not.toEqual([]);
      await page.reload();
      await leaveStartOnClock(page);
      title = await shown(page);
      expect(lines(title.label).at(-1)).toBe(campaignLine(0));
      expect(errors).toEqual([]);
    });
  }
});

test.describe("3 Presentation / 2.11 Campaign: Q while paused", () => {
  test.setTimeout(120_000);

  test("the paused panel's lines are Paused and P or Esc to resume, Q to quit", async ({
    page,
  }) => {
    const errors = await openTitleWithClock(page, "/?seed=1");
    await page.keyboard.press("Enter");
    await page.clock.runFor(200);
    const paused = await pressOnClock(page, "p");
    expect(paused.screen, paused.label).toBe("paused");
    const all = lines(paused.label);
    expect(all.slice(0, 2)).toEqual([
      "Paused",
      "P or Esc to resume, Q to quit",
    ]);
    expect(errors).toEqual([]);
  });

  test("in a campaign level, Q does nothing while playing; while paused it goes to the start screen and stores a new best campaign score, and nothing for A1", async ({
    page,
  }) => {
    // A seed in which holding one fire key from the first tick destroys a nest at A1 (screens.ts).
    const sight = nestShotDown();
    expect(sight.state.score).toBeGreaterThanOrEqual(100);
    const errors = await openTitleWithClock(page, `/?seed=${sight.seed}`);
    await page.keyboard.press("Space");
    await page.keyboard.down(sight.key);
    await page.clock.runFor(ms(sight.tick));
    await page.keyboard.up(sight.key);
    const playing = await shown(page);
    expect(playing.screen, playing.label).toBe("playing");
    expect(playing.label).toMatch(hudLevel("A1", 1));
    expect(playing.score).toBe(sight.state.score);
    // Q acts only while paused.
    expect((await pressOnClock(page, "q")).screen).toBe("playing");
    expect((await pressOnClock(page, "p")).screen).toBe("paused");
    const start = await pressOnClock(page, "Shift+KeyQ");
    expect(start.screen, start.label).toBe("start");
    let title = await pressOnClock(page, "Space");
    expect(title.screen).toBe("title");
    expect(title.skill).toBe("A1");
    expect(title.best).toBe(0);
    expect(lines(title.label).at(-1)).toBe(campaignLine(sight.state.score));
    await page.reload();
    await leaveStartOnClock(page);
    title = await shown(page);
    expect(title.best).toBe(0);
    expect(lines(title.label).at(-1)).toBe(campaignLine(sight.state.score));
    expect(errors).toEqual([]);
  });

  test("in a single game, Q while paused goes to the start screen and stores nothing for its skill level", async ({
    page,
  }) => {
    const sight = nestShotDown();
    const errors = await openTitleWithClock(page, `/?seed=${sight.seed}`);
    await page.keyboard.press("Enter");
    await page.keyboard.down(sight.key);
    await page.clock.runFor(ms(sight.tick));
    await page.keyboard.up(sight.key);
    const playing = await shown(page);
    expect(playing.score).toBe(sight.state.score);
    expect((await pressOnClock(page, "Escape")).screen).toBe("paused");
    expect((await pressOnClock(page, "q")).screen).toBe("start");
    let title = await pressOnClock(page, "Space");
    expect(title.skill).toBe("A1");
    expect(title.best).toBe(0);
    expect(lines(title.label).at(-1)).toBe(campaignLine(0));
    await page.reload();
    await leaveStartOnClock(page);
    title = await shown(page);
    expect(title.best).toBe(0);
    expect(lines(title.label).at(-1)).toBe(campaignLine(0));
    expect(errors).toEqual([]);
  });
});

// --- A campaign's game over -------------------------------------------------------------------

// Spec 2.2, 2.8 and 2.11: a campaign that ends at a game over in its first level, A1 (5 lives),
// with `?seed=` OVER_SEED, so level 1 is `createGame(OVER_SEED, "A1")`. For each life, the keys
// in OVER_PLAN are held from the Vermazer's start or comeback until it dies; the keys change
// while it is out of play, when the keys held do not matter (2.2: it neither moves nor fires
// until the tick it comes back), so the game is the same whichever frame the change falls on.
// The plan was found by trying each move and fire key in turn for each life; overRun() plays it
// in Node and gives the ticks of the deaths and of the game over, and the score.
const OVER_SEED = 25;
const OVER_PLAN: readonly (readonly string[])[] = [
  ["ArrowDown"],
  ["ArrowRight", "ArrowDown"],
  ["ArrowRight"],
  ["ArrowLeft", "ArrowUp"],
  ["ArrowRight", "ArrowUp", "KeyD"],
];
// Ticks after a death at which Node changes the keys; the page changes them a little earlier.
const SWITCH_TICKS = 60;
const OUT_OF_PLAY = 120; // 2.2: ticks from a death until the Vermazer comes back

function inputOf(keys: readonly string[]): InputState {
  const has = (code: string): boolean => keys.includes(code);
  const axis = (minus: string, plus: string): -1 | 0 | 1 =>
    has(minus) ? -1 : has(plus) ? 1 : 0;
  return {
    ...NO_INPUT,
    moveX: axis("ArrowLeft", "ArrowRight"),
    moveY: axis("ArrowUp", "ArrowDown"),
    fireX: axis("KeyA", "KeyD"),
    fireY: axis("KeyW", "KeyS"),
  };
}

interface OverRun {
  /** The tick of each death, counted from the game's first tick. */
  readonly deaths: readonly number[];
  /** The tick on which the game is over. */
  readonly over: number;
  readonly score: number;
}

let overRunMemo: OverRun | undefined;

function overRun(): OverRun {
  if (overRunMemo !== undefined) return overRunMemo;
  let state: GameState = createGame(OVER_SEED, "A1");
  let tick = 0;
  const deaths: number[] = [];
  const next = (input: InputState): void => {
    state = step(state, input);
    tick++;
    if (state.cleared || tick > 10 * 60 * TICKS_PER_SECOND) {
      throw new Error("The campaign's game-over plan no longer ends the game");
    }
  };
  OVER_PLAN.forEach((keys, life) => {
    const input = inputOf(keys);
    const lives = state.lives;
    while (state.lives === lives) next(input);
    deaths.push(tick);
    if (life < OVER_PLAN.length - 1) {
      for (let t = 0; t < SWITCH_TICKS; t++) next(input);
    }
  });
  const last = inputOf(OVER_PLAN[OVER_PLAN.length - 1]);
  while (!state.gameOver) next(last);
  overRunMemo = { deaths, over: tick, score: state.score };
  return overRunMemo;
}

test.describe("2.11 Campaign / 3 Presentation: a campaign's game over", () => {
  test.setTimeout(300_000);

  test("shows its panel's lines in order, stores the best campaign score and nothing for A1, and Enter starts a new campaign at A1", async ({
    page,
  }) => {
    const run = overRun();
    expect(run.deaths).toHaveLength(5);
    expect(run.score).toBeGreaterThan(0);
    const errors = await openTitleWithClock(page, `/?seed=${OVER_SEED}`);
    await page.keyboard.press("Space");
    let held: readonly string[] = [];
    let tick = 0; // about the game's ticks so far: the page runs one every 1000/60 ms
    for (const [life, keys] of OVER_PLAN.entries()) {
      for (const key of held) await page.keyboard.up(key);
      for (const key of keys) await page.keyboard.down(key);
      held = keys;
      // Close to the death, then frame by frame until the HUD shows a life fewer.
      const death = run.deaths[life];
      await page.clock.runFor(ms(Math.max(0, death - 40 - tick)));
      let now = await shown(page);
      for (let frame = 0; frame < 300 && now.lives !== 4 - life; frame++) {
        await page.clock.runFor(FRAME_MS);
        now = await shown(page);
      }
      expect(now.lives, `life ${life + 1}: ${now.label}`).toBe(4 - life);
      expect(now.label).toMatch(hudLevel("A1", 1));
      // Out of play: the keys change well before the Vermazer comes back.
      await page.clock.runFor(ms(SWITCH_TICKS / 2));
      tick = death + SWITCH_TICKS / 2;
      expect(tick).toBeLessThan(death + OUT_OF_PLAY);
    }
    // The game is over 120 ticks after the last death.
    await page.clock.runFor(ms(run.over - tick + 30));
    for (const key of held) await page.keyboard.up(key);
    await page.clock.runFor(50);
    const over = await shown(page);
    expect(over.screen, over.label).toBe("over");
    expect(lines(over.label).slice(0, 6)).toEqual([
      "Game over",
      `Score: ${run.score}`,
      `Best: ${run.score}`,
      "New best!",
      "Campaign level A1 (1 of 78)",
      "Enter or R for a new campaign, Esc for the start screen",
    ]);

    // Enter starts a new campaign at A1, from a score of 0.
    const again = await pressOnClock(page, "Enter");
    expect(again.screen, again.label).toBe("playing");
    expect(again.label).toMatch(hudLevel("A1", 1));
    expect(again.score).toBe(0);
    expect(again.lives).toBe(5);
    expect(again.nests).toBe(createGame(OVER_SEED, "A1").nests.length);

    // The best campaign score was stored at the game over; A1's best was not.
    expect((await pressOnClock(page, "p")).screen).toBe("paused");
    expect((await pressOnClock(page, "q")).screen).toBe("start");
    await page.reload();
    await leaveStartOnClock(page);
    const title = await shown(page);
    expect(title.skill).toBe("A1");
    expect(title.best).toBe(0);
    expect(lines(title.label).at(-1)).toBe(campaignLine(run.score));
    expect(errors).toEqual([]);
  });
});
