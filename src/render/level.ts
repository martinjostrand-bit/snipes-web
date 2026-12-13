import { CAMPAIGN_LEVELS, levelSkill, type LevelStats } from "../core/campaign";
import {
  blink,
  drawBorder,
  drawScene,
  sceneLook,
  sceneTimes,
  write,
  type SceneLook,
  type SceneTimes,
} from "./start";

// Spec 3.4: the level screen, shown after each campaign level but the last, drawn in the start
// screen's 680 x 460 reference frame (3.1) and animated by the time in ms since it was shown.

const ACCENT = "#35e0ff";
const LIGHT = "#aebdcc";
const WHITE = "#e8eef5";

const ROWS_Y = 245;
const ROW_GAP = 25;
const FADE_FROM = 200;
const FADE_STEP = 150;
const FADE_MS = 250;
// Spec 3.4: Space and Enter act only from this time, so that a key pressed in the last moments
// of play does not skip the screen.
export const KEYS_FROM_MS = 500;

// Spec 3.4: the level just cleared, its number n from 1 to 78, its statistics (2.11) and the
// campaign score.
export interface LevelScreen {
  readonly level: number;
  readonly stats: LevelStats;
  readonly total: number;
}

// Spec 3.4: a time as minutes, a colon and two-digit seconds, with no hours.
export function time(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// Spec 3.4: the statistic rows' labels and values, from the top.
function rows({ stats, total }: LevelScreen): [string, string][] {
  return [
    ["Enemies killed", String(stats.enemiesKilled)],
    ["Nests destroyed", String(stats.nestsDestroyed)],
    ["Time", time(stats.seconds)],
    ["Shots fired", String(stats.shotsFired)],
    ["Level points", String(stats.points)],
    ["Total points", String(total)],
  ];
}

const heading = ({ level }: LevelScreen): string =>
  `LEVEL ${levelSkill(level)} CLEARED`;
const ofLevels = ({ level }: LevelScreen): string =>
  `LEVEL ${level} OF ${CAMPAIGN_LEVELS}`;
export const CONTINUE = "PRESS SPACE TO CONTINUE";

// Spec 3.4: the level screen's text lines, which joined by "; " are its accessible name.
export function levelLines(screen: LevelScreen): string[] {
  return [
    heading(screen),
    ofLevels(screen),
    ...rows(screen).map(([label, value]) => `${label} ${value}`),
    CONTINUE,
  ];
}

// Spec 3.4: the random times of one showing of the level screen, from `random`, which gives
// numbers from 0 to 1 and is never the game's PRNG.
export function levelTimes(random: () => number): SceneTimes {
  return sceneTimes(random, 0);
}

// Spec 3.4: how the level screen looks at time `t` ms since it was shown.
export interface LevelLook extends SceneLook {
  /** The opacity of each statistic row, from the top. */
  readonly rows: readonly number[];
  /** The opacity of "PRESS SPACE TO CONTINUE". */
  readonly text: number;
}

// Spec 3.4: the look at `t` ms, which must not go down from one call to the next for the same
// `times`.
export function levelLook(times: SceneTimes, t: number): LevelLook {
  return {
    ...sceneLook(times, t, 0),
    rows: [0, 1, 2, 3, 4, 5].map((k) =>
      Math.min(1, Math.max(0, (t - FADE_FROM - FADE_STEP * k) / FADE_MS)),
    ),
    text: blink(t),
  };
}

// Spec 3.4: draws the level screen for `screen` as it looks (`look`) in the reference frame, at
// the context's current transform. The background is left to the page.
export function drawLevel(
  ctx: CanvasRenderingContext2D,
  screen: LevelScreen,
  look: LevelLook,
): void {
  ctx.save();
  drawBorder(ctx);
  write(ctx, heading(screen), 340, 64, 28, ACCENT, 4, "center");
  write(ctx, ofLevels(screen), 340, 98, 13, LIGHT, 4, "center");
  drawScene(ctx, 170, look);
  drawRows(ctx, rows(screen), ROWS_Y, look.rows);
  drawContinue(ctx, look.text);
  ctx.restore();
}

// Spec 3.4: the statistic rows from y `top`, 25 px apart, each at its opacity in `opacities`;
// the last is "Total points".
export function drawRows(
  ctx: CanvasRenderingContext2D,
  rows: readonly [string, string][],
  top: number,
  opacities: readonly number[],
): void {
  rows.forEach(([label, value], k) => {
    const y = top + ROW_GAP * k;
    const total = k === rows.length - 1;
    ctx.globalAlpha = opacities[k];
    write(ctx, label, 190, y, 16, total ? ACCENT : LIGHT, 0, "left");
    write(ctx, value, 490, y, 16, total ? ACCENT : WHITE, 0, "right");
  });
}

// Spec 3.4: "PRESS SPACE TO CONTINUE" at its opacity.
export function drawContinue(
  ctx: CanvasRenderingContext2D,
  opacity: number,
): void {
  ctx.globalAlpha = opacity;
  write(ctx, CONTINUE, 340, 418, 16, ACCENT, 4, "center");
}

// Spec 2.8 and 3.4: what a key press does on the level screen at `t` ms, by
// `KeyboardEvent.key`: start the next level, end the campaign for the start screen, or mute.
export function levelKey(
  key: string,
  t: number,
): "next" | "start" | "mute" | undefined {
  if (key === "Escape") return "start";
  if (key === "m" || key === "M") return "mute";
  if ((key === " " || key === "Enter") && t >= KEYS_FROM_MS) return "next";
  return undefined;
}
