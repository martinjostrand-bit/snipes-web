import { step, type GameState, type InputState } from "./state";

// Spec 4.3: game logic runs at a fixed 60 ticks per second, whatever the frame rate.
export const TICK_MS = 1000 / 60;

// Spec 4.3: the accumulator loop. Runs one step for every whole tick in the time carried over
// from earlier frames plus this frame's, and carries the rest over to the next frame.
// `ticked` holds the state after each tick it ran, in order, for the view's looks (3); it has
// none after the tick that won or lost the game.
export function advance(
  state: GameState,
  input: InputState,
  carriedMs: number,
  elapsedMs: number,
): { state: GameState; carriedMs: number; ticked: GameState[] } {
  let current = state;
  let time = carriedMs + elapsedMs;
  const ticked: GameState[] = [];
  while (time >= TICK_MS) {
    // Spec 2.2 and 2.7: no tick runs once the game is won or over.
    if (!current.cleared && !current.gameOver) {
      current = step(current, input);
      ticked.push(current);
    }
    time -= TICK_MS;
  }
  return { state: current, carriedMs: time, ticked };
}
