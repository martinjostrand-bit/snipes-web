import { expect, test, type Page } from "@playwright/test";
import { canvasLabel, collectErrors, open, START_LINE } from "./canvas";
import { quietSeeds } from "./game";
import { audioRenders, expectHeardMore, heard, listen, quiet } from "./sound";

// Spec 3.2, 4.3 and 9.1 WP 23 and WP 24: the sound preview.
//
// With `?preview=sounds` the page shows, instead of the game, the lines "1 vermazerShot",
// "2 mazeratShot", "3 mazeratHit" and "4 nestExplosion" on the game's dark background, which
// joined by "; " are also the canvas's accessible name. Pressing the digit key 1, 2, 3 or 4, on
// a key press and not its auto-repeat, plays that sound as in 3.2, whatever the stored mute;
// other keys do nothing.
//
// What the page plays is heard at its Web Audio destination (sound.ts). The page makes its
// audio context on the first key press the browser lets start sound (3.2), and the tap is
// ready a moment after that, so the first sound played may be missed: the first sound of a
// test is played by pressing its key until it is heard. These tests run on the wall clock (no
// fake clock).
//
// The game's dark background is the background of the sprite preview (`?preview=sprites`,
// 4.3): the most common pixel of its canvas.

const PREVIEW = "/?preview=sounds";
const LINES = [
  "1 vermazerShot",
  "2 mazeratShot",
  "3 mazeratHit",
  "4 nestExplosion",
];
const LABEL = LINES.join("; ");
const NO_AUDIO = "This browser plays no Web Audio here";

// The most common pixel of the canvas, and how many other pixels it has.
function background(page: Page): Promise<{ pixel: number; others: number }> {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) throw new Error("No canvas with a 2D context");
    const counts = new Map<number, number>();
    const pixels = new Uint32Array(
      ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer,
    );
    for (const p of pixels) counts.set(p, (counts.get(p) ?? 0) + 1);
    let pixel = 0;
    let most = -1;
    for (const [p, n] of counts) {
      if (n > most) {
        most = n;
        pixel = p;
      }
    }
    return { pixel, others: pixels.length - most };
  });
}

// Opens the sound preview and waits for its lines.
async function openPreview(page: Page): Promise<string[]> {
  const errors = collectErrors(page);
  await page.goto(PREVIEW);
  await expect.poll(() => canvasLabel(page)).toBe(LABEL);
  return errors;
}

// Presses `key` until what the page plays is heard, at most 5 times; for the first sound of a
// page, which the tap may miss (see above).
async function pressUntilHeard(page: Page, key: string): Promise<void> {
  const before = await heard(page);
  for (let attempt = 0; attempt < 5; attempt++) {
    await page.keyboard.press(key);
    try {
      await expect
        .poll(() => heard(page), { timeout: 1500 })
        .toBeGreaterThan(before);
      return;
    } catch {
      await quiet(page);
    }
  }
  throw new Error(`${key} played nothing that was heard`);
}

// Each of 1, 2, 3 and 4, pressed once after the page has played a sound, is heard.
async function expectEachDigitHeard(page: Page): Promise<void> {
  await pressUntilHeard(page, "Digit1");
  for (const key of ["Digit2", "Digit3", "Digit4", "Digit1"]) {
    const before = await quiet(page);
    await page.keyboard.press(key);
    await expectHeardMore(page, before, `${key} played nothing`);
  }
}

test.describe("4.3 Game loop and determinism: ?preview=sounds", () => {
  test("shows the four lines, as the canvas's accessible name, on the game's dark background, and not the game", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.goto("/?preview=sprites");
    await expect.poll(() => canvasLabel(page)).not.toBe("");
    const dark = (await background(page)).pixel;

    await page.goto(PREVIEW);
    await expect.poll(() => canvasLabel(page)).toBe(LABEL);
    expect(await canvasLabel(page)).not.toContain(START_LINE);
    // Its lines are drawn: the canvas is not one colour.
    await expect
      .poll(async () => (await background(page)).others)
      .toBeGreaterThan(0);
    expect((await background(page)).pixel).toBe(dark);

    // It stays on its lines: the start screen's Space and Enter do not leave it.
    for (const key of ["Space", "Enter", "Escape"]) {
      await page.keyboard.press(key);
    }
    await page.waitForTimeout(300);
    expect(await canvasLabel(page)).toBe(LABEL);
    expect(errors).toEqual([]);
  });

  test("pressing 1, 2, 3 and 4 each plays its sound, with no errors", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    test.skip(!(await audioRenders(page)), NO_AUDIO);
    await listen(page);
    const errors = await openPreview(page);
    await expectEachDigitHeard(page);
    expect(await canvasLabel(page)).toBe(LABEL);
    expect(errors).toEqual([]);
  });

  test("1, 2, 3 and 4 play their sounds also with the game's muted value stored", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    test.skip(!(await audioRenders(page)), NO_AUDIO);
    // M in a game stores the game's own muted value (3.2); whatever it stores is kept.
    await open(page, `/?seed=${quietSeeds(1)[0]}`);
    const stored = (): Promise<Record<string, string>> =>
      page.evaluate(() => {
        const entries: Record<string, string> = {};
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key !== null) entries[key] = localStorage.getItem(key) ?? "";
        }
        return entries;
      });
    const before = await stored();
    await page.keyboard.press("m");
    await expect
      .poll(async () => JSON.stringify(await stored()))
      .not.toBe(JSON.stringify(before));
    const muted = await stored();

    await listen(page);
    const errors = await openPreview(page);
    expect(await stored()).toMatchObject(muted);
    await expectEachDigitHeard(page);
    expect(errors).toEqual([]);
  });

  test("other keys do nothing: nothing is heard and the lines stay", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    test.skip(!(await audioRenders(page)), NO_AUDIO);
    await listen(page);
    const errors = await openPreview(page);
    // A sound first, so that a page that plays nothing at all does not pass.
    await pressUntilHeard(page, "Digit3");
    const before = await quiet(page);
    for (const key of [
      "Digit5",
      "Digit0",
      "Digit9",
      "KeyM",
      "KeyA",
      "KeyD",
      "KeyW",
      "Space",
      "Enter",
      "Escape",
      "ArrowUp",
      "Numpad5",
    ]) {
      await page.keyboard.press(key);
    }
    expect(await quiet(page), "another key played a sound").toBe(before);
    expect(await canvasLabel(page)).toBe(LABEL);
    // The digits still play.
    await page.keyboard.press("Digit2");
    await expectHeardMore(page, before, "2 played nothing after other keys");
    expect(errors).toEqual([]);
  });

  test("a held digit plays once: its auto-repeat plays nothing", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    test.skip(!(await audioRenders(page)), NO_AUDIO);
    await listen(page);
    const errors = await openPreview(page);
    await pressUntilHeard(page, "Digit2");
    for (const key of ["Digit1", "Digit2", "Digit3", "Digit4"]) {
      const before = await quiet(page);
      // Held: the first keydown plays; Playwright sends a keydown with `repeat` set for each
      // further `down` of a key already down, as a key held long enough to repeat.
      await page.keyboard.down(key);
      await expectHeardMore(page, before, `${key} played nothing`);
      const once = await quiet(page);
      for (let i = 0; i < 3; i++) {
        await page.keyboard.down(key);
        await page.waitForTimeout(50);
      }
      expect(await quiet(page), `${key}'s auto-repeat played a sound`).toBe(
        once,
      );
      await page.keyboard.up(key);
    }
    expect(errors).toEqual([]);
  });
});

test.describe("3.2 Sound: nestExplosion in ?preview=sounds", () => {
  test("key 4 plays nestExplosion: pressed first on the page, it is heard", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    test.skip(!(await audioRenders(page)), NO_AUDIO);
    await listen(page);
    const errors = await openPreview(page);
    expect(await canvasLabel(page)).toContain("4 nestExplosion");
    await pressUntilHeard(page, "Digit4");
    // Pressed again once it has played, it is heard again.
    const before = await quiet(page);
    await page.keyboard.press("Digit4");
    await expectHeardMore(page, before, "4 played nothing");
    expect(await canvasLabel(page)).toBe(LABEL);
    expect(errors).toEqual([]);
  });
});
