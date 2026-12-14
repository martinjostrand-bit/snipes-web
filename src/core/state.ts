import { ghostBox, ghostFrom, stepGhosts, type Ghost } from "./ghosts";
import { overlaps, wrap, type Box, type Grid, type Point } from "./grid";
import {
  NEST_HITS,
  hitNests,
  nestBox,
  placeNests,
  spawnMazerats,
  type Nest,
} from "./nests";
import { BLOCK_H, BLOCK_W, generateMazeFrom, WALL_X, WALL_Y } from "./maze";
import {
  moveVermazer,
  vermazerBox,
  touchesWall,
  type Vermazer,
} from "./vermazer";
import { createRng, nextFloat, type Rng } from "./rng";
import {
  fireShot,
  MOST_BOUNCES,
  moveShots,
  shotBox,
  stepsOn,
  type Shot,
} from "./shots";
import { GHOST_POINTS, NEST_POINTS, levelBonus, MAZERAT_POINTS } from "./score";
import {
  accuracy,
  burstChance,
  checkSkill,
  features,
  nestCount,
  maxEnemies,
  startLives,
} from "./skill";
import {
  facesRight,
  MAZERAT_H,
  MAZERAT_W,
  mazeratBox,
  stepMazerats,
  type Mazerat,
} from "./mazerats";

// Spec 2.10: the Vermazer starts and respawns as near the middle of a block as it can, leaning
// up-left: its footprint 5 open cells from the block's left wall and 3 from its top wall.
const START_X = WALL_X + 1 + 5;
const START_Y = WALL_Y + 1 + 3;

// Spec 2.6: the skill level of a game started without one.
const DEFAULT_SKILL = "A1";

// Spec 2.5: ticks from one shot to the next while a fire key is held.
const FIRE_TICKS = 13;

// Spec 2.2: the delay, in ticks, from the Vermazer's death until it comes back, or, after the
// last death, until the game is over.
const RESPAWN_TICKS = 120;

// Spec 2.2 and 2.8: the keys held this tick. y grows downwards, so up is moveY = -1 and
// fireY = -1.
export interface InputState {
  readonly moveX: -1 | 0 | 1;
  readonly moveY: -1 | 0 | 1;
  /** Space held: move faster. */
  readonly fast: boolean;
  readonly fireX: -1 | 0 | 1;
  readonly fireY: -1 | 0 | 1;
}

export const NO_INPUT: InputState = {
  moveX: 0,
  moveY: 0,
  fast: false,
  fireX: 0,
  fireY: 0,
};

// Spec 3: a step being drawn sliding from the cell `from` to where it went, `age` ticks after
// the step, of the `ticks` until the next step is due.
export interface Slide {
  readonly from: Point;
  readonly ticks: number;
  readonly age: number;
}

// Spec 3: what the screen needs to draw motion sliding between cells. The rules never read it.
export interface Motion {
  /** The Vermazer's last step while it slides; undefined once it has arrived. */
  readonly vermazer: Slide | undefined;
  /** The same for each of the Mazerats, in their order. */
  readonly mazerats: readonly (Slide | undefined)[];
  /** The same for each of the ghosts, in their order. */
  readonly ghosts: readonly (Slide | undefined)[];
  /** How many of the shots, from the first, were in flight before this tick; the rest were
   * fired on it. */
  readonly movedShots: number;
  /** The last step of each of those while it slides, as for the Vermazer (2.5). */
  readonly shots: readonly (Slide | undefined)[];
  /** The same for each of the Mazerats' shots that were in flight before this tick. */
  readonly mazeratShots: readonly (Slide | undefined)[];
}

// Spec 4.3: the game state is plain data, created from a seed and changed only by step().
export interface GameState {
  /** Spec 2.6: the skill level, such as "A1". */
  readonly skill: string;
  readonly rng: Rng;
  readonly maze: Grid;
  readonly vermazer: Vermazer;
  /** The Vermazer's shots in flight. */
  readonly shots: readonly Shot[];
  /** Ticks left before the Vermazer may fire again. */
  readonly reload: number;
  /** Spec 3: the last firing direction, where the eyes look; (0, 0), ahead, at the start. */
  readonly aim: Point;
  /** Spec 2.3: the nests still alive. */
  readonly nests: readonly Nest[];
  /** Spec 2.4: the Mazerats on the map, in the order they appeared. */
  readonly mazerats: readonly Mazerat[];
  /** Spec 2.4: the ghosts on the map, in the order they appeared. */
  readonly ghosts: readonly Ghost[];
  /** Spec 2.4: the Mazerats' shots in flight. */
  readonly mazeratShots: readonly Shot[];
  /** Spec 2.2: the lives left, never below 0. */
  readonly lives: number;
  /** Spec 2.2: 0 while the Vermazer is in play; otherwise the ticks until it comes back. */
  readonly respawn: number;
  /** Spec 2.7: the score, which never goes down. */
  readonly score: number;
  /** Spec 3.2: the Mazerats and ghosts killed so far, by any shot, for the sounds. */
  readonly enemiesKilled: number;
  /** Spec 2.7: no nest and no enemy is left, which wins the game. */
  readonly cleared: boolean;
  /** Spec 2.2: the game is lost: the last life was lost 120 ticks ago. */
  readonly gameOver: boolean;
  /** Spec 2.7: the ticks stepped since the new game, the time the level has taken. */
  readonly ticks: number;
  readonly motion: Motion;
  /** Spec 3: the identity the next Mazerat or ghost to appear gets. The rules never read it. */
  readonly nextId: number;
  /** Spec 3: the identities of the Mazerats whose shot appeared on this tick, for drawing their
   * mouths. The rules never read it. */
  readonly fired: readonly number[];
  /** Spec 3: the Vermazer's shots fired so far in the game, for numbering them. The rules never
   * read it. */
  readonly shotsFired: number;
  /** Spec 3: the positions of the ghosts that burst on this tick, for drawing their bursts. The
   * rules never read it. */
  readonly bursts: readonly Point[];
}

// Spec 2.3 and 2.6: a new game at a skill level such as "A1"; anything other than a letter
// A to Z followed by a digit 1 to 9 is a RangeError. Spec 2.11: a campaign level's game starts
// with its score at the campaign score, `score`.
export function createGame(
  seed: number,
  skill = DEFAULT_SKILL,
  score = 0,
): GameState {
  checkSkill(skill);
  const [maze, afterMaze] = generateMazeFrom(createRng(seed));
  const vermazer = { x: START_X, y: START_Y, wait: 0 };
  const [nests, rng] = placeNests(
    maze,
    afterMaze,
    nestCount(skill),
    vermazerBox(vermazer),
  );
  return {
    skill,
    rng,
    maze,
    vermazer,
    shots: [],
    reload: 0,
    aim: { x: 0, y: 0 },
    nests,
    mazerats: [],
    ghosts: [],
    mazeratShots: [],
    lives: startLives(skill),
    respawn: 0,
    score,
    enemiesKilled: 0,
    cleared: false,
    gameOver: false,
    ticks: 0,
    motion: {
      vermazer: undefined,
      mazerats: [],
      ghosts: [],
      movedShots: 0,
      shots: [],
      mazeratShots: [],
    },
    nextId: 0,
    fired: [],
    shotsFired: 0,
    bursts: [],
  };
}

// Spec 2.2 to 2.5 and 4.3, in this order: the shots in flight move on, and each one that is
// on a nest, Mazerat or ghost (fired onto it, or it stepped onto the shot) or enters one hits the
// first of them in that order and disappears; a Vermazer's diagonal shot with bounces left
// bounces off walls; a Mazerat's shot or a bounced shot that reaches the Vermazer in play, and
// nothing before it, kills it at once. A Mazerat's shot does not damage a nest when the letter
// makes nests resist it. With ghosts on, a Mazerat hit only on its spear half leaves a ghost on
// its face half. The nests that are due spawn their Mazerats, the Vermazer in play moves or, with
// deadly walls on, dies where it stood on touching a wall (2.2), the Mazerats step and fire, and
// the ghosts step and may burst, each in the order they appeared; a Mazerat that touches the Vermazer in play after it moves or after the Mazerats
// step kills it, and so does a ghost that bursts. A Vermazer due to come back does so once the
// ghosts have stepped. While a fire key is held a new shot appears next to the Vermazer in play,
// independent of the way it moves, except while Space is held. A new shot stays where it
// appears until the next tick. The eyes turn to the direction of a shot fired. The steps and
// shot moves are kept for drawing them (3), and so are the Mazerats that fired; each new Mazerat
// and ghost gets its own identity. The position of a ghost that bursts is kept for drawing it.
// Spec 2.7: the Vermazer's shots score their kills, and on the tick the last nest, Mazerat and
// ghost go, the level is cleared and the bonus added. Spec 2.2: the game is over at the end of
// the 120th tick after the last death, unless the level is cleared on or before it. A game
// that is won or over is returned unchanged.
export function step(state: GameState, input: InputState): GameState {
  if (state.cleared || state.gameOver) return state;
  const { maze } = state;
  // The targets of the shots, in the order a shot hits them (2.5): the nests, then each
  // Mazerat's left and right halves, then the ghosts, then (for the Mazerats' shots and bounced
  // shots) the Vermazer. A hit holds its target's index in this list. A 2 x 2 shot over both
  // halves of a Mazerat covers as many cells of each, so it counts as the left half, the first
  // (2.4).
  const firstMazerat = state.nests.length;
  const firstGhost = firstMazerat + 2 * state.mazerats.length;
  const targets = [
    ...state.nests.map(nestBox),
    ...state.mazerats.flatMap(halves),
    ...state.ghosts.map(ghostBox),
  ];
  const vermazer = state.respawn === 0 ? [vermazerBox(state.vermazer)] : [];
  const flying = flyShots(
    maze,
    state.shots,
    state.motion.shots,
    targets,
    vermazer,
  );
  const enemy = flyShots(maze, state.mazeratShots, state.motion.mazeratShots, [
    ...targets,
    ...vermazer,
  ]);
  const hits = [...flying.hits, ...enemy.hits];
  // Spec 2.5 and 2.6: the hits that damage nests; a Mazerat's shot does no damage to a nest
  // that resists it.
  const {
    bouncing,
    deadlyWalls,
    ghosts: ghostsOn,
    nestsResist,
  } = features(state.skill);
  const damage = nestsResist ? flying.hits : hits;
  const mazeratHit = (i: number, by = hits): boolean =>
    by.includes(firstMazerat + 2 * i) || by.includes(firstMazerat + 2 * i + 1);
  const ghostHit = (i: number, by = hits): boolean =>
    by.includes(firstGhost + i);
  // Spec 2.4: the ghost of each Mazerat hit only on its spear half, in the Mazerats' order, after
  // the ghosts already there. Spec 3: new ghosts, then new Mazerats, get the next identities.
  const newGhosts = ghostsOn
    ? state.mazerats
        .filter((s, i) => {
          const face = firstMazerat + 2 * i + (facesRight(s) ? 1 : 0);
          const spear = facesRight(s) ? face - 1 : face + 1;
          return hits.includes(spear) && !hits.includes(face);
        })
        .map((s, i) => ghostFrom(maze, s, state.nextId + i))
    : [];
  const survivors = state.mazerats.filter((_, i) => !mazeratHit(i));
  const slides = state.motion.mazerats.filter((_, i) => !mazeratHit(i));
  const ghosts = [...state.ghosts.filter((_, i) => !ghostHit(i)), ...newGhosts];
  const ghostSlides = [
    ...state.motion.ghosts.filter((_, i) => !ghostHit(i)),
    ...newGhosts.map(() => undefined),
  ];
  // Spec 2.3: ghosts count toward the most enemies on the map.
  const spawned = spawnMazerats(
    maze,
    state.rng,
    hitNests(state.nests, damage),
    survivors,
    maxEnemies(state.skill) - ghosts.length,
    state.nextId + newGhosts.length,
  );
  const shotDown = hits.includes(targets.length);
  // Spec 2.2: with deadly walls on, a Vermazer in play that touches a wall dies where it stood.
  const walled =
    deadlyWalls &&
    state.respawn === 0 &&
    !shotDown &&
    touchesWall(maze, state.vermazer, input);
  const inPlay = state.respawn === 0 && !shotDown && !walled;
  const moved = inPlay
    ? moveVermazer(maze, state.vermazer, input)
    : state.vermazer;
  const touches = (all: readonly Mazerat[]) =>
    inPlay &&
    all.some((s) => overlaps(maze, mazeratBox(s), vermazerBox(moved)));
  const touchedFirst = touches(spawned.mazerats);
  const nests = spawned.nests.map(nestBox);
  const fired = stepMazerats(
    maze,
    spawned.rng,
    nests,
    spawned.mazerats,
    moved,
    accuracy(state.skill),
  );
  const { mazerats } = fired;
  const touched = touchedFirst || touches(mazerats);
  const stepped = stepGhosts(
    maze,
    fired.rng,
    nests,
    ghosts,
    moved,
    inPlay && !touched,
    burstChance(state.skill),
  );
  const kept = (_: unknown, i: number) => i !== stepped.burst;
  const mazeratShots = [...enemy.shots, ...fired.shots];
  // Spec 2.7: a nest, Mazerat or ghost destroyed on a tick on which a Vermazer's shot hit it
  // scores once.
  const byVermazer = (i: number) => flying.hits.includes(i);
  const points =
    NEST_POINTS *
      state.nests.filter(
        (h, i) =>
          byVermazer(i) &&
          h.hits + damage.filter((j) => j === i).length >= NEST_HITS,
      ).length +
    MAZERAT_POINTS *
      state.mazerats.filter((_, i) => mazeratHit(i, flying.hits)).length +
    GHOST_POINTS *
      state.ghosts.filter((_, i) => ghostHit(i, flying.hits)).length;
  const ticks = state.ticks + 1;
  const cleared =
    spawned.nests.length === 0 &&
    mazerats.length === 0 &&
    stepped.ghosts.length === 0;
  const life =
    shotDown || walled || touched || stepped.burst >= 0
      ? {
          vermazer: moved,
          lives: Math.max(0, state.lives - 1),
          respawn: RESPAWN_TICKS,
        }
      : comeBack(state, moved, spawned.nests, [
          ...mazerats.map(mazeratBox),
          ...stepped.ghosts.map(ghostBox),
          ...mazeratShots.map(shotBox),
        ]);
  let shot =
    life.respawn > 0 || state.reload > 0 || input.fast
      ? undefined
      : fireShot(maze, vermazerBox(life.vermazer), input.fireX, input.fireY);
  // Spec 2.5 and 4.3: a diagonal shot fired with bouncing on draws its N bounces, the last
  // draw of the tick.
  let rng = stepped.rng;
  if (shot && bouncing && shot.dx !== 0 && shot.dy !== 0) {
    let value: number;
    [value, rng] = nextFloat(rng);
    shot = { ...shot, bounces: Math.floor(value * MOST_BOUNCES) + 1 };
  }
  const unstepped = ghosts.filter(kept);
  const ghostSlid = ghostSlides.filter(kept);
  const motion = {
    // A Vermazer that dies goes on sliding, so that the view scrolls smoothly; on the tick it
    // comes back it appears in place.
    vermazer:
      state.respawn > 0 && life.respawn === 0
        ? undefined
        : slide(state.vermazer, life.vermazer, state.motion.vermazer),
    mazerats: mazerats.map((s, i) => slide(spawned.mazerats[i], s, slides[i])),
    ghosts: stepped.ghosts.map((g, i) => slide(unstepped[i], g, ghostSlid[i])),
    movedShots: flying.shots.length,
    shots: flying.slides,
    mazeratShots: enemy.slides,
  };
  const bonus = cleared ? levelBonus(life.lives, ticks) : 0;
  const next = {
    ...state,
    ...life,
    score: state.score + points + bonus,
    enemiesKilled:
      state.enemiesKilled +
      state.mazerats.filter((_, i) => mazeratHit(i)).length +
      state.ghosts.filter((_, i) => ghostHit(i)).length,
    cleared,
    gameOver: !cleared && life.lives === 0 && state.respawn === 1,
    ticks,
    rng,
    nests: spawned.nests,
    mazerats,
    ghosts: stepped.ghosts,
    mazeratShots,
    motion,
    nextId:
      state.nextId +
      newGhosts.length +
      spawned.mazerats.length -
      survivors.length,
    fired: fired.fired,
    // A ghost does not move on the step it bursts on.
    bursts: ghosts
      .filter((_, i) => i === stepped.burst)
      .map(({ x, y }) => ({ x, y })),
  };
  if (shot === undefined) {
    return {
      ...next,
      shots: flying.shots,
      reload: Math.max(0, state.reload - 1),
    };
  }
  return {
    ...next,
    shots: [...flying.shots, { ...shot, number: state.shotsFired + 1 }],
    shotsFired: state.shotsFired + 1,
    reload: FIRE_TICKS - 1,
    aim: { x: shot.dx, y: shot.dy },
  };
}

// Spec 2.4 and 2.10: a Mazerat's left and right halves, 2 x 2 cells each.
function halves(mazerat: Mazerat): Box[] {
  const width = MAZERAT_W / 2;
  return [0, width].map((dx) => ({
    x: mazerat.x + dx,
    y: mazerat.y,
    width,
    height: MAZERAT_H,
  }));
}

// Spec 2.5 and 3: moves `shots` on (moveShots) each on its own, so that the slide of each, from
// `slides`, is known for drawing it: a step starts a new slide from where it was, lasting until
// its next step is due, and a bounce on its first step, which leaves it in place, none.
function flyShots(
  maze: Grid,
  shots: readonly Shot[],
  slides: readonly (Slide | undefined)[],
  targets: readonly Box[],
  afterBounce: readonly Box[] = [],
): { shots: Shot[]; hits: number[]; slides: (Slide | undefined)[] } {
  const flights = shots.map((s, i) => {
    const flight = moveShots(maze, [s], targets, afterBounce);
    return {
      ...flight,
      slides: flight.shots.map((t) => {
        const age = t.age ?? 0;
        let wait = 0;
        while (!stepsOn(age + wait + 1)) wait++;
        return slide(s, { ...t, wait }, slides[i]);
      }),
    };
  });
  return {
    shots: flights.flatMap((f) => f.shots),
    hits: flights.flatMap((f) => f.hits),
    slides: flights.flatMap((f) => f.slides),
  };
}

// Spec 3: the slide of a Vermazer, Mazerat, ghost or shot that was at `before` and is at `after` at
// the end of this tick, where `last` was its slide. A step starts a new slide that lasts until
// its next step is due, its wait plus this tick; otherwise the last slide goes on until then.
function slide(
  before: Point,
  after: Point & { readonly wait: number },
  last: Slide | undefined,
): Slide | undefined {
  if (before.x !== after.x || before.y !== after.y) {
    return {
      from: { x: before.x, y: before.y },
      ticks: after.wait + 1,
      age: 0,
    };
  }
  if (last === undefined || last.age + 1 >= last.ticks) return undefined;
  return { ...last, age: last.age + 1 };
}

// Spec 2.2 and 2.10: the Vermazer that was not killed this tick. In play it stays so. Out of
// play it waits; when the wait is over it comes back at a safe spot, or waits one more tick
// when there is none. With no lives left it never comes back.
function comeBack(
  state: GameState,
  vermazer: Vermazer,
  nests: readonly Nest[],
  dangers: readonly Box[],
): Pick<GameState, "vermazer" | "lives" | "respawn"> {
  const { lives, respawn } = state;
  if (respawn !== 1) {
    return { vermazer, lives, respawn: Math.max(0, respawn - 1) };
  }
  if (lives === 0) return { vermazer, lives, respawn };
  const at = safeSpot(state.maze, vermazer, nests, dangers);
  if (at === undefined) return { vermazer, lives, respawn };
  return { vermazer: { ...at, wait: 0 }, lives, respawn: 0 };
}

// Spec 2.2 and 2.10: the start position of the safe block farthest from the block of `from`
// (by |columns| + |rows| between them, with wrap-around; ties by row, then column), or
// undefined when no block is safe. A block is safe when none of `nests` has a cell in it and
// none of `dangers` has a cell in it or in the 8 blocks around it.
function safeSpot(
  maze: Grid,
  from: Point,
  nests: readonly Nest[],
  dangers: readonly Box[],
): Point | undefined {
  const cols = maze.width / BLOCK_W;
  const rows = maze.height / BLOCK_H;
  const offset = wrap(maze, { x: from.x - WALL_X, y: from.y - WALL_Y });
  const col = Math.floor(offset.x / BLOCK_W);
  const row = Math.floor(offset.y / BLOCK_H);
  const away = (a: number, b: number, size: number) =>
    Math.min(Math.abs(a - b), size - Math.abs(a - b));
  const blocks: { col: number; row: number; distance: number }[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      blocks.push({
        col: c,
        row: r,
        distance: away(c, col, cols) + away(r, row, rows),
      });
    }
  }
  // The sort is stable, so blocks the same distance away stay in row, then column order.
  blocks.sort((a, b) => b.distance - a.distance);
  const safe = blocks.find(({ col: c, row: r }) => {
    const block = {
      x: WALL_X + c * BLOCK_W,
      y: WALL_Y + r * BLOCK_H,
      width: BLOCK_W,
      height: BLOCK_H,
    };
    const around = {
      x: block.x - BLOCK_W,
      y: block.y - BLOCK_H,
      width: 3 * BLOCK_W,
      height: 3 * BLOCK_H,
    };
    return (
      !nests.some((h) => overlaps(maze, nestBox(h), block)) &&
      !dangers.some((d) => overlaps(maze, d, around))
    );
  });
  return (
    safe && { x: START_X + safe.col * BLOCK_W, y: START_Y + safe.row * BLOCK_H }
  );
}
