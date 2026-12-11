import { ghostBox } from "../core/ghosts";
import { overlaps, type Box } from "../core/grid";
import { mazeratBox } from "../core/mazerats";
import { shotBox } from "../core/shots";
import type { GameState } from "../core/state";
import {
  drawnPositions,
  nestExplosions,
  VIEW_COLS,
  VIEW_ROWS,
  viewOrigin,
} from "./view";

// Spec 3.2: the four sounds, and the beeps kept from version 1.0.
export type Sound =
  | "vermazerShot"
  | "mazeratShot"
  | "mazeratHit"
  | "nestExplosion"
  | "death"
  | "hit";

// Spec 3.2: the sounds to play after the ticks the page ran for a frame, from `before` to the
// states after each of them, `ticked`, with the frame drawn `alpha` of a tick after the last:
// vermazerShot when the Vermazer fired a shot; a mazeratShot for each Mazerat's shot that
// appeared and a mazeratHit for each Mazerat or ghost killed, where they were in the view of
// the frame; a nestExplosion for each nest destroyed, wherever it was; and at most one beep:
// the death beep, else the hit beep for a nest hit when none was destroyed.
export function soundsFor(
  before: GameState,
  ticked: readonly GameState[],
  alpha: number,
): Sound[] {
  const last = ticked.at(-1);
  if (last === undefined) return [];
  const view: Box = {
    ...viewOrigin(last.maze, drawnPositions(last, alpha).vermazer),
    width: VIEW_COLS,
    height: VIEW_ROWS,
  };
  const seen = (boxes: readonly Box[]): number =>
    boxes.filter((box) => overlaps(last.maze, box, view)).length;
  const sounds: Sound[] = [];
  if (last.shotsFired > before.shotsFired) sounds.push("vermazerShot");
  let previous = before;
  for (const next of ticked) {
    // Spec 3: the Mazerats' shots after those that were in flight before the tick appeared on it.
    const appeared = next.mazeratShots.slice(next.motion.mazeratShots.length);
    sounds.push(...repeat("mazeratShot", seen(appeared.map(shotBox))));
    // Mazerats go only when killed; a ghost also goes when it bursts, which is not a kill but
    // happens next to the Vermazer, in the view.
    const mazerats = gone(previous.mazerats, next.mazerats);
    const ghosts = gone(previous.ghosts, next.ghosts);
    const burst =
      mazerats.length +
      ghosts.length -
      (next.enemiesKilled - previous.enemiesKilled);
    const hits =
      seen(mazerats.map(mazeratBox)) +
      Math.max(0, seen(ghosts.map(ghostBox)) - burst);
    sounds.push(...repeat("mazeratHit", hits));
    previous = next;
  }
  const destroyed = nestExplosions(before, last).length;
  sounds.push(...repeat("nestExplosion", destroyed));
  const beep = beepFor(before, last, destroyed);
  if (beep !== undefined) sounds.push(beep);
  return sounds;
}

function repeat(sound: Sound, times: number): Sound[] {
  return Array.from({ length: times }, () => sound);
}

// The ones of `was` that are not in `now`, by identity.
function gone<T extends { readonly id: number }>(
  was: readonly T[],
  now: readonly T[],
): T[] {
  return was.filter((a) => !now.some((b) => b.id === a.id));
}

function beepFor(
  before: GameState,
  after: GameState,
  destroyed: number,
): Sound | undefined {
  if (after.lives < before.lives) return "death";
  if (destroyed === 0 && nestHits(after) > nestHits(before)) return "hit";
  return undefined;
}

function nestHits(state: GameState): number {
  return state.nests.reduce((sum, h) => sum + h.hits, 0);
}

// Spec 3.2: a layer of a sound: a tone with its wave, or noise; its frequency from f0 to f1 Hz,
// its length in seconds and its volume; a tone's low-pass frequency, a noise's band-pass Q,
// and when it starts after the sound, in seconds.
interface Layer {
  readonly wave: OscillatorType | "noise";
  readonly f0: number;
  readonly f1: number;
  readonly seconds: number;
  readonly volume: number;
  readonly lowpass?: number;
  readonly q?: number;
  readonly delay?: number;
}

// Spec 3.2: the four sounds' layers, and how many of each may play at once.
const SOUNDS: Record<
  "vermazerShot" | "mazeratShot" | "mazeratHit" | "nestExplosion",
  { readonly layers: readonly Layer[]; readonly limit: number }
> = {
  vermazerShot: {
    layers: [
      { wave: "square", f0: 1400, f1: 500, seconds: 0.09, volume: 0.22 },
      { wave: "sine", f0: 700, f1: 250, seconds: 0.09, volume: 0.2 },
    ],
    limit: Infinity,
  },
  mazeratShot: {
    layers: [
      {
        wave: "sawtooth",
        f0: 520,
        f1: 220,
        seconds: 0.13,
        volume: 0.22,
        lowpass: 1800,
      },
    ],
    limit: 4,
  },
  mazeratHit: {
    layers: [
      { wave: "triangle", f0: 1800, f1: 1200, seconds: 0.03, volume: 0.2 },
      { wave: "noise", f0: 2500, f1: 600, seconds: 0.14, volume: 0.6, q: 1.5 },
      {
        wave: "square",
        f0: 320,
        f1: 60,
        seconds: 0.16,
        volume: 0.2,
        delay: 0.02,
      },
    ],
    limit: 6,
  },
  nestExplosion: {
    layers: [
      { wave: "noise", f0: 1800, f1: 120, seconds: 0.65, volume: 0.7, q: 0.9 },
      { wave: "sine", f0: 110, f1: 38, seconds: 0.6, volume: 0.35 },
      {
        wave: "square",
        f0: 240,
        f1: 55,
        seconds: 0.38,
        volume: 0.12,
        lowpass: 1200,
        delay: 0.03,
      },
    ],
    limit: 2,
  },
};

// Spec 3.2: the beeps kept from version 1.0: a pitch in Hz, falling to half of it, and a length
// in seconds.
const BEEPS: Record<
  "death" | "hit",
  { readonly hz: number; readonly seconds: number }
> = {
  death: { hz: 160, seconds: 0.6 },
  hit: { hz: 440, seconds: 0.08 },
};

const MASTER = 0.6;
const BEEP_VOLUME = 0.1;
const SILENT = 0.0001;
const ATTACK = 0.004;
// Each source stops this long after its layer's end.
const TAIL = 0.02;

// Spec 3.2: the sounds of the page's audio context `audio`: returns a function that plays a
// sound at once. Each of the four sounds gets its own pitch factor from `random`, a source of
// numbers from 0 to 1 that is not the game's PRNG; one that would go over its limit is skipped.
export function createSounds(
  audio: AudioContext,
  random: () => number,
): (sound: Sound) => void {
  const master = audio.createGain();
  master.gain.setValueAtTime(MASTER, audio.currentTime);
  master.connect(audio.destination);
  // When each of the sounds playing stops, by name.
  const playing = new Map<Sound, number[]>();
  return (sound) => {
    if (sound === "death" || sound === "hit") {
      beep(audio, BEEPS[sound]);
      return;
    }
    const now = audio.currentTime;
    const { layers, limit } = SOUNDS[sound];
    const ends = (playing.get(sound) ?? []).filter((end) => end > now);
    playing.set(sound, ends);
    if (ends.length >= limit) return;
    const r = 0.95 + 0.1 * random();
    const stops = layers.map((layer) =>
      playLayer(audio, master, layer, r, now, random),
    );
    ends.push(Math.max(...stops));
  };
}

// Spec 3.2: plays `layer` of a sound that starts at `now` with pitch factor `r`, through
// `master`, and returns when its source stops.
function playLayer(
  audio: AudioContext,
  master: AudioNode,
  layer: Layer,
  r: number,
  now: number,
  random: () => number,
): number {
  const start = now + (layer.delay ?? 0);
  const end = start + layer.seconds;
  const gain = audio.createGain();
  let source: AudioScheduledSourceNode;
  if (layer.wave === "noise") {
    const length = Math.round(layer.seconds * audio.sampleRate);
    const buffer = audio.createBuffer(1, length, audio.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = 2 * random() - 1;
    const noise = audio.createBufferSource();
    noise.buffer = buffer;
    const filter = audio.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.setValueAtTime(layer.q ?? 1, start);
    filter.frequency.setValueAtTime(layer.f0 * r, start);
    filter.frequency.exponentialRampToValueAtTime(layer.f1 * r, end);
    gain.gain.setValueAtTime(layer.volume, start);
    noise.connect(filter).connect(gain);
    source = noise;
  } else {
    const tone = audio.createOscillator();
    tone.type = layer.wave;
    tone.frequency.setValueAtTime(layer.f0 * r, start);
    tone.frequency.exponentialRampToValueAtTime(layer.f1 * r, end);
    gain.gain.setValueAtTime(SILENT, start);
    gain.gain.exponentialRampToValueAtTime(layer.volume, start + ATTACK);
    if (layer.lowpass === undefined) {
      tone.connect(gain);
    } else {
      const filter = audio.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(layer.lowpass * r, start);
      tone.connect(filter).connect(gain);
    }
    source = tone;
  }
  gain.gain.exponentialRampToValueAtTime(SILENT, end);
  gain.connect(master);
  source.start(start);
  source.stop(end + TAIL);
  return end + TAIL;
}

// Spec 3.2: plays a beep at once, a square wave falling to half its pitch, its gain falling
// from 0.1 to 0.001, straight to the output.
function beep(
  audio: AudioContext,
  { hz, seconds }: { readonly hz: number; readonly seconds: number },
): void {
  const start = audio.currentTime;
  const end = start + seconds;
  const tone = audio.createOscillator();
  tone.type = "square";
  tone.frequency.setValueAtTime(hz, start);
  tone.frequency.exponentialRampToValueAtTime(hz / 2, end);
  const gain = audio.createGain();
  gain.gain.setValueAtTime(BEEP_VOLUME, start);
  gain.gain.exponentialRampToValueAtTime(BEEP_VOLUME / 100, end);
  tone.connect(gain).connect(audio.destination);
  tone.start(start);
  tone.stop(end);
}
