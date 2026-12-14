import {
  CAMPAIGN_LEVELS,
  campaignTotals,
  levelSkill,
  levelStats,
  type LevelStats,
} from "./core/campaign";
import { advance, TICK_MS } from "./core/loop";
import { isSkill } from "./core/skill";
import { createGame, type GameState } from "./core/state";
import { inputFromKeys } from "./input/keyboard";
import {
  celebrationKey,
  celebrationLines,
  celebrationLook,
  celebrationTimes,
  drawCelebration,
  type CelebrationScreen,
  type CelebrationTimes,
} from "./render/celebration";
import {
  drawLevel,
  levelKey,
  levelLines,
  levelLook,
  levelTimes,
  type LevelScreen,
} from "./render/level";
import { createSounds, soundsFor, type Sound } from "./render/sound";
import { startLooks, tickLooks, type Looks } from "./render/sprites";
import {
  drawStart,
  START_LINES,
  startFrame,
  startLook,
  startTimes,
  type SceneTimes,
  type StartTimes,
} from "./render/start";
import {
  buildUpLook,
  buildUpTimes,
  CELL_PX,
  dissolveTimes,
  drawGame,
  drawHud,
  drawEffectsPreview,
  drawPanel,
  drawPreview,
  drawTitle,
  EFFECT_LABELS,
  EFFECTS_REPEAT_MS,
  ghostBursts,
  nestExplosions,
  previewSparks,
  puffsAt,
  sparksAt,
  VIEW_COLS,
  VIEW_ROWS,
  type Puffs,
  type Sparks,
  type VermazerEffect,
} from "./render/view";

// Spec 4.2: wires the layers together and runs the loop.
// After a long pause (a hidden tab), catch up at most this much game time.
const MAX_FRAME_MS = 100;
// Spec 2.11: how long a cleared campaign level stays drawn before the level screen.
const CLEARING_MS = 600;

const TITLE = `Vermaze 82 v${__APP_VERSION__}`;

// Spec 2.7, 2.11 and 3: what is stored locally: the last skill level started, the best score
// for each skill level and the best campaign score.
const SKILL_KEY = "vermaze-82.skill";
const bestKey = (skill: string): string => `vermaze-82.best.${skill}`;
const CAMPAIGN_KEY = "vermaze-82.best-campaign";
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

// Spec 2.7, 2.11 and 3: the best score stored at `key`, 0 if there is none or it is not a
// whole number.
function loadBest(key: string): number {
  const best = load(key);
  return best !== null && /^\d+$/.test(best) ? Number(best) : 0;
}

// Spec 4.3: the seed in `?seed=N`, when N is a whole number from 0 to 2^32 - 1 written in
// decimal digits; otherwise undefined.
function seedFrom(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return undefined;
  const seed = Number(value);
  return seed <= 2 ** 32 - 1 ? seed : undefined;
}

// Spec 3.1 and 3.4: the window around the frame of the start, level and celebration screens,
// and its background.
const START_BACKGROUND = "#05070d";

// Spec 3, 3.1 and 3.4: sizes `canvas` to the window. The start, level and celebration screens
// (`start`) fill it at the display's device-pixel resolution; the other screens are the view of
// the maze plus one HUD row, scaled in whole-number steps to fit it.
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
} else if (canvas && ctx && params.get("preview") === "effects") {
  // Spec 4.3: the effects, instead of the game. The dissolve, build-up and burst begin again
  // every 1,500 ms from the first frame, with new random draws, and the sparks keep coming. No
  // key does anything.
  fit(canvas, false);
  window.addEventListener("resize", () => fit(canvas, false));
  canvas.setAttribute("aria-label", EFFECT_LABELS.join("; "));
  let first: number | undefined;
  let round = -1;
  let dissolve: number[] = [];
  let buildUp: number[] = [];
  let sparks: Sparks | undefined;
  const frame = (now: number): void => {
    first ??= now;
    const ms = now - first;
    if (Math.floor(ms / EFFECTS_REPEAT_MS) !== round) {
      round = Math.floor(ms / EFFECTS_REPEAT_MS);
      dissolve = dissolveTimes(Math.random);
      buildUp = buildUpTimes(Math.random);
    }
    sparks = previewSparks(sparks, now, Math.random);
    drawEffectsPreview(
      ctx,
      dissolve,
      buildUp,
      ms % EFFECTS_REPEAT_MS,
      sparks,
      now,
    );
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
} else if (canvas && ctx) {
  const seed = seedFrom(params.get("seed"));
  // Spec 4.3: for tests, `?won=1` starts every game with no nests and no Mazerats.
  const wonAtOnce = params.get("won") === "1";

  // Spec 3: start -> title -> playing <-> paused -> won or game over ("ended") -> playing or
  // start. Spec 2.11: in a campaign, a cleared level is drawn for 600 ms ("clearing") before
  // the level screen ("level"), which leads to the next level, or after Z9 the celebration
  // screen ("celebration"), which leads to the start screen.
  let screen:
    | "start"
    | "title"
    | "playing"
    | "paused"
    | "ended"
    | "clearing"
    | "level"
    | "celebration" = "start";
  let skill = loadSkill();
  // The best score for `skill`; on the won and game-over screens, including this game, or in a
  // campaign the best campaign score.
  let best = loadBest(bestKey(skill));
  let newBest = false;
  // Spec 2.11: the best campaign score, shown on the title.
  let campaignBest = loadBest(CAMPAIGN_KEY);
  let state: GameState | undefined;
  // Spec 2.11: in a campaign, the level played (1 to 78) and its game as it started; undefined
  // in a single game.
  let campaign: { level: number; start: GameState } | undefined;
  // Spec 2.11: the statistics of the campaign's levels cleared so far.
  let cleared: LevelStats[] = [];
  // Spec 2.11: the frame time of the first frame drawn after a campaign level was cleared.
  let clearedAt = 0;
  // Spec 3.4: what the level and celebration screens show.
  let levelShown: LevelScreen | undefined;
  let celebrationShown: CelebrationScreen | undefined;
  // Spec 3: how the sprites look, changed once per tick that runs.
  let looks: Looks | undefined;
  let carriedMs = 0;
  // Spec 3: the nest explosions of this game, each centre in maze cells and the frame time it
  // began at, and the time of the last frame. They run on whatever the screen shows, until the
  // game is left or a new one starts.
  let explosions: { x: number; y: number; from: number }[] = [];
  // Spec 3: the ghosts' bursts, kept as the explosions are.
  let bursts: { x: number; y: number; from: number }[] = [];
  // Spec 3: the Vermazer's dissolve or build-up running, with the frame time it began at; it
  // runs on and is dropped as the explosions are.
  let vermazerEffect:
    (Omit<VermazerEffect, "ms"> & { from: number }) | undefined;
  // Spec 3: the sparks on deadly walls, kept from frame to frame and dropped as the explosions
  // are; undefined before a game's first frame.
  let sparks: Sparks | undefined;
  // Spec 3: the air puffs behind the Mazerats' shots, kept as the sparks are.
  let puffs: Puffs | undefined;
  let last: number | undefined;
  // Spec 3: sound starts muted only when storage holds the game's own muted value.
  let muted = load(MUTE_KEY) === MUTED;
  // Spec 3.1 and 3.4: the random times of the start, level and celebration screens, and the
  // frame time the screen shown counts from (none before its first frame) and its time in ms.
  let times: StartTimes = startTimes(Math.random);
  let levelAt: SceneTimes = levelTimes(Math.random);
  let celebrationAt: CelebrationTimes = celebrationTimes(Math.random);
  let screenFrom: number | undefined;
  let screenMs = 0;

  // Spec 3.1 and 3.4: the screens drawn in the start screen's frame.
  const framed = (): boolean =>
    screen === "start" || screen === "level" || screen === "celebration";
  const refit = (): void => fit(canvas, framed());
  refit();
  window.addEventListener("resize", refit);

  // Spec 3.1: each time the start screen is shown, its time starts again from 0 and its random
  // times are drawn again.
  const showStart = (): void => {
    screen = "start";
    times = startTimes(Math.random);
    screenFrom = undefined;
    screenMs = 0;
    explosions = [];
    bursts = [];
    vermazerEffect = undefined;
    sparks = undefined;
    puffs = undefined;
    refit();
  };

  // Spec 2.1, 3 and 4.3: a new game at `gameSkill` starting from `score`, from a new seed
  // unless the URL gives one.
  const newGame = (gameSkill: string, score: number): GameState => {
    const gameSeed = seed ?? Math.floor(Math.random() * 2 ** 32);
    const game = createGame(gameSeed, gameSkill, score);
    // A new game has no Mazerats yet.
    const started = wonAtOnce ? { ...game, nests: [] } : game;
    state = started;
    looks = startLooks(gameSeed);
    carriedMs = 0;
    explosions = [];
    bursts = [];
    vermazerEffect = undefined;
    sparks = undefined;
    puffs = undefined;
    screen = "playing";
    refit();
    return started;
  };

  // Spec 3: a single game at the skill level shown, which is stored as the last one started.
  const start = (): void => {
    save(SKILL_KEY, skill);
    campaign = undefined;
    newGame(skill, 0);
  };

  // Spec 2.11: campaign level n, from the campaign score.
  const playLevel = (level: number, score: number): void => {
    if (level === 1) cleared = [];
    campaign = { level, start: newGame(levelSkill(level), score) };
  };

  // Spec 2.7, 2.11 and 3: `score` is stored at `key` if it is a new best.
  const record = (key: string, score: number): void => {
    const before = loadBest(key);
    newBest = score > before;
    if (newBest) save(key, String(score));
    best = Math.max(before, score);
  };

  // Spec 2.11 and 3: leaving the game for the start screen stores nothing for its skill level;
  // leaving a campaign stores a new best campaign score.
  const leave = (): void => {
    if (campaign !== undefined && state !== undefined) {
      record(CAMPAIGN_KEY, state.score);
    }
    showStart();
  };

  // Spec 3.4: `shown`, the level or celebration screen, its time from 0.
  const showScreen = (shown: "level" | "celebration"): void => {
    screen = shown;
    screenFrom = undefined;
    screenMs = 0;
    explosions = [];
    bursts = [];
    vermazerEffect = undefined;
    sparks = undefined;
    puffs = undefined;
    refit();
  };

  // Spec 2.11 and 3.4: after the campaign level just cleared, the level screen for it, or after
  // Z9 the celebration screen with the campaign's totals, which stores a new best campaign
  // score. Each has its random times drawn again.
  const showCleared = (): void => {
    if (campaign === undefined || state === undefined) return;
    const stats = levelStats(campaign.start, state);
    cleared.push(stats);
    if (campaign.level < CAMPAIGN_LEVELS) {
      levelShown = { level: campaign.level, stats, total: state.score };
      levelAt = levelTimes(Math.random);
      showScreen("level");
      return;
    }
    celebrationShown = {
      totals: campaignTotals(cleared),
      total: state.score,
      best: loadBest(CAMPAIGN_KEY),
    };
    record(CAMPAIGN_KEY, state.score);
    celebrationAt = celebrationTimes(Math.random);
    showScreen("celebration");
  };

  // Spec 2.8 and 3: M toggles mute, which is stored.
  const toggleMute = (): void => {
    muted = !muted;
    save(MUTE_KEY, muted ? MUTED : "off");
  };

  // Spec 2.8 and 3: the keys that change the screen, by `KeyboardEvent.key`.
  const press = (key: string): void => {
    if (screen === "start") {
      // Spec 3.1: Space or Enter goes on to the title; every other key does nothing.
      if (key === " " || key === "Enter") {
        screen = "title";
        best = loadBest(bestKey(skill));
        campaignBest = loadBest(CAMPAIGN_KEY);
        refit();
      }
    } else if (screen === "title") {
      if (/^[a-z]$/i.test(key)) skill = key.toUpperCase() + skill[1];
      else if (/^[1-9]$/.test(key)) skill = skill[0] + key;
      else if (key === "Enter") start();
      // Spec 2.11: Space starts a campaign at A1, whatever skill level is shown.
      else if (key === " ") playLevel(1, 0);
      best = loadBest(bestKey(skill));
    } else if (screen === "level") {
      const action = levelKey(key, screenMs);
      if (action === "mute") toggleMute();
      else if (action === "start") leave();
      else if (action === "next" && campaign !== undefined && state) {
        playLevel(campaign.level + 1, state.score);
      }
    } else if (screen === "celebration") {
      const action = celebrationKey(key, screenMs);
      if (action === "mute") toggleMute();
      else if (action === "start") showStart();
    } else if (key.toUpperCase() === "M") {
      // Spec 2.8 and 3: mute on every screen but the start screen and the title, without changing the screen.
      toggleMute();
    } else if (screen === "ended") {
      if (key === "Enter" || key.toUpperCase() === "R") {
        // Spec 2.11: after a campaign's game over, a new campaign from A1.
        if (campaign === undefined) start();
        else playLevel(1, 0);
      } else if (key === "Escape") showStart();
    } else if (screen === "paused" && key.toUpperCase() === "Q") {
      // Spec 3: Q while paused quits the game.
      leave();
    } else if (
      screen !== "clearing" &&
      (key === "Escape" || key.toUpperCase() === "P")
    ) {
      // Spec 2.11: in the 600 ms after a campaign level is cleared, only M acts.
      screen = screen === "playing" ? "paused" : "playing";
    }
  };

  // Spec 2.7, 2.11 and 3: at the end of a game, its score is stored if it is a new best for
  // its skill level, or in a campaign for the campaign.
  const end = (score: number): void => {
    record(campaign === undefined ? bestKey(skill) : CAMPAIGN_KEY, score);
    screen = "ended";
  };

  // Draws the screen, and repeats its text in the canvas's label for screen readers and tests.
  let label = "";
  const show = (): void => {
    let text: string[];
    if (framed()) {
      // Spec 3.1 and 3.4: the frame scaled to fit the canvas and centred, on the background.
      const frame = startFrame(canvas.width, canvas.height);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = START_BACKGROUND;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(frame.scale, 0, 0, frame.scale, frame.x, frame.y);
      if (screen === "level" && levelShown !== undefined) {
        drawLevel(ctx, levelShown, levelLook(levelAt, screenMs));
        text = levelLines(levelShown);
      } else if (screen === "celebration" && celebrationShown !== undefined) {
        drawCelebration(
          ctx,
          celebrationShown,
          celebrationLook(celebrationAt, screenMs),
        );
        text = celebrationLines(celebrationShown);
      } else {
        drawStart(ctx, startLook(times, screenMs));
        text = [...START_LINES];
      }
      ctx.restore();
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
        `Space: campaign A1 to Z9, best ${campaignBest}`,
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
        vermazerEffect && { ...vermazerEffect, ms: now - vermazerEffect.from },
        bursts.map(({ x, y, from }) => ({ x, y, ms: now - from })),
        sparks?.running.map((spark) => ({ ...spark, ms: now - spark.from })),
        puffs?.running.map(({ x, y, from }) => ({ x, y, ms: now - from })),
      );
      const hud = [
        `Score: ${state.score}`,
        `Lives: ${state.lives}`,
        // Spec 3: in a campaign, the skill level is followed by the level's number of 78.
        campaign === undefined
          ? `Skill: ${state.skill}`
          : `Skill: ${state.skill} ${campaign.level}/${CAMPAIGN_LEVELS}`,
        `Nests: ${state.nests.length}`,
        // Spec 3: the enemies left are the Mazerats and the ghosts.
        `Enemies: ${state.mazerats.length + state.ghosts.length}`,
      ].join("   ");
      drawHud(ctx, hud);
      text = [hud];
      if (screen === "paused") {
        const panel = ["Paused", "P or Esc to resume, Q to quit"];
        drawPanel(ctx, panel);
        text = [...panel, hud];
      } else if (screen === "ended") {
        const panel = [
          state.cleared ? "You won" : "Game over",
          `Score: ${state.score}`,
          `Best: ${best}`,
          ...(newBest ? ["New best!"] : []),
          ...(campaign === undefined
            ? ["Enter or R to play again, Esc for the start screen"]
            : [
                `Campaign level ${state.skill} (${campaign.level} of ${CAMPAIGN_LEVELS})`,
                "Enter or R for a new campaign, Esc for the start screen",
              ]),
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
    // Spec 3.1 and 3.4: the time of the start, level or celebration screen, from the first
    // frame after it was shown.
    if (framed()) {
      screenFrom ??= now;
      screenMs = now - screenFrom;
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
      // Spec 3: so does a ghost that burst on any of them.
      for (const centre of ghostBursts(ticked)) {
        bursts.push({ ...centre, from: now });
      }
      // Spec 3: the Vermazer dissolves from the first frame after a tick it died on, and builds
      // up from the first frame after a tick it respawned on. A death during a build-up
      // dissolves only the squares the build-up had started.
      let previous = before;
      for (const s of ticked) {
        if (previous.respawn === 0 && s.respawn > 0) {
          const building =
            vermazerEffect?.kind === "buildUp" ? vermazerEffect : undefined;
          vermazerEffect = {
            kind: "dissolve",
            starts: dissolveTimes(Math.random),
            from: now,
            shown: building
              ? buildUpLook(building.starts, now - building.from).map(
                  (square) => square !== undefined,
                )
              : undefined,
          };
        } else if (previous.respawn > 0 && s.respawn === 0) {
          vermazerEffect = {
            kind: "buildUp",
            starts: buildUpTimes(Math.random),
            from: now,
          };
        }
        previous = s;
      }
      // Spec 3.2: the sounds for what happened in the frame's ticks, unless muted.
      if (playSound !== undefined && !muted) {
        for (const sound of soundsFor(before, ticked, carriedMs / TICK_MS)) {
          playSound(sound);
        }
      }
      if (state.cleared && campaign !== undefined) {
        // Spec 2.11: the cleared level stays drawn for 600 ms from this frame.
        screen = "clearing";
        clearedAt = now;
      } else if (state.cleared || state.gameOver) end(state.score);
    }
    if (screen === "clearing" && now - clearedAt >= CLEARING_MS) {
      // Spec 2.11: then the level screen, or after Z9 the celebration screen.
      showCleared();
    }
    // Spec 3: the sparks and puffs run on every frame the game is drawn, playing or not.
    if (!framed() && screen !== "title" && state !== undefined) {
      sparks = sparksAt(sparks, state, carriedMs / TICK_MS, now, Math.random);
      puffs = puffsAt(
        puffs,
        state,
        carriedMs / TICK_MS,
        now,
        screen === "paused",
      );
    }
    show();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
