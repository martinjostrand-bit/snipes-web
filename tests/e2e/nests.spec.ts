import { expect, test } from "@playwright/test";
// A namespace import, so that a missing export fails this test only, not the whole run.
import * as view from "../../src/render/view";
import {
  floorPixel,
  open,
  OPEN_MS,
  openWithClock,
  pixelOf,
  pixelsIn,
} from "./canvas";
import {
  CELL_PX,
  nestInSight,
  MAZERAT_H,
  MAZERAT_W,
  mazeratInSight,
  TICKS_PER_SECOND,
} from "./game";

// Spec 2.3, 3 and 9.1 WP 09: nests, with their colour stages, and the Mazerats they spawn are
// drawn. A nest that has taken `hits` hits is drawn in `nestColour(hits)` (some of its pixels
// have exactly that colour; it may flash). The tests find seeds in Node with the game's own
// core (see game.ts): one whose start view shows a nest the Vermazer can shoot without moving,
// and one in which a Mazerat is spawned in the start view and, as it moves (2.4, WP 10), stays
// for a while in a small area clear of everything else.

const HITS = 20; // a nest withstands 19 hits; the 20th destroys it (2.3)
const FIRE_KEYS: Record<string, string> = {
  "0,-1": "KeyW",
  "-1,0": "KeyA",
  "0,1": "KeyS",
  "1,0": "KeyD",
};

test.describe("2.3 Nests / 3 Presentation: nests are drawn in the colour of their stage", () => {
  test("a nest in view shows its new colour, then a later stage's as the Vermazer shoots it", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const sight = nestInSight();
    const errors = await open(page, `/?seed=${sight.seed}`);

    const stages = await Promise.all(
      Array.from({ length: HITS }, (_, hits) =>
        pixelOf(page, view.nestColour(hits)),
      ),
    );
    const fresh = stages[0];
    const later = new Set(stages.filter((p) => p !== fresh));
    expect(
      later.size,
      "nestColour gives one colour for all stages",
    ).toBeGreaterThan(0);

    // Before any hit, some of the nest's pixels have its first colour.
    await expect
      .poll(async () => (await pixelsIn(page, sight.nest)).includes(fresh), {
        timeout: 5000,
      })
      .toBe(true);

    // Holding the fire key, the nest takes a hit every 13 ticks (2.5); before it breaks it is
    // drawn in a later stage's colour.
    const key = FIRE_KEYS[`${sight.fireX},${sight.fireY}`];
    await page.keyboard.down(key);
    const changed = await page
      .waitForFunction(
        ({ box, colours }) => {
          const canvas = document.querySelector("canvas");
          const ctx = canvas?.getContext("2d");
          if (!canvas || !ctx) return false;
          const image = ctx.getImageData(box.x, box.y, box.width, box.height);
          return new Uint32Array(image.data.buffer).some((p) =>
            colours.includes(p),
          );
        },
        { box: sight.nest, colours: [...later] },
        { polling: "raf", timeout: 10_000 },
      )
      .then(
        () => true,
        () => false,
      );
    await page.keyboard.up(key);
    expect(changed, "the nest never showed a later stage's colour").toBe(true);
    expect(errors).toEqual([]);
  });
});

test.describe("2.3 Nests / 3 Presentation: spawned Mazerats are drawn", () => {
  test("a Mazerat spawned in view appears where the game puts it", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const sight = mazeratInSight();
    // On Playwright's fake clock the page draws a frame every 16 ms of page time, each
    // running about one tick, however slowly the browser runs (canvas.ts). On wall time, a
    // busy browser gives few frames, and the game, which catches up only so far after a long
    // frame, falls behind: the Mazerat could come later than any wait.
    const errors = await openWithClock(page, `/?seed=${sight.seed}`);
    const floor = await floorPixel(page, CELL_PX);
    // The Mazerat is spawned on tick `sight.tick` and stays in the area for two seconds (game.ts);
    // the area is looked at half a second after it appears. The area is open, so before the
    // Mazerat is drawn it shows only floor; once it is drawn, a good part of the Mazerat's own
    // cells show something else.
    await page.clock.runFor(
      (1000 * sight.tick) / TICKS_PER_SECOND + 500 - OPEN_MS,
    );
    expect(
      (await pixelsIn(page, sight.mazerat)).filter((p) => p !== floor).length,
    ).toBeGreaterThan((MAZERAT_W * MAZERAT_H * CELL_PX * CELL_PX) / 16);
    expect(errors).toEqual([]);
  });
});
