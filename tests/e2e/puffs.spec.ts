import { expect, test, type Page } from "@playwright/test";
import { canvasLabel, collectErrors, START_LINE } from "./canvas";
import { CELL_PX, VIEW_COLS } from "./game";

// Spec 4.3 and 9.1 WP 32: `?preview=effects` shows five slots side by side, each 16 x 12 cells,
// labelled "dissolve", "build-up", "burst", "sparks" and "puffs", which joined by "; " are also
// the canvas's accessible name. The fifth shows a Mazerat's shot pointing right whose 2 x 2
// cells slide evenly at 36 cells/s from touching the slot's left edge to touching its right
// edge and then disappear, giving a puff at 0, 40, 80 ... ms of each run while it moves, placed
// and drawn as in 3 (Air puffs behind a Mazerat's shot); the run begins again every 1,500 ms.
//
// What is looked at: five slots of 16 cells fill the 80 cells of the canvas's width, so the
// fifth lies over its last 16 columns, x 1024 to 1280. Nothing else there is green: the
// Mazerat's shot is #8dffa6 and the puffs #b8ffc8 (at opacity 0.7 falling to 0), on the dark
// background, and the label is #aebdcc. A pixel there counts as green when G > 80, G - R > 20
// and G - B > 8: the arrow, and a puff for about its first 90 ms.
//
// The shot alone, its arrow at the Mazerat head's scale (3), is under a cell wide; with its
// puffs left behind it, the green reaches more than 2 cells back from the arrow's tip. One run
// moves 14 cells at 36 cells/s, about 389 ms, and its last puff ends 150 ms after it began, so
// a run shows green for about 400 to 540 ms, and then nothing until the next run.
//
// The page runs on Playwright's fake clock, a frame every 16 ms of page time (canvas.ts).

const PREVIEW = "/?preview=effects";
const LABEL = "dissolve; build-up; burst; sparks; puffs";
const SLOT_COLS = 16;
const SLOT_LEFT = (VIEW_COLS - SLOT_COLS) * CELL_PX;
const SLOT_WIDTH = SLOT_COLS * CELL_PX;
const SAMPLE_MS = 32;
const REPEAT_MS = 1500;

interface Green {
  /** The page time of the sample, in ms from the first. */
  readonly t: number;
  readonly count: number;
  /** The leftmost and rightmost green pixel's x on the canvas. */
  readonly minX: number;
  readonly maxX: number;
}

// The green pixels of the fifth slot, over the canvas's whole height.
function green(page: Page, t: number): Promise<Green> {
  return page.evaluate(
    ({ left, width, t }) => {
      const canvas = document.querySelector("canvas");
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) throw new Error("No canvas with a 2D context");
      const { data } = ctx.getImageData(left, 0, width, canvas.height);
      let count = 0;
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
        if (g > 80 && g - r > 20 && g - b > 8) {
          count++;
          const x = left + ((i / 4) % width);
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
        }
      }
      return { t, count, minX, maxX };
    },
    { left: SLOT_LEFT, width: SLOT_WIDTH, t },
  );
}

// The runs of samples in a row that show green.
function runsOf(samples: readonly Green[]): Green[][] {
  const runs: Green[][] = [];
  let current: Green[] = [];
  for (const s of samples) {
    if (s.count > 0) current.push(s);
    else if (current.length > 0) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

test.describe("4.3 Game loop and determinism: ?preview=effects, its fifth slot (puffs)", () => {
  test("shows its five labels as the canvas's accessible name, and not the game", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.goto(PREVIEW);
    await expect.poll(() => canvasLabel(page)).toBe(LABEL);
    expect(await canvasLabel(page)).not.toContain(START_LINE);
    expect(errors).toEqual([]);
  });

  test("a Mazerat's shot slides right across the fifth slot with puffs left behind it, disappears, and begins again every 1,500 ms", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    await page.goto(PREVIEW);
    await page.clock.runFor(100);
    expect(await canvasLabel(page)).toBe(LABEL);

    const samples: Green[] = [];
    for (let t = 0; t <= 4600; t += SAMPLE_MS) {
      samples.push(await green(page, t));
      await page.clock.runFor(SAMPLE_MS);
    }
    const runs = runsOf(samples);
    // Runs that begin and end within the samples.
    const whole = runs.filter(
      (r) => r[0] !== samples[0] && r[r.length - 1] !== samples.at(-1),
    );
    expect(
      whole.length,
      `two whole runs in 4.6 s; green at ${runs.map((r) => `${r[0].t}-${r[r.length - 1].t}`).join(", ")} ms`,
    ).toBeGreaterThanOrEqual(2);
    for (const r of whole) {
      const what = `the run from ${r[0].t} ms`;
      const duration = r[r.length - 1].t - r[0].t;
      expect(
        duration,
        `${what}: green for about 400 to 540 ms`,
      ).toBeGreaterThan(300);
      expect(duration, `${what}: green for about 400 to 540 ms`).toBeLessThan(
        620,
      );
      // It moves right, across most of the slot.
      const rightmost = Math.max(...r.map((s) => s.maxX));
      expect(
        rightmost - r[0].maxX,
        `${what}: moves right across the slot`,
      ).toBeGreaterThan(120);
      expect(rightmost, `${what}: inside the slot`).toBeLessThanOrEqual(
        SLOT_LEFT + SLOT_WIDTH,
      );
      // With puffs left behind it, the green reaches more than 2 cells back.
      const reach = Math.max(...r.map((s) => s.maxX - s.minX));
      expect(reach, `${what}: puffs behind the shot`).toBeGreaterThan(
        2 * CELL_PX,
      );
    }
    // The runs begin again every 1,500 ms, with nothing green between them.
    for (let i = 1; i < whole.length; i++) {
      const gap = whole[i][0].t - whole[i - 1][0].t;
      expect(
        Math.abs(gap - REPEAT_MS),
        `runs ${gap} ms apart`,
      ).toBeLessThanOrEqual(2 * SAMPLE_MS);
    }
    for (let i = 1; i < runs.length; i++) {
      expect(
        runs[i][0].t - runs[i - 1][runs[i - 1].length - 1].t,
        "nothing green for most of the time between runs",
      ).toBeGreaterThan(800);
    }
    expect(errors).toEqual([]);
  });
});
