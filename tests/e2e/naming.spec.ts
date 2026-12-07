import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { levelBonus } from "../../src/core/score";
import { createGame } from "../../src/core/state";
import {
  canvasLabel,
  leaveStartOnClock,
  OPEN_MS,
  openWithClock,
} from "./canvas";
import { quietSeeds } from "./game";
import { openTitle, shown, startToTitle, waitFor, type Shown } from "./screens";
import { audioRenders, expectHeardMore, listen, play } from "./sound";

// Spec 1.1, 3 and 9.1 WP 19: the new names, with no change in behaviour.
//
// - The page title, in the browser's window or tab, is "Vermaze 82" (3), and the title
//   screen's line, repeated in the canvas's accessible name, is "Vermaze 82 vX.Y.Z".
// - The HUD says "Nests" for the nests left (3).
// - Stored values (the best score per skill level, the last skill level started and mute,
//   2.7 and 3) are kept under keys that begin with `vermaze-82.`. Values stored by earlier
//   versions under `snipes-web.` keys are not read, so best scores, the last skill level and
//   mute start afresh (1.1).
//
// Where exactly under `vermaze-82.` the game stores each value, and the value it writes for
// muted, are its own: a test finds them in local storage. Each test starts with empty storage
// (a new browser context).

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as {
  version: string;
};

const NEW_PREFIX = "vermaze-82.";
const OLD_PREFIX = "snipes-web.";

// Spec 2.6: the lives for digits 1 to 9.
const LIVES = [5, 5, 5, 5, 5, 4, 4, 3, 2];

// The score of a game won on its first tick (`?won=1`, 4.3) at a skill level with digit
// `digit`: no points, only the bonus for the digit's lives after 1 tick (2.7).
function wonScore(digit: number): number {
  return levelBonus(LIVES[digit - 1], 1);
}

// Every entry in the page's local storage.
function stored(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const entries: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const value = key === null ? null : localStorage.getItem(key);
      if (key !== null && value !== null) entries[key] = value;
    }
    return entries;
  });
}

// The keys of `entries` whose value contains `text`.
function keysHolding(entries: Record<string, string>, text: string): string[] {
  return Object.keys(entries).filter((key) => entries[key].includes(text));
}

// The entries of `after` that are new or changed since `before`.
function changed(
  before: Record<string, string>,
  after: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(after).filter(([key, value]) => before[key] !== value),
  );
}

// Presses a key and lets the page draw a few frames on the fake clock.
async function pressOnClock(page: Page, key: string): Promise<Shown> {
  await page.keyboard.press(key);
  await page.clock.runFor(50);
  return shown(page);
}

// Holds D, which fires to the right, for `time` ms of page time, then lets it go.
async function fireFor(page: Page, time: number): Promise<void> {
  await page.keyboard.down("KeyD");
  await play(page, time);
  await page.keyboard.up("KeyD");
}

test.describe("1.1 Naming / 3 Presentation: the page title and the title screen", () => {
  test('the page title is "Vermaze 82"', async ({ page }) => {
    const errors = await openTitle(page, "/");
    await expect(page).toHaveTitle("Vermaze 82");
    expect(errors).toEqual([]);
  });

  test('the title screen\'s accessible name starts with "Vermaze 82 v" and the version', async ({
    page,
  }) => {
    const errors = await openTitle(page, "/");
    const label = await canvasLabel(page);
    expect(label.startsWith("Vermaze 82 v"), label).toBe(true);
    expect(label.startsWith(`Vermaze 82 v${version}`), label).toBe(true);
    await expect(
      page.getByRole("img", { name: `Vermaze 82 v${version}` }),
    ).toBeVisible();
    expect(label).not.toMatch(/snipe|hive/i);
    expect(errors).toEqual([]);
  });
});

test.describe("1.1 Naming / 3 Presentation: the HUD", () => {
  test('says "Nests" for the nests left, with no hives or snipes', async ({
    page,
  }) => {
    const seed = quietSeeds(1)[0];
    const game = createGame(seed);
    const errors = await openWithClock(page, `/?seed=${seed}`);
    const hud = await shown(page);
    expect(hud.screen, hud.label).toBe("playing");
    const nests = /\bNests\b:?\s*(\d+)/.exec(hud.label);
    expect(nests, hud.label).not.toBeNull();
    expect(Number(nests?.[1])).toBe(game.nests.length);
    expect(hud.label).not.toMatch(/hive|snipe/i);
    expect(errors).toEqual([]);
  });
});

test.describe("1.1 Naming: stored values are kept under vermaze-82. keys", () => {
  test("after a game and a mute, the best score, the last skill level and mute are under vermaze-82. keys, and none under snipes-web.", async ({
    page,
  }) => {
    const errors = await openTitle(page, "/?won=1");
    // A skill level other than the A1 shown at first, so that its value is the game's.
    for (const key of ["k", "4"]) await page.keyboard.press(key);
    await expect.poll(async () => (await shown(page)).skill).toBe("K4");
    await page.keyboard.press("Enter");
    const won = await waitFor(page, "won");
    expect(won.score).toBe(wonScore(4));
    expect(won.newBest).toBe(true);

    const afterGame = await stored(page);
    // M on the won screen mutes (2.8, 3.2), and stores mute.
    await page.keyboard.press("m");
    await expect
      .poll(async () => Object.keys(changed(afterGame, await stored(page))))
      .not.toEqual([]);
    const afterMute = await stored(page);
    const all = Object.keys(afterMute);

    const best = keysHolding(afterGame, String(wonScore(4)));
    const skill = keysHolding(afterGame, "K4");
    const mute = Object.keys(changed(afterGame, afterMute));
    expect(best, "the best score was not stored").not.toEqual([]);
    expect(skill, "the skill level was not stored").not.toEqual([]);
    expect(mute, "mute was not stored").not.toEqual([]);
    for (const key of [...best, ...skill, ...mute]) {
      expect(key.startsWith(NEW_PREFIX), key).toBe(true);
    }
    expect(all.filter((key) => key.startsWith(OLD_PREFIX))).toEqual([]);

    // And they are read back from there: after a reload the title shows the skill level
    // and its best.
    await page.reload();
    const title = await startToTitle(page);
    expect(title.skill).toBe("K4");
    expect(title.best).toBe(wonScore(4));
    expect(
      Object.keys(await stored(page)).filter((key) =>
        key.startsWith(OLD_PREFIX),
      ),
    ).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("a best score and skill level stored under snipes-web. keys before the page loads change nothing on the title", async ({
    page,
  }) => {
    const errors = await openTitle(page, "/");
    await page.evaluate(() => {
      localStorage.setItem("snipes-web.best.A1", "12345");
      localStorage.setItem("snipes-web.best.K4", "777");
      localStorage.setItem("snipes-web.skill", "K4");
      localStorage.setItem("snipes-web.mute", "on");
    });
    await page.reload();
    const title = await startToTitle(page);
    // The skill level starts afresh at A1, with a best of 0.
    expect(title.skill).toBe("A1");
    expect(title.best).toBe(0);
    // Typing K4 shows its best, which is 0 too.
    for (const key of ["k", "4"]) await page.keyboard.press(key);
    await expect.poll(async () => (await shown(page)).skill).toBe("K4");
    expect((await shown(page)).best).toBe(0);
    expect(errors).toEqual([]);
  });

  test("a game won after old snipes-web. values were stored is a new best, stored under vermaze-82.", async ({
    page,
  }) => {
    const errors = await openTitle(page, "/?won=1");
    await page.evaluate(() => {
      localStorage.setItem("snipes-web.best.A1", "999999");
    });
    await page.reload();
    await startToTitle(page);
    await page.keyboard.press("Enter");
    const won = await waitFor(page, "won");
    expect(won.score).toBe(wonScore(1));
    expect(won.best).toBe(wonScore(1));
    expect(won.newBest).toBe(true);
    const entries = await stored(page);
    // The old value is left as it was, and not read.
    expect(entries["snipes-web.best.A1"]).toBe("999999");
    const best = keysHolding(entries, String(wonScore(1))).filter(
      (key) => !key.startsWith(OLD_PREFIX),
    );
    expect(best).not.toEqual([]);
    for (const key of best) expect(key.startsWith(NEW_PREFIX), key).toBe(true);
    expect(errors).toEqual([]);
  });

  test("the game's own muted value stored under snipes-web.mute before the page loads does not mute the sound", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    test.skip(
      !(await audioRenders(page)),
      "This browser plays no Web Audio here",
    );
    await listen(page);
    const seed = quietSeeds(1)[0];
    const errors = await openWithClock(page, `/?seed=${seed}`);
    // Sound is on at first; M mutes and stores the game's own muted value.
    await fireFor(page, 1000);
    await expectHeardMore(page, 0, "the Vermazer's shots were not heard");
    const before = await stored(page);
    expect((await pressOnClock(page, "m")).screen).toBe("playing");
    const muted = changed(before, await stored(page));
    const values = [...new Set(Object.values(muted))];
    expect(values.length, "M stored no single muted value").toBe(1);
    const [own] = values;
    for (const key of Object.keys(muted)) {
      expect(key.startsWith(NEW_PREFIX), key).toBe(true);
    }

    // Storage now holds only the old key, with that value and with the value earlier
    // versions wrote for muted: sound starts on.
    for (const value of [...new Set([own, "on"])]) {
      await page.evaluate((v) => {
        localStorage.clear();
        localStorage.setItem("snipes-web.mute", v);
      }, value);
      await page.reload();
      await leaveStartOnClock(page);
      expect((await shown(page)).screen).toBe("title");
      expect((await pressOnClock(page, "Enter")).screen).toBe("playing");
      await play(page, OPEN_MS);
      await fireFor(page, 1000);
      await expectHeardMore(
        page,
        0,
        `sound did not start on with "${value}" stored under snipes-web.mute`,
      );
    }
    expect(errors).toEqual([]);
  });
});
