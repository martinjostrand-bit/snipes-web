// Spec 3.2 and 6.1: a recording audio context for the unit tests of the sounds. It stands in for
// a Web Audio `AudioContext` and records every node made with its factory methods
// (`createOscillator`, `createBufferSource`, `createGain`, `createBiquadFilter`, `createBuffer`),
// how they are connected, when each source starts and stops, and every value and automation
// event of each `AudioParam`. Time stands still at `currentTime` until a test moves it on with
// `advance(to)`, which also sends `ended` (through `onended` and `addEventListener`) to every
// source that has stopped by then, in the order they stop, as a real context does.
//
// `RecordedParam.at(t)` gives a parameter's value at time `t` from its automation events as Web
// Audio computes it: `setValueAtTime` holds a value from its time on, and a linear or
// exponential ramp runs from the previous event (or, with none, from the time and value when it
// was scheduled) to its own time and value. Other automation methods (`setTargetAtTime`,
// `setValueCurveAtTime`) throw, so that a test using this context says so plainly.

export interface Clock {
  currentTime: number;
}

type Kind = "set" | "linear" | "exponential";

interface ParamEvent {
  readonly kind: Kind;
  readonly time: number;
  readonly value: number;
  /** The time and value when it was scheduled: where a ramp with no event before it starts. */
  readonly from: { readonly time: number; readonly value: number };
}

export class RecordedParam {
  value: number;
  readonly events: ParamEvent[] = [];

  constructor(
    private readonly clock: Clock,
    value: number,
  ) {
    this.value = value;
  }

  get defaultValue(): number {
    return this.value;
  }

  setValueAtTime(value: number, time: number): this {
    return this.push("set", value, time);
  }

  linearRampToValueAtTime(value: number, time: number): this {
    return this.push("linear", value, time);
  }

  exponentialRampToValueAtTime(value: number, time: number): this {
    return this.push("exponential", value, time);
  }

  cancelScheduledValues(time: number): this {
    const kept = this.events.filter((e) => e.time < time);
    this.events.length = 0;
    this.events.push(...kept);
    return this;
  }

  setTargetAtTime(): never {
    throw new Error(
      "The recording audio context supports setValueAtTime and linear and exponential ramps only",
    );
  }

  setValueCurveAtTime(): never {
    throw new Error(
      "The recording audio context supports setValueAtTime and linear and exponential ramps only",
    );
  }

  // The value at time `t`.
  at(t: number): number {
    const events = this.events
      .map((e, i) => ({ e, i }))
      .sort((a, b) => a.e.time - b.e.time || a.i - b.i)
      .map(({ e }) => e);
    let previous: { time: number; value: number } | undefined;
    for (const e of events) {
      if (e.time <= t) {
        previous = { time: e.time, value: e.value };
        continue;
      }
      if (e.kind === "set") break;
      const from = previous ?? e.from;
      if (t <= from.time) return from.value;
      const f = (t - from.time) / (e.time - from.time);
      return e.kind === "linear"
        ? from.value + (e.value - from.value) * f
        : from.value * (e.value / from.value) ** f;
    }
    return previous?.value ?? this.value;
  }

  private push(kind: Kind, value: number, time: number): this {
    this.events.push({
      kind,
      time,
      value,
      from: { time: this.clock.currentTime, value: this.value },
    });
    return this;
  }
}

export class RecordedNode {
  /** The nodes this one is connected to, in the order they were connected. */
  readonly outputs: unknown[] = [];

  constructor(
    readonly kind: string,
    protected readonly clock: Clock,
  ) {}

  connect<T>(target: T): T {
    this.outputs.push(target);
    return target;
  }

  disconnect(): void {
    this.outputs.length = 0;
  }
}

type Listener = (event: { type: string; target: unknown }) => void;

export class RecordedSource extends RecordedNode {
  /** When it starts, if `start` was called. */
  started: number | undefined;
  /** When it stops, if `stop` was called. */
  stopped: number | undefined;
  ended = false;
  onended: Listener | null = null;
  private readonly listeners: Listener[] = [];

  start(when = 0): void {
    this.started = Math.max(when, this.clock.currentTime);
  }

  stop(when = 0): void {
    this.stopped = Math.max(when, this.clock.currentTime);
  }

  addEventListener(type: string, listener: Listener): void {
    if (type === "ended") this.listeners.push(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    const i = this.listeners.indexOf(listener);
    if (type === "ended" && i >= 0) this.listeners.splice(i, 1);
  }

  end(): void {
    this.ended = true;
    const event = { type: "ended", target: this };
    this.onended?.call(this, event);
    for (const listener of [...this.listeners]) listener.call(this, event);
  }
}

export class RecordedOscillator extends RecordedSource {
  type: string = "sine";
  readonly frequency: RecordedParam;
  readonly detune: RecordedParam;

  constructor(clock: Clock) {
    super("oscillator", clock);
    this.frequency = new RecordedParam(clock, 440);
    this.detune = new RecordedParam(clock, 0);
  }
}

export class RecordedBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  private readonly channels: Float32Array[];

  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.channels = Array.from(
      { length: channels },
      () => new Float32Array(length),
    );
  }

  get duration(): number {
    return this.length / this.sampleRate;
  }

  getChannelData(channel: number): Float32Array {
    return this.channels[channel];
  }

  copyToChannel(source: Float32Array, channel: number, offset = 0): void {
    this.channels[channel].set(source, offset);
  }
}

export class RecordedBufferSource extends RecordedSource {
  buffer: RecordedBuffer | null = null;
  loop = false;
  readonly playbackRate: RecordedParam;
  readonly detune: RecordedParam;

  constructor(clock: Clock) {
    super("buffer", clock);
    this.playbackRate = new RecordedParam(clock, 1);
    this.detune = new RecordedParam(clock, 0);
  }
}

export class RecordedGain extends RecordedNode {
  readonly gain: RecordedParam;

  constructor(clock: Clock) {
    super("gain", clock);
    this.gain = new RecordedParam(clock, 1);
  }
}

export class RecordedBiquad extends RecordedNode {
  type: string = "lowpass";
  readonly frequency: RecordedParam;
  readonly Q: RecordedParam;
  readonly gain: RecordedParam;
  readonly detune: RecordedParam;

  constructor(clock: Clock) {
    super("biquad", clock);
    this.frequency = new RecordedParam(clock, 350);
    this.Q = new RecordedParam(clock, 1);
    this.gain = new RecordedParam(clock, 0);
    this.detune = new RecordedParam(clock, 0);
  }
}

export class RecordingAudioContext implements Clock {
  currentTime = 0;
  readonly sampleRate = 48000;
  state = "running";
  readonly destination: RecordedNode;
  /** Every source made, in the order they were made. */
  readonly sources: RecordedSource[] = [];
  /** Every node made, sources included, in the order they were made. */
  readonly nodes: RecordedNode[] = [];

  constructor() {
    this.destination = new RecordedNode("destination", this);
  }

  createOscillator(): RecordedOscillator {
    return this.source(new RecordedOscillator(this));
  }

  createBufferSource(): RecordedBufferSource {
    return this.source(new RecordedBufferSource(this));
  }

  createGain(): RecordedGain {
    return this.node(new RecordedGain(this));
  }

  createBiquadFilter(): RecordedBiquad {
    return this.node(new RecordedBiquad(this));
  }

  createBuffer(
    channels: number,
    length: number,
    sampleRate: number,
  ): RecordedBuffer {
    return new RecordedBuffer(channels, length, sampleRate);
  }

  resume(): Promise<void> {
    this.state = "running";
    return Promise.resolve();
  }

  // Moves time on to `to` and ends, in the order they stop, the sources stopped by then.
  advance(to: number): void {
    this.currentTime = to;
    const done = this.sources
      .filter((s) => !s.ended && s.stopped !== undefined && s.stopped <= to)
      .sort((a, b) => (a.stopped ?? 0) - (b.stopped ?? 0));
    for (const source of done) source.end();
  }

  // This context as the page's code sees it.
  get audio(): AudioContext {
    return this as unknown as AudioContext;
  }

  private source<T extends RecordedSource>(source: T): T {
    this.sources.push(source);
    return this.node(source);
  }

  private node<T extends RecordedNode>(node: T): T {
    this.nodes.push(node);
    return node;
  }
}
