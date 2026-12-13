import { TICKS_PER_SECOND } from "./score";
import type { GameState } from "./state";

// Spec 2.11: a campaign plays 78 levels, every letter A to Z with the digits 1, 5 and 9.
export const CAMPAIGN_LEVELS = 78;

const DIGITS = ["1", "5", "9"];

// Spec 2.11: level n's skill level, for n = 1 to 78: A1, A5, A9, B1 … Z9.
export function levelSkill(n: number): string {
  const letter = String.fromCharCode(65 + Math.floor((n - 1) / 3));
  return letter + DIGITS[(n - 1) % 3];
}

// Spec 2.11: the statistics of one level's game.
export interface LevelStats {
  readonly enemiesKilled: number;
  readonly nestsDestroyed: number;
  /** Spec 2.7: ⌊T/60⌋, the whole seconds the level took. */
  readonly seconds: number;
  readonly shotsFired: number;
  readonly points: number;
}

// Spec 2.11: the statistics of a level's game that started as `start` and is now `end`.
export function levelStats(start: GameState, end: GameState): LevelStats {
  return {
    enemiesKilled: end.enemiesKilled - start.enemiesKilled,
    nestsDestroyed: start.nests.length - end.nests.length,
    seconds: Math.floor((end.ticks - start.ticks) / TICKS_PER_SECOND),
    shotsFired: end.shotsFired - start.shotsFired,
    points: end.score - start.score,
  };
}

// Spec 2.11: the campaign's totals, the sums of each statistic over the levels cleared.
export function campaignTotals(levels: readonly LevelStats[]): LevelStats {
  const sum = (pick: (level: LevelStats) => number): number =>
    levels.reduce((total, level) => total + pick(level), 0);
  return {
    enemiesKilled: sum((level) => level.enemiesKilled),
    nestsDestroyed: sum((level) => level.nestsDestroyed),
    seconds: sum((level) => level.seconds),
    shotsFired: sum((level) => level.shotsFired),
    points: sum((level) => level.points),
  };
}
