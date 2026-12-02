import { describe, expect, it } from "vitest";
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

// Spec 3, 4.3, 6.2 and 9.1 WP 11c: the sprites' random blinks, eyebrows and mouths come from a
// generator in render/, never from the game's PRNG, and the drawing changes nothing in the
// game: game states with the view running equal those without it. With the view running,
// each tick is followed by `tickLooks(looks, state)` and a few frames of `drawGame(ctx, state,
// alpha, looks)` (see tests/unit/looks.test.ts).

type Axis = InputState["moveX"];

const TICKS = 30 * 60; // half a minute at 60 ticks/s (4.3)

// A scripted input: moving and firing in turns, now and then with Space held.
function inputAt(tick: number): InputState {
  const phase = Math.floor(tick / 45);
  const dirs: [Axis, Axis][] = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
  ];
  const [moveX, moveY] = dirs[phase % 8];
  const [fireX, fireY] = dirs[(phase * 3 + 1) % 8];
  return {
    ...NO_INPUT,
    moveX,
    moveY,
    fireX,
    fireY,
    fast: phase % 5 === 4,
  };
}

// The states of a game, tick by tick, with or without the view running.
function run(seed: number, skill: string, withView: boolean): GameState[] {
  let state = createGame(seed, skill);
  let looks = withView ? sprites.startLooks(seed) : undefined;
  const states = [state];
  for (let tick = 1; tick <= TICKS; tick++) {
    state = step(state, inputAt(tick));
    if (looks !== undefined) {
      looks = sprites.tickLooks(looks, state);
      for (const alpha of [0, 0.5, 0.9]) {
        view.drawGame(recordingContext().ctx, state, alpha, looks);
      }
    }
    states.push(state);
  }
  return states;
}

describe("4.3 Game loop and determinism / 6.2: the view changes nothing in the game", () => {
  it.each([
    [3, "Z5"],
    [11, "D3"],
    [2026, "A9"],
  ])(
    "seed %d at %s: every tick's game state, its PRNG included, is the same with the view running",
    (seed, skill) => {
      const without = run(seed, skill, false);
      const withView = run(seed, skill, true);
      expect(withView).toHaveLength(without.length);
      for (let tick = 1; tick < without.length; tick++) {
        // The maze, the same object all game long, is compared once, at the end.
        expect({ ...withView[tick], maze: null }, `tick ${tick}`).toEqual({
          ...without[tick],
          maze: null,
        });
      }
      expect(withView.at(-1)?.maze).toEqual(without.at(-1)?.maze);
    },
    60_000,
  );
});
