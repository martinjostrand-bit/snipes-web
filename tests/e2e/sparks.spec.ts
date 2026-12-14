import { expect, test, type Page } from "@playwright/test";
import { cellAt } from "../../src/core/grid";
import { createGame, NO_INPUT, step } from "../../src/core/state";
import {
  canvasLabel,
  collectErrors,
  OPEN_MS,
  openTitleWithClock,
  START_LINE,
} from "./canvas";
import {
  CELL_PX,
  mazeratBox,
  nearView,
  nestBox,
  shotBox,
  VERMAZER_AREA_ON_CANVAS,
  VIEW_COLS,
  VIEW_ROWS,
  viewOrigin,
  type Box,
} from "./game";
import { ghostBox } from "./ghosts";

// Spec 3 (Sparks on deadly walls; Design principle 6), 4.3 and 9.1 WP 30: in the page, sparks
// flicker on the walls in the view while deadly walls are on (M-Z), never at A-L; they run on
// while the game is paused and are dropped, as explosions are, when the game is left and a new
// one starts. And `?preview=effects` shows the effects: four slots until WP 32, five since
// (4.3; its fifth slot is checked in puffs.spec.ts).
//
// What is looked at in a game: the wall cells of the view. With the Vermazer standing still the
// view is at whole cells, and a wall cell then shows only the wall's colour (#3d6ee8) and the
// floor's (#0b0e17), and blends of the two, all darker than any spark: a spark is stroked in
// #9fdcff and #e8eef5 (3), so the middle of its line is bright. A pixel of a wall cell counts as
// a spark's when its R + G + B is above BRIGHT. The seeds used have no nest, Mazerat or shot in
// or near the view while the test looks, and the Vermazer's footprint, with a cell all round it,
// and the place of the paused panel in the middle of the view are left out. Sparks lie across
// their wall line by at most 0.3 cells and their line is 2 px wide, so a spark's bright pixels
// lie in a chain along it; bright pixels within MERGE px of each other are counted as one spark.
//
// The page runs on Playwright's fake clock (canvas.ts), a frame every 16 ms of page time.

const BRIGHT = 480;
const MERGE = 3;
const FRAME_MS = 16;

// The paused panel (3): 40 cells wide and 3 lines of 2 cells high, in the middle of the view
// below the HUD row; with a margin for its border.
const PANEL_AREA: Box = { x: 300, y: 300, width: 680, height: 136 };

function overlap(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

// Whether, in the game of `seed` at `skill` with no key held, no nest, Mazerat, ghost or shot is
// in the start view or within 4 cells of it, and the Vermazer stays in play, for `ticks` ticks.
function quietAt(seed: number, skill: string, ticks: number): boolean {
  let state = createGame(seed, skill);
  const { maze } = state;
  const origin = viewOrigin(maze, state.vermazer);
  const near = (box: Box): boolean => nearView(maze, origin, box, 4);
  if (state.nests.some((h) => near(nestBox(h)))) return false;
  for (let tick = 0; tick <= ticks; tick++) {
    if (
      state.respawn > 0 ||
      state.mazerats.some((s) => near(mazeratBox(s))) ||
      state.ghosts.some((g) => near(ghostBox(g))) ||
      state.mazeratShots.some((s) => near(shotBox(s)))
    ) {
      return false;
    }
    state = step(state, NO_INPUT);
  }
  return true;
}

// A seed quiet at M1 and at G1 for 10 s, the same maze and view at both.
function quietSeed(): number {
  for (let seed = 1; seed < 3000; seed++) {
    if (quietAt(seed, "M1", 600) && quietAt(seed, "G1", 600)) return seed;
  }
  throw new Error("No quiet seed at M1 and G1");
}

// The wall cells of the start view of the game of `seed`, as boxes on the canvas, leaving out
// those at the Vermazer and the paused panel.
function wallBoxes(seed: number): Box[] {
  const { maze, vermazer } = createGame(seed, "M1");
  const origin = viewOrigin(maze, vermazer);
  const boxes: Box[] = [];
  for (let row = 0; row < VIEW_ROWS; row++) {
    for (let col = 0; col < VIEW_COLS; col++) {
      if (cellAt(maze, { x: origin.x + col, y: origin.y + row }) !== "wall") {
        continue;
      }
      const box = {
        x: col * CELL_PX,
        y: (row + 1) * CELL_PX,
        width: CELL_PX,
        height: CELL_PX,
      };
      if (overlap(box, VERMAZER_AREA_ON_CANVAS) || overlap(box, PANEL_AREA)) {
        continue;
      }
      boxes.push(box);
    }
  }
  return boxes;
}

// The bright pixels of the canvas inside `boxes`, as [x, y].
function brightPixels(
  page: Page,
  boxes: readonly Box[],
): Promise<[number, number][]> {
  return page.evaluate(
    ({ boxes, bright }) => {
      const canvas = document.querySelector("canvas");
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) throw new Error("No canvas with a 2D context");
      const { data, width } = ctx.getImageData(
        0,
        0,
        canvas.width,
        canvas.height,
      );
      const found: [number, number][] = [];
      for (const b of boxes) {
        for (let y = b.y; y < b.y + b.height; y++) {
          for (let x = b.x; x < b.x + b.width; x++) {
            const i = 4 * (y * width + x);
            if (data[i] + data[i + 1] + data[i + 2] > bright) {
              found.push([x, y]);
            }
          }
        }
      }
      return found;
    },
    { boxes, bright: BRIGHT },
  );
}

// How many sparks the bright pixels show: groups of pixels within MERGE px of each other.
function sparkCount(pixels: readonly [number, number][]): number {
  const group = pixels.map((_, i) => i);
  const root = (i: number): number => {
    while (group[i] !== i) i = group[i] = group[group[i]];
    return i;
  };
  for (let i = 0; i < pixels.length; i++) {
    for (let j = i + 1; j < pixels.length; j++) {
      const [ax, ay] = pixels[i];
      const [bx, by] = pixels[j];
      if (Math.abs(ax - bx) <= MERGE && Math.abs(ay - by) <= MERGE) {
        group[root(i)] = root(j);
      }
    }
  }
  return new Set(pixels.map((_, i) => root(i))).size;
}

// The bright pixels of the wall cells on each of `frames` frames.
async function sample(
  page: Page,
  boxes: readonly Box[],
  frames: number,
): Promise<[number, number][][]> {
  const seen: [number, number][][] = [];
  for (let i = 0; i < frames; i++) {
    await page.clock.runFor(FRAME_MS);
    seen.push(await brightPixels(page, boxes));
  }
  return seen;
}

// Checks that sparks show on several of the frames sampled, and that they change.
function expectSparks(seen: readonly [number, number][][], what: string) {
  const shown = seen.filter((f) => f.length > 0);
  expect(
    shown.length,
    `${what}: sparks on several frames`,
  ).toBeGreaterThanOrEqual(3);
  const pictures = new Set(shown.map((f) => JSON.stringify(f)));
  expect(pictures.size, `${what}: the sparks change`).toBeGreaterThanOrEqual(2);
}

// Opens the page on the fake clock with `seed`, sets the letter on the title and starts a game.
async function startAt(
  page: Page,
  seed: number,
  letter: string,
): Promise<string[]> {
  const errors = await openTitleWithClock(page, `/?seed=${seed}`);
  await page.keyboard.press(letter.toLowerCase());
  expect(await canvasLabel(page)).toContain(`Skill level: ${letter}1`);
  await page.keyboard.press("Enter");
  await page.clock.runFor(OPEN_MS);
  expect(await canvasLabel(page)).toContain(`Skill: ${letter}1`);
  return errors;
}

test.describe("3 Presentation: Sparks on deadly walls in the page", () => {
  test("at M1 sparks flicker on the walls in view, run on while paused, and are dropped when the game is left and a new one starts", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const seed = quietSeed();
    const boxes = wallBoxes(seed);
    expect(boxes.length, "guard: walls in the view").toBeGreaterThan(200);
    const errors = await startAt(page, seed, "M");

    expectSparks(await sample(page, boxes, 12), "playing");

    // Paused: after 200 ms every spark from before the pause has ended, so the sparks seen
    // then began while paused.
    await page.keyboard.press("Escape");
    expect(await canvasLabel(page)).toContain("Paused");
    await page.clock.runFor(200);
    const paused = await sample(page, boxes, 12);
    expectSparks(paused, "paused");
    expect(await canvasLabel(page)).toContain("Paused");

    // Q leaves for the start screen, Space goes on to the title (still M1) and Enter starts a
    // new game of the same seed, with the same view, all at once. Its first frames show at
    // most its own first spark: none of the last game's.
    await page.keyboard.press("q");
    expect(await canvasLabel(page)).toContain(START_LINE);
    await page.keyboard.press("Space");
    expect(await canvasLabel(page)).toContain("Skill level: M1");
    await page.keyboard.press("Enter");
    for (let i = 0; i < 2; i++) {
      await page.clock.runFor(FRAME_MS);
      expect(await canvasLabel(page)).toContain("Skill: M1");
      expect(
        sparkCount(await brightPixels(page, boxes)),
        `frame ${i + 1} of the new game: its first spark at most`,
      ).toBeLessThanOrEqual(1);
    }
    // And its own sparks keep coming.
    expectSparks(await sample(page, boxes, 12), "the new game");
    expect(errors).toEqual([]);
  });

  test("at G1, without deadly walls, no sparks, playing or paused; the same view at M1 has them", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const seed = quietSeed();
    const boxes = wallBoxes(seed);
    const errors = await startAt(page, seed, "G");
    const playing = await sample(page, boxes, 30);
    expect(playing.map((f) => f.length)).toEqual(playing.map(() => 0));
    await page.keyboard.press("Escape");
    expect(await canvasLabel(page)).toContain("Paused");
    const paused = await sample(page, boxes, 15);
    expect(paused.map((f) => f.length)).toEqual(paused.map(() => 0));

    // The same seed at M1, from the start screen: the same maze and view, now sparking.
    await page.keyboard.press("q");
    expect(await canvasLabel(page)).toContain(START_LINE);
    await page.keyboard.press("Space");
    await page.keyboard.press("m");
    expect(await canvasLabel(page)).toContain("Skill level: M1");
    await page.keyboard.press("Enter");
    expectSparks(await sample(page, boxes, 12), "the same view at M1");
    expect(errors).toEqual([]);
  });
});

// --- ?preview=effects -----------------------------------------------------------------------

const PREVIEW = "/?preview=effects";
const LABEL = "dissolve; build-up; burst; sparks; puffs";

// A hash of the whole canvas.
function canvasHash(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) throw new Error("No canvas with a 2D context");
    const pixels = new Uint32Array(
      ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer,
    );
    let h = 2166136261;
    for (const p of pixels) h = Math.imul(h ^ p, 16777619);
    return h >>> 0;
  });
}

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

// How many different pictures the canvas shows at `count` times `gap` ms apart.
async function pictures(page: Page, count: number, gap: number) {
  const hashes = new Set<number>();
  for (let i = 0; i < count; i++) {
    await page.clock.runFor(gap);
    hashes.add(await canvasHash(page));
  }
  return hashes.size;
}

test.describe("4.3 Game loop and determinism: ?preview=effects", () => {
  test("shows its five labels as the canvas's accessible name, on the game's dark background, and not the game", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    // Spec 4.3: the game's dark background, as the sprite preview shows it.
    await page.goto("/?preview=sprites");
    await expect.poll(() => canvasLabel(page)).not.toBe("");
    const dark = (await background(page)).pixel;

    await page.goto(PREVIEW);
    await expect.poll(() => canvasLabel(page)).toBe(LABEL);
    expect(await canvasLabel(page)).not.toContain(START_LINE);
    await expect
      .poll(async () => (await background(page)).others)
      .toBeGreaterThan(0);
    expect((await background(page)).pixel).toBe(dark);
    expect(errors).toEqual([]);
  });

  test("the effects are animated, and keys do nothing there", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const errors = collectErrors(page);
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    await page.goto(PREVIEW);
    await page.clock.runFor(100);
    expect(await canvasLabel(page)).toBe(LABEL);
    // The effects begin again every 1,500 ms and the sparks keep coming: the picture changes.
    expect(await pictures(page, 10, 150)).toBeGreaterThanOrEqual(3);

    // Every kind of key the game knows: none leaves the preview or starts anything.
    for (const key of [
      "Space",
      "Enter",
      "Escape",
      "p",
      "q",
      "m",
      "r",
      "a",
      "M",
      "1",
      "4",
      "9",
      "ArrowLeft",
      "ArrowUp",
      "w",
      "d",
    ]) {
      await page.keyboard.press(key);
      await page.clock.runFor(50);
      expect(await canvasLabel(page), `after ${key}`).toBe(LABEL);
    }
    await page.keyboard.down("Space");
    await page.keyboard.down("ArrowRight");
    await page.clock.runFor(500);
    await page.keyboard.up("ArrowRight");
    await page.keyboard.up("Space");
    expect(await canvasLabel(page)).toBe(LABEL);
    // Still animated, the same preview.
    expect(await pictures(page, 10, 150)).toBeGreaterThanOrEqual(3);
    expect(await canvasLabel(page)).toBe(LABEL);
    expect(errors).toEqual([]);
  });
});
