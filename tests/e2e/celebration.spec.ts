import { expect, test, type Page } from "@playwright/test";
import { levelBonus } from "../../src/core/score";
import { leaveStartOnClock, openTitleWithClock } from "./canvas";
import { shown, type Shown } from "./screens";

// Spec 2.8, 2.11, 3, 3.4, 4.3 and 9.1 WP 27: a campaign played through Z9 with `?won=1` shows
// the celebration screen, read through the canvas's accessible name (screens.ts):
// "CAMPAIGN COMPLETE", the rows "Levels cleared 78", "Enemies killed N", "Nests destroyed N",
// "Time m:ss", "Shots fired N" and "Total points N" with the campaign's totals, "New best!" when
// the campaign score is strictly higher than the best campaign score stored before, and "PRESS
// SPACE TO CONTINUE", joined by "; ". From 500 ms on its screen time, Space or Enter goes to the
// start screen. The best campaign score is stored when the screen shows.
//
// With `?won=1` every level starts with no nests and no Mazerats, so it is cleared on its first
// tick with the bonus for its digit's lives after 1 tick, and its statistics are all 0 but the
// level points. The page runs on Playwright's fake clock (canvas.ts), a frame every 16 ms of
// page time, so the 78 levels and their screens take a little over a minute and a half of page
// time. To stay within the 6.1 smoke budget, the waits in which nothing but time matters (the
// 600 ms after a clear and the level screen's first 500 ms) are jumped over with
// `page.clock.fastForward`, which runs one frame at the end of the jump instead of one every
// 16 ms; the page's screens count their time from frame times, so the jump counts in full. Each
// test starts with empty storage (a new browser context).

// Spec 2.6: the lives for digits 1 to 9.
const LIVES = [5, 5, 5, 5, 5, 4, 4, 3, 2];

// The score of a game won on its first tick (`?won=1`) at a skill level with digit `digit`.
function wonScore(digit: number): number {
  return levelBonus(LIVES[digit - 1], 1);
}

// Spec 2.11: the levels in order, A1, A5, A9, B1 … Z9.
const ORDER = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].flatMap((l) => [
  `${l}1`,
  `${l}5`,
  `${l}9`,
]);

// The campaign score after all 78 levels won at once: 26 letters of 2,000 + 2,000 + 1,700.
const TOTAL = ORDER.reduce((sum, skill) => sum + wonScore(Number(skill[1])), 0);

const FRAME_MS = 16;

// The level screen's accessible name for level `n` cleared on its first tick with `?won=1`.
function wonLevelLabel(n: number, total: number): string {
  const skill = ORDER[n - 1];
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

// The celebration screen's accessible name after a campaign won at once, with "New best!" or
// without.
function celebrationLabel(newBest: boolean): string {
  return [
    "CAMPAIGN COMPLETE",
    "Levels cleared 78",
    "Enemies killed 0",
    "Nests destroyed 0",
    "Time 0:00",
    "Shots fired 0",
    `Total points ${TOTAL}`,
    ...(newBest ? ["New best!"] : []),
    "PRESS SPACE TO CONTINUE",
  ].join("; ");
}

function campaignLine(best: number): string {
  return `Space: campaign A1 to Z9, best ${best}`;
}

// Presses a key and lets the page draw a few frames on the fake clock.
async function pressOnClock(page: Page, key: string): Promise<Shown> {
  await page.keyboard.press(key);
  await page.clock.runFor(50);
  return shown(page);
}

// On the title of a page opened with `?won=1` on the fake clock: Space starts a campaign, and
// Space on each level screen the next level, up to Z9, whose key has just been pressed when
// this returns. Checks each level screen on the way.
async function playToZ9(page: Page): Promise<void> {
  await page.keyboard.press("Space");
  let total = 0;
  for (let n = 1; n < 78; n++) {
    // The level is cleared on its first tick, within a few frames.
    await page.clock.runFor(50);
    // The 600 ms after the clear, then the level screen's first frames, from which its time
    // counts, and past the 500 ms after which Space acts.
    await page.clock.fastForward(700);
    await page.clock.runFor(50);
    await page.clock.fastForward(600);
    await page.clock.runFor(FRAME_MS);
    total += wonScore(Number(ORDER[n - 1][1]));
    const now = await shown(page);
    expect(now.screen, `after level ${n}: ${now.label}`).toBe("level");
    expect(now.label).toBe(wonLevelLabel(n, total));
    await page.keyboard.press("Space");
  }
}

// Runs the page frame by frame until it shows `screen`, for up to `frames` frames, and returns
// what it shows then.
async function until(
  page: Page,
  screen: Shown["screen"],
  frames: number,
): Promise<Shown> {
  let now = await shown(page);
  for (let frame = 0; frame < frames && now.screen !== screen; frame++) {
    await page.clock.runFor(FRAME_MS);
    now = await shown(page);
  }
  expect(now.screen, now.label).toBe(screen);
  return now;
}

// The keys under which the page's storage holds `value`.
function keysHolding(page: Page, value: string): Promise<string[]> {
  return page.evaluate((wanted) => {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key !== null && localStorage.getItem(key) === wanted) keys.push(key);
    }
    return keys;
  }, value);
}

// ===========================================================================================

test.describe("2.11 Campaign / 3.4 Celebration screen: a campaign played through Z9 with ?won=1", () => {
  test.setTimeout(300_000);

  test("Z9 leads to the celebration screen with the campaign's totals and New best!, which stores the best campaign score; Space before 500 ms does nothing and then leads to the start screen", async ({
    page,
  }) => {
    expect(TOTAL).toBe(26 * (2000 + 2000 + 1700));
    const errors = await openTitleWithClock(page, "/?won=1");
    expect((await shown(page)).label.split("; ").at(-1)).toBe(campaignLine(0));
    await playToZ9(page);

    // Z9, level 78, is cleared on its first tick; its HUD shows the campaign level.
    const z9 = await until(page, "playing", 5);
    expect(z9.label).toMatch(/\bZ9 78\/78\b/);
    // After the 600 ms of the cleared level, the celebration screen instead of a level screen.
    const celebration = await until(page, "celebration", 60);
    expect(celebration.label).toBe(celebrationLabel(true));

    // The best campaign score is stored when the screen shows.
    expect(await keysHolding(page, String(TOTAL))).not.toEqual([]);

    // Space and Enter do nothing before 500 ms; other keys do nothing at all.
    for (const key of ["Space", "Enter", "p", "q", "r", "a", "5", "ArrowUp"]) {
      await page.keyboard.press(key);
      const now = await shown(page);
      expect(now.screen, `${key}: ${now.label}`).toBe("celebration");
    }
    await page.clock.runFor(300);
    for (const key of ["Space", "Enter"]) {
      await page.keyboard.press(key);
      expect((await shown(page)).screen, key).toBe("celebration");
    }
    await page.clock.runFor(300);
    for (const key of ["p", "r", "q", "a", "5", "ArrowUp"]) {
      const now = await pressOnClock(page, key);
      expect(now.screen, `${key}: ${now.label}`).toBe("celebration");
      expect(now.label).toBe(celebrationLabel(true));
    }

    // From 500 ms on, Space goes to the start screen.
    const start = await pressOnClock(page, "Space");
    expect(start.screen, start.label).toBe("start");
    const title = await pressOnClock(page, "Space");
    expect(title.screen, title.label).toBe("title");
    expect(title.label.split("; ").at(-1)).toBe(campaignLine(TOTAL));

    // The best campaign score survives a reload.
    await page.reload();
    await leaveStartOnClock(page);
    const again = await shown(page);
    expect(again.screen).toBe("title");
    expect(again.label.split("; ").at(-1)).toBe(campaignLine(TOTAL));
    expect(errors).toEqual([]);
  });
});
