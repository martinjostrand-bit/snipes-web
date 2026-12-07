import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { levelBonus } from "../../src/core/score";
import {
  canvasLabel,
  collectErrors,
  countColours,
  logoPixels,
  OPEN_MS,
  STRAY_LOGO_PIXELS,
} from "./canvas";
import { quietSeeds } from "./game";
import { openTitle, shown, startToTitle, waitFor, type Shown } from "./screens";
import { audioRenders, expectHeardMore, listen, play, quiet } from "./sound";

// Spec 2.8, 3, 3.1 and 9.1 WP 22: the start screen.
//
// - The page opens on the start screen, and Esc on the won and game-over screens returns to
//   it. Space or Enter goes on to the title, on a key press, not on its auto-repeat; the key
//   press that left the start screen does not also act on the title. Every other key, M
//   included, does nothing there, and the start screen makes no sound.
// - Its accessible name is its text lines joined by "; ", starting with "MUTANT SNIPER MAZE
//   RATS · vX.Y.Z", then "PRESS SPACE TO START" and the three lines below it. It does not
//   contain "Vermaze 82", which names the title.
// - It is drawn in a 680 x 460 reference frame scaled uniformly to the largest size that fits
//   the window and centred in it; the rest of the window is #05070d. Its border is two rounded
//   rectangles stroked in #3a5bd9, 2 px wide, 14 and 20 px in from the frame's edges.
// - Its time starts from 0 each time it is shown: each logo cell fades in over 250 ms from its
//   own random time from 0 to 1,500 ms, so no cell is fully shown before 250 ms, and all are by
//   1,750 ms. The logo's depth blocks (#123d1f) and arrow tiles (#0b2614) have colours nothing
//   else has (canvas.ts: logoPixels), apart from a few anti-aliased pixels of fading head cells
//   (canvas.ts: STRAY_LOGO_PIXELS).
// - The title it leads to shows the skill level last shown on the page (3).
//
// Tests that need the start screen's time run the page on Playwright's fake clock (canvas.ts),
// whose frames come every 16 ms of page time. Each test starts with empty storage (a new
// browser context).

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as {
  version: string;
};

const START_LABEL = [
  `MUTANT SNIPER MAZE RATS · v${version}`,
  "PRESS SPACE TO START",
  "© 2026 Martin Strand · Specification: Martin Strand · Code: Claude",
  "Open source under the MIT License",
  "A tribute to Snipes (1982, SuperSet Software)",
].join("; ");

// Spec 2.6: the lives for digits 1 to 9.
const LIVES = [5, 5, 5, 5, 5, 4, 4, 3, 2];

// The score of a game won on its first tick (`?won=1`, 4.3) at a skill level with digit
// `digit`: no points, only the bonus for the digit's lives after 1 tick (2.7).
function wonScore(digit: number): number {
  return levelBonus(LIVES[digit - 1], 1);
}

// The end screens' hint names the start screen for Esc, not the title (3, WP 22).
const ESC_TO_START = /\besc\b[^;]*\bstart\b/i;
const ESC_TO_TITLE = /\besc\b[^;]*\btitle\b/i;

// Opens the page at `path` on the fake clock, paused (canvas.ts), without running it.
async function openOnClock(page: Page, path: string): Promise<string[]> {
  const errors = collectErrors(page);
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.goto(path);
  return errors;
}

// Presses a key and lets the page draw a few frames on the fake clock.
async function pressOnClock(page: Page, key: string): Promise<Shown> {
  await page.keyboard.press(key);
  await page.clock.runFor(50);
  return shown(page);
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

// --- The window, from a screenshot ---------------------------------------------------------

type Rgb = readonly [number, number, number];

// The colours of the window's pixels along the row through CSS pixel `y` and along the column
// through CSS pixel `x`, from a screenshot of the page. The screenshot has `ratio` device
// pixels to a CSS pixel (2 in the tests' WebKit, 1 in the others), so pixel i along a line
// covers CSS pixels i / ratio to (i + 1) / ratio.
async function windowLines(
  page: Page,
  x: number,
  y: number,
): Promise<{ row: Rgb[]; column: Rgb[]; ratio: number }> {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ({ data, at }) => {
      const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No 2D context");
      ctx.drawImage(bitmap, 0, 0);
      const ratio = bitmap.width / window.innerWidth;
      const pixels = (
        sx: number,
        sy: number,
        w: number,
        h: number,
      ): [number, number, number][] => {
        const d = ctx.getImageData(sx, sy, w, h).data;
        const out: [number, number, number][] = [];
        for (let i = 0; i < d.length; i += 4)
          out.push([d[i], d[i + 1], d[i + 2]]);
        return out;
      };
      return {
        row: pixels(0, Math.floor((at.y + 0.5) * ratio), canvas.width, 1),
        column: pixels(Math.floor((at.x + 0.5) * ratio), 0, 1, canvas.height),
        ratio,
      };
    },
    { data: png, at: { x, y } },
  );
}

// The colour of the window's CSS pixel `x` along a row from windowLines.
function at(row: readonly Rgb[], ratio: number, x: number): Rgb {
  return row[Math.floor((x + 0.5) * ratio)];
}

function rgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function near(a: Rgb, b: Rgb, tolerance: number): boolean {
  return a.every((v, i) => Math.abs(v - b[i]) <= tolerance);
}

// The middles of the runs of pixels along `line` that show `colour` (nearly).
function runs(line: readonly Rgb[], colour: string): number[] {
  const want = rgb(colour);
  const middles: number[] = [];
  let from = -1;
  line.forEach((p, i) => {
    const on = near(p, want, 24);
    if (on && from < 0) from = i;
    if (!on && from >= 0) {
      middles.push((from + i) / 2);
      from = -1;
    }
  });
  if (from >= 0) middles.push((from + line.length) / 2);
  return middles;
}

// Spec 3.1: where the border's lines cross the window's middle row and column, in a window of
// `width` x `height`: the frame's scale and offset (worked out here, as 3.1 states them), and
// the lines' centres 14 and 20 reference pixels in from each edge of the frame.
function borderLines(width: number, height: number) {
  const scale = Math.min(width / 680, height / 460);
  const x = (width - 680 * scale) / 2;
  const y = (height - 460 * scale) / 2;
  return {
    across: [x + 14 * scale, x + 20 * scale, x + 660 * scale, x + 666 * scale],
    down: [y + 14 * scale, y + 20 * scale, y + 440 * scale, y + 446 * scale],
    // A pixel of the window outside the frame: beside it, or else below it.
    outside:
      x > 4
        ? { x: Math.floor(x / 2), y: Math.floor(height / 2) }
        : {
            x: Math.floor(width / 2),
            y: Math.floor((y + 460 * scale + height) / 2),
          },
  };
}

// The border lines seen along the window's middle row and middle column: the first two and the
// last two runs of #3a5bd9 along each (nothing else on the start screen has that colour).
async function seenBorder(
  page: Page,
  width: number,
  height: number,
): Promise<{ across: number[]; down: number[] }> {
  const { row, column, ratio } = await windowLines(
    page,
    Math.floor(width / 2),
    Math.floor(height / 2),
  );
  // In CSS pixels.
  const pick = (middles: number[]): number[] =>
    (middles.length < 4
      ? middles
      : [...middles.slice(0, 2), ...middles.slice(-2)]
    ).map((m) => m / ratio);
  return {
    across: pick(runs(row, "#3a5bd9")),
    down: pick(runs(column, "#3a5bd9")),
  };
}

// ===========================================================================================

test.describe("3.1 Start screen: the page opens on it", () => {
  test("with its accessible name: the subtitle and version, PRESS SPACE TO START and the three lines below, without Vermaze 82", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.goto("/");
    await expect.poll(() => canvasLabel(page)).toBe(START_LABEL);
    await expect(
      page.getByRole("img", { name: START_LABEL, exact: true }),
    ).toBeVisible();
    expect(await canvasLabel(page)).not.toContain("Vermaze 82");
    expect((await shown(page)).screen).toBe("start");
    // It stays there, with the same name, while it is animated.
    await page.waitForTimeout(2500);
    expect(await canvasLabel(page)).toBe(START_LABEL);
    expect(errors).toEqual([]);
  });

  test("showing #3a5bd9 (border), #35e0ff (82, bar, text), #8dffa6 (arrows) and #e8eef5 (the Vermazer) pixels", async ({
    page,
  }) => {
    const errors = await openOnClock(page, "/");
    await page.clock.runFor(2000);
    expect(await canvasLabel(page)).toBe(START_LABEL);
    const colours = ["#3a5bd9", "#35e0ff", "#8dffa6", "#e8eef5"];
    const counts = await countColours(page, colours);
    colours.forEach((colour, i) => {
      expect(counts[i], `${colour} pixels`).toBeGreaterThan(0);
    });
    expect(errors).toEqual([]);
  });

  test("its logo cells fade in from time 0: none is fully shown in the first 250 ms, all are by the intro's end at 1,750 ms, while everything else is shown from time 0", async ({
    page,
  }) => {
    const errors = await openOnClock(page, "/");
    await page.clock.runFor(100);
    expect(await canvasLabel(page)).toBe(START_LABEL);
    expect(
      await logoPixels(page),
      "a logo cell was fully shown at once",
    ).toBeLessThanOrEqual(STRAY_LOGO_PIXELS);
    const [border, arrows, body] = await countColours(page, [
      "#3a5bd9",
      "#8dffa6",
      "#e8eef5",
    ]);
    expect(border, "the border").toBeGreaterThan(0);
    expect(arrows, "the Mazerats' arrows").toBeGreaterThan(0);
    expect(body, "the Vermazer").toBeGreaterThan(0);

    await page.clock.runFor(1900);
    const full = await logoPixels(page);
    expect(full, "the logo did not fade in").toBeGreaterThan(0);
    // After the intro the logo no longer changes.
    await page.clock.runFor(3000);
    expect(await logoPixels(page)).toBe(full);
    expect(errors).toEqual([]);
  });

  test("it is scaled to fit the window and centred, at 1280 x 720 and after the window changes size, with #05070d around it", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/");
    await expect.poll(() => canvasLabel(page)).toBe(START_LABEL);
    for (const [width, height] of [
      [1280, 720],
      [900, 900],
      [1600, 700],
    ]) {
      await page.setViewportSize({ width, height });
      const want = borderLines(width, height);
      await expect
        .poll(
          async () => {
            const seen = await seenBorder(page, width, height);
            return (
              seen.across.length === 4 &&
              seen.down.length === 4 &&
              seen.across.every(
                (x, i) => Math.abs(x - want.across[i]) <= 1.5,
              ) &&
              seen.down.every((y, i) => Math.abs(y - want.down[i]) <= 1.5)
            );
          },
          {
            message: `the border in a window of ${width} x ${height}`,
            timeout: 10_000,
          },
        )
        .toBe(true);
      const { row, ratio } = await windowLines(page, 0, want.outside.y);
      const around = at(row, ratio, want.outside.x);
      expect(
        near(around, rgb("#05070d"), 3),
        `outside the frame in a window of ${width} x ${height}: ${around.join(", ")}`,
      ).toBe(true);
    }
    expect(errors).toEqual([]);
  });
});

test.describe("3.1 Start screen / 2.8 Controls: keys on the start screen", () => {
  test("M, letters, digits, Esc and the game's keys do nothing there, and store nothing", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.goto("/");
    await expect.poll(() => canvasLabel(page)).toBe(START_LABEL);
    for (const key of [
      "m",
      "Shift+KeyM",
      "M",
      "a",
      "Shift+KeyZ",
      "p",
      "r",
      "Digit5",
      "9",
      "0",
      "Escape",
      "ArrowUp",
      "ArrowLeft",
      "KeyW",
      "KeyD",
      "Minus",
    ]) {
      await page.keyboard.press(key);
      await page.waitForTimeout(50);
      expect(await canvasLabel(page), key).toBe(START_LABEL);
    }
    // Held keys too: an arrow key and a fire key.
    await page.keyboard.down("ArrowRight");
    await page.keyboard.down("KeyS");
    await page.waitForTimeout(500);
    await page.keyboard.up("KeyS");
    await page.keyboard.up("ArrowRight");
    expect(await canvasLabel(page)).toBe(START_LABEL);
    expect(await stored(page), "M or a key stored something").toEqual({});

    // The title it leads to shows A1: the letters and digits typed there did not count.
    const title = await startToTitle(page);
    expect(title.skill).toBe("A1");
    expect(title.best).toBe(0);
    expect(errors).toEqual([]);
  });

  test("nothing is heard there, and M there does not mute: a game started after it is heard", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    test.skip(
      !(await audioRenders(page)),
      "This browser plays no Web Audio here",
    );
    await listen(page);
    // A quiet seed (game.ts): in its first minute, the only sounds are the Vermazer's shots.
    const errors = await openOnClock(page, `/?seed=${quietSeeds(1)[0]}`);
    await play(page, 500);
    expect((await shown(page)).screen).toBe("start");
    // Three presses of M: if each toggled mute, the game below would be muted.
    for (const key of ["m", "Shift+KeyM", "m", "a", "5", "KeyD", "ArrowUp"]) {
      expect((await pressOnClock(page, key)).screen, key).toBe("start");
    }
    await page.keyboard.down("KeyD");
    await play(page, 1500);
    await page.keyboard.up("KeyD");
    expect(await quiet(page), "a sound was heard on the start screen").toBe(0);

    expect((await pressOnClock(page, "Space")).screen).toBe("title");
    expect((await pressOnClock(page, "Enter")).screen).toBe("playing");
    await play(page, OPEN_MS);
    await page.keyboard.down("KeyD");
    await play(page, 1000);
    await page.keyboard.up("KeyD");
    await expectHeardMore(
      page,
      0,
      "the game's shots were not heard after M on the start screen",
    );
    expect(errors).toEqual([]);
  });

  for (const key of ["Space", "Enter"]) {
    test(`${key} goes to the title, and does not also act there, even held down`, async ({
      page,
    }) => {
      const errors = collectErrors(page);
      // With ?won=1 (4.3) a game started by mistake would be won at once.
      await page.goto("/?won=1");
      await waitFor(page, "start");
      await page.keyboard.down(key);
      const title = await waitFor(page, "title");
      expect(title.skill).toBe("A1");
      // Auto-repeats of the held key.
      for (let i = 0; i < 3; i++) await page.keyboard.down(key);
      await page.waitForTimeout(300);
      expect((await shown(page)).screen, `${key} held`).toBe("title");
      await page.keyboard.up(key);
      await page.waitForTimeout(100);
      expect((await shown(page)).screen).toBe("title");
      // A new press of Enter starts a game.
      await page.keyboard.press("Enter");
      expect((await waitFor(page, "won")).score).toBe(wonScore(1));
      expect(errors).toEqual([]);
    });
  }

  test("auto-repeats of Space and Enter held since an end screen do not leave the start screen; a new press does", async ({
    page,
  }) => {
    const errors = await openTitle(page, "/?won=1");
    await page.keyboard.press("Enter");
    expect((await waitFor(page, "won")).newBest).toBe(true);
    // Enter held on the won screen plays again; Space held there does nothing. The new game
    // is won on its first tick, in a later frame, with no new best: only the won screen of
    // that game has both (the playing screen's label has no new best either).
    await page.keyboard.down("Enter");
    await expect
      .poll(
        async () => {
          const now = await shown(page);
          return now.screen === "won" && !now.newBest;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    await page.keyboard.down("Space");
    expect((await shown(page)).screen).toBe("won");
    // Esc, with both still held, goes to the start screen; their auto-repeats do nothing there.
    await page.keyboard.press("Escape");
    await waitFor(page, "start");
    for (let i = 0; i < 3; i++) {
      await page.keyboard.down("Enter");
      await page.keyboard.down("Space");
    }
    await page.waitForTimeout(300);
    expect(
      await canvasLabel(page),
      "an auto-repeat left the start screen",
    ).toBe(START_LABEL);
    await page.keyboard.up("Enter");
    await page.keyboard.up("Space");
    await page.keyboard.press("Enter");
    expect((await waitFor(page, "title")).skill).toBe("A1");
    expect(errors).toEqual([]);
  });
});

test.describe("3 / 3.1 Start screen: Esc on the won screen returns to it", () => {
  test("the won screen's hint names the start screen for Esc; Esc goes there, and Space or Enter to the title, which shows the skill level just played", async ({
    page,
  }) => {
    const errors = await openTitle(page, "/?won=1");
    for (const key of ["k", "4"]) await page.keyboard.press(key);
    await expect.poll(async () => (await shown(page)).skill).toBe("K4");
    await page.keyboard.press("Enter");
    const won = await waitFor(page, "won");
    expect(won.score).toBe(wonScore(4));
    expect(won.label).toMatch(ESC_TO_START);
    expect(won.label).not.toMatch(ESC_TO_TITLE);

    await page.keyboard.press("Escape");
    await waitFor(page, "start");
    expect(await canvasLabel(page)).toBe(START_LABEL);
    await page.keyboard.press("Space");
    let title = await waitFor(page, "title");
    expect(title.skill).toBe("K4");
    expect(title.best).toBe(wonScore(4));

    // Again, with Enter: it goes to the title and does not start a game there.
    await page.keyboard.press("Enter");
    expect((await waitFor(page, "won")).newBest).toBe(false);
    await page.keyboard.press("Escape");
    await waitFor(page, "start");
    await page.keyboard.press("Enter");
    title = await waitFor(page, "title");
    expect(title.skill).toBe("K4");
    await page.waitForTimeout(300);
    expect((await shown(page)).screen).toBe("title");
    await page.keyboard.press("Enter");
    expect((await waitFor(page, "won")).score).toBe(wonScore(4));
    expect(errors).toEqual([]);
  });

  test("where its time starts again from 0: the logo cells fade in again", async ({
    page,
  }) => {
    const errors = await openOnClock(page, "/?won=1");
    await page.clock.runFor(2100);
    expect((await shown(page)).screen).toBe("start");
    const full = await logoPixels(page);
    expect(full, "the logo did not fade in").toBeGreaterThan(0);

    expect((await pressOnClock(page, "Space")).screen).toBe("title");
    expect((await pressOnClock(page, "Enter")).screen).toBe("won");
    // Much longer than the intro.
    await page.clock.runFor(3000);
    expect((await shown(page)).screen).toBe("won");

    const start = await pressOnClock(page, "Escape");
    expect(start.screen, start.label).toBe("start");
    expect(
      await logoPixels(page),
      "a logo cell was fully shown at once",
    ).toBeLessThanOrEqual(STRAY_LOGO_PIXELS);
    await page.clock.runFor(2000);
    expect(await logoPixels(page)).toBe(full);
    expect((await pressOnClock(page, "Space")).screen).toBe("title");
    expect(errors).toEqual([]);
  });
});
