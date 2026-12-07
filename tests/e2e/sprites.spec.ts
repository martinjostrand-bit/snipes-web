import { expect, test, type Page } from "@playwright/test";
import {
  canvasLabel,
  collectErrors,
  openWithClock,
  pixelOf,
  pixelsIn,
  START_LINE,
} from "./canvas";
import { CELL_PX, VERMAZER_ON_CANVAS, quietSeeds, type Box } from "./game";

// Spec 3, 4.3 and 9.1 WP 11c: the Vermazer, Mazerat and ghost sprites on the page.
//
// With `?preview=sprites` the page shows, instead of the game, the sprites still (no blinking,
// no random eyebrows) on the game's dark background, with no walls, HUD or other entities,
// each centred in a slot of 6 x 6 cells (96 x 96 pixels), in rows of 9 slots from the canvas's
// top-left corner: row 1 the Vermazer without eyebrows and row 2 with them, each in the 8
// directions right, down-right, down, down-left, left, up-left, up, up-right and then before
// the first shot; row 3 a Mazerat with its mouth shut and row 4 with it open, in the same 8
// directions; row 5 a ghost in its first slot. Without it, or with any other value, the page
// shows the game.
//
// Colours (3): the Vermazer's body and eye whites #e8eef5 and its accent #35e0ff; a Mazerat's and
// a ghost's head #3ddc5a. Filled shapes show their exact colour inside their edges.

const SLOT = 6 * CELL_PX;
const VERMAZER = 4 * CELL_PX;
const GHOST = 2 * CELL_PX;

const DIRECTIONS = [
  "right",
  "down-right",
  "down",
  "down-left",
  "left",
  "up-left",
  "up",
  "up-right",
] as const;

// Spec 2.4: a Mazerat's face half is its right half when it goes down-left, left or up-left.
function facesRight(direction: string): boolean {
  return ["down-left", "left", "up-left"].includes(direction);
}

// The footprint of `w` x `h` pixels centred in the slot in column `col` and row `row`
// (both from 0).
function inSlot(col: number, row: number, w: number, h: number): Box {
  return {
    x: col * SLOT + (SLOT - w) / 2,
    y: row * SLOT + (SLOT - h) / 2,
    width: w,
    height: h,
  };
}

async function count(page: Page, box: Box, colour: string): Promise<number> {
  const pixel = await pixelOf(page, colour);
  return (await pixelsIn(page, box)).filter((p) => p === pixel).length;
}

// A hash of the whole canvas.
function canvasPixelsHash(page: Page): Promise<number> {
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

// The Vermazer's slots: rows 1 and 2, 9 each.
const VERMAZER_SLOTS = [0, 1].flatMap((row) =>
  [...DIRECTIONS, "before the first shot"].map(
    (look, col) =>
      [
        `${row === 0 ? "without" : "with"} eyebrows, ${look}`,
        inSlot(col, row, VERMAZER, VERMAZER),
      ] as const,
  ),
);

// The Mazerats' slots: rows 3 and 4, 8 each, and the face half of each.
const MAZERAT_SLOTS = [2, 3].flatMap((row) =>
  DIRECTIONS.map((direction, col) => {
    const footprint = inSlot(col, row, 4 * CELL_PX, 2 * CELL_PX);
    const face = {
      ...footprint,
      x: footprint.x + (facesRight(direction) ? GHOST : 0),
      width: GHOST,
    };
    return [
      `mouth ${row === 2 ? "shut" : "open"}, going ${direction}`,
      face,
    ] as const;
  }),
);

const GHOST_SLOT = inSlot(0, 4, GHOST, GHOST);

test.describe("4.3 Game loop / 3 Presentation: the sprite preview, ?preview=sprites", () => {
  test("shows each sprite in its slot: the Vermazer's footprint #e8eef5 in its 18 slots, each Mazerat's face half and the ghost #3ddc5a", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.goto("/?preview=sprites");
    const [, first] = VERMAZER_SLOTS[0];
    await expect
      .poll(() => count(page, first, "#e8eef5"), {
        message: "the first Vermazer slot",
      })
      .toBeGreaterThan(0);
    expect(VERMAZER_SLOTS).toHaveLength(18);
    for (const [what, box] of VERMAZER_SLOTS) {
      expect(
        await count(page, box, "#e8eef5"),
        `Vermazer ${what}`,
      ).toBeGreaterThan(0);
    }
    expect(MAZERAT_SLOTS).toHaveLength(16);
    for (const [what, face] of MAZERAT_SLOTS) {
      expect(
        await count(page, face, "#3ddc5a"),
        `Mazerat ${what}: its face half`,
      ).toBeGreaterThan(0);
    }
    expect(
      await count(page, GHOST_SLOT, "#3ddc5a"),
      "the ghost",
    ).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test("shows them still: nothing changes over ten seconds", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    await page.goto("/?preview=sprites");
    await page.clock.runFor(500);
    expect(
      await count(page, VERMAZER_SLOTS[0][1], "#e8eef5"),
      "the preview is shown",
    ).toBeGreaterThan(0);
    const before = await canvasPixelsHash(page);
    for (let second = 1; second <= 10; second++) {
      await page.clock.runFor(1000);
      expect(await canvasPixelsHash(page), `after ${second} s`).toBe(before);
    }
    expect(errors).toEqual([]);
  });

  test("any other value of preview shows the game, from its start screen, not the sprites", async ({
    page,
  }) => {
    for (const path of [
      "/?preview=Sprites",
      "/?preview=",
      "/?preview=Vermazer",
    ]) {
      await page.goto(path);
      // Spec 4.3 and 3.1 (WP 22): the game opens on the start screen.
      await expect
        .poll(() => canvasLabel(page), { message: path })
        .toContain(START_LINE);
      expect(await count(page, VERMAZER_SLOTS[0][1], "#e8eef5"), path).toBe(0);
    }
    // And the exact value shows the sprites.
    await page.goto("/?preview=sprites");
    await expect
      .poll(() => count(page, VERMAZER_SLOTS[0][1], "#e8eef5"))
      .toBeGreaterThan(0);
  });
});

test.describe("3 Presentation: the Vermazer in a game", () => {
  test("its footprint shows #e8eef5 (body and eye whites) and #35e0ff (accent) pixels", async ({
    page,
  }) => {
    const errors = await openWithClock(page, `/?seed=${quietSeeds(1)[0]}`);
    expect(
      await count(page, VERMAZER_ON_CANVAS, "#e8eef5"),
      "#e8eef5 pixels",
    ).toBeGreaterThan(0);
    expect(
      await count(page, VERMAZER_ON_CANVAS, "#35e0ff"),
      "#35e0ff pixels",
    ).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});
