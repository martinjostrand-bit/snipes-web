import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import type { Point } from "../../src/core/grid";
import { createRng, nextFloat } from "../../src/core/rng";
import {
  createGame,
  NO_INPUT,
  step,
  type GameState,
  type InputState,
} from "../../src/core/state";
import { recordingContext } from "../recorder";
// Namespace imports, so that a missing export fails these tests one by one.
import * as sprites from "../../src/render/sprites";
import * as view from "../../src/render/view";

// Spec 3 (A ghost's burst; Design principle 5), 4.3, 6.2 and 9.1 WP 29: the game state keeps the
// positions of the ghosts that burst on the latest tick (`state.bursts`, see
// tests/unit/ghost-burst.test.ts) as view-only data: the rules never read it, so it never
// changes what they decide on a later tick, and replays are unchanged.
//
// - Whole games at Z9 (ghosts, burst chance 1/32), the Vermazer standing still and firing in a
//   new direction every half second, with lives enough to play on: on every tick the game is
//   also stepped from the same state with its `bursts` replaced by other positions (and by
//   none, after a burst), and the states that gives equal the game's own. These games were
//   chosen because a ghost bursts in them; a guard checks that one does.
// - Every tick of them, `bursts` holds at most one position, only on a tick the Vermazer died,
//   and that position is one where a ghost was before the tick (a ghost does not move on the
//   step it bursts on, 2.4).
// - The recorded games of tests/sim/replay.test.ts replay the same with `bursts` changed before
//   every tick.
// - With the view running, bursts drawn by `drawGame` (with its seventh argument, the bursts
//   `ghostBursts` finds) change nothing in the game.

type Axis = InputState["moveX"];

const MINUTE = 60 * 60;
const SLOW = 120_000;
const AXES: readonly Axis[] = [-1, 0, 1];
// Positions no ghost burst at, put in place of the ones the game keeps.
const JUNK: readonly Point[] = [
  { x: 3, y: 5 },
  { x: 200, y: 100 },
];

// Draws whole numbers below n from the game's own PRNG, seeded with `seed`.
function drawer(seed: number): (n: number) => number {
  let rng = createRng(seed);
  return (n) => {
    let v: number;
    [v, rng] = nextFloat(rng);
    return Math.floor(v * n);
  };
}

// Standing still and firing: every 30 ticks a new fire direction, (fireX, fireY) drawn from
// [-1, 0, 1] each, down when both are 0.
function standAndFire(seed: number, ticks: number): InputState[] {
  const draw = drawer(seed);
  const log: InputState[] = [];
  let keys = NO_INPUT;
  for (let t = 0; t < ticks; t++) {
    if (t % 30 === 0) {
      const fireX = AXES[draw(3)];
      const fireY = AXES[draw(3)];
      keys = {
        ...NO_INPUT,
        fireX,
        fireY: fireX === 0 && fireY === 0 ? 1 : fireY,
      };
    }
    log.push(keys);
  }
  return log;
}

function withBursts(state: GameState, bursts: readonly Point[]): GameState {
  return { ...state, bursts };
}

// The states compare without the maze, the same object all game long.
function sameState(a: GameState, b: GameState): boolean {
  return (
    a.maze === b.maze &&
    isDeepStrictEqual({ ...a, maze: null }, { ...b, maze: null })
  );
}

interface Watch {
  readonly problems: string[];
  bursts: number;
}

// Steps `state` with `keys`, checking that the same tick from the state with other bursts kept
// gives the same, and that the bursts it keeps are as 3 says.
function checkedStep(
  watch: Watch,
  state: GameState,
  keys: InputState,
  tick: number,
): GameState {
  const report = (what: string): void => {
    if (watch.problems.length < 10)
      watch.problems.push(`tick ${tick}: ${what}`);
  };
  const next = step(state, keys);
  const others = state.bursts.length > 0 ? [JUNK, []] : [JUNK];
  for (const bursts of others) {
    const other = step(withBursts(state, bursts), keys);
    if (!sameState(other, next)) {
      report(
        `with bursts ${JSON.stringify(bursts)} kept instead of ${JSON.stringify(state.bursts)}, the tick gives another state`,
      );
    }
  }
  const bursts = next.bursts;
  if (bursts.length > 0) {
    watch.bursts += bursts.length;
    if (bursts.length > 1) report(`${bursts.length} ghosts burst on one tick`);
    if (!(state.respawn === 0 && next.respawn > 0)) {
      report("a ghost burst without killing the Vermazer");
    }
    for (const p of bursts) {
      if (!state.ghosts.some((g) => g.x === p.x && g.y === p.y)) {
        report(`a burst at (${p.x}, ${p.y}), where no ghost was`);
      }
    }
  }
  return next;
}

function play(seed: number, skill: string, ticks: number): Watch {
  const watch: Watch = { problems: [], bursts: 0 };
  let state: GameState = { ...createGame(seed, skill), lives: 1000 };
  for (const [i, keys] of standAndFire(seed + 1, ticks).entries()) {
    if (state.cleared || state.gameOver) break;
    state = checkedStep(watch, state, keys, i + 1);
  }
  return watch;
}

describe("3 Presentation: A ghost's burst / 6.2: the burst positions in the game state never change what the rules read", () => {
  it.each([
    [1, "Z9"],
    [7, "Z9"],
  ] as const)(
    "seed %d at %s, two minutes standing and firing all round: every tick is the same with other burst positions kept, and a ghost bursts",
    (seed, skill) => {
      const watch = play(seed, skill, 2 * MINUTE);
      expect(watch.problems).toEqual([]);
      // Guard: a ghost burst, so the tick after it was stepped with its position kept.
      expect(watch.bursts).toBeGreaterThan(0);
    },
    SLOW,
  );

  it(
    "a new game keeps none, and a game with no ghosts never keeps any",
    () => {
      const watch: Watch = { problems: [], bursts: 0 };
      let state: GameState = { ...createGame(5, "A9"), lives: 1000 };
      expect(state.bursts).toEqual([]);
      for (const [i, keys] of standAndFire(6, MINUTE).entries()) {
        if (state.cleared || state.gameOver) break;
        state = checkedStep(watch, state, keys, i + 1);
        expect(state.bursts).toEqual([]);
      }
      expect(watch.problems).toEqual([]);
    },
    SLOW,
  );
});

// --- The recorded games ---------------------------------------------------------------------

type Run = readonly [ticks: number, input: InputState];

interface Recording {
  readonly seed: number;
  readonly skill: string;
  readonly inputs: readonly Run[];
}

const RECORDINGS = JSON.parse(
  readFileSync(new URL("recorded-games.json", import.meta.url), "utf8"),
) as Recording[];

function ticksOf(recording: Recording): InputState[] {
  return recording.inputs.flatMap(([ticks, input]) =>
    new Array<InputState>(ticks).fill(input),
  );
}

describe("6.2 Determinism: the recorded games replay the same whatever burst positions are kept", () => {
  it.each(RECORDINGS.map((r) => [`${r.skill} seed ${r.seed}`, r] as const))(
    "%s: every tick is the same as the plain replay, with other burst positions kept before each tick",
    (_, recording) => {
      let plain = createGame(recording.seed, recording.skill);
      let changed = plain;
      ticksOf(recording).forEach((input, tick) => {
        if (plain.cleared || plain.gameOver) return;
        plain = step(plain, input);
        changed = step(withBursts(changed, tick % 2 === 0 ? JUNK : []), input);
        if (!sameState(changed, plain)) {
          expect.fail(`the replays differ after tick ${tick + 1}`);
        }
      });
      expect(plain.ticks).toBeGreaterThan(0);
    },
    SLOW,
  );
});

// --- Drawing ----------------------------------------------------------------------------------

describe("3 Presentation: A ghost's burst / 4.3: drawing the bursts changes nothing in the game", () => {
  it(
    "seed 1 at Z9: every tick's game state, its PRNG included, is the same with the bursts drawn",
    () => {
      const log = standAndFire(2, 2 * MINUTE);
      // Both runs start from the same game, so that they share its maze.
      const start: GameState = { ...createGame(1, "Z9"), lives: 1000 };
      const run = (draw: boolean): GameState[] => {
        let state = start;
        let looks = sprites.startLooks(1);
        const states: GameState[] = [];
        // The bursts running, each centre and the tick it began on.
        let running: { x: number; y: number; from: number }[] = [];
        for (const [i, keys] of log.entries()) {
          state = step(state, keys);
          states.push(state);
          if (!draw) continue;
          looks = sprites.tickLooks(looks, state);
          for (const centre of view.ghostBursts([state])) {
            running.push({ ...centre, from: i });
          }
          running = running.filter((b) => i - b.from < 30);
          if (running.length > 0 || i % 60 === 0) {
            const bursts = running.map(({ x, y, from }) => ({
              x,
              y,
              ms: ((i - from) * 1000) / 60,
            }));
            view.drawGame(
              recordingContext().ctx,
              state,
              0.5,
              looks,
              [],
              undefined,
              bursts,
            );
          }
        }
        return states;
      };
      const without = run(false);
      const drawn = run(true);
      expect(drawn).toHaveLength(without.length);
      let bursts = 0;
      for (let tick = 0; tick < without.length; tick++) {
        bursts += without[tick].bursts.length;
        if (!sameState(drawn[tick], without[tick])) {
          expect.fail(`the states differ after tick ${tick + 1}`);
        }
      }
      // Guard: a ghost burst, so a burst was drawn.
      expect(bursts).toBeGreaterThan(0);
    },
    SLOW,
  );
});
