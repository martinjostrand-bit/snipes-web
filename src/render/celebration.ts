import { CAMPAIGN_LEVELS, type LevelStats } from "../core/campaign";
import { CONTINUE, drawContinue, drawRows, KEYS_FROM_MS, time } from "./level";
import {
  blink,
  drawBorder,
  drawLogo,
  INTRO_MS,
  logoLook,
  logoTimes,
  write,
} from "./start";
import { drawExplosion } from "./view";

// Spec 3.4: the celebration screen, shown after Z9 is cleared, drawn in the start screen's
// 680 x 460 reference frame (3.1) and animated by the time in ms since it was shown.

const GOLD = "#ffd84a";

const ROWS_Y = 205;
const FADE_STEP = 150;
const FADE_MS = 250;
// Spec 3.4: a firework is a nest explosion (3) at 12 px per cell, running for 600 ms.
const FIREWORK_PX = 12;
const FIREWORK_MS = 600;

// Spec 3.4: the campaign's totals (2.11), the campaign score and the best campaign score stored
// before this campaign.
export interface CelebrationScreen {
  readonly totals: LevelStats;
  readonly total: number;
  readonly best: number;
}

const HEADING = "CAMPAIGN COMPLETE";
const NEW_BEST = "New best!";

// Spec 3.4: the statistic rows' labels and values, from the top.
function rows({ totals, total }: CelebrationScreen): [string, string][] {
  return [
    ["Levels cleared", String(CAMPAIGN_LEVELS)],
    ["Enemies killed", String(totals.enemiesKilled)],
    ["Nests destroyed", String(totals.nestsDestroyed)],
    ["Time", time(totals.seconds)],
    ["Shots fired", String(totals.shotsFired)],
    ["Total points", String(total)],
  ];
}

// Spec 3.4: "New best!" shows when the campaign score is strictly higher than the best stored
// before this campaign.
const newBest = ({ total, best }: CelebrationScreen): boolean => total > best;

// Spec 3.4: the celebration screen's text lines, which joined by "; " are its accessible name.
export function celebrationLines(screen: CelebrationScreen): string[] {
  return [
    HEADING,
    ...rows(screen).map(([label, value]) => `${label} ${value}`),
    ...(newBest(screen) ? [NEW_BEST] : []),
    CONTINUE,
  ];
}

// Spec 3.4: a firework, its centre in reference pixels and the time in ms it began.
interface Firework {
  readonly x: number;
  readonly y: number;
  readonly from: number;
}

// Spec 3.4: the random times of one showing of the celebration screen: when each logo cell
// starts to fade in, and the fireworks that may still be running, the last of them the next to
// begin. celebrationLook adds new fireworks as time goes on, from `random`.
export interface CelebrationTimes {
  readonly random: () => number;
  readonly cells: readonly number[];
  fireworks: Firework[];
}

// Spec 3.4: a firework beginning at `from` ms, at a random point with x from 60 to 620 and y
// from 60 to 400.
function firework(random: () => number, from: number): Firework {
  const x = 60 + 560 * random();
  const y = 60 + 340 * random();
  return { x, y, from };
}

// Spec 3.4: the random times of a new showing, from `random`, which gives numbers from 0 to 1
// and is never the game's PRNG. The first firework begins at time 0.
export function celebrationTimes(random: () => number): CelebrationTimes {
  const cells = logoTimes(random);
  return { random, cells, fireworks: [firework(random, 0)] };
}

// Spec 3.4: how the celebration screen looks at time `t` ms since it was shown.
export interface CelebrationLook {
  /** Each logo cell's opacity, in the order of logoCells(). */
  readonly cells: readonly number[];
  /** The opacity of each statistic row, from the top. */
  readonly rows: readonly number[];
  /** The opacity of "New best!". */
  readonly newBest: number;
  /** The opacity of "PRESS SPACE TO CONTINUE". */
  readonly text: number;
  /** The fireworks running: each centre and the time in ms since it began. */
  readonly fireworks: readonly { x: number; y: number; ms: number }[];
}

// Spec 3.4: the k-th line of the intro after the logo's, fading in from 1,750 + 150 k ms.
function fade(t: number, k: number): number {
  return Math.min(1, Math.max(0, (t - INTRO_MS - FADE_STEP * k) / FADE_MS));
}

// Spec 3.4: the look at `t` ms, which must not go down from one call to the next for the same
// `times`.
export function celebrationLook(
  times: CelebrationTimes,
  t: number,
): CelebrationLook {
  // Each next firework begins a random 150 to 450 ms after the one before.
  let next = times.fireworks[times.fireworks.length - 1];
  while (next.from <= t) {
    next = firework(times.random, next.from + 150 + 300 * times.random());
    times.fireworks.push(next);
  }
  times.fireworks = times.fireworks.filter((f) => t - f.from < FIREWORK_MS);
  return {
    cells: logoLook(times.cells, t),
    rows: [0, 1, 2, 3, 4, 5].map((k) => fade(t, k)),
    newBest: fade(t, 6),
    text: blink(t),
    fireworks: times.fireworks
      .filter((f) => f.from <= t)
      .map(({ x, y, from }) => ({ x, y, ms: t - from })),
  };
}

// Spec 3.4: draws the celebration screen for `screen` as it looks (`look`) in the reference
// frame, at the context's current transform: the fireworks first, under everything else. The
// background is left to the page.
export function drawCelebration(
  ctx: CanvasRenderingContext2D,
  screen: CelebrationScreen,
  look: CelebrationLook,
): void {
  for (const { x, y, ms } of look.fireworks) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(FIREWORK_PX, FIREWORK_PX);
    drawExplosion(ctx, ms);
    ctx.restore();
  }
  ctx.save();
  drawBorder(ctx);
  drawLogo(ctx, look.cells);
  write(ctx, HEADING, 340, 165, 28, GOLD, 4, "center");
  drawRows(ctx, rows(screen), ROWS_Y, look.rows);
  if (newBest(screen)) {
    ctx.globalAlpha = look.newBest;
    write(ctx, NEW_BEST, 340, 362, 16, GOLD, 0, "center");
  }
  drawContinue(ctx, look.text);
  ctx.restore();
}

// Spec 2.8 and 3.4: what a key press does on the celebration screen at `t` ms, by
// `KeyboardEvent.key`: go to the start screen, or mute.
export function celebrationKey(
  key: string,
  t: number,
): "start" | "mute" | undefined {
  if (key === "Escape") return "start";
  if (key === "m" || key === "M") return "mute";
  if ((key === " " || key === "Enter") && t >= KEYS_FROM_MS) return "start";
  return undefined;
}
