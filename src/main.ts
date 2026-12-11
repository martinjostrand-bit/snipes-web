import { advance, TICK_MS } from "./core/loop";
import { isSkill } from "./core/skill";
import { createGame, type GameState } from "./core/state";
import { inputFromKeys } from "./input/keyboard";
import { createSounds, soundsFor, type Sound } from "./render/sound";
import { startLooks, tickLooks, type Looks } from "./render/sprites";
import {
  drawStart,
  START_LINES,
  startFrame,
  startLook,
  startTimes,
  type StartTimes,
} from "./render/start";
import {
  CELL_PX,
  drawGame,
  drawHud,
  drawPanel,
  drawPreview,
  drawTitle,
  nestExplosions,
  VIEW_COLS,
  VIEW_ROWS,
} from "./render/view";

// Spec 4.2: wires the layers together and runs the loop.
// After a long pause (a hidden tab), catch up at most this much game time.
const MAX_FRAME_MS = 100;

const TITLE = `Vermaze 82 v${__APP_VERSION__}`;

// Spec 2.7 and 3: what is stored locally: the last skill level started, and the best score
// for each skill level.
const SKILL_KEY = "vermaze-82.skill";
const bestKey = (skill: string): string => `vermaze-82.best.${skill}`;
// Spec 3: mute is stored locally too, as MUTED; anything else stored means sound is on.
const MUTE_KEY = "vermaze-82.mute";
const MUTED = "on";

// Spec 3: the game works without storage, and then nothing is stored.
function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function save(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Nothing is stored.
  }
}

// Spec 3: the skill level shown at first is the last one started, if it is valid; else A1.
function loadSkill(): string {
  const skill = load(SKILL_KEY);
  return skill !== null && isSkill(skill) ? skill : "A1";
}

// Spec 2.7 and 3: the best score stored for `skill`, 0 if there is none.
function loadBest(skill: string): number {
  const best = load(bestKey(skill));
  return best !== null && /^\d+$/.test(best) ? Number(best) : 0;
}

// Spec 4.3: the seed in `?seed=N`, when N is a whole number from 0 to 2^32 - 1 written in
// decimal digits; otherwise undefined.
function seedFrom(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return undefined;
  const seed = Number(value);
  return seed <= 2 ** 32 - 1 ? seed : undefined;
}

// Spec 3.1: the window around the start screen's frame, and its background.
const START_BACKGROUND = "#05070d";

// Spec 3 and 3.1: sizes `canvas` to the window. The start screen (`start`) fills it at the
// display's device-pixel resolution; the other screens are the view of the maze plus one HUD
// row, scaled in whole-number steps to fit it.
function fit(canvas: HTMLCanvasElement, start: boolean): void {
  const { innerWidth, innerHeight, devicePixelRatio } = window;
  const size = (width: number, height: number, scale: number): void => {
    // Setting the size clears the canvas, so it is only set when it changes.
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    canvas.style.width = `${scale * width}px`;
    canvas.style.height = `${scale * height}px`;
  };
  if (start) {
    size(
      Math.round(innerWidth * devicePixelRatio),
      Math.round(innerHeight * devicePixelRatio),
      1 / devicePixelRatio,
    );
    return;
  }
  const width = VIEW_COLS * CELL_PX;
  const height = (VIEW_ROWS + 1) * CELL_PX;
  const scale = Math.floor(Math.min(innerWidth / width, innerHeight / height));
  size(width, height, Math.max(1, scale));
}

// Spec 3.2: the page's one audio context, made on the first key press that the browser lets
// start sound, and the function that plays its sounds; none without Web Audio. Browsers let
// a page start sound only on a key press that counts as interacting with it, which Esc does
// not. If Web Audio is missing or fails, the page runs silently.
let audio: AudioContext | undefined;
let playSound: ((sound: Sound) => void) | undefined;
function startAudio(): void {
  if (typeof window.AudioContext !== "function") return;
  if ("userActivation" in navigator && !navigator.userActivation.isActive) {
    return;
  }
  try {
    if (audio === undefined) {
      audio = new AudioContext();
      playSound = createSounds(audio, Math.random);
    }
    if (audio.state === "suspended") audio.resume().catch(() => undefined);
  } catch {
    // No sound.
  }
}

const canvas = document.querySelector<HTMLCanvasElement>("#screen");
const ctx = canvas?.getContext("2d");

// The canvas text is invisible to screen readers and tests, so it is repeated as a label.
canvas?.setAttribute("role", "img");

const params = new URLSearchParams(location.search);

if (canvas && ctx && params.get("preview") === "sprites") {
  // Spec 4.3: the sprites still, instead of the game.
  fit(canvas, false);
  window.addEventListener("resize", () => fit(canvas, false));
  drawPreview(ctx);
  canvas.setAttribute("aria-label", "Sprite preview");
} else if (canvas && ctx && params.get("preview") === "sounds") {
  // Spec 4.3: the sound preview, instead of the game: 1, 2, 3 and 4 play the four sounds, on a
  // key press and not its auto-repeat, whatever the stored mute.
  const sounds: Sound[] = [
    "vermazerShot",
    "mazeratShot",
    "mazeratHit",
    "nestExplosion",
  ];
  const lines = sounds.map((sound, i) => `${i + 1} ${sound}`);
  fit(canvas, false);
  window.addEventListener("resize", () => fit(canvas, false));
  drawTitle(ctx, lines);
  canvas.setAttribute("aria-label", lines.join("; "));
  window.addEventListener("keydown", (e) => {
    startAudio();
    const sound = sounds[["1", "2", "3", "4"].indexOf(e.key)];
    if (!e.repeat && sound !== undefined) playSound?.(sound);
  });
} else if (canvas && ctx) {
  const seed = seedFrom(params.get("seed"));
  // Spec 4.3: for tests, `?won=1` starts every game with no nests and no Mazerats.
  const wonAtOnce = params.get("won") === "1";

  // Spec 3: start -> title -> playing <-> paused -> won or game over ("ended") -> playing or
  // start.
  let screen: "start" | "title" | "playing" | "paused" | "ended" = "start";
  let skill = loadSkill();
  // The best score for `skill`; on the won and game-over screens, including this game.
  let best = loadBest(skill);
  let newBest = false;
  let state: GameState | undefined;
  // Spec 3: how the sprites look, changed once per tick that runs.
  let looks: Looks | undefined;
  let carriedMs = 0;
  // Spec 3: the nest explosions of this game, each centre in maze cells and the frame time it
  // began at, and the time of the last frame. They run on whatever the screen shows, until the
  // game is left or a new one starts.
  let explosions: { x: number; y: number; from: number }[] = [];
  let last: number | undefined;
  // Spec 3: sound starts muted only when storage holds the game's own muted value.
  let muted = load(MUTE_KEY) === MUTED;
  // Spec 3.1: the start screen's random times, the frame time its time counts from (none
  // before its first frame) and its time in ms.
  let times: StartTimes = startTimes(Math.random);
  let startFrom: number | undefined;
  let startMs = 0;

  const refit = (): void => fit(canvas, screen === "start");
  refit();
  window.addEventListener("resize", refit);

  // Spec 3.1: each time the start screen is shown, its time starts again from 0 and its random
  // times are drawn again.
  const showStart = (): void => {
    screen = "start";
    times = startTimes(Math.random);
    startFrom = undefined;
    startMs = 0;
    explosions = [];
    refit();
  };

  // Spec 2.1, 3 and 4.3: a new game at the skill level shown, from a new seed unless the URL
  // gives one.
  const start = (): void => {
    save(SKILL_KEY, skill);
    const gameSeed = seed ?? Math.floor(Math.random() * 2 ** 32);
    const game = createGame(gameSeed, skill);
    // A new game has no Mazerats yet.
    state = wonAtOnce ? { ...game, nests: [] } : game;
    looks = startLooks(gameSeed);
    carriedMs = 0;
    explosions = [];
    screen = "playing";
  };

  // Spec 2.8 and 3: the keys that change the screen, by `KeyboardEvent.key`.
  const press = (key: string): void => {
    if (screen === "start") {
      // Spec 3.1: Space or Enter goes on to the title; every other key does nothing.
      if (key === " " || key === "Enter") {
        screen = "title";
        best = loadBest(skill);
        refit();
      }
    } else if (screen === "title") {
      if (/^[a-z]$/i.test(key)) skill = key.toUpperCase() + skill[1];
      else if (/^[1-9]$/.test(key)) skill = skill[0] + key;
      else if (key === "Enter") start();
      best = loadBest(skill);
    } else if (key.toUpperCase() === "M") {
      // Spec 2.8 and 3: mute on every screen but the start screen and the title, without changing the screen.
      muted = !muted;
      save(MUTE_KEY, muted ? MUTED : "off");
    } else if (screen === "ended") {
      if (key === "Enter" || key.toUpperCase() === "R") start();
      else if (key === "Escape") showStart();
    } else if (key === "Escape" || key.toUpperCase() === "P") {
      screen = screen === "playing" ? "paused" : "playing";
    }
  };

  // Spec 2.7 and 3: at the end of a game, its score is stored if it is a new best.
  const end = (score: number): void => {
    const before = loadBest(skill);
    newBest = score > before;
    if (newBest) save(bestKey(skill), String(score));
    best = Math.max(before, score);
    screen = "ended";
  };

  // Draws the screen, and repeats its text in the canvas's label for screen readers and tests.
  let label = "";
  const show = (): void => {
    let text: string[];
    if (screen === "start") {
      // Spec 3.1: the frame scaled to fit the canvas and centred, on the background.
      const frame = startFrame(canvas.width, canvas.height);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = START_BACKGROUND;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(frame.scale, 0, 0, frame.scale, frame.x, frame.y);
      drawStart(ctx, startLook(times, startMs));
      ctx.restore();
      text = [...START_LINES];
    } else if (
      screen === "title" ||
      state === undefined ||
      looks === undefined
    ) {
      text = [
        TITLE,
        `Skill level: ${skill}`,
        `Best: ${best}`,
        "Type a letter and a digit to change the skill level",
        "Arrow keys move, Space faster, W A S D fire, P pause, M mute",
        "Press Enter to start",
      ];
      drawTitle(ctx, text);
    } else {
      // Spec 3: drawn the fraction of a tick after the last step that has passed since it.
      const now = last ?? 0;
      drawGame(
        ctx,
        state,
        carriedMs / TICK_MS,
        looks,
        explosions.map(({ x, y, from }) => ({ x, y, ms: now - from })),
      );
      const hud = [
        `Score: ${state.score}`,
        `Lives: ${state.lives}`,
        `Skill: ${skill}`,
        `Nests: ${state.nests.length}`,
        // Spec 3: the enemies left are the Mazerats and the ghosts.
        `Enemies: ${state.mazerats.length + state.ghosts.length}`,
      ].join("   ");
      drawHud(ctx, hud);
      text = [hud];
      if (screen === "paused") {
        const panel = ["Paused", "P or Esc to resume"];
        drawPanel(ctx, panel);
        text = [...panel, hud];
      } else if (screen === "ended") {
        const panel = [
          state.cleared ? "You won" : "Game over",
          `Score: ${state.score}`,
          `Best: ${best}`,
          ...(newBest ? ["New best!"] : []),
          "Enter or R to play again, Esc for the start screen",
        ];
        drawPanel(ctx, panel);
        text = panel;
      }
    }
    if (text.join("; ") !== label) {
      label = text.join("; ");
      canvas.setAttribute("aria-label", label);
    }
  };

  // Spec 2.8: the keys held, by KeyboardEvent.code.
  const held = new Set<string>();
  window.addEventListener("keydown", (e) => {
    held.add(e.code);
    startAudio();
    // Spec 3: the keys that change the screen, the skill level, pause or mute act on a key
    // press, not on its auto-repeat. The new screen is shown at once, not only at the next
    // frame.
    if (!e.repeat) {
      press(e.key);
      show();
    }
  });
  window.addEventListener("keyup", (e) => held.delete(e.code));
  // Keys released while the window is not focused send no keyup.
  window.addEventListener("blur", () => held.clear());

  const frame = (now: number): void => {
    const elapsed = last === undefined ? 0 : Math.min(now - last, MAX_FRAME_MS);
    last = now;
    // Spec 3.1: the start screen's time, from the first frame after it was shown.
    if (screen === "start") {
      startFrom ??= now;
      startMs = now - startFrom;
    }
    // Spec 4.3: no tick runs while paused.
    if (screen === "playing" && state !== undefined && looks !== undefined) {
      const before = state;
      let ticked: GameState[];
      ({ state, carriedMs, ticked } = advance(
        state,
        inputFromKeys(held),
        carriedMs,
        elapsed,
      ));
      for (const s of ticked) looks = tickLooks(looks, s);
      // Spec 3: a nest destroyed in these ticks explodes from this frame, the first drawn
      // after them.
      for (const centre of nestExplosions(before, state)) {
        explosions.push({ ...centre, from: now });
      }
      // Spec 3.2: the sounds for what happened in the frame's ticks, unless muted.
      if (playSound !== undefined && !muted) {
        for (const sound of soundsFor(before, ticked, carriedMs / TICK_MS)) {
          playSound(sound);
        }
      }
      if (state.cleared || state.gameOver) end(state.score);
    }
    show();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
