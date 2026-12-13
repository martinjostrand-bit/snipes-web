import { expect, test, type Page } from "@playwright/test";
import { createGame, NO_INPUT, step } from "../../src/core/state";
import {
  canvasLabel,
  floorPixel,
  OPEN_MS,
  openWithClock,
  pixelsIn,
  START_LINE,
} from "./canvas";
import {
  CELL_PX,
  deathInSight,
  mazeratBox,
  nestBox,
  overlaps,
  shotBox,
  TICKS_PER_SECOND,
  VERMAZER,
  type Box,
} from "./game";

// Spec 3 (The Vermazer's dissolve and build-up; Design principle 6), 2.2 and 9.1 WP 28: in the
// page, the Vermazer is drawn dissolving when it dies and building up when it respawns, timed
// by frame time; both are dropped when a new game starts or the game is left for the start
// screen, and a new game's Vermazer is drawn whole, with no build-up.
//
// The test uses the seed of tests/e2e/death.spec.ts (game.ts `deathInSight`): with no key held,
// the Vermazer dies where it started, after 5 s, with nothing on or next to its footprint until
// it comes back. The page runs on Playwright's fake clock (canvas.ts `openWithClock`), a frame
// every 16 ms of page time, each running about one tick, so the game is at a known tick, give
// or take a frame or two, when the test looks.
//
// What is looked at: the pixels of the Vermazer's footprint in the middle of the view, which
// the view keeps there (3). Before its first blink (120 ticks at the earliest) and first
// eyebrows (181 ticks at the earliest), a new game's Vermazer looks the same on every frame,
// so the footprint of the same seed's new game is a known picture.

// Page time, in ms since the game started, at which it has run `ticks` ticks.
function atTick(ticks: number): number {
  return (1000 * ticks) / TICKS_PER_SECOND;
}

function nonFloor(pixels: readonly number[], floor: number): number {
  return pixels.filter((p) => p !== floor).length;
}

function differing(a: readonly number[], b: readonly number[]): number {
  return a.filter((p, i) => p !== b[i]).length;
}

// Whether, in the game of `seed` with no key held, nothing (no nest, Mazerat or Mazerat's
// shot) is on the footprint `at` or next to it from tick `from` to tick `to`.
function clearAround(
  seed: number,
  at: (state: ReturnType<typeof createGame>) => Box,
  from: number,
  to: number,
): boolean {
  let state = createGame(seed);
  for (let tick = 0; tick <= to; tick++) {
    if (tick >= from) {
      const box = at(state);
      const near: Box = {
        x: box.x - 1,
        y: box.y - 1,
        width: box.width + 2,
        height: box.height + 2,
      };
      const { maze } = state;
      if (
        state.nests.some((h) => overlaps(maze, near, nestBox(h))) ||
        state.mazerats.some((s) => overlaps(maze, near, mazeratBox(s))) ||
        state.mazeratShots.some((s) => overlaps(maze, near, shotBox(s)))
      ) {
        return false;
      }
    }
    state = step(state, NO_INPUT);
  }
  return true;
}

const vermazerAt = (state: ReturnType<typeof createGame>): Box => ({
  x: state.vermazer.x,
  y: state.vermazer.y,
  width: VERMAZER,
  height: VERMAZER,
});

// Spec 3: Q while paused leaves the game for the start screen; Space goes on to the title and
// Enter starts a new game there, all at once, on the paused fake clock. Then two frames.
async function newGameFromStart(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await page.keyboard.press("q");
  expect(await canvasLabel(page)).toContain(START_LINE);
  await page.keyboard.press("Space");
  expect(await canvasLabel(page)).toContain("Vermaze 82");
  await page.keyboard.press("Enter");
  await page.clock.runFor(32);
}

test.describe("3 Presentation: The Vermazer's dissolve and build-up in the page", () => {
  test("a new game's Vermazer is whole from its first frames; on its death it dissolves where it died; leaving for the start screen and starting a new game drops the dissolve", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const sight = deathInSight();
    // Nothing is near the start footprint in the first 70 ticks, nor (game.ts) from the death
    // until the return.
    expect(clearAround(sight.seed, vermazerAt, 0, 70)).toBe(true);
    const errors = await openWithClock(page, `/?seed=${sight.seed}`);
    const floor = await floorPixel(page, CELL_PX);
    const box = sight.vermazer;
    let now = OPEN_MS;

    // A new game's Vermazer, about 12 ticks in: whole, as it is a second in, with no build-up.
    const whole = await pixelsIn(page, box);
    expect(nonFloor(whole, floor), "the Vermazer is drawn").toBeGreaterThan(
      500,
    );
    await page.clock.runFor(atTick(60) - now);
    now = atTick(60);
    expect(
      differing(await pixelsIn(page, box), whole),
      "a new game's Vermazer looks the same at 200 ms and at 1 s: no build-up",
    ).toBe(0);

    // About 200 ms after the death: part of it is still drawn, and less of it than whole.
    const t = atTick(sight.died) + 200;
    await page.clock.runFor(t - now);
    const dissolving = await pixelsIn(page, box);
    expect(
      nonFloor(dissolving, floor),
      "the Vermazer is drawn dissolving 200 ms after its death",
    ).toBeGreaterThan(0);
    expect(
      nonFloor(dissolving, floor),
      "the dissolve has begun: less of the Vermazer is drawn",
    ).toBeLessThan(nonFloor(whole, floor));

    // Q from the paused game, then a new game of the same seed: its Vermazer is whole at once.
    await newGameFromStart(page);
    expect(
      differing(await pixelsIn(page, box), whole),
      "the new game's Vermazer is drawn whole, without the dissolve",
    ).toBe(0);
    expect(errors).toEqual([]);
  });

  test("when it respawns it builds up where it comes back; leaving for the start screen and starting a new game drops the build-up", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const sight = deathInSight();
    // Nothing is near the start footprint in the first 20 ticks, nor near the respawn spot in
    // the 30 ticks from the respawn.
    expect(clearAround(sight.seed, vermazerAt, 0, 20)).toBe(true);
    expect(
      clearAround(sight.seed, vermazerAt, sight.back, sight.back + 30),
    ).toBe(true);
    const errors = await openWithClock(page, `/?seed=${sight.seed}`);
    const floor = await floorPixel(page, CELL_PX);
    const box = sight.vermazer;
    const whole = await pixelsIn(page, box);
    expect(nonFloor(whole, floor), "the Vermazer is drawn").toBeGreaterThan(
      500,
    );

    // About 100 ms after the respawn, a few squares have started growing and the rest are not
    // drawn yet: some of it is drawn, but far less than whole (even than whole and blinking).
    const t = atTick(sight.back) + 100;
    await page.clock.runFor(t - OPEN_MS);
    const building = await pixelsIn(page, box);
    expect(
      nonFloor(building, floor),
      "the Vermazer is drawn building up 100 ms after it respawns",
    ).toBeGreaterThan(0);
    expect(
      nonFloor(building, floor),
      "100 ms into the build-up, less than half of it is drawn",
    ).toBeLessThan(nonFloor(whole, floor) / 2);

    // Q from the paused game, then a new game of the same seed: its Vermazer is whole at once.
    await newGameFromStart(page);
    expect(
      differing(await pixelsIn(page, box), whole),
      "the new game's Vermazer is drawn whole, without the build-up",
    ).toBe(0);
    expect(errors).toEqual([]);
  });
});
