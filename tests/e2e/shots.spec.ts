import { expect, test, type Page } from "@playwright/test";
import { collectErrors, pixelOf, pixelsIn } from "./canvas";
import { CELL_PX, SHOT, type Box } from "./game";

// Spec 3 (Nest, ghost and shots), 4.3 and 9.1 WP 21: the shots in the sprite preview.
//
// With `?preview=sprites` the page shows the sprites still, each centred in a slot of 6 x 6
// cells (96 x 96 pixels), in rows of 9 slots from the canvas's top-left corner (4.3). Row 6
// shows the Vermazer's snowflake shot in its first slot and its circle shot in its second; row
// 7 a Mazerat's shot in the 8 directions right, down-right, down, down-left, left, up-left, up
// and up-right. A shot covers 2 x 2 cells (2.10).
//
// Colours (3): the snowflake #9fdcff, the circle #ffd84a, a Mazerat's shot (the Mazerat's
// arrow) #8dffa6. Filled shapes show their exact colour inside their edges.

const SLOT = 6 * CELL_PX;
const SHOT_PX = SHOT * CELL_PX;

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

// The shot's 2 x 2 cells centred in the slot in column `col` and row `row` (both from 0).
function shotInSlot(col: number, row: number): Box {
  return {
    x: col * SLOT + (SLOT - SHOT_PX) / 2,
    y: row * SLOT + (SLOT - SHOT_PX) / 2,
    width: SHOT_PX,
    height: SHOT_PX,
  };
}

async function count(page: Page, box: Box, colour: string): Promise<number> {
  const pixel = await pixelOf(page, colour);
  return (await pixelsIn(page, box)).filter((p) => p === pixel).length;
}

const SNOWFLAKE_SLOT = shotInSlot(0, 5);
const CIRCLE_SLOT = shotInSlot(1, 5);
const MAZERAT_SHOT_SLOTS = DIRECTIONS.map(
  (direction, col) => [direction, shotInSlot(col, 6)] as const,
);

test.describe("4.3 Game loop / 3 Presentation: the shots in the sprite preview, ?preview=sprites", () => {
  test("row 6 shows the snowflake #9fdcff and the circle #ffd84a inside their 2 x 2 cells, and row 7 a Mazerat's shot #8dffa6 in each of the 8 directions", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.goto("/?preview=sprites");
    await expect
      .poll(() => count(page, SNOWFLAKE_SLOT, "#9fdcff"), {
        message: "the snowflake slot",
      })
      .toBeGreaterThan(0);
    expect(
      await count(page, CIRCLE_SLOT, "#ffd84a"),
      "the circle slot",
    ).toBeGreaterThan(0);
    // Each in its own slot: the snowflake is not a circle, nor the circle a snowflake.
    expect(
      await count(page, SNOWFLAKE_SLOT, "#ffd84a"),
      "#ffd84a in the snowflake slot",
    ).toBe(0);
    expect(
      await count(page, CIRCLE_SLOT, "#9fdcff"),
      "#9fdcff in the circle slot",
    ).toBe(0);
    expect(MAZERAT_SHOT_SLOTS).toHaveLength(8);
    for (const [direction, box] of MAZERAT_SHOT_SLOTS) {
      expect(
        await count(page, box, "#8dffa6"),
        `a Mazerat's shot going ${direction}`,
      ).toBeGreaterThan(0);
    }
    expect(errors).toEqual([]);
  });
});
