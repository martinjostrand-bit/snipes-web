import { expect, type Page } from "@playwright/test";
import { CELL_PX, VERMAZER_AREA_ON_CANVAS, type Box } from "./game";

// Reads the game's canvas in the page through its 2D context. Pixels are compared as 32-bit
// numbers (the four bytes R, G, B, A of a pixel), the same in every helper here.

// Collects the errors the page reports, as they come.
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

// The canvas's accessible name. The canvas text is invisible to screen readers and tests, so
// the page repeats it there (3, 3.1, 5.5): the name and version on the title screen, the
// subtitle, version and text lines on the start screen.
export async function canvasLabel(page: Page): Promise<string> {
  return (await page.locator("canvas").getAttribute("aria-label")) ?? "";
}

// Spec 3.1 and 9.1 WP 22: the page opens on the start screen, whose accessible name holds
// this line (and not "Vermaze 82", which names the title). Space or Enter goes on to the
// title.
export const START_LINE = "PRESS SPACE TO START";

// Spec 3, 3.1 and 9.1 WP 13 and 22: the page opens on the start screen, Space goes on to the
// title, and Enter there starts a game. On a page that shows the start screen (as after
// opening or reloading it), waits for it, presses Space and waits for the title.
export async function leaveStart(page: Page): Promise<void> {
  await expect.poll(() => canvasLabel(page)).toContain(START_LINE);
  await page.keyboard.press("Space");
  await expect.poll(() => canvasLabel(page)).toContain("Vermaze 82");
}

// Opens the page at `path` (such as "/?seed=7"), leaves the start screen for the title, starts
// a game with Enter and waits until it has drawn the maze across the canvas: at least half of
// its 4 x 4 equal blocks show more than one colour. Returns the errors the page reports, as
// they come.
export async function open(page: Page, path: string): Promise<string[]> {
  const errors = collectErrors(page);
  await page.goto(path);
  await leaveStart(page);
  await page.keyboard.press("Enter");
  // Two frames, so that the game has replaced the title on the canvas.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect.poll(() => blocksWithDetail(page)).toBeGreaterThanOrEqual(8);
  return errors;
}

// Like `open`, but with Playwright's fake clock installed first and paused, so that the
// page's time, and with it its requestAnimationFrame frames, only moves on when the test runs
// `page.clock.runFor(ms)`. The frames then come every 16 ms of page time however slowly the
// browser runs, as on a display of about 60 Hz (3, 4.3), each running about one tick, so a
// test that records them, or that looks at the game at a given tick, does not depend on the
// machine's frame rate. (An installed clock that is not paused also moves on with the wall
// clock, by as much as the browser happens to take.) The page shows the start screen for
// TITLE_MS of page time; then Space goes on to the title (3.1, WP 22), which it shows for
// TITLE_MS; then Enter starts the game (3, WP 13). When this returns, the game has run for
// OPEN_MS of page time.
export const OPEN_MS = 200;
export const TITLE_MS = 100;

// On a page on the fake clock, paused, that has just been opened or reloaded: runs it for
// TITLE_MS, showing the start screen, presses Space and runs it for TITLE_MS, showing the
// title screen (3.1, WP 22).
export async function leaveStartOnClock(page: Page): Promise<void> {
  await page.clock.runFor(TITLE_MS);
  expect(await canvasLabel(page)).toContain(START_LINE);
  await page.keyboard.press("Space");
  await page.clock.runFor(TITLE_MS);
  expect(await canvasLabel(page)).toContain("Vermaze 82");
}

// Opens the page at `path` on the fake clock, paused, and leaves the start screen for the
// title screen (leaveStartOnClock). Returns the errors the page reports, as they come.
export async function openTitleWithClock(
  page: Page,
  path: string,
): Promise<string[]> {
  const errors = collectErrors(page);
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.goto(path);
  await leaveStartOnClock(page);
  return errors;
}

export async function openWithClock(
  page: Page,
  path: string,
): Promise<string[]> {
  const errors = await openTitleWithClock(page, path);
  await page.keyboard.press("Enter");
  await page.clock.runFor(OPEN_MS);
  expect(await blocksWithDetail(page)).toBeGreaterThanOrEqual(8);
  return errors;
}

function blocksWithDetail(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return 0;
    const { width, height } = canvas;
    const pixels = new Uint32Array(
      ctx.getImageData(0, 0, width, height).data.buffer,
    );
    let detailed = 0;
    for (let by = 0; by < 4; by++) {
      for (let bx = 0; bx < 4; bx++) {
        const x0 = Math.floor((bx * width) / 4);
        const x1 = Math.floor(((bx + 1) * width) / 4);
        const y0 = Math.floor((by * height) / 4);
        const y1 = Math.floor(((by + 1) * height) / 4);
        const first = pixels[y0 * width + x0];
        let differs = false;
        for (let y = y0; y < y1 && !differs; y++) {
          for (let x = x0; x < x1; x++) {
            if (pixels[y * width + x] !== first) {
              differs = true;
              break;
            }
          }
        }
        if (differs) detailed++;
      }
    }
    return detailed;
  });
}

// What canvasHash leaves out: the HUD row, `hud` pixels high, and the Vermazer's footprint with
// a cell all round it.
const HASH_SKIP = { ...VERMAZER_AREA_ON_CANVAS, hud: CELL_PX };

// A hash of the canvas below the HUD row, except the Vermazer's footprint in the middle of the
// view and a cell all round it, where it blinks and shows its eyebrows now and then (3). The
// HUD row is left out: it counts the enemies left (3, WP 13), which goes up whenever a nest
// anywhere in the maze spawns.
export function canvasHash(page: Page): Promise<number> {
  return page.evaluate((skip) => {
    const canvas = document.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) throw new Error("No canvas with a 2D context");
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const pixels = new Uint32Array(image.data.buffer);
    let h = 2166136261;
    for (let y = skip.hud; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        if (
          x >= skip.x &&
          x < skip.x + skip.width &&
          y >= skip.y &&
          y < skip.y + skip.height
        ) {
          continue;
        }
        h = Math.imul(h ^ pixels[y * image.width + x], 16777619);
      }
    }
    return h >>> 0;
  }, HASH_SKIP);
}

// Waits until two hashes of the canvas 150 ms apart are the same, and returns that hash.
export async function settle(page: Page): Promise<number> {
  let previous = await canvasHash(page);
  for (let attempt = 0; attempt < 20; attempt++) {
    await page.waitForTimeout(150);
    const next = await canvasHash(page);
    if (next === previous) return next;
    previous = next;
  }
  throw new Error("The canvas kept changing with no key held");
}

// The pixels of the canvas inside `box` (in canvas pixels).
export function pixelsIn(page: Page, box: Box): Promise<number[]> {
  return page.evaluate((b) => {
    const canvas = document.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) throw new Error("No canvas with a 2D context");
    const image = ctx.getImageData(b.x, b.y, b.width, b.height);
    return [...new Uint32Array(image.data.buffer)];
  }, box);
}

// The pixel a CSS colour gives when filled into a canvas.
export function pixelOf(page: Page, colour: string): Promise<number> {
  return page.evaluate((css) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No 2D context");
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    return new Uint32Array(ctx.getImageData(0, 0, 1, 1).data.buffer)[0];
  }, colour);
}

// How many pixels of the whole canvas are exactly each of the CSS `colours`.
export function countColours(
  page: Page,
  colours: readonly string[],
): Promise<number[]> {
  return page.evaluate((css) => {
    const canvas = document.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) throw new Error("No canvas with a 2D context");
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const one = probe.getContext("2d");
    if (!one) throw new Error("No 2D context");
    const wanted = css.map((colour) => {
      one.clearRect(0, 0, 1, 1);
      one.fillStyle = colour;
      one.fillRect(0, 0, 1, 1);
      return new Uint32Array(one.getImageData(0, 0, 1, 1).data.buffer)[0];
    });
    const counts = wanted.map(() => 0);
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (const pixel of new Uint32Array(image.data.buffer)) {
      const i = wanted.indexOf(pixel);
      if (i >= 0) counts[i]++;
    }
    return counts;
  }, colours);
}

// Spec 3.1: the colours only the start screen's logo has: its depth blocks (#123d1f) and its
// arrow cells' tiles (#0b2614). Returns how many pixels of the canvas show either exactly, so
// only logo cells drawn fully opaque count: none while every cell is still fading in.
export async function logoPixels(page: Page): Promise<number> {
  const [depth, tiles] = await countColours(page, ["#123d1f", "#0b2614"]);
  return depth + tiles;
}

// How many logoPixels may still show while no logo cell is fully shown. #123d1f is almost
// exactly a head's #3ddc5a at about 25 % opacity over #05070d, so a few anti-aliased pixels at
// the edge of a fading head cell can round to it exactly. A logo cell fully shown has far more:
// what its own tile or head and its neighbours' leave of its 13 x 13 depth block is still
// about 50 reference pixels, over 100 canvas pixels in the tests' 1280 x 720 window.
export const STRAY_LOGO_PIXELS = 20;

// The floor: the most common pixel of the view below the HUD row of `top` pixels. Corridors
// are 15 x 11 open cells (2.10), so most of the view is floor.
export function floorPixel(page: Page, top: number): Promise<number> {
  return page.evaluate((hud) => {
    const canvas = document.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) throw new Error("No canvas with a 2D context");
    const image = ctx.getImageData(0, hud, canvas.width, canvas.height - hud);
    const counts = new Map<number, number>();
    for (const pixel of new Uint32Array(image.data.buffer)) {
      counts.set(pixel, (counts.get(pixel) ?? 0) + 1);
    }
    let best = 0;
    let most = -1;
    for (const [pixel, count] of counts) {
      if (count > most) {
        most = count;
        best = pixel;
      }
    }
    return best;
  }, top);
}
